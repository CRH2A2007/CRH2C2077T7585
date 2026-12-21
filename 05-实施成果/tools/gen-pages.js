/* ===========================================================
   gen-pages.js · 生成本地演示站的教材页面骨架
   用法（cwd = 05-实施成果）：node tools/gen-pages.js
   输出：pages/html教材/ 下 index.html 之外的章节页与实验页

   为什么需要生成器：ClassFlow 悬浮条的「练习」面板会跳到 ch01..ch09、
   lab-redesign、project-packs、课程实验环境 等页面（见 src/classflow.js
   的 openPractice 与 SEEDS 链接）。离线演示必须让这些链接全部可达，
   否则判卷复核时会出现 404，无法证明「平台可运行」。
   页面正文为课程主题纲要式说明，不含真实学生数据与任何凭据。
   =========================================================== */
"use strict";
const fs = require("fs");
const path = require("path");

const OUT = path.join(__dirname, "..", "pages", "html教材");

const CHAPTERS = [
  ["ch01", "第 1 章 信息系统与智能体概述",
   ["信息系统的定义与「组织—管理—技术」三维视角",
     "系统生命周期五阶段：规划、分析、设计、实施、运行维护",
     "智能体（Agent）介入教学系统后带来的新交互形态",
     "为什么课堂即时反馈属于「组织维度」的低成本改进"]],
  ["ch02", "第 2 章 系统规划与可行性分析",
   ["初步调查与可行性研究的关系：先判断值不值得做，再判断怎么做",
     "技术 / 经济 / 操作 / 法律 / 进度五类可行性各自回答什么问题",
     "成本—效益分析的口径：一次性投入、运行投入与不可量化收益",
     "立项建议书的结论必须能被反驳条件检验"]],
  ["ch03", "第 3 章 需求分析",
   ["需求获取六手段及其失效场景",
     "数据流程图的符号、分层与平衡检查",
     "数据字典条目的最小完备字段",
     "功能需求与非功能需求分开编号并保持可追踪"]],
  ["ch04", "第 4 章 总体设计与架构",
   ["架构风格选择依据：部署形态、并发量与团队能力",
     "模块划分的内聚耦合判据",
     "信任边界与威胁建模在总体设计阶段的落点",
     "接口设计先于数据库设计的理由"]],
  ["ch05", "第 5 章 详细设计与数据库设计",
   ["E-R 建模到关系模式的规范化转换",
     "范式与反范式的取舍：读放大与写放大的权衡",
     "列级权限作为设计手段，而不是事后补救",
     "关键算法的设计说明必须包含异常分支"]],
  ["ch06", "第 6 章 界面与交互设计",
   ["界面布局的三条原则：少层级、可回退、状态可见",
     "窄屏适配与无障碍焦点管理",
     "长耗时操作必须给出进度与失败解释",
     "把术语翻译成使用者语言（如「弹幕」改「飘字」）"]],
  ["ch07", "第 7 章 系统实施",
   ["编码规范与提交纪律：小步提交、语义化说明",
     "自测、联调与代码评审的实施顺序",
     "数据迁移与新旧系统并行策略",
     "实施过程必须留下可复核的证据链"]],
  ["ch08", "第 8 章 系统测试",
   ["测试类型分层：单元、集成、系统、验收",
     "用例设计的五类覆盖：正常、边界、异常、安全、兼容",
     "缺陷记录的最小字段与严重度分级",
     "回归测试项应从历史缺陷反推"]],
  ["ch09", "第 9 章 运行维护与项目管理",
   ["部署交付与回滚方案的配套关系",
     "运行监控指标要能触发动作，不能只是数字",
     "变更管理与审计流水",
     "项目收尾的验收证据归档"]],
  ["ch10", "第 10 章 课程项目综合案例",
   ["从问题定义到交付验收的完整链路串讲",
     "文档之间的一致性检查方法",
     "AI 辅助开发的边界与留痕要求",
     "答辩与演示的组织方式"]]
];

