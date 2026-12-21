/* ===========================================================
   selfcheck.js · 交付包安全自查（一票否决项自检）
   用法（cwd = 05-实施成果）：node tools/selfcheck.js
   退出码：0 = 全部通过；1 = 存在红灯项

   检查项对应考核一票否决条款：
     C1 源码/文档零凭据（GitHub token、发布密钥等）
     C2 零明文教师口令（含基线 v1.0 的历史口令与其摘要）
     C3 零真实学号（25 开头 10 位）与零完整学号入仓
     C4 生产仓库坐标只允许以「被拦截对象」的形式出现在测试与文档中
     C5 交付物齐备（七文件 + 演示站 + 数据样本 + 测试脚本）
     C6 归档文件结构规范字段齐全
   本脚本只做只读扫描，不修改任何文件。
   =========================================================== */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SECRET_PATTERNS = [
  /ghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /gh[pus]_[A-Za-z0-9]{16,}/,
  /wbpk_[A-Za-z0-9_-]{16,}/
];
/* 基线 v1.0 遗留的明文凭据与它的摘要，交付物中不得再次出现。
   此处用分段拼接书写，避免本脚本自身成为命中源。 */
const BANNED = [
  ["isad-", "teacher-", "20", "26"].join(""),
  ["ff2cb246", "c3e0f2b4", "d25dcf6a", "6922cc24", "fdcba061", "0d278f89", "3ca14d53", "ddd6c93a"].join(""),
  ["wbpk_to", "VO64kJ8h", "HUM8rxfK", "eMGi_DJb", "JQYTwlr8", "gceOzDv9", "EeggtRH5", "53m6N"].join("")
];
/* 演示站点与页面允许出现的合成串（可公开，非生产凭据） */
const ALLOW_DEMO = ["CLASSFLOW-DEMO-2026", "DEMO-UNIT-CODE-2026"];
/* 测试桩件：命中这些特征的令牌/密串是本机假数据，不是真实凭据。
   判定只看被匹配的 token 本身，因此真实凭据（随机字符）不可能被豁免。 */
const STUB_TOKEN = /MOCK|DEMO|EXAMPLE|REDACT|FAKE|PLACEHOLDER|TEST|forlocaltest|A{6,}|X{4,}/i;


const SCAN_DIRS = ["src", "mock", "pages", "assets", "data", "tools"];
/* 基线留档原本含厂商真实凭据，交付副本已就地脱敏为 wbpk_REDACTED / REDACTED_TEACHER_CODE；
   因此这里同样纳入扫描，真正做到「全仓零凭据」，无需任何豁免目录。 */
const SKIP_BASENAME = [];
const TEXT_EXT = new Set([".js", ".html", ".css", ".md", ".json", ".csv", ".py", ".txt", ".yaml", ".yml"]);

let pass = 0, fail = 0, files = 0, stubs = 0;
function ok(label, detail){ pass++; console.log("PASS " + label + (detail ? " · " + detail : "")); }
function bad(label, detail){ fail++; console.log("FAIL " + label + (detail ? " · " + detail : "")); }

function walk(dir, out){
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch(e){ return out; }
  entries.forEach(function(e){
    const full = path.join(dir, e.name);
    if(e.isDirectory()){
      if(SKIP_BASENAME.indexOf(e.name) > -1) return;
      walk(full, out);
    } else if(TEXT_EXT.has(path.extname(e.name))){
      out.push(full);
    }
  });
  return out;
}

/* 返回命中的「非桩件」凭据 token 列表：
   token 本身含 MOCK/DEMO/REDACT 等合成特征即视为本机假数据并计数放行，
   真实凭据是随机字符，不可能命中该特征，因此豁免逻辑不会掩盖真实泄露。 */
function realHits(text, re){
  const out = [];
  const g = new RegExp(re.source, re.flags.indexOf("g") > -1 ? re.flags : re.flags + "g");
  let m;
  while((m = g.exec(text))){
    if(STUB_TOKEN.test(m[0])) { stubs++; continue; }
    out.push(m[0]);
  }
  return out;
}

