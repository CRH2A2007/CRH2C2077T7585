/* ===========================================================
   ClassFlow Archive · 课堂数据入仓（v1.1 新增）
   职责：本节课六类数据 → 脱敏快照 → 出仓自检 → 批量提交仓库 → 失败留待重传
   对应需求：FR-10 归档结构、FR-11 脱敏、FR-12 原子性、FR-13 失败重传、
            FR-14 生产写保护、FR-21 审计留痕
   原子性方案（关闭 D2 遗留项③）：
     GitHub Contents API 无事务。采用"manifest 最后提交"作为提交标记：
       ① 先提交 7 个数据文件，任一失败 → 整批改标记为 PENDING，不写 manifest
       ② 数据文件全部成功后再提交 manifest.json
       ③ 读取端只承认"存在 manifest.json"的目录，半截目录视为未完成
     重传时按目录内已有文件跳过，避免重复提交。
   =========================================================== */
(function(root, factory){
  if(typeof module === "object" && module.exports){ module.exports = factory(); }
  else { root.ClassFlowArchive = factory(root.ClassFlowCore, root.ClassFlowAuth, root.ClassFlowConfig, root.ClassFlowLive); }
})(typeof self !== "undefined" ? self : this, function(core, auth, config, live){
  "use strict";

  var cfg = (config && config.CFG) || {};
  var PENDING_KEY = cfg.pendingStorageKey || "isad_classflow_pending_archive_v1";

  function store(){ try { return (typeof localStorage !== "undefined") ? localStorage : null; } catch(e){ return null; } }

  /* ---------- 令牌：只从用户输入读取，存 sessionStorage，关标签页即失效 ---------- */
  function getToken(){
    try {
      var s = (typeof sessionStorage !== "undefined") ? sessionStorage : null;
      return s ? (s.getItem("isad_classflow_gh_token_v1") || "") : "";
    } catch(e){ return ""; }
  }
  function setToken(t){
    try {
      var s = (typeof sessionStorage !== "undefined") ? sessionStorage : null;
      if(!s) return false;
      if(t) s.setItem("isad_classflow_gh_token_v1", String(t));
      else s.removeItem("isad_classflow_gh_token_v1");
      return true;
    } catch(e){ return false; }
  }

  /* ---------- 收集本节课数据（全部来自本机内存与 localStorage，不额外拉云端受限列） ---------- */
  /* 取数优先级：互动层缓冲区 → 调用方显式传入。
     注意判空必须看长度：live 未启动或掉线清空缓冲时返回空数组，
     若用 `||` 回退，空数组是 truthy，调用方传入的数据会被静默丢弃（真丢数据）。 */
  function pick(liveVal, ctxVal){
    var a = Array.isArray(liveVal) ? liveVal : null;
    if(a && a.length) return a;
    var b = Array.isArray(ctxVal) ? ctxVal : null;
    return (b && b.length) ? b : (a || []);
  }
  function collect(ctx){
    var c = ctx || {};
    var lv = live && typeof live.status === "function" ? live : null;
    var questions = pick(lv && typeof lv.questions === "function" ? lv.questions() : null, c.questions);
    return {
      term: cfg.term || "unknown-term",
      room: (auth && auth.room()) || c.room || cfg.defaultRoom,
      date: c.date || new Date().toISOString().slice(0, 10),
      generatedAt: new Date().toISOString(),
      archiveBy: (auth && auth.role()) ? (auth.role() + ":" + String((auth.who().ticket || {}).sig || "").slice(0, 8)) : "anonymous",
      roster: c.roster || null,
      attendance: c.attendance || [],
      danmaku: pick(lv && typeof lv.visibleDanmaku === "function" ? lv.visibleDanmaku() : null, c.danmaku),
      questions: questions,
      answers: c.answers || [],
      audit: c.audit || []
    };
  }

  /* ---------- 生成快照（出仓前强制脱敏自检） ---------- */
  function build(ctx){
    if(!core) return { ok:false, code:"CORE_MISSING", msg:"逻辑层未加载" };
    var c = collect(ctx);
    var rosterStudents = (c.roster && c.roster.学生) || c.roster || [];
    var salt = (auth && auth.salt && auth.salt()) || (auth && auth.ensureSalt && auth.ensureSalt()) || "";
    var sidList = [];
    rosterStudents.forEach(function(s){ if(s && s.学号) sidList.push(String(s.学号).trim()); });
    (c.attendance || []).forEach(function(a){ if(a && (a.学号 || a.sid)) sidList.push(String(a.学号 || a.sid).trim()); });

    if(!salt){
      return { ok:false, code:"SALT_MISSING", msg:"缺少本机脱敏盐值，已拒绝生成未脱敏归档", sidList:sidList };
    }
    return core.maskRoster(rosterStudents, salt).then(function(map){
      /* 考勤流水中的学号同样映射到同一 sid_hash，保证跨文件可连接 */
      var pending = [];
      sidList.forEach(function(sid){ if(map[sid] === undefined) pending.push(core.hashSid(sid, salt).then(function(h){ map[sid] = h; })); });
      return Promise.all(pending).then(function(){ return { ok:true, ctx:c, map:map, sidList:sidList }; });
    });
  }

  /* ---------- GitHub Contents API 提交 ---------- */
  function ghHeaders(token){
    return { "Content-Type":"application/json", "Authorization":"Bearer " + token };
  }
  function b64utf8(str){
    var bytes, i;
    if(typeof TextEncoder !== "undefined"){ bytes = new TextEncoder().encode(str); }
    else { bytes = new Uint8Array(str.length); for(i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff; }
    var bin = "";
    for(i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return (typeof btoa === "function") ? btoa(bin) : "";
  }
  function getSha(path, token){
    var url = config.ghApi("/contents/" + encodeURIComponent(path).replace(/%2F/g, "/") + "?ref=" + encodeURIComponent(cfg.ghBranch));
    return fetch(url, { headers: token ? ghHeaders(token) : {} }).then(function(r){
      if(r.status === 404) return null;
      if(!r.ok) throw new Error("SHA_QUERY_FAILED " + r.status);
      return r.json().then(function(d){ return d && d.sha ? d.sha : null; });
    });
  }
  function putFile(path, content, message, token, sha){
    var url = config.ghApi("/contents/" + encodeURIComponent(path).replace(/%2F/g, "/"));
    var body = { message: message, content: b64utf8(content), branch: cfg.ghBranch };
    if(sha) body.sha = sha;
    return fetch(url, { method:"PUT", headers: ghHeaders(token), body: JSON.stringify(body) })
      .then(function(r){
        if(!r.ok) return r.text().then(function(t){ throw new Error("PUSH_" + r.status + " " + t.slice(0, 120)); });
        return r.json().then(function(d){ return { path:path, sha:d && d.content && d.content.sha || "" }; });
      });
  }

  /* ---------- 待重传队列 ---------- */
  function pendingList(){
    var s = store(); if(!s) return [];
    try { return JSON.parse(s.getItem(PENDING_KEY) || "[]") || []; } catch(e){ return []; }
  }
  function savePending(arr){
    var s = store(); if(!s) return false;
    try { s.setItem(PENDING_KEY, JSON.stringify(arr.slice(-20))); return true; } catch(e){ return false; }
  }
  function pushPending(entry){
    var arr = pendingList();
    /* 同目录覆盖，避免队列堆积 */
    arr = arr.filter(function(x){ return x.dir !== entry.dir; });
    arr.push(entry);
    return savePending(arr);
  }
  function dropPending(dir){
    var arr = pendingList().filter(function(x){ return x.dir !== dir; });
    savePending(arr);
    return arr.length;
  }

  /* ---------- 主流程：一键归档 ---------- */
  function run(ctx, opts){
    var o = opts || {};
    var token = o.token || getToken();
    if(auth && !auth.can("teacher")){
      return Promise.resolve({ ok:false, code:"ROLE_NOT_ALLOWED", msg:"仅教师可归档，请重新进入课堂" });
    }
    if(!config || typeof config.assertWritable !== "function"){
      return Promise.resolve({ ok:false, code:"CONFIG_MISSING", msg:"缺少配置层，无法执行生产写保护断言" });
    }
    /* 一票否决项：写任何远端之前先断言非生产 */
    try { config.assertWritable({ room: (auth && auth.room()) || "" }); }
    catch(e){ return Promise.resolve({ ok:false, code:"PRODUCTION_WRITE_BLOCKED", msg:String(e.message || e) }); }
    if(!token){
      return Promise.resolve({ ok:false, code:"TOKEN_MISSING", msg:"缺少仓库写入令牌，请先在「云」面板填入（只存本会话）" });
    }
    if(typeof fetch !== "function"){
      return Promise.resolve({ ok:false, code:"NO_FETCH", msg:"当前环境不支持网络请求" });
    }

    return build(ctx).then(function(b){
      if(!b.ok) return { ok:false, code:b.code, msg:b.msg };
      var snap = core.buildSessionSnapshot(b.ctx, b.map);
      auth.audit("archive.build", snap.ok ? "ok" : "deny",
                 { target_id: snap.dir || "-", code: snap.code, files: (snap.files || []).length });
      if(!snap.ok) return { ok:false, code:snap.code, msg:snap.msg || snap.code, dir:snap.dir };

      /* 二次自检：整批内容不得含任何完整学号 */
      var all = snap.files.map(function(f){ return f.content; }).join("\n");
      var leak = core.scanSidLeak(all, b.sidList);
      if(leak.length){
        auth.audit("archive.block", "deny", { target_id: snap.dir, hits: leak.length });
        return { ok:false, code:"SID_LEAK_BLOCKED", msg:"归档内容含完整学号：" + leak.slice(0, 3).join(" / "), dir:snap.dir };
      }

      /* manifest 必须最后提交 → 先排到末尾 */
      var ordered = snap.files.filter(function(f){ return f.path.indexOf("manifest.json") < 0; })
                    .concat(snap.files.filter(function(f){ return f.path.indexOf("manifest.json") > -1; }));
      var results = [], failed = [];

      function step(idx){
        if(idx >= ordered.length) return Promise.resolve();
        var f = ordered[idx];
        var isManifest = f.path.indexOf("manifest.json") > -1;
        /* manifest 之前的文件若有失败，则不再提交 manifest → 目录不被承认 */
        if(isManifest && failed.length) return Promise.resolve();
        return getSha(f.path, token).then(function(sha){
          return putFile(f.path, f.content, "archive: " + f.path.split("/").slice(-2).join("/") + " (" + (isManifest ? "commit marker" : "data") + ")", token, sha);
        }).then(function(r){
          results.push(r);
          return step(idx + 1);
        }).catch(function(err){
          failed.push({ path:f.path, msg:String(err && err.message || err) });
          return step(idx + 1);
        });
      }

      return step(0).then(function(){
        if(failed.length){
          pushPending({ dir: snap.dir, files: ordered.map(function(f){ return f.path; }),
                        failed: failed, at: new Date().toISOString(), reason: "PARTIAL_FAIL" });
          auth.audit("archive.push", "partial", { target_id: snap.dir, ok: results.length, failed: failed.length });
          return { ok:false, code:"PUSH_PARTIAL", dir:snap.dir, done:results.length, failed:failed,
                   msg: "已提交 " + results.length + " 个文件，失败 " + failed.length + " 个；manifest 未提交，本目录视为未完成，可稍后重传" };
        }
        dropPending(snap.dir);
        auth.audit("archive.push", "ok", { target_id: snap.dir, files: results.length });
        return { ok:true, code:"OK", dir:snap.dir, files:results.length,
                 url: config.repoUrl() + "/tree/" + cfg.ghBranch + "/" + snap.dir };
      });
    }).catch(function(err){
      auth.audit("archive.push", "error", { target_id:"-", msg:String(err && err.message || err) });
      return { ok:false, code:"ARCHIVE_ERROR", msg:String(err && err.message || err) };
    });
  }

  /* ---------- 重传待办队列 ---------- */
  function retryPending(ctx, opts){
    var o = opts || {};
    var token = o.token || getToken();
    if(!token) return Promise.resolve({ ok:false, code:"TOKEN_MISSING", msg:"缺少仓库写入令牌" });
    var arr = pendingList();
    if(!arr.length) return Promise.resolve({ ok:true, code:"NOTHING", retried:0 });
    var dirs = arr.map(function(x){ return x.dir; });
    return build(ctx).then(function(b){
      if(!b.ok) return { ok:false, code:b.code, msg:b.msg };
      var snap = core.buildSessionSnapshot(b.ctx, b.map);
      if(!snap.ok) return { ok:false, code:snap.code, msg:snap.msg };
      var ordered = snap.files.filter(function(f){ return f.path.indexOf("manifest.json") < 0; })
                    .concat(snap.files.filter(function(f){ return f.path.indexOf("manifest.json") > -1; }));
      var failed = [];
      function step(i){
        if(i >= ordered.length) return Promise.resolve();
        var f = ordered[i];
        var isManifest = f.path.indexOf("manifest.json") > -1;
        if(isManifest && failed.length) return Promise.resolve();
        return getSha(f.path, token).then(function(sha){ return putFile(f.path, f.content, "archive(retry): " + f.path, token, sha); })
          .catch(function(e){ failed.push({ path:f.path, msg:String(e.message || e) }); })
          .then(function(){ return step(i + 1); });
      }
      return step(0).then(function(){
        if(failed.length) return { ok:false, code:"PUSH_PARTIAL", failed:failed.length };
        dirs.forEach(dropPending);
        auth.audit("archive.retry", "ok", { target_id: dirs.join(","), files: ordered.length });
        return { ok:true, code:"OK", retried:dirs.length, dirs:dirs };
      });
    });
  }

  /* ---------- 本地导出（无网络环境的兜底，用户可自行上传） ---------- */
  function downloadLocal(files){
    if(typeof document === "undefined" || typeof Blob === "undefined") return false;
    files.forEach(function(f){
      var parts = f.path.split("/");
      var name = parts.slice(-1)[0];
      var blob = new Blob([f.content], { type:"text/plain;charset=utf-8" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 0);
    });
    return true;
  }

  return {
    run: run, build: build, collect: collect, retryPending: retryPending,
    pendingList: pendingList, dropPending: dropPending, downloadLocal: downloadLocal,
    getToken: getToken, setToken: setToken,
    version: "1.2.0"
  };
});
