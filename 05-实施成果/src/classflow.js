/* ===========================================================
   ClassFlow · 《信息系统分析与设计》课堂悬浮条
   功能：名单导入 / 考勤状态标记 / 选课名单.json 生成 · 弹幕 · 练习入口
   依赖：无（原生 JS）；样式见 style.css 末尾 ClassFlow 段
   =========================================================== */
(function(){
  "use strict";

  /* v1.1：外部坐标全部来自配置层，本文件不再硬编码生产仓库 */
  var STORE_KEY  = "isad_classflow_roster_v1";
  var SESSION_KEY = "isad_classflow_prompted_v1";
  var ROSTER_URL = "../%E9%80%89%E8%AF%BE%E5%90%8D%E5%8D%95.json";
  var REPO_FILE = "选课名单.json";
  var DB_NAME = "isad-classflow";
  var GH_API = "https://api.github.com/repos/self-lab-dev/isad-classflow-data";
  var GH_BRANCH = "main";
  /* bug 04：键名必须与归档层 classflow-archive.js 读写的一致（gh_token_v1），
     否则「云」面板存进去的令牌归档永远读不到，一点归档就报 TOKEN_MISSING */
  var GH_TOKEN_KEY = "isad_classflow_gh_token_v1";
  var STATUS = ["正常", "请假", "缺勤", "迟到", "早退", "其他"];
  var STATUS_CODE = {"正常":"normal", "请假":"leave", "缺勤":"absent", "迟到":"late", "早退":"early", "其他":"other"};
  var SEEDS = [
    "欢迎来到《信息系统分析与设计》课堂",
    "ClassFlow 演示飘字已开启，请文明发言",
    "有疑问可以课后在课程仓库提 Issue",
    "第 1—9 章实验共用同一项目主线",
    "记得保存学习进度与练习证据"
  ];

  var state = {
    roster: {课程:"信息系统分析与设计", 更新时间:"", 学生:[]},
    modal: null,
    lastFocus: null,
    toastTimer: null,
    danmakuOn: false,
    danmakuTimer: null,
    rosterView: {filter:"全部", keyword:""},
    githubToken: "",
    /* v1.1：dmStop/qStop 由 live 层接管；qList 本机题目缓存；viaLive 标记走互动层轮询
       attLog 为考勤流水，importReport 为导入校验结果 */
    live: {dmStop:null, qStop:null, lastDm:0, lastQ:0, currentQ:0, dmList:[], qList:[], viaLive:false},
    attLog: null,
    attLogKey: "isad_classflow_attendance_v1",
    importReport: null,
    bindTarget: null
  };

  function cloud(){ return window.ClassFlowCloud || null; }
  function core(){ return window.ClassFlowCore || null; }
  function auth(){ return window.ClassFlowAuth || null; }
  function live(){ return window.ClassFlowLive || null; }
  function archive(){ return window.ClassFlowArchive || null; }
  function conf(){ return window.ClassFlowConfig || null; }
  /* 配置层可用时以配置为准，便于教师部署时只改一处 */
  function ghApi(){
    var c = conf();
    if(c && typeof c.ghApi === "function"){ try { return c.ghApi(""); } catch(e){} }
    return GH_API;
  }
  function ghBranch(){
    var c = conf();
    return (c && c.CFG && c.CFG.ghBranch) || GH_BRANCH;
  }
  function rosterFileName(){
    var c = conf();
    return (c && c.CFG && c.CFG.rosterFile) || REPO_FILE;
  }

  /* ---------------- v1.1 审计与考勤流水（FR-04 / FR-13） ----------------
     审计五要素：时间、操作者、动作、对象、结果。写不进云端也不阻断主流程，
     只在内存累积并由归档层落盘为 audit.jsonl。 */
  var auditLines = [];
  function audit(action, result, extra){
    var c = core(), a = auth();
    if(!c || typeof c.auditEvent !== "function") return null;
    try {
      var actor = (a && a.who && a.who().role) ? (a.who().role + ":" + (a.who().name || "anon")) : "local:anon";
      var ev = c.auditEvent(actor, action, (extra && extra.target_id) || "-", result, extra || {});
      auditLines.push(ev);
      if(auditLines.length > 5000) auditLines = auditLines.slice(-3000);
      return ev;
    } catch(e){ return null; }
  }
  function auditAll(){ return auditLines.slice(); }
  function attLog(){
    var c = core();
    if(!c || typeof c.createAttendanceLog !== "function") return null;
    if(!state.attLog){
      state.attLog = c.createAttendanceLog();
      try {
        var raw = localStorage.getItem(state.attLogKey);
        if(raw && state.attLog.replace) state.attLog.replace(JSON.parse(raw));
      } catch(e){}
    }
    return state.attLog;
  }
  function saveAttLog(){
    var l = attLog(); if(!l) return;
    try { localStorage.setItem(state.attLogKey, JSON.stringify(l.all())); } catch(e){}
  }
  /* 当前课堂号：已登录取身份层，否则回退配置默认值，保证流水记录不缺维度 */
  function liveRoom(){
    var a = auth();
    try { if(a && a.room && a.room()) return a.room(); } catch(e){}
    var c = conf();
    if(c && c.CFG && c.CFG.defaultRoom) return c.CFG.defaultRoom;
    return "TEST-ISAD";
  }
  function maskOf(sid){
    var c = core();
    if(!c || typeof c.maskSid !== "function") return "";
    try { return c.maskSid(sid); } catch(e){ return ""; }
  }
  function auditActorName(){
    var a = auth();
    try {
      var w = a && a.who ? a.who() : null;
      if(w && w.role) return w.role + ":" + (w.name || "anon");
    } catch(e){}
    return "local:anon";
  }

  /* ---------------- 通用工具 ---------------- */
  function esc(v){
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function byId(id){ return document.getElementById(id); }
  function baseHref(){
    try { return decodeURIComponent(location.pathname).indexOf("html教材") > -1 ? "" : "../html教材/"; }
    catch(e){ return ""; }
  }
  function isHomepage(){
    return /index\.html$/.test(location.pathname) && decodeURIComponentSafe(location.pathname).indexOf("html教材") > -1;
  }
  function decodeURIComponentSafe(s){
    try { return decodeURIComponent(s); } catch(e){ return s; }
  }
  function toast(msg, type){
    var t = byId("cfToast");
    if(!t){
      t = document.createElement("div");
      t.id = "cfToast";
      t.className = "cf-toast";
      t.setAttribute("role", "status");
      t.setAttribute("aria-live", "polite");
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = "cf-toast show" + (type ? " " + type : "");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function(){ t.className = "cf-toast"; }, 3200);
  }

  /* ---------------- 名单解析 ---------------- */
  function detectDelimiter(line){
    var s = String(line || "");
    var tabs = (s.match(/\t/g) || []).length;
    var commas = (s.match(/,/g) || []).length;
    var cn = (s.match(/，/g) || []).length;
    var semi = (s.match(/;/g) || []).length;
    var best = null, max = 0;
    if(tabs > max){ best = "\t"; max = tabs; }
    if(commas > max){ best = ","; max = commas; }
    if(cn > max){ best = "，"; max = cn; }
    if(semi > max){ best = ";"; max = semi; }
    return best;
  }
  function parseCsvLine(line){
    var out = [], cur = "", quoted = false;
    for(var i = 0; i < line.length; i++){
      var c = line.charAt(i);
      if(c === '"'){
        if(quoted && line.charAt(i + 1) === '"'){ cur += '"'; i++; }
        else quoted = !quoted;
      }else if(c === "," && !quoted){
        out.push(cur.trim()); cur = "";
      }else cur += c;
    }
    out.push(cur.trim());
    return out;
  }
  function splitLine(line, delim){
    if(delim === null) return line.trim().split(/\s{2,}/).map(trim);
    if(delim === ",") return parseCsvLine(line);
    return line.split(delim).map(trim);
  }
  function pick(o, keys){
    for(var i = 0; i < keys.length; i++){
      var v = o[keys[i]];
      if(v !== undefined && v !== null && v !== "") return v;
    }
    return "";
  }
  function normalizeData(data){
    var arr = Array.isArray(data) ? data : ((data && (data.学生 || data.students || data.data)) || []);
    if(!Array.isArray(arr)) return [];
    return arr.map(function(o){
      return {
        序号: pick(o, ["序号", "no", "NO", "index", "order"]),
        学号: pick(o, ["学号", "studentId", "student_id", "sid", "id", "ID"]),
        姓名: pick(o, ["姓名", "name", "Name"]),
        专业: pick(o, ["专业", "major", "Major", "院系"]),
        状态: pick(o, ["状态", "status", "statusText"]),
        备注: pick(o, ["备注", "note", "remark"])
      };
    });
  }
  function parseRosterText(text){
    var t = String(text || "").trim();
    if(!t) return {header:[], rows:[], hasHeader:false};
    if(t.charAt(0) === "[" || t.charAt(0) === "{"){
      var data;
      try { data = JSON.parse(t); }
      catch(e){ throw new Error("JSON 解析失败：" + e.message); }
      var arr = normalizeData(data);
      if(!arr.length) throw new Error("JSON 中没有读到学生记录");
      var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
      return {
        header: keys,
        rows: arr.map(function(s){ return keys.map(function(k){ return s[k] || ""; }); }),
        hasHeader: true,
        json: true
      };
    }
    var lines = t.split(/\r?\n/).filter(function(l){ return l.trim(); });
    var delim = detectDelimiter(lines[0]);
    var matrix = lines.map(function(l){ return splitLine(l, delim); });
    var width = 0;
    matrix.forEach(function(r){ if(r.length > width) width = r.length; });
    if(width > 12) width = 12;
    matrix.forEach(function(r){ while(r.length < width) r.push(""); });
    var hasHeader = matrix[0].some(function(c){
      return /学号|姓名|专业|序号|student|name|major|^id$|^no\.?$/i.test(trim(c));
    });
    var header = hasHeader ? matrix[0].slice(0, width) : [];
    if(!hasHeader){ for(var i = 0; i < width; i++) header.push("第" + (i + 1) + "列"); }
    var rows = hasHeader ? matrix.slice(1) : matrix;
    return {header:header, rows:rows, hasHeader:hasHeader, delimiter:delim};
  }
  function guessMapping(parsed){
    var g = {};
    var patterns = {
      学号: /学号|student\s*id|^id$|^sno$|^no\./i,
      姓名: /姓名|名字|^name$/i,
      专业: /专业|major|院系/i,
      状态: /状态|考勤|status/i,
      备注: /备注|说明|note|remark/i,
      序号: /序号|^no\.?$|编号|index|序/i
    };
    ["学号", "姓名", "专业", "状态", "备注", "序号"].forEach(function(k){
      for(var i = 0; i < parsed.header.length; i++){
        if(g[k] === undefined && patterns[k].test(trim(parsed.header[i]))) g[k] = i;
      }
    });
    if(!parsed.hasHeader){
      if(parsed.header.length >= 4){ g.序号 = 0; g.学号 = 1; g.姓名 = 2; g.专业 = 3; }
      else if(parsed.header.length === 3){ g.学号 = 0; g.姓名 = 1; g.专业 = 2; }
      else if(parsed.header.length === 2){ g.学号 = 0; g.姓名 = 1; }
    }
    return g;
  }

  /* ---------------- 存取与 JSON ---------------- */
  function loadLocal(){
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var data = raw ? JSON.parse(raw) : null;
      return data && Array.isArray(data.学生) ? data : null;
    } catch(e){ return null; }
  }
  function saveLocal(){
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state.roster));
      return true;
    } catch(e){
      toast("本机存储不可用，状态可能无法保留", "warn");
      return false;
    }
  }
  function hasRoster(){ return state.roster.学生.length > 0; }
  function rosterJson(){
    return JSON.stringify({
      课程: state.roster.课程 || "信息系统分析与设计",
      更新时间: state.roster.更新时间 || "",
      学生: state.roster.学生.map(function(s){
        return {
          序号: Number(s.序号) || 0,
          学号: String(s.学号 || ""),
          姓名: String(s.姓名 || ""),
          专业: String(s.专业 || ""),
          状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
          备注: String(s.备注 || "")
        };
      })
    }, null, 2);
  }
  function downloadJson(text){
    try {
      var blob = new Blob([text], {type:"application/json;charset=utf-8"});
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "选课名单.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
      return true;
    } catch(e){ return false; }
  }
  /* ---- 导出到仓库：绑定目录后可一键写入 ---- */
  function openDb(){
    return new Promise(function(resolve, reject){
      if(!window.indexedDB){ reject(new Error("浏览器不支持目录记忆")); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function(){ req.result.createObjectStore("settings"); };
      req.onsuccess = function(){ resolve(req.result); };
      req.onerror = function(){ reject(req.error || new Error("数据库打开失败")); };
    });
  }
  function getRepoHandle(){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var req = db.transaction("settings", "readonly").objectStore("settings").get("repoDir");
        req.onsuccess = function(){ resolve(req.result || null); };
        req.onerror = function(){ reject(req.error); };
      });
    }).catch(function(){ return null; });
  }
  function setRepoHandle(handle){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").put(handle, "repoDir");
        tx.oncomplete = function(){ resolve(true); };
        tx.onerror = function(){ reject(tx.error); };
      });
    }).catch(function(){ return false; });
  }
  function canWrite(handle){
    if(!handle || !handle.queryPermission) return Promise.resolve(false);
    return handle.queryPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function askWrite(handle){
    if(!handle || !handle.requestPermission) return Promise.resolve(false);
    return handle.requestPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function writeToDir(handle, text){
    return handle.getFileHandle(REPO_FILE, {create:true})
      .then(function(fh){ return fh.createWritable(); })
      .then(function(w){ return w.write(text).then(function(){ return w.close(); }); });
  }
  function updateRepoState(){
    var el = byId("cfRepoState");
    if(!el) return;
    if(!window.showDirectoryPicker){ el.textContent = "本地目录：当前浏览器不支持直接写入，可使用下载方式。"; return; }
    getRepoHandle().then(function(h){
      if(!h){ el.textContent = "本地目录：尚未绑定，点「写入本地目录」时选择 ISAD 仓库根目录。"; return; }
      canWrite(h).then(function(ok){
        el.textContent = ok ? "本地目录：已绑定，可一键写入 " + REPO_FILE + "。" : "本地目录：已绑定，写入时会请求重新授权。";
      });
    });
  }
  function saveToRepo(forcePick){
    var text = rosterJson();
    if(!hasRoster()){ openImport(); return; }
    if(!window.showDirectoryPicker){
      downloadJson(text);
      toast("当前浏览器不支持直接写入目录，已下载 " + REPO_FILE);
      return;
    }
    getRepoHandle().then(function(handle){
      if(forcePick || !handle) return null;
      return canWrite(handle).then(function(ok){
        if(ok) return handle;
        return askWrite(handle).then(function(ok2){ return ok2 ? handle : null; });
      });
    }).then(function(handle){
      if(handle) return handle;
      return window.showDirectoryPicker({id:"isad-repo", mode:"readwrite"}).then(function(picked){
        return setRepoHandle(picked).then(function(){ return picked; });
      });
    }).then(function(handle){
      if(!handle) return;
      return writeToDir(handle, text).then(function(){
        toast("已写入仓库目录：" + REPO_FILE);
        updateRepoState();
      });
    }).catch(function(e){
      if(e && e.name === "AbortError"){ toast("已取消导出", "warn"); return; }
      downloadJson(text);
      toast("直接写入失败，已改为下载 JSON", "warn");
    });
  }
  function loadFromRepo(silent, compareOnly){
    return fetch(ROSTER_URL + "?t=" + Date.now(), {cache:"no-store"})
      .then(function(r){ if(!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function(data){
        var arr = normalizeData(data);
        if(!arr.length) throw new Error("仓库名单为空");
        /* 只比对模式：本机已有数据时不覆盖，差异交教师决定，防止未上传的改动被冲掉 */
        if(compareOnly){
          var same = JSON.stringify(arr.map(function(s){ return [trim(s.学号), trim(s.姓名)]; })) ===
                     JSON.stringify(state.roster.学生.map(function(s){ return [s.学号, s.姓名]; }));
          if(!same) toast("仓库名单与本机不一致（仓库 " + arr.length + " 人 / 本机 " + state.roster.学生.length + " 人），需要时在名单面板点「从仓库载入」", "warn");
          else if(!silent) toast("本机名单与仓库一致");
          return arr.length;
        }
        state.roster.学生 = arr.map(function(s, i){
          return {
            序号: s.序号 || (i + 1),
            学号: trim(s.学号),
            姓名: trim(s.姓名),
            专业: trim(s.专业),
            状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
            备注: trim(s.备注)
          };
        });
        state.roster.更新时间 = (data && data.更新时间) || new Date().toLocaleString("zh-CN");
        saveLocal();
        refreshRosterRows();
        if(!silent) toast("已从仓库载入 " + arr.length + " 人");
        return arr.length;
      })
      .catch(function(e){
        if(!silent && !compareOnly) toast("读取仓库名单失败：" + e.message, "warn");
        throw e;
      });
  }

  /* ---------------- 上传到线上仓库（GitHub Contents API） ---------------- */
  function toBase64(str){
    if(window.TextEncoder){
      var bytes = new TextEncoder().encode(str), bin = "";
      for(var i = 0; i < bytes.length; i += 0x8000){
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return btoa(bin);
    }
    return btoa(unescape(encodeURIComponent(str)));
  }
  function ghHeaders(token){
    return {
      "Authorization": "Bearer " + token,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    };
  }
  function ghPath(){ return encodeURIComponent(rosterFileName()); }
  function getOnlineSha(token){
    return fetch(ghApi() + "/contents/" + ghPath() + "?ref=" + encodeURIComponent(ghBranch()), {headers:ghHeaders(token)})
      .then(function(r){
        if(r.status === 200) return r.json().then(function(j){ return j.sha || null; });
        if(r.status === 404) return null;
        if(r.status === 401) throw new Error("令牌无效或已过期");
        if(r.status === 403) throw new Error("没有访问权限或请求过于频繁");
        throw new Error("HTTP " + r.status);
      });
  }
  function putOnline(token, text, sha){
    /* 一票否决项防线：写生产仓库前必须再断言一次坐标 */
    var c = conf();
    if(c && typeof c.assertWritable === "function") c.assertWritable();
    var payload = {message:"ClassFlow: 更新选课名单", content:toBase64(text), branch:ghBranch()};
    if(sha) payload.sha = sha;
    return fetch(ghApi() + "/contents/" + ghPath(), {
      method:"PUT", headers:ghHeaders(token), body:JSON.stringify(payload)
    }).then(function(r){
      return r.json().then(function(j){
        var failed = (typeof r.status === "number") ? (r.status >= 400) : !r.ok;
        if(failed) throw new Error(j.message || ("HTTP " + (r.status || "")));
        return j;
      });
    });
  }
  function getToken(){
    if(state.githubToken) return state.githubToken;
    try { return sessionStorage.getItem(GH_TOKEN_KEY) || ""; } catch(e){ return ""; }
  }
  function openUploadModal(){
    var token = getToken();
    var c = conf();
    var repo = (c && typeof c.repoUrl === "function") ? c.repoUrl().replace("https://github.com/", "") : "self-lab-dev/isad-classflow-data";
    var body =
      '<p class="cf-sub">将当前名单直接提交到线上仓库 <code>' + esc(repo) + '</code> → <code>' + esc(rosterFileName()) + '</code>（<code>' + esc(ghBranch()) + '</code> 分支）。</p>' +
      '<label class="cf-field"><span>GitHub Personal Access Token</span>' +
        '<input type="password" id="cfToken" autocomplete="off" spellcheck="false" placeholder="粘贴你的令牌（不要保存到任何文件）">' +
      '</label>' +
      '<label class="cf-check"><input type="checkbox" id="cfRememberToken"' + (token ? " checked" : "") + '> 本次会话记住令牌（只存于浏览器会话，关闭标签页即失效）</label>' +
      '<p class="cf-sub">令牌需对该仓库有 Contents 写权限：经典 token 勾选 <code>repo</code>；fine-grained token 授予该仓库 <code>Contents: write</code>。' +
        '<a href="https://github.com/settings/tokens/new?scopes=repo&description=ISAD%20ClassFlow" target="_blank" rel="noopener noreferrer">创建令牌 →</a></p>' +
      '<p class="cf-sub" id="cfUploadStatus">令牌只用于调用 GitHub API，不会随名单内容上传，也不会打印到控制台。</p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="doUpload">上传并提交</button>';
    openModal("上传到线上仓库", body, foot);
  }
  function performUpload(){
    var input = byId("cfToken");
    var token = input ? input.value.trim() : "";
    if(!token){ toast("请输入 GitHub 令牌", "warn"); return; }
    state.githubToken = token;
    try {
      if(byId("cfRememberToken").checked) sessionStorage.setItem(GH_TOKEN_KEY, token);
      else sessionStorage.removeItem(GH_TOKEN_KEY);
    } catch(e){}
    var status = byId("cfUploadStatus");
    status.textContent = "正在检查线上文件…";
    var text = rosterJson();
    getOnlineSha(token).then(function(sha){
      status.textContent = "正在提交到 GitHub…";
      return putOnline(token, text, sha);
    }).then(function(res){
      var c = conf();
      var url = res.html_url || ((c && typeof c.repoUrl === "function" ? c.repoUrl() : "https://github.com/self-lab-dev/isad-classflow-data") + "/blob/" + ghBranch() + "/" + ghPath());
      status.innerHTML = '✓ 已上传并提交 · <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">查看线上文件 →</a>';
      status.className = "cf-sub cf-ok-inline";
      toast("已上传到线上仓库");
      audit("roster.upload", "ok", { target_id: rosterFileName(), bytes: text.length });
    }).catch(function(e){
      var msg = (e && e.message) || "未知错误";
      if(msg.indexOf("fetch") > -1 || msg.indexOf("Failed") > -1) msg = "网络请求失败，请检查网络后重试";
      if(msg.indexOf("PRODUCTION_WRITE_BLOCKED") > -1) msg = "当前坐标被判定为生产环境，已禁止写入";
      status.textContent = "上传失败：" + msg;
      status.className = "cf-sub";
      toast("上传失败：" + msg, "warn");
      audit("roster.upload", "error", { target_id: rosterFileName(), msg: String(msg).slice(0, 120) });
    });
  }

  /* ---------------- 教师专属功能守卫（bug 02） ----------------
     名单/考勤、点名、名单上传、课堂归档等入口只允许教师票据持有者使用。
     判定唯一依据是身份层票据 auth.can("teacher")（口令摘要 + 短时效票据），
     不是本机的 role 变量，所以学生手工改 localStorage/sessionStorage 也拿不到权限。
     这里做界面层拦截（点击即提示），云端层与同步层的同名鉴权仍然保留，互为第二道闸。 */
  var TEACHER_ACTIONS = {
    roster:"全班名单", rollcall:"随机点名", export:"名单上传", archive:"课堂数据归档",
    doPick:"随机点名", save:"名单上传", doUpload:"名单上传", localSave:"写入本地目录",
    rebind:"更换本地目录", reload:"从仓库载入", import:"导入名单", clear:"清空名单",
    download:"下载名单", archiveLocal:"本机归档"
  };
  function teacherOk(){
    var a = auth();
    /* 身份层在场就只认票据（口令摘要 + 短时效会话），学生改本机存储提不了权 */
    if(a && typeof a.can === "function") return !!a.can("teacher");
    /* 个别页面未加载身份层时，enterLive 会退到云端层本机身份，这里保持一致的兼容口径 */
    var w = hasCloud() ? cloud().getIdentity() : null;
    return !!(w && w.role === "teacher");
  }
  function teacherOnly(feature){
    if(teacherOk()) return true;
    var w = liveIdentity();
    var role = (w && w.role) || "none";
    /* 越权尝试写入审计流水，教师端事后可复盘（对应 FR-12 留痕要求） */
    try { audit("permission.deny", "deny", { target_id: feature || "teacher-only", role: role }); } catch(e){}
    toast("需要教师权限", "warn");
    return false;
  }
  function isTeacher(){ return teacherOk(); }

  /* ---------------- 随机点名（FR-18 公平机制） ---------------- */
  /* 种子 = 课堂号|日期|轮次，由 core.seededPick 推导；结果可事后复算验证教师未手动改人 */
  var pickRound = 0, pickHistory = [];

  function pickStudent(round){
    var c = core();
    if(!c || typeof c.seededPick !== "function") return { error: "CORE_MISSING" };
    if(!state.roster.学生 || !state.roster.学生.length) {
      return { error: "EMPTY_ROSTER", reason: "请先导入选课名单" };
    }
    var r = Number(round) || (pickRound + 1);
    var res = c.seededPick(state.roster.学生, {
      room: liveRoom(),
      date: new Date().toISOString().slice(0, 10),
      round: r
    });
    if(res.error) return res;
    pickRound = r;
    res.round = r;
    res.total = state.roster.学生.length;
    res.sid_mask = maskOf(res.student.学号);
    pickHistory.push({ round: r, index: res.index, sid_mask: res.sid_mask, 姓名: res.student.姓名, seed: res.seed });
    if(pickHistory.length > 200) pickHistory.shift();
    audit("rollcall.pick", "ok", {
      target_id: res.sid_mask || res.student.姓名, round: r, seed: res.seed, seedSource: res.seedSource
    });
    return res;
  }

  function openRollCall(){
    var body =
      '<p class="cf-sub">点名结果由「课堂号 + 日期 + 轮次」推导出的种子决定，同样参数必定得到同一个人选。' +
      '种子与序号都会写入审计流水，事后可复算验证教师没有手动换人，这是防偏袒的公平机制。</p>' +
      '<div id="cfPickOut" class="cf-q-card"><div class="cf-empty">点击下方「点 名」开始</div></div>' +
      '<p class="cf-sub" id="cfPickSeed"></p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="doPick">点 名</button>';
    openModal("随机点名", body, foot);
  }

  function doRollCall(){
    var res = pickStudent();
    if(res.error){
      var out = byId("cfPickOut");
      if(out) out.innerHTML = '<div class="cf-empty">' + esc(res.reason || "名单为空，无法点名") + "</div>";
      return toast(res.reason || "名单为空，无法点名", "warn");
    }
    var box = byId("cfPickOut");
    var sd = byId("cfPickSeed");
    if(box){
      box.innerHTML = '<div class="cf-q-stem">第 ' + res.round + " 轮 · " + esc(res.student.姓名) +
        "（" + esc(res.sid_mask || "未填学号") + "）</div>" +
        '<p class="cf-sub">' + esc(res.student.专业 || "未填写") + " · 名单序号 " + (res.index + 1) + "/" + res.total + "</p>";
    }
    if(sd) sd.textContent = "种子 " + res.seed + " ← " + res.seedSource + " · 复算一致：" + (res.verify() === res.index);
    toast("点名：" + res.student.姓名);
  }

  /* ---------------- 悬浮条 ---------------- */
  function initDock(){
    if(byId("cfDock")) return;
    var dock = document.createElement("aside");
    dock.id = "cfDock";
    dock.className = "cf-dock";
    dock.setAttribute("aria-label", "ClassFlow 课堂工具");
    dock.innerHTML =
      '<div class="cf-tools" id="cfTools" hidden>' +
        '<button type="button" class="cf-tool" data-cf="roster"><span class="cf-ico">名</span><span>名单</span></button>' +
        '<button type="button" class="cf-tool" data-cf="live"><span class="cf-ico">互</span><span>互动</span></button>' +
        '<button type="button" class="cf-tool" data-cf="danmaku" aria-pressed="false"><span class="cf-ico">弹</span><span>飘字</span></button>' +
        '<button type="button" class="cf-tool" data-cf="practice"><span class="cf-ico">练</span><span>练习</span></button>' +
        '<button type="button" class="cf-tool" data-cf="rollcall" title="按种子可复现的随机点名"><span class="cf-ico">点</span><span>点名</span></button>' +
        '<button type="button" class="cf-tool" data-cf="export" title="上传名单到线上仓库（GitHub）"><span class="cf-ico">云</span><span>上传</span></button>' +
        '<button type="button" class="cf-tool" data-cf="archive" title="把本节课七类数据脱敏归档到仓库"><span class="cf-ico">档</span><span>归档</span></button>' +
      '</div>' +
      '<button type="button" class="cf-toggle" id="cfToggle" aria-expanded="false" aria-controls="cfTools" aria-label="展开 ClassFlow 课堂工具">' +
        '<span class="cf-mark">CF</span><span class="cf-name">ClassFlow</span><span class="cf-arrow" aria-hidden="true">›</span>' +
      '</button>';
    document.body.appendChild(dock);

    byId("cfToggle").addEventListener("click", function(){
      var tools = byId("cfTools");
      var open = tools.hidden;
      tools.hidden = !open;
      dock.classList.toggle("open", open);
      this.setAttribute("aria-expanded", String(open));
      this.setAttribute("aria-label", (open ? "收起" : "展开") + " ClassFlow 课堂工具");
      if(open && !hasRoster() && isHomepage()){
        var prompted = false;
        try { prompted = sessionStorage.getItem(SESSION_KEY) === "1"; } catch(e){}
        if(!prompted){
          try { sessionStorage.setItem(SESSION_KEY, "1"); } catch(e){}
          openImport();
        }
      }
    });

    dock.addEventListener("click", function(e){
      var btn = e.target.closest ? e.target.closest(".cf-tool") : null;
      if(!btn) return;
      var action = btn.getAttribute("data-cf");
      if(action === "roster"){ if(teacherOnly(TEACHER_ACTIONS.roster)) hasRoster() ? openRoster() : openImport(); }
      else if(action === "live") openLiveEntry();
      else if(action === "danmaku") toggleDanmaku(btn);
      else if(action === "practice") openPractice();
      else if(action === "rollcall"){ if(teacherOnly(TEACHER_ACTIONS.rollcall)) openRollCall(); }
      else if(action === "export"){ if(teacherOnly(TEACHER_ACTIONS.export)) openUploadModal(); }
      else if(action === "archive") doArchive();
    });
  }

  /* ---------------- 弹窗 ---------------- */
  function ensureModal(){
    if(state.modal) return state.modal;
    var m = document.createElement("div");
    m.className = "cf-modal";
    m.id = "cfModal";
    m.hidden = true;
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", "cfModalTitle");
    m.innerHTML =
      '<div class="cf-modal-card">' +
        '<header class="cf-modal-head"><h3 class="cf-modal-title" id="cfModalTitle"></h3>' +
        '<button type="button" class="cf-modal-close" data-cf-modal="close" aria-label="关闭弹窗">×</button></header>' +
        '<div class="cf-modal-body"></div><footer class="cf-modal-foot"></footer>' +
      '</div>';
    document.body.appendChild(m);
    state.modal = m;
    m.addEventListener("click", function(e){
      if(e.target === m) closeModal();
    });
    m.querySelector(".cf-modal-close").addEventListener("click", closeModal);
    document.addEventListener("keydown", function(e){
      if(!state.modal || state.modal.hidden) return;
      if(e.key === "Escape"){ closeModal(); return; }
      if(e.key !== "Tab") return;
      var f = state.modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]');
      if(!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
    });
    return m;
  }
  function wireFoot(){
    var foot = state.modal.querySelector(".cf-modal-foot");
    function handle(e){
      var b = e.target.closest ? e.target.closest("[data-cf-modal]") : null;
      if(!b) return;
      var a = b.getAttribute("data-cf-modal");
      /* bug 02：面板内二次入口同样受限，避免绕过工具条直接触发教师功能 */
      if(TEACHER_ACTIONS[a] && !teacherOnly(TEACHER_ACTIONS[a])) return;
      if(a === "close") closeModal();
      else if(a === "liveEnter") enterLive();
      else if(a === "liveSwitch"){
        var aw = auth();
        if(aw && aw.leave) aw.leave(); else if(cloud().clearIdentity) cloud().clearIdentity();
        stopLiveSync(); closeModal(); openLiveEntry();
      }
      else if(a === "livePublish"){
        var stem = byId("cfQStem"), opts = byId("cfQOpts"), ans = byId("cfQAnswer");
        if(!stem || !stem.value.trim()){ toast("请输入题干", "warn"); return; }
        var list = opts.value.split(/\r?\n/).map(function(x){ return x.trim(); }).filter(Boolean);
        if(list.length < 2){ toast("至少填写两个选项", "warn"); return; }
        var lv = live();
        var job = (lv && typeof lv.publishQuestion === "function")
          ? lv.publishQuestion({ stem: stem.value.trim(), options: list, answer_index: Number(ans.value) })
          : cloud().publishQuestion({ stem: stem.value.trim(), options: list, answer_index: Number(ans.value) });
        job.then(function(r){
          toast("题目已发布（#" + ((r && r.id) || "-") + "），答案键已缓存在本机");
          stem.value = ""; opts.value = "";
          if(lv && lv.setCurrentQuestion) lv.setCurrentQuestion(null);
          state.live.currentQ = 0;
          if(lv && lv.refreshOnce) lv.refreshOnce();
          refreshTeacherList();
        }).catch(function(err){ toast(err.message, "warn"); });
      }
      else if(a === "liveSend") sendLive();
      else if(a === "liveBack") openTeacherPanel(liveIdentity());
      else if(a === "statsCsv") doExportCsv();
      else if(a === "doPick") doRollCall();
      else if(a === "bindSid") openBindSid();
      else if(a === "doBindSid") doBindSid();
      else if(a === "archive") doArchive();
      else if(a === "archiveLocal") doArchiveLocal();
      else if(a === "save") openUploadModal();
      else if(a === "doUpload") performUpload();
      else if(a === "localSave") saveToRepo();
      else if(a === "download"){ downloadJson(rosterJson()); toast("已下载 选课名单.json"); }
      else if(a === "roster") openRoster();
      else if(a === "import") openImport();
      else if(a === "reload") loadFromRepo(false).catch(function(){});
      else if(a === "rebind") saveToRepo(true);  /* 本地目录备用路径 */
      else if(a === "send"){
        var input = byId("cfDanmakuText");
        if(input && input.value.trim()){ shoot(input.value.trim()); input.value = ""; input.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
      else if(a === "stop"){
        var dockBtn = document.querySelector('#cfDock [data-cf="danmaku"]');
        closeModal();
        toggleDanmaku(dockBtn);
      }
      else if(a === "clear"){
        if(confirm("确定清空本机名单吗？仓库中的 JSON 文件不会被删除。")){
          state.roster.学生 = [];
          state.roster.更新时间 = "";
          saveLocal();
          closeModal();
          toast("名单已清空");
        }
      }
    }
    foot.onclick = handle;
    var mb = state.modal.querySelector(".cf-modal-body");
    if(mb) mb.addEventListener("click", handle);
  }

  /* ---------------- v1.1 新增：导出 / 绑定学号 / 课堂归档 ---------------- */
  function doExportCsv(){
    var l = live();
    var q = l && l.currentQuestion ? l.currentQuestion() : findQuestion(state.live.currentQ);
    if(!q){ toast("请先从教师端题目列表打开统计", "warn"); return; }
    if(!l || typeof l.exportCsv !== "function"){ toast("互动层未就绪，无法导出", "warn"); return; }
    var res = l.exportCsv(q);
    if(!res.ok){ toast(res.msg || "导出被拒绝：" + res.code, "warn"); return; }
    var name = "stats-" + q.id + ".csv";
    try {
      var blob = new Blob([res.text], { type: "text/csv;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var el = document.createElement("a");
      el.href = url; el.download = name;
      document.body.appendChild(el); el.click(); el.remove();
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
      toast("已导出 " + name + "（含 BOM，Excel 可直接打开）");
    } catch(e){ toast("导出失败：" + String(e && e.message || e), "warn"); }
  }
  function openBindSid(){
    if(!state.roster || !state.roster.学生 || !state.roster.学生.length){
      return toast("本机还没有名单，请先导入选课名单再绑定学号", "warn");
    }
    var body =
      '<p class="cf-sub">绑定只把学号保存在本机，用于生成脱敏标识；上传到仓库与写入云端的只有掩码和加盐摘要，不含完整学号。</p>' +
      '<label class="cf-field"><span>学号</span><input id="cfBindSid" type="text" inputmode="numeric" maxlength="12" placeholder="8–12 位数字"></label>' +
      '<p class="cf-sub" id="cfBindMsg"></p>';
    openModal("绑定学号", body,
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">稍后再说</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="doBindSid">绑定</button>');
  }
  function doBindSid(){
    var a = auth();
    var input = byId("cfBindSid");
    if(!input) return;
    var sid = input.value.trim();
    if(!a){ return toast("身份层未加载，无法绑定", "warn"); }
    var p = a.bindSid(sid, state.roster.学生);
    Promise.resolve(p).then(function(res){
      if(!res || !res.ok){
        entryMsg((res && (res.reason || res.code)) || "绑定失败", "bad");
        return toast((res && res.reason) || "绑定失败：" + ((res && res.code) || "未知"), "bad");
      }
      closeModal();
      toast("已绑定学号 " + res.sid_mask + "（" + res.姓名 + "）");
      openLivePanel();
    });
  }
  /* 归档上下文：优先取互动层缓冲区，缓冲区为空再回退本机镜像，避免静默丢数据 */
  function archiveCtx(){
    var l = live();
    var dmLive = (l && typeof l.visibleDanmaku === "function") ? l.visibleDanmaku() : null;
    var qLive = (l && typeof l.questions === "function") ? l.questions() : null;
    if(qLive && qLive.length) state.live.qList = qLive;
    return {
      room: liveRoom(),
      roster: state.roster,
      danmaku: (dmLive && dmLive.length) ? dmLive : (state.live.dmList || []),
      questions: (qLive && qLive.length) ? qLive : (state.live.qList || []),
      answers: state.live.answerCacheAll || [],
      attendance: attLog() ? attLog().all() : [],
      audit: auditAll()
    };
  }
  function doArchive(){
    var ar = archive();
    if(!ar || typeof ar.run !== "function"){ return toast("归档模块未加载", "warn"); }
    if(!teacherOnly(TEACHER_ACTIONS.archive)){ return; }
    if(!liveIdentity()){ return toast("请先以教师身份进入课堂再归档", "warn"); }
    var ctx = archiveCtx();
    var body =
      '<p class="cf-sub">归档会把本节课名单（脱敏）、考勤流水、飘字、题目、答卷、统计与审计写入开发仓库的课堂目录；' +
      '先提交数据文件、最后提交 manifest.json 作为完成标记，中途失败不会出现「半节课」。</p>' +
      '<p class="cf-sub">目标仓库：<b>' + esc(repoLabel()) + "</b>；生产仓库写入已被锁死。</p>" +
      '<p class="cf-sub" id="cfArchiveMsg">正在准备归档…</p>';
    openModal("课堂数据归档", body,
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="archiveLocal">仅存本机</button>');
    /* bug 04：把「云」面板录入的令牌显式交给归档层（内存优先，其次会话存储），
       避免旧版两处键名不一致导致永远判定为缺令牌 */
    ar.run(ctx, { token: getToken() }).then(function(res){
      var el = byId("cfArchiveMsg");
      if(res && res.ok){
        lastArchiveFiles = null;
        if(el) el.innerHTML = '<b>归档完成</b>：' + esc(res.dir || "") + "，已提交 " + (res.files || 0) + " 个文件（manifest 最后提交）。";
        toast("课堂数据已归档");
        audit("archive.run", "ok", { target_id: res.dir || "-", files: res.files || 0 });
      } else {
        var msg = (res && (res.msg || res.reason || res.code)) || "归档未完成";
        if(res && res.code === "PUSH_PARTIAL" && el){
          el.innerHTML = '<span class="cf-warn">' + esc(msg) + '</span><p class="cf-sub">已进目录 ' + esc(res.dir || "") +
            "，失败 " + (res.failed ? res.failed.length : 0) + " 个文件已加入重传队列，可在下次进入时自动补传。</p>";
        } else if(el){
          el.innerHTML = '<span class="cf-warn">' + esc(msg) + "</span>";
        }
        toast(msg, "warn");
        audit("archive.run", "error", { target_id:"-", msg: String(msg).slice(0, 120) });
      }
    }).catch(function(err){
      var msg = String(err && err.message || err);
      var el2 = byId("cfArchiveMsg");
      if(el2) el2.innerHTML = '<span class="cf-warn">' + esc(msg) + "</span>";
      toast("归档失败：" + msg, "bad");
    });
  }
  var lastArchiveFiles = null;
  /* 无仓库令牌（或断网）时的兜底：本地生成同一套脱敏文件并逐个下载，教师可自行上传 */
  function doArchiveLocal(){
    var ar = archive();
    if(!ar || typeof ar.build !== "function") return toast("归档模块未加载", "warn");
    var ctx = archiveCtx();
    var el = byId("cfArchiveMsg");
    if(el) el.textContent = "正在生成本机归档文件…";
    ar.build(ctx).then(function(b){
      if(!b.ok) throw new Error(b.msg || b.code);
      var c = core();
      var snap = c.buildSessionSnapshot(b.ctx, b.map);
      if(!snap.ok) throw new Error(snap.msg || snap.code);
      lastArchiveFiles = snap.files;
      if(!ar.downloadLocal(snap.files)) throw new Error("当前浏览器不支持本地导出");
      if(el) el.innerHTML = '<b>已导出 ' + snap.files.length + ' 个文件</b>（目录结构同仓库：' + esc(snap.dir || "") + "），可自行上传。";
      toast("已导出本机归档文件");
      audit("archive.local", "ok", { target_id: snap.dir || "-", files: snap.files.length });
    }).catch(function(err){ toast("本机导出失败：" + String(err && err.message || err), "bad"); });
  }
  function repoLabel(){
    var c = conf();
    if(c && typeof c.repoUrl === "function"){ try { return c.repoUrl(); } catch(e){} }
    return "self-lab-dev/isad-classflow-data";
  }

  function openModal(title, bodyHtml, footHtml){
    var m = ensureModal();
    state.lastFocus = document.activeElement;
    m.querySelector(".cf-modal-title").textContent = title;
    var oldBody = m.querySelector(".cf-modal-body");
    var freshBody = oldBody.cloneNode(false);
    oldBody.parentNode.replaceChild(freshBody, oldBody);
    freshBody.innerHTML = bodyHtml;
    m.querySelector(".cf-modal-foot").innerHTML = footHtml || "";
    m.hidden = false;
    document.body.classList.add("cf-lock");
    wireFoot();
    var f = m.querySelector(".cf-modal-body button, .cf-modal-body input, .cf-modal-body textarea, .cf-modal-body select");
    if(f) f.focus();
    return m;
  }
  function closeModal(){
    if(!state.modal || state.modal.hidden) return;
    state.modal.hidden = true;
    document.body.classList.remove("cf-lock");
    if(state.lastFocus && typeof state.lastFocus.focus === "function") state.lastFocus.focus();
    state.lastFocus = null;
  }

  /* ---------------- 导入名单 ---------------- */
  function openImport(){
    var body =
      '<p class="cf-sub">支持 Excel 复制粘贴（制表符分隔）、<b>.xlsx</b> 工作簿（内置解析，无需联网）、CSV / TSV / TXT / JSON 文件；首行可以是表头。旧版 .xls 请先另存为 .xlsx。导入后生成 <code>选课名单.json</code>。</p>' +
      '<label class="cf-field"><span>粘贴名单</span><textarea id="cfInput" rows="8" spellcheck="false" placeholder="序号,学号,姓名,专业&#10;1,9900000001,张三,信息资源管理&#10;2,9900000002,李四,图书情报学"></textarea></label>' +
      '<label class="cf-field"><span>或选择文件（.xlsx / .csv / .tsv / .txt / .json）</span><input type="file" id="cfFile" accept=".xlsx,.csv,.tsv,.txt,.json,text/csv,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>' +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<div id="cfPreview" class="cf-preview" hidden></div>';
    var foot =
      '<label class="cf-check"><input type="radio" name="cfMode" value="replace" checked> 替换现有名单</label>' +
      '<label class="cf-check"><input type="radio" name="cfMode" value="append"' + (hasRoster() ? "" : " disabled") + '> 追加到现有名单</label>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" id="cfParse">解析并预览</button>';
    var m = openModal("导入选课名单", body, foot);
    updateRepoState();

    byId("cfFile").addEventListener("change", function(e){
      var file = e.target.files && e.target.files[0];
      if(!file) return;
      var name = file.name.toLowerCase();
      var reader = new FileReader();
      if(/\.xlsx$/.test(name)){
        reader.onload = function(){
          try {
            var c = core();
            if(!c || typeof c.parseXlsx !== "function") throw new Error("内置解析器未加载");
            var res = c.parseXlsx(new Uint8Array(reader.result));
            if(!res.ok){ toast("Excel 读取失败：" + (res.reason || "未知原因") + "；可另存为 CSV 后导入", "warn"); return; }
            byId("cfInput").value = res.csv;
            var tips = res.truncated ? "（超过上限，仅取前 " + res.rowCount + " 行）" : "";
            toast("已读取工作表“" + res.sheetName + "”共 " + res.rowCount + " 行" + tips + "，请点击“解析并预览”");
          } catch(err){
            toast("Excel 读取失败：" + (err && err.message || err) + "；可另存为 CSV 后导入", "warn");
          }
        };
        reader.onerror = function(){ toast("文件读取失败", "warn"); };
        reader.readAsArrayBuffer(file);
        return;
      }
      if(/\.xls$/.test(name)){
        toast("暂不支持旧版 .xls 二进制格式，请在 Excel/WPS 中另存为 .xlsx 或 CSV 后再导入", "warn");
        return;
      }
      reader.onload = function(){ byId("cfInput").value = String(reader.result || ""); toast("文件已读入，请点击“解析并预览”"); };
      reader.onerror = function(){ toast("文件读取失败", "warn"); };
      reader.readAsText(file, "UTF-8");
    });
    byId("cfParse").addEventListener("click", function(){
      var text = byId("cfInput").value;
      if(!text.trim()){ toast("请先粘贴名单或选择文件", "warn"); return; }
      var parsed;
      try { parsed = parseRosterText(text); }
      catch(err){ toast(err.message, "warn"); return; }
      if(!parsed.rows.length){ toast("没有读到数据行", "warn"); return; }
      renderPreview(parsed);
    });
  }
  function renderPreview(parsed){
    var box = byId("cfPreview");
    if(!box) return;
    var guess = guessMapping(parsed);
    var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
    var selects = parsed.header.map(function(h, i){
      return '<select data-col="' + i + '" aria-label="第' + (i + 1) + '列映射">' +
        '<option value="">不使用</option>' +
        keys.map(function(k){ return '<option value="' + k + '"' + (guess[k] === i ? " selected" : "") + '>' + k + "</option>"; }).join("") +
        "</select>";
    }).join("");
    var head = "<tr>" + selects + "</tr><tr>" + parsed.header.map(function(h){ return "<th>" + esc(h) + "</th>"; }).join("") + "</tr>";

    /* v1.1：预览阶段就跑一遍校验，逐行标注问题（重复学号/非法学号/缺字段） */
    var c = core();
    var report = null, byLine = {};
    if(c && typeof c.validateRosterRows === "function"){
      try {
        report = c.validateRosterRows(parsed.rows, guess, {
          hasHeader: parsed.hasHeader, existing: state.roster.学生
        });
        byLine = c.issuesByLine(report);
      } catch(e){ report = null; }
    }
    var body = parsed.rows.slice(0, 12).map(function(row, i){
      var lineNo = (parsed.hasHeader ? 2 : 1) + i;
      var its = byLine[lineNo] || [];
      var cls = "", tip = "";
      if(its.length){
        var hard = its.some(function(x){ return x.level === "error" && x.code !== "SID_DUP" ? true : x.code === "SID_DUP"; });
        cls = hard ? ' class="cf-row-bad"' : ' class="cf-row-warn"';
        tip = ' title="' + esc(its.map(function(x){ return x.msg; }).join("；")) + '"';
      }
      return "<tr" + cls + tip + ">" + row.map(function(cc){ return "<td>" + esc(cc) + "</td>"; }).join("") +
        (its.length ? '<td class="cf-row-flag">' + esc(its[0].msg) + "</td>" : "<td></td>") + "</tr>";
    }).join("");

    var summary = report
      ? '<div class="cf-import-summary"><b>' + esc(report.summary) + "</b>" +
        (report.issues.length ? '<ul class="cf-issue-list">' + report.issues.slice(0, 12).map(function(it){
            return '<li class="cf-issue-' + esc(it.level) + '">第 ' + it.lineNo + " 行 · " + esc(it.msg) + "</li>";
          }).join("") + (report.issues.length > 12 ? "<li>…另有 " + (report.issues.length - 12) + " 条</li>" : "") + "</ul>"
          : '<p class="cf-sub">未发现格式问题，可直接导入。</p>') + "</div>"
      : "";
    box.innerHTML =
      '<div class="cf-preview-head">识别到 ' + parsed.rows.length + " 行 · 请在第一行下拉框确认列对应关系（下方预览前 12 行）</div>" +
      summary +
      '<div class="cf-table-scroll"><table class="cf-table cf-preview-table"><thead>' + head + "</thead><tbody>" + body + "</tbody></table></div>" +
      '<p class="cf-sub">改列映射后请重新点击「解析并预览」让校验跟着更新。</p>' +
      '<button type="button" class="cf-btn" id="cfConfirm">确认导入</button>';
    box.hidden = false;
    state.importReport = report;
    byId("cfConfirm").addEventListener("click", function(){ confirmImport(parsed); });
    box.scrollIntoView({behavior:"smooth", block:"nearest"});
  }
  function confirmImport(parsed){
    var mapping = {};
    var sels = byId("cfPreview").querySelectorAll("select[data-col]");
    Array.prototype.forEach.call(sels, function(s){
      if(s.value) mapping[s.value] = parseInt(s.getAttribute("data-col"), 10);
    });
    if(mapping.学号 === undefined && mapping.姓名 === undefined){
      toast("请至少指定“学号”或“姓名”列", "warn"); return;
    }
    var mode = "replace";
    var checked = document.querySelector('input[name="cfMode"]:checked');
    if(checked) mode = checked.value;
    if(mode === "append" && !hasRoster()) mode = "replace";

    var base = mode === "append" ? state.roster.学生.slice() : [];
    var c = core();
    var report = state.importReport;
    /* 逻辑层缺失时退回旧路径，但不再伪造学号、不再静默丢行 */
    if(!c || typeof c.validateRosterRows !== "function"){
      var seenOld = {}, legacy = [], legacySkip = 0;
      base.forEach(function(s){ if(s.学号) seenOld[String(s.学号)] = true; });
      parsed.rows.forEach(function(row){
        var sid = mapping.学号 !== undefined ? trim(row[mapping.学号]) : "";
        var name = mapping.姓名 !== undefined ? trim(row[mapping.姓名]) : "";
        if(!sid && !name){ legacySkip++; return; }
        if(sid && seenOld[sid]){ legacySkip++; return; }
        legacy.push({ 序号: base.length + legacy.length + 1, 学号: sid, 姓名: name || "（未填）",
          专业: (mapping.专业 !== undefined ? trim(row[mapping.专业]) : "") || "未填写",
          状态: "正常", 备注: mapping.备注 !== undefined ? trim(row[mapping.备注]) : "" });
        if(sid) seenOld[sid] = true;
      });
      if(!legacy.length){ toast("没有可导入的有效行，请检查列映射", "warn"); return; }
      state.roster.学生 = base.concat(legacy);
      state.roster.更新时间 = new Date().toLocaleString("zh-CN");
      saveLocal();
      report = { imported: legacy.length, clean: legacy.length, pending: 0, skipped: legacySkip,
                 issues: [], rows: legacy, total: parsed.rows.length,
                 summary: "成功 " + legacy.length + " 行 / 待确认 0 行 / 跳过 " + legacySkip + " 行（共 " + parsed.rows.length + " 行）" };
      var json0 = rosterJson(); downloadJson(json0);
      audit("roster.import", "ok", { target_id: rosterFileName(), rows: legacy.length, fallback: "core-missing" });
      showImportSuccess(legacy.length, json0, report);
      return;
    }

    var res = c.validateRosterRows(parsed.rows, mapping, { hasHeader: parsed.hasHeader, existing: base });
    if(!res.rows.length){ toast("没有可导入的有效行：" + res.summary, "warn"); return; }
    var list = base.concat(res.rows.map(function(r){
      return { 序号: 0, 学号: r.学号, 姓名: r.姓名, 专业: r.专业, 状态: r.状态, 备注: r.备注,
               pending: !!r.pending, lineNo: r.lineNo };
    }));
    list.forEach(function(s, i){ s.序号 = i + 1; });
    state.roster.学生 = list;
    state.roster.更新时间 = new Date().toLocaleString("zh-CN");
    saveLocal();
    var json = rosterJson();
    downloadJson(json);
    audit("roster.import", "ok", { target_id: rosterFileName(), imported: res.imported,
                                   clean: res.clean, pending: res.pending, skipped: res.skipped });
    showImportSuccess(res.imported, json, res);
  }
  function showImportSuccess(added, json, report){
    var m = state.modal;
    var r = report || {};
    var detail = r.issues && r.issues.length
      ? '<details class="cf-issue-detail"><summary>查看 ' + r.issues.length + ' 条校验明细</summary><ul class="cf-issue-list">' +
        r.issues.slice(0, 40).map(function(it){
          return '<li class="cf-issue-' + esc(it.level) + '">第 ' + it.lineNo + " 行 · [" + esc(it.code) + "] " + esc(it.msg) + "</li>";
        }).join("") + "</ul></details>"
      : "";
    var pendingTip = r.pending
      ? '<p class="cf-sub warn-text">其中 ' + r.pending + ' 行存在待确认问题（学号格式、缺字段等），已按原值写入并标注，建议在名单表中核对后修正。</p>'
      : "";
    m.querySelector(".cf-modal-title").textContent = "导入完成";
    m.querySelector(".cf-modal-body").innerHTML =
      '<div class="cf-ok"><b>✓ ' + esc(r.summary || ("已导入 " + added + " 条记录")) + "</b>" +
      "<p>已生成 <code>选课名单.json</code>，包含序号、学号、姓名、专业（另含状态、备注），并自动下载了一份。</p>" +
      pendingTip + detail +
      '<p class="cf-sub">点击下方「上传到线上仓库」，用有写权限的 GitHub 令牌即可把 <code>选课名单.json</code> 直接提交到线上仓库；也可写入本地目录或下载后手动提交。</p></div>' +
      '<pre class="cf-json-preview">' + esc(json.slice(0, 1200)) + (json.length > 1200 ? "\n…" : "") + "</pre>";
    m.querySelector(".cf-modal-foot").innerHTML =
      '<button type="button" class="cf-btn" data-cf-modal="save">上传到线上仓库</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">重新下载 JSON</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="roster">查看全班名单</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    wireFoot();
  }

  /* ---------------- 全班名单与考勤状态 ---------------- */
  function statsHtml(){
    var c = {全部:state.roster.学生.length};
    STATUS.forEach(function(s){ c[s] = 0; });
    state.roster.学生.forEach(function(s){
      var k = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      c[k]++;
    });
    var keys = ["全部"].concat(STATUS);
    return '<div class="cf-stats">' + keys.map(function(k){
      return '<span class="cf-stat">' + k + " <b>" + c[k] + "</b></span>";
    }).join("") + "</div>";
  }
  function rowsHtml(){
    var kw = state.rosterView.keyword.toLowerCase();
    var filter = state.rosterView.filter;
    var rows = [];
    state.roster.学生.forEach(function(s, i){
      if(filter !== "全部" && (STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常") !== filter) return;
      var hay = [s.序号, s.学号, s.姓名, s.专业, s.备注].join(" ").toLowerCase();
      if(kw && hay.indexOf(kw) < 0) return;
      rows.push({i:i, s:s});
    });
    if(!rows.length) return '<tr><td colspan="6" class="cf-empty">没有符合条件的学生</td></tr>';
    return rows.map(function(r){
      var s = r.s, st = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      return "<tr>" +
        "<td>" + esc(s.序号) + "</td>" +
        "<td>" + esc(s.学号) + "</td>" +
        "<td><b>" + esc(s.姓名) + "</b></td>" +
        "<td>" + esc(s.专业) + "</td>" +
        '<td><select class="cf-status cf-s-' + STATUS_CODE[st] + '" data-status="' + r.i + '" aria-label="' + esc(s.姓名) + '的考勤状态">' +
          STATUS.map(function(k){ return '<option value="' + k + '"' + (k === st ? " selected" : "") + ">" + k + "</option>"; }).join("") +
        "</select></td>" +
        '<td><input class="cf-remark" data-remark="' + r.i + '" value="' + esc(s.备注) + '" placeholder="备注" aria-label="' + esc(s.姓名) + '的备注"></td>' +
      "</tr>";
    }).join("");
  }
  function refreshRosterRows(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var body = m.querySelector(".cf-modal-body");
    var tbody = byId("cfRosterRows");
    if(!body || !tbody) return;
    tbody.innerHTML = rowsHtml();
    var stats = byId("cfStats");
    if(stats) stats.innerHTML = statsHtml();
    Array.prototype.forEach.call(body.querySelectorAll(".cf-chip"), function(chip){
      chip.classList.toggle("on", chip.getAttribute("data-filter") === state.rosterView.filter);
    });
  }
  function openRoster(){
    state.rosterView = {filter:"全部", keyword:""};
    var body =
      '<div id="cfStats">' + statsHtml() + "</div>" +
      '<div class="cf-toolbar"><input id="cfSearch" class="cf-search" type="search" placeholder="搜索学号 / 姓名 / 专业" aria-label="搜索名单">' +
      '<div class="cf-chips">' + ["全部"].concat(STATUS).map(function(k){
        return '<button type="button" class="cf-chip' + (k === "全部" ? " on" : "") + '" data-filter="' + k + '">' + k + "</button>";
      }).join("") + "</div></div>" +
      '<div class="cf-table-scroll"><table class="cf-table"><thead><tr>' +
        "<th>序号</th><th>学号</th><th>姓名</th><th>专业</th><th>状态</th><th>备注</th>" +
      "</tr></thead><tbody id=\"cfRosterRows\">" + rowsHtml() + "</tbody></table></div>" +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<p class="cf-sub">状态与备注记录为本机考勤流水（同一学生多次改标不互相覆盖），课堂归档后写入仓库 attendance.csv；名单上传到线上仓库后全班可见。更新时间：' + esc(state.roster.更新时间 || "—") + "</p>";
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="save">上传到线上仓库</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">下载 JSON</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="rebind">换本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="reload">从仓库载入</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="import">重新导入</button>' +
      '<button type="button" class="cf-btn danger" data-cf-modal="clear">清空名单</button>';
    var m = openModal("全班名单 · 考勤标记", body, foot);
    updateRepoState();
    var mb = m.querySelector(".cf-modal-body");
    mb.addEventListener("input", function(e){
      if(e.target.id === "cfSearch"){
        state.rosterView.keyword = e.target.value.trim();
        refreshRosterRows();
      }
      if(e.target.matches && e.target.matches("[data-remark]")){
        /* bug 02：名单备注同属教师维护范围 */
        if(!isTeacher()){ toast("需要教师权限", "warn"); refreshRosterRows(); return; }
        var i = parseInt(e.target.getAttribute("data-remark"), 10);
        if(state.roster.学生[i]){
          state.roster.学生[i].备注 = e.target.value;
          state.roster.更新时间 = new Date().toLocaleString("zh-CN");
          saveLocal();
        }
      }
    });
    mb.addEventListener("change", function(e){
      if(!e.target.matches || !e.target.matches("[data-status]")) return;
      /* bug 02：考勤标记是教师专属动作，面板开着的瞬间身份变化也拦得住；拒绝后重绘行回滚显示 */
      if(!isTeacher()){ refreshRosterRows(); toast("需要教师权限", "warn"); return; }
      var i = parseInt(e.target.getAttribute("data-status"), 10);
      var s = state.roster.学生[i];
      if(!s) return;
      var prev = s.状态 || "正常";
      s.状态 = e.target.value;
      s.备注 = s.备注 || "";
      state.roster.更新时间 = new Date().toLocaleString("zh-CN");
      saveLocal();
      /* FR-04：考勤改为流水化记录，改标不覆盖历史，便于归档后复盘真实到课轨迹 */
      var lw = attLog();
      if(lw){
        lw.append({学号:s.学号, 姓名:s.姓名, room:liveRoom(), status:s.状态, prev:prev,
          note:s.备注, at:new Date().toISOString()});
        saveAttLog();
      }
      audit("attendance.set", "ok", { target_id: s.学号 ? maskOf(s.学号) : s.姓名,
        from: prev, to: s.状态, room: liveRoom() });
      e.target.className = "cf-status cf-s-" + (STATUS_CODE[s.状态] || "other");
      refreshRosterRows();
      toast(s.姓名 + " 已标记为“" + s.状态 + "”（已记入考勤流水）");
    });
    mb.addEventListener("click", function(e){
      var chip = e.target.closest ? e.target.closest("[data-filter]") : null;
      if(!chip) return;
      state.rosterView.filter = chip.getAttribute("data-filter");
      refreshRosterRows();
    });
  }

  /* ---------------- 云端师生互动 ---------------- */
  function hasCloud(){ return !!cloud(); }
  /* 身份以身份层为权威（票据 + 会话存储），不再依赖云端层本机变量 */
  function liveIdentity(){
    var a = auth();
    if(!a) return hasCloud() ? cloud().getIdentity() : null;
    var w = a.who ? a.who() : null;
    return (w && w.role) ? w : null;
  }

  function openLiveEntry(){
    if(!hasCloud()){ toast("互动模块未加载", "warn"); return; }
    var id = liveIdentity();
    if(id){ openLivePanel(); return; }
    var dr = liveRoom();
    var body =
      '<div class="cf-live-entry-cards">' +
        '<div class="cf-live-entry-card"><h4>登录窗口</h4><p>教师、学生分开的明确登录页，适合课堂投屏演示。</p>' +
          '<a class="cf-btn" href="' + baseHref() + '课堂入口.html">打开课堂入口</a></div>' +
        '<div class="cf-live-entry-card"><h4>教师发起课堂</h4><p>自定义课堂号与学生加入码，生成后即可让学生加入。</p>' +
          '<a class="cf-btn ghost" href="' + baseHref() + '发起课堂.html">去发起课堂</a></div>' +
      '</div>' +
      '<p class="cf-sub">也可以直接在下方输入课堂号与昵称进入；同一课堂号内学生飘字与答题实时汇聚到教师端（约 2 秒同步）。</p>' +
      '<label class="cf-field"><span>身份</span><select id="cfLiveRole">' +
        '<option value="student">学生（发飘字 / 答题）</option>' +
        '<option value="teacher">教师（发布题目 / 管理飘字）</option>' +
      '</select></label>' +
      '<label class="cf-field"><span>课堂号</span><input id="cfLiveRoom" type="text" maxlength="24" value="' + esc(dr) + '" placeholder="TEST-ISAD"></label>' +
      '<label class="cf-field"><span>昵称 / 姓名</span><input id="cfLiveName" type="text" maxlength="40" placeholder="例如：张三"></label>' +
      '<div id="cfTeacherGate" hidden>' +
        '<label class="cf-field"><span>教师口令</span><input id="cfTeacherCode" type="password" autocomplete="new-password" placeholder="教师演示口令（现场口述）"></label>' +
        '<p class="cf-sub">口令只在本机做 SHA-256 摘要比对，明文不上传、不写入云端与仓库；进入后签发有时效票据并发放学生加入码。</p>' +
      '</div>' +
      '<div id="cfStudentGate" hidden>' +
        '<label class="cf-field"><span>学生加入码</span><input id="cfStudentCode" type="text" maxlength="12" autocomplete="off" placeholder="教师端发放的课堂码"></label>' +
        '<p class="cf-sub">课堂码有时效与加入人数上限，超限或过期会被拒绝；姓名若与名单重名，进入后需再绑定学号。</p>' +
      '</div>' +
      '<p class="cf-sub" id="cfLiveEntryMsg"></p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveEnter">进入课堂</button>';
    openModal("进入课堂互动", body, foot);
    var role = byId("cfLiveRole");
    function syncGates(){
      var t = role.value === "teacher";
      byId("cfTeacherGate").hidden = !t;
      byId("cfStudentGate").hidden = t;
    }
    role.addEventListener("change", syncGates);
    syncGates();   /* 立即按默认角色显隐：默认学生时若等 change 事件，加入码框永不出现（bug 03） */
  }
  function entryMsg(msg, kind){
    var el = byId("cfLiveEntryMsg");
    if(el) el.innerHTML = '<span class="cf-' + (kind === "bad" ? "bad" : "warn") + '">' + esc(msg) + "</span>";
  }
  function enterLive(){
    var a = auth();
    var role = byId("cfLiveRole").value;
    var room = byId("cfLiveRoom").value.trim();
    var name = byId("cfLiveName").value.trim();
    if(!name){ entryMsg("请输入昵称", "bad"); return; }
    if(!a){ /* 身份层缺失时退回本机身份，保证页面不完全失效 */
      cloud().setIdentity(role, room, name);
      startLiveSync(); openLivePanel();
      return toast("已进入课堂（本机身份，未启用票据）", "warn");
    }
    var btn = document.querySelector('[data-cf-modal="liveEnter"]');
    if(btn) btn.disabled = true;
    entryMsg("正在校验身份…");
    var p = role === "teacher"
      ? a.enterTeacher(room, name, byId("cfTeacherCode").value)
      : a.enterStudent(room, name, byId("cfStudentCode") ? byId("cfStudentCode").value : "", state.roster && state.roster.学生);
    p.then(function(res){
      if(btn) btn.disabled = false;
      if(!res || !res.ok){
        entryMsg((res && (res.reason || res.code)) || "进入失败，请重试", "bad");
        return toast("身份校验未通过：" + ((res && (res.reason || res.code)) || "未知原因"), "bad");
      }
      if(res.needBind) toast("已加入课堂，姓名与名单重名，请绑定学号", "warn");
      else if(res.bound) toast("已自动绑定学号 " + (res.sid_mask || maskOf(res.bound.学号)));
      startLiveSync();
      openLivePanel();
      if(res.role === "teacher" && res.code) toast("已进入教师端，学生加入码：" + res.code);
      else toast("已进入课堂：" + (res.room || room));
    }).catch(function(err){
      if(btn) btn.disabled = false;
      entryMsg("进入失败：" + String(err && err.message || err), "bad");
      toast("进入失败：" + String(err && err.message || err), "bad");
    });
  }
  function stopLiveSync(){
    var l = live();
    if(l && stLiveStarted()){ l.stop(); }
    if(state.live.dmStop){ state.live.dmStop(); state.live.dmStop = null; }
    if(state.live.qStop){ state.live.qStop(); state.live.qStop = null; }
  }
  function stLiveStarted(){ return !!state.live.viaLive; }
  function startLiveSync(){
    var l = live();
    if(l && l.status && l.status().started){ state.live.viaLive = true; return; }
    stopLiveSync();
    var id = liveIdentity();
    if(!id) return;
    /* 优先走互动层：去重 + 单轮询器 + 降级退避 + 回到前台补拉（A2） */
    if(l && typeof l.on === "function" && l.start){
      state.live.viaLive = true;
      l.on("danmaku", function(fresh, all){
        var me = liveIdentity();
        if(Array.isArray(all)) state.live.dmList = all;
        (fresh || []).forEach(function(r){
          if(r.visible !== false && (!me || me.role === "teacher" || r.nickname !== me.name)) shoot(r.content);
        });
        refreshTeacherList();
      });
      l.on("question", function(fresh, all){
        var me = liveIdentity();
        if(Array.isArray(all)) state.live.qList = all;
        if(!fresh || !fresh.length) return;
        if(me && me.role !== "teacher") showIncomingQuestion(fresh[fresh.length - 1]);
        else refreshTeacherList();
      });
      l.on("degrade", function(){ toast("云端连接异常，已暂停同步并退避重试", "warn"); });
      l.on("recover", function(){ toast("云端连接已恢复，正在补拉数据"); refreshTeacherList(); });
      var st = l.start();
      if(st && !st.ok){ state.live.viaLive = false; return toast("同步未启动：" + st.reason, "warn"); }
      refreshTeacherList();
      return;
    }
    /* 互动层缺失的兜底路径：沿用基线轮询，保证功能不中断 */
    if(!hasCloud()) return;
    state.live.lastDm = 0;
    state.live.lastQ = 0;
    state.live.dmStop = cloud().poll(function(){
      return cloud().fetchDanmaku(state.live.lastDm).then(function(rows){
        if(!rows.length) return;
        state.live.dmList = state.live.dmList.concat(rows).slice(-400);
        rows.forEach(function(r){
          state.live.lastDm = Math.max(state.live.lastDm, r.id);
          if(r.visible !== false && (id.role === "teacher" || r.nickname !== id.name)) shoot(r.content);
        });
        if(id.role === "teacher") refreshTeacherList();
      });
    });
    state.live.qStop = cloud().poll(function(){
      return cloud().fetchQuestions(state.live.lastQ).then(function(rows){
        if(!rows.length) return;
        state.live.qList = rows;
        rows.forEach(function(r){ state.live.lastQ = Math.max(state.live.lastQ, r.id); });
        if(id.role === "student") showIncomingQuestion(rows[rows.length - 1]);
        else refreshTeacherList();
      });
    });
  }
  function refreshTeacherList(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var l = live();
    var box = byId("cfLiveDmList");
    if(box){
      var rows = l && typeof l.visibleDanmaku === "function" ? l.visibleDanmaku() : null;
      if(rows === null){
        cloud().fetchDanmaku(0, 100).then(function(r){ renderDmBox(box, r); }).catch(function(){});
      } else {
        renderDmBox(box, rows);
      }
    }
    var qbox = byId("cfLiveQuestionList");
    if(qbox){
      var qs = l && typeof l.questions === "function" ? l.questions() : null;
      if(qs === null){
        cloud().fetchQuestions(0).then(function(r){ state.live.qList = r || []; renderQBox(qbox, state.live.qList); }).catch(function(){});
      } else {
        state.live.qList = qs;
        renderQBox(qbox, qs);
      }
    }
  }
  function renderDmBox(box, rows){
    rows = rows || [];
    box.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
      return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.nickname) + "</span>" +
        '<span class="cf-dm-text">' + esc(r.content) + "</span>" +
        (r.visible !== false ? '<button type="button" class="cf-dm-hide" data-hide="' + r.id + '">隐藏</button>' : '<span class="cf-dm-hidden">已隐藏</span>') +
        "</div>";
    }).join("") : '<div class="cf-empty">暂无飘字</div>';
  }
  function renderQBox(qbox, rows){
    rows = rows || [];
    qbox.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
      var opts = parseOptions(r.options);
      var letter = function(i){ var c = core(); return c && c.letterOf ? c.letterOf(i) : ("ABCD"[i] || "?"); };
      return '<div class="cf-q-row"><b>#' + r.id + " " + esc(r.stem) + "</b>" +
        '<span class="cf-sub">' + opts.map(function(o, i){ return letter(i) + ". " + esc(o); }).join(" · ") + "</span>" +
        '<button type="button" class="cf-btn ghost" data-stats="' + r.id + '">答题统计</button>' +
        '<button type="button" class="cf-btn ghost" data-withdraw="' + r.id + '">撤回</button></div>';
    }).join("") : '<div class="cf-empty">暂无已发布题目</div>';
  }
  function parseOptions(raw){
    if(Array.isArray(raw)) return raw;
    try { var a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a : []; } catch(e){ return []; }
  }
  function openLivePanel(){
    var id = liveIdentity();
    if(!id) return openLiveEntry();
    if(id.role === "teacher") openTeacherPanel(id);
    else openStudentPanel(id);
  }
  function idName(id){ return (id && (id.name || id.nickname)) || "匿名"; }
  function openTeacherPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge teacher">教师端</span> 课堂 ' + esc(id.room || liveRoom()) + ' · ' + esc(idName(id)) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button>' +
      (id.code ? '<span class="cf-sub">学生加入码 <b>' + esc(id.code) + '</b></span>' : '') +
      '<a class="cf-sub cf-ok-inline" href="' + baseHref() + '课堂入口.html" target="_blank" rel="noopener">学生入口（新标签页打开）</a>' + "</div>" +
      '<h4 class="cf-h4">发布随堂题</h4>' +
      '<label class="cf-field"><span>题干</span><textarea id="cfQStem" rows="2" maxlength="500" placeholder="例如：需求分析阶段的核心产出是什么？"></textarea></label>' +
      '<label class="cf-field"><span>选项（每行一个，数量不限）</span><textarea id="cfQOpts" rows="4" placeholder="需求规格说明书&#10;项目计划&#10;测试报告&#10;用户手册"></textarea></label>' +
      '<label class="cf-field"><span>正确答案</span><select id="cfQAnswer"><option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option></select>' +
      '<span class="cf-sub">答案键只缓存在本机并随归档入仓，云端答案列已收回读取权限。</span></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="livePublish">发布题目</button>' +
      '<h4 class="cf-h4">飘字管理</h4><div id="cfLiveDmList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">已发布题目</h4><div id="cfLiveQuestionList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>';
    var foot = '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    openModal("课堂互动 · 教师端", body, foot);
    refreshTeacherList();
    var mb = state.modal.querySelector(".cf-modal-body");
    mb.addEventListener("click", function(e){
      var t = e.target;
      if(!(t.matches || t.closest)) return;
      if(t.matches("[data-hide]")){
        var hid = t.getAttribute("data-hide");
        var l = live();
        var p = (l && typeof l.hideDanmaku === "function") ? l.hideDanmaku(hid) : cloud().hideDanmaku(hid);
        p.then(function(){ toast("已隐藏该条飘字"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
      }
      if(t.matches("[data-withdraw]")){
        var wid = t.getAttribute("data-withdraw");
        var l2 = live();
        var p2 = (l2 && typeof l2.withdrawQuestion === "function") ? l2.withdrawQuestion(wid) : cloud().withdrawQuestion(wid);
        p2.then(function(){ toast("题目已撤回"); if(l2 && l2.clear) l2.resetView(); refreshTeacherList(); })
          .catch(function(err){ toast(err.message, "warn"); });
      }
      if(t.matches("[data-stats]")) showStats(t.getAttribute("data-stats"));
    });
  }
  /* A4：统计增强 — 选项数按题目自适应、越界作答计入异常、正确率取本机答案键、空态不报错、可导出 CSV */
  function showStats(qid){
    var l = live();
    var q = findQuestion(qid);
    if(!q){ toast("未找到该题目，请刷新后重试", "warn"); return; }
    var cached = (state.live.answerCache || {})[String(qid)];
    if(cached && cached.length) q.answers = cached;
    openModal("答题统计", '<p class="cf-sub">题目 #' + esc(qid) + " · 正在拉取答卷…</p>",
      '<button type="button" class="cf-btn ghost" data-cf-modal="statsCsv">导出 CSV</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="liveBack">返回教师端</button>');
    fillStats(q);
    if(!l) return cloud().fetchAnswers(qid).then(function(rows){ q.answers = rows; cacheAnswers(qid, rows); fillStats(q); }).catch(function(err){ toast(err.message, "warn"); });
    l.fetchAnswers(qid).then(function(rows){ q.answers = rows; cacheAnswers(qid, rows); fillStats(q); }).catch(function(err){ toast(err.message, "warn"); });
  }
  /* 归档需要答卷明细：云端答案列已收权，答卷只能由教师端拉取后本机留档 */
  function cacheAnswers(qid, rows){
    var m = state.live.answerCache || (state.live.answerCache = {});
    m[String(qid)] = rows || [];
    var all = [];
    Object.keys(m).forEach(function(k){ all = all.concat(m[k]); });
    if(all.length > 800) all = all.slice(-800);
    state.live.answerCacheAll = all;
  }
  function findQuestion(qid){
    var l = live();
    var list = (l && typeof l.questions === "function") ? l.questions() : (state.live.qList || []);
    var hit = null;
    (list || []).forEach(function(x){ if(String(x.id) === String(qid)) hit = x; });
    return hit;
  }
  function fillStats(q){
    var m = state.modal;
    if(!m || m.hidden) return;
    var body = m.querySelector(".cf-modal-body");
    if(!body) return;
    var l = live();
    var s = (l && typeof l.refreshStats === "function") ? l.refreshStats(q)
          : (core() ? core().computeStats(q.answers || [], parseOptions(q.options), null) : null);
    if(!s){ body.innerHTML = '<p class="cf-sub">统计模块未加载</p>'; return; }
    var head = '<p class="cf-sub">题目 #' + esc(q.id) + " " + esc(q.stem || "") + "</p>";
    if(s.empty){
      body.innerHTML = head + '<div class="cf-empty">' + esc(s.hint || "本题暂无作答") + "</div>" +
        '<p class="cf-sub">空态不会报错，也不导出空文件。</p>';
      return;
    }
    var grid = '<div class="cf-stats">' + s.letters.map(function(k, i){
      return '<span class="cf-stat">' + k + " <b>" + s.counts[i] + "</b> 人（" + s.percents[i] + "%）</span>";
    }).join("") + "</div>";
    var acc = (s.accuracy === null || s.accuracy === undefined)
      ? '<p class="cf-sub">' + esc(s.hint || "本机缺少该题答案键，无法计算正确率") + "</p>"
      : '<p class="cf-sub">正确率 <b>' + s.accuracy + "%</b>（" + s.correctCount + "/" + s.total + " 人答对，按有效作答计）</p>";
    var detail = '<div class="cf-live-list">' + (q.answers || []).slice(-30).map(function(r){
      var letter = (r.choice >= 0 && r.choice < s.letters.length) ? s.letters[r.choice] : "无效";
      return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.sid_mask || r.display_name || "匿名") +
        "</span><span class=\"cf-dm-text\">" + letter + "</span></div>";
    }).join("") + "</div>";
    var extra = s.invalidChoice ? '<p class="cf-warn">有 ' + s.invalidChoice + " 份作答选项越界，已从人数中剔除并单独提示。</p>" : "";
    body.innerHTML = head + grid + acc + extra + detail;
  }
  function letterAt(i){
    var c = core();
    return (c && c.letterOf) ? c.letterOf(i) : ("ABCD"[i] || "?");
  }
  function openStudentPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge">学生端</span> 课堂 ' + esc(id.room || liveRoom()) + ' · ' + esc(idName(id)) +
      (id.sid_mask ? '<span class="cf-sub">学号 ' + esc(id.sid_mask) + "</span>" : '<span class="cf-warn">未绑定学号，答题将不计入个人成绩</span> ') +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button>' +
      (id.sid_mask ? "" : '<button type="button" class="cf-btn ghost" data-cf-modal="bindSid">绑定学号</button>') + "</div>" +
      '<label class="cf-field"><span>发送提问到教师端</span><input id="cfLiveDmText" type="text" maxlength="200" placeholder="输入内容，回车发送"></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveSend">发送到教师端</button>' +
      '<h4 class="cf-h4">当前题目</h4><div id="cfLiveQuestion" class="cf-q-card"><div class="cf-empty">等待教师发布题目…</div></div>' +
      '<p class="cf-sub">内容与题目每 2 秒自动同步；连续失败会暂停并退避重试，无需刷新页面。</p>';
    openModal("课堂互动 · 学生端", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
    var f = byId("cfLiveDmText");
    f.addEventListener("keydown", function(e){ if(e.key === "Enter"){ e.preventDefault(); sendLive(); } });
  }
  function sendLive(){
    var f = byId("cfLiveDmText");
    if(!f || !f.value.trim()){ toast("请输入内容", "warn"); return; }
    var text = f.value.trim();
    var l = live();
    var p = (l && typeof l.sendDanmaku === "function") ? l.sendDanmaku(text) : cloud().sendDanmaku(text);
    p.then(function(){ f.value = ""; shoot(text); f.focus(); toast("已发送到教师端"); })
     .catch(function(err){ toast(err.message, "warn"); });
  }
  function showIncomingQuestion(q){
    var box = byId("cfLiveQuestion");
    if(!box) return;
    if(state.live.currentQ === q.id) return;
    state.live.currentQ = q.id;
    var opts = parseOptions(q.options);
    box.innerHTML = '<div class="cf-q-stem">#' + q.id + " " + esc(q.stem) + "</div>" +
      opts.map(function(o, i){
        return '<button type="button" class="cf-q-opt" data-answer="' + q.id + ":" + i + '">' + letterAt(i) + ". " + esc(o) + "</button>";
      }).join("") +
      '<p class="cf-sub">每人每题只能提交一次，重复提交会被本机台账拦下。</p>';
    var mb = state.modal && state.modal.querySelector(".cf-modal-body");
    if(!mb) return;
    mb.onclick = function(e){
      var b = e.target.closest ? e.target.closest("[data-answer]") : null;
      if(!b) return;
      var parts = b.getAttribute("data-answer").split(":");
      var pick = parseInt(parts[1], 10);
      var l = live();
      var p = (l && typeof l.submitAnswerOnce === "function") ? l.submitAnswerOnce(parts[0], pick)
              : cloud().submitAnswer(parts[0], parts[1]);
      p.then(function(res){
        if(res && res.ok === false){
          toast((res.reason || "本题已作答") + "（首次选择 " + letterAt(res.picked) + "）", "warn");
          return;
        }
        toast("已提交答案 " + letterAt(pick));
        Array.prototype.forEach.call(box.querySelectorAll(".cf-q-opt"), function(x){ x.classList.remove("picked"); });
        b.classList.add("picked");
      }).catch(function(err){ toast(err.message, "warn"); });
    };
  }

  /* ---------------- 演示飘字 ---------------- */
  function shoot(text){
    var layer = byId("cfDanmaku");
    if(!layer || layer.hidden || !text) return;
    var item = document.createElement("span");
    item.className = "cf-danmaku-item";
    item.textContent = text;
    item.style.top = (6 + Math.random() * 76) + "%";
    item.style.animationDuration = (10 + Math.random() * 5) + "s";
    layer.appendChild(item);
    item.addEventListener("animationend", function(){ item.remove(); });
  }
  function toggleDanmaku(btn){
    state.danmakuOn = !state.danmakuOn;
    var layer = byId("cfDanmaku");
    if(!layer){
      layer = document.createElement("div");
      layer.id = "cfDanmaku";
      layer.className = "cf-danmaku";
      layer.hidden = true;
      layer.setAttribute("aria-hidden", "true");
      document.body.appendChild(layer);
    }
    layer.hidden = !state.danmakuOn;
    if(btn){
      btn.classList.toggle("on", state.danmakuOn);
      btn.setAttribute("aria-pressed", String(state.danmakuOn));
    }
    if(state.danmakuOn){
      shoot("ClassFlow 弹幕已开启");
      state.danmakuTimer = setInterval(function(){
        shoot(SEEDS[Math.floor(Math.random() * SEEDS.length)]);
      }, 2800);
      openDanmakuInput();
    }else{
      clearInterval(state.danmakuTimer);
      state.danmakuTimer = null;
      layer.innerHTML = "";
      toast("弹幕已关闭");
    }
  }
  function openDanmakuInput(){
    var body =
      '<p class="cf-sub">此面板为演示飘字，只在本机滚动显示，不上传、不共享；课堂真实提问请在「互」进入课堂后发送。</p>' +
      '<label class="cf-field"><span>飘字内容</span><input id="cfDanmakuText" type="text" maxlength="60" placeholder="例如：这道题我选 B，对吗？"></label>';
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="send">发送飘字</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="stop">关闭飘字</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭面板</button>';
    openModal("演示飘字", body, foot);
    var f = byId("cfDanmakuText");
    f.addEventListener("keydown", function(e){
      if(e.key === "Enter"){
        e.preventDefault();
        if(f.value.trim()){ shoot(f.value.trim()); f.value = ""; f.focus(); }
        else toast("请输入飘字内容", "warn");
      }
    });
  }

  /* ---------------- 练习入口 ---------------- */
  function openPractice(){
    var titles = [
      "信息系统与智能体概述", "规划与可行性", "需求分析", "总体设计与架构",
      "知识库与提示词", "记忆与多模态", "工作流与多智能体", "低代码与 AI 编程", "实施测试与项目管理"
    ];
    var cards = titles.map(function(t, i){
      var n = i + 1 < 10 ? "0" + (i + 1) : String(i + 1);
      return '<a class="cf-practice-card" href="' + baseHref() + 'ch' + n + '.html"><b>第 ' + n + " 章</b>" + esc(t) + "</a>";
    }).join("");
    var body =
      '<p class="cf-sub">九章练习与实验入口均来自教材现有页面，点击即可打开。</p>' +
      '<div class="cf-practice-grid">' + cards +
        '<a class="cf-practice-card" href="' + baseHref() + 'lab-redesign.html"><b>实验体系</b>抗 AI 代做四机制</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + 'project-packs.html"><b>场景项目包</b>三套贯穿式项目</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + '课程实验环境.html"><b>实验环境</b>平台与工具说明</a>' +
      "</div>";
    openModal("练习入口", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener("DOMContentLoaded", function(){
    var local = loadLocal();
    /* FR-01：本机名单不再无条件压制仓库版本——先显示本机，再异步比对仓库更新时间 */
    if(local) state.roster = local;
    initDock();
    if(!local) loadFromRepo(true).catch(function(){});
    else if(hasRoster()) loadFromRepo(true, true).catch(function(){});

    /* 会话恢复：票据在有效期内自动续上同步，无需重复输入口令 */
    var a = auth();
    Promise.resolve(a && a.restore ? a.restore() : null).then(function(){
      var id = liveIdentity();
      if(id && hasCloud()) startLiveSync();
      /* 从「课堂入口 / 发起课堂」登录后跳回 index.html?live=1：自动打开互动面板 */
      if(id && hasCloud() && /[?&]live=1(?:&|$)/.test(location.search || "")) openLivePanel();
    }).catch(function(){});
  });

  /* 供自动化检查使用（原有四项签名保持不变，仅追加只读能力） */
  window.ClassFlow = {
    parseText: parseRosterText,
    guessMapping: guessMapping,
    rosterJson: rosterJson,
    getRoster: function(){ return state.roster; },
    coreVersion: function(){ var c = core(); return c ? c.version : ""; },
    validate: function(rows, mapping, opt){
      var c = core();
      return c ? c.validateRosterRows(rows, mapping, opt) : { ok:false, code:"CORE_MISSING" };
    },
    auditAll: function(){ return auditAll(); },
    attAll: function(){ var l = attLog(); return l ? l.all() : []; },
    liveStatus: function(){ var l = live(); return l ? l.status() : null; },
    pickStudent: function(round){ return pickStudent(round); }
  };
})();
