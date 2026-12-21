/* ===========================================================
   ClassFlow Cloud · 师生双向互动数据层（v1.1 改造）
   依赖：classflow-core.js（纯逻辑）、classflow-config.js（坐标与写保护）、
        classflow-auth.js（票据与脱敏身份）；可选 mock/cloud-mock.js（离线）
   说明：云端 SDK 不提供实时订阅，沿用 2 秒轮询实现秒级同步。

   v1.0 → v1.1 的关键变化（对应 D2 问题 P2/P3/P5/P6 与一票否决项）：
     1. 本文件不再含任何凭据。生产端点、发布密钥、教师口令明文全部外移到
        classflow-config.js（可注入）与本机输入，源码扫描必须零命中。
     2. 教师口令由「明文比对」改为「SHA-256 摘要比对」，且比对能力上移到
        classflow-auth.js；本层旧的同步 checkTeacherCode 保留签名但恒不通过。
     3. 敏感操作的权限判断由「本地可变标记」改为「身份层票据校验」，
        缺身份层时一律按最小权限拒绝。
     4. 每次写库前调用配置层 assertWritable()，误配生产坐标时直接拒绝写入。
     5. 答卷写入 sid_hash / sid_mask 两个脱敏字段，云端永不出现完整学号。
     6. 作答唯一性在数据层再做一次查询校验，与本机台账形成双闸。
     7. 轮询内部换用 core.createPoller：连续失败降级停空转、指数退避、可恢复。
   =========================================================== */
