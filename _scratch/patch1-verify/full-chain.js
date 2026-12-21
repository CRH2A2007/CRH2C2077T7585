/* 完整链路验证：教师登录 → 发题 → 两名学生进班作答 → 教师取答卷 → 统计正确率
   用法: node full-chain.js            走交付包当前源码            期望 PASS 15 / FAIL 0
         node full-chain.js orig       走补丁前完整原文件夹具        期望 FAIL 7
         node full-chain.js partial    走"只补 unwrap、未调合并顺序"的中间态夹具  期望 FAIL 1
   partial 模式用于证明 DEF-15 有两处独立缺陷：只补 unwrap 仍会因 Object.assign
   顺序错误让 rec.options（JSON 字符串）覆盖归一化数组，故必须两处同改。
   本目录相对定位 ../../05-实施成果，无需改路径即可运行。 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..", "05-实施成果");
const MODE = process.argv[2] || "now";
const FIXTURE = MODE === "orig" ? "orig-cloud.js" : MODE === "partial" ? "partial.js" : null;
const FILES = ["src/classflow-core.js", "src/classflow-config.js", "src/classflow-auth.js",
               "src/classflow-live.js", "mock/cloud-mock.js", "src/classflow-cloud.js"];

function makeStore() {
  const m = Object.create(null);
  return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } };
}
const nodeCrypto = require("crypto").webcrypto;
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

for (const f of FILES) {
  let src;
  if (FIXTURE && f === "src/classflow-cloud.js") {
    src = fs.readFileSync(path.join(__dirname, FIXTURE), "utf8");
  } else {
    src = fs.readFileSync(path.join(ROOT, f), "utf8");
  }
  vm.runInContext(src, ctx, { filename: f });
}

const cloud = box.ClassFlowCloud, auth = box.ClassFlowAuth, live = box.ClassFlowLive;
const ok = b => (b ? "PASS" : "FAIL");
let fails = 0;
function check(name, cond, detail) { if (!cond) fails++; console.log(ok(!!cond) + "  " + name + (detail ? "  → " + detail : "")); }

(async () => {
  console.log("模式: " + (FIXTURE ? "对照夹具 " + FIXTURE : "当前源码") + "\n");

  const t = await auth.enterTeacher("TEST-ISAD", "丁老师", "CLASSFLOW-DEMO-2026");
  check("教师口令登录", !!t.ok, "加入码 " + t.code);

  /* 走同步层发题（真实路径：classflow.js 教师端「发布题目」→ live.publishQuestion） */
  const pub = await live.publishQuestion({ stem: "1+1=?", options: ["1", "2", "3"], answer_index: 1 });
  check("发题返回题目 id", pub && pub.id !== undefined && pub.id !== null, "id=" + JSON.stringify(pub && pub.id));
  check("返回值 options 仍是数组（未被 JSON 字符串覆盖）", pub && Array.isArray(pub.options), typeof (pub && pub.options));
  check("返回值 answer_index 仍是数字", pub && typeof pub.answer_index === "number", typeof (pub && pub.answer_index));

  const keys = JSON.parse(ls.getItem("isad_classflow_answerkey_v1") || "{}");
  check("答案键按真实题号落本机", Object.keys(keys).length === 1 && String(pub.id) in keys, JSON.stringify(keys));

  /* 两名学生凭码进班并作答 */
  const s1 = await auth.enterStudent("TEST-ISAD", "张三", t.code);
  check("学生1 凭码进班", !!s1.ok);
  const a1 = await live.submitAnswerOnce(pub.id, 1);
  check("学生1 首次点击选项可提交", !(a1 && a1.ok === false) && !String(a1 && a1.code).includes("some"), JSON.stringify(a1));

  const a2 = await live.submitAnswerOnce(pub.id, 2);
  check("学生1 二次提交被本地台账拦下", a2 && a2.ok === false, JSON.stringify(a2));

  const s2 = await auth.enterStudent("TEST-ISAD", "李四", t.code);
  check("学生2 凭码进班", !!s2.ok);
  const a3 = await live.submitAnswerOnce(pub.id, 2);
  check("学生2 可提交", !(a3 && a3.ok === false), JSON.stringify(a3));

  /* 教师取答卷并统计（票据按标签页隔离，此处先恢复教师身份，等价于回到教师那个标签页） */
  const t2 = await auth.enterTeacher("TEST-ISAD", "丁老师", "CLASSFLOW-DEMO-2026");
  check("教师身份可恢复", !!t2.ok);
  const rows = await live.fetchAnswers(pub.id);
  check("教师可取答卷明细", Array.isArray(rows) && rows.length === 2, "行数=" + (rows && rows.length));

  const q = { id: pub.id, stem: "1+1=?", options: ["1", "2", "3"], answers: rows };
  const st = live.refreshStats(q);
  check("统计有效人数=2", st.responses === 2, "responses=" + st.responses);
  check("正确率可算出（非 null）", st.accuracy !== null && st.accuracy !== undefined, "accuracy=" + st.accuracy);
  check("正确率=50%（1 对 1 错）", st.accuracy === 50, "accuracy=" + st.accuracy);

  console.log("\n" + (fails === 0 ? "全部通过" : "未通过项 " + fails));
  process.exit(fails === 0 ? 0 : 1);
})().catch(e => { console.log("链路异常: " + e.message); process.exit(2); });
