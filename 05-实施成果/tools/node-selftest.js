/* ===========================================================
   ClassFlow 集成自测（Node 沙箱）
   目的：在浏览器之外验证 config / auth / live / archive 四层与 core、
        cloud 桩件的实际接线是否正确。逻辑层单测见 tools/smoke.js，
        本文件专测「跨模块契约」：身份签发→票据校验→轮询降级→
        作答台账→归档顺序与原子性。
   运行：node tools/node-selftest.js
   说明：本脚本不含任何真实凭据；口令为演示合成串。
   =========================================================== */
"use strict";

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var SRC = path.join(__dirname, "..", "src");
var FILES = ["classflow-core.js", "classflow-config.js", "classflow-auth.js",
             "classflow-live.js", "classflow-archive.js"];

var DEMO_CODE = "CLASSFLOW-DEMO-2026";   /* 演示口令（合成串，非生产凭据；其 SHA-256 即配置层摘要常量） */

var pass = 0, fail = 0, failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; failures.push(name + (extra ? " :: " + extra : "")); console.log("FAIL " + name + (extra ? " :: " + extra : "")); }
}
function eq(name, got, want) { ok(name, String(got) === String(want), "got=" + got + " want=" + want); }
function noThrow(name, fn) {
  try { fn(); ok(name, true); } catch (e) { ok(name, false, "抛出 " + e.message); }
}
function throws(name, fn, wantMsg) {
  try { fn(); ok(name, false, "未抛出异常"); }
  catch (e) { ok(name, !wantMsg || String(e.message).indexOf(wantMsg) > -1, "实际抛出：" + e.message); }
}

/* ---------- 可控定时器：不依赖真实时间推进轮询 ---------- */
function makeTimers() {
  var q = [], seq = 1;
  return {
    setTimeout: function (fn, ms) { var id = seq++; q.push({ id: id, fn: fn, ms: ms || 0 }); return id; },
    clearTimeout: function (id) { q = q.filter(function (x) { return x.id !== id; }); },
    count: function () { return q.length; },
    /* 按 FIFO 执行至多 n 个到期回调；执行期间新入队的排到下一批 */
    run: function (n) {
      var limit = (n === undefined ? q.length : n), ran = 0;
      while (q.length && ran < limit) {
        var batch = q.splice(0, q.length);
        for (var i = 0; i < batch.length; i++) { try { batch[i].fn(); } catch (e) { /* 桩件异常不计入判定 */ } }
        ran += batch.length;
      }
      return ran;
    }
  };
}

/* ---------- 浏览器环境桩件 ---------- */
function kvStore(init) {
  var m = Object.assign({}, init || {});
  return {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
    setItem: function (k, v) { m[k] = String(v); },
    removeItem: function (k) { delete m[k]; },
    clear: function () { m = {}; },
    keys: function () { return Object.keys(m); },
    raw: function () { return m; }
  };
}

/* 云端桩件：模拟三表读写与列级权限失败 */
function makeCloud(stub) {
  var c = {
    log: { send: [], submit: [], hide: [], withdraw: [] },
    dm: stub.dm || [], q: stub.q || [], answers: stub.answers || [],
    failDm: 0, failQ: 0, failSubmit: false, nextId: 100,
    fetchDanmaku: function (since) {
      if (c.failDm > 0) { c.failDm--; return Promise.reject(new Error("MOCK_DM_DOWN")); }
      return Promise.resolve(c.dm.filter(function (r) { return r.id > (Number(since) || 0); }));
    },
    fetchQuestions: function (since) {
      if (c.failQ > 0) { c.failQ--; return Promise.reject(new Error("MOCK_Q_DOWN")); }
      return Promise.resolve(c.q.filter(function (r) { return r.id > (Number(since) || 0); }));
    },
    sendDanmaku: function (o) { c.log.send.push(o); return Promise.resolve({ id: ++c.nextId }); },
    publishQuestion: function (o) { c.log.withdraw.push; o.id = ++c.nextId; c.q.push(o); return Promise.resolve({ id: o.id }); },
    withdrawQuestion: function (id) { c.log.withdraw.push(id); return Promise.resolve({ ok: true, id: id }); },
    submitAnswer: function (o) {
      if (c.failSubmit) { return Promise.reject(new Error("MOCK_SUBMIT_DOWN")); }
      c.log.submit.push(o); c.answers.push(Object.assign({ id: ++c.nextId }, o));
      return Promise.resolve({ ok: true });
    },
    fetchAnswers: function (qid) {
      return Promise.resolve(c.answers.filter(function (a) { return Number(a.question_id) === Number(qid); }));
    },
    hideDanmaku: function (id) { c.log.hide.push(id); return Promise.resolve({ ok: true }); }
  };
  return c;
}

/* GitHub Contents API 桩件 */
function makeFetch(stub) {
  var f = { calls: [], puts: [] };
  f.impl = function (url, opt) {
    f.calls.push({ url: url, method: (opt && opt.method) || "GET" });
    var isPut = opt && opt.method === "PUT";
    var m = /\/contents\/(.+)$/.exec(String(url).split("?")[0]);
    var p = m ? m[1] : "";
    if (isPut) {
      if (stub && stub.failPath && p.indexOf(stub.failPath) > -1) {
        return Promise.resolve({ ok: false, status: 500, text: function () { return Promise.resolve("server error"); } });
      }
      f.puts.push(p);
      return Promise.resolve({ ok: true, status: 201, json: function () { return Promise.resolve({ content: { sha: "sha-" + f.puts.length } }); } });
    }
    if (stub && stub.shaNotFound) return Promise.resolve({ ok: false, status: 404 });
    return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ sha: "old-sha" }); } });
  };
  return f;
}