(function(){
  "use strict";

  /* UMD 外壳形参在工厂内不可见，取全局对象必须显式进行 */
  function G(){ return (typeof globalThis !== "undefined") ? globalThis
              : (typeof window !== "undefined" ? window : {}); }
  function core(){ return G().ClassFlowCore || null; }
  function conf(){ return G().ClassFlowConfig || null; }
  function auth(){ return G().ClassFlowAuth || null; }

  /* 兜底默认值：仅指向本机 mock 与 TEST- 课堂号，不含任何真实坐标或凭据 */
  var FALLBACK = {
    endpoint: "",
    publishableKey: "",
    oauthRelayBaseUrl: "",
    defaultRoom: "TEST-ISAD",
    pollMs: 2000,
    sdkLocal: "../vendor/workbuddy-cloud-sdk.global.js",
    sdkCdn: "https://cdn.jsdelivr.net/npm/@tencent-ai/workbuddy-cloud-sdk@dev/lib/index.global.js",
    answerKeyStorage: "isad_classflow_answerkey_v1",
    identityKey: "isad_classflow_live_identity_v1"
  };

  function cfg(key){
    var c = conf();
    var v = (c && c.CFG) ? c.CFG[key] : undefined;
    if(v === undefined || v === null || v === "") return FALLBACK[key];
    return v;
  }
  /* 离线模式：无发布密钥或端点指向本机 → 不加载远端 SDK，改走本地 mock */
  function isOffline(){
    var c = conf();
    if(c && typeof c.offline === "function") return !!c.offline();
    return !cfg("publishableKey") || /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(String(cfg("endpoint")));
  }

  /* 兼容基线 cloud().config.defaultRoom 的读取方式，但值全部来自配置层 */
  var configView = {
    get defaultRoom(){ return cfg("defaultRoom"); },
    get endpoint(){ return cfg("endpoint"); },
    get pollMs(){ return Number(cfg("pollMs")) || 2000; },
    get offline(){ return isOffline(); },
    get sdkLocal(){ return cfg("sdkLocal"); },
    get sdkCdn(){ return cfg("sdkCdn"); },
    describe: function(){ return getConfig(); }
  };
  function getConfig(){
    var c = conf();
    return { endpoint: cfg("endpoint"), defaultRoom: cfg("defaultRoom"),
             pollMs: Number(cfg("pollMs")) || 2000, offline: isOffline(),
             guard: (c && c.guard) ? c.guard : { ok:false, risks:["配置层未加载"] } };
  }

  var state = {
    client: null,
    readyPromise: null,
    identity: null,          /* 本机展示用镜像，权威在身份层票据 */
    degraded: false,
    lastError: "",
    handlers: {}
  };

  function on(name, fn){ if(typeof fn === "function") state.handlers[name] = fn; }
  function emit(name, a, b){ try { if(typeof state.handlers[name] === "function") state.handlers[name](a, b); } catch(e){} }

  function trim(v){ return String(v == null ? "" : v).trim(); }
  function unwrap(res){
    if(res && res.error) throw new Error(res.error.message || "云端请求失败");
    return (res && res.data) || [];
  }
  function err(code, msg){ var e = new Error(msg); e.code = code; return e; }

  function loadScript(src){
    return new Promise(function(resolve, reject){
      if(typeof document === "undefined" || !document.createElement) return reject(err("NO_DOM", "当前环境无法加载脚本"));
      var s = document.createElement("script");
      s.src = src;
      s.onload = function(){ resolve(true); };
      s.onerror = function(){ reject(err("SDK_LOAD_FAILED", "云端 SDK 加载失败")); };
      (document.head || document.body || document.documentElement).appendChild(s);
    });
  }

  /* 本地 mock 客户端：接口形状与云端 SDK 一致（database.from().select().eq().gt().order().limit()） */
  function mockClient(){
    var m = G().ClassFlowMock;
    if(m && m.database && typeof m.database.from === "function") return m;
    return null;
  }

  /* 写保护：任何 insert/update 之前再断言一次，防止运行时注入绕过启动断言 */
  function assertWritable(){
    var c = conf();
    if(!c || typeof c.assertWritable !== "function") throw err("CONFIG_GUARD_MISSING", "配置层未加载，已拒绝云端写入");
    return c.assertWritable({ endpoint: cfg("endpoint"), room: roomOf() });
  }

  function ensureClient(){
    if(state.client) return Promise.resolve(state.client);
    if(state.readyPromise) return state.readyPromise;
    if(isOffline()){
      var m = mockClient();
      if(!m) return Promise.reject(err("MOCK_MISSING", "离线模式下未装载本地 mock 云端，请先引入 mock/cloud-mock.js"));
      state.client = m;
      return Promise.resolve(m);
    }
    state.readyPromise = (G().WorkBuddyCloud
        ? Promise.resolve(true)
        : loadScript(cfg("sdkLocal")).catch(function(){ return loadScript(cfg("sdkCdn")); })
      ).then(function(){
        var W = G().WorkBuddyCloud;
        if(!W || typeof W.createWorkBuddyCloud !== "function") throw err("SDK_MISSING", "云端 SDK 未就绪");
        state.client = W.createWorkBuddyCloud({
          endpoint: cfg("endpoint"),
          oauthRelayBaseUrl: cfg("oauthRelayBaseUrl"),
          publishableKey: cfg("publishableKey")
        });
        return state.client;
      }).catch(function(e){
        state.readyPromise = null;
        throw e;
      });
    return state.readyPromise;
  }

  /* ---------------- 身份 ----------------
     权威来源：身份层票据（一次性课堂码 + 短时效票据）。
     本层不再把角色写进 localStorage 当鉴权依据，只做界面展示镜像。 */
  function identity(){
    var a = auth();
    if(a && typeof a.who === "function"){
      var w = a.who() || {};
      if(w.role) return { role:w.role, room:(w.room || cfg("defaultRoom")), nickname:(w.name || "同学"),
                          sid_mask:w.sid_mask || "", sid_hash:w.sid_hash || "", bound:!!w.bound };
    }
    var id = state.identity;
    if(!id || !id.role) return null;
    return { role:id.role, room:(id.room || cfg("defaultRoom")), nickname:(id.nickname || "同学"),
             sid_mask:"", sid_hash:"", bound:false };
  }
  function roomOf(){ var id = identity(); return (id && id.room) || cfg("defaultRoom"); }
  function loadIdentity(){
    try {
      var raw = (typeof localStorage !== "undefined") ? localStorage.getItem(cfg("identityKey")) : null;
      var obj = raw ? JSON.parse(raw) : null;
      return obj && obj.role && obj.nickname ? obj : null;
    } catch(e){ return null; }
  }
  function setIdentity(role, room, nickname){
    state.identity = { role: role, room: trim(room) || cfg("defaultRoom"), nickname: trim(nickname) || "同学" };
    try { if(typeof localStorage !== "undefined") localStorage.setItem(cfg("identityKey"), JSON.stringify(state.identity)); } catch(e){}
    return state.identity;
  }
  function clearIdentity(){
    state.identity = null;
    try { if(typeof localStorage !== "undefined") localStorage.removeItem(cfg("identityKey")); } catch(e){}
  }
  /* 已废弃：同步明文比对等价于把口令写死在前端，v1.1 起恒不通过，仅保留签名兼容 */
  function checkTeacherCode(){ return false; }
  /* 现行入口：交给身份层做摘要比对 + 审计 + 签发票据 */
  function checkTeacherCodeAsync(code){
    var a = auth();
    if(!a || typeof a.checkTeacherCode !== "function") return Promise.reject(err("AUTH_MISSING", "身份层未加载，无法校验口令"));
    return Promise.resolve(a.checkTeacherCode(code));
  }
  function teacherOk(){
    var a = auth();
    if(!a || typeof a.verify !== "function") return false;   /* 缺身份层 → 最小权限拒绝 */
    var r = a.verify("teacher");
    return !!(r && r.ok);
  }
  function requireTeacher(action){
    if(!teacherOk()) return Promise.reject(err("ROLE_NOT_ALLOWED", "仅教师可" + action + "，请重新以教师身份进入课堂"));
    return null;
  }

  /* ---------------- 答案键本机缓存 ----------------
     云端 cf_questions.answer_index 列已被列级权限 REVOKE（读取报 42501），
     正确率不能从云端取数；教师发题时把答案键写入本机，随归档 questions.json 入仓。 */
  function keyStore(){ try { return (typeof localStorage !== "undefined") ? localStorage : null; } catch(e){ return null; } }
  function loadKeys(){
    var s = keyStore(); if(!s) return {};
    try { return JSON.parse(s.getItem(cfg("answerKeyStorage")) || "{}") || {}; } catch(e){ return {}; }
  }
  function saveAnswerKey(qid, idx){
    var s = keyStore(); if(!s) return false;
    var m = loadKeys();
    m[String(qid)] = Number(idx);
    try { s.setItem(cfg("answerKeyStorage"), JSON.stringify(m)); } catch(e){ return false; }
    return true;
  }
  function fetchAnswerKey(qid){
    var m = loadKeys();
    var v = m[String(qid)];
    if(v === undefined || v === null) return Promise.reject(err("KEY_NOT_FOUND", "本机没有该题的答案键（可能换了设备），正确率按未评分展示"));
    return Promise.resolve(Number(v));
  }

  /* ---------------- 弹幕 ---------------- */
  function sendDanmaku(input){
    var payload = (input && typeof input === "object") ? input : { text: input };
    var id = identity();
    if(!id) return Promise.reject(err("ROLE_NOT_ALLOWED", "请先进入课堂"));
    var content = trim(payload.text).slice(0, 200);
    if(!content) return Promise.reject(err("EMPTY_CONTENT", "弹幕内容不能为空"));
    return ensureClient().then(function(c){
      assertWritable();
      return c.database.from("cf_danmaku").insert({
        room: id.room, content: content, nickname: id.nickname, visible: true,
        sid_mask: id.sid_mask || "", sid_hash: id.sid_hash || ""
      }).select("id, content, nickname, created_at");
    }).then(unwrap);
  }
  function fetchDanmaku(sinceId, limit){
    var n = parseInt(sinceId, 10) || 0;
    return ensureClient().then(function(c){
      return c.database.from("cf_danmaku")
        .select("id, room, content, nickname, visible, created_at, sid_mask")
        .eq("room", roomOf())
        .gt("id", n)
        .order("id", { ascending:true })
        .limit(Math.min(parseInt(limit, 10) || 50, 100));
    }).then(unwrap);
  }
  function hideDanmaku(id){
    var p = requireTeacher("隐藏弹幕"); if(p) return p;
    return ensureClient().then(function(c){
      assertWritable();
      return c.database.from("cf_danmaku").update({ visible:false }).eq("id", id).select("id, visible");
    }).then(unwrap);
  }

  /* ---------------- 题目 ---------------- */
  function publishQuestion(q){
    var p = requireTeacher("发布题目"); if(p) return p;
    var raw = q || {};
    var opts = (core() && core().normalizeOptions) ? core().normalizeOptions(raw.options) : [];
    opts = (opts || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean);
    if(!trim(raw.stem)) return Promise.reject(err("EMPTY_STEM", "题干不能为空"));
    if(opts.length < 2) return Promise.reject(err("FEW_OPTIONS", "至少需要 2 个选项"));
    var ai = parseInt(raw.answer_index, 10);
    /* 基线此处「非法静默取 0」，会把第 1 个选项当成正确答案，统计与讲评全错 */
    if(!(ai >= 0 && ai < opts.length)) return Promise.reject(err("BAD_ANSWER", "必须指定正确答案（0 起，且小于选项数）"));
    var payload = {
      room: roomOf(),
      stem: trim(raw.stem).slice(0, 500),
      options: JSON.stringify(opts),
      answer_index: ai,
      explanation: trim(raw.explanation || "").slice(0, 500),
      published: true,
      publisher_mask: (identity() || {}).sid_mask || "",
      updated_at: new Date().toISOString()
    };
    return ensureClient().then(function(c){
      assertWritable();
      return c.database.from("cf_questions").insert(payload).select("id, stem, options, published, created_at");
    }).then(unwrap).then(function(rows){
      /* 上一环必须先 unwrap，否则这里取不到 rec：题号退化成 raw.id（通常是 undefined），
         答案键会写进错误键位，正确率永远取不回；返回给界面的题目也没有 id。 */
      var rec = (rows && rows[0]) || {};
      var qid = (rec.id !== undefined && rec.id !== null) ? rec.id : raw.id;
      /* 答案键只写本机缓存并随归档入仓，不依赖被 REVOKE 的云端列 */
      if(qid !== undefined && qid !== null) saveAnswerKey(qid, ai);
      /* rec 在前、显式字段在后：rec.options 是云端存回的 JSON 字符串，
         不能覆盖掉本层归一化后的选项数组与数字答案位。 */
      return Object.assign({}, rec, { id: qid, options: opts, answer_index: ai });
    });
  }
  function fetchQuestions(sinceId){
    var n = parseInt(sinceId, 10) || 0;
    return ensureClient().then(function(c){
      /* select 刻意不含 answer_index：该列被 REVOKE，带上会整条查询报 42501 */
      return c.database.from("cf_questions")
        .select("id, room, stem, options, published, created_at")
        .eq("room", roomOf())
        .eq("published", true)
        .gt("id", n)
        .order("id", { ascending:true })
        .limit(100);
    }).then(unwrap);
  }
  function withdrawQuestion(id){
    var p = requireTeacher("撤回题目"); if(p) return p;
    return ensureClient().then(function(c){
      assertWritable();
      return c.database.from("cf_questions")
        .update({ published:false, updated_at:new Date().toISOString() }).eq("id", id).select("id, published");
    }).then(unwrap);
  }

  /* ---------------- 答卷 ---------------- */
  function uidOf(id){ return id.sid_hash || ("nick:" + String(id.nickname || "").trim()); }
  function submitAnswer(a, choiceLegacy){
    var payload = (a && typeof a === "object") ? a : { question_id:a, choice:choiceLegacy };
    var id = identity();
    if(!id) return Promise.reject(err("ROLE_NOT_ALLOWED", "请先进入课堂"));
    var qid = parseInt(payload.question_id, 10);
    var idx = parseInt(payload.choice, 10);
    if(!qid) return Promise.reject(err("NO_QUESTION", "题目编号无效"));
    if(!(idx >= 0 && idx < 26)) return Promise.reject(err("INVALID_CHOICE", "选项编号无效"));
    var uid = uidOf(id);
    return ensureClient().then(function(c){
      assertWritable();
      /* 数据层二次校验：同一 uid 同一题只允许一条（跨标签页/换设备也能挡住） */
      return c.database.from("cf_answers")
        .select("id, question_id, sid_hash, display_name, choice").eq("room", id.room).eq("question_id", qid);
    }).then(unwrap).then(function(rows){
      /* 上一环返回的是 {data:[...]} 响应壳，必须先 unwrap；
         直接当数组用会抛 "(rows || []).some is not a function"，学生一点选项就失败。 */
      var dup = (rows || []).some(function(r){
        return (r.sid_hash || ("nick:" + trim(r.display_name))) === uid;
      });
      if(dup) throw err("ALREADY_ANSWERED", "该题你已作答，不能重复提交或改答");
      return ensureClient().then(function(c){
        return c.database.from("cf_answers").insert({
          question_id: qid, room: id.room, display_name: id.nickname, choice: idx,
          sid_mask: id.sid_mask || "", sid_hash: id.sid_hash || ""
        }).select("id, question_id, choice, created_at");
      });
    }).then(unwrap);
  }
  function fetchAnswers(questionId){
    var p = requireTeacher("查看答卷明细"); if(p) return p;
    var id = identity();
    return ensureClient().then(function(c){
      return c.database.from("cf_answers")
        .select("id, question_id, display_name, choice, created_at, sid_mask, sid_hash")
        .eq("room", (id && id.room) || cfg("defaultRoom"))
        .eq("question_id", parseInt(questionId, 10))
        .order("id", { ascending:true })
        .limit(500);
    }).then(unwrap);
  }

  /* ---------------- 轮询调度 ----------------
     签名与基线保持一致（poll(task, ms) → 返回 stop 闭包），
     内部换成 core.createPoller：失败不再被 catch 吞掉后继续空转。 */
  function poll(task, ms){
    if(typeof task !== "function") return function(){};
    var c = core();
    if(!c || typeof c.createPoller !== "function"){
      var stop = false, t = setInterval(function(){
        if(stop) return;
        Promise.resolve().then(task).catch(function(){});
      }, ms || configView.pollMs);
      return function(){ stop = true; clearInterval(t); };
    }
    var p = c.createPoller({
      intervalMs: ms || configView.pollMs,
      maxBackoffMs: 32000,
      maxFailures: 4,
      setTimeout: (typeof setTimeout === "function" ? setTimeout : undefined),
      clearTimeout: (typeof clearTimeout === "function" ? clearTimeout : undefined),
      onDegrade: function(){ state.degraded = true; emit("degrade", state.lastError); },
      onRecover: function(){ state.degraded = false; emit("recover"); },
      task: function(done){
        Promise.resolve().then(task).then(function(d){ done(null, d); }, function(e){
          state.lastError = String(e && e.message || e);
          done(e || true);
        });
      }
    });
    return function(){ try { p.stop(); } catch(e){} };
  }

  function pollStatus(){ return { degraded: state.degraded, lastError: state.lastError }; }

  state.identity = loadIdentity();

  G().ClassFlowCloud = {
    version: "1.2.0",
    config: configView,
    getConfig: getConfig,
    ready: ensureClient,
    getIdentity: function(){ return identity(); },
    setIdentity: setIdentity,
    clearIdentity: clearIdentity,
    checkTeacherCode: checkTeacherCode,
    checkTeacherCodeAsync: checkTeacherCodeAsync,
    isTeacher: teacherOk,
    sendDanmaku: sendDanmaku,
    fetchDanmaku: fetchDanmaku,
    hideDanmaku: hideDanmaku,
    publishQuestion: publishQuestion,
    fetchQuestions: fetchQuestions,
    withdrawQuestion: withdrawQuestion,
    submitAnswer: submitAnswer,
    fetchAnswers: fetchAnswers,
    fetchAnswerKey: fetchAnswerKey,
    saveAnswerKey: saveAnswerKey,
    poll: poll,
    pollStatus: pollStatus,
    on: on
  };
})();
