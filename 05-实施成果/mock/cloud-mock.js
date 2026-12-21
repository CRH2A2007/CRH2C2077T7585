/* ===========================================================
   ClassFlow Mock Cloud · 本机模拟云端（离线演示与自测用）
   目标：在没有真实 BaaS 服务的情况下，让平台完整可运行、可判卷复核。

   与真实云端保持一致的三点：
     1. 接口形状一致：database.from(table).select().eq().gt().order().limit()
        以及 insert().select() / update().eq().select()，返回 {data:[...]} 或 {error:{message}}。
     2. 列级权限一致：cf_questions.answer_index 被 REVOKE，
        任何包含该列的查询返回 42501，复现「正确率不能从云端取数」这一真实约束。
     3. 跨标签页共享：数据落在同域 localStorage，教师页与学生页两个标签页
        通过同一份数据 + 2 秒轮询实现秒级同步，与真实云端的轮询中转模型相同。

   安全边界：本文件只存放测试合成数据（假学号自 9900000001 起编），
   不含任何凭据、明文口令或真实学号；真实云端可用时云端层优先走 SDK，不加载本文件。
   =========================================================== */
(function(){
  "use strict";

  var G = (typeof globalThis !== "undefined") ? globalThis
        : (typeof window !== "undefined" ? window : {});

  var STORE_KEY = "isad_classflow_mock_db_v1";
  var MAX_ROWS  = 2000;               /* 单表上限，防止演示时存储无限增长 */

  /* 列级权限表：读取时命中即报 42501，与真实云端 REVOKE 行为对齐 */
  var REVOKED = {
    cf_questions: ["answer_index"]
  };

  var TABLES = ["cf_danmaku", "cf_questions", "cf_answers"];

  function nowIso(){ return new Date().toISOString(); }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function toNum(v){ var n = Number(v); return isFinite(n) ? n : 0; }

  function blankDb(){
    var db = { rows: {}, seq: {}, createdAt: nowIso() };
    for(var i = 0; i < TABLES.length; i++){ db.rows[TABLES[i]] = []; db.seq[TABLES[i]] = 0; }
    return db;
  }

  function storage(){
    try { return (typeof localStorage !== "undefined") ? localStorage : null; }
    catch(e){ return null; }
  }

  function load(){
    var s = storage();
    if(!s) return blankDb();
    try {
      var db = JSON.parse(s.getItem(STORE_KEY) || "null");
      if(!db || !db.rows) return blankDb();
      for(var i = 0; i < TABLES.length; i++){
        if(!Array.isArray(db.rows[TABLES[i]])) db.rows[TABLES[i]] = [];
        if(!isFinite(Number(db.seq[TABLES[i]]))) db.seq[TABLES[i]] = db.rows[TABLES[i]].length;
      }
      return db;
    } catch(e){ return blankDb(); }
  }

  function persist(db){
    var s = storage();
    if(!s) return false;
    try { s.setItem(STORE_KEY, JSON.stringify(db)); return true; }
    catch(e){ return false; }   /* 配额满：静默降级为仅内存，不抛错打断课堂 */
  }

  /* 故障注入开关：用于演示「云端不可达 → 轮询降级 → 恢复自愈」 */
  var runtime = { fail: false, failCount: 0, requests: 0, latencyMs: 0 };

  function errRes(code, msg){ return { error: { code: code, message: msg } }; }

  /* 把 "id, room, content" 拆成字段数组；"*" 或空表示全部 */
  function fields(sel){
    var s = trim(sel);
    if(!s || s === "*") return null;
    return s.split(",").map(function(x){ return trim(x); }).filter(Boolean);
  }

  /* 列级权限检查：命中被 REVOKE 的列即整条查询失败（与真实云端一致） */
  function checkPermission(table, cols){
    var rv = REVOKED[table];
    if(!rv || !cols) return null;
    for(var i = 0; i < cols.length; i++){
      if(rv.indexOf(cols[i]) > -1) {
        return errRes(42501, "permission denied for column \"" + cols[i] +
          "\" of relation \"" + table + "\"（列级权限 REVOKE，错误码 42501）");
      }
    }
    return null;
  }

  function project(row, cols){
    if(!cols) return row;
    var out = {};
    for(var i = 0; i < cols.length; i++){
      if(Object.prototype.hasOwnProperty.call(row, cols[i])) out[cols[i]] = row[cols[i]];
    }
    return out;
  }

  function Query(table){
    this.table = table;
    this.eqs   = [];
    this.gts   = [];
    this.cols  = null;
    this.orders = null;
    this.lim   = null;
    this.op    = "select";
    this.payload = null;
  }
  Query.prototype.select = function(cols){ this.cols = fields(cols); return this; };
  Query.prototype.eq     = function(f, v){ this.eqs.push([f, v]); return this; };
  Query.prototype.gt     = function(f, v){ this.gts.push([f, v]); return this; };
  Query.prototype.order  = function(f, opt){
    this.orders = { field: f, ascending: !(opt && opt.ascending === false) };
    return this;
  };
  Query.prototype.limit  = function(n){ this.lim = toNum(n); return this; };
  Query.prototype.insert = function(obj){ this.op = "insert"; this.payload = obj || {}; return this; };
  Query.prototype.update = function(obj){ this.op = "update"; this.payload = obj || {}; return this; };
  Query.prototype.remove = function(){ this.op = "delete"; return this; };

  /* thenable：让调用方可以直接 .then(unwrap)，与真实 SDK 用法一致 */
  Query.prototype.then = function(onOk, onErr){
    var self = this;
    return new Promise(function(resolve){
      if(runtime.latencyMs > 0) setTimeout(function(){ resolve(self._run()); }, runtime.latencyMs);
      else resolve(self._run());
    }).then(onOk, onErr);
  };
  Query.prototype["catch"] = function(onErr){ return this.then(null, onErr); };

  Query.prototype._match = function(row){
    var i;
    for(i = 0; i < this.eqs.length; i++){
      var f = this.eqs[i][0], v = this.eqs[i][1];
      if(typeof v === "boolean"){ if(!!row[f] !== v) return false; }
      else if(String(row[f] == null ? "" : row[f]) !== String(v)) return false;
    }
    for(i = 0; i < this.gts.length; i++){
      var gf = this.gts[i][0], gv = toNum(this.gts[i][1]);
      if(!(toNum(row[gf]) > gv)) return false;
    }
    return true;
  };

  Query.prototype._run = function(){
    runtime.requests++;
    if(runtime.fail && (runtime.failCount < 0 || runtime.failCount > 0)){
      if(runtime.failCount > 0) runtime.failCount--;
      return errRes(503, "模拟云端不可达（故障注入，可用于演示轮询降级与自愈）");
    }

    var db = load();
    var rows = db.rows[this.table] || [];
    var denied = checkPermission(this.table, this.cols);
    if(denied) return denied;                       /* 读被拦：不改数据，直接返回错误 */
    var i;

    if(this.op === "insert"){
      db.seq[this.table] = toNum(db.seq[this.table]) + 1;
      var rec = {}, k;
      for(k in this.payload){
        if(Object.prototype.hasOwnProperty.call(this.payload, k)) rec[k] = this.payload[k];
      }
      rec.id = db.seq[this.table];
      if(!rec.created_at) rec.created_at = nowIso();
      rows.push(rec);
      /* 写入被 REVOKE 的列是允许的（教师可写、读取方看不到），此处如实落库 */
      if(rows.length > MAX_ROWS) rows.splice(0, rows.length - MAX_ROWS);
      persist(db);
      return { data: [project(rec, this.cols || fields("id"))] };
    }

    if(this.op === "update"){
      var colsU = this.cols, touched = [];
      for(i = 0; i < rows.length; i++){
        if(!this._match(rows[i])) continue;
        for(var p in this.payload){
          if(Object.prototype.hasOwnProperty.call(this.payload, p)) rows[i][p] = this.payload[p];
        }
        rows[i].updated_at = nowIso();
        touched.push(project(rows[i], colsU));
      }
      persist(db);
      return { data: touched };
    }

    if(this.op === "delete"){
      var kept = [], removed = 0;
      for(i = 0; i < rows.length; i++){
        if(this._match(rows[i])) removed++; else kept.push(rows[i]);
      }
      db.rows[this.table] = kept;
      persist(db);
      return { data: [{ removed: removed }] };
    }

    var out = [];
    for(i = 0; i < rows.length; i++){
      if(this._match(rows[i])) out.push(project(rows[i], this.cols));
    }
    if(this.orders){
      var f = this.orders.field, asc = this.orders.ascending;
      out.sort(function(a, b){
        var x = a[f], y = b[f];
        if(typeof x === "number" && typeof y === "number"){ return asc ? x - y : y - x; }
        x = String(x == null ? "" : x); y = String(y == null ? "" : y);
        return asc ? (x < y ? -1 : (x > y ? 1 : 0)) : (x < y ? 1 : (x > y ? -1 : 0));
      });
    }
    if(this.lim && this.lim > 0) out = out.slice(0, this.lim);
    return { data: out };
  };

  /* 未知表：返回结构一致的错误对象，避免真实拼错表名时静默成功 */
  function badTable(table){
    return {
      select: function(){ return this; },
      eq: function(){ return this; },
      gt: function(){ return this; },
      order: function(){ return this; },
      limit: function(){ return this; },
      insert: function(){ return this; },
      update: function(){ return this; },
      then: function(onOk, onErr){
        return Promise.resolve(errRes("42P01", "模拟云端不存在数据表 " + table)).then(onOk, onErr);
      },
      "catch": function(onErr){ return this.then(null, onErr); }
    };
  }

  var api = {
    version: "1.1.0-mock",
    mode: "mock",
    database: {
      from: function(table){
        if(TABLES.indexOf(table) < 0) return badTable(table);
        return new Query(table);
      }
    },
    /* 演示与自测辅助接口（不参与业务逻辑） */
    __db: function(){ return load(); },
    __count: function(table){ var d = load(); return (d.rows[table] || []).length; },
    __reset: function(){ persist(blankDb()); return true; },
    __fail: function(on, times){
      runtime.fail = !!on;
      runtime.failCount = (typeof times === "number") ? times : -1;  /* -1 = 持续失败 */
      return runtime.fail;
    },
    __stats: function(){ return { requests: runtime.requests, failing: runtime.fail, latencyMs: runtime.latencyMs }; },
    __latency: function(ms){ runtime.latencyMs = Math.max(0, toNum(ms)); return runtime.latencyMs; },
    __revoked: function(){ return REVOKED; }
  };

  /* 跨标签页：另一个标签页写库后，本标签页下一次查询重新解析即可读到 */
  G.ClassFlowMock = api;
})();