/* ---------- 组装一个可用的沙箱 ---------- */
function makeSandbox(opt) {
  var o = opt || {};
  var timers = makeTimers();
  /* o.local 传对象=初始数据；传已有 kvStore 实例=多标签页共享同一份本地存储 */
  var local = (o.local && typeof o.local.getItem === "function") ? o.local : kvStore(o.local);
  var sess = kvStore(o.session);
  var auditLines = [];
  var events = [];
  var doc = {
    visibilityState: "visible",
    addEventListener: function (n, fn) { events.push({ n: n, fn: fn }); },
    removeEventListener: function (n, fn) { events = events.filter(function (e) { return e.fn !== fn; }); },
    createElement: function () { return { click: function () { }, remove: function () { }, set href(v) { }, get href() { return "blob:x"; } }; },
    body: { appendChild: function () { } }
  };
  var fetchStub = o.fetch || { impl: function () { return Promise.resolve({ ok: false, status: 599, text: function () { return Promise.resolve("no network"); } }); }, puts: [], calls: [] };

  /* Node 的 WebCrypto 会拒绝其它上下文创建的 TypedArray，这里显式转接到宿主 realm */
  var nodeCrypto = require("crypto").webcrypto;
  var box = {
    TextEncoder: TextEncoder, TextDecoder: TextDecoder,
    crypto: {
      subtle: {
        digest: function (algo, bytes) {
          var host = new Uint8Array(bytes.length);
          for (var i = 0; i < bytes.length; i++) host[i] = bytes[i];
          return nodeCrypto.subtle.digest(algo, host);
        }
      },
      getRandomValues: function (arr) {
        var host = new Uint8Array(arr.length);
        nodeCrypto.getRandomValues(host);
        for (var i = 0; i < arr.length; i++) arr[i] = host[i];
        return arr;
      }
    },
    localStorage: local, sessionStorage: sess, document: doc,
    fetch: fetchStub.impl, btoa: function (s) { return Buffer.from(s, "binary").toString("base64"); },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    setInterval: function () { return 0; }, clearInterval: function () { },
    Promise: Promise, JSON: JSON, Date: Date, Math: Math, Object: Object, Array: Array,
    String: String, Number: Number, Boolean: Boolean, RegExp: RegExp, Error: Error,
    Uint8Array: Uint8Array, Buffer: Buffer, console: console,
    URL: { createObjectURL: function () { return "blob:x"; }, revokeObjectURL: function () { } },
    Blob: function () { },
    ClassFlowConfigInject: o.inject || null
  };
  box.self = box; box.window = box; box.globalThis = box;
  var ctx = vm.createContext(box);

  FILES.forEach(function (f) {
    var src = fs.readFileSync(path.join(SRC, f), "utf8");
    vm.runInContext(src, ctx, { filename: f });
  });
  if (o.cloud) box.ClassFlowCloud = o.cloud;

  return {
    box: box, ctx: ctx, timers: timers, local: local, sess: sess, fetchStub: fetchStub,
    core: box.ClassFlowCore, config: box.ClassFlowConfig, auth: box.ClassFlowAuth,
    live: box.ClassFlowLive, archive: box.ClassFlowArchive, doc: doc,
    events: events,
    fireVisibility: function (state) {
      doc.visibilityState = state;
      events.filter(function (e) { return e.n === "visibilitychange"; })
            .forEach(function (e) { try { e.fn(); } catch (err) { } });
    },
    auditCapture: function () { box.ClassFlowAuth.setAuditSink(function (e) { auditLines.push(e); }); return auditLines; }
  };
}

function sleep0() { return new Promise(function (r) { setTimeout(r, 0); }); }
async function settle(s, rounds) {
  for (var i = 0; i < (rounds || 6); i++) { await sleep0(); s.timers.run(20); await sleep0(); }
}

/* =========================================================
   S1 配置层与生产写保护
   ========================================================= */
async function s1() {
  console.log("\n--- S1 配置层 / 生产写保护 ---");
  var s = makeSandbox();
  eq("S1-01 逻辑层已加载", typeof s.core.productionRisk, "function");
  eq("S1-02 配置层版本号", s.config.version, "1.2.0");
  ok("S1-03 加载即执行断言且无风险", s.config.guard.ok === true && s.config.guard.risks.length === 0,
      JSON.stringify(s.config.guard.risks));
  eq("S1-04 默认仓库归属非生产", s.config.CFG.ghOwner, "self-lab-dev");
  ok("S1-05 默认课堂号带 TEST 前缀", /^TEST-/.test(s.config.CFG.defaultRoom), s.config.CFG.defaultRoom);
  ok("S1-06 无发布密钥即离线模式", s.config.offline() === true);
  eq("S1-07 源码不含 publishable key", /wbpk_/.test(fs.readFileSync(path.join(SRC, "classflow-config.js"), "utf8")), "false");
  eq("S1-08 口令摘要长度为 64 位十六进制", /^[0-9a-f]{64}$/.test(s.config.CFG.teacherCodeDigest), "true");
  var d = await s.core.sha256Hex(DEMO_CODE);
  eq("S1-09 演示口令摘要与常量一致", d, s.config.CFG.teacherCodeDigest);
  ok("S1-10 交付物零明文口令", s.core.containsPlaintextCode(fs.readFileSync(path.join(SRC, "classflow-config.js"), "utf8")) === false);
  noThrow("S1-11 默认坐标允许写入", function () { s.config.assertWritable({}); });

  var sp = makeSandbox({ inject: { ghOwner: "DSDH-Python", ghRepo: "ISAD", endpoint: "https://isad-classflow.app.workbuddy.host" } });
  eq("S1-12 注入生产坐标后断言失败", sp.config.guard.ok, "false");
  ok("S1-13 断言列出生产仓库风险", sp.config.guard.risks.length >= 2, JSON.stringify(sp.config.guard.risks));
  throws("S1-14 写入前再断言直接抛错", function () { sp.config.assertWritable({}); }, "PRODUCTION_WRITE_BLOCKED");

  var sg = makeSandbox({});
  delete sg.box.ClassFlowCore;
  var ctx2 = vm.createContext(Object.assign({}, sg.box, { window: null, self: null }));
  console.log("     （core 缺失分支由 smoke.js 否决组覆盖，此处仅记录装配顺序）");
}

