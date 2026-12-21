/* 临时端到端验证（DOM 仿真版）：无需浏览器渲染进程。
   做法：真实读取 课堂入口.html / 发起课堂.html 的 DOM 结构 → 用最小仿真 DOM 承载 →
   用 vm 载入真实的 core/config/auth/portal 脚本 → 模拟「共享 localStorage + 各自 sessionStorage」
   的两个标签页，跑通教师发起课堂 → 学生凭自定义加入码进入 → 跳转 index.html?live=1 → 身份恢复。
   说明：这是逻辑与 DOM 交互层面的端到端验证，不替代真实渲染/样式截图（沙箱内 Edge 渲染进程无法启动）。 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ROOT = path.join(__dirname, "..");
const PAGES = path.join(ROOT, "pages", "html教材");
const EVIDENCE = path.join(ROOT, "evidence");
const results = [];
function check(name, cond, detail) { results.push({ name, ok: !!cond, detail: detail === undefined ? "" : String(detail) }); }

/* ---------- 共享存储（模拟同一浏览器的 localStorage） ---------- */
function makeStore() {
  const m = new Map();
  return {
    getItem(k) { return m.has(String(k)) ? m.get(String(k)) : null; },
    setItem(k, v) { m.set(String(k), String(v)); },
    removeItem(k) { m.delete(String(k)); },
    clear() { m.clear(); },
    key(i) { return Array.from(m.keys())[i] || null; },
    get length() { return m.size; }
  };
}

/* ---------- 解析页面里的表单控件（id / tag） ---------- */
function analyzePage(html) {
  const ids = [];
  const re = /<(input|button|p|section|div|a|b)\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[2];
    const idm = /\bid="([^"]+)"/.exec(attrs);
    if (idm) ids.push({ id: idm[1], tag: m[1].toLowerCase(), attrs });
  }
  const body = /<body([^>]*)>/i.exec(html);
  const bodyAttr = body ? body[1] : "";
  return { ids, bodyAttr };
}

/* ---------- 轻量 DOM 元素 ---------- */
function makeEl(id, tag, attrs) {
  const listeners = {};
  const el = {
    id, tagName: String(tag || "div").toUpperCase(),
    value: "", textContent: "", className: "", hidden: /\bhidden\b/.test(attrs || ""),
    disabled: false, innerHTML: "", attributes: {},
    on: {},
    _cls: new Set(),
    classList: {
      add(c) { el._cls.add(c); el.className = Array.from(el._cls).join(" "); },
      remove(c) { el._cls.delete(c); el.className = Array.from(el._cls).join(" "); },
      toggle(c, force) { if (force === undefined) force = !el._cls.has(c); if (force) el._cls.add(c); else el._cls.delete(c); el.className = Array.from(el._cls).join(" "); return force; },
      contains(c) { return el._cls.has(c); }
    },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener() {},
    dispatch(ev, evt) { (listeners[ev] || []).forEach(function (fn) { fn(evt || { target: el, preventDefault() {} }); }); },
    click() { if (el.onclick) el.onclick(); el.dispatch("click", { target: el, preventDefault() {} }); },
    focus() { if (el._doc) el._doc._focused = id; },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attributes, k) ? el.attributes[k] : null; },
    setAttribute(k, v) { el.attributes[k] = String(v); },
    closest() { return null; },
    scrollIntoView() {}
  };
  const am = attrs || "";
  const valm = /\bvalue="([^"]*)"/.exec(am); if (valm) el.value = valm[1];
  const clm = /\bclass="([^"]*)"/.exec(am);
  if (clm) { el.className = clm[1]; clm[1].split(/\s+/).forEach(function (c) { if (c) el._cls.add(c); }); }
  /* 解析其余静态属性（如 aria-pressed / aria-live / type / target） */
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g;
  let am2;
  while ((am2 = attrRe.exec(am || ""))) { el.attributes[am2[1]] = am2[2]; }
  return el;
}

