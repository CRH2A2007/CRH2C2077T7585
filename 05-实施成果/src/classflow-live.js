/* ===========================================================
   ClassFlow Live · 课堂互动调度层（v1.1 新增）
   职责：把基线里散落的轮询/去重/发送/统计收敛为单一调度器
   对应需求：FR-08 消息去重、FR-09 轮询降级自愈、FR-15 一人一题一次、
            FR-16 统计增强、FR-17 导出、FR-20 越权拦截、FR-22 学情提示
   基线问题与对策：
     P3 两个 setInterval 各自吞错、断网空转 → createPoller 单驱动 + 降级
     P4 用 Math.max 推进游标，乱序丢消息 → createDedup 已见集合
     P5 每次全量重取 100 条 → 增量游标 + 缓存复用
     P6 学生可无限次改答 → createAnswerLedger 前置判定
   =========================================================== */
(function(root, factory){
  if(typeof module === "object" && module.exports){ module.exports = factory(); }
  else { root.ClassFlowLive = factory(root.ClassFlowCore, root.ClassFlowAuth, root.ClassFlowConfig); }
})(typeof self !== "undefined" ? self : this, function(core, auth, config){
  "use strict";

  var cfg = (config && config.CFG) || {};
  var st = {
    dm: { dedup: core ? core.createDedup(500) : null, list: [], poller: null, lastError: "", since: 0, fetched: 0 },
    q:  { dedup: core ? core.createDedup(500) : null, list: [], poller: null, lastError: "", since: 0, fetched: 0 },
    ledger: core ? core.createAnswerLedger() : null,
    currentQ: null,
    stats: {},           /* question_id -> computeStats 结果 */
    answerKeys: {},      /* 教师侧答案键（本机缓存，绕开云端列级权限限制） */
    degraded: false,
    hidden: false,
    started: false,
    hooks: {}
  };

  /* 注意：root 只是 UMD 外壳的形参，工厂内部不可见，这里显式取全局对象 */
  function G(){ return (typeof globalThis !== "undefined") ? globalThis
              : (typeof window !== "undefined" ? window : {}); }
  function cloud(){ return G().ClassFlowCloud || null; }
  function hook(name, args){ try { if(typeof st.hooks[name] === "function") st.hooks[name].apply(null, args || []); } catch(e){} }
  function on(name, fn){ if(typeof fn === "function") st.hooks[name] = fn; }

  function hasIdentity(){ return !!(auth && auth.who().role); }

  /* ---------- 答案键本机缓存（FR-16 正确率取数路径） ----------
     背景：云端 cf_questions.answer_index 列被 REVOKE，读取报 42501，
     因此正确率不能从云端取数。教师发题时把答案键写进本机缓存，
     并随课堂归档入仓（questions.json 含 answer_index，教师侧权威）。 */
  function keyStore(){
    try { return (typeof localStorage !== "undefined") ? localStorage : null; } catch(e){ return null; }
  }
  function loadKeys(){
    var s = keyStore(); if(!s) return {};
    try { return JSON.parse(s.getItem(cfg.answerKeyStorage || "isad_classflow_answerkey_v1") || "{}") || {}; }
    catch(e){ return {}; }
  }
  function saveKey(qid, idx){
    var s = keyStore(); if(!s) return false;
    var m = loadKeys();
    m[String(qid)] = Number(idx);
    try { s.setItem(cfg.answerKeyStorage || "isad_classflow_answerkey_v1", JSON.stringify(m)); } catch(e){ return false; }
    st.answerKeys = m;
    return true;
  }
  function getKey(qid){
    if(st.answerKeys[String(qid)] !== undefined) return st.answerKeys[String(qid)];
    var m = loadKeys(); st.answerKeys = m;
    return m[String(qid)];
  }

  /* ---------- 统一轮询工厂 ---------- */
  function makePoller(kind, fetcher, handler){
    var slot = st[kind];
    if(slot.poller) { try { slot.poller.stop(); } catch(e){} }
    slot.poller = core.createPoller({
      intervalMs: cfg.pollMs || 2000,
      maxBackoffMs: 32000,
      maxFailures: 4,
      setTimeout: setTimeout, clearTimeout: clearTimeout,
      onDegrade: function(){
        st.degraded = true;
        hook("degrade", [kind, slot.lastError]);
      },
      onRecover: function(){
        st.degraded = false;
        hook("recover", [kind]);
      },
      task: function(done){
        if(st.hidden || !hasIdentity()){ return done(null); }   /* 隐藏或掉身份：不算失败也不空转 */
        var c = cloud();
        if(!c || typeof fetcher !== "function"){ return done(null); }
        fetcher(c, slot).then(function(rows){
          slot.fetched += (rows || []).length;
          var fresh = slot.dedup ? slot.dedup.ingest(rows || []) : (rows || []);
          if(fresh.length){
            handler(fresh, slot);
            hook("sync", [kind, fresh.length]);
          }
          slot.lastError = "";
          slot.since = Date.now();
          done(null);
        }).catch(function(err){
          slot.lastError = String(err && err.message || err);
          done(err || true);
        });
      }
    });
    return slot.poller;
  }

  /* ---------- 弹幕通道 ---------- */
  function dmFetcher(c, slot){
    return c.fetchDanmaku(slot.dedup ? slot.dedup.lastId() : 0, 100);
  }
  function dmHandler(fresh, slot){
    slot.list = slot.list.concat(fresh);
    if(slot.list.length > 400) slot.list = slot.list.slice(-400);
    hook("danmaku", [fresh, slot.list]);
  }

  /* ---------- 题目通道 ---------- */
  function qFetcher(c, slot){
    return c.fetchQuestions(slot.dedup ? slot.dedup.lastId() : 0);
  }
  function qHandler(fresh, slot){
    slot.list = slot.list.concat(fresh);
    /* 按 id 升序，避免乱序导致"最新题"取错 */
    slot.list.sort(function(a, b){ return (Number(a.id) || 0) - (Number(b.id) || 0); });
    if(!st.currentQ && slot.list.length) st.currentQ = slot.list[slot.list.length - 1];
    hook("question", [fresh, slot.list]);
  }

  function start(){
    if(!core || !cloud()) return { ok:false, reason:"云端层未就绪" };
    if(!hasIdentity()) return { ok:false, reason:"请先以教师或学生身份进入课堂" };
    if(st.started) return { ok:true, resumed:true };
    makePoller("dm", dmFetcher, dmHandler);
    makePoller("q", qFetcher, qHandler);
    st.started = true;
    if(typeof document !== "undefined"){
      document.addEventListener("visibilitychange", onVisibility);
    }
    /* v1.2：同浏览器多标签页联动 —— 其他标签页写入离线中转库时，storage 事件立即触发补拉，
       不必等 2 秒轮询；轮询仍作为兜底保留。 */
    if(typeof window !== "undefined" && typeof window.addEventListener === "function"){
      window.addEventListener("storage", onStorage);
    }
    return { ok:true };
  }
  function onStorage(e){
    if(!e) return;
    var k = e.key || "";
    if(k === "" || k === (cfg.mockDbKey || "isad_classflow_mock_db_v1") || k === (cfg.answerKeyStorage || "isad_classflow_answerkey_v1")){
      refreshOnce();
    }
  }
  function onVisibility(){
    var hidden = (typeof document !== "undefined") && document.visibilityState === "hidden";
    st.hidden = hidden;
    ["dm", "q"].forEach(function(k){
      if(st[k].poller) st[k].poller.setVisible(!hidden);
    });
    if(!hidden) refreshOnce();   /* 回到前台立即补拉一次，消除切标签页后的空窗 */
  }
  function stop(){
    ["dm", "q"].forEach(function(k){
      if(st[k].poller){ try { st[k].poller.stop(); } catch(e){} st[k].poller = null; }
    });
    st.started = false;
    if(typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    if(typeof window !== "undefined" && typeof window.removeEventListener === "function"){
      window.removeEventListener("storage", onStorage);
    }
  }
  /* 教师发题/撤回后主动刷新，不等下一个轮询周期 */
  function refreshOnce(){
    ["dm", "q"].forEach(function(k){
      if(st[k].poller) st[k].poller.resume();
    });
  }

  function status(){
    var s = { degraded:st.degraded, hidden:st.hidden, started:st.started, dm:{}, q:{} };
    ["dm", "q"].forEach(function(k){
      var p = st[k].poller;
      s[k] = {
        requests: p ? p.status().requests : 0,
        failures: p ? p.status().failures : 0,
        backoffMs: p ? p.status().backoffMs : 0,
        seen: st[k].dedup ? st[k].dedup.seenCount() : 0,
        lastId: st[k].dedup ? st[k].dedup.lastId() : 0,
        buffered: st[k].list.length,
        fetched: st[k].fetched,
        lastError: st[k].lastError
      };
    });
    return s;
  }

  /* ---------- 发送弹幕（身份前置 + 审计） ---------- */
  function sendDanmaku(text){
    var c = cloud();
    if(!c) return Promise.reject(new Error("云端层未就绪"));
    var w = auth ? auth.who() : {};
    if(!w.role) return Promise.reject(new Error("请先以教师或学生身份进入课堂"));
    var t = String(text || "").trim();
    if(!t) return Promise.reject(new Error("内容为空"));
    if(t.length > 200) t = t.slice(0, 200);
    return c.sendDanmaku({ room: w.room, nickname: w.name, text: t,
                           sid_mask: w.sid_mask, sid_hash: w.sid_hash }).then(function(r){
      auth.audit("danmaku.send", "ok", { target_id: (r && r.id) || "local", len: t.length });
      return r;
    }).catch(function(err){
      auth.audit("danmaku.send", "error", { target_id:"-", msg:String(err && err.message || err) });
      throw err;
    });
  }

  /* ---------- 教师发布题目（答案键必填 + 本机缓存） ---------- */
  function publishQuestion(q){
    if(auth && !auth.can("teacher")) return Promise.reject(new Error("仅教师可发布题目，请重新进入课堂"));
    var c = cloud();
    if(!c) return Promise.reject(new Error("云端层未就绪"));
    var opts = core.normalizeOptions(q.options);
    var ai = Number(q.answer_index);
    if(opts.length < 2) return Promise.reject(new Error("至少需要 2 个选项"));
    if(!(ai >= 0 && ai < opts.length)) return Promise.reject(new Error("必须指定正确答案（0 起，且小于选项数）"));
    var w = auth.who();
    return c.publishQuestion({ room: w.room || q.room, stem: String(q.stem || "").trim(),
                               options: opts, answer_index: ai, explanation: q.explanation || "",
                               publisher: w.name }).then(function(r){
      var qid = (r && r.id) || q.id;
      saveKey(qid, ai);
      st.currentQ = { id: qid, room: w.room, stem: q.stem, options: opts, answer_index: ai, published:true };
      st.q.list.push(st.currentQ);
      st.q.dedup && st.q.dedup.ingest([{ id: qid }]);
      refreshOnce();
      auth.audit("question.publish", "ok", { target_id: qid, options: opts.length });
      return r;
    }).catch(function(err){
      auth.audit("question.publish", "error", { target_id:"-", msg:String(err && err.message || err) });
      throw err;
    });
  }

  function withdrawQuestion(qid){
    if(auth && !auth.can("teacher")) return Promise.reject(new Error("仅教师可撤回题目"));
    var c = cloud();
    if(!c) return Promise.reject(new Error("云端层未就绪"));
    return c.withdrawQuestion(qid).then(function(r){
      auth.audit("question.withdraw", "ok", { target_id: qid });
      return r;
    });
  }

  /* ---------- 学生作答（一人一题一次） ---------- */
  function submitAnswerOnce(qid, choice){
    var c = cloud();
    if(!c) return Promise.reject(new Error("云端层未就绪"));
    var w = auth ? auth.who() : {};
    if(!w.role) return Promise.reject(new Error("请先以教师或学生身份进入课堂"));
    var uid = w.sid_hash || ("nick:" + String(w.name || "").trim());
    var claim = st.ledger ? st.ledger.claim(uid, qid, choice) : { accepted:true, code:"OK" };
    if(!claim.accepted){
      auth.audit("answer.deny", "deny", { target_id: qid, reason: claim.code });
      return Promise.resolve({ ok:false, code:claim.code, reason:claim.reason, picked:claim.picked, local:true });
    }
    return c.submitAnswer({ question_id: qid, room: w.room, display_name: w.name,
                            choice: Number(choice), sid_hash: w.sid_hash, sid_mask: w.sid_mask })
      .then(function(r){
        auth.audit("answer.submit", "ok", { target_id: qid, choice: Number(choice) });
        return r;
      }).catch(function(err){
        /* 远端失败：撤销本地占位，允许学生重试，否则被本地判定永久锁死 */
        if(st.ledger && st.ledger.unclaim) st.ledger.unclaim(uid, qid);
        auth.audit("answer.submit", "error", { target_id: qid, msg:String(err && err.message || err) });
        throw err;
      });
  }

  /* ---------- 取答卷（教师侧，越权拦截） ---------- */
  function fetchAnswers(qid){
    if(auth && !auth.can("teacher")) return Promise.reject(new Error("仅教师可查看答卷明细"));
    var c = cloud();
    if(!c) return Promise.reject(new Error("云端层未就绪"));
    return c.fetchAnswers(qid).then(function(rows){
      auth.audit("answer.read", "ok", { target_id: qid, count:(rows || []).length });
      return rows || [];
    });
  }

  /* ---------- 统计（答案键来自本机缓存，不读云端受限列） ---------- */
  function statsOf(q){
    var opts = core.normalizeOptions(q.options);
    var key = (q.answer_index !== undefined && q.answer_index !== null && q.answer_index !== "")
      ? Number(q.answer_index) : getKey(q.id);
    return core.computeStats(q.answers || [], opts,
      (key === undefined || key === null || isNaN(key)) ? null : key);
  }
  function refreshStats(q){
    var s = statsOf(q);
    st.stats[String(q.id)] = s;
    return s;
  }

  /* ---------- 导出（零作答不抛错） ---------- */
  function exportCsv(q){
    var s = st.stats[String(q.id)] || refreshStats(q);
    var res = core.exportStatsCsvSafe(q.id, q.stem, s, q.answers || []);
    if(res.ok) auth.audit("stats.export", "ok", { target_id: q.id, rows: s.responses });
    else auth.audit("stats.export", "deny", { target_id: q.id, reason: res.code });
    return res;
  }

  /* ---------- 隐藏弹幕（教师操作，留痕） ---------- */
  function hideDanmaku(id){
    if(auth && !auth.can("teacher")) return Promise.reject(new Error("仅教师可隐藏弹幕"));
    var c = cloud();
    var p = c && typeof c.hideDanmaku === "function" ? c.hideDanmaku(id) : Promise.resolve({ ok:true, local:true });
    return p.then(function(r){
      st.dm.list = st.dm.list.map(function(d){ if(String(d.id) === String(id)) d.visible = false; return d; });
      hook("danmaku", [[], st.dm.list]);
      auth.audit("danmaku.hide", "ok", { target_id: id });
      return r;
    });
  }

  function visibleDanmaku(){
    return st.dm.list.filter(function(d){ return d.visible !== false; });
  }
  function questions(){ return st.q.list.slice(); }
  function currentQuestion(){ return st.currentQ; }
  function setCurrentQuestion(q){ st.currentQ = q; }
  function clear(){
    st.dm.dedup && st.dm.dedup.reset(); st.q.dedup && st.q.dedup.reset();
    st.dm.list = []; st.q.list = []; st.stats = {}; st.currentQ = null;
    st.ledger = core.createAnswerLedger();
  }
  /* 断线重连后重建缓冲：保留已见集合避免重复渲染，仅清空展示队列 */
  function resetView(){ st.dm.list = []; st.q.list = []; }

  return {
    start: start, stop: stop, status: status, refreshOnce: refreshOnce,
    sendDanmaku: sendDanmaku, publishQuestion: publishQuestion, withdrawQuestion: withdrawQuestion,
    submitAnswerOnce: submitAnswerOnce, fetchAnswers: fetchAnswers,
    statsOf: statsOf, refreshStats: refreshStats, exportCsv: exportCsv,
    hideDanmaku: hideDanmaku, visibleDanmaku: visibleDanmaku,
    questions: questions, currentQuestion: currentQuestion, setCurrentQuestion: setCurrentQuestion,
    saveKey: saveKey, getKey: getKey, clear: clear, resetView: resetView, on: on,
    version: "1.2.0"
  };
});
