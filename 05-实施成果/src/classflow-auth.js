/* ===========================================================
   ClassFlow Auth · 课堂身份层（v1.1 新增）
   职责：一次性课堂码 + 口令摘要比对 + 短时效票据 + 学号绑定
   对应需求：FR-05 课堂码、FR-06 口令不落地、FR-07 教师票据、
            FR-19 身份与名单绑定、FR-20 越权拦截
   真实边界（务必如实理解，勿当强鉴权）：
     本层全部在浏览器内运行，攻击者改前端代码即可绕过。
     它解决的是基线 v1.0 的三个具体问题：
       ① 源码里写着口令明文 → 改为只存不可逆摘要
       ② 任何知道口令的人永久可用 → 改为一次性课堂码 + 短时效票据
       ③ 敏感操作无痕 → 每次身份动作写审计
     服务端强鉴权需 BaaS 侧行级安全策略，超出本次考试可控范围，登记为残余风险。
   =========================================================== */
(function(root, factory){
  if(typeof module === "object" && module.exports){ module.exports = factory(); }
  else { root.ClassFlowAuth = factory(root.ClassFlowCore, root.ClassFlowConfig); }
})(typeof self !== "undefined" ? self : this, function(core, config){
  "use strict";

  var cfg = (config && config.CFG) || {};
  var memory = {                 /* 票据与盐值只驻内存 + sessionStorage，关标签页即失效 */
    ticket: null, room: "", role: "", name: "",
    sid: "", sidHash: "", sidMask: "", salt: "",
    code: null, expiresAt: 0
  };

  function ss(){ try { return (typeof sessionStorage !== "undefined") ? sessionStorage : null; } catch(e){ return null; } }
  /* 本地共享存储（localStorage）：仅存盐值与课堂码注册表快照，供同浏览器多标签页共享；
     绝不写任何生产端点或凭据。不可用时返回 null，退回纯内存行为。 */
  function ls(){ try { return (typeof localStorage !== "undefined") ? localStorage : null; } catch(e){ return null; } }
  function persist(){
    var s = ss(); if(!s) return;
    try {
      s.setItem("isad_classflow_session_v1", JSON.stringify({
        ticket: memory.ticket, room: memory.room, role: memory.role, name: memory.name,
        sidMask: memory.sidMask, sidHash: memory.sidHash, salt: memory.salt, expiresAt: memory.expiresAt,
        code: memory.code || ""
      }));
    } catch(e){ /* 隐私模式或配额满：降级为纯内存，刷新需重新进入 */ }
  }
  function restore(){
    var s = ss(); if(!s) return false;
    try {
      var raw = s.getItem("isad_classflow_session_v1");
      if(!raw) return false;
      var d = JSON.parse(raw);
      if(!d || !d.ticket) return false;
      if(Date.now() > Number(d.expiresAt || 0)) { s.removeItem("isad_classflow_session_v1"); return false; }
      memory.ticket = d.ticket; memory.room = d.room || ""; memory.role = d.role || "";
      memory.name = d.name || ""; memory.sidMask = d.sidMask || ""; memory.sidHash = d.sidHash || "";
      memory.salt = d.salt || ""; memory.expiresAt = Number(d.expiresAt || 0);
      memory.code = d.code || null;
      return true;
    } catch(e){ return false; }
  }

  /* ---------- 盐值：本机随机生成，用于学号加盐哈希；绝不入仓 ----------
     v1.2 起优先读写 localStorage：同一浏览器各标签页共用一枚盐，
     从而同一学号在不同标签页得到一致的脱敏摘要；localStorage 不可用时退回内存 + sessionStorage。 */
  var SALT_KEY = cfg.saltStorageKey || "isad_classflow_salt_v1";
  function ensureSalt(){
    if(memory.salt) return memory.salt;
    try {
      var s = ls();
      if(s){
        var got = s.getItem(SALT_KEY);
        if(got && /^[0-9a-f]{32}$/.test(got)){ memory.salt = got; persist(); return got; }
      }
      var arr = new Uint8Array(16);
      var wc = (typeof globalThis !== "undefined" && globalThis.crypto) ? globalThis.crypto : null;
      if(wc && typeof wc.getRandomValues === "function") wc.getRandomValues(arr);
      else for(var i = 0; i < 16; i++) arr[i] = Math.floor(Math.random() * 256);
      var hex = "";
      for(var j = 0; j < arr.length; j++) hex += (arr[j] < 16 ? "0" : "") + arr[j].toString(16);
      memory.salt = hex;
      if(s){ try { s.setItem(SALT_KEY, hex); } catch(e){} }
      persist();
      return hex;
    } catch(e){ return ""; }
  }

  /* ---------- 课堂码注册表（教师端签发） ---------- */
  var registry = null;
  function codeRegistry(){
    if(!registry && core && core.createCodeRegistry){
      registry = core.createCodeRegistry({
        ttlMs: cfg.codeTtlMs || 15 * 60 * 1000,
        maxFailures: cfg.maxCodeFailures || 5,
        lockMs: cfg.lockMs || 60 * 1000,
        prefix: cfg.codePrefix || "TEST",
        maxJoins: 200,
        store: ls(),
        storageKey: cfg.codeRegistryKey || "isad_classflow_code_registry_v1"
      });
    }
    return registry;
  }

  /* ---------- 票据存储 ---------- */
  var tickets = (core && core.createTicketStore)
    ? core.createTicketStore({ ttlMs: cfg.ticketTtlMs || 30 * 60 * 1000 }) : null;

  /* ---------- 审计（写入调用方注入的 sink，本层不直连网络） ---------- */
  var auditSink = function(){};
  function setAuditSink(fn){ if(typeof fn === "function") auditSink = fn; }
  function audit(action, result, extra){
    try {
      auditSink(core.auditEvent(
        memory.role ? (memory.role + ":" + (memory.ticket ? String(memory.ticket.sig || "").slice(0, 8) : "anon")) : "anonymous",
        action, extra && extra.target_id || "", result, extra || {}));
    } catch(e){ /* 审计失败不阻断主流程，但记录到内存计数供界面提示 */
      auditFailures++;
    }
  }
  var auditFailures = 0;

  /* ---------- 教师口令校验（摘要比对，零明文） ---------- */
  function checkTeacherCode(code){
    if(!core) return Promise.resolve({ ok:false, code:"CORE_MISSING", reason:"逻辑层未加载" });
    var want = cfg.teacherCodeDigest || "";
    if(!want) return Promise.resolve({ ok:false, code:"DIGEST_MISSING", reason:"未配置口令摘要，已拒绝放行" });
    if(!String(code || "").trim()) return Promise.resolve({ ok:false, code:"EMPTY", reason:"请输入教师口令" });
    return core.sha256Hex(String(code)).then(function(got){
      var okFlag = got === want;
      audit("teacher.code", okFlag ? "ok" : "deny", { target_id:"code-digest" });
      return okFlag ? { ok:true, code:"OK" }
                    : { ok:false, code:"CODE_MISMATCH", reason:"口令不正确" };
    }).catch(function(err){
      audit("teacher.code", "error", { target_id:"code-digest", msg:String(err && err.message || err) });
      return { ok:false, code:"CRYPTO_UNAVAILABLE", reason:"当前环境不支持安全摘要，已拒绝放行" };
    });
  }

  /* ---------- 教师进入：口令 + 签发票据 + 发放课堂码 ----------
     opts.joinCode（v1.2 新增）：教师自定义的学生加入码；必须符合 TEST-XXXX 格式（validateJoinCode）。
     未提供时按原逻辑自动生成一枚。 */
  function enterTeacher(room, name, code, opts){
    if(!core) return Promise.resolve({ ok:false, reason:"逻辑层未加载" });
    var o = opts || {};
    return checkTeacherCode(code).then(function(res){
      if(!res.ok) return res;
      var r = String(room || "").trim().toUpperCase();
      if(r.indexOf("TEST-") !== 0 && !/^[A-Z0-9-]{3,24}$/.test(r)){
        return { ok:false, code:"BAD_ROOM", reason:"课堂号格式无效（3–24 位字母数字或 -）" };
      }
      /* 自定义加入码须通过格式校验；不通过直接拒绝，不自动改名以免教师误以为生效。 */
      var custom = "";
      if(o.joinCode !== undefined && o.joinCode !== null && String(o.joinCode).trim() !== ""){
        var vc = core.validateJoinCode ? core.validateJoinCode(o.joinCode) : { ok:false, reason:"加入码校验不可用" };
        if(!vc.ok) return { ok:false, code:"BAD_JOIN_CODE", reason:vc.reason || "加入码格式无效" };
        custom = vc.value;
      }
      /* 教师身份靠口令摘要 + 票据，不消耗课堂码；
         这里发放的是「学生加入码」——同一节课全班共用，有效期内可多人加入。
         若登记为 any/teacher，core 语义是一次性，第二名学生会被判 CODE_USED，全班进不来。 */
      var issued = custom ? codeRegistry().issue(custom, "student") : codeRegistry().issue({ role:"student" });
      return tickets.sign("teacher", "teacher:" + (name || "")).then(function(tk){
        memory.ticket = tk; memory.role = "teacher"; memory.room = r;
        memory.name = String(name || "").trim();
        memory.code = issued ? issued.code : "";
        memory.expiresAt = Date.now() + (cfg.ticketTtlMs || 30 * 60 * 1000);
        ensureSalt();
        persist();
        audit("session.enter", "ok", { target_id:r, role:"teacher" });
        return { ok:true, room:r, code:memory.code, role:"teacher", expiresAt:memory.expiresAt, customCode: !!custom };
      });
    });
  }

  /* ---------- 学生进入：课堂码校验 + 名单绑定 ---------- */
  function enterStudent(room, name, code, roster){
    if(!core) return Promise.resolve({ ok:false, reason:"逻辑层未加载" });
    var c = String(code || "").trim().toUpperCase();
    if(!c) return Promise.resolve({ ok:false, code:"EMPTY", reason:"请输入课堂码" });
    var res = codeRegistry().consume(c, "student");
    if(!res.ok){
      audit("session.enter", "deny", { target_id:c, reason:res.code });
      return Promise.resolve(res);
    }
    var list = Array.isArray(roster) ? roster : ((roster && roster.学生) || []);
    var bound = null, dupName = [];
    list.forEach(function(s){
      if(String(s.姓名 || "").trim() === String(name || "").trim()){ dupName.push(s); }
    });
    if(dupName.length === 1) bound = dupName[0];
    audit("session.enter", "ok", { target_id:res.room || room, role:"student", bound: !!bound });
    var r = String(room || "").trim().toUpperCase();
    return tickets.sign("student", "student:" + (name || "")).then(function(tk){
      memory.ticket = tk; memory.role = "student"; memory.room = r;
      memory.name = String(name || "").trim();
      memory.code = c; memory.expiresAt = Date.now() + (cfg.ticketTtlMs || 30 * 60 * 1000);
      ensureSalt();
      if(bound) return bindSidInternal(bound.学号, list);
      persist();
      return { ok:true, room:r, role:"student", bound:null, needBind:true, nameCandidates:dupName.length };
    }).then(function(out){
      return out && out.ok !== undefined ? out : { ok:true, room:r, role:"student", bound:null, needBind:true };
    });
  }

  /* ---------- 学号绑定（本机存储，不入云、不入仓） ---------- */
  function bindSidInternal(sid, list){
    var l = list || [];
    var hit = null;
    l.forEach(function(s){ if(String(s.学号 || "").trim() === String(sid).trim()) hit = s; });
    if(!hit) return Promise.resolve({ ok:false, code:"SID_NOT_IN_ROSTER", reason:"该学号不在本班名单中，请核对后重选" });
    if(!core.SID_RE.test(String(sid).trim())){
      return Promise.resolve({ ok:false, code:"SID_FORMAT", reason:"学号格式非法（应为 8–12 位数字）" });
    }
    var salt = ensureSalt();
    if(!salt) return Promise.resolve({ ok:false, code:"SALT_MISSING", reason:"无法生成本机脱敏盐值" });
    return core.hashSid(sid, salt).then(function(h){
      memory.sid = String(sid).trim();
      memory.sidHash = h; memory.sidMask = core.maskSid(sid);
      persist();
      audit("identity.bind", "ok", { target_id:memory.sidMask });
      return { ok:true, sid_mask:memory.sidMask, sid_hash:h, 姓名:hit.姓名 };
    });
  }
  function bindSid(sid, roster){
    var list = Array.isArray(roster) ? roster : ((roster && roster.学生) || []);
    return bindSidInternal(sid, list);
  }

  /* ---------- 票据校验（所有敏感操作前置） ---------- */
  function verify(needRole){
    if(!tickets) return { ok:false, code:"AUTH_MISSING", reason:"身份层未就绪" };
    var res = tickets.verify(memory.ticket, needRole);
    if(!res.ok) audit("permission.check", "deny", { target_id:needRole || "any", reason:res.code });
    return res;
  }
  function can(needRole){ return verify(needRole).ok; }

  function who(){
    return { role:memory.role, room:memory.room, name:memory.name, code:memory.code,
             sid_mask:memory.sidMask, sid_hash:memory.sidHash,
             bound: !!memory.sidHash, expiresAt:memory.expiresAt,
             ticket: memory.ticket ? { sig:String(memory.ticket.sig || "").slice(0, 8) + "…", expiresAt:memory.ticket.expiresAt } : null,
             auditFailures: auditFailures };
  }
  function salt(){ return memory.salt; }
  function sidHash(){ return memory.sidHash; }
  function sidMask(){ return memory.sidMask; }
  function room(){ return memory.room; }
  function role(){ return memory.role; }
  function leave(){
    var was = memory.role;
    memory.ticket = null; memory.role = ""; memory.room = ""; memory.name = "";
    memory.code = null; memory.expiresAt = 0;
    /* sid/sidHash/salt 保留在本机：下次进同一班不用重新绑定（仅本机） */
    persist();
    if(was) audit("session.leave", "ok", { target_id:was });
    var s = ss(); if(s) s.removeItem("isad_classflow_session_v1");
  }
  /* 换口令场景：撤销当前课堂码，旧码立即失效 */
  function revokeCode(){
    if(registry && memory.code) registry.revoke(memory.code);
    audit("code.revoke", "ok", { target_id:memory.code || "none" });
    var issued = codeRegistry().issue({ role:"any" });
    memory.code = issued ? issued.code : "";
    persist();
    return memory.code;
  }

  if(typeof document !== "undefined"){
    document.addEventListener("visibilitychange", function(){
      if(document.visibilityState === "hidden") return;
      if(memory.ticket && Date.now() > Number(memory.expiresAt || 0)) leave();
    });
  }

  return {
    restore: restore, persist: persist,
    ensureSalt: ensureSalt, salt: salt,
    checkTeacherCode: checkTeacherCode,
    enterTeacher: enterTeacher, enterStudent: enterStudent,
    bindSid: bindSid, verify: verify, can: can,
    who: who, sidHash: sidHash, sidMask: sidMask, room: room, role: role,
    leave: leave, revokeCode: revokeCode,
    setAuditSink: setAuditSink, audit: audit,
    codeRegistry: codeRegistry,
    version: "1.2.0"
  };
});
