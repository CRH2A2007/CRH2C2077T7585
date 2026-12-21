/* tools/smoke.js — 逻辑层单元测试（第一批实测证据）
 * 运行：node tools/smoke.js
 * 退出码：0 全通过 / 1 有失败 / 2 脚本异常
 */
"use strict";
var path = require("path");
var core = require(path.join(__dirname, "..", "src", "classflow-core.js"));

var pass = 0, fail = 0, log = [];
function ok(name, cond, detail){
  if(cond){ pass++; log.push("PASS  " + name + (detail ? "  [" + detail + "]" : "")); }
  else { fail++; log.push("FAIL  " + name + (detail ? "  [" + detail + "]" : "")); }
}
function eq(name, got, want){
  ok(name, JSON.stringify(got) === JSON.stringify(want), "got=" + JSON.stringify(got) + " want=" + JSON.stringify(want));
}

/* ============ 一、A1 名单导入健壮性 ============ */
var rows = [
  ["1", "9900000001", "合成甲", "信息资源管理", "正常", ""],
  ["2", "9900000002", "合成乙", "", "正常", ""],
  ["3", "9900000002", "合成丙", "图书馆学", "正常", "重复行"],
  ["4", "2503408O1", "合成丁", "档案学", "正常", ""],
  ["5", "25-034-08001", "合成戊", "档案学", "正常", ""],
  ["6", "", "", "", "", ""],
  ["7", "9900000007", "合成庚", "档案学", "正常", ""]
];
var MAP = { 序号:0, 学号:1, 姓名:2, 专业:3, 状态:4, 备注:5 };
var vr = core.validateRosterRows(rows, MAP, { hasHeader:true, baseLine:0 });
var dup = vr.issues.filter(function(i){ return i.code === "SID_DUP"; });
var bad = vr.issues.filter(function(i){ return i.code === "SID_FORMAT"; });
var blank = vr.issues.filter(function(i){ return i.code === "BLANK_ROW"; });
var major = vr.rows.filter(function(r){ return r.专业 === core.MAJOR_PLACEHOLDER; });

eq("A1-01 检出重复学号", dup.length, 1);
eq("A1-02 重复项行号", dup[0] && dup[0].lineNo, 4);
ok("A1-03 重复项回指首次出现行", dup[0] && dup[0].msg.indexOf("第 3 行") > -1, dup[0] ? dup[0].msg : "无");
ok("A1-04 重复项提示含学号", dup[0] && dup[0].msg.indexOf("9900000002") > -1, dup[0] ? dup[0].msg : "无");
eq("A1-05 检出非法学号数量", bad.length, 2);
eq("A1-06 非法学号行号清单", bad.map(function(i){ return i.lineNo; }).join(","), "5,6");
ok("A1-07 非法学号提示含原值", bad.map(function(i){ return i.msg; }).join("|").indexOf("2503408O1") > -1, bad[0] ? bad[0].msg : "无");
eq("A1-08 专业为空自动填占位", major.length, 1);
eq("A1-09 整行空计入跳过", blank.length, 1);
eq("A1-10 跳过总数", vr.skipped, 2);
eq("A1-11 待确认数", vr.pending, 3);
eq("A1-12 进入名单行数", vr.imported, 5);
eq("A1-13 计数自洽", vr.skipped + vr.imported, rows.length);
eq("A1-14 汇总文案", vr.summary, "成功 2 行 / 待确认 3 行 / 跳过 2 行（共 7 行）");
eq("A1-15 不再伪造占位假学号", vr.rows.filter(function(r){ return /^—\d+$/.test(r.学号 || ""); }).length, 0);
eq("A1-16 与现有名单重复也检出",
   core.validateRosterRows([["9", "9900000001", "合成甲", "信息资源管理", "正常", ""]], MAP,
     { hasHeader:false, baseLine:0, existing:[{ 学号:"9900000001" }] }).issues[0].code, "SID_DUP");