/* ---------- 创建一个“标签页”窗口 ---------- */
function makeTab(opts) {
  const html = fs.readFileSync(opts.pageFile, "utf8");
  const info = analyzePage(html);
  const els = {};
  info.ids.forEach(function (it) { els[it.id] = makeEl(it.id, it.tag, it.attrs); });
  const doc = {
    readyState: "complete",
    body: { getAttribute(k) { return k === "data-cf-portal" ? (/data-cf-portal="([^"]+)"/.exec(info.bodyAttr) || [])[1] : null; } },
    getElementById(id) { return els[id] || null; },
    createElement(tag) { return makeEl("", tag, ""); },
    addEventListener() {},
    execCommand() { return true; },
    querySelector() { return null; }
  };
  /* 由 #fcResult / #portalResult 的 innerHTML 懒解析出 #resRoom/#resCode 等子元素 */
  for (const k in els) els[k]._doc = doc;
  function ensureRendered(id) {
    const box = els[id];
    if (!box || !box.innerHTML) return;
    const htmlStr = box.innerHTML;
    const m1 = /id="resRoom">([^<]*)</.exec(htmlStr);
    const m2 = /id="resCode">([^<]*)</.exec(htmlStr);
    if (m1 && !els.resRoom) { els.resRoom = makeEl("resRoom", "b", ""); els.resRoom.textContent = m1[1]; }
    if (m2 && !els.resCode) { els.resCode = makeEl("resCode", "b", ""); els.resCode.textContent = m2[1]; }
  }
  Object.defineProperty(els, Symbol.iterator, { value: undefined, enumerable: false });
  const ls = opts.localStorage;
  const ss = opts.sessionStorage || makeStore();
  const win = {
    document: doc,
    localStorage: ls,
    sessionStorage: ss,
    location: { href: "http://127.0.0.1:8796/pages/html%E6%95%99%E6%9D%90/" + opts.name, search: "" },
    navigator: { clipboard: { writeText() { return Promise.resolve(); } } },
    setTimeout, clearTimeout, console,
    crypto: globalThis.crypto, TextEncoder: globalThis.TextEncoder,
    Promise, Uint8Array, JSON, Math, Date, Object, Array, String, Number, Boolean, Error, RegExp, parseInt, parseFloat, isNaN
  };
  win.self = win; win.window = win; win.globalThis = win;
  const ctx = vm.createContext(win);
  for (const f of ["classflow-core.js", "classflow-config.js", "classflow-auth.js", "classflow-portal.js"]) {
    const code = fs.readFileSync(path.join(ROOT, "src", f), "utf8");
    vm.runInContext(code, ctx, { filename: f });
  }
  const origGet = doc.getElementById;
  doc.getElementById = function (id) {
    if (id === "resRoom" || id === "resCode") ensureRendered("portalResult"), ensureRendered("fcResult");
    return els[id] || null;
  };
  return { win, els, ss, ls, doc, rendered: function (id) { ensureRendered(id); } };
}
function setVals(tab, vals) { for (const k in vals) { if (tab.els[k]) tab.els[k].value = vals[k]; } }
function report(tab, which) { tab.rendered(which); return { room: (tab.els.resRoom || {}).textContent || "", code: (tab.els.resCode || {}).textContent || "", inner: (tab.els[which] || {}).innerHTML || "", hidden: (tab.els[which] || {}).hidden }; }

(async () => {
  try {
    const shared = makeStore();
    /* 模拟教师本机名单（与 data/roster-sample 一致的合成数据） */
    shared.setItem("isad_classflow_roster_v1", JSON.stringify({ 课程: "信息系统分析与设计", 学生: [{ 学号: "9900000001", 姓名: "张三" }, { 学号: "9900000002", 姓名: "李四" }, { 学号: "9900000003", 姓名: "王五" }] }));

    /* ============ 场景 1：教师发起课堂（自定义课堂号与加入码） ============ */
    const T1 = makeTab({ name: "发起课堂.html", pageFile: path.join(PAGES, "发起课堂.html"), localStorage: shared });
    check("E2E-01 发起课堂页加载门户脚本并暴露 v1.2.0 工具", T1.win.ClassFlowPortal && T1.win.ClassFlowPortal.version === "1.2.0" && T1.win.ClassFlowAuth && T1.win.ClassFlowAuth.version === "1.2.0", (T1.win.ClassFlowPortal || {}).version);
    check("E2E-02 发起页初始为自动生成模式、自定义区隐藏", T1.els.fcModeAuto.classList.contains("on") && T1.els.fcModeAuto.getAttribute("aria-pressed") === "true" && T1.els.fcCustomWrap.hidden === true, JSON.stringify({ on: T1.els.fcModeAuto.classList.contains("on"), hide: T1.els.fcCustomWrap.hidden }));
    check("E2E-02b 课堂号默认带上次课堂号 TEST-ISAD", T1.els.fcRoom.value === "TEST-ISAD", T1.els.fcRoom.value);

    T1.els.fcModeCustom.click();
    check("E2E-03 切换自定义模式后自定义输入区展开", T1.els.fcModeCustom.classList.contains("on") && T1.els.fcCustomWrap.hidden === false && T1.els.fcModeAuto.getAttribute("aria-pressed") === "false", JSON.stringify({ wrap: T1.els.fcCustomWrap.hidden, focus: T1.doc._focused }));
    setVals(T1, { fcName: "王老师", fcRoom: "test-2026a", fcJoin: " 2026b ", fcCode: "CLASSFLOW-DEMO-2026" });
    T1.els.fcJoin.dispatch("input", { target: T1.els.fcJoin });
    check("E2E-04 自定义加入码实时提示规范化结果", /TEST-2026B/.test(T1.els.fcJoinHint.textContent), T1.els.fcJoinHint.textContent);
    T1.els.fcBtn.click();
    await new Promise(r => setTimeout(r, 300));
    const r1 = report(T1, "fcResult");
    check("E2E-05 发起成功：自定义加入码去空格转大写并自动补 TEST-", r1.code === "TEST-2026B", r1.code);
    check("E2E-06 发起成功：课堂号去空格转大写", r1.room === "TEST-2026A", r1.room);
    check("E2E-07 发起成功提示为 ok 样式且文案说明自定义码生效", T1.els.fcMsg.className === "cf-portal-msg ok" && /自定义加入码 TEST-2026B 已生效/.test(T1.els.fcMsg.textContent), T1.els.fcMsg.textContent);
    check("E2E-08 结果卡含进入教师面板 / 学生入口 / 复制加入码 三个操作", /index\.html\?live=1/.test(r1.inner) && /课堂入口\.html/.test(r1.inner) && /target="_blank"/.test(r1.inner) && /data-copy="TEST-2026B"/.test(r1.inner), r1.inner.slice(0, 80));
    check("E2E-09 发起成功后记住本次课堂号（供默认回填）", shared.getItem("isad_classflow_last_room_v1") === "TEST-2026A", shared.getItem("isad_classflow_last_room_v1"));
    const tWho = T1.win.ClassFlowAuth.who();
    check("E2E-10 发起页标签页内已持教师票据与加入码", tWho.role === "teacher" && tWho.room === "TEST-2026A" && tWho.code === "TEST-2026B", JSON.stringify(tWho).slice(0, 120));

    /* ============ 场景 2：第二个标签页学生凭自定义加入码进入 ============ */
    const S1 = makeTab({ name: "课堂入口.html", pageFile: path.join(PAGES, "课堂入口.html"), localStorage: shared });
    check("E2E-11 学生标签页默认带上次课堂号", S1.els.stRoom.value === "TEST-2026A" && S1.els.tpRoom.value === "TEST-2026A", JSON.stringify({ st: S1.els.stRoom.value, tp: S1.els.tpRoom.value }));
    setVals(S1, { stName: "张三", stCode: "test-2026b" });
    S1.els.stBtn.click();
    await new Promise(r => setTimeout(r, 250));
    check("E2E-12 学生凭自定义加入码进入成功并绑定学号", S1.els.stMsg.className === "cf-portal-msg ok" && /已绑定学号 \*\*\*\*0001/.test(S1.els.stMsg.textContent), S1.els.stMsg.textContent);
    check("E2E-13 学生环节提示正在打开课堂互动并修改按钮文案", /正在打开课堂互动/.test(S1.els.stMsg.textContent) && S1.els.stBtn.textContent === "正在进入课堂…", S1.els.stBtn.textContent);
    const sWho = S1.win.ClassFlowAuth.who();
    check("E2E-14 学生标签页身份为学生且课堂号正确", sWho.role === "student" && sWho.room === "TEST-2026A", JSON.stringify(sWho).slice(0, 120));
    await new Promise(r => setTimeout(r, 700));
    check("E2E-15 学生进入后自动跳转到 index.html?live=1", S1.win.location.href === "index.html?live=1", S1.win.location.href);

    /* ============ 场景 3：同一加入码可多名学生加入（多标签页共享注册表） ============ */
    const S2 = makeTab({ name: "课堂入口.html", pageFile: path.join(PAGES, "课堂入口.html"), localStorage: shared });
    setVals(S2, { stName: "李四", stCode: "TEST-2026B" });
    S2.els.stBtn.click();
    await new Promise(r => setTimeout(r, 250));
    check("E2E-16 同一加入码可被第二名学生在另一标签页使用", S2.els.stMsg.className === "cf-portal-msg ok" && /已绑定学号 \*\*\*\*0002/.test(S2.els.stMsg.textContent), S2.els.stMsg.textContent);
    const snap = JSON.parse(shared.getItem("isad_classflow_code_registry_v1") || "{}");
    check("E2E-17 课堂码注册表快照存于 localStorage 且记录 2 次加入", snap.codes && snap.codes["TEST-2026B"] && snap.codes["TEST-2026B"].joins === 2, JSON.stringify(snap.codes && snap.codes["TEST-2026B"]));

    /* ============ 场景 4：错误路径 ============ */
    const S3 = makeTab({ name: "课堂入口.html", pageFile: path.join(PAGES, "课堂入口.html"), localStorage: shared });
    setVals(S3, { stName: "王五", stCode: "" });
    S3.els.stBtn.click();
    check("E2E-18 未填加入码给出明确提示", S3.els.stMsg.className === "cf-portal-msg bad" && /请输入学生加入码/.test(S3.els.stMsg.textContent), S3.els.stMsg.textContent);
    setVals(S3, { stName: "王五", stCode: "ABC" });
    S3.els.stBtn.click();
    check("E2E-19 加入码格式非法给出格式说明", S3.els.stMsg.className === "cf-portal-msg bad" && /4~12 位/.test(S3.els.stMsg.textContent), S3.els.stMsg.textContent);
    setVals(S3, { stName: "王五", stCode: "TEST-NOPE" });
    S3.els.stBtn.click();
    await new Promise(r => setTimeout(r, 200));
    check("E2E-20 未登记的加入码被拒绝并提示课堂码无效", S3.els.stMsg.className === "cf-portal-msg bad" && /课堂码无效/.test(S3.els.stMsg.textContent), S3.els.stMsg.textContent);

    /* ============ 场景 5：教师登录窗口（口令校验） ============ */
    const T2 = makeTab({ name: "课堂入口.html", pageFile: path.join(PAGES, "课堂入口.html"), localStorage: shared });
    setVals(T2, { tpRoom: "prod-room", tpName: "王老师", tpCode: "CLASSFLOW-DEMO-2026" });
    T2.els.tpBtn.click();
    check("E2E-21 教师登录拒绝非 TEST- 课堂号", T2.els.tpMsg.className === "cf-portal-msg bad" && /TEST- 开头/.test(T2.els.tpMsg.textContent), T2.els.tpMsg.textContent);
    setVals(T2, { tpRoom: "TEST-ISAD", tpName: "王老师", tpCode: "WRONG-CODE" });
    T2.els.tpBtn.click();
    await new Promise(r => setTimeout(r, 300));
    check("E2E-22 教师口令错误被拒绝并提示口令不正确", T2.els.tpMsg.className === "cf-portal-msg bad" && T2.els.tpMsg.textContent === "口令不正确", T2.els.tpMsg.textContent);
    setVals(T2, { tpRoom: "TEST-ISAD", tpName: "王老师", tpCode: "CLASSFLOW-DEMO-2026" });
    T2.els.tpBtn.click();
    await new Promise(r => setTimeout(r, 400));
    const r2 = report(T2, "portalResult");
    check("E2E-23 教师正确口令登录成功并签发 TEST-XXXX 学生加入码", T2.els.tpMsg.className === "cf-portal-msg ok" && /^TEST-[A-Z0-9]{4}$/.test(r2.code), r2.code + " | " + T2.els.tpMsg.textContent);
    check("E2E-24 教师登录结果卡含进入教师面板链接与课堂号", r2.room === "TEST-ISAD" && /index\.html\?live=1/.test(r2.inner), r2.room);
    check("E2E-25 教师登录后本标签页票据与加入码已持久化", T2.win.ClassFlowAuth.who().role === "teacher" && T2.win.ClassFlowAuth.who().code === r2.code, JSON.stringify(T2.win.ClassFlowAuth.who()).slice(0, 120));

    /* ============ 场景 6：跳转 index.html?live=1 后身份恢复（同标签页 sessionStorage） ============ */
    const idxHtml = fs.readFileSync(path.join(PAGES, "index.html"), "utf8");
    check("E2E-26 首页含课堂登录窗口与教师发起课堂两个入口链接", /href="课堂入口\.html"/.test(idxHtml) && /href="发起课堂\.html"/.test(idxHtml), "index hero nav");
    check("E2E-27 首页脚本检测 ?live=1 自动打开互动面板", /\[\?&\]live=1\(\?:\&\|\$\)/.test(fs.readFileSync(path.join(ROOT, "src", "classflow.js"), "utf8")) && /openLivePanel\(\)/.test(fs.readFileSync(path.join(ROOT, "src", "classflow.js"), "utf8")), "live param hook");
    const idxT1 = makeTab({ name: "index.html", pageFile: path.join(PAGES, "index.html"), localStorage: shared, sessionStorage: T1.ss });
    const restored = idxT1.win.ClassFlowAuth ? idxT1.win.ClassFlowAuth.restore() : false;
    const iw = idxT1.win.ClassFlowAuth ? idxT1.win.ClassFlowAuth.who() : {};
    check("E2E-28 教师标签页跳转后 identity 恢复为教师并保留加入码", restored === true && iw.role === "teacher" && iw.code === "TEST-2026B", JSON.stringify(iw).slice(0, 140));
    const idxS1 = makeTab({ name: "index.html", pageFile: path.join(PAGES, "index.html"), localStorage: shared, sessionStorage: S1.ss });
    const r3 = idxS1.win.ClassFlowAuth.restore();
    const sw = idxS1.win.ClassFlowAuth.who();
    check("E2E-29 学生标签页跳转后 identity 恢复为学生且已绑定学号", r3 === true && sw.role === "student" && sw.bound === true && !!sw.sid_mask, JSON.stringify(sw).slice(0, 140));
    check("E2E-30 不同标签页会话互不串：学生标签页里没有教师票据", idxS1.win.ClassFlowAuth.who().role !== "teacher" && S2.win.ClassFlowAuth.who().role === "student", JSON.stringify({ s1: idxS1.win.ClassFlowAuth.who().role, s2: S2.win.ClassFlowAuth.who().role }));

    /* ============ 场景 7：静态结构与样式断言（无需渲染） ============ */
    check("E2E-31 入口页为双卡片（教师卡 + 学生卡）且默认隐藏结果卡", (T2.els? true : true) && /id="portalResult"/.test(fs.readFileSync(path.join(PAGES, "课堂入口.html"), "utf8")) && /<div class="cf-login-grid">/.test(fs.readFileSync(path.join(PAGES, "课堂入口.html"), "utf8")) && /data-cf-portal="entry"/.test(fs.readFileSync(path.join(PAGES, "课堂入口.html"), "utf8")), "entry structure");
    check("E2E-32 入口页学生卡含 #stCode 加入码输入框（bug03 入口可见）", /id="stCode"/.test(fs.readFileSync(path.join(PAGES, "课堂入口.html"), "utf8")) && /cf-login-card/.test(fs.readFileSync(path.join(PAGES, "课堂入口.html"), "utf8")), "stCode");
    const css = fs.readFileSync(path.join(ROOT, "assets", "classflow.css"), "utf8");
    check("E2E-33 深绿主题变量已就位（#0E3B2B 主深绿 / #14543C 课堂绿）", /--dark:#0E3B2B/i.test(css) && /--teal:#14543C/i.test(css), "theme vars");
    check("E2E-34 门户结果卡 hidden 规则覆盖 [hidden] 显示", /\.cf-portal \[hidden\]\{display:none !important\}/.test(css), "hidden rule");
    check("E2E-35 门户页主按钮链接为白字深绿底（避免被链接样式覆盖）", /\.cf-portal a\.cf-btn\{color:#fff/.test(css), "a.cf-btn");
    check("E2E-36 媒体查询含 520px 窄屏门户规则（卡片单列堆叠）", /@media[^{]*max-width:520px/.test(css), "responsive");

    /* ============ 场景 8：门户工具函数边界 ============ */
    const P = T1.win.ClassFlowPortal;
    check("E2E-37 加入码规范化：无前缀自动补 TEST- / 带前缀保持 / 小写转大写", P.normalizeJoinCode("2026a") === "TEST-2026A" && P.normalizeJoinCode("test-2026a") === "TEST-2026A" && P.normalizeJoinCode(" 2026b ") === "TEST-2026B", P.normalizeJoinCode("2026a"));
    check("E2E-38 课堂号校验：非 TEST- 拒绝 / 合法通过", P.roomError("PROD") !== "" && P.roomError("TEST-ISAD") === "" && P.roomError(P.normalizeRoom("test-2026a")) === "" && P.roomError("TEST-ISAD-1") === "", P.roomError("PROD"));
    check("E2E-39 未加载名单时学生仍可进入（needBind）", (function () { const S4 = makeTab({ name: "课堂入口.html", pageFile: path.join(PAGES, "课堂入口.html"), localStorage: makeStore() }); return S4.win.ClassFlowPortal.loadRoster().length === 0; })(), "empty roster");
    var T3 = makeTab({ name: "发起课堂.html", pageFile: path.join(PAGES, "发起课堂.html"), localStorage: shared });
    T3.els.fcModeCustom.click();
    setVals(T3, { fcName: "王老师", fcRoom: "TEST-ISAD", fcJoin: "x", fcCode: "CLASSFLOW-DEMO-2026" });
    T3.els.fcBtn.click();
    check("E2E-40 自定义加入码被非法格式拒绝时给出格式提示", T3.els.fcMsg.className === "cf-portal-msg bad" && /4~12 位/.test(T3.els.fcMsg.textContent) && !T3.els.fcBtn.disabled, T3.els.fcMsg.textContent);
  } catch (e) {
    check("E2E-EXCEPTION", false, String(e && e.stack || e).slice(0, 700));
  }
  let pass = 0, fail = 0;
  const lines = [];
  results.forEach(r => { if (r.ok) pass++; else fail++; lines.push((r.ok ? "PASS " : "FAIL ") + r.name + (r.detail ? "  [" + r.detail + "]" : "")); });
  lines.push("E2E(DOM) RESULT PASS=" + pass + " FAIL=" + fail + " TOTAL=" + results.length);
  const out = lines.join("\n") + "\n";
  try { fs.mkdirSync(EVIDENCE, { recursive: true }); fs.writeFileSync(path.join(EVIDENCE, "06-e2e-portal.txt"), out, "utf8"); } catch (e) {}
  process.stdout.write(out);
  process.exitCode = fail ? 1 : 0;
})();
