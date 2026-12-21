/* bug 04 验证：令牌键名统一后，界面层录入 → 归档层可读 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ROOT = path.join(__dirname, "..", "..", "05-实施成果");

const ui = fs.readFileSync(path.join(ROOT, "src/classflow.js"), "utf8");
const arch = fs.readFileSync(path.join(ROOT, "src/classflow-archive.js"), "utf8");

let fails = 0;
function check(name, cond, detail) { if (!cond) fails++; console.log((cond ? "PASS" : "FAIL") + "  " + name + (detail ? "  → " + detail : "")); }

/* 静态：两侧键名一致 */
const uiKey = (ui.match(/var GH_TOKEN_KEY = "([^"]+)"/) || [])[1];
const archKeys = [...arch.matchAll(/s\.(?:getItem|setItem|removeItem)\("([^"]+)"/g)].map(m => m[1]);
check("T1 界面层键名与归档层一致", archKeys.length > 0 && archKeys.every(k => k === uiKey), uiKey + " vs " + [...new Set(archKeys)].join(","));
check("T2 界面层已不再引用旧键名", !ui.includes("github_token_v1"));
check("T3 归档调用显式传入 token", /ar\.run\(ctx, \{ token: getToken\(\) \}\)/.test(ui));

/* 行为：模拟「云」面板存令牌 → 归档层 getToken 能读到 */
function makeStore() { const o = Object.create(null); return { getItem: k => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: k => { delete o[k]; } }; }
const nodeCrypto = require("crypto").webcrypto;
const ls = makeStore(), ss = makeStore();
const box = {
  crypto: { subtle: { digest: (a, b) => nodeCrypto.subtle.digest(a, new Uint8Array(b)) }, getRandomValues: a => nodeCrypto.getRandomValues(a) },
  localStorage: ls, sessionStorage: ss,
  document: { addEventListener() {}, removeEventListener() {}, visibilityState: "visible", createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} }, head: { appendChild() {} } },
  fetch: () => Promise.resolve({ ok: false }),
  setTimeout, clearTimeout, TextEncoder, TextDecoder, Promise, JSON, Date, Math, Object, Array, String, Number, Boolean, RegExp, Error, Uint8Array, console,
  Blob: function () {}, URL: { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }
};
box.self = box; box.window = box; box.globalThis = box;
const ctx = vm.createContext(box);
for (const f of ["src/classflow-core.js", "src/classflow-config.js", "src/classflow-auth.js", "src/classflow-archive.js"]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f });
}
/* 模拟界面层存储动作：GH_TOKEN_KEY 现值 + 复选记住 */
vm.runInContext("sessionStorage.setItem(\"" + uiKey + "\", \"ghp_SIMULATED_TOKEN_123456\")", ctx);
const readBack = vm.runInContext("window.ClassFlowArchive.getToken()", ctx);
check("T4 面板存令牌后归档层读得到", readBack === "ghp_SIMULATED_TOKEN_123456", readBack ? readBack.slice(0, 8) + "…" : "(空)");

/* 缺令牌时仍正确报 TOKEN_MISSING（回归保护） */
vm.runInContext("sessionStorage.removeItem(\"" + uiKey + "\")", ctx);
const empty = vm.runInContext("window.ClassFlowArchive.getToken()", ctx);
check("T5 清掉令牌后归档层读到空", empty === "", JSON.stringify(empty));

console.log("\n==== 令牌键名验证：FAIL=" + fails + " ====");
process.exit(fails ? 1 : 0);
