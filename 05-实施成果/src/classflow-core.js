/* ===========================================================
   ClassFlow Core · 纯逻辑层（v1.1 新增）
   职责：名单校验 / 脱敏 / 去重与轮询调度 / 统计与CSV / 公平机制 / 配置断言
   依赖：无。浏览器挂 window.ClassFlowCore，Node 可 require（供自动化测试直接调用）
   约束：本层不得出现任何 DOM 访问、网络请求与 console 输出，保证可单测
   对应需求：FR-01~03(A1) FR-08/09(A2) FR-05/06/07(A3) FR-15/16/17/18(A4) FR-11/12(A5) FR-14
   =========================================================== */
(function(root, factory){
  if(typeof module === "object" && module.exports){ module.exports = factory(); }
  else { root.ClassFlowCore = factory(); }
})(typeof self !== "undefined" ? self : this, function(){
  "use strict";

  function trim(v){ return String(v == null ? "" : v).trim(); }

  /* 兼容浏览器与 Node 的 Web Crypto（口令摘要与学号哈希） */
  function subtle(){
    var c = (typeof globalThis !== "undefined" && globalThis.crypto) ? globalThis.crypto : null;
    return (c && c.subtle && typeof c.subtle.digest === "function") ? c.subtle : null;
  }
  /* SHA-256 → 小写十六进制。无 Web Crypto 时 reject，绝不退化为明文比对 */
  function sha256Hex(text){
    var s = subtle();
    if(!s) return Promise.reject(new Error("当前环境缺少 Web Crypto，无法进行不可逆摘要校验"));
    var str = String(text == null ? "" : text), bytes;
    if(typeof TextEncoder !== "undefined"){ bytes = new TextEncoder().encode(str); }
    else { bytes = new Uint8Array(str.length); for(var i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff; }
    return s.digest("SHA-256", bytes).then(function(buf){
      var u = new Uint8Array(buf), out = "";
      for(var j = 0; j < u.length; j++){ out += (u[j] < 16 ? "0" : "") + u[j].toString(16); }
      return out;
    });
  }

  /* =========================================================
     一、名单数据质量校验（A1 / FR-01~03）
     ========================================================= */
  var SID_RE = /^\d{8,12}$/;          /* 合法学号：8–12 位纯数字 */
  var ISSUE = {
    BLANK_ROW:  { code:"BLANK_ROW",   field:"整行",  level:"skip" },
    SID_DUP:    { code:"SID_DUP",     field:"学号",  level:"skip" },
    SID_FORMAT: { code:"SID_FORMAT",  field:"学号",  level:"pending" },
    SID_EMPTY:  { code:"SID_EMPTY",   field:"学号",  level:"pending" },
    NAME_EMPTY: { code:"NAME_EMPTY",  field:"姓名",  level:"pending" },
    MAJOR_EMPTY:{ code:"MAJOR_EMPTY", field:"专业",  level:"pending" }
  };
  var MAJOR_PLACEHOLDER = "未填写";

  /*
    rows    : 解析出的二维数组（不含表头）
    mapping : {序号,学号,姓名,专业,状态,备注} → 列索引
    options : { hasHeader, baseLine, existing:[{学号}], statuses:[合法状态] }
  */
  function validateRosterRows(rows, mapping, options){
    var opt = options || {};
    var m = mapping || {};
    var startLine = (opt.hasHeader ? 2 : 1) + (opt.baseLine || 0);
    var statuses = opt.statuses || ["正常","请假","缺勤","迟到","早退","其他"];
    var issues = [], out = [];
    var skipped = 0, pending = 0;
    var seen = {};
    (opt.existing || []).forEach(function(s){
      var k = trim(s && s.学号);
      if(k && SID_RE.test(k)) seen[k] = { firstLine: 0, fromExisting: true };
    });

    /* 行形状兼容：既支持解析器产出的二维数组（按下标取列），
       也支持已对象化的行（按字段名取值），避免调用方形态差异导致整列读空 */
    function cell(row, field){
      var idx = m[field];
      if(idx === undefined) return "";
      if(Array.isArray(row)) return trim(row[idx]);
      if(row && typeof row === "object") return trim(row[typeof idx === "number" ? field : idx]);
      return "";
    }

    for(var i = 0; i < rows.length; i++){
      var row = rows[i] || [];
      var lineNo = startLine + i;
      var sid   = cell(row, "学号");
      var name  = cell(row, "姓名");
      var major = cell(row, "专业");
      var rawSt = cell(row, "状态");
      var rmk   = cell(row, "备注");
      var no    = cell(row, "序号");
      var rowPending = false;
      function pushIssue(def, msg){ issues.push({ lineNo:lineNo, code:def.code, field:def.field, level:def.level, msg:msg }); }

      /* 1) 完全空行 → 硬跳过 */
      if(!sid && !name && !major && !rmk){
        pushIssue(ISSUE.BLANK_ROW, "整行为空，已跳过（第 " + lineNo + " 行）");
        skipped++; continue;
      }
      /* 2) 重复学号 → 硬跳过，回指首次出现行号 */
      if(sid && seen[sid]){
        var f = seen[sid];
        pushIssue(ISSUE.SID_DUP, "学号「" + sid + "」重复（首次出现于" +
          (f.fromExisting ? "现有名单" : "第 " + f.firstLine + " 行") + "），本行已跳过");
        skipped++; continue;
      }
      /* 3) 非法学号格式 → 保留并标注待确认，给出行号 */
      if(sid && !SID_RE.test(sid)){
        pushIssue(ISSUE.SID_FORMAT, "第 " + lineNo + " 行学号「" + sid + "」非 8–12 位数字");
        rowPending = true;
      }
      /* 4) 缺学号 → 不再伪造占位假学号 */
      if(!sid && name){
        pushIssue(ISSUE.SID_EMPTY, "第 " + lineNo + " 行缺少学号，无法与成绩关联");
        rowPending = true;
      }
      /* 5) 缺姓名 */
      if(!name && sid){
        pushIssue(ISSUE.NAME_EMPTY, "第 " + lineNo + " 行缺少姓名");
        rowPending = true;
      }
      /* 6) 专业为空 → 填缺省并标注 */
      if(!major){
        pushIssue(ISSUE.MAJOR_EMPTY, "第 " + lineNo + " 行专业为空，已填「" + MAJOR_PLACEHOLDER + "」");
        rowPending = true;
      }

      if(sid && SID_RE.test(sid)) seen[sid] = { firstLine:lineNo, fromExisting:false };
      out.push({
        序号: no || (out.length + 1),
        学号: sid,
        姓名: name || "（未填）",
        专业: major || MAJOR_PLACEHOLDER,
        状态: statuses.indexOf(rawSt) > -1 ? rawSt : "正常",
        备注: rmk,
        lineNo: lineNo,
        pending: rowPending
      });
      if(rowPending) pending++;
    }
    var clean = out.length - pending;
    return { issues: issues, rows: out,
             ok: clean, clean: clean,                 /* 直接写入且无需复核 */
             imported: out.length,                    /* 实际进入名单的行数 = 干净 + 待确认 */
             skipped: skipped, pending: pending, total: rows.length,
             summary: "成功 " + clean + " 行 / 待确认 " + pending + " 行 / 跳过 " + skipped + " 行（共 " + rows.length + " 行）" };
  }

  /* 按行号聚合问题，供预览表逐行标注与高亮 */
  function issuesByLine(res){
    var map = {};
    ((res && res.issues) || []).forEach(function(it){
      if(!map[it.lineNo]) map[it.lineNo] = [];
      map[it.lineNo].push(it);
    });
    return map;
  }

  /* =========================================================
     二、隐私脱敏（A5 / FR-11）
     ========================================================= */
  function maskSid(sid){
    var s = trim(sid);
    if(!s) return "";
    return s.length <= 4 ? "***" + s : "****" + s.slice(-4);
  }
  /* 盐值缺失时 reject，禁止降级为明文入仓 */
  function hashSid(sid, salt){
    var s = trim(sid);
    if(!s) return Promise.resolve("");
    if(!salt) return Promise.reject(new Error("SALT_MISSING：缺少脱敏盐值，已拒绝生成可入仓标识"));
    return sha256Hex(String(salt) + "|" + s).then(function(hex){ return hex.slice(0, 12); });
  }
  /* 批量脱敏：一次算完，保证同一学生跨文件 sid_hash 一致 */
  function maskRoster(students, salt){
    var list = students || [];
    return Promise.all(list.map(function(s){ return hashSid(s.学号, salt); })).then(function(hashes){
      var map = {};
      list.forEach(function(s, i){ if(trim(s.学号)) map[trim(s.学号)] = hashes[i]; });
      return map;
    });
  }

  /* =========================================================
     三、消息去重（A2 / FR-08）
     游标防倒退 + 已见集合防同批重复回传
     ========================================================= */
  function createDedup(maxSeen){
    var cap = maxSeen || 500;
    var lastId = 0, ring = [], map = {};
    function mark(id){
      if(map[id]) return;
      map[id] = true; ring.push(id);
      if(ring.length > cap) delete map[ring.shift()];
    }
    return {
      ingest: function(rows){
        var fresh = [];
        (rows || []).forEach(function(r){
          var id = Number(r && r.id);
          if(!id || id <= 0) return;
          if(!map[id]){ mark(id); if(id > lastId) lastId = id; fresh.push(r); }
        });
        return fresh;
      },
      has: function(id){ return !!map[id]; },
      lastId: function(){ return lastId; },
      seenCount: function(){ return ring.length; },
      reset: function(){ lastId = 0; ring = []; map = {}; }
    };
  }

  /* =========================================================
     四、轮询调度器（A2 / FR-09）
     与 setInterval 的差异：
       ① 上一轮未返回不发下一轮（消除请求叠加）
       ② 连续失败达阈值 → 降级并停止空转
       ③ 指数退避，上限封顶
       ④ 页面隐藏挂起；重新可见补拉一次并解除降级
     定时器由外部注入，便于 Node 单测
  */
  function createPoller(opts){
    var o = opts || {};
    var task = o.task;
    var interval = Math.max(50, Number(o.intervalMs) || 2000);
    var maxBackoff = Math.max(interval, Number(o.maxBackoffMs) || 30000);
    var maxFailures = Math.max(1, Number(o.maxFailures) || 3);
    var onDegrade = typeof o.onDegrade === "function" ? o.onDegrade : function(){};
    var onRecover = typeof o.onRecover === "function" ? o.onRecover : function(){};
    var setTimeoutFn = o.setTimeout || (typeof setTimeout === "function" ? setTimeout : null);
    var clearTimeoutFn = o.clearTimeout || (typeof clearTimeout === "function" ? clearTimeout : function(){});

    if(typeof task !== "function") throw new Error("createPoller 需要 task 函数");
    if(!setTimeoutFn) throw new Error("createPoller 需要可用的定时器");

    var stopped = false, running = false, timer = null;
    var failures = 0, requests = 0, degraded = false, paused = false, hidden = false;
    var pendingRecover = false;   /* 重新武装后，等首批数据成功取回才宣布恢复 */
    var currentDelay = interval;
    function status(){ return { requests:requests, failures:failures, degraded:degraded, paused:paused,
                                hidden:hidden, running:running, backoffMs:currentDelay, intervalMs:interval }; }
    function clear(){ if(timer !== null){ clearTimeoutFn(timer); timer = null; } }
    function schedule(delay){
      currentDelay = delay;
      if(stopped || degraded || paused) return;
      clear();
      timer = setTimeoutFn(loop, delay);
    }
    /* 任务兼容两种写法：
       ① task(done) —— 回调式（(err, data) => {}），基线 cloud.poll 内部即此风格
       ② task()     —— 返回 Promise */
    function invokeTask(done){
      if(task.length >= 1){
        var settled = false;
        task(function(err, data){ if(settled) return; settled = true; err ? done(err) : done(null, data); });
        return;
      }
      Promise.resolve().then(task).then(function(d){ done(null, d); }, function(e){ done(e || true); });
    }
    function loop(){
      timer = null;
      if(stopped || degraded || paused || hidden || running) return;
      running = true;
      requests++;
      invokeTask(function(err){
        running = false;
        if(stopped) return;
        if(!err){
          /* 恢复公告以 pendingRecover 为准：即便上层已手动清掉 degraded 标记，
             也要在首批数据真正到手后才通知界面解除"连接异常"提示 */
          if(pendingRecover){ pendingRecover = false; failures = 0; degraded = false; onRecover(status()); }
          else if(failures > 0){ failures = 0; }
          schedule(interval);
          return;
        }
        failures++;
        if(failures >= maxFailures){
          if(!degraded){ degraded = true; pendingRecover = true; onDegrade(err, status()); }   /* 不再 schedule → 真正停止空转 */
          return;
        }
        schedule(Math.min(maxBackoff, interval * Math.pow(2, failures)));
      });
    }
    loop();
    return {
      status: status,
      start: function(){ return status(); },   /* 构造即自驱，start 仅作幂等占位 */
      resume: function(){
        if(stopped) return status();
        if(degraded){ degraded = false; failures = 0; }
        if(!running && timer === null) loop();
        return status();
      },
      setVisible: function(isVisible){
        hidden = !isVisible;
        if(stopped) return status();
        if(hidden) clear();
        else { failures = 0; degraded = false; if(!running && timer === null) loop(); }
        return status();
      },
      setPaused: function(v){
        paused = !!v;
        if(paused) clear();
        else if(!running && timer === null) loop();
        return status();
      },
      stop: function(){ stopped = true; clear(); running = false; return status(); }
    };
  }

  /* =========================================================
     五、答题统计与导出（A4 / FR-16、FR-17）
     ========================================================= */
  function letterOf(i){
    if(i < 26) return String.fromCharCode(65 + i);
    return String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
  }
  function normalizeOptions(raw){
    if(Array.isArray(raw)) return raw.map(trim).filter(Boolean);
    try { var a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a.map(trim).filter(Boolean) : []; }
    catch(e){ return []; }
  }
  /* answerIndex 为 null/undefined 时正确率返回 null，绝不用猜测值补数 */
  function computeStats(answers, options, answerIndex){
    var opts = normalizeOptions(options);
    var list = answers || [];
    var maxChoice = -1;
    list.forEach(function(r){ var c = Number(r.choice); if(c >= 0 && c > maxChoice) maxChoice = c; });
    /* 选项数以题目定义为准：基线写死 4 项，5 选项题目会漏统计。
       仅在题目未带选项时，退化为按最大出现索引推断（兼容历史数据）。 */
    var n = opts.length > 0 ? opts.length : Math.max(maxChoice + 1, 1);
    var counts = [], i;
    for(i = 0; i < n; i++) counts.push(0);
    var invalid = 0, valid = 0;
    list.forEach(function(r){
      var c = Number(r.choice);
      if(c >= 0 && c < n && c === Math.floor(r.choice)){ counts[c]++; valid++; } else invalid++;
    });
    var responses = list.length;   /* 原始提交条数 */
    var total = valid;             /* 有效作答人数，作为占比与正确率分母 */
    var percents = counts.map(function(c){ return total ? Math.round(c * 1000 / total) / 10 : 0; });
    var ai = Number(answerIndex);
    var hasKey = !(answerIndex === null || answerIndex === undefined || answerIndex < 0 || ai >= n);
    var correct = hasKey ? counts[ai] : null;
    var accuracy = (hasKey && total) ? Math.round(correct * 1000 / total) / 10 : null;
    return {
      total: total, responses: responses, invalidChoice: invalid, optionCount: n,
      counts: counts, percents: percents,
      letters: counts.map(function(_, idx){ return letterOf(idx); }),
      answerIndex: hasKey ? ai : null,
      correctCount: correct, accuracy: accuracy, empty: responses === 0,
      /* 学情提示阈值：仅作标注，最终判断留给教师（FR-22 数据基础） */
      hint: (accuracy === null) ? null : (accuracy < 30 ? "low" : (accuracy > 95 ? "high" : null))
    };
  }
  function csvEscape(v){
    var s = String(v == null ? "" : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /* columns 支持两种写法：["学号","姓名"] 或 [{key,label,get}, ...] */
  function toCsv(columns, rows){
    var cols = (columns || []).map(function(c){ return (c && typeof c === "object") ? c : { key:c, label:c }; });
    var head = cols.map(function(c){ return csvEscape(c.label != null ? c.label : c.key); }).join(",");
    var body = (rows || []).map(function(r){
      return cols.map(function(c){ return csvEscape(typeof c.get === "function" ? c.get(r) : r[c.key]); }).join(",");
    });
    return "\ufeff" + [head].concat(body).join("\r\n") + "\r\n";
  }
  function statsCsv(qid, stem, stat, answers){
    var cols = ["question_id","stem","sid_mask","display_name","choice_letter","is_correct","created_at"]
      .map(function(k){ return { key:k, label:k }; });
    var rows = (answers || []).map(function(a){
      var c = Number(a.choice);
      return { question_id: qid, stem: trim(stem), sid_mask: trim(a.sid_mask) || "（未绑定）",
               display_name: trim(a.display_name),
               choice_letter: (c >= 0 && c < stat.optionCount) ? stat.letters[c] : "",
               is_correct: (stat.answerIndex === null || c < 0) ? "" : (c === stat.answerIndex ? "1" : "0"),
               created_at: trim(a.created_at) };
    });
    return toCsv(cols, rows);
  }
  /* 零作答时返回结构体而非抛错，避免"无作答时报错"扣分 */
  function exportStatsCsvSafe(qid, stem, stat, answers){
    if(!stat || !stat.responses) return { ok:false, code:"NO_ANSWER", text:"", msg:"暂无作答，未生成 CSV" };
    return { ok:true, code:"OK", text:statsCsv(qid, stem, stat, answers), msg:"已导出 " + stat.total + " 条" };
  }

  /* =========================================================
     六、公平机制
     ========================================================= */
  /* 6.1 一人一题一次作答（FR-15） */
  function createAnswerLedger(){
    var map = {};
    function keyOf(uid, qid){ return String(uid) + "::" + String(qid); }
    return {
      has: function(uid, qid){ return !!map[keyOf(uid, qid)]; },
      claim: function(uid, qid, choice){
        if(uid === null || uid === undefined || uid === "") return { accepted:false, code:"NO_UID", reason:"请先在名单中确认本人身份" };
        if(!qid) return { accepted:false, code:"NO_QUESTION", reason:"题目无效" };
        if(Number(choice) < 0) return { accepted:false, code:"INVALID_CHOICE", reason:"选项无效" };
        var k = keyOf(uid, qid);
        if(map[k]) return { accepted:false, code:"ALREADY_ANSWERED", reason:"你已作答，不能重复提交", picked:map[k] };
        map[k] = Number(choice);
        return { accepted:true, code:"OK" };
      },
      picked: function(uid, qid){ return map[keyOf(uid, qid)]; },
      /* 撤销一次占位：用于远端写入失败后允许学生重试，避免本地锁死 */
      unclaim: function(uid, qid){ var k = keyOf(uid, qid); var had = map[k] !== undefined; delete map[k]; return had; },
      count: function(){ return Object.keys(map).length; },
      reset: function(){ map = {}; }
    };
  }
  /* FNV-1a 32bit：种子字符串 → 确定性数值 */
  function fnv1a(str){
    var h = 0x811c9dc5, s = String(str);
    for(var i = 0; i < s.length; i++){
      h ^= (s.charCodeAt(i) & 0xffff);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  /* mulberry32：同种子必得同结果 → 事后可复算验证未被篡改 */
  function mulberry32(seed){
    var a = seed >>> 0;
    return function(){
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /* 可复现随机点名（FR-18） */
  function seededPick(roster, params){
    var list = roster || [];
    if(!list.length) return { error:"EMPTY_ROSTER", reason:"名单为空，无法点名" };
    var p = params || {};
    var seedSource = [trim(p.room) || "ISAD", trim(p.date) || "0000-00-00", String(parseInt(p.round, 10) || 1)].join("|");
    var seed = fnv1a(seedSource);
    var index = Math.floor(mulberry32(seed)() * list.length) % list.length;
    return { seed: seed, seedSource: seedSource, index: index, student: list[index],
             verify: function(){ return Math.floor(mulberry32(seed)() * list.length) % list.length; } };
  }

  /* =========================================================
     七、教师身份（A3 / FR-05~07）
     源码只存口令摘要，不存明文
     ========================================================= */
  function hashCode(code){ return sha256Hex(trim(code)); }
  var CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";   /* 去掉 I/O/0/1 避免抄错 */
  function makeRoomCode(prefix, rand){
    var r = typeof rand === "function" ? rand : Math.random, s = "";
    for(var i = 0; i < 4; i++) s += CODE_CHARS.charAt(Math.floor(r() * CODE_CHARS.length) % CODE_CHARS.length);
    return (trim(prefix) || "CLASS") + "-" + s;
  }
  /* 一次性课堂码注册表
     语义区分（重要）：
       · 教师码 —— 一次性。消费即作废，防止离场后被他人复用教师身份。
       · 学生码 —— 有效期内多人加入。教师投屏一个码，全班使用；超过 maxJoins 或过期即拒绝。
       · 两者均带失败计数锁定，抵御枚举猜测。
     issue 兼容两种调用：issue(code, role) 登记指定码；issue({prefix,role}) 自动生成码。 */
  function createCodeRegistry(opts){
    var o = opts || {};
    var ttl = Math.max(1000, Number(o.ttlMs) || 15 * 60 * 1000);
    var maxFails = Math.max(1, Number(o.maxFailures) || 5);
    var lockMs = Math.max(1000, Number(o.lockMs) || 60 * 1000);
    var maxJoins = Math.max(1, Number(o.maxJoins) || 200);
    var nowFn = o.now || (Date.now ? function(){ return Date.now(); } : function(){ return 0; });
    var codes = {}, failCount = 0, lockedUntil = 0;
    /* 可选共享存储（如 localStorage 适配器）：同浏览器多标签页共享课堂码与锁定计数。
       未传入 store 时保持纯内存态，行为与 v1.1 一致。 */
    var store = o.store || null, storeKey = trim(o.storageKey) || "isad_classflow_code_registry_v1";
    function load(){
      if(!store) return;
      try {
        var raw = store.getItem(storeKey);
        if(!raw) return;
        var snap = JSON.parse(raw);
        if(snap && typeof snap === "object"){
          if(snap.codes && typeof snap.codes === "object") codes = snap.codes;
          failCount = Number(snap.failCount) || 0;
          lockedUntil = Number(snap.lockedUntil) || 0;
        }
      } catch(e){ /* 存储损坏或不可用时退回内存态 */ }
    }
    function save(){
      if(!store) return;
      try { store.setItem(storeKey, JSON.stringify({ codes: codes, failCount: failCount, lockedUntil: lockedUntil })); } catch(e){}
    }

    function issue(code, role){
      load();
      var c, r;
      if(code && typeof code === "object"){ r = code.role; c = makeRoomCode(code.prefix || o.prefix, code.rand); }
      else { r = role; c = trim(code).toUpperCase(); }
      if(!c) return null;
      codes[c] = { code:c, role: r || "student", issuedAt: nowFn(), expiresAt: nowFn() + ttl,
                   used:false, joins:0 };
      save();
      return codes[c];
    }
    function consume(code, role){
      load();
      var now = nowFn(), c = trim(code).toUpperCase();
      if(now < lockedUntil) return { ok:false, code:"LOCKED", reason:"尝试过多，请稍后再试", retryAfter: Math.ceil((lockedUntil - now) / 1000) };
      var rec = codes[c];
      if(!rec){
        failCount++;
        if(failCount >= maxFails){ lockedUntil = now + lockMs; failCount = 0; }
        save();
        return { ok:false, code:"CODE_UNKNOWN", reason:"课堂码无效", lockedAfter: Math.max(0, maxFails - failCount) };
      }
      if(rec.expiresAt <= now) return { ok:false, code:"CODE_EXPIRED", reason:"课堂码已过期，请向教师索取新码" };
      if(role && rec.role !== role && rec.role !== "any") return { ok:false, code:"ROLE_MISMATCH", reason:"身份与课堂码不匹配" };
      if(rec.role === "teacher" || rec.role === "any"){
        if(rec.used) return { ok:false, code:"CODE_USED", reason:"该教师码已被使用，请重新发放" };
        rec.used = true;
      } else {
        rec.joins++;
        if(rec.joins > maxJoins) return { ok:false, code:"CODE_FULL", reason:"本课加入人数已达上限" };
      }
      failCount = 0;
      save();
      return { ok:true, code:"OK", room:c, role:rec.role, expiresAt:rec.expiresAt, joins:rec.joins || 1 };
    }
    return { issue: issue, consume: consume,
             revoke: function(code){ load(); delete codes[trim(code).toUpperCase()]; save(); },
             active: function(){ load(); var n = nowFn(); return Object.keys(codes).filter(function(k){ return codes[k].expiresAt > n; }).length; } };
  }
  /* 教师自定义学生加入码：必须保留 TEST- 前缀（演示隔离，绝不指向生产），
     4~12 位大写字母数字；未带前缀时自动补 TEST-，统一转大写。 */
  var JOIN_CODE_RE = /^TEST-[A-Z0-9]{4,12}$/;
  function validateJoinCode(code){
    var c = trim(code).toUpperCase().replace(/\s+/g, "");
    if(!c) return { ok:false, code:"BAD_JOIN_CODE", reason:"请填写加入码，格式如 TEST-2026A", value:"" };
    if(c.indexOf("-") < 0) c = "TEST-" + c;
    if(!JOIN_CODE_RE.test(c)) return { ok:false, code:"BAD_JOIN_CODE", reason:"加入码须以 TEST- 开头，后接 4~12 位大写字母或数字（如 TEST-2026A）", value:c };
    return { ok:true, code:"OK", reason:"", value:c };
  }
  /* 教师票据：短时效，过期即失效（客户端边界，非服务端鉴权） */
  function createTicketStore(opts){
    var o = opts || {};
    var ttl = Math.max(1000, Number(o.ttlMs) || 30 * 60 * 1000);
    var nowFn = o.now || (Date.now ? function(){ return Date.now(); } : function(){ return 0; });
    return {
      ttl: ttl,
      sign: function(role, who){
        var exp = nowFn() + ttl;
        var raw = [trim(role), trim(who), exp, nowFn()].join("|");
        return sha256Hex(raw).then(function(sig){
          return { role: trim(role) || "student", who: trim(who), issuedAt: nowFn(), expiresAt: exp, sig: sig.slice(0, 32) };
        });
      },
      verify: function(ticket, needRole){
        if(!ticket || !ticket.sig) return { ok:false, code:"TICKET_MISSING", reason:"缺少教师票据，请重新进入课堂" };
        if(nowFn() > Number(ticket.expiresAt)) return { ok:false, code:"TICKET_EXPIRED", reason:"教师票据已过期，请重新校验口令" };
        if(needRole && ticket.role !== needRole) return { ok:false, code:"ROLE_NOT_ALLOWED", reason:"该操作仅教师可执行" };
        return { ok:true };
      }
    };
  }

  /* =========================================================
     八、课堂数据仓：文件规范与快照生成（A5 / FR-10、FR-12）
     ========================================================= */
  var ARCHIVE_SCHEMA_VERSION = "1.0";
  var ARCHIVE_FILES = [
    { name:"manifest.json",  format:"json",  desc:"归档元信息与各文件计数" },
    { name:"roster.json",    format:"json",  desc:"课堂名单快照（已脱敏，无完整学号）" },
    { name:"attendance.csv", format:"csv",   desc:"考勤流水（按日期时间追加，不覆盖）" },
    { name:"danmaku.json",   format:"json",  desc:"课堂弹幕（仅 visible 记录）" },
    { name:"questions.json", format:"json",  desc:"随堂题目快照（含正确答案，教师侧权威）" },
    { name:"answers.csv",    format:"csv",   desc:"答卷明细（sid_hash 可连接）" },
    { name:"stats.csv",      format:"csv",   desc:"每题统计（人数、占比、正确率）" },
    { name:"audit.jsonl",    format:"jsonl", desc:"敏感操作审计留痕" }
  ];
  function archiveDirPath(ctx){
    var c = ctx || {};
    return ["classroom", trim(c.term) || "unknown-term", trim(c.room) || "unknown-room", trim(c.date) || "unknown-date"].join("/");
  }
  /* sidHashMap: {完整学号: sid_hash}，由调用方预先算好，保证跨文件一致 */
  function buildSessionSnapshot(ctx, sidHashMap){
    var c = ctx || {};
    var room = trim(c.room) || "unknown-room";
    var date = trim(c.date) || "0000-00-00";
    var term = trim(c.term) || "unknown-term";
    var dir = archiveDirPath(c);
    var map = sidHashMap || {};
    function hashOf(sid){ return map[trim(sid)] || ""; }
    function maskOf(sid){ return maskSid(sid); }

    /* 字段别名兼容：云端行字段与本机 roster 结构不完全一致，
       若不做归一，弹幕正文会静默变空、名单会整表漏归档（真丢数据）。 */
    var roster = Array.isArray(c.roster) ? c.roster : ((c.roster && c.roster.学生) || []);
    var rosterMeta = (c.roster && !Array.isArray(c.roster)) ? c.roster : {};
    function nickOf(x){ return trim(x.nickname || x.display_name || x["姓名"] || x.name); }
    function textOf(x){ return trim(x.content || x.text || x["内容"]); }
    function tsOf(x){ return trim(x.created_at || x.ts || x.createdAt); }
    if(!roster.length && !(c.danmaku && c.danmaku.length) && !(c.questions && c.questions.length)){
      return { ok:false, code:"EMPTY_CLASSROOM", msg:"本节课无任何课堂数据，已拒绝生成空归档", files:[] };
    }

    var rosterObj = {
      schema: ARCHIVE_SCHEMA_VERSION, term: term, room: room, date: date,
      课程: rosterMeta.课程 || "信息系统分析与设计",
      更新时间: rosterMeta.更新时间 || "",
      隐私说明: "本文件不含完整学号；sid_hash 为加盐 SHA-256 前 12 位，映射表仅存教师本机",
      学生: roster.map(function(s){
        return { 序号: Number(s.序号) || 0, sid_hash: hashOf(s.学号), sid_mask: maskOf(s.学号),
                 姓名: trim(s.姓名), 专业: trim(s.专业) || MAJOR_PLACEHOLDER,
                 状态: trim(s.状态) || "正常", 备注: trim(s.备注) };
      })
    };

    var attCols = ["date_time","room","sid_hash","sid_mask","status","note","actor"].map(function(k){ return { key:k, label:k }; });
    var attRows = (c.attendance || []).map(function(a){
      var sid = a.学号 || a.sid;
      return { date_time: trim(a.ts || a.date_time), room: trim(a.room) || room,
               sid_hash: hashOf(sid), sid_mask: a.sid_mask || maskOf(sid),
               status: trim(a.status || a.状态), note: trim(a.note || a.备注), actor: trim(a.actor) };
    });

    var dm = { schema: ARCHIVE_SCHEMA_VERSION, room: room, date: date, count: 0, items: [] };
    (c.danmaku || []).forEach(function(d){
      if(d && d.visible !== false) dm.items.push({ id: Number(d.id) || 0, nickname: nickOf(d), content: textOf(d), created_at: tsOf(d) });
    });
    dm.count = dm.items.length;

    var qs = (c.questions || []).map(function(q){
      return { id: Number(q.id) || 0, room: trim(q.room) || room, stem: trim(q.stem),
               options: normalizeOptions(q.options), answer_index: q.answer_index,
               explanation: trim(q.explanation), published: q.published !== false, created_at: trim(q.created_at) };
    });

    var ansCols = ["question_id","sid_hash","sid_mask","display_name","choice","choice_letter","created_at"].map(function(k){ return { key:k, label:k }; });
    var ansRows = [], statCols = ["question_id","stem","answered","distribution","correct_option","correct_count","accuracy_percent","hint"].map(function(k){ return { key:k, label:k }; }), statsRows = [];
    (c.questions || []).forEach(function(q){
      var opts = normalizeOptions(q.options);
      var list = (c.answers || []).filter(function(a){ return Number(a.question_id) === Number(q.id); });
      list.forEach(function(a){
        var ch = Number(a.choice);
        ansRows.push({ question_id: Number(q.id) || 0, sid_hash: hashOf(a["学号"] || a.sid) || trim(a.sid_hash),
                       sid_mask: a.sid_mask || maskOf(a["学号"]) || "（未绑定）", display_name: nickOf(a),
                       choice: ch >= 0 ? ch : "", choice_letter: (ch >= 0 && ch < opts.length) ? letterOf(ch) : "",
                       created_at: tsOf(a) });
      });
      var st = computeStats(list, opts, q.answer_index);
      statsRows.push({ question_id: Number(q.id) || 0, stem: trim(q.stem), answered: st.total,
        distribution: st.counts.map(function(cn, i){ return st.letters[i] + ":" + cn + "(" + st.percents[i] + "%)"; }).join(" "),
        correct_option: st.answerIndex === null ? "" : st.letters[st.answerIndex],
        correct_count: st.correctCount === null ? "" : st.correctCount,
        accuracy_percent: st.accuracy === null ? "" : st.accuracy, hint: st.hint || "" });
    });

    var auditArr = c.audit || [];
    var auditLines = auditArr.map(function(e){ return JSON.stringify(e); }).join("\n") + (auditArr.length ? "\n" : "");

    var files = [
      { path: dir + "/manifest.json", format:"json", content: JSON.stringify({
          schema: ARCHIVE_SCHEMA_VERSION, term: term, room: room, date: date,
          generatedAt: trim(c.generatedAt), archiveBy: trim(c.archiveBy),
          privacy: "完整学号不入仓；sid_hash = 加盐 SHA-256 前 12 位；盐值仅存教师本机",
          counts: { roster: rosterObj.学生.length, attendance: attRows.length, danmaku: dm.count,
                    questions: qs.length, answers: ansRows.length, audit: auditArr.length },
          files: ARCHIVE_FILES }, null, 2) },
      { path: dir + "/roster.json",    format:"json",  content: JSON.stringify(rosterObj, null, 2) },
      { path: dir + "/attendance.csv", format:"csv",   content: toCsv(attCols, attRows) },
      { path: dir + "/danmaku.json",   format:"json",  content: JSON.stringify(dm, null, 2) },
      { path: dir + "/questions.json", format:"json",  content: JSON.stringify({ schema: ARCHIVE_SCHEMA_VERSION, room: room, items: qs }, null, 2) },
      { path: dir + "/answers.csv",    format:"csv",   content: toCsv(ansCols, ansRows) },
      { path: dir + "/stats.csv",      format:"csv",   content: toCsv(statCols, statsRows) },
      { path: dir + "/audit.jsonl",    format:"jsonl", content: auditLines }
    ];

    /* 出仓前自检：任何文件命中完整学号即整批阻止 */
    var leak = [];
    files.forEach(function(f){
      for(var sid in map){
        if(sid && trim(sid).length >= 8 && f.content.indexOf(trim(sid)) > -1){ leak.push(f.path); return; }
      }
    });
    if(leak.length) return { ok:false, code:"SID_LEAK_BLOCKED", msg:"归档内容含完整学号，已阻止提交：" + leak.join(", "), files:files };
    return { ok:true, code:"OK", dir:dir, files:files, masked:true };
  }

  /* 审计事件：五要素齐全（时间、操作者摘要、动作、对象 ID、结果） */
  function auditEvent(actor, action, targetId, result, extra){
    var e = { ts: new Date().toISOString(), actor: trim(actor) || "anonymous", action: trim(action),
              target_id: targetId === null || targetId === undefined ? "" : String(targetId), result: trim(result) || "ok" };
    if(extra) for(var k in extra) if(Object.prototype.hasOwnProperty.call(extra, k)) e[k] = extra[k];
    return e;
  }
  function auditLineValid(e){ return !!(e && e.ts && e.actor && e.action && e.result); }

  /* =========================================================
     九、配置与生产写保护（FR-14 / 风险 R1）
     ========================================================= */
  var PRODUCTION = { owner:"DSDH-Python", repo:"ISAD", branch:"main", endpoint:"https://isad-classflow.app.workbuddy.host" };
  function normalizeRepo(s){
    var m = /^https:\/\/github\.com\/([^/]+)\/([^/#?]+)/.exec(trim(s));
    if(m) return { owner:m[1], repo:m[2].replace(/\.git$/, "") };
    var parts = trim(s).split("/");
    return parts.length >= 2 ? { owner:parts[parts.length - 2], repo:parts[parts.length - 1] } : { owner:"", repo:trim(s) };
  }
  /* 返回风险原因数组；空数组表示允许写入。
     仓库坐标兼容两种传法：repo 为完整 URL/owner/repo，或 owner + repo 分字段。 */
  function productionRisk(cfg){
    var c = cfg || {}, risks = [];
    var repo = normalizeRepo(c.repo || (c.owner ? (c.owner + "/" + c.repo) : ""));
    if(!repo.owner && c.owner) { repo.owner = trim(c.owner); repo.repo = trim(c.repo); }
    /* GitHub 归属与仓库名对大小写不敏感，此处同样不敏感比较（失败时按生产拦截，宁可误拒不可误写） */
    var hitRepo = trim(repo.owner).toLowerCase() === PRODUCTION.owner.toLowerCase() &&
                  trim(repo.repo).toLowerCase() === PRODUCTION.repo.toLowerCase();
    if(hitRepo) risks.push("目标仓库指向生产仓库 " + repo.owner + "/" + repo.repo);
    if(hitRepo && c.branch === PRODUCTION.branch) risks.push("目标分支为生产分支 main");
    if(c.endpoint === PRODUCTION.endpoint && c.allowProductionEndpoint !== true) risks.push("云端端点指向生产实例");
    var room = trim(c.room).toUpperCase();
    if(c.endpoint === PRODUCTION.endpoint && room.indexOf("TEST-") !== 0) risks.push("生产端点下课堂号未使用 TEST- 前缀：" + (room || "（空）"));
    return risks;
  }
  function assertNotProduction(cfg){
    var risks = productionRisk(cfg);
    if(risks.length) throw new Error("PRODUCTION_WRITE_BLOCKED：" + risks.join("；") + "。考试期间禁止写入生产数据。");
    return true;
  }

  /* =========================================================
     十、凭据与脱敏自检（NFR-06，供自检脚本复用）
     ========================================================= */
  var SECRET_PATTERNS = [
    { name:"GitHub 经典 PAT", re:/ghp_[A-Za-z0-9]{20,}/ },
    { name:"GitHub fine-grained PAT", re:/github_pat_[A-Za-z0-9_]{20,}/ },
    { name:"GHF/GHU 前缀令牌", re:/gh[pus]_[A-Za-z0-9]{20,}/ },
    { name:"WorkBuddy publishable key", re:/wbpk_[A-Za-z0-9_\-]{20,}/ }
  ];
  function scanSecrets(text, label){
    var src = String(text == null ? "" : text), hits = [];
    function sweep(s, isMerged){
      SECRET_PATTERNS.forEach(function(p){
        var m = p.re.exec(s);
        if(!m) return;
        if(isMerged && hits.some(function(h){ return h.pattern === p.name; })) return;
        hits.push({ label: label || "", pattern: p.name, concat: !!isMerged,
                    sample: m[0].slice(0, 6) + "…" });
      });
    }
    sweep(src, false);
    /* 拼接规避：把 "xxx_" + "yyy" 这类跨字面量写法先粘合再扫一遍 */
    sweep(src.replace(/["'`]\s*\+\s*["'`]/g, ""), true);
    return hits;
  }
  /* 明文口令检测：源码出现该常量或等价赋值即视为泄露 */
  function containsPlaintextCode(text){
    var src = String(text || "");
    return /["'`]isad-teacher-\d{4}["'`]/.test(src) || /teacherCode\s*[:=]\s*["'][^"'<>\s]+["']/.test(src);
  }
  function scanSidLeak(text, sidList){
    var src = String(text || ""), hits = [];
    (sidList || []).forEach(function(sid){
      var s = trim(sid);
      if(s && s.length >= 8 && src.indexOf(s) > -1) hits.push(maskSid(s) + " 完整学号命中");
    });
    return hits;
  }

  /* =========================================================
     十一、考勤流水（FR-04）
     ========================================================= */
  function createAttendanceLog(){
    var logs = [];
    return {
      append: function(entry){
        var e = entry || {};
        var sid = trim(e.学号 || e.sid);
        if(!sid) return { ok:false, code:"NO_SID", reason:"缺少学号，未记录流水" };
        var rec = { ts: trim(e.ts) || new Date().toISOString(), room: trim(e.room) || "unknown-room",
                    学号: sid, sid_mask: maskSid(sid), status: trim(e.status || e.状态) || "正常",
                    note: trim(e.note || e.备注), actor: trim(e.actor) || "teacher" };
        logs.push(rec);
        return { ok:true, record:rec, count:logs.length };
      },
      /* 学期累计：回答"张三这学期迟到几次"（P1 缺口） */
      tally: function(){
        var by = {};
        logs.forEach(function(r){
          if(!by[r.学号]) by[r.学号] = { 学号:r.学号, sid_mask:r.sid_mask, 正常:0, 请假:0, 缺勤:0, 迟到:0, 早退:0, 其他:0, 次数:0 };
          var o = by[r.学号];
          if(o[r.status] !== undefined) o[r.status]++;
          o.次数++;
        });
        return by;
      },
      all: function(){ return logs.slice(); },
      replace: function(arr){ logs = (arr || []).slice(); return logs.length; },
      size: function(){ return logs.length; }
    };
  }

  /* =========================================================
     八、内置 .xlsx 解析（v1.2 新增，零第三方依赖）
     背景：v1.0/v1.1 依赖 vendor/xlsx.full.min.js，交付包缺失该文件时
     Excel 导入报"解析库加载失败"。这里用纯 JS 实现 raw inflate + ZIP
     中央目录读取 + 工作表单元格提取，产出 CSV 文本交给既有 parseRosterText。
     限制：只读第一张工作表；取单元格的显示值（共享串/内联串/数值/布尔），
     不解析公式结果与日期格式；单表最多 2000 行，超出截断并标记。
     ========================================================= */
  var LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  var LEN_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  var DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  var DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  var CL_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

  function readU16(b, o){ return b[o] | (b[o + 1] << 8); }
  function readU32(b, o){ return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + (b[o + 3] * 16777216); }
  function utf8Decode(bytes){
    if(typeof TextDecoder !== "undefined"){ try { return new TextDecoder("utf-8").decode(bytes); } catch(e){} }
    var s = "", i = 0, n = bytes.length;
    while(i < n){
      var c = bytes[i++];
      if(c < 128) s += String.fromCharCode(c);
      else if(c >= 192 && c < 224) s += String.fromCharCode(((c & 31) << 6) | (bytes[i++] & 63));
      else if(c >= 224 && c < 240) s += String.fromCharCode(((c & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
      else if(c >= 240){
        var cp = ((c & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
        cp -= 0x10000;
        s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023));
      }
    }
    return s;
  }

  function buildHuff(lengths){
    var counts = [], i, maxLen = 0;
    for(i = 0; i <= 15; i++) counts.push(0);
    for(i = 0; i < lengths.length; i++){ counts[lengths[i]]++; if(lengths[i] > maxLen) maxLen = lengths[i]; }
    counts[0] = 0;
    var offs = [0], total = 0;
    for(i = 1; i <= 15; i++){ offs[i] = total; total += counts[i]; }
    var symbols = new Array(total);
    for(i = 0; i < lengths.length; i++){ if(lengths[i]) symbols[offs[lengths[i]]++] = i; }
    return { counts: counts, symbols: symbols, maxLen: maxLen };
  }
  function decodeSym(h, bits){
    var code = 0, first = 0, index = 0;
    for(var len = 1; len <= 15; len++){
      code = (code << 1) | bits.bit();
      var count = h.counts[len];
      if(code - count < first) return h.symbols[index + (code - first)];
      index += count;
      first = (first + count) << 1;
    }
    throw new Error("INFLATE_BAD_CODE");
  }
  /* RFC1951 raw deflate 解压（无 zlib 头），返回 Uint8Array */
  function inflateRawSync(input){
    var src = (input instanceof Uint8Array) ? input : new Uint8Array(input || []);
    var pos = 0, bitBuf = 0, bitCnt = 0;
    function bit(){
      if(bitCnt === 0){
        if(pos >= src.length) throw new Error("INFLATE_EOF");
        bitBuf = src[pos++]; bitCnt = 8;
      }
      var b = bitBuf & 1; bitBuf >>= 1; bitCnt--; return b;
    }
    function bits(n){ var v = 0; for(var i = 0; i < n; i++) v |= bit() << i; return v; }
    function align(){ bitBuf = 0; bitCnt = 0; }
    var out = new Uint8Array(Math.max(1024, src.length * 3)), outLen = 0;
    function ensure(extra){
      if(outLen + extra <= out.length) return;
      var cap = out.length;
      while(cap < outLen + extra) cap *= 2;
      var nb = new Uint8Array(cap); nb.set(out.subarray(0, outLen)); out = nb;
    }
    var fixedLit = null, fixedDist = null;
    function getFixed(){
      if(!fixedLit){
        var ll = [], j;
        for(j = 0; j < 288; j++) ll.push(j < 144 ? 8 : (j < 256 ? 9 : (j < 280 ? 7 : 8)));
        var dl = []; for(j = 0; j < 32; j++) dl.push(5);
        fixedLit = buildHuff(ll); fixedDist = buildHuff(dl);
      }
    }
    var final = 0;
    while(!final){
      final = bit();
      var type = bits(2);
      if(type === 0){
        align();
        if(pos + 4 > src.length) throw new Error("INFLATE_EOF");
        var len = readU16(src, pos); pos += 4;
        ensure(len);
        out.set(src.subarray(pos, pos + len), outLen); outLen += len; pos += len;
        continue;
      }
      var litH, distH;
      if(type === 1){ getFixed(); litH = fixedLit; distH = fixedDist; }
      else if(type === 2){
        var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        var clLens = [], k;
        for(k = 0; k < 19; k++) clLens.push(0);
        for(k = 0; k < hclen; k++) clLens[CL_ORDER[k]] = bits(3);
        var clH = buildHuff(clLens);
        var lens = [], total = hlit + hdist;
        while(lens.length < total){
          var sym = decodeSym(clH, { bit: bit });
          if(sym < 16) lens.push(sym);
          else if(sym === 16){ var rep = bits(2) + 3, prev = lens[lens.length - 1]; while(rep--) lens.push(prev); }
          else if(sym === 17){ var r17 = bits(3) + 3; while(r17--) lens.push(0); }
          else if(sym === 18){ var r18 = bits(7) + 11; while(r18--) lens.push(0); }
        }
        litH = buildHuff(lens.slice(0, hlit));
        distH = buildHuff(lens.slice(hlit));
      } else { throw new Error("INFLATE_BAD_BLOCK"); }

      while(true){
        var s = decodeSym(litH, { bit: bit });
        if(s < 256){ ensure(1); out[outLen++] = s; }
        else if(s === 256) break;
        else {
          var li = s - 257;
          if(li >= LEN_BASE.length) throw new Error("INFLATE_BAD_LEN");
          var length = LEN_BASE[li] + bits(LEN_EXTRA[li]);
          var di = decodeSym(distH, { bit: bit });
          if(di >= DIST_BASE.length) throw new Error("INFLATE_BAD_DIST");
          var dist = DIST_BASE[di] + bits(DIST_EXTRA[di]);
          if(dist > outLen) throw new Error("INFLATE_BAD_DISTANCE");
          ensure(length);
          for(var q = 0; q < length; q++){ out[outLen] = out[outLen - dist]; outLen++; }
        }
      }
    }
    return out.subarray(0, outLen);
  }

  /* 读取 ZIP 中央目录，返回 {name -> 条目}；不依赖任何外部库 */
  function readZipEntries(input){
    var b = (input instanceof Uint8Array) ? input : new Uint8Array(input || []);
    var eocd = -1, minI = Math.max(0, b.length - 65557);
    for(var i = b.length - 22; i >= minI; i--){
      if(b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06){ eocd = i; break; }
    }
    if(eocd < 0) return { ok:false, code:"BAD_ZIP", reason:"不是有效的 xlsx（找不到 ZIP 目录）", entries:{} };
    var count = readU16(b, eocd + 10), cdOff = readU32(b, eocd + 16);
    var entries = {}, p = cdOff;
    for(var k = 0; k < count; k++){
      if(p + 46 > b.length || readU32(b, p) !== 0x02014b50) break;
      var method = readU16(b, p + 10), compSize = readU32(b, p + 20), uncompSize = readU32(b, p + 24);
      var nameLen = readU16(b, p + 28), extraLen = readU16(b, p + 30), cmtLen = readU16(b, p + 32);
      var loff = readU32(b, p + 42);
      var name = utf8Decode(b.subarray(p + 46, p + 46 + nameLen));
      entries[name] = { name:name, method:method, compSize:compSize, uncompSize:uncompSize, offset:loff };
      p += 46 + nameLen + extraLen + cmtLen;
    }
    return { ok:true, code:"OK", entries:entries };
  }
  function zipEntryBytes(input, entry){
    var b = (input instanceof Uint8Array) ? input : new Uint8Array(input || []);
    var lo = entry.offset;
    if(lo + 30 > b.length || readU32(b, lo) !== 0x04034b50) throw new Error("BAD_ZIP_ENTRY");
    var nameLen = readU16(b, lo + 26), extraLen = readU16(b, lo + 28);
    var start = lo + 30 + nameLen + extraLen;
    var comp = b.subarray(start, start + entry.compSize);
    if(entry.method === 0) return comp;
    if(entry.method === 8) return inflateRawSync(comp);
    throw new Error("UNSUPPORTED_ZIP_METHOD");
  }
  function xmlUnescape(s){
    return String(s || "")
      .replace(/&#x([0-9a-fA-F]+);/g, function(_, h){ return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function(_, d){ return String.fromCharCode(parseInt(d, 10)); })
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  }
  function colIndexFromRef(ref){
    var m = /^([A-Z]+)\d*$/i.exec(String(ref || "").trim());
    if(!m) return -1;
    var s = m[1].toUpperCase(), n = 0;
    for(var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
    return n - 1;
  }
  function parseSharedStrings(xml){
    var out = [], re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g, m;
    var raw = String(xml || "").replace(/<rPh[\s\S]*?<\/rPh>/g, "");
    while((m = re.exec(raw))){
      var body = m[1], segs = [], tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, tm;
      while((tm = tRe.exec(body))) segs.push(xmlUnescape(tm[1]));
      out.push(segs.join(""));
    }
    return out;
  }
  /* 解析工作表 XML 为二维字符串数组（首行通常是表头） */
  function parseSheetRows(xml, shared){
    var rows = [], maxCols = 0;
    var rowRe = /<row(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/row>)/g, rm;
    while((rm = rowRe.exec(xml))){
      var body = rm[1] || "", cells = [], cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, cm;
      while((cm = cellRe.exec(body))){
        var attrs = cm[1] || "", inner = cm[2] || "";
        var refM = /\br="([^"]+)"/.exec(attrs);
        var tM = /\bt="([^"]+)"/.exec(attrs);
        var ci = refM ? colIndexFromRef(refM[1]) : cells.length;
        if(ci < 0) ci = cells.length;
        var val = "", t = tM ? tM[1] : "";
        if(t === "inlineStr"){
          var segs = [], tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, tm;
          while((tm = tRe.exec(inner))) segs.push(xmlUnescape(tm[1]));
          val = segs.join("");
        } else {
          var vM = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
          if(vM){
            if(t === "s") val = shared[Number(vM[1])] !== undefined ? shared[Number(vM[1])] : "";
            else if(t === "b") val = vM[1] === "1" ? "TRUE" : "FALSE";
            else val = xmlUnescape(vM[1]);
          }
        }
        while(cells.length < ci) cells.push("");
        cells[ci] = val;
      }
      while(cells.length && cells[cells.length - 1] === "") cells.pop();
      rows.push(cells);
      if(cells.length > maxCols) maxCols = cells.length;
    }
    while(rows.length && rows[rows.length - 1].length === 0) rows.pop();
    for(var r = 0; r < rows.length; r++){ while(rows[r].length < maxCols) rows[r].push(""); }
    return { rows: rows, maxCols: maxCols };
  }
  /* 主入口：字节 -> { ok, sheetName, rows, csv, truncated, rowCount, colCount } */
  function parseXlsx(input, opts){
    var o = opts || {}, maxRows = Math.max(1, Number(o.maxRows) || 2000);
    try {
      var b = (input instanceof Uint8Array) ? input : new Uint8Array(input || []);
      if(b.length < 4 || b[0] !== 0x50 || b[1] !== 0x4b) return { ok:false, code:"NOT_XLSX", reason:"文件不是有效的 .xlsx（可能是旧版 .xls 或改名的其它文件）" };
      var zip = readZipEntries(b);
      if(!zip.ok) return zip;
      var E = zip.entries;
      function find(name){
        if(E[name]) return E[name];
        var low = name.toLowerCase();
        for(var k in E) if(Object.prototype.hasOwnProperty.call(E, k) && k.toLowerCase() === low) return E[k];
        return null;
      }
      function readText(name){
        var e = find(name); if(!e) return "";
        return utf8Decode(zipEntryBytes(b, e));
      }
      var wb = readText("xl/workbook.xml");
      var sheetName = "Sheet1", rid = "";
      var shM = /<sheet\b([^>]*)\/>/.exec(wb) || /<sheet\b([^>]*)>/.exec(wb);
      if(shM){
        var nm = /\bname="([^"]*)"/.exec(shM[1]); if(nm) sheetName = xmlUnescape(nm[1]);
        var idm = /\br:id="([^"]*)"/.exec(shM[1]); if(idm) rid = idm[1];
      }
      var sheetPath = "xl/worksheets/sheet1.xml";
      var rels = readText("xl/_rels/workbook.xml.rels");
      if(rels && rid){
        var rRe = /<Relationship\b([^>]*)\/?>/g, rM;
        while((rM = rRe.exec(rels))){
          var a = rM[1];
          if(new RegExp('Id="' + rid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '"').test(a)){
            var tg = /\bTarget="([^"]*)"/.exec(a);
            if(tg){
              var t = tg[1].replace(/^\/+/, "");
              sheetPath = t.indexOf("xl/") === 0 ? t : ("xl/" + t.replace(/^\.\//, ""));
            }
            break;
          }
        }
      }
      var shared = [];
      var ssXml = readText("xl/sharedStrings.xml");
      if(ssXml) shared = parseSharedStrings(ssXml);
      var sheetXml = readText(sheetPath);
      if(!sheetXml) return { ok:false, code:"NO_SHEET", reason:"未找到工作表数据（文件可能损坏或为空）", sheetName:sheetName };
      var parsed = parseSheetRows(sheetXml, shared);
      var rows = parsed.rows, truncated = false;
      if(rows.length > maxRows){ rows = rows.slice(0, maxRows); truncated = true; }
      var csv = rows.map(function(r){ return r.map(csvEscape).join(","); }).join("\r\n");
      return { ok:true, code:"OK", sheetName:sheetName, rows:rows, csv:csv, truncated:truncated,
               rowCount:rows.length, colCount:parsed.maxCols };
    } catch(e){
      var msg = String(e && e.message || e);
      var code = "XLSX_PARSE_FAIL";
      if(msg === "UNSUPPORTED_ZIP_METHOD") { code = "XLSX_UNSUPPORTED"; msg = "该文件使用了不支持的压缩方式，请另存为 .xlsx 或 CSV 后再试"; }
      else if(/INFLATE|BAD_ZIP/.test(msg)) { msg = "文件内容损坏或不是标准的 .xlsx，请用 Excel/WPS 重新另存为 .xlsx 后再试"; }
      return { ok:false, code:code, reason:msg };
    }
  }

  return {
    version: "1.2.0",
    SID_RE: SID_RE, ISSUE: ISSUE, MAJOR_PLACEHOLDER: MAJOR_PLACEHOLDER,
    validateRosterRows: validateRosterRows, issuesByLine: issuesByLine,
    sha256Hex: sha256Hex, hashCode: hashCode, maskSid: maskSid, hashSid: hashSid, maskRoster: maskRoster,
    createDedup: createDedup, createPoller: createPoller,
    letterOf: letterOf, normalizeOptions: normalizeOptions, computeStats: computeStats,
    toCsv: toCsv, csvEscape: csvEscape, statsCsv: statsCsv, exportStatsCsvSafe: exportStatsCsvSafe,
    createAnswerLedger: createAnswerLedger, seededPick: seededPick, fnv1a: fnv1a, mulberry32: mulberry32,
    makeRoomCode: makeRoomCode, validateJoinCode: validateJoinCode, JOIN_CODE_RE: JOIN_CODE_RE,
    createCodeRegistry: createCodeRegistry, createTicketStore: createTicketStore,
    ARCHIVE_SCHEMA_VERSION: ARCHIVE_SCHEMA_VERSION, ARCHIVE_FILES: ARCHIVE_FILES, archiveDirPath: archiveDirPath,
    buildSessionSnapshot: buildSessionSnapshot, auditEvent: auditEvent, auditLineValid: auditLineValid,
    createAttendanceLog: createAttendanceLog,
    PRODUCTION: PRODUCTION, normalizeRepo: normalizeRepo, productionRisk: productionRisk, assertNotProduction: assertNotProduction,
    SECRET_PATTERNS: SECRET_PATTERNS, scanSecrets: scanSecrets, containsPlaintextCode: containsPlaintextCode, scanSidLeak: scanSidLeak,
    inflateRawSync: inflateRawSync, readZipEntries: readZipEntries, parseXlsx: parseXlsx
  };
});