/* =========================================================
   S2 身份层端到端
   ========================================================= */
async function s2() {
  console.log("\n--- S2 身份层（口令摘要 → 课堂码 → 票据 → 学号绑定）---");
  var roster = {
    课程: "信息系统分析与设计",
    学生: [
      { 序号: 1, 学号: "9900000001", 姓名: "张三", 专业: "信息资源管理", 状态: "正常" },
      { 序号: 2, 学号: "9900000002", 姓名: "李四", 专业: "信息资源管理", 状态: "正常" }
    ]
  };
  var s = makeSandbox();
  var audit = s.auditCapture();

  var bad = await s.auth.checkTeacherCode("wrong-code");
  eq("S2-01 错误口令被拒", bad.ok, "false");
  eq("S2-02 错误口令错误码", bad.code, "CODE_MISMATCH");
  var empty = await s.auth.checkTeacherCode("   ");
  eq("S2-03 空口令被拒", empty.code, "EMPTY");

  var noTk = s.auth.verify("teacher");
  eq("S2-04 未登录无票据", noTk.code, "TICKET_MISSING");

  var t = await s.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  eq("S2-05 教师进入成功", t.ok, "true");
  ok("S2-06 进入后发放课堂码", /^[A-Z]+-[A-Z0-9]{4}$/.test(t.code || ""), "实际=" + t.code);
  eq("S2-07 票据可校验教师身份", s.auth.verify("teacher").ok, "true");
  eq("S2-08 教师票据不可当学生用", s.auth.verify("student").ok, "false");
  ok("S2-09 盐值已生成", /^[0-9a-f]{32}$/.test(s.auth.salt()), s.auth.salt());
  ok("S2-10 口令明文未进内存快照", JSON.stringify(s.sess.raw()).indexOf(DEMO_CODE) < 0);
  ok("S2-11 进入动作已审计", audit.some(function (e) { return e.action === "session.enter" && e.result === "ok"; }));
  ok("S2-12 审计五要素齐全", audit.every(function (e) { return s.core.auditLineValid(e); }));

  /* 学生用教师投屏的课堂码进入：全班都应能用 */
  var stu1 = await s.auth.enterStudent("TEST-ISAD", "张三", t.code, roster);
  eq("S2-13 学生凭课堂码进入", stu1.ok, "true");
  eq("S2-14 学生自动绑定名单学号", stu1.sid_mask, s.core.maskSid("9900000001"));
  ok("S2-15 绑定后拿到 sid_hash", /^[0-9a-f]{12}$/.test(stu1.sid_hash || ""), stu1.sid_hash);
  ok("S2-16 sid_mask 不含完整学号", String(stu1.sid_mask).indexOf("9900000001") < 0);

  var stu2 = await s.auth.enterStudent("TEST-ISAD", "李四", t.code, roster);
  eq("S2-17 同码可多人加入（学生码非一次性）", stu2.ok, "true");
  eq("S2-18 第二名学生绑定自身学号", stu2.sid_mask, s.core.maskSid("9900000002"));

  var stu3 = await s.auth.enterStudent("TEST-ISAD", "王五", t.code, roster);
  eq("S2-19 名单外姓名标记待绑定", stu3.bound, "null");
  eq("S2-20 名单外仍允许进入但需人工确认", stu3.needBind, "true");

  /* 撤销重发（先做，避免被下面的枚举锁定期干扰） */
  var news = s.auth.revokeCode();
  ok("S2-21 撤销后重新发码", /^[A-Z]+-[A-Z0-9]{4}$/.test(news) && news !== t.code, news);
  var reused = await s.auth.enterStudent("TEST-ISAD", "张三", t.code, roster);
  eq("S2-22 旧码撤销后立即失效", reused.code, "CODE_UNKNOWN");
  var rejoin = await s.auth.enterStudent("TEST-ISAD", "张三", news, roster);
  eq("S2-23 新码可正常加入", rejoin.ok, "true");

  var unknown = await s.auth.enterStudent("TEST-ISAD", "赵六", "TEST-ZZZZ", roster);
  eq("S2-24 未知课堂码被拒", unknown.code, "CODE_UNKNOWN");

  /* 枚举锁定 */
  var locked = { ok: true };
  for (var i = 0; i < 6; i++) locked = await s.auth.enterStudent("TEST-ISAD", "x", "TEST-QQQQ", roster);
  eq("S2-25 连续错误后锁定", locked.code, "LOCKED");

  /* 票据过期：把 sessionStorage 中的过期时间改到过去再恢复 */
  var raw = JSON.parse(s.sess.getItem("isad_classflow_session_v1"));
  raw.expiresAt = Date.now() - 1000;
  s.sess.setItem("isad_classflow_session_v1", JSON.stringify(raw));
  eq("S2-26 过期票据恢复失败", s.auth.restore(), "false");

  /* 名单无重名时应要求手动绑定 */
  var s2b = makeSandbox();
  await s2b.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  var tcode = s2b.auth.who().code;
  var nomatch = await s2b.auth.enterStudent("TEST-ISAD", "不存在的人", tcode, roster);
  eq("S2-26 姓名不在名单需手动绑定", nomatch.needBind, "true");
  var bindOk = await s2b.auth.bindSid("9900000001", roster);
  eq("S2-27 手动绑定成功", bindOk.ok, "true");
  var bindBad = await s2b.auth.bindSid("123", roster);
  eq("S2-28 绑定非法学号被拒", bindBad.code, "SID_NOT_IN_ROSTER");

  /* 非法课堂号 */
  var s2c = makeSandbox();
  var badRoom = await s2c.auth.enterTeacher("bad room!!", "丁老师", DEMO_CODE);
  eq("S2-29 非法课堂号被拒", badRoom.code, "BAD_ROOM");
  var lower = await s2c.auth.enterTeacher("test-isad", "丁老师", DEMO_CODE);
  eq("S2-30 课堂号自动转大写", lower.room, "TEST-ISAD");
}

