/* bug 02 越权验证：把 classflow.js 里真实的守卫代码块抽出来在沙箱执行
   判定逻辑不是另写一份，而是从交付包源码原样提取，避免"测试与实现各说各话" */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..", "05-实施成果");
const UI = fs.readFileSync(path.join(ROOT, "src/classflow.js"), "utf8");

/* 1) 提取守卫代码块（TEACHER_ACTIONS 到 isTeacher 定义结束） */
const m = UI.match(/var TEACHER_ACTIONS = \{[\s\S]*?\n  function isTeacher\(\)[^\n]*\n/);
if (!m) { console.log("FAIL  未能从源码提取守卫代码块"); process.exit(1); }
const guardSrc = m[0];

/* 2) 沙箱：注入真实身份层 + 桩 toast/audit，执行提取出的真实源码 */
const nodeCrypto = require("crypto").webcrypto;
function makeStore() { const o = Object.create(null); return { getItem: k => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: k => { delete o[k]; } }; }
const ls = makeStore(), ss = makeStore();
const box = {
  crypto: {
    subtle: { digest: (a, b) => { const h = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) h[i] = b[i]; return nodeCrypto.subtle.digest(a, h); } },
    getRandomValues: arr => { const h = new Uint8Array(arr.length); nodeCrypto.getRandomValues(h); for (let i = 0; i < arr.length; i++) arr[i] = h[i]; return arr; }
  },
  localStorage: ls, sessionStorage: ss,
  document: { addEventListener() {}, removeEventListener() {}, visibilityState: "visible", createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} }, head: { appendChild() {} } },
  fetch: () => Promise.resolve({ ok: false, status: 599, text: () => Promise.resolve("no net") }),
  setTimeout, clearTimeout, setInterval, clearInterval,
  TextEncoder, TextDecoder, Promise, JSON, Date, Math, Object, Array, String, Number, Boolean, RegExp, Error, Uint8Array, Buffer, console,
  Blob: function () {}, URL: { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }
};
box.self = box; box.window = box; box.globalThis = box;
const ctx = vm.createContext(box);
for (const f of ["src/classflow-core.js", "src/classflow-config.js", "src/classflow-auth.js", "src/classflow-live.js", "mock/cloud-mock.js", "src/classflow-cloud.js"]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f });
}

let toasts = [], audits = [];
box.__t = function (msg) { toasts.push(msg); };
box.__a = function () { };
vm.runInContext([
  "function auth(){ return window.ClassFlowAuth || null; }",
  "function hasCloud(){ return !!window.ClassFlowCloud; }",
  "function cloud(){ return window.ClassFlowCloud; }",
  "function liveIdentity(){ var a=auth(); if(!a) return hasCloud()?cloud().getIdentity():null; var w=a.who?a.who():null; return (w&&w.role)?w:null; }",
  "function toast(m){ window.__t(m); }",
  "function audit(n,r,d){ window.__a(n,r,d); }",
  guardSrc,
  "window.__guard = { teacherOnly: teacherOnly, isTeacher: isTeacher, TEACHER_ACTIONS: TEACHER_ACTIONS };"
].join("\n"), ctx, { filename: "guard-harness" });

const auth = box.ClassFlowAuth, G = box.__guard;
let fails = 0;
function check(name, cond, detail) { if (!cond) fails++; console.log((cond ? "PASS" : "FAIL") + "  " + name + (detail ? "  → " + detail : "")); }

const TEACHER_BUTTONS = ["roster", "rollcall", "export", "archive",
  "doPick", "save", "doUpload", "localSave", "rebind", "reload", "import", "clear", "download", "archiveLocal"];

