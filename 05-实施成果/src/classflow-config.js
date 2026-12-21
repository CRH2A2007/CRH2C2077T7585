/* ===========================================================
   ClassFlow Config · 运行配置与生产写保护（v1.1 新增）
   职责：集中外部坐标，杜绝散落在业务代码里的硬编码；启动即断言非生产
   对应需求：FR-14（配置外置）、风险 R1（误写生产）一票否决项
   说明：本文件不含任何凭据。令牌只从浏览器输入框读取，仅存 sessionStorage
        且关闭标签页即失效，不落 localStorage、不进源码、不进控制台。
   =========================================================== */
(function(root, factory){
  if(typeof module === "object" && module.exports){ module.exports = factory(); }
  else { root.ClassFlowConfig = factory(root.ClassFlowCore); }
})(typeof self !== "undefined" ? self : this, function(core){
  "use strict";

  var coreRef = core || (typeof window !== "undefined" ? window.ClassFlowCore : null);

  /* 教师口令的 SHA-256 摘要（源码零明文）
     基线 v1.0 把口令明文写在源码里，属凭据泄露；v1.1 已删除明文并在演示环境轮换口令。
     交付包内演示口令为课堂现场口述，不写入任何文件、截图与提交物。
     残余风险见 D4 §安全：口令为低熵短语，摘要不能抵御离线穷举，
     因此摘要比对只是防"顺手翻源码"的一道闸，真正的边界是一次性课堂码 + 操作审计。 */
  var TEACHER_CODE_DIGEST = "4a29078552a08f5de08b7e5482c425fd0636f4bf9bccedc12a0523966935e421";

  var DEFAULTS = {
    /* —— 课堂数据仓（GitHub 仓库）—— */
    ghOwner:  "self-lab-dev",              /* 学生自建仓库归属，禁止使用生产归属 */
    ghRepo:   "isad-classflow-data",       /* 课程数据仓，非生产教材仓库 */
    ghBranch: "main",
    ghApiBase:"https://api.github.com",
    rosterFile: "选课名单.json",
    /* —— 云端中转（默认指向本机 mock，考试环境离线可跑）—— */
    endpoint: "http://127.0.0.1:8765/baas",
    publishableKey: "",                     /* 空值即视为离线模式，不发起真实请求 */
    pollMs:   2000,
    /* —— 课堂标识 —— */
    defaultRoom: "TEST-ISAD",               /* 开发期一律 TEST- 前缀 */
    /* —— 身份与安全 —— */
    teacherCodeDigest: TEACHER_CODE_DIGEST,
    codeTtlMs: 15 * 60 * 1000,
    ticketTtlMs: 30 * 60 * 1000,
    maxCodeFailures: 5,
    lockMs: 60 * 1000,
    codePrefix: "TEST",
    /* —— 归档 —— */
    term: "2026-2027-1",
    saltStorageKey: "isad_classflow_salt_v1",
    pendingStorageKey: "isad_classflow_pending_archive_v1",
    /* —— 其它 —— */
    storageKey: "isad_classflow_roster_v1",
    identityKey: "isad_classflow_live_identity_v1",
    answerKeyStorage: "isad_classflow_answerkey_v1",
    promptedKey: "isad_classflow_prompted_v1",
    tokenKey: "isad_classflow_github_token_v1",
    codeRegistryKey: "isad_classflow_code_registry_v1"   /* 同浏览器多标签页共享的课堂码注册表 */
  };

  /* 允许通过页面全局变量覆盖（教师部署时改一行即可，无需改源码） */
  function resolve(){
    var inj = (typeof window !== "undefined" && window.ClassFlowConfigInject) || {};
    var cfg = {};
    for(var k in DEFAULTS) if(Object.prototype.hasOwnProperty.call(DEFAULTS, k)) cfg[k] = DEFAULTS[k];
    for(var j in inj) if(Object.prototype.hasOwnProperty.call(inj, j) && j in cfg) cfg[j] = inj[j];
    return cfg;
  }

  var CFG = resolve();

  /* ---------- 生产写保护：加载即断言，配错直接拒绝启动 ---------- */
  var guard = { ok:true, risks:[], checkedAt:new Date().toISOString() };
  function runGuard(){
    if(!coreRef || typeof coreRef.productionRisk !== "function"){
      guard.ok = false;
      guard.risks = ["逻辑层未加载，无法执行生产写保护断言，已按最严口径禁止写入"];
      return guard;
    }
    guard.risks = coreRef.productionRisk({
      owner: CFG.ghOwner, repo: CFG.ghRepo, branch: CFG.ghBranch,
      endpoint: CFG.endpoint, room: CFG.defaultRoom
    });
    guard.ok = guard.risks.length === 0;
    guard.checkedAt = new Date().toISOString();
    return guard;
  }
  runGuard();

  /* 所有写操作前必须再断言一次，防止运行时注入改配置绕过 */
  function assertWritable(extra){
    if(!coreRef || typeof coreRef.assertNotProduction !== "function"){
      throw new Error("CONFIG_GUARD_MISSING：缺少生产写保护断言能力，已拒绝写入");
    }
    var probe = {
      owner: (extra && extra.owner) || CFG.ghOwner,
      repo:  (extra && extra.repo)  || CFG.ghRepo,
      branch:(extra && extra.branch)|| CFG.ghBranch,
      endpoint:(extra && extra.endpoint) || CFG.endpoint,
      room:  (extra && extra.room)  || CFG.defaultRoom
    };
    coreRef.assertNotProduction(probe);
    return true;
  }

  function repoUrl(){ return "https://github.com/" + CFG.ghOwner + "/" + CFG.ghRepo; }
  function ghApi(pathPart){
    return CFG.ghApiBase + "/repos/" + CFG.ghOwner + "/" + CFG.ghRepo + (pathPart || "");
  }
  /* 离线模式判定：无发布密钥 或 端点指向本机 → 不发起真实云端请求 */
  function offline(){
    return !CFG.publishableKey || /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(CFG.endpoint);
  }
  function describe(){
    return { repo: repoUrl(), branch: CFG.ghBranch, endpoint: CFG.endpoint,
             room: CFG.defaultRoom, offline: offline(), guard: guard };
  }

  return {
    CFG: CFG,
    guard: guard,
    runGuard: runGuard,
    assertWritable: assertWritable,
    repoUrl: repoUrl,
    ghApi: ghApi,
    offline: offline,
    describe: describe,
    version: "1.2.0"
  };
});
