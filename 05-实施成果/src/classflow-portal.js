/* ===========================================================
   ClassFlow Portal · 课堂入口与教师发起课堂（v1.2 新增）
   页面：pages/html教材/课堂入口.html（教师/学生明确登录窗口）
         pages/html教材/发起课堂.html（自定义课堂号 + 学生加入码）
   依赖：classflow-core.js → classflow-config.js → classflow-auth.js
   职责：
     · 教师登录：口令摘要比对 → 签发短时效票据 + 学生加入码
     · 学生进入：校验学生加入码 → 按本机名单绑定学号 → 跳转互动面板
     · 发起课堂：教师自定义课堂号与加入码（仍强制 TEST- 前缀，隔离生产）
   边界：票据只写入当前标签页 sessionStorage，跳转 index.html?live=1 后由
        auth.restore() 续接身份；本页不写任何云端/仓库数据。
   =========================================================== */
(function(root){
  "use strict";

  var doc = root.document || null;

  function byId(id){ return doc ? doc.getElementById(id) : null; }
  function esc(v){
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function core(){ return root.ClassFlowCore || null; }
  function auth(){ return root.ClassFlowAuth || null; }
  function cfg(){ var c = root.ClassFlowConfig; return (c && c.CFG) || {}; }

  var DEFAULT_ROOM = "TEST-ISAD";
  var LAST_ROOM_KEY = "isad_classflow_last_room_v1";

  function defaultRoom(){ return cfg().defaultRoom || DEFAULT_ROOM; }
  function rosterKey(){ return cfg().storageKey || "isad_classflow_roster_v1"; }
  function ttlMinutes(){
    var ms = Number(cfg().codeTtlMs) || 15 * 60 * 1000;
    return Math.max(1, Math.round(ms / 60000));
  }

  /* 本机名单（教师导入后写在 localStorage）；缺失时返回空数组，学生进入后仍可再绑定学号 */
  function loadRoster(){
    try {
      var raw = root.localStorage ? root.localStorage.getItem(rosterKey()) : null;
      var d = raw ? JSON.parse(raw) : null;
      return (d && Array.isArray(d.学生)) ? d.学生 : [];
    } catch(e){ return []; }
  }
  function getLastRoom(){
    try {
      var r = root.localStorage ? root.localStorage.getItem(LAST_ROOM_KEY) : "";
      return r || defaultRoom();
    } catch(e){ return defaultRoom(); }
  }
  function rememberRoom(r){
    try { if(root.localStorage) root.localStorage.setItem(LAST_ROOM_KEY, String(r || "")); } catch(e){}
  }

  /* 课堂号规范化：去空格、转大写；演示环境强制 TEST- 前缀 */
  function normalizeRoom(v){
    return String(v == null ? "" : v).trim().toUpperCase().replace(/\s+/g, "");
  }
  function roomError(room){
    if(!room) return "请输入课堂号";
    if(room.indexOf("TEST-") !== 0) return "演示环境课堂号须以 TEST- 开头（例如 TEST-ISAD）";
    if(!/^TEST-[A-Z0-9-]{2,19}$/.test(room)) return "课堂号格式无效：TEST- 后接 2–19 位字母、数字或 -（例如 TEST-ISAD、TEST-2026A）";
    return "";
  }

  /* 学生加入码规范化：去空格、转大写，未带 “-” 时自动补 TEST- 前缀 */
  function normalizeJoinCode(v){
    var c = String(v == null ? "" : v).trim().toUpperCase().replace(/\s+/g, "");
    if(c && c.indexOf("-") < 0) c = "TEST-" + c;
    return c;
  }

  function setMsg(el, text, kind){
    if(!el) return;
    el.textContent = text || "";
    el.className = "cf-portal-msg" + (text && kind ? " " + kind : "");
  }
  function disable(btn, flag){ if(btn) btn.disabled = !!flag; }

  function copyText(text, btn){
    function done(){
      if(!btn) return;
      var old = btn.getAttribute("data-label") || btn.textContent;
      btn.setAttribute("data-label", old);
      btn.textContent = "已复制";
      setTimeout(function(){ btn.textContent = old; }, 1600);
    }
    function fallback(){
      try {
        var ta = doc.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        doc.body.appendChild(ta);
        ta.select();
        var ok = doc.execCommand && doc.execCommand("copy");
        ta.parentNode.removeChild(ta);
        if(ok) done();
      } catch(e){}
    }
    try {
      if(root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText){
        root.navigator.clipboard.writeText(text).then(done, fallback);
        return;
      }
    } catch(e){}
    fallback();
  }

  /* 教师登录成功 / 发起课堂成功后的结果卡：课堂号 + 学生加入码 + 操作步骤 */
  function renderTeacherResult(res, ctx){
    var box = byId(ctx === "launch" ? "fcResult" : "portalResult");
    if(!box) return;
    var title = ctx === "launch" ? "课堂已发起 · 学生可以加入" : "教师登录成功 · 课堂码已签发";
    var steps = ctx === "launch"
      ? '<li>把上方「课堂号 + 学生加入码」投屏或口述给学生。</li>' +
        '<li>学生打开「课堂入口」，选学生卡，填写课堂号、姓名与加入码即可加入。</li>' +
        '<li>教师点击「进入教师面板」，在互动面板发布随堂题、查看飘字与作答统计。</li>'
      : '<li>把上方「课堂号 + 学生加入码」投屏或口述给学生。</li>' +
        '<li>学生另开一个标签页打开「课堂入口」，选学生卡并输入课堂号、姓名与加入码。</li>' +
        '<li>教师点击「进入教师面板」，在互动面板发布随堂题、查看飘字与作答统计。</li>';
    var custom = res.customCode ? '<span class="cf-ok-inline">已按教师自定义的加入码生效</span>' : '';
    box.innerHTML =
      '<h2>' + esc(title) + '</h2>' +
      '<div class="cf-result-row">' +
        '<div class="cf-result-box"><span>课堂号</span><b id="resRoom">' + esc(res.room) + '</b></div>' +
        '<div class="cf-result-box"><span>学生加入码</span><b id="resCode">' + esc(res.code) + '</b></div>' +
      '</div>' +
      '<p class="cf-sub">把课堂号与学生加入码投屏或口述给学生：加入码约 ' + ttlMinutes() +
        ' 分钟内有效、可由多人使用；过期后回到本页重新发起即可。' + custom + '</p>' +
      '<ol>' + steps + '</ol>' +
      '<div class="cf-actions">' +
        '<a class="cf-btn" href="index.html?live=1">进入教师面板</a>' +
        '<a class="cf-btn ghost" href="课堂入口.html" target="_blank" rel="noopener">打开学生入口（新标签页）</a>' +
        '<button type="button" class="cf-btn ghost" data-copy="' + esc(res.code) + '">复制加入码</button>' +
      '</div>';
    box.hidden = false;
    if(box.scrollIntoView){
      try { box.scrollIntoView({ behavior:"smooth", block:"nearest" }); } catch(e){}
    }
  }

  /* ---------------- 课堂入口页 ---------------- */
  function bindEnter(ids, fn){
    ids.forEach(function(id){
      var el = byId(id);
      if(!el) return;
      el.addEventListener("keydown", function(e){
        if(e.key === "Enter" || e.keyCode === 13){ e.preventDefault(); fn(); }
      });
    });
  }

  function doTeacherLogin(){
    var a = auth();
    var btn = byId("tpBtn"), msg = byId("tpMsg");
    var room = normalizeRoom(byId("tpRoom") ? byId("tpRoom").value : "");
    var name = trim(byId("tpName") ? byId("tpName").value : "");
    var code = byId("tpCode") ? byId("tpCode").value : "";
    var err = roomError(room);
    if(err){ setMsg(msg, err, "bad"); return; }
    if(!name){ setMsg(msg, "请输入教师姓名或称呼", "bad"); return; }
    if(!trim(code)){ setMsg(msg, "请输入教师口令", "bad"); return; }
    if(!a || typeof a.enterTeacher !== "function"){ setMsg(msg, "身份层未加载，请刷新页面后重试", "bad"); return; }
    disable(btn, true);
    setMsg(msg, "正在校验口令并签发课堂码…", "");
    Promise.resolve(a.enterTeacher(room, name, code)).then(function(res){
      disable(btn, false);
      if(!res || !res.ok){
        setMsg(msg, (res && (res.reason || res.code)) || "登录失败，请重试", "bad");
        return;
      }
      rememberRoom(room);
      setMsg(msg, "口令校验通过，课堂码已签发。", "ok");
      renderTeacherResult(res, "entry");
    }).catch(function(e){
      disable(btn, false);
      setMsg(msg, "登录失败：" + String(e && e.message || e), "bad");
    });
  }

  function doStudentLogin(){
    var a = auth();
    var btn = byId("stBtn"), msg = byId("stMsg");
    var room = normalizeRoom(byId("stRoom") ? byId("stRoom").value : "");
    var name = trim(byId("stName") ? byId("stName").value : "");
    var join = normalizeJoinCode(byId("stCode") ? byId("stCode").value : "");
    var err = roomError(room);
    if(err){ setMsg(msg, err, "bad"); return; }
    if(!name){ setMsg(msg, "请输入姓名", "bad"); return; }
    if(!join){ setMsg(msg, "请输入学生加入码（教师投屏的课堂码）", "bad"); return; }
    var c = core();
    if(c && typeof c.validateJoinCode === "function"){
      var vc = c.validateJoinCode(join);
      if(!vc.ok){ setMsg(msg, vc.reason || "加入码格式无效", "bad"); return; }
      join = vc.value;
    }
    if(!a || typeof a.enterStudent !== "function"){ setMsg(msg, "身份层未加载，请刷新页面后重试", "bad"); return; }
    disable(btn, true);
    setMsg(msg, "正在校验加入码并加入课堂…", "");
    Promise.resolve(a.enterStudent(room, name, join, loadRoster())).then(function(res){
      if(!res || !res.ok){
        disable(btn, false);
        setMsg(msg, (res && (res.reason || res.code)) || "加入失败，请重试", "bad");
        return;
      }
      rememberRoom(room);
      var bound = !!(res && res.sid_mask);
      var text = bound
        ? ("已加入课堂，已绑定学号 " + res.sid_mask + (res.姓名 ? "（" + res.姓名 + "）" : "") + "，正在打开课堂互动…")
        : "已加入课堂（未匹配到唯一学号，进入后可在互动面板绑定学号），正在打开课堂互动…";
      setMsg(msg, text, "ok");
      btn.textContent = "正在进入课堂…";
      setTimeout(function(){ root.location.href = "index.html?live=1"; }, 650);
    }).catch(function(e){
      disable(btn, false);
      setMsg(msg, "加入失败：" + String(e && e.message || e), "bad");
    });
  }

  function initEntry(){
    var lr = getLastRoom();
    if(byId("tpRoom")) byId("tpRoom").value = lr;
    if(byId("stRoom")) byId("stRoom").value = lr;
    if(byId("tpBtn")) byId("tpBtn").addEventListener("click", doTeacherLogin);
    if(byId("stBtn")) byId("stBtn").addEventListener("click", doStudentLogin);
    bindEnter(["tpRoom", "tpName", "tpCode"], doTeacherLogin);
    bindEnter(["stRoom", "stName", "stCode"], doStudentLogin);
  }

  /* ---------------- 教师发起课堂页 ---------------- */
  function initLaunch(){
    var roomInput = byId("fcRoom");
    if(roomInput && !roomInput.value) roomInput.value = getLastRoom();
    var mode = "auto";
    var autoBtn = byId("fcModeAuto"), customBtn = byId("fcModeCustom");
    var wrap = byId("fcCustomWrap"), join = byId("fcJoin"), hint = byId("fcJoinHint");

    function sync(){
      var custom = mode === "custom";
      if(autoBtn){ autoBtn.classList.toggle("on", !custom); autoBtn.setAttribute("aria-pressed", String(!custom)); }
      if(customBtn){ customBtn.classList.toggle("on", custom); customBtn.setAttribute("aria-pressed", String(custom)); }
      if(wrap) wrap.hidden = !custom;
      if(custom && join) join.focus();
    }
    if(autoBtn) autoBtn.addEventListener("click", function(){ mode = "auto"; sync(); });
    if(customBtn) customBtn.addEventListener("click", function(){ mode = "custom"; sync(); });
    if(join) join.addEventListener("input", function(){
      if(!hint) return;
      var v = normalizeJoinCode(join.value);
      if(!v){ hint.textContent = "须以 TEST- 开头，后接 4–12 位大写字母或数字；未写 TEST- 会自动补全。"; return; }
      var c = core();
      if(c && typeof c.validateJoinCode === "function"){
        var r = c.validateJoinCode(v);
        hint.textContent = r.ok ? ("将使用加入码：" + r.value) : (r.reason || "加入码格式无效");
      }
    });
    if(byId("fcBtn")) byId("fcBtn").addEventListener("click", doLaunch);
    bindEnter(["fcName", "fcRoom", "fcJoin", "fcCode"], doLaunch);
    sync();
  }

  function doLaunch(){
    var a = auth();
    var btn = byId("fcBtn"), msg = byId("fcMsg");
    var name = trim(byId("fcName") ? byId("fcName").value : "");
    var room = normalizeRoom(byId("fcRoom") ? byId("fcRoom").value : "");
    var code = byId("fcCode") ? byId("fcCode").value : "";
    var customMode = !!(byId("fcModeCustom") && byId("fcModeCustom").classList.contains("on"));
    if(!name){ setMsg(msg, "请输入教师姓名或称呼", "bad"); return; }
    var err = roomError(room);
    if(err){ setMsg(msg, err, "bad"); return; }
    var joinVal = "";
    if(customMode){
      var raw = byId("fcJoin") ? byId("fcJoin").value : "";
      if(!trim(raw)){ setMsg(msg, "请填写自定义加入码，或切换为「自动生成」", "bad"); return; }
      joinVal = normalizeJoinCode(raw);
      var c = core();
      if(c && typeof c.validateJoinCode === "function"){
        var vc = c.validateJoinCode(joinVal);
        if(!vc.ok){ setMsg(msg, vc.reason || "加入码格式无效", "bad"); return; }
        joinVal = vc.value;
      } else if(!/^TEST-[A-Z0-9]{4,12}$/.test(joinVal)){
        setMsg(msg, "加入码须以 TEST- 开头，后接 4–12 位大写字母或数字（如 TEST-2026A）", "bad");
        return;
      }
    }
    if(!trim(code)){ setMsg(msg, "请输入教师口令", "bad"); return; }
    if(!a || typeof a.enterTeacher !== "function"){ setMsg(msg, "身份层未加载，请刷新页面后重试", "bad"); return; }
    disable(btn, true);
    setMsg(msg, customMode ? "正在校验口令并登记自定义加入码…" : "正在校验口令并自动生成课堂码…", "");
    var opts = customMode ? { joinCode: joinVal } : undefined;
    Promise.resolve(a.enterTeacher(room, name, code, opts)).then(function(res){
      disable(btn, false);
      if(!res || !res.ok){
        setMsg(msg, (res && (res.reason || res.code)) || "发起失败，请重试", "bad");
        return;
      }
      rememberRoom(room);
      setMsg(msg, res.customCode
        ? ("发起成功，自定义加入码 " + res.code + " 已生效。")
        : "发起成功，已自动生成学生加入码。", "ok");
      renderTeacherResult(res, "launch");
    }).catch(function(e){
      disable(btn, false);
      setMsg(msg, "发起失败：" + String(e && e.message || e), "bad");
    });
  }

  function boot(){
    if(!doc || !doc.body) return;
    var page = doc.body.getAttribute("data-cf-portal");
    if(page === "entry") initEntry();
    else if(page === "launch") initLaunch();
  }

  if(doc){
    if(doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot);
    else boot();
    doc.addEventListener("click", function(e){
      var t = e.target;
      var b = (t && t.closest) ? t.closest("[data-copy]") : null;
      if(!b) return;
      copyText(b.getAttribute("data-copy") || "", b);
    });
  }

  /* 供自动化检查与页面排错使用（只读工具函数） */
  root.ClassFlowPortal = {
    version: "1.2.0",
    normalizeRoom: normalizeRoom,
    roomError: roomError,
    normalizeJoinCode: normalizeJoinCode,
    getLastRoom: getLastRoom,
    loadRoster: loadRoster
  };
})(typeof self !== "undefined" ? self : this);