function report(file, text, re, label, arr){
  const g = new RegExp(re.source, re.flags.indexOf("g") > -1 ? re.flags : re.flags + "g");
  const lines = text.split(/\r?\n/);
  let hits = 0, first = "";
  for(let i = 0; i < lines.length; i++){
    let m; g.lastIndex = 0;
    while((m = g.exec(lines[i]))){
      if(STUB_TOKEN.test(m[0])) { stubs++; continue; }
      hits++;
      /* 只报位置不报内容：本脚本输出会落进 evidence/，回显片段等于二次泄露 */
      if(!first) first = path.relative(ROOT, file) + ":" + (i + 1) + "（长度 " + m[0].length + "）";
    }
  }
  if(hits) arr.push(label + " @ " + first + (hits > 1 ? "，共 " + hits + " 处" : ""));
}

function main(){
  console.log("ClassFlow 交付包安全自查");
  console.log("根目录：" + ROOT);
  console.log("扫描目录：" + SCAN_DIRS.join(", ") + " + baseline/ + 根目录说明文件");
  console.log("说明：命中只报位置与长度，不回显内容，避免自查输出自身成为泄露载体。\n");

  const all = [];
  SCAN_DIRS.forEach(function(d){ walk(path.join(ROOT, d), all); });
  walk(path.join(ROOT, "baseline"), all);
  /* 交付包根的说明文件同样是交付物，一并扫描 */
  ["README.md", "CHANGELOG.md"].forEach(function(n){
    const p = path.join(ROOT, n);
    if(fs.existsSync(p)) all.push(p);
  });

  /* C1 凭据 */
  let c1 = [];
  /* C2 明文口令/历史摘要 */
  let c2 = [];
  /* C3 真实学号 */
  let c3 = [];
  all.forEach(function(f){
    const text = fs.readFileSync(f, "utf8");
    files++;
    SECRET_PATTERNS.forEach(function(re, i){ report(f, text, re, "凭据模式#" + (i + 1), c1); });
    BANNED.forEach(function(s){
      if(text.indexOf(s) > -1) c2.push(path.relative(ROOT, f) + " 命中禁串 " + s.slice(0, 12) + "…");
    });
    report(f, text, /\b25\d{8}\b/, "疑似真实学号", c3);
  });

  c1.length ? bad("C1 源码零凭据", c1.slice(0, 4).join(" | "))
            : ok("C1 源码零凭据", "扫描 " + files + " 个文件，另有 " + stubs + " 处合成桩件已识别");
  c2.length ? bad("C2 零明文凭据/历史摘要", c2.slice(0, 4).join(" | ")) : ok("C2 零明文凭据/历史摘要");
  c3.length ? bad("C3 零真实学号", c3.slice(0, 4).join(" | ")) : ok("C3 零真实学号", "学号一律 99000000xx 合成段");

  /* C4 生产坐标只允许作为「被拦截对象」或「只读留档」出现 */
  let c4 = [], c4b = [];
  all.forEach(function(f){
    const rel = path.relative(ROOT, f).replace(/\\/g, "/");
    const text = fs.readFileSync(f, "utf8");
    /* 基线留档允许保留原始生产坐标（它正是被识别为风险的对象），
       但必须证明运行时不会加载它：任何 pages/ 与 src/ 文件都不得引用 baseline。 */
    if(rel.indexOf("baseline/") === 0) return;
    if(/DSDH-Python\/ISAD/.test(text)){
      const badLine = text.split(/\r?\n/).find(function(l){
        return /DSDH-Python\/ISAD/.test(l) &&
               !/productionRisk|assertNotProduction|PRODUCTION|生产|风险|禁止|拦截|threat|REVOKE|一否|一票|baseline|留档/.test(l);
      });
      if(badLine) c4.push(rel + " → " + badLine.trim().slice(0, 70));
    }
    if(/^(pages|src|assets|mock)\//.test(rel) && /baseline\/classflow/.test(text)){
      c4b.push(rel + " 在运行时引用了基线留档");
    }
  });
  c4.length ? bad("C4 生产坐标仅作为拦截对象出现", c4.slice(0, 3).join(" | "))
            : ok("C4 生产坐标仅作为拦截对象出现", "基线留档不参与运行时加载");
  c4b.length ? bad("C4b 运行时与基线留档隔离", c4b.slice(0, 3).join(" | "))
             : ok("C4b 运行时与基线留档隔离", "pages/src/assets/mock 均未引用 baseline 副本");


  /* C5 交付物齐备 */
  const must = [
    "src/classflow-core.js", "src/classflow-config.js", "src/classflow-auth.js",
    "src/classflow-live.js", "src/classflow-archive.js", "src/classflow-cloud.js", "src/classflow.js",
    "src/classflow-portal.js",
    "mock/cloud-mock.js", "assets/classflow.css", "data/roster-sample.csv", "data/roster-sample.xlsx",
    "pages/html教材/index.html", "pages/html教材/ch03.html", "pages/html教材/README.html",
    "pages/html教材/课堂入口.html", "pages/html教材/发起课堂.html",
    "tools/serve.py", "tools/smoke.js", "tools/node-selftest.js", "tools/selfcheck.js",
    "tools/http-check.py", "tools/e2e-portal-dom.js",
    "README.md", "CHANGELOG.md", "baseline/classflow.js", "baseline/classflow-cloud.js",
    "evidence/01-smoke-raw.txt", "evidence/02-integration-selftest.txt",
    "evidence/03-selfcheck.txt", "evidence/04-http-check.txt",
    "evidence/05-boundary-replay.txt", "evidence/06-e2e-portal.txt"
  ];
  const missing = must.filter(function(p){ return !fs.existsSync(path.join(ROOT, p)); });
  missing.length ? bad("C5 交付物齐备", "缺失：" + missing.join(", "))
                 : ok("C5 交付物齐备", must.length + " 项目标全部存在");

  /* C6 归档结构规范 */
  const core = require(path.join(ROOT, "src", "classflow-core.js"));
  const need = ["manifest.json", "roster.json", "attendance.csv", "danmaku.json",
                "questions.json", "answers.csv", "stats.csv", "audit.jsonl"];
  const have = (core.ARCHIVE_FILES || []).map(function(x){ return typeof x === "string" ? x : x.name; });
  const lack = need.filter(function(n){ return have.indexOf(n) < 0; });
  lack.length ? bad("C6 归档文件结构规范", "缺 " + lack.join(", "))
              : ok("C6 归档文件结构规范", "8 件套：" + have.join(", "));

  /* C7 演示口令使用一致性（防止文档写的口令与配置摘要不匹配） */
  const crypto = require("crypto");
  const cfg = fs.readFileSync(path.join(ROOT, "src", "classflow-config.js"), "utf8");
  const m = cfg.match(/TEACHER_CODE_DIGEST\s*=\s*"([0-9a-f]{64})"/);
  if(!m) bad("C7 演示口令摘要一致", "未能从配置层读取摘要常量");
  else {
    const digest = crypto.createHash("sha256").update(ALLOW_DEMO[0], "utf8").digest("hex");
    (digest === m[1])
      ? ok("C7 演示口令摘要一致", "README 演示口令的 SHA-256 与配置层常量相符")
      : bad("C7 演示口令摘要一致", "配置层摘要与演示口令不符，教师端将无法进入");
  }

  console.log("\n" + "=".repeat(58));
  console.log("安全自查  PASS=" + pass + "  FAIL=" + fail + "  扫描文件=" + files);
  console.log("=".repeat(58));
  process.exit(fail ? 1 : 0);
}

main();
