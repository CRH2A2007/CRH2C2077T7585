/* 仓库坐标注入验证：deploy.js 覆盖生效 + 生产写保护不误判 + 默认坐标不被破坏 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ROOT = path.join(__dirname, "..", "..", "05-实施成果");

function makeStore() { const o = Object.create(null); return { getItem: k => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: k => { delete o[k]; } }; }
function boot(withDeploy) {
  const box = {
    crypto: require("crypto").webcrypto,
    localStorage: makeStore(), sessionStorage: makeStore(),
    document: { addEventListener() {}, removeEventListener() {}, visibilityState: "visible", createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} }, head: { appendChild() {} } },
    fetch: () => Promise.resolve({ ok: false }),
    setTimeout, clearTimeout, TextEncoder, TextDecoder, Promise, JSON, Date, Math, Object, Array, String, Number, Boolean, RegExp, Error, Uint8Array, console,
    Blob: function () {}, URL: { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }
  };
  box.self = box; box.window = box; box.globalThis = box;
  const ctx = vm.createContext(box);
  const files = ["src/classflow-core.js"];
  if (withDeploy) files.push("deploy/classflow-deploy.js");
  files.push("src/classflow-config.js");
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f });
  return vm.runInContext("window.ClassFlowConfig", ctx);
}

let fails = 0;
function check(name, cond, detail) { if (!cond) fails++; console.log((cond ? "PASS" : "FAIL") + "  " + name + (detail ? "  → " + detail : "")); }

const dep = boot(true), plain = boot(false);

check("P1 注入后归属为你的仓库", dep.CFG.ghOwner === "CRH2A2007" && dep.CFG.ghRepo === "7585", dep.CFG.ghOwner + "/" + dep.CFG.ghRepo);
check("P2 API 地址随之改变", dep.ghApi("").indexOf("/repos/CRH2A2007/7585") > -1, dep.ghApi(""));
check("P3 网页地址随之改变", dep.repoUrl() === "https://github.com/CRH2A2007/7585", dep.repoUrl());
check("P4 新坐标未被误判为生产（允许写入）", dep.guardOk === true || (dep.guard && dep.guard.ok === true), JSON.stringify(dep.guard && dep.guard.risks));
check("P5 未注入时默认坐标不变（自测基线不破）", plain.CFG.ghOwner === "self-lab-dev" && plain.CFG.ghRepo === "isad-classflow-data", plain.CFG.ghOwner + "/" + plain.CFG.ghRepo);
check("P6 分支/名单文件名等未被连带改动", dep.CFG.ghBranch === "main" && dep.CFG.rosterFile === "选课名单.json", dep.CFG.ghBranch + " / " + dep.CFG.rosterFile);
check("P7 生产坐标仍会被一票否决", (function () { try { dep.assertWritable({ owner: "DSDH-Python", repo: "ISAD", branch: "main" }); return false; } catch (e) { return /PRODUCTION_WRITE_BLOCKED/.test(e.message); } })());
check("P7b 自己的仓库通过写保护断言", (function () { try { dep.assertWritable({ owner: "CRH2A2007", repo: "7585", branch: "main" }); return true; } catch (e) { return false; } })());

/* 页面接线：deploy.js 必须在 config.js 之前 */
const idx = fs.readFileSync(path.join(ROOT, "pages/html教材/index.html"), "utf8");
check("P8 页面已引入部署脚本", idx.includes("classflow-deploy.js"));
check("P9 引入顺序正确（deploy 先于 config）", idx.indexOf("classflow-deploy.js") < idx.indexOf("classflow-config.js"));
const gen = fs.readFileSync(path.join(ROOT, "tools/gen-pages.js"), "utf8");
check("P10 生成器模板已同步", gen.includes("classflow-deploy.js"));

console.log("\n==== 坐标注入验证：FAIL=" + fails + " ====");
process.exit(fails ? 1 : 0);