const EXTRA = [
  ["lab-redesign", "实验体系 · 抗 AI 代做四机制",
   ["机制一：真实运行证据（截图 / 控制台输出 / 运行包）",
     "机制二：过程性留痕（版本记录、变更说明、时间日志）",
     "机制三：现场演示与随机提问（不可提前脚本化）",
     "机制四：个性化参数（每人自己的仓库坐标与合成数据）"]],
  ["project-packs", "场景项目包 · 三套贯穿式项目",
   ["包 A：校园信息服务类（查询、预约、统计）",
     "包 B：教学辅助类（课堂互动、作业、反馈）",
     "包 C：数据治理类（采集、清洗、归档、看板）",
     "三套包共用同一条主线：第 1—9 章实验围绕所选包推进"]],
  ["课程实验环境", "平台与工具说明",
   ["浏览器：Chrome / Edge 最新稳定版，需允许本地存储",
     "静态服务：Python 内置 http.server 即可，无额外依赖",
     "数据中转：可选 BaaS 云三表；离线时使用本机模拟云端",
     "版本管理：Git，仓库坐标由每位同学自建，禁止使用生产仓库"]],
  ["README", "运行说明 · 交付包导读",
   ["交付包目录结构与各层职责",
     "三分钟跑通师生双端同步的操作路径",
     "离线模式与真实云端的切换条件",
     "判卷复核清单：文档、代码、测试证据如何互相对应"]]
];