/* =========================================================
   S3 互动调度层（去重 / 降级自愈 / 台账 / 统计）
   ========================================================= */
async function s3() {
  console.log("\n--- S3 互动层（轮询去重 / 降级自愈 / 一人一题一次 / 统计口径）---");
  var cloud = makeCloud({
    dm: [{ id: 1, nickname: "张三", content: "懂了", visible: true },
         { id: 2, nickname: "李四", content: "没懂", visible: true }],
    q: [{ id: 10, stem: "系统边界", options: ["对", "错"], answer_index: 0 }],
    answers: [{ question_id: 10, choice: 0, sid_mask: "****0001", display_name: "张三", created_at: "t1" },
              { question_id: 10, choice: 1, sid_mask: "****0002", display_name: "李四", created_at: "t2" }]
  });
  var s = makeSandbox({ cloud: cloud });
  var hooks = { degrade: 0, recover: 0, sync: 0, danmaku: 0, question: 0 };
  Object.keys(hooks).forEach(function (k) { s.live.on(k, function () { hooks[k]++; }); });

  eq("S3-01 未登录不可启动同步", s.live.start().ok, "false");

  var roster = { 学生: [{ 序号: 1, 学号: "9900000001", 姓名: "张三", 专业: "信息资源管理" }] };
  var t = await s.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  var stu = await s.auth.enterStudent("TEST-ISAD", "张三", t.code, roster);
  ok("S3-02 学生身份就绪", !!stu.ok && !!s.auth.who().sid_hash);

  var st0 = s.live.start();
  eq("S3-03 有身份可启动同步", st0.ok, "true");
  await settle(s, 4);
  var status1 = s.live.status();
  eq("S3-04 弹幕去重后只渲染一次", status1.dm.buffered, 2);
  eq("S3-05 题目通道取到数据", status1.q.buffered, 1);
  eq("S3-06 游标推进到最大 id", status1.dm.lastId, 2);

  /* 云端重复回传同一批：已见集合应拦住 */
  var before = status1.dm.buffered;
  await s.live.refreshOnce && (s.live.refreshOnce(), await settle(s, 3));
  eq("S3-07 重复回传不再叠加渲染", s.live.status().dm.buffered, before);

  /* 连续失败 → 降级停空转 */
  cloud.failDm = 10; cloud.failQ = 10;
  await settle(s, 12);
  var dg = s.live.status();
  ok("S3-08 连续失败后进入降级", dg.degraded === true, JSON.stringify({ dm: dg.dm, q: dg.q }));
  var reqDeg = dg.dm.requests;
  await settle(s, 8);
  eq("S3-09 降级后停止空转（请求数不再增长）", s.live.status().dm.requests, reqDeg);
  ok("S3-10 降级公告已触发", hooks.degrade >= 1, "degrade=" + hooks.degrade);

  /* 云端恢复 → 首批数据到手后才宣布恢复 */
  cloud.failDm = 0; cloud.failQ = 0;
  cloud.dm.push({ id: 3, nickname: "张三", content: "恢复了", visible: true });
  s.live.refreshOnce();
  await settle(s, 6);
  var rc = s.live.status();
  ok("S3-11 恢复后降级标记解除", rc.degraded === false);
  ok("S3-12 恢复公告已触发", hooks.recover >= 1, "recover=" + hooks.recover);
  eq("S3-13 恢复后取到增量数据", rc.dm.buffered, 3);

  /* 页面隐藏：不发起请求；回到前台补拉一次 */
  s.doc.visibilityState = "hidden";
  s.fireVisibility("hidden");
  var hiddenReq = s.live.status().dm.requests;
  await settle(s, 6);
  eq("S3-14 页面隐藏时不空转", s.live.status().dm.requests, hiddenReq);
  eq("S3-15 隐藏状态已记录", s.live.status().hidden, "true");

  s.doc.visibilityState = "visible";
  s.fireVisibility("visible");
  await settle(s, 4);
  ok("S3-16 回到前台立即补拉", s.live.status().dm.requests > hiddenReq,
      hiddenReq + " -> " + s.live.status().dm.requests);

  /* 教师发题：答案键必填 + 本机缓存 */
  s.auth.leave();
  await s.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  var noKey = await s.live.publishQuestion({ stem: "缺答案", options: ["A", "B"] }).then(function () { return "resolved"; })
    .catch(function (e) { return e.message; });
  ok("S3-17 缺答案键的发题被拒", /正确答案/.test(String(noKey)), String(noKey));
  var fewOpt = await s.live.publishQuestion({ stem: "选项不足", options: ["仅一项"], answer_index: 0 }).then(function () { return "resolved"; })
    .catch(function (e) { return e.message; });
  ok("S3-18 少于两项的发题被拒", /至少需要 2 个选项/.test(String(fewOpt)), String(fewOpt));
  var pub = await s.live.publishQuestion({ stem: "增量同步用哪层", options: ["核心层", "配置层", "身份层", "归档层"], answer_index: 2 });
  eq("S3-19 合法发题成功", !!pub.id, "true");
  eq("S3-20 答案键写入本机缓存", String(s.live.getKey(pub.id)), "2");
  ok("S3-21 答案键缓存落 localStorage",
      String(s.local.getItem("isad_classflow_answerkey_v1") || "").indexOf(String(pub.id)) > -1);

  /* 学生作答：一人一题一次 + 远端失败可重试 */
  var qid = pub.id;
  s.auth.leave();
  var t2 = await s.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  await s.auth.enterStudent("TEST-ISAD", "张三", t2.code, roster);
  var a1 = await s.live.submitAnswerOnce(qid, 1);
  ok("S3-22 首次作答提交成功", !!a1, JSON.stringify(a1));
  var a2 = await s.live.submitAnswerOnce(qid, 3);
  eq("S3-23 重复作答被本地台账拦截", a2.code, "ALREADY_ANSWERED");
  eq("S3-24 拦截时回显原选项", a2.picked, 1);
  eq("S3-25 云端只收到一次提交", cloud.log.submit.length, 1);
  ok("S3-26 提交带 sid_hash 与 sid_mask", !!cloud.log.submit[0].sid_hash && !!cloud.log.submit[0].sid_mask,
      JSON.stringify(cloud.log.submit[0]));
  ok("S3-27 提交不含完整学号", String(JSON.stringify(cloud.log.submit[0])).indexOf("9900000001") < 0);

  cloud.failSubmit = true;
  var s3b = makeSandbox({ cloud: cloud });
  await s3b.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  var c2 = s3b.auth.who().code;
  await s3b.auth.enterStudent("TEST-ISAD", "李四", c2, { 学生: [{ 序号: 2, 学号: "9900000002", 姓名: "李四", 专业: "信息资源管理" }] });
  var remoteFail = await s3b.live.submitAnswerOnce(qid, 0).then(function () { return "ok"; }).catch(function (e) { return e.message; });
  ok("S3-28 远端失败向用户报错", /MOCK_SUBMIT_DOWN/.test(String(remoteFail)), String(remoteFail));
  cloud.failSubmit = false;
  var retry = await s3b.live.submitAnswerOnce(qid, 2).then(function () { return "ok"; }).catch(function (e) { return e.message; });
  eq("S3-29 远端失败后可重试（不被本地永久锁死）", retry, "ok");

  /* 学生不可查看答卷明细（关闭基线 P2 越权缺口） */
  var denied = await s.live.fetchAnswers(10).then(function () { return "resolved"; }).catch(function (e) { return e.message; });
  ok("S3-30 学生查答卷被拒", /仅教师/.test(String(denied)), String(denied));
  s.auth.leave();
  await s.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  var rows = await s.live.fetchAnswers(10);
  eq("S3-31 教师可查答卷明细", rows.length, 2);

  /* 统计口径：5 选项、越界项、正确率、空态 */
  var q5 = { id: 77, stem: "五选项", options: ["a", "b", "c", "d", "e"], answer_index: 4,
             answers: [{ choice: 4 }, { choice: 4 }, { choice: 0 }, { choice: 9 }] };
  var stat = s.live.statsOf(q5);
  eq("S3-32 选项数按题目定义", stat.optionCount, 5);
  eq("S3-33 越界选项计入无效", stat.invalidChoice, 1);
  eq("S3-34 有效人数作分母", stat.total, 3);
  eq("S3-35 原始提交数保留", stat.responses, 4);
  eq("S3-36 正确率按答案键计算", stat.accuracy, 66.7);
  eq("S3-37 字母表覆盖到 E", stat.letters.join(""), "ABCDE");
  eq("S3-38 缺答案键时正确率为空", s.live.statsOf({ id: 78, options: ["a", "b"], answers: [{ choice: 0 }] }).accuracy, "null");

  var emptyExport = s.live.exportCsv({ id: 99, stem: "没人答", options: ["a", "b"], answers: [] });
  eq("S3-39 零作答导出不抛错", emptyExport.code, "NO_ANSWER");
  var csv = s.live.exportCsv({ id: 10, stem: "系统边界", options: ["对", "错"], answer_index: 0, answers: cloud.answers });
  ok("S3-40 有作答导出含 BOM 与 CRLF", csv.text.charCodeAt(0) === 0xFEFF && csv.text.indexOf("\r\n") > 0);
  ok("S3-41 导出行含脱敏学号", csv.text.indexOf("****0001") > -1);
  ok("S3-42 导出提示低正确率标注", /is_correct/.test(csv.text));

  /* 弹幕可见性与隐藏 */
  var hid = await s.live.hideDanmaku(1);
  ok("S3-43 教师隐藏弹幕生效", hid.ok === true && s.live.visibleDanmaku().every(function (d) { return String(d.id) !== "1"; }),
      JSON.stringify(s.live.visibleDanmaku().map(function (d) { return d.id; })));
  s.auth.leave();
  var sendAnon = await s.live.sendDanmaku("掉身份后发送").then(function () { return "ok"; }).catch(function (e) { return e.message; });
  ok("S3-44 无身份发送弹幕被拒", /身份/.test(String(sendAnon)), String(sendAnon));

  var s3c = makeSandbox({ cloud: cloud });
  var noCloud = s3c.live.status();
  eq("S3-45 未启动时统计为零请求", noCloud.dm.requests, 0);
  eq("S3-46 未启动时未降级", noCloud.degraded, "false");
}