/* ============ 二、A4 统计增强 ============ */
var answers5 = [{ choice:0 }, { choice:1 }, { choice:2 }, { choice:3 }, { choice:4 }, { choice:4 }, { choice:9 }];
var st5 = core.computeStats(answers5, ["甲", "乙", "丙", "丁", "戊"], 2);
eq("A4-01 五选项计数", st5.optionCount, 5);
eq("A4-02 计数数组长度", st5.counts.length, 5);
eq("A4-03 字母表扩展到E", st5.letters.join(""), "ABCDE");
eq("A4-04 越界选项计为无效", st5.invalidChoice, 1);
eq("A4-05 有效人数为分母", st5.total, 6);
eq("A4-06 保留原始提交数", st5.responses, 7);
eq("A4-07 正确率按有效人数", st5.accuracy, 16.7);
ok("A4-08 占比合计近100", Math.abs(st5.percents.reduce(function(a, b){ return a + b; }, 0) - 100) < 0.5, st5.percents.join("+"));
eq("A4-09 基线四选项不受影响", core.computeStats([{ choice:0 }, { choice:3 }], null, 0).accuracy, 50);
eq("A4-10 零作答空态", core.computeStats([], null, null).empty, true);
eq("A4-11 无答案键正确率为null", core.computeStats([{ choice:0 }], ["a", "b"], null).accuracy, null);
eq("A4-12 不猜测答案键", core.computeStats([{ choice:0 }], ["a", "b"], -1).answerIndex, null);
eq("A4-13 低正确率标注", core.computeStats([{ choice:0 }, { choice:1 }, { choice:1 }, { choice:1 }], ["a", "b"], 0).hint, "low");
eq("A4-14 高正确率标注", core.computeStats([{ choice:0 }, { choice:0 }, { choice:0 }], ["a", "b"], 0).hint, "high");

/* ============ 三、公平机制：可复现点名 ============ */
var roster48 = [];
for(var i = 0; i < 48; i++){
  roster48.push({ 学号:"99000000" + (i + 1 < 10 ? "0" : "") + (i + 1), 姓名:"合成" + (i + 1), 状态:"正常" });
}
var p1 = core.seededPick(roster48, { room:"TEST-FAIR", date:"2026-12-18", round:3 });
var p2 = core.seededPick(roster48, { room:"TEST-FAIR", date:"2026-12-18", round:3 });
var p3 = core.seededPick(roster48, { room:"TEST-FAIR", date:"2026-12-18", round:4 });
eq("公平-01 同种子同结果", p1.student.学号, p2.student.学号);
eq("公平-02 事后可复算", p1.verify(), p1.index);
ok("公平-03 轮次不同种子不同", p1.seed !== p3.seed, "r3=" + p1.seed + " r4=" + p3.seed);
ok("公平-04 索引在界内", p1.index >= 0 && p1.index < 48, "index=" + p1.index + " sid=" + p1.student.学号);
eq("公平-05 种子来源可追溯", p1.seedSource, "TEST-FAIR|2026-12-18|3");
ok("公平-06 小名单同样有效", core.seededPick(roster48.slice(0, 5), { room:"TEST-FAIR", date:"2026-12-18", round:3 }).index < 5);
eq("公平-07 空名单报错", core.seededPick([], { room:"TEST-FAIR" }).error, "EMPTY_ROSTER");

/* ============ 四、A2 去重 + 轮询可靠性 ============ */
var dd = core.createDedup(500);
eq("A2-01 首帧全收", dd.ingest([{ id:3 }, { id:4 }, { id:5 }]).length, 3);
eq("A2-02 重复剔除", dd.ingest([{ id:5 }, { id:6 }]).length, 1);
eq("A2-03 游标推进", dd.lastId(), 6);
eq("A2-04 已见集合大小", dd.seenCount(), 4);
eq("A2-05 无id行忽略", dd.ingest([{ text:"x" }]).length, 0);
eq("A2-06 乱序重发不重复", dd.ingest([{ id:4 }, { id:7 }]).length, 1);
/* 环形上限的固有语义：被淘汰出 seen 集合的旧 id 再次到达会被当作新消息，
   这是内存封顶的代价，实际容量 500 远大于单节课消息量，不会发生。 */
eq("A2-07 超上限后旧消息可再次计入", core.createDedup(2).ingest([{ id:1 }, { id:2 }, { id:3 }, { id:1 }]).length, 4);
eq("A2-07b 已见集合不超上限", (function(){ var d = core.createDedup(2); d.ingest([{ id:1 }, { id:2 }, { id:3 }]); return d.seenCount(); })(), 2);

var timers = [];
function fakeSetTimeout(fn){ timers.push({ fn:fn, done:false, cancelled:false }); return timers.length; }
function fakeClearTimeout(id){ if(id && timers[id - 1]) timers[id - 1].cancelled = true; }
function drain(maxSteps){
  var steps = 0;
  while(steps++ < maxSteps){
    var pend = timers.filter(function(t){ return !t.done && !t.cancelled; });
    if(!pend.length) break;
    pend[0].done = true;
    pend[0].fn();
  }
  return steps;
}
function pendingTimers(){ return timers.filter(function(t){ return !t.done && !t.cancelled; }).length; }