(async () => {
  console.log("=== bug 02 权限守卫验证 ===\n");

  /* A. 教师口令登录后，全部教师功能放行 */
  const t = await auth.enterTeacher("TEST-ISAD", "丁老师", "CLASSFLOW-DEMO-2026");
  check("A1 教师登录成功", !!t.ok, "加入码 " + t.code);
  toasts = []; audits = [];
  let blocked = TEACHER_BUTTONS.filter(b => !G.teacherOnly(G.TEACHER_ACTIONS[b] || b));
  check("A2 教师点 14 个功能全部放行", blocked.length === 0, "被误挡: " + blocked.join(","));
  check("A3 教师操作无「需要教师权限」提示", toasts.length === 0, JSON.stringify(toasts));

  /* B. 学生票据下，全部教师功能被拒且文案正确 */
  const s = await auth.enterStudent("TEST-ISAD", "张三", t.code);
  check("B1 学生凭码进班", !!s.ok);
  toasts = [];
  let allowed = TEACHER_BUTTONS.filter(b => G.teacherOnly(G.TEACHER_ACTIONS[b] || b));
  check("B2 学生点 14 个功能全部被拒", allowed.length === 0, "漏放行: " + allowed.join(","));
  check("B3 提示文案逐字为「需要教师权限」", toasts.length === TEACHER_BUTTONS.length && toasts.every(x => x === "需要教师权限"), toasts[0] + " ×" + toasts.length);

  /* C. 考勤/备注用的 isTeacher 同口径 */
  check("C1 学生身份 isTeacher 为 false", G.isTeacher() === false);
  check("C2 教师功能键全覆盖（名单/点名/考勤写入/上传/归档）",
    ["roster", "rollcall", "save", "clear", "archive", "export"].every(k => k in G.TEACHER_ACTIONS),
    Object.keys(G.TEACHER_ACTIONS).join(","));

  /* D. 学生篡改本机身份存储也无法提权（票据为准） */
  ls.setItem("isad_classflow_live_identity_v1", JSON.stringify({ role: "teacher", name: "张三", room: "TEST-ISAD" }));
  ss.setItem("isad_classflow_session_v1", JSON.stringify({ role: "teacher", name: "张三", room: "TEST-ISAD" }));
  toasts = [];
  check("D1 改本机身份数据后学生仍被拒", G.teacherOnly("全班名单") === false);
  check("D2 篡改后依旧提示需要教师权限", toasts[0] === "需要教师权限", JSON.stringify(toasts));

  /* E. 接线检查：调用点确实带守卫 */
  check("E1 工具条名单走守卫", /action === "roster"\)\{ if\(teacherOnly\(TEACHER_ACTIONS\.roster\)/.test(UI));
  check("E2 工具条点名走守卫", /action === "rollcall"\)\{ if\(teacherOnly\(TEACHER_ACTIONS\.rollcall\)/.test(UI));
  check("E3 工具条上传走守卫", /action === "export"\)\{ if\(teacherOnly\(TEACHER_ACTIONS\.export\)/.test(UI));
  check("E4 弹窗内二次入口统一拦截", /if\(TEACHER_ACTIONS\[a\] && !teacherOnly\(TEACHER_ACTIONS\[a\]\)\) return;/.test(UI));
  check("E5 归档改走教师守卫", /if\(!teacherOnly\(TEACHER_ACTIONS\.archive\)\)\{ return; \}/.test(UI));
  check("E6 考勤写入有第二道闸", /考勤标记是教师专属动作[\s\S]{0,120}if\(!isTeacher\(\)\)\{ refreshRosterRows\(\); toast\("需要教师权限"/.test(UI));
  check("E7 备注写入有第二道闸", /名单备注同属教师维护范围[\s\S]{0,80}if\(!isTeacher\(\)\)\{ toast\("需要教师权限"/.test(UI));
  check("E8 文案未用旧措辞「仅教师可」", !UI.includes("仅教师可"));

  /* F. 学生正常功能不受影响：作答链路仍通 */
  const tr = await auth.enterTeacher("TEST-ISAD", "丁老师", "CLASSFLOW-DEMO-2026");
  check("F0 教师身份恢复（等价于回到教师标签页）", !!tr.ok);
  const lv = vm.runInContext("window.ClassFlowLive", ctx);
  const pub = await lv.publishQuestion({ stem: "1+1=?", options: ["1", "2", "3"], answer_index: 1 });
  check("F1 教师发题仍可用", pub && pub.id !== undefined && pub.id !== null, "id=" + JSON.stringify(pub && pub.id));
  const st = await auth.enterStudent("TEST-ISAD", "李四", tr.code);
  check("F1b 学生重新进班", !!st.ok);
  const a1 = await lv.submitAnswerOnce(pub.id, 1);
  check("F2 学生作答不受权限守卫影响", !(a1 && a1.ok === false), JSON.stringify(a1));

  console.log("\n==== 权限守卫结果：FAIL=" + fails + " ====");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error("脚本异常", e); process.exit(1); });