function esc(s){
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function page(file, title, points, isReadme){
  const lis = points.map(function(p){ return "      <li>" + esc(p) + "</li>"; }).join("\n");
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n' +
'<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
'<title>' + esc(title) + ' · ClassFlow 演示站</title>\n' +
'<link rel="stylesheet" href="../../assets/classflow.css">\n</head>\n<body>\n<div class="cf-page">\n\n' +
'  <div class="cf-hero">\n    <h1>' + esc(title) + '</h1>\n' +
'    <p>本节为离线演示站的课程骨架页，用于让悬浮条「练习」面板的链接全部可达。</p>\n' +
'    <div class="cf-nav"><a href="index.html">返回首页</a>' +
(file === "ch01" ? '' : '<a href="ch03.html">第 3 章 需求分析</a>') + '</div>\n  </div>\n\n' +
'  <h2>' + (isReadme ? "交付包要点" : "本节要点") + '</h2>\n  <div class="cf-card">\n    <ul>\n' + lis + '\n    </ul>\n  </div>\n\n' +
'  <h2>课堂互动</h2>\n  <div class="cf-card">\n' +
'    <p>点右下角 <b>CF</b> 悬浮条：<b>名</b> 导入名单 · <b>互</b> 进入课堂收发飘字与选择题 · ' +
'<b>点</b> 可复现随机点名 · <b>练</b> 章节练习入口 · <b>档</b> 脱敏归档本节课数据。</p>\n' +
'    <div class="cf-note">演示环境为离线模式，数据仅存于本机浏览器；' +
'不写入生产仓库，不发起外部网络请求。</div>\n  </div>\n\n</div>\n' +
SCRIPTS + '</body>\n</html>\n';
}

const SCRIPTS = [
  "<script src=\"../../src/classflow-core.js\"></script>",
  "<script src=\"../../src/classflow-config.js\"></script>",
  "<script src=\"../../deploy/classflow-deploy.js\"></script>",
  "<script src=\"../../src/classflow-auth.js\"></script>",
  "<script src=\"../../src/classflow-live.js\"></script>",
  "<script src=\"../../src/classflow-archive.js\"></script>",
  "<script src=\"../../mock/cloud-mock.js\"></script>",
  "<script src=\"../../src/classflow-cloud.js\"></script>",
  "<script src=\"../../src/classflow.js\"></script>"
].join("\n");

/* v1.2 门户页只需前四层：逻辑 → 配置 → 身份 → 门户脚本；不加载归档/云端/界面层 */
const PORTAL_SCRIPTS = [
  "<script src=\"../../src/classflow-core.js\"></script>",
  "<script src=\"../../src/classflow-config.js\"></script>",
  "<script src=\"../../deploy/classflow-deploy.js\"></script>",
  "<script src=\"../../src/classflow-auth.js\"></script>",
  "<script src=\"../../src/classflow-portal.js\"></script>"
].join("\n");

function portalHead(title){
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n' +
'<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
'<title>' + esc(title) + ' · ClassFlow 课堂平台</title>\n' +
'<meta name="description" content="ClassFlow 课堂平台 · 教师与学生登录入口（离线演示）">\n' +
'<link rel="stylesheet" href="../../assets/classflow.css">\n</head>\n';
}

/* 课堂入口页：教师 / 学生两张明确分开的登录卡（不改 form 提交，全部按钮完成，避免刷新页面） */
function entryPage(){
  return portalHead("课堂入口") +
'<body class="cf-portal" data-cf-portal="entry">\n\n' +
'  <div class="cf-portal-hero">\n' +
'    <span class="cf-portal-badge">ClassFlow · 课堂平台</span>\n' +
'    <h1>欢迎进入课堂</h1>\n' +
'    <p>请选择你的身份：教师校验口令后发放学生加入码；学生凭课堂号与加入码进入。</p>\n' +
'  </div>\n\n' +
'  <div class="cf-login-grid">\n\n' +
'    <section class="cf-login-card" aria-labelledby="tpTitle">\n' +
'      <h2 id="tpTitle"><span class="cf-role-tag">教师</span>教师登录</h2>\n' +
'      <p class="cf-lead">校验教师口令，签发短时效票据并发放学生加入码。</p>\n' +
'      <label class="cf-field" for="tpRoom"><span>课堂号</span>\n' +
'        <input id="tpRoom" name="tpRoom" type="text" maxlength="24" autocomplete="off" placeholder="TEST-ISAD"></label>\n' +
'      <label class="cf-field" for="tpName"><span>教师姓名 / 称呼</span>\n' +
'        <input id="tpName" name="tpName" type="text" maxlength="40" autocomplete="off" placeholder="例如：王老师"></label>\n' +
'      <label class="cf-field" for="tpCode"><span>教师口令</span>\n' +
'        <input id="tpCode" name="tpCode" type="password" maxlength="60" autocomplete="off" placeholder="现场口述的教师口令"></label>\n' +
'      <button type="button" class="cf-btn" id="tpBtn">进入教师端</button>\n' +
'      <p class="cf-portal-msg" id="tpMsg" role="status" aria-live="polite"></p>\n' +
'      <p class="cf-alt">要自定义课堂号与学生加入码？<a href="发起课堂.html">去发起课堂</a></p>\n' +
'    </section>\n\n' +
'    <section class="cf-login-card" aria-labelledby="stTitle">\n' +
'      <h2 id="stTitle"><span class="cf-role-tag stu">学生</span>学生进入课堂</h2>\n' +
'      <p class="cf-lead">输入教师投屏的课堂号与学生加入码，姓名与名单一致时自动绑定学号。</p>\n' +
'      <label class="cf-field" for="stRoom"><span>课堂号</span>\n' +
'        <input id="stRoom" name="stRoom" type="text" maxlength="24" autocomplete="off" placeholder="TEST-ISAD"></label>\n' +
'      <label class="cf-field" for="stName"><span>姓名</span>\n' +
'        <input id="stName" name="stName" type="text" maxlength="40" autocomplete="off" placeholder="例如：张三"></label>\n' +
'      <label class="cf-field" for="stCode"><span>学生加入码</span>\n' +
'        <input id="stCode" name="stCode" type="text" maxlength="20" autocomplete="off" placeholder="教师发放的加入码，如 TEST-XXXX"></label>\n' +
'      <button type="button" class="cf-btn" id="stBtn">加入课堂</button>\n' +
'      <p class="cf-portal-msg" id="stMsg" role="status" aria-live="polite"></p>\n' +
'      <p class="cf-alt">教师还没有发起课堂？<a href="发起课堂.html">先去发起课堂</a></p>\n' +
'    </section>\n\n' +
'  </div>\n\n' +
'  <section class="cf-result" id="portalResult" hidden aria-live="polite"></section>\n\n' +
'  <div class="cf-portal-foot">\n' +
'    <a href="index.html">返回教材首页</a> · 演示环境：课堂号与加入码一律 TEST- 前缀，数据仅存本机浏览器，不发起外部网络请求\n' +
'  </div>\n\n' +
'</div>\n' +
PORTAL_SCRIPTS + '\n</body>\n</html>\n';
}

/* 发起课堂页：教师自定义课堂号与加入码（自动生成 / 自定义 TEST-xxxx） */
function launchPage(){
  return portalHead("教师发起课堂") +
'<body class="cf-portal" data-cf-portal="launch">\n\n' +
'  <div class="cf-portal-hero">\n' +
'    <span class="cf-portal-badge">ClassFlow · 教师</span>\n' +
'    <h1>发起一堂课</h1>\n' +
'    <p>自定义课堂号与课堂加入码，生成后把课堂号与加入码投屏给学生即可开课。</p>\n' +
'  </div>\n\n' +
'  <section class="cf-login-card" style="width:min(560px,100%)">\n' +
'    <h2><span class="cf-role-tag">教师</span>课堂设置</h2>\n' +
'    <p class="cf-lead">演示环境课堂号与加入码一律 TEST- 前缀，不会指向生产环境。</p>\n' +
'    <label class="cf-field" for="fcName"><span>教师姓名 / 称呼</span>\n' +
'      <input id="fcName" name="fcName" type="text" maxlength="40" autocomplete="off" placeholder="例如：王老师"></label>\n' +
'    <label class="cf-field" for="fcRoom"><span>课堂号（自定义）</span>\n' +
'      <input id="fcRoom" name="fcRoom" type="text" maxlength="24" autocomplete="off" placeholder="TEST-ISAD"></label>\n' +
'    <div class="cf-field">\n' +
'      <span id="fcModeLabel">学生加入码方式</span>\n' +
'      <div class="cf-role-switch" role="group" aria-labelledby="fcModeLabel">\n' +
'        <button type="button" id="fcModeAuto" class="on" aria-pressed="true">自动生成</button>\n' +
'        <button type="button" id="fcModeCustom" aria-pressed="false">自定义加入码</button>\n' +
'      </div>\n' +
'    </div>\n' +
'    <div id="fcCustomWrap" hidden>\n' +
'      <label class="cf-field" for="fcJoin"><span>自定义学生加入码</span>\n' +
'        <input id="fcJoin" name="fcJoin" type="text" maxlength="20" autocomplete="off" placeholder="TEST-2026A"></label>\n' +
'      <p class="cf-sub" id="fcJoinHint">须以 TEST- 开头，后接 4–12 位大写字母或数字；未写 TEST- 会自动补全。</p>\n' +
'    </div>\n' +
'    <label class="cf-field" for="fcCode"><span>教师口令</span>\n' +
'      <input id="fcCode" name="fcCode" type="password" maxlength="60" autocomplete="off" placeholder="现场口述的教师口令"></label>\n' +
'    <button type="button" class="cf-btn" id="fcBtn">发起课堂并生成加入码</button>\n' +
'    <p class="cf-portal-msg" id="fcMsg" role="status" aria-live="polite"></p>\n' +
'    <p class="cf-alt"><a href="课堂入口.html">教师 / 学生登录窗口</a> · <a href="index.html">返回教材首页</a></p>\n' +
'  </section>\n\n' +
'  <section class="cf-result" id="fcResult" hidden aria-live="polite"></section>\n\n' +
'  <div class="cf-portal-foot">\n' +
'    数据仅存本机浏览器，不发起外部网络请求 · 加入码有时效与人数上限，超限或过期会被拒绝\n' +
'  </div>\n\n' +
'</div>\n' +
PORTAL_SCRIPTS + '\n</body>\n</html>\n';
}

function main(){
  if(!fs.existsSync(OUT)){
    console.error("目标目录不存在：" + OUT + "（请先创建 pages/html教材/ 并放入 index.html）");
    process.exit(1);
  }
  let created = 0, skipped = 0;
  CHAPTERS.concat(EXTRA).forEach(function(item){
    const file = item[0], title = item[1], points = item[2];
    const target = path.join(OUT, file + ".html");
    if(fs.existsSync(target)){ skipped++; return; }   /* 已有页面不覆盖，避免丢失手工内容 */
    fs.writeFileSync(target, page(file, title, points, file === "README"));
    created++;
  });
  /* v1.2 门户页：课堂入口（登录窗口）与发起课堂（自定义课堂号/加入码） */
  [["课堂入口", entryPage], ["发起课堂", launchPage]].forEach(function(item){
    const target = path.join(OUT, item[0] + ".html");
    if(fs.existsSync(target)){ skipped++; return; }
    fs.writeFileSync(target, item[1]());
    created++;
  });
  console.log("生成页面 " + created + " 个，跳过已存在 " + skipped + " 个");
  console.log("输出目录：" + OUT);
}

main();