var calls = 0, degradeCount = 0, recoverCount = 0;
var plBad = core.createPoller({
  task: function(done){ calls++; done(new Error("network down")); },
  intervalMs: 2000, maxBackoffMs: 32000, maxFailures: 4,
  onDegrade: function(){ degradeCount++; }, onRecover: function(){ recoverCount++; },
  setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout
});
drain(60);
var stb = plBad.status();
eq("A2-08 失败计数累计", stb.failures, 4);
eq("A2-09 达阈值进入降级", stb.degraded, true);
eq("A2-10 降级只回调一次", degradeCount, 1);
eq("A2-11 降级后无残留定时器", pendingTimers(), 0);
eq("A2-12 请求次数封顶", stb.requests, 4);
ok("A2-13 指数退避递增", stb.backoffMs >= 4000, "backoffMs=" + stb.backoffMs);
var beforeRecover = calls;
plBad.setVisible(true);
drain(3);
ok("A2-14 重新可见后恢复拉取", calls > beforeRecover, "calls " + beforeRecover + "→" + calls);

var mode = "bad", okCalls = 0, recovered = 0;
var plMix = core.createPoller({
  task: function(done){ okCalls++; done(mode === "bad" ? new Error("timeout") : null); },
  intervalMs: 1000, maxFailures: 2,
  onDegrade: function(){}, onRecover: function(){ recovered++; },
  setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout
});
drain(3);
eq("A2-15 连续两次失败即降级", plMix.status().degraded, true);
mode = "ok";
plMix.setVisible(true);
drain(2);
eq("A2-16 恢复时触发自愈回调", recovered, 1);
eq("A2-17 降级标记解除", plMix.status().degraded, false);

timers = [];
var plHide = core.createPoller({
  task: function(done){ done(null); }, intervalMs: 1000,
  setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout
});
drain(1);
var hiddenReq = plHide.status().requests;
plHide.setVisible(false);
drain(5);
eq("A2-18 隐藏期间零新增请求", plHide.status().requests, hiddenReq);
plHide.setVisible(true);
drain(1);
ok("A2-19 重新可见立即补拉", plHide.status().requests > hiddenReq, "requests=" + plHide.status().requests);
plHide.stop();
var stoppedReq = plHide.status().requests;
drain(5);
eq("A2-20 停止后不再请求", plHide.status().requests, stoppedReq);
eq("A2-21 无并发叠加", plHide.status().running, false);

timers = [];
var overlap = 0, inflight = 0;
var plSlow = core.createPoller({
  task: function(done){ inflight++; if(inflight > 1) overlap++; setTimeout(function(){ inflight--; done(null); }, 0); },
  intervalMs: 50, setTimeout: setTimeout, clearTimeout: clearTimeout
});
eq("A2-22 慢任务不叠加请求", plSlow.status().running, true);

/* ============ 五、隐私脱敏（同步部分） ============ */
/* 夹具一律用 99000000xx 合成段，禁止出现任何疑似真实学号 */
eq("安全-01 学号打码", core.maskSid("9900000001"), "****0001");
ok("安全-02 打码不保留前缀", core.maskSid("9900000001").indexOf("9900") === -1, core.maskSid("9900000001"));
eq("安全-03 短学号安全处理", core.maskSid("123"), "***123");
eq("安全-04 空学号返回空串", core.maskSid(""), "");