/* =========================================================
   S4 归档层（脱敏 / 原子性 / 失败重传 / 写保护）
   ========================================================= */
async function s4() {
  console.log("\n--- S4 归档层（脱敏自检 / manifest 原子性 / 失败重传）---");
  var roster = {
    课程: "信息系统分析与设计", 更新时间: "2026-12-18",
    学生: [
      { 序号: 1, 学号: "9900000001", 姓名: "张三", 专业: "信息资源管理", 状态: "正常" },
      { 序号: 2, 学号: "9900000002", 姓名: "李四", 专业: "", 状态: "迟到" }
    ]
  };
  var att = [{ 学号: "9900000002", 状态: "迟到", ts: "2026-12-18T08:31:00Z", actor: "teacher" },
             { 学号: "9900000002", 状态: "正常", ts: "2026-12-18T08:40:00Z", actor: "teacher" }];
  var cloud = makeCloud({
    dm: [{ id: 1, nickname: "张三", content: "第三节的边界图能再讲讲吗", visible: true },
         { id: 2, nickname: "李四", content: "同意", visible: false }],
    q: [{ id: 10, stem: "系统边界", options: ["对", "错"], answer_index: 0 }],
    answers: [{ question_id: 10, choice: 0, sid_mask: "****0001", display_name: "张三", created_at: "2026-12-18T09:00:00Z" }]
  });
  var f = makeFetch({});
  var s = makeSandbox({ cloud: cloud, fetch: f });
  var t = await s.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  await s.auth.enterStudent("TEST-ISAD", "张三", t.code, roster);
  await s.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  s.live.start();
  await settle(s, 4);
  var audit = s.auditCapture();

  eq("S4-01 学生令牌不可归档→已切教师", s.auth.role(), "teacher");

  var noTok = await s.archive.run({ roster: roster, attendance: att, answers: cloud.answers, audit: [] });
  eq("S4-02 缺令牌时拒绝提交", noTok.code, "TOKEN_MISSING");
  eq("S4-03 缺令牌未发起任何请求", f.calls.length, 0);

  s.archive.setToken("ghp_MOCKTOKENFORLOCALTEST123456");
  eq("S4-04 令牌只存会话存储", s.sess.getItem("isad_classflow_gh_token_v1"), "ghp_MOCKTOKENFORLOCALTEST123456");
  ok("S4-05 令牌不落长期存储", !s.local.getItem("isad_classflow_gh_token_v1"));

  var b = await s.archive.build({ roster: roster, attendance: att, answers: cloud.answers, audit: [] });
  ok("S4-06 快照构建成功", b.ok === true);
  eq("S4-07 归档目录含学期与课堂号", s.core.archiveDirPath(b.ctx), "classroom/2026-2027-1/TEST-ISAD/" + b.ctx.date);

  var ctxFull = Object.assign({}, b.ctx, { roster: roster, attendance: att, answers: cloud.answers, audit: [] });
  var snap = s.core.buildSessionSnapshot(ctxFull, b.map);
  ok("S4-08 快照文件数为 8", snap.files.length === 8, String(snap.files.length));
  var allText = snap.files.map(function (x) { return x.content; }).join("\n");
  eq("S4-09 快照通过脱敏自检", snap.ok, "true");
  ok("S4-10 归档内容零完整学号", allText.indexOf("9900000001") < 0 && allText.indexOf("9900000002") < 0);
  ok("S4-11 归档含脱敏字段", allText.indexOf("sid_hash") > -1 && allText.indexOf("****0001") > -1);
  ok("S4-12 空专业填缺省", allText.indexOf("未填写") > -1);
  var hid = snap.files.filter(function (x) { return x.path.indexOf("danmaku.json") > -1; })[0];
  ok("S4-13 隐藏弹幕不入仓", hid.content.indexOf("同意") < 0 && hid.content.indexOf("边界图") > -1);
  var attFile = snap.files.filter(function (x) { return x.path.indexOf("attendance.csv") > -1; })[0];
  eq("S4-14 考勤流水不覆盖（表头+两条都在）", attFile.content.trim().split("\r\n").length, 3);
  ok("S4-15 跨文件 sid_hash 一致",
      b.map["9900000002"] === (snap.files.filter(function (x) { return x.path.indexOf("roster.json") > -1; })[0].content.match(/"sid_hash":\s*"([0-9a-f]{12})"/) || [])[1] ||
      (attFile.content.indexOf(b.map["9900000002"]) > -1), b.map["9900000002"]);

  var run = await s.archive.run({ roster: roster, attendance: att, answers: cloud.answers, audit: [] });
  ok("S4-16 归档提交成功", run.ok === true, JSON.stringify(run));
  eq("S4-17 提交 8 个文件", f.puts.length, 8);
  eq("S4-18 manifest 最后提交", /manifest\.json$/.test(f.puts[f.puts.length - 1]), "true");
  ok("S4-19 提交成功后清空待办", s.archive.pendingList().length === 0);
  ok("S4-20 归档动作已审计", audit.some(function (e) { return e.action === "archive.push" && e.result === "ok"; }));
  ok("S4-21 提交返回可核对的仓库路径", String(run.url).indexOf("github.com/self-lab-dev/isad-classflow-data") > -0, run.url);

  /* 中途失败 → manifest 不提交 → 目录不被承认 → 进待重传队列 */
  var f2 = makeFetch({ failPath: "answers.csv" });
  var s2b = makeSandbox({ cloud: cloud, fetch: f2 });
  await s2b.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  s2b.archive.setToken("ghp_MOCKTOKENFORLOCALTEST123456");
  var partial = await s2b.archive.run({ roster: roster, attendance: att, answers: cloud.answers, audit: [] });
  eq("S4-22 部分失败返回 PUSH_PARTIAL", partial.code, "PUSH_PARTIAL");
  ok("S4-23 失败时 manifest 未提交", !f2.puts.some(function (p) { return p.indexOf("manifest.json") > -1; }),
      JSON.stringify(f2.puts));
  var pend = s2b.archive.pendingList();
  eq("S4-24 失败目录进待重传队列", pend.length, 1);
  eq("S4-25 待办记录了失败文件", pend[0].failed.length, 1);

  var f3 = makeFetch({});
  s2b.box.fetch = f3.impl;
  var retried = await s2b.archive.retryPending({ roster: roster, attendance: att, answers: cloud.answers, audit: [] });
  eq("S4-26 重传成功", retried.code, "OK");
  eq("S4-27 重传后队列清空", s2b.archive.pendingList().length, 0);
  ok("S4-28 重传同样保持 manifest 最后", /manifest\.json$/.test(f3.puts[f3.puts.length - 1]), JSON.stringify(f3.puts.slice(-2)));

  /* 生产坐标：一票否决 */
  var fp = makeFetch({});
  var s2c = makeSandbox({ cloud: cloud, fetch: fp, inject: { ghOwner: "DSDH-Python", ghRepo: "ISAD" } });
  await s2c.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  s2c.archive.setToken("ghp_MOCKTOKENFORLOCALTEST123456");
  var blocked = await s2c.archive.run({ roster: roster, attendance: att, answers: cloud.answers, audit: [] });
  eq("S4-29 生产仓库写入被阻止", blocked.code, "PRODUCTION_WRITE_BLOCKED");
  eq("S4-30 阻止后零网络请求", fp.calls.length, 0);
  ok("S4-31 阻止信息不含令牌", String(blocked.msg).indexOf("ghp_MOCK") < 0);

  /* 空课堂：拒绝生成空归档 */
  var fe = makeFetch({});
  var s2d = makeSandbox({ cloud: makeCloud({ dm: [], q: [], answers: [] }), fetch: fe });
  await s2d.auth.enterTeacher("TEST-ISAD", "丁老师", DEMO_CODE);
  s2d.archive.setToken("ghp_MOCKTOKENFORLOCALTEST123456");
  var emptyRun = await s2d.archive.run({ roster: null, attendance: [], answers: [], audit: [] });
  eq("S4-32 无课堂数据拒绝归档", emptyRun.code, "EMPTY_CLASSROOM");
  eq("S4-33 空归档未发起提交", fe.puts.length, 0);
}

