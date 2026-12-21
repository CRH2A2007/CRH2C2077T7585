/* DEF-15 用户报错的精确复现：(rows || []).some is not a function
   背景：publishQuestion 漏 unwrap 会让界面层拿不到题号，学生点选项时先被 NO_QUESTION 挡下，
        看不到用户报的那条错。真实教室里的路径是——题号由「题目通道」同步到学生端（该通道 unwrap 正确），
        学生拿真实题号提交 → 进入 submitAnswer 的查重环节 → 该环节漏 unwrap → 抛 TypeError。
   本脚本按该真实路径复现：
     node def15-typeerror.js          走交付包当前源码 → 期望 提交成功（缺陷已修）
     node def15-typeerror.js orig     走补丁前原文件夹具 orig-cloud.js → 期望 复现用户报错
   判定不靠猜：只有捕获到消息含 "some is not a function" 的异常才算复现成功。 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..", "05-实施成果");
const FIXTURE = process.argv[2] === "orig" ? "orig-cloud.js" : null;
const FILES = ["src/classflow-core.js", "src/classflow-config.js", "src/classflow-auth.js",
               "src/classflow-live.js", "mock/cloud-mock.js", "src/classflow-cloud.js"];

function makeStore() { const o = Object.create(null); return { getItem: k => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: k => { delete o[k]; } }; }
const nodeCrypto = require("crypto").webcrypto;
const box = {
  crypto: {
    subtle: { digest: (a, b) => { const h = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) h[i] = b[i]; return nodeCrypto.subtle.digest(a, h); } },
    getRandomValues: a => { const h = new Uint8Array(a.length); nodeCrypto.getRandomValues(h); for (let i = 0; i < a.length; i++) a[i] = h[i]; return a; }
  },
  localStorage: makeStore(), sessionStorage: makeStore(),
  document: { addEventListener() {}, removeEventListener() {}, visibilityState: "visible", createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} }, head: { appendChild() {} } },
  fetch: () => Promise.resolve({ ok: false, status: 599, text: () => Promise.resolve("no net") }),
  setTimeout, clearTimeout, setInterval, clearInterval,
  TextEncoder, TextDecoder, Promise, JSON, Date, Math, Object, Array, String, Number, Boolean, RegExp, Error, Uint8Array, Buffer, console,
  Blob: function () {}, URL: { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }
};
box.self = box; box.window = box; box.globalThis = box;
const ctx = vm.createContext(box);
for (const f of FILES) {
  const src = (FIXTURE && f === "src/classflow-cloud.js")
    ? fs.readFileSync(path.join(__dirname, FIXTURE), "utf8")
    : fs.readFileSync(path.join(ROOT, f), "utf8");
  vm.runInContext(src, ctx, { filename: f });
}
const cloud = box.ClassFlowCloud, auth = box.ClassFlowAuth;

(async () => {
  console.log("模式: " + (FIXTURE ? "补丁前夹具 " + FIXTURE : "当前源码") + "\n");

  const t = await auth.enterTeacher("TEST-ISAD", "丁老师", "CLASSFLOW-DEMO-2026");
  if (!t.ok) throw new Error("教师登录失败：" + t.reason);
  await cloud.publishQuestion({ room: "TEST-ISAD", stem: "以下哪项是列表类型？", options: ["int", "list", "str", "dict"], answer_index: 1 });

  /* 关键一步：题号不取 publishQuestion 的返回值，而是走「题目通道」重查，
     与学生端实际拿到题号的方式一致（该通道在补丁前后都正确 unwrap）。 */
  const rows = await cloud.fetchQuestions(0);
  const realId = rows && rows[0] && rows[0].id;
  console.log("题目通道取到的真实题号 =", JSON.stringify(realId));

  const s = await auth.enterStudent("TEST-ISAD", "合成学生", t.code);
  if (!s.ok) throw new Error("学生加入失败：" + s.reason);

  try {
    const r = await cloud.submitAnswer({ question_id: realId, choice: 1 });
    console.log("结果: 提交成功，无异常  →", JSON.stringify(r));
    console.log(FIXTURE ? "\n未复现（夹具未触发该报错，需查前置条件）" : "\n当前源码不再抛 TypeError，DEF-15 已修");
  } catch (e) {
    const msg = String((e && e.message) || e);
    const hit = /some is not a function/.test(msg);
    console.log("结果: 抛出异常 → " + msg.slice(0, 90));
    console.log(FIXTURE
      ? (hit ? "\n已复现用户报错（TypeError: (rows || []).some is not a function）" : "\n异常类型不符，非目标报错")
      : "\n当前源码不应抛错，请检查");
  }
})().catch(e => { console.error("脚本异常:", e.message); process.exitCode = 1; });