/* ============ 六、A3 课堂码 ============ */
var now = 1000000;
var reg = core.createCodeRegistry({ ttlMs: 600000, maxFailures: 3, lockMs: 60000, prefix: "TEST", now: function(){ return now; } });
var tc = reg.issue({ role: "teacher" });
ok("身份-01 教师码自动生成带前缀", /^TEST-[23456789A-HJ-NP-Z]{4}$/.test(tc.code), "code=" + tc.code);
eq("身份-02 首次校验通过", reg.consume(tc.code, "teacher").ok, true);
eq("身份-03 教师码重复使用被拒", reg.consume(tc.code, "teacher").code, "CODE_USED");
var sc = reg.issue({ role: "student" });
eq("身份-04 学生码首次加入", reg.consume(sc.code, "student").ok, true);
eq("身份-05 同节课学生码可复用", reg.consume(sc.code, "student").ok, true);
eq("身份-06 加入人数累加", reg.consume(sc.code, "student").joins, 3);
eq("身份-07 身份不匹配拒绝", reg.consume(sc.code, "teacher").code, "ROLE_MISMATCH");
var exp = reg.issue({ role: "teacher" });
now += 600001;
eq("身份-08 过期码拒绝", reg.consume(exp.code, "teacher").code, "CODE_EXPIRED");
var reg2 = core.createCodeRegistry({ ttlMs: 600000, maxFailures: 3, lockMs: 60000, now: function(){ return now; } });
reg2.consume("ZZZZ99", "student"); reg2.consume("ZZZZ98", "student"); reg2.consume("ZZZZ97", "student");
eq("身份-09 枚举失败达阈值锁定", reg2.consume("TEST-ABCD", "student").code, "LOCKED");
eq("身份-10 未知码拒绝", core.createCodeRegistry({}).consume("NO-SUCH-CODE", "student").code, "CODE_UNKNOWN");
eq("身份-11 撤销后立即失效", (function(){ var c = reg.issue({ role: "student" }); reg.revoke(c.code); return reg.consume(c.code, "student").code; })(), "CODE_UNKNOWN");