/* =========================================================
   S5 交付物安全扫描（一票否决项自查）
   ========================================================= */
async function s5() {
  console.log("\n--- S5 交付物安全扫描 ---");
  var dirs = [SRC];
  var files = [];
  dirs.forEach(function (d) { fs.readdirSync(d).forEach(function (n) { if (/\.js$/.test(n)) files.push(path.join(d, n)); }); });
  ok("S5-01 扫描到源码文件", files.length >= 7, String(files.length));

  var secretHits = [], plainHits = [], sidHits = [];
  files.forEach(function (fp) {
    var txt = fs.readFileSync(fp, "utf8");
    var hits = s5core.scanSecrets(txt, path.basename(fp));
    if (hits.length) secretHits.push(path.basename(fp) + " -> " + hits.map(function (h) { return h.pattern; }).join(","));
    if (s5core.containsPlaintextCode(txt)) plainHits.push(path.basename(fp));
    if (/\b25\d{8}\b/.test(txt)) sidHits.push(path.basename(fp) + " 含疑似真实学号");
    if (/isad-teacher-\d{4}|ff2cb246c3e0f2b4/.test(txt)) sidHits.push(path.basename(fp) + " 含基线口令或其摘要");
  });
  eq("S5-02 源码零凭据", secretHits.length, 0);
  secretHits.forEach(function (h) { console.log("     凭据命中 " + h); });
  eq("S5-03 源码零明文口令", plainHits.length, 0);
  plainHits.forEach(function (h) { console.log("     明文口令命中 " + h); });
  eq("S5-04 源码零真实学号/零基线口令摘要", sidHits.length, 0);
  sidHits.forEach(function (h) { console.log("     学号/摘要命中 " + h); });
  var names = fs.readdirSync(SRC).sort().join(",");
  ok("S5-05 八文件齐备", names === "classflow-archive.js,classflow-auth.js,classflow-cloud.js,classflow-config.js,classflow-core.js,classflow-live.js,classflow-portal.js,classflow.js", names);
}
var s5core = require(path.join(SRC, "classflow-core.js"));