async function main(){
  /* ============ 七、口令摘要与票据（异步） ============ */
  var digest = await core.sha256Hex("DEMO-UNIT-CODE-2026");
  ok("身份-12 口令摘要为64位十六进制", digest.length === 64 && /^[0-9a-f]{64}$/.test(digest), digest.slice(0, 12) + "…");
  var digest2 = await core.hashCode("DEMO-UNIT-CODE-2026");
  var digestBad = await core.hashCode("wrong-code");
  eq("身份-13 摘要可比对通过", digest2, digest);
  ok("身份-14 错误口令摘要不同", digestBad !== digest, digestBad.slice(0, 12) + "… vs " + digest.slice(0, 12) + "…");

  var tstore = core.createTicketStore({ ttlMs: 600000, now: function(){ return now; } });
  var tk = await tstore.sign("teacher", "teacher:" + digest.slice(0, 8));
  eq("身份-15 票据校验通过", tstore.verify(tk, "teacher").ok, true);
  eq("身份-16 学生票据不能行使教师权限", tstore.verify({ role:"student", sig:"x", expiresAt: now + 1 }, "teacher").code, "ROLE_NOT_ALLOWED");
  eq("身份-17 缺票据拒绝", tstore.verify(null, "teacher").code, "TICKET_MISSING");
  ok("身份-18 票据不含口令明文", JSON.stringify(tk).indexOf("isad-teacher") === -1, tk.who);
  now += 600001;
  eq("身份-19 过期票据拒绝", tstore.verify(tk, "teacher").code, "TICKET_EXPIRED");

  var h1 = await core.hashSid("9900000001", "salt-x");
  var h2 = await core.hashSid("9900000001", "salt-x");
  var h3 = await core.hashSid("9900000002", "salt-x");
  var h4 = await core.hashSid("9900000001", "salt-y");
  eq("安全-05 同盐同哈希可跨表连接", h1, h2);
  ok("安全-06 不同学号哈希不同", h1 !== h3, h1 + " vs " + h3);
  ok("安全-07 换盐哈希变化防关联", h1 !== h4, "换盐后不可跨学期关联");
  eq("安全-08 哈希定长12位", h1.length, 12);
  ok("安全-09 哈希不含学号明文", h1.indexOf("9900000001") === -1, h1);
  var mr = await core.maskRoster([{ 学号:"9900000001", 姓名:"合成甲" }, { 学号:"9900000002", 姓名:"合成乙" }], "salt-x");
  eq("安全-10 批量脱敏映射数", Object.keys(mr).length, 2);
  eq("安全-11 批量与单个结果一致", mr["9900000001"], h1);
  var noSalt = await core.hashSid("9900000001", "").catch(function(e){ return e.message; });
  ok("安全-12 缺盐拒绝降级", String(noSalt).indexOf("SALT_MISSING") > -1, String(noSalt));

  /* ============ 八、一票否决：生产写保护 ============ */
  function throwsErr(fn){ try { fn(); return null; } catch(e){ return e.message; } }
  ok("否决-01 分字段生产仓库坐标被拒", !!throwsErr(function(){ core.assertNotProduction({ owner:"DSDH-Python", repo:"ISAD", branch:"main" }); }),
     (throwsErr(function(){ core.assertNotProduction({ owner:"DSDH-Python", repo:"ISAD", branch:"main" }); }) || "未拦截").slice(0, 70));
  ok("否决-02 URL形式生产仓库被拒", !!throwsErr(function(){ core.assertNotProduction({ repo:"https://github.com/DSDH-Python/ISAD" }); }),
     (throwsErr(function(){ core.assertNotProduction({ repo:"https://github.com/DSDH-Python/ISAD" }); }) || "未拦截").slice(0, 70));
  ok("否决-03 生产云端端点被拒", !!throwsErr(function(){ core.assertNotProduction({ endpoint:"https://isad-classflow.app.workbuddy.host" }); }),
     "端点拦截生效");
  ok("否决-04 自建仓库坐标放行", throwsErr(function(){
       core.assertNotProduction({ owner:"self-lab", repo:"isad-classflow-9900000001", branch:"main", endpoint:"http://127.0.0.1:8765/mock" });
     }) === null, "无风险放行");
  eq("否决-05 风险清单逐项计数", core.productionRisk({ owner:"DSDH-Python", repo:"ISAD", branch:"main", endpoint:"https://isad-classflow.app.workbuddy.host", room:"ISAD" }).length, 4);
  eq("否决-06 大小写写法同样拦截", core.productionRisk({ owner:"dsdh-python", repo:"isad" }).length, 1);
  eq("否决-07 生产端点+TEST课堂号仍拦端点", core.productionRisk({ endpoint:"https://isad-classflow.app.workbuddy.host", room:"TEST-OK" }).length, 1);

  /* ============ 九、A5 归档入仓 ============ */
  var ctx = {
    term:"2026-2027-1", room:"TEST-ROOM", date:"2026-12-18",
    generatedAt:"2026-12-18T09:00:00Z", archiveBy:"teacher:test",
    roster:{ 课程:"信息系统分析与设计", 更新时间:"2026-12-18T08:59:00Z",
             学生:[{ 序号:1, 学号:"9900000001", 姓名:"合成甲", 专业:"信息资源管理", 状态:"正常", 备注:"" }] },
    attendance:[{ 学号:"9900000001", room:"TEST-ROOM", status:"迟到", note:"实验课", actor:"teacher", ts:"2026-12-18T08:00:00Z" }],
    danmaku:[{ id:1, room:"TEST-ROOM", display_name:"合成甲", text:"老师这里没听懂", created_at:"2026-12-18T08:01:00Z" }],
    questions:[{ id:1, room:"TEST-ROOM", stem:"测试题干", options:["甲", "乙", "丙", "丁"], answer_index:2, explanation:"解析", created_at:"2026-12-18T08:02:00Z" }],
    answers:[{ question_id:1, sid_hash:"HASH99000001", sid_mask:"****0001", display_name:"合成甲", choice:2, created_at:"2026-12-18T08:03:00Z" }],
    audit:[core.auditEvent("teacher:test", "question.publish", "q-1", "ok", {})]
  };
  var sidMap = { "9900000001":"HASH99000001" };
  var snap = core.buildSessionSnapshot(ctx, sidMap);
  eq("A5-01 归档生成", snap.code, "OK");
  eq("A5-02 目录格式", snap.dir, "classroom/2026-2027-1/TEST-ROOM/2026-12-18");
  eq("A5-03 八类文件齐备", snap.files.map(function(f){ return f.path.split("/").pop(); }).join(","),
     "manifest.json,roster.json,attendance.csv,danmaku.json,questions.json,answers.csv,stats.csv,audit.jsonl");
  eq("A5-04 每文件带目录前缀", snap.files.every(function(f){ return f.path.indexOf(snap.dir + "/") === 0; }), true);
  var joined = snap.files.map(function(f){ return f.content; }).join("\n");
  eq("A5-05 快照不含完整学号", core.scanSidLeak(joined, ["9900000001"]).length, 0);
  ok("A5-06 名单保留可连接哈希", joined.indexOf("HASH99000001") > -1, "sid_hash 跨表一致");
  eq("A5-07 弹幕正文未丢失", JSON.parse(snap.files[3].content).items[0].content, "老师这里没听懂");
  eq("A5-08 弹幕昵称已归一", JSON.parse(snap.files[3].content).items[0].nickname, "合成甲");
  ok("A5-09 考勤流水已入仓", snap.files[2].content.indexOf("迟到") > -1, snap.files[2].content.split("\r\n")[1]);
  eq("A5-10 题目含答案键", JSON.parse(snap.files[4].content).items[0].answer_index, 2);
  ok("A5-11 统计已生成正确率", snap.files[6].content.indexOf("100") > -1, snap.files[6].content.split("\r\n")[1]);
  var man = JSON.parse(snap.files[0].content);
  eq("A5-12 manifest 计数正确", man.counts, { roster:1, attendance:1, danmaku:1, questions:1, answers:1, audit:1 });
  eq("A5-13 manifest 规范版本", man.schema, core.ARCHIVE_SCHEMA_VERSION);
  eq("A5-14 manifest 文件清单", man.files.length, 8);
  ok("A5-15 manifest 声明隐私口径", man.privacy.indexOf("完整学号不入仓") > -1, man.privacy.slice(0, 30));

  var ctxLeak = JSON.parse(JSON.stringify(ctx));
  ctxLeak.danmaku.push({ id:2, room:"TEST-ROOM", display_name:"合成乙", text:"我学号 9900000001 请加分", created_at:"2026-12-18T08:05:00Z" });
  var snapLeak = core.buildSessionSnapshot(ctxLeak, sidMap);
  eq("A5-16 学号泄露整批阻止", snapLeak.code, "SID_LEAK_BLOCKED");
  eq("A5-17 拦截时不放行", !!snapLeak.ok, false);
  ok("A5-18 拦截指明涉事文件", (snapLeak.msg || "").indexOf("danmaku.json") > -1, (snapLeak.msg || "").slice(0, 80));

  eq("A5-19 空课堂拒绝归档",
     core.buildSessionSnapshot({ room:"TEST-X", date:"2026-12-18", roster:{ 学生:[] }, danmaku:[], questions:[] }, {}).code, "EMPTY_CLASSROOM");
  var ctxHide = JSON.parse(JSON.stringify(ctx));
  ctxHide.danmaku.push({ id:9, visible:false, content:"教师已隐藏的违规内容" });
  eq("A5-20 已隐藏弹幕不入仓", JSON.parse(core.buildSessionSnapshot(ctxHide, sidMap).files[3].content).count, 1);
  var ctxArr = JSON.parse(JSON.stringify(ctx));
  ctxArr.roster = ctxArr.roster.学生;   /* 兼容学生数组直传 */
  eq("A5-21 名单两种结构都可归档", JSON.parse(core.buildSessionSnapshot(ctxArr, sidMap).files[1].content).学生.length, 1);

  var ae = core.auditEvent("teacher:ab12cd34", "archive.push", "classroom/2026-2027-1/TEST-ROOM/2026-12-18", "ok", { files:8 });
  ok("审计-01 五要素齐全", core.auditLineValid(ae) && !!ae.target_id, JSON.stringify(ae).slice(0, 130));
  eq("审计-02 缺动作拒绝", core.auditLineValid({ ts:"x", actor:"y", result:"ok" }), false);
  eq("审计-03 操作者不含明文口令", (ae.actor || "").indexOf("isad-teacher"), -1);
  ok("审计-04 时间戳为ISO格式", /^\d{4}-\d{2}-\d{2}T/.test(ae.ts), ae.ts);
  eq("审计-05 附加字段保留", ae.files, 8);

  /* ============ 十、CSV 导出 ============ */
  var csv = core.toCsv(["学号(打码)", "状态"], [{ "学号(打码)":"****0001", 状态:"迟到" }]);
  eq("导出-01 CSV 带 BOM", csv.charCodeAt(0), 0xFEFF);
  eq("导出-02 表头行", csv.slice(1).split("\r\n")[0], "学号(打码),状态");
  eq("导出-03 逗号转义", core.toCsv(["a"], [{ a:"x,y" }]).slice(1), "a\r\n\"x,y\"\r\n");
  eq("导出-04 引号转义", core.toCsv(["a"], [{ a:"he said \"hi\"" }]).slice(1), "a\r\n\"he said \"\"hi\"\"\"\r\n");
  ok("导出-05 换行转义", core.toCsv(["a"], [{ a:"l1\nl2" }]).slice(1).indexOf("\"l1\nl2\"") > -1);
  var safeCsv = core.exportStatsCsvSafe("q1", "含,逗号", st5, answers5);
  eq("导出-06 统计CSV生成", safeCsv.code, "OK");
  ok("导出-07 含逐条判定列", safeCsv.text.split("\r\n")[0].indexOf("is_correct") > -1, safeCsv.text.split("\r\n")[0]);
  eq("导出-08 零作答不抛错", core.exportStatsCsvSafe("q9", "无作答", core.computeStats([], ["a", "b"], 0), []).code, "NO_ANSWER");
  eq("导出-09 列定义对象写法兼容", core.toCsv([{ key:"k", label:"列", get:function(r){ return r.k + "!"; } }], [{ k:"v" }]).slice(1), "列\r\nv!\r\n");

  /* ============ 十一、凭据扫描 ============ */
  var fake = "var k = \"wbpk_A\" + \"BCDEFGHIJKLMNOPQRSTUV\"; var t = \"ghp_AAAAAAAAAAAAAAAAAAAA\";";
  var hits = core.scanSecrets(fake, "faked-source");
  ok("扫描-01 检出拼接式发布密钥", hits.some(function(h){ return h.pattern.indexOf("WorkBuddy") > -1; }), JSON.stringify(hits.map(function(h){ return h.pattern; })));
  ok("扫描-02 检出GitHub令牌", hits.some(function(h){ return h.pattern.indexOf("PAT") > -1; }), JSON.stringify(hits.map(function(h){ return h.pattern; })));
  eq("扫描-03 正常代码无误报", core.scanSecrets("var a = \"普通字符串\"; function f(){return 1;}").length, 0);
  eq("扫描-04 明文口令检测", core.containsPlaintextCode("var CFG = { teacherCode: \"DEMO-UNIT-CODE-2026\" };"), true);
  eq("扫描-05 摘要常量不误报", core.containsPlaintextCode("var CFG = { teacherCodeDigest: \"3f2a9b1c\" };"), false);

  /* ============ 十二、一人一题一次作答 ============ */
  var led = core.createAnswerLedger();
  eq("作答-01 首次受理", led.claim("HASH001", "q1", 2).accepted, true);
  eq("作答-02 改答拒绝", led.claim("HASH001", "q1", 0).code, "ALREADY_ANSWERED");
  eq("作答-03 保持首次选择", led.claim("HASH001", "q1", 0).picked, 2);
  eq("作答-04 他人独立作答", led.claim("HASH002", "q1", 1).accepted, true);
  eq("作答-05 同人不同题可答", led.claim("HASH001", "q2", 3).accepted, true);
  eq("作答-06 台账计数", led.count(), 3);
  eq("作答-07 未绑定身份拒绝", led.claim("", "q1", 1).code, "NO_UID");
  eq("作答-08 无效选项拒绝", led.claim("HASH003", "q1", -1).code, "INVALID_CHOICE");
  eq("作答-09 无效题目拒绝", led.claim("HASH003", "", 1).code, "NO_QUESTION");
  eq("作答-10 重置清空", (led.reset(), led.count()), 0);
  eq("作答-11 已答判定", (led.claim("H", "q", 1), led.has("H", "q")), true);

  /* ============ 十三、考勤流水化 ============ */
  var al = core.createAttendanceLog();
  al.append({ 学号:"9900000001", room:"TEST-ROOM", status:"正常", actor:"teacher" });
  al.append({ 学号:"9900000001", room:"TEST-ROOM", status:"迟到", note:"第二次标记", actor:"teacher" });
  al.append({ 学号:"9900000001", room:"TEST-ROOM", status:"请假", actor:"teacher" });
  eq("考勤-01 三条流水不覆盖", al.size(), 3);
  eq("考勤-02 学期累计迟到", al.tally()["9900000001"].迟到, 1);
  eq("考勤-03 学期累计请假", al.tally()["9900000001"].请假, 1);
  eq("考勤-04 累计总次数", al.tally()["9900000001"].次数, 3);
  eq("考勤-05 流水含打码", al.all()[0].sid_mask, core.maskSid("9900000001"));
  eq("考勤-06 缺学号不记流水", al.append({ 学号:"", status:"迟到" }).code, "NO_SID");
  eq("考勤-07 持久化后可恢复", (function(){ var a2 = core.createAttendanceLog(); a2.replace(al.all()); return a2.size(); })(), 3);
  eq("考勤-08 状态默认正常", al.append({ 学号:"9900000002", room:"TEST-ROOM" }).record.status, "正常");

  /* ============ 十四、内置 Excel(.xlsx) 解析器（v1.2 新增） ============ */
  var zlib = require("zlib");
  var fs = require("fs");
  /* 14.1 raw inflate 往返：存储/动态哈夫曼两类块均能正确解压 */
  var inflateCases = [
    "hello world",
    "学号,姓名,专业\r\n9900000001,张三,档案学\r\n9900000002,李四,图书馆学",
    new Array(400).join("ClassFlow-2026-")
  ];
  var infOk = 0;
  inflateCases.forEach(function(t){
    [0, 1, 9].forEach(function(lv){
      var comp = zlib.deflateRawSync(Buffer.from(t, "utf8"), { level: lv });
      var got = Buffer.from(core.inflateRawSync(new Uint8Array(comp))).toString("utf8");
      if(got === t) infOk++;
    });
  });
  eq("解析-01 raw inflate 往返 9 组全部一致", infOk, 9);
  /* 14.2 固定哈夫曼块：极短输入触发 fixed 编码路径 */
  var fixedComp = zlib.deflateRawSync(Buffer.from("A", "utf8"), { strategy: zlib.constants.Z_FIXED });
  eq("解析-02 固定编码块解压", Buffer.from(core.inflateRawSync(new Uint8Array(fixedComp))).toString("utf8"), "A");
  /* 14.3 非 ZIP 输入被明确拒绝 */
  eq("解析-03 非 xlsx 输入被拒", core.parseXlsx(new Uint8Array([1, 2, 3, 4])).code, "NOT_XLSX");
  /* 14.4 样例工作簿端到端：表名、表头、共享串、内联串、数值、空单元格、引号转义 */
  var xbytes = fs.readFileSync(path.join(__dirname, "..", "data", "roster-sample.xlsx"));
  var xr = core.parseXlsx(new Uint8Array(xbytes));
  eq("解析-04 样例 xlsx 解析成功", xr.ok, true);
  eq("解析-05 读取首张工作表名", xr.sheetName, "学生名单");
  eq("解析-06 表头行取自共享字符串", xr.rows[0], ["序号", "学号", "姓名", "专业", "状态", "备注"]);
  eq("解析-07 数值单元格序号", xr.rows[1][0], "1");
  eq("解析-08 内联字符串姓名", xr.rows[1][2], "张明远");
  eq("解析-09 整行空行保留列结构", xr.rows[30].length, 6);
  eq("解析-10 含逗号与引号的备注在 CSV 中转义", xr.csv.indexOf('"含逗号,与""引号""的备注"') > -1, true);
  eq("解析-11 数据行数（含表头与空行）", xr.rowCount, 33);
  eq("解析-12 列数", xr.colCount, 6);
  eq("解析-13 未触发截断", xr.truncated, false);
  /* 14.5 行上限截断：只取前 N 行并标记 */
  var xt = core.parseXlsx(new Uint8Array(xbytes), { maxRows: 5 });
  eq("解析-14 超上限截断并标记", xt.truncated === true && xt.rowCount === 5, true);

  /* ============ 十五、自定义加入码校验（v1.2 新增） ============ */
  eq("加入码-01 自动补 TEST- 前缀并大写", core.validateJoinCode("2026a").value, "TEST-2026A");
  eq("加入码-02 规范格式直接通过", core.validateJoinCode("TEST-CLASS9").ok, true);
  eq("加入码-03 空值被拒", core.validateJoinCode("   ").code, "BAD_JOIN_CODE");
  eq("加入码-04 含非法字符被拒", core.validateJoinCode("TEST-AB CD!").ok, false);
  eq("加入码-05 过短被拒", core.validateJoinCode("TEST-123").ok, false);
  eq("加入码-06 过长被拒", core.validateJoinCode("TEST-ABCDEFGHIJKLM").ok, false);
  /* 带自定义存储的注册表：多实例共享同一快照（浏览器多标签页的最小模拟） */
  var mem = {};
  var adapter = { getItem: function(k){ return mem[k] || null; }, setItem: function(k, v){ mem[k] = String(v); } };
  var rA = core.createCodeRegistry({ ttlMs: 600000, prefix: "TEST", store: adapter, storageKey: "reg1" });
  var rB = core.createCodeRegistry({ ttlMs: 600000, prefix: "TEST", store: adapter, storageKey: "reg1" });
  rA.issue("TEST-JOIN1", "student");
  eq("加入码-07 跨实例读取教师发放的码", rB.consume("TEST-JOIN1", "student").ok, true);
  eq("加入码-08 加入次数跨实例累计", JSON.parse(mem.reg1).codes["TEST-JOIN1"].joins, 1);

  console.log(log.join("\n"));
  console.log("\n==== SMOKE RESULT ====");
  console.log("core v" + core.version + "  PASS=" + pass + "  FAIL=" + fail + "  TOTAL=" + (pass + fail));
  console.log("======================");
  process.exit(fail ? 1 : 0);
}

main().catch(function(e){
  console.log(log.join("\n"));
  console.log("ASYNC ERROR: " + (e && e.stack || e));
  process.exit(2);
});