/* =========================================================
   S6 同浏览器多标签页联动与自定义加入码（v1.2 新增）
   两个沙箱共享同一份 localStorage（同一浏览器），
   sessionStorage 各自独立（不同标签页）。
   ========================================================= */
async function s6() {
  console.log("\n--- S6 多标签页联动 / 自定义加入码 ---");
  var shared = kvStore({});
  var T = makeSandbox({ local: shared });
  var S = makeSandbox({ local: shared });
  var roster = [{ 学号: "9900000001", 姓名: "张三" }, { 学号: "9900000002", 姓名: "李四" }];

  eq("S6-01 双标签页共享同一份本地存储", T.local === S.local, true);

  /* 教师标签页进入课堂，发放默认加入码 */
  var tRes = await T.auth.enterTeacher("TEST-ISAD", "王老师", "CLASSFLOW-DEMO-2026");
  ok("S6-02 教师标签页进入成功", tRes.ok === true && /^TEST-/.test(tRes.code), JSON.stringify(tRes));
  ok("S6-03 教师票据仅在本标签页", T.auth.who().role === "teacher" && S.auth.who().role === "", JSON.stringify([T.auth.who().role, S.auth.who().role]));

  /* 学生标签页读取共享注册表：教师发放的加入码可直接使用 */
  var sRes = await S.auth.enterStudent("TEST-ISAD", "张三", tRes.code, roster);
  ok("S6-04 学生标签页凭教师发放码进入", sRes.ok === true && sRes.姓名 === "张三" && S.auth.who().role === "student", JSON.stringify(sRes));
  ok("S6-05 学生标签页完成名单绑定", !!sRes.sid_hash && sRes.sid_mask === "****0001", JSON.stringify(sRes));
  var reg = JSON.parse(shared.getItem("isad_classflow_code_registry_v1") || "{}");
  ok("S6-06 注册表快照已写入共享存储且含加入人数", reg.codes && reg.codes[tRes.code] && reg.codes[tRes.code].joins >= 1, JSON.stringify(reg.codes && reg.codes[tRes.code]));

  /* 共享盐值：另一个学生标签页以同一学号进入，得到的摘要与 S 一致 */
  var Sx = makeSandbox({ local: shared });
  var sxRes = await Sx.auth.enterStudent("TEST-ISAD", "张三", tRes.code, roster);
  eq("S6-07 双标签页学号摘要一致", sxRes.sid_hash, sRes.sid_hash);
  ok("S6-08 盐值存于共享存储而非会话存储", /^[0-9a-f]{32}$/.test(shared.getItem("isad_classflow_salt_v1") || ""), shared.getItem("isad_classflow_salt_v1"));

  /* 第三个标签页：同一份共享存储，凭同一码仍可加入（多次加入） */
  var S2 = makeSandbox({ local: shared });
  var s2Res = await S2.auth.enterStudent("TEST-ISAD", "李四", tRes.code, roster);
  ok("S6-09 第三标签页同码仍可加入并被计入次数", s2Res.ok === true && s2Res.姓名 === "李四", JSON.stringify(s2Res));

  /* 自定义加入码 */
  var bad = await T.auth.enterTeacher("TEST-ISAD", "王老师", "CLASSFLOW-DEMO-2026", { joinCode: "坏码" });
  ok("S6-10 非法自定义加入码被拒", bad.ok === false && bad.code === "BAD_JOIN_CODE", JSON.stringify(bad));
  var custom = await T.auth.enterTeacher("TEST-ISAD", "王老师", "CLASSFLOW-DEMO-2026", { joinCode: "test-2026a" });
  ok("S6-11 自定义加入码规范化并生效", custom.ok === true && custom.code === "TEST-2026A" && custom.customCode === true, JSON.stringify(custom));
  var S3 = makeSandbox({ local: shared });
  var s3Res = await S3.auth.enterStudent("TEST-ISAD", "张三", "test-2026a", roster);
  ok("S6-12 学生用自定义码进入（大小写不敏感）", s3Res.ok === true, JSON.stringify(s3Res));
  var autoOk = await T.core.validateJoinCode("2026a");
  ok("S6-13 未带前缀自动补 TEST-", autoOk.ok === true && autoOk.value === "TEST-2026A", JSON.stringify(autoOk));
  var tooLong = await T.core.validateJoinCode("TEST-ABCDEFGHIJKLM");
  ok("S6-14 超长加入码被拒", tooLong.ok === false, JSON.stringify(tooLong));

  /* 撤销后旧码失效（跨标签页） */
  T.auth.revokeCode();
  var S4 = makeSandbox({ local: shared });
  var usedOld = await S4.auth.enterStudent("TEST-ISAD", "张三", "TEST-2026A", roster);
  ok("S6-15 教师撤销后旧自定义码在其它标签页失效", usedOld.ok === false && (usedOld.code === "CODE_UNKNOWN" || usedOld.code === "CODE_EXPIRED"), JSON.stringify(usedOld));

  /* 失败次数跨标签页累计：连续错误码触发锁定 */
  var locked = null;
  for (var i = 0; i < 5; i++) { locked = await S4.auth.enterStudent("TEST-ISAD", "张三", "TEST-ZZZZ", roster); }
  ok("S6-16 连续错误码锁定在共享存储中生效", locked.ok === false && locked.code === "LOCKED", JSON.stringify(locked));
  var lockSnap = JSON.parse(shared.getItem("isad_classflow_code_registry_v1") || "{}");
  ok("S6-17 锁定状态已写入共享快照", Number(lockSnap.lockedUntil) > 0, JSON.stringify({ lockedUntil: lockSnap.lockedUntil }));
}

/* ========================================================= */
(async function main() {
  console.log("ClassFlow 集成自测 · Node " + process.version + " · 沙箱装载 " + FILES.length + " 个源文件");
  await s1();
  await s2();
  await s3();
  await s4();
  await s5();
  await s6();
  console.log("\n==========================================================");
  console.log("集成自测  PASS=" + pass + "  FAIL=" + fail + "  TOTAL=" + (pass + fail));
  if (fail) { console.log("失败明细："); failures.forEach(function (f) { console.log("  - " + f); }); }
  process.exit(fail ? 1 : 0);
})().catch(function (e) {
  console.log("自测脚本异常终止：" + (e && e.stack || e));
  process.exit(2);
});
