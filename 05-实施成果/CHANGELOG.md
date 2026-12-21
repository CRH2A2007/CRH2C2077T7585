# Changelog

本项目所有值得记录的变更都写在这里。格式参考 Keep a Changelog，版本号遵循语义化版本。

- **基线**：v1.0 —— 课程配套数字教材自带工具条（`baseline/` 留有脱敏副本）
- **v1.1.0** —— 面向真实课堂的可用性、可靠性与安全性优化（期末上机 Week 15–16 交付）
- **最新**：v1.2.0（补丁 1）+ **数字教材整合** + **数字教材工具条挂载** —— 课堂体验改进：登录窗口 / 深绿主题 / 加入码窗口修复 / 内置 xlsx 导入 / 发起课堂页；
  同日发布补丁 1 修补用户报告的 4 处功能缺陷（学生作答报错、学生越权、令牌键名不一致、数据仓坐标写死），见下节；
  12-20 将课程《信息系统分析与设计》配套交互式数字教材整体并入平台并设置双向入口，见「数字教材整合」节；
  12-21 修复「进入数字教材页面后无法使用发弹幕、点名等互动功能」，见「数字教材工具条挂载」节；
  12-21 数字教材页眉、页面背景与图表由青蓝色系改为深绿系，与平台风格统一，见「数字教材绿色改色」节

> 提交历史说明：本仓库在交付时建立，Git 提交按**逻辑分组**划分（运行时实现 / 安全与测试），
> 而非开发过程的时间切片。开发过程的真实推进顺序与逐轮验证记录见
> `../08-AI交互过程证明.md` 与 `../_scratch/build-notes.md`，不在此伪造分阶段时间线。
> 每条提交信息含**四要素**：改动文件 / 改动原因 / 验证命令 / 验证结果。

---

## [数字教材绿色改色] - 2026-12-21（本副本专属）

**问题现象**：数字教材页面通体青蓝色调（页眉深青、主色青蓝、浅底淡蓝），与互动平台的深绿主题放在一起不协调。

**做法**：只换颜色值，不动任何正文、结构、脚本逻辑与配图文件，色板对齐 `assets/classflow.css`。

- `pages/数字教材/style.css`：`:root` 变量改为深绿系——`--dark:#0E3B2B`、`--teal:#14543C`、`--teal2:#1F7553`、
  `--accent:#B4532A`、`--gold:#D9A441`、`--light:#F1F7F3`、`--ink:#16241E`、`--mute:#4C6258`、`--line:#C6DCCF`、
  `--ok:#1F7553`、`--bad:#B3261E`；页眉 `.topbar` 与 `.hero` 的渐变随变量自动变绿；硬编码的蓝值（`#0c5b74`、`#0F6E8C`、
  `#1497A8`、`#eaf4f6`、`rgba(15,110,140,…)`、`rgba(14,47,58,…)` 等）按固定映射表替换为对应绿色/浅绿/深绿。
- `pages/数字教材/index.html`、`ch01.html`–`ch09.html`、`appendix.html`：章节内联 SVG 矢量图中的蓝色 `fill/stroke`
  同步替换（共 500 余处，ch01 最多 118 处），图表与页眉、底色保持同一绿色系。
- `pages/数字教材/智能体创新实践汇编_思维导图.html`（内联样式）：深蓝主题改为深绿——`--bg:#0B1F16`、`--panel:#143026`、
  `--ink:#E8F3EC`、`--muted:#9FBFAE`、`--leaf:#CFEBDD`、`--line:rgba(159,191,174,.45)`；根节点保留金色 `--root:#D9A441`，
  左分支绿色 `--left:#4CCB8E`、右分支暖橙 `--right:#E08A5A`，并给页头补上与其余页一致的深绿渐变条。
- 紫色系术语框/来源框（`#7b4fb5`、`#5e3a93`、`#cdbce6`、`#f3eef9`、`#5b54c9`、`#eef0fb`）有意保留，区分引用类型。
- `README.md`：在「教材详细内容入口」小节补充本项改色说明。

**未改动**：教材正文文字、页面结构、`app.js` 与 `images/`、`media/` 配图文件均未动；`06-测试报告.md`、`07-部署交付.md`、`08-AI交互过程证明.md` 按用户要求暂不改写。

**验证命令与结果**：
- 结构核对：除颜色值与两处页眉/注释外，`style.css` 与 12 个 HTML 的文本与备份逐行一致；`style.css` 花括号 247/247 配平。
- 对比度复算（WCAG）：白字/主绿 8.89、白字/页眉深绿 12.51、正文/浅底 14.82、弱文/浅底 6.05、链接/浅底 8.18、
  警示 6.54、强调橙 4.99；思维导图页正文/深底 15.11、左分支绿/深底 8.38、右分支橙/深底 6.51、弱文/深底 8.62，全部达标。
- 回归测试：`node tools/smoke.js` → **PASS=179 FAIL=0**；`node tools/node-selftest.js` → **PASS=146 FAIL=0**；
  `node tools/e2e-portal-dom.js` → **PASS=41 FAIL=0**；`python tools/http-check.py 8795` → **bad=0**。
- 真实浏览器验证（`python tools/serve.py 8795` 起服务，本机浏览器实开三页）：`index.html` 与 `ch01.html` 页眉呈深绿、
  主体浅绿底、章节栏与矢量图转绿；思维导图页深绿底、金根节点、左绿右橙分支；三页右下角 **CF ClassFlow** 悬浮条均正常显示。
- 说明：`node tools/selfcheck.js` 在本副本报 1 条既存告警（`pages/使用密码.txt` 未跟踪文件命中 C1 凭据模式），
  该文件创建于 2026-12-19、不在本次改动清单内，与改色无关；其余 7 项全部通过。

---

## [数字教材工具条挂载] - 2026-12-21（本副本专属）

**问题现象**：从平台点「进入教材详细内容」进到 `pages/数字教材/` 下的任意页面后，右下角没有 ClassFlow 悬浮条，
发弹幕、随机点名、进入课堂、练习入口等课堂互动全部用不了；回到 `pages/html教材/` 的演示站点才恢复。

**根因**：2026-12-20 整站搬迁数字教材时只搬了教材自身的 `style.css` 与 `app.js`，没有把 ClassFlow 的工具条资源带过去。
`pages/数字教材/` 的 12 个 HTML 页面里既没有 `classflow.css`，也没有 `src/` 下任何一层脚本——工具条根本没被加载，自然无从交互。
教材自带的 `app.js`（术语浮窗、阅读进度、PPT 灯箱）与 ClassFlow 命名空间无冲突，各逻辑层（身份 / 同步 / 归档 / 云端模拟）
也都不依赖 `location.pathname`，因此补上资源引入即可复用整套互动能力。

**改动文件**：
- `pages/数字教材/index.html`、`ch01.html`–`ch09.html`、`appendix.html`、`智能体创新实践汇编_思维导图.html`（共 12 页）：
  `<head>` 中 `style.css` 之前插入 `<link rel="stylesheet" href="../../assets/classflow.css">`，
  `<body>` 末尾 `app.js` 之后按依赖顺序插入 8 个脚本：
  `classflow-core.js → deploy/classflow-deploy.js → classflow-config.js → classflow-auth.js → classflow-live.js → classflow-archive.js → mock/cloud-mock.js → classflow-cloud.js → classflow.js`。
  脚本顺序与 `pages/html教材/` 演示站点保持一致（仅多出离线演示必需的 `mock/cloud-mock.js`）。
- `assets/classflow.css`（263 → 272 行）：
  · 新增 `.cf-dock,.cf-modal,.cf-toast,.cf-danmaku` 容器级变量重声明——教材 `style.css` 在 `:root` 上也有同名变量（`--teal:#0F6E8C` 等），
    把工具条主题限定在自身容器内，避免深绿主题污染教材青色配色；同时 `:root` 声明保留，演示站点外观不变。
  · `.cf-btn` / `.cf-btn:hover` 补 `text-decoration:none`、`.cf-table` 补 `margin:0` 与单元格 `border:0` 重置——
    抵消教材全局 `a:hover{text-decoration:underline}` 与 `th,td` 边框对工具条按钮、表格的穿透影响。
- `README.md`：在「教材详细内容入口」小节补充教材页可用工具条的说明；目录树去掉「工具条只认这个目录名」的过时表述。

**未改动**：`pages/数字教材/style.css`、`app.js`、教材正文与配图均未改；`06-测试报告.md`、`07-部署交付.md`、`08-AI交互过程证明.md` 按用户要求暂不改写。

**验证命令与结果**：
- `node tools/smoke.js` → **PASS=179 FAIL=0 TOTAL=179**；`node tools/node-selftest.js` → **PASS=146 FAIL=0 TOTAL=146**；
  `node tools/selfcheck.js` → **PASS=8 FAIL=0**（扫描 57 个文件，无凭据 / 无真实学号 / 无 baseline 引用）；
  `node tools/e2e-portal-dom.js` → **PASS=41 FAIL=0 TOTAL=41**；`python tools/http-check.py 8793` → **bad=0**（全部 200 + utf8）。
- 真实浏览器验证（`python tools/serve.py 8793 --no-browser` 起服务，技能驱动本机浏览器实点）：
  · `pages/数字教材/ch01.html`：右下角出现 **CF ClassFlow** 悬浮条，展开后 7 个按钮齐全（名 / 互 / 弹 / 练 / 点 / 云 / 档）；
    点「弹」弹出「演示飘字」面板；点「互」以教师身份（`TEST-ISAD` / 口令）成功进入「课堂互动 · 教师端」；
    点「点」弹出「随机点名」面板可正常点名。
  · `pages/数字教材/index.html`：以学生身份（加入码由上一课堂生成）成功进入「课堂互动 · 学生端」，
    发送提问「老师这道题我选B」后提示「已发送到教师端」；点「弹」→ 发送飘字 → 页面出现滚动飘字「数字教材页弹幕测试」。
- 说明：教材页 12 个 HTML 为未跟踪新增目录（`pages/数字教材/` 源于 12-20 整站搬迁），本次修改直接落在该目录文件上。

---

## [数字教材整合] - 2026-12-20（本副本专属）

> 本节只存在于「数字教材整合版」副本。原始交付包 `ClassFlow课堂教学平台-v1.2.0-全套交付` 未做本项改动。

**改动文件**：新增 `pages/数字教材/`（153MB / 1206 文件，含 9 章正文 + 附录 + 门户 + 案例思维导图 + 使用说明 docx +
1131 张本地配图）；改 `pages/html教材/` 14 个页面（首页 + ch01–ch10 + README / lab-redesign / project-packs，
各插入 1 个「进入教材详细内容」入口）；改 `pages/数字教材/` 11 个页面（门户 + ch01–ch09 + 附录，
顶栏各插入 1 个「← 返回课堂平台」链接）。

**改动原因**：原平台只有课程骨架页（每页约 1.8KB 的要点占位），没有实际教学内容。
课程组制作的配套交互式数字教材是完整 HTML 站点，且**全部使用相对路径**（实测 0 处根路径 / 绝对路径），
因此可整体搬迁而不需改写其内部链接；整合方式为「整站搬迁 + 双向入口」，不改写教材正文一字一句，
版权与许可声明（`LICENSE`，© 2026 苏州大学社会学院课程组）随包保留。
入口文案对**主题不一致处如实标注**：平台第 7 章是「系统实施」、教材第 7 章是「复杂工作流与多智能体系统」，
平台第 10 章教材并无对应章 —— 两处入口直接写明差异，不假装一一对应。

**未随包复制的内容（有意排除）**：教材仓库的 `.git`（133MB 版本库）、`数字教材_离线版.zip`（1.5MB，
与已解出的站点重复）、`sync_from_baidu.py`（作者本机网盘同步脚本，与教材阅读无关）、`Code.lnk`（快捷方式）。
排除后 155MB → 153MB，教材可读内容零缺失。另：本副本**未复制** `pages/html教材/使用密码.txt`
（原包内该文件含真实令牌与口令，属必须清除项，见 `../07-部署交付.md` §8.1 L-6），
故本副本的安全自查恢复为 C1 通过。

**验证命令**：`cd 05-实施成果` 后依次 `node tools/smoke.js`、`node tools/node-selftest.js`、
`node tools/selfcheck.js`、`node tools/e2e-portal-dom.js`、`python tools/http-check.py <端口>`；
再 `python tools/serve.py 8797 --no-browser` 后请求 `/pages/数字教材/index.html` 与任一配图路径。

**验证结果**：冒烟 **179 / 0**、集成 **146 / 0**、端到端 **41 / 0** 与整合前逐字一致；
安全自查 **PASS=8 FAIL=0**，扫描文件数 **40 → 57**（新增 17 个为教材自带 html / md / css 文本文件，
全部通过 C1–C7，教材不含凭据与真实学号）；HTTP 可达性 20 路径全 OK，教材门户 / 第 1 章 / 第 9 章 / 附录 /
样式 / 交互脚本 / 两类配图 / docx 均实测 200。教材页面内 **1131 条本地图片引用零缺失**，
平台 14 个被改页面 **零死链**（脚本逐条核对 `src` / `href` 目标存在性）。

**遗留说明**：①入口链接的注入是一次性脚本完成的，**未写进 `tools/gen-pages.js` 模板** —— 该脚本本轮仍视为
只读基线且禁止运行（会覆盖用户对 `课堂入口.html` 的手工改动）；若将来重新生成页面，需把入口一并补进模板。
②`智能体创新实践汇编_思维导图.html` 顶栏结构与其余页不同（无标准 `<nav>`），未注入返回链接，
从教材其他页可正常进入它。③教材自带进度跟踪用 `localStorage`（键 `isad_dt_ch*_read`），
与平台课堂数据的键空间不冲突，但两者同库，清站点数据会一起清掉。

---

## [1.2.0 补丁 1] - 2026-12-19（当日）

同日用户以真机点击 + 截图连续报告 4 处可用性问题（编号 01 / 02 / 03 / 05），逐条定位为代码缺陷并修补，
编号记 **DEF-15 ~ DEF-18**，详见 `../06-测试报告.md` §11。修补版**未升版本号常量**（仍是 `1.2.0`，理由见本节末「口径说明」），
故记为 1.2.0 补丁 1。改动构成（`git diff --stat` 共 19 个文件 +84 / -20，另 1 个新增文件）：
`src/classflow-cloud.js`、`src/classflow.js` 两个源文件，`tools/gen-pages.js` 脚本清单，
15 个页面各 1 行脚本引用（`index` / `ch01`–`ch10` / `lab-redesign` / `project-packs` / `README` / `课程实验环境`）。
差异列表里另有 `课堂入口.html`，那是用户手工修改，不属于本轮改动；`发起课堂.html` 与本层无关故未加引用。

> **命令执行位置**：本节所有 `node` / `python` 命令均以**交付包根目录**为当前目录执行（即本文件的上级目录），
> 复验脚本随包留档在交付包根的 `_scratch/patch1-verify/`，脚本内部按相对路径定位交付包，换机可直接运行。

### Fixed —— 用户报告缺陷修补（DEF-15 ~ DEF-18）

#### DEF-15 学生点击选项即报错（用户报告 01）
- **改动文件**：`src/classflow-cloud.js`（`submitAnswer` 查重环节补 `.then(unwrap)`；`publishQuestion` 补 `.then(unwrap)`
  并调整 `Object.assign` 合并顺序，共 +12 / -3）
- **改动原因**：云端层所有查询返回的是 `{data:[...]}` 响应壳，逻辑层 `unwrap()` 负责拆壳。这两处漏拆，
  把响应壳当数组直接用 ——`(rows || []).some` 立即抛 `TypeError`，学生一点选项就失败（现象与用户描述完全一致）。
  发题侧同源：拆壳缺失会取不到新记录 id，题号退化为字符串 `"undefined"`、答案键写进 `"undefined"` 键位、
  正确率恒为 `null`；`rec.options` 是 JSON 字符串，合并顺序错误还会覆盖已归一化的选项数组。
  全文件 9 处查询现已全部经 `unwrap`。
- **验证命令**：`node _scratch/patch1-verify/full-chain.js`（随包留档的复验脚本，用 `mock/cloud-mock.js` +
  真实 `auth` 口令链路装载交付包源码，不另写一份逻辑）；用户报错原文的精确复现见
  `node _scratch/patch1-verify/def15-typeerror.js orig`
- **验证结果**：**PASS 15 / FAIL 0**。三模式对照实测：`orig` 模式（补丁前完整原文夹具）**FAIL 7 条** ——
  发题返回题号 `undefined` → 两名学生提交被 `NO_QUESTION` 拒 → 答卷 0 行 → 有效人数 0 → 正确率两条断言 `null`；
  `partial` 模式（只补 `unwrap`、未调合并顺序的中间态）**FAIL 1 条** —— `options` 仍是 JSON 字符串，
  证明两处缺陷必须同改。补丁前后本包四项自测均为全绿 —— 见本节末「测试有效性缺口」，
  内置断言以打桩替身绕过真实云端层，未覆盖此路径。

#### DEF-16 学生可使用点名与名单功能（用户报告 02）
- **改动文件**：`src/classflow.js`（新增 `TEACHER_ACTIONS` 表 + `teacherOk()` / `teacherOnly()` / `isTeacher()`，
  并在工具条分发、弹窗动作分发、`doArchive()`、名单面板 `[data-status]` 与 `[data-remark]` 共 5 处接线）
- **改动原因**：界面层工具条只判断「有没有身份」，从不判断「是什么身份」；`doArchive()` 的弱判定同样只看身份存在；
  名单面板把 `contenteditable` 备注格与状态下拉框直接渲染给学生，改完即写本机存储 —— 学生因此可改名册、
  可改任何同学的缺勤 / 请假状态、可点名、可触发上传与归档。云端层 `requireTeacher()` 拦得住**写库动作**，
  拦不住这些以本机存储为载体的 UI 功能。
- **验证命令**：`node _scratch/patch1-verify/perm-check.js`（从 `classflow.js` 正则提取真实守卫代码块在沙箱执行，配 13 键存储桩 +
  真实 auth / cloud 层装载；A–F 六段含「身份层缺席」「票据丢失」「篡改本机存储伪造 role=teacher」三类攻击）
- **验证结果**：**PASS 22 / FAIL 0**。学生点 14 个教师功能键全被拒并显示「需要教师权限」（与用户要求措辞一致），
  每次拒绝写 `permission.deny` 审计；教师点同批按键不误伤；学生篡改本机存储伪造 `role=teacher`
  并触发 `storage` 事件后仍被拒（权威判定只认票据）。
  交叉验证：学生越权写题被云端 `ROLE_NOT_ALLOWED` 拒绝，说明身份层本身正确 —— 缺陷只在 UI 层没有门禁。

#### DEF-17 归档永远报「缺少仓库写入令牌」（用户报告 03 附图）
- **改动文件**：`src/classflow.js`（`:17` 令牌存储键名由 `isad_classflow_github_token_v1` 改为
  `isad_classflow_gh_token_v1`；`doArchive()` 改为 `ar.run(ctx, { token: getToken() })`）
- **改动原因**：界面层写入与归档层读取用了**两个不同键名**，「云」面板存进去的令牌归档层永远读不到；
  且 `run()` 默认不接收界面层内存中的令牌。结果是令牌填了也没用，点归档必报 `TOKEN_MISSING`。
  该缺陷在 v1.2.0 交付时已被自查列为「已知未修」，本轮按用户报告正式修复。
- **验证命令**：`node _scratch/patch1-verify/token-check.js`
- **验证结果**：**PASS 5 / FAIL 0**（两层读取同一真实键名 / 界面令牌能传进 `run()` / 旧键名令牌不被误认 /
  无令牌时仍正确报 `TOKEN_MISSING` / 全项目无残留旧键名）。

#### DEF-18 上传报 Not Found：目标仓库不存在（用户报告 05）
- **改动文件**：**新增** `deploy/classflow-deploy.js`（18 行）；15 个页面各插入 1 行引用（置于
  `src/classflow-config.js` **之前**，否则注入不生效）；`tools/gen-pages.js` 两处脚本清单同步（页面与模板一致，
  避免后续再生成时回滚）
- **改动原因**：页面把数据仓坐标写死为 `self-lab-dev/isad-classflow-data`，经核对该仓库在 GitHub 并不存在；
  GitHub 对无读权限与不存在的仓库统一返回 404，故回显原文 `Not Found`。**不是页面渲染问题**：
  页面 404 处理本身正确（`getOnlineSha` 把 404 视为「仓库还没有该文件」，不报错），报错来自写入接口抛出服务端原文。
  配置层本就预留 `window.ClassFlowConfigInject` 注入机制，且只允许覆盖已在默认值中存在的键 ——
  用注入点改坐标可不动交付包默认值、不破任何既有断言。
- **验证命令**：`node _scratch/patch1-verify/repo-check.js` + `python 05-实施成果/tools/http-check.py <端口>`
- **验证结果**：**PASS 11 / FAIL 0**（注入生效 / 默认值未被改写 / 生产仓库一票否决仍阻断 / 自建仓库通过写前断言 /
  15 个页面引用齐备且顺序正确）。HTTP 可达性 20 路径全 OK。

### Known Limitations —— 本轮暴露的两处口径（未改代码，已告知用户）
1. **令牌权限要求**（用户报告 06：`Resource not accessible by personal access token`）：
   该报错来自 GitHub 本身（代码里只有 401 / 403 两种文案），含义是令牌通过了身份校验但没有目标仓库的写权限。
   fine-grained 令牌须把 `Contents` 权限改为 **Read and write**，且仓库清单含目标仓库；经典令牌须勾选 `repo`。
   交付包对此只能如实回显服务端原文，未做代码改动。判读口径已写入 `../07-部署交付.md` §1.2。
2. **测试有效性缺口**：内置 374 条断言中的云端部分以打桩替身替代 `src/classflow-cloud.js` 真实实现，
   因此对真实云端适配层零覆盖 —— 这也是 DEF-15 能带着必崩代码通过全绿自测的根因。
   本轮另补 **53 条**断言（15 + 22 + 5 + 11），随包留档于交付包根 `_scratch/patch1-verify/`，
   **未并入** `05-实施成果/tools/` 的四项自测基线：一是测试脚本本轮视为只读基线、不新增文件；
   二是自查脚本按目录白名单扫描，新增文件会改动「扫描文件 40」这条既有基线数字。
   代价与后续建议见 `../06-测试报告.md` §11.6。

### 口径说明 —— 为什么不升版本号常量
`version` 字段分散在 7 个 `src/*.js` 与 `mock/cloud-mock.js` 共 8 处，且 `tools/e2e-portal-dom.js`、
`tools/node-selftest.js` 有断言按字符串比对版本号；测试脚本本轮视为**只读基线**，故不升常量，
仅以「补丁 1」在本文件与 `../06-测试报告.md` 记录。版本号收敛为单一来源已列入遗留项。

---

## [1.2.0] - 2026-12-19

对应 2026-12-19 用户提出的五项改进（01–05）；原「同一网络多设备联动」经评估需真实后端与网络，
已向用户说明并确认降级为 **A′ 同设备同浏览器多标签页联动**。版本常量由 1.1.0 统一升至 1.2.0
（core / config / auth / live / archive / cloud / portal 七处 `version` 字段）。

### Added —— 新增能力

#### 01 教师 / 学生明确登录窗口
- **改动文件**：`src/classflow-portal.js`（新增，340 行）、`pages/html教材/课堂入口.html`（新增）、
  `tools/gen-pages.js`（新增 `PORTAL_SCRIPTS` / `entryPage()` / `launchPage()`）、
  `src/classflow.js`（`openLiveEntry` 顶部双卡入口、`openTeacherPanel` 学生入口链接）、
  `pages/html教材/index.html`（首页 hero 下两个入口）
- **改动原因**：原进入入口藏在悬浮条「互」面板内，教师与学生要翻找；缺少一眼可见的登录窗口。
- **验证命令**：`node tools/e2e-portal-dom.js`（E2E-21~30）+ `node tools/node-selftest.js`（S5-05）
- **验证结果**：PASS（41/41）。教师口令登录：生产坐标课堂号被拒、错口令提示「口令不正确」、
  正确口令签发 `TEST-xxxx` 码并渲染结果卡；`index.html?live=1` 自动打开面板并恢复身份。

#### 02 深绿色主题
- **改动文件**：`assets/classflow.css`（全文重写，263 行，含门户类 `.cf-portal` 段 D）
- **改动原因**：原浅色 + 青绿主题视觉偏淡，用户要求整体调整为深绿色。
- **验证命令**：`node tools/e2e-portal-dom.js`（E2E-31~36）+ `evidence/05-boundary-replay.txt`
- **验证结果**：PASS。主色 `--dark:#0E3B2B` / `--teal:#14543C` / `--teal2:#1F7553`，
  文字与背景对比度全部 ≥ 4.5:1；补 `.cf-portal [hidden]{display:none !important}` 与
  `a.cf-btn` 实底白字特指规则，避免主题色盖掉按钮文字。

#### 03 修复「学生加入码输入框有时不显示」
- **改动文件**：`src/classflow.js`（学生面板 `syncGates` 显隐逻辑）、
  `src/classflow-portal.js`（`sync()` 统一按状态显隐）
- **改动原因**：基线在特定状态切换后 `hidden` 与 `display` 冲突，输入框被样式隐藏。
- **验证命令**：`node tools/e2e-portal-dom.js`（E2E-02、E2E-19、E2E-31~36）
- **验证结果**：PASS。学生卡 `stCode` 始终存在且显隐统一由 `[hidden]` 控制，静态规则保证不被覆盖。

#### 04 名单导入：内置 .xlsx 解析
- **改动文件**：`src/classflow-core.js`（第八节：`inflateRawSync` / `readZipEntries` / `parseXlsx`）、
  `src/classflow.js`（导入分支改用 `core().parseXlsx`，`accept` 去掉 `.xls`）、
  `tools/gen-xlsx-sample.py`、`data/roster-sample.xlsx`
- **改动原因**：原实现依赖 `vendor/xlsx.full.min.js`，该第三方库缺失导致 Excel 名单无法识别（用户附图 bug）。
- **验证命令**：`node tools/smoke.js`（十四节 xlsx 组）+ `node tools/e2e-portal-dom.js`
- **验证结果**：PASS（冒烟 179/179）。纯 JS 解 ZIP 中央目录 + RFC1951 raw inflate，
  支持共享字符串 / inlineStr / 数值 / 布尔，`maxRows` 默认 2000；错误码
  `NOT_XLSX` / `BAD_ZIP` / `NO_SHEET` / `XLSX_PARSE_FAIL`；`.xls` 拒绝并提示另存为 .xlsx。

#### 05 教师发起课堂页：自定义课堂号与加入码
- **改动文件**：`src/classflow-core.js`（`validateJoinCode` / `JOIN_CODE_RE`）、
  `src/classflow-auth.js`（`enterTeacher` 第 4 参 `opts.joinCode`）、
  `src/classflow-portal.js`（`initLaunch` / `doLaunch`）、`pages/html教材/发起课堂.html`（新增）
- **改动原因**：用户要求教师可自定义课堂号与课堂加入码，而非只能系统随机签发。
- **验证命令**：`node tools/e2e-portal-dom.js`（E2E-01~10）+ `node tools/smoke.js`（加入码组）
- **验证结果**：PASS。加入码去空格转大写、未带前缀自动补 `TEST-`、须匹配 `^TEST-[A-Z0-9]{4,12}$`；
  非法返回 `BAD_JOIN_CODE`；发起成功记忆上次课堂号（`isad_classflow_last_room_v1`）。

#### A′ 同浏览器多标签页联动
- **改动文件**：`src/classflow-core.js`（`createCodeRegistry` 支持 `store`/`storageKey` 快照）、
  `src/classflow-auth.js`（盐值读写 localStorage、票据含 code）、`src/classflow-live.js`
  （`start()`/`stop()` 注册与移除 `storage` 监听）、`src/classflow-config.js`（`codeRegistryKey`）
- **改动原因**：原「多设备联网」需后端与网络，纯静态零后端无法实现；A′ 让同一浏览器不同标签页互通。
- **验证命令**：`node tools/e2e-portal-dom.js`（E2E-10~17、E2E-27~30）
- **验证结果**：PASS。注册表快照入 `isad_classflow_code_registry_v1`，盐值入 `isad_classflow_salt_v1`；
  标签页 B 学生凭码加入并绑定 `****0001`，注册表记录 `joins===2`；教师/学生票据在各自
  `sessionStorage` 互不串号。

### Changed —— 行为变更
- 版本常量统一 `1.2.0`（`src/classflow-{core,config,auth,live,archive,cloud,portal}.js`）。
- 课堂号校验：`normalizeRoom` 去空格转大写，须匹配 `^TEST-[A-Z0-9-]{2,19}$`。
- 学号脱敏格式保持 `****` + 后 4 位（如 `****0001`）。
- `tools/selfcheck.js` C5 必含清单扩至 33 项（加入 portal / 两个门户页 / xlsx 样本 / 新脚本与新证据）。
- 新增 `tools/http-check.py`，证据 04 改由脚本生成（含两个新页面与 xlsx 二进制豁免文本编码判定）。

### Fixed —— 本轮缺陷
1. **学生加入码窗口不显示**（用户报告 03）：`hidden` 与 CSS `display` 冲突，改统一 `[hidden]` 控制并加 `!important` 规则。
2. **Excel 名单无法识别**（用户附图）：第三方库缺失，改内置解析器（DEF-14）。
3. **门户页 `a.cf-btn` 被主题链接色覆盖**：加特指规则白字实底。
4. **`body` 末尾多余 `</div>`** 由生成器带入（浏览器容错，未影响渲染；留待后续清理）。
5. **令牌读写键名不一致**（v1.2.0 交付时自查列为「已知未修」）：同日发布补丁 1 修复，见上节 **DEF-17**。

### Security —— 凭据与隐私
- **验证命令**：`node tools/selfcheck.js`
- **验证结果**：PASS 8 / FAIL 0，扫描 40 个文件（33 项必含齐备）。
- 新增 `storage` 监听仅响应 `mockDbKey` / `answerKeyStorage` 键，不读取也不外传任何数据；
  仍是纯本地、零网络请求。

---

## [1.1.0] - 2026-12-18

对应考核阶段五 A1–A5：任选两项实现。本次**五项全部实现**，其中 A1、A2 为深度实现，
A3、A4、A5 为完整实现，另加两项加分（可复现点名、375px 窄屏适配）。

### Added —— 新增能力

#### A1 名单导入健壮性（深度实现）
- **改动文件**：`src/classflow-core.js`（新增 `validateRosterRows` / `issuesByLine` / `ISSUE` /
  `maskRoster`）、`src/classflow.js`（`renderPreview` / `confirmImport` 重写）
- **改动原因**：基线 v1.0 导入名单静默吞行，500 行导完不知道丢了谁（问题清单 **P3**）。
  六个 ISSUE 码各自给出「跳过 / 待人工」两级判定，并保留原行号可回溯。
- **验证命令**：`node tools/smoke.js`（A1 组）+ `node tools/node-selftest.js`（S1 组）
- **验证结果**：PASS。冒烟 157/157 中的名单校验断言全绿，含重复学号、位数不足、
  含分隔符、缺学号、缺姓名、空专业、整行空七类脏数据；`data/roster-sample.csv` 为回归夹具。

#### A2 云端互动可靠性（深度实现）
- **改动文件**：`src/classflow-core.js`（`createDedup` / `createPoller`）、
  `src/classflow-live.js`（新增，同步层）、`src/classflow-cloud.js`（重写，写前断言 + 列级权限回退）、
  `mock/cloud-mock.js`（新增，含 42501 模拟）
- **改动原因**：基线轮询一次失败即永久停止（**P5**）、断网恢复后不追赶、
  重复消息导致弹幕与答题重复计数（**P6**）。
- **验证命令**：`node tools/smoke.js`（A2 去重/轮询组）+ `node tools/node-selftest.js`（S2 组）
- **验证结果**：PASS。含故障注入 4 次后指数退避至 32 秒、恢复后发出恢复公告、
  标签页切回可见时立即补拉三类断言。

#### A3 身份与权限
- **改动文件**：`src/classflow-auth.js`（新增）、`src/classflow-config.js`（新增）、
  `src/classflow-core.js`（`createCodeRegistry` / `createTicketStore` / `hashSid` / `assertNotProduction`）
- **改动原因**：基线教师口令明文写在前端且明文比对（**P2**，考核红线「明文比对扣 4 分」），
  角色由客户端 `setIdentity()` 自写 `localStorage`，可任意篡改。
- **验证命令**：`node tools/smoke.js`（身份组）+ `node tools/node-selftest.js`（S2/S3 组）
- **验证结果**：PASS。改为口令 SHA-256 摘要比对 + 一次性课堂码 + 短时效票据 +
  错 5 次锁 60 秒 + 角色不符拒绝。

#### A4 答题统计口径
- **改动文件**：`src/classflow-core.js`（`computeStats` / `createAnswerLedger` / `toCsv` / `statsCsv`）、
  `src/classflow.js`（`showStats` / `fillStats` / `doExportCsv`）
- **改动原因**：基线把无效选项计入分母、同一学生重复作答重复计数（**P7**）。
- **验证命令**：`node tools/smoke.js`（统计组）+ `node tools/node-selftest.js`（S3 组）
- **验证结果**：PASS。正确率分母改为有效作答人数，越界选项单列 `invalidChoice` 不计入分布，
  答题台账含 `unclaim` 回滚（远端失败不永久锁死该生）。

#### A5 课后数据归档
- **改动文件**：`src/classflow-archive.js`（新增）、`src/classflow-core.js`
  （`ARCHIVE_FILES` / `buildSessionSnapshot` / `auditEvent` / `scanSidLeak` / `createAttendanceLog`）
- **改动原因**：基线无归档，课后数据散落；且直接归档会把完整学号写入仓库（**P4 / P8**）。
- **验证命令**：`node tools/node-selftest.js`（S4 组）+ `node tools/selfcheck.js`（C6）
- **验证结果**：PASS。八件套按 `classroom/<学期>/<课堂号>/<日期>/` 落盘，
  `manifest.json` **最后提交**保证原子性，提交前跑 `scanSidLeak` 二次拦截完整学号，
  失败文件进待重试队列而非静默丢弃。

#### 加分项
- **可复现随机点名**：`core.seededPick`（FNV-1a + mulberry32），种子 = 课堂号 + 日期 + 轮次，
  界面显示 `复算一致：true`。判定依据：点名公平性可被第三方用同一名单复算验证（对应 FR 公平条款）。
- **375px 窄屏适配 + 对比度修正**：`assets/classflow.css` 尾部段落 B/C，对应 **NFR-10**
  （可用性判据：可点击区 ≥ 40×40 px、正文对比度 ≥ 4.5:1、焦点可见）。
  段落 B 为 `.cf-tool`/`.cf-toggle`/`.cf-btn`/`.cf-q-opt`/`.cf-dm-hide`/`.cf-chip` 补
  `min-height/min-width ≥ 40px`；段落 C 以后置规则把主按钮渐变尾色 `#3FA796`（白字 2.93:1，低于判据）
  改为 `#1B7C6E`（5.05:1），焦点环改用青色（5.79:1）。基线样式段（第 33–148 行）原文未改写。
  验证：`evidence/05-boundary-replay.txt` 段四（WCAG 公式计算 10 组配色 + 花括号 172/172 配平）。
- **审计流水**：`audit.jsonl` 五要素（actor / action / target_id / result / ts），
  操作者字段不含明文口令（`身份-18`、`审计-03` 断言）。

### Changed —— 行为变更
- **改动文件**：`src/classflow-config.js`
- **改动原因**：开发全程不得触碰生产数据（一票否决项）。
- **验证命令**：`node tools/selfcheck.js`（C4）+ `node tools/node-selftest.js`（S2 写保护组）
- **验证结果**：PASS。仓库坐标由生产 `DSDH-Python/ISAD` 改为自建 `self-lab-dev/isad-classflow-data`，
  云端端点默认指向 `127.0.0.1`（离线），课堂号统一 `TEST-*` 前缀；
  `assertNotProduction` 在加载时断言一次、每次写操作前再断言一次。
- **改动文件**：`src/classflow.js` 名单示例假学号
- **改动原因**：示例用 `25034xxxxx` 与真实学号编码规则同形，易被误认为泄露真实名单。
- **验证结果**：改为 `99000000xx` 专用合成段，`selfcheck` C3 项扫描零命中。

### Fixed —— 实现过程中发现并修掉的真实缺陷
> 这些不是脚手架笔误，是写代码/读代码时发现的会真实影响行为的问题。
> 完整缺陷叙述见 `../06-测试报告.md` §6（编号 DEF-01 ~ DEF-13）。

1. **`src/classflow-live.js:32` 引用 UMD 形参 `root`** → 浏览器实际 `ReferenceError`，
   同步层整体不可用。改为经全局访问器取得。发现方式：Node 沙箱装载即崩。
2. **学生课堂码登记为 `role:"any"`** → 一次性语义下第二名学生被判 `CODE_USED`，
   一个码只能进一个人。改为 `issue({role:"student"})` + `consume(code,"student")`。
3. **`classflow-archive.js` 的 `collect()` 用 `||` 做空值回退** → 空数组是 truthy，
   调用方传入的数据被静默丢弃。改为 `pick()` 按数组长度判空。
4. **`computeStats` 越界选项撑大选项数** → 一道 4 选 1 出现第 5 个统计柱，正确率分母错。
   以题目声明的选项数为准，越界计入 `invalidChoice`。
5. **`productionRisk` 漏判 `{owner, repo}` 分字段写法** → **安全漏洞**：分字段拼接生产坐标可绕过写保护。
   修复后同时兼容分字段、完整 URL，并忽略大小写。
6. **`createPoller` 恢复公告丢失** → 降级后恢复时不通知界面，教师以为仍是断连。引入 `pendingRecover`。
7. **`createAnswerLedger` 无撤销口** → 远端提交失败后该生该题永久锁死。新增 `unclaim`。
8. **基线留档副本携带可用凭据** → 一票否决风险，见下方 Security 段（DEF-08）。
9. **按钮渐变尾色对比度 2.93:1 低于 NFR-10 判据 4.5:1** → 样式段落 C 后置覆盖（DEF-09），
   同段补齐 375px 窄屏下 6 类控件的最小可点击区。
10. **`validateRosterRows` 假设行一定是对象** → 真实解析出的数组行取不到单元格，重复行检不出。加 `cell()` 兼容两形（DEF-10）。
11. **`buildSessionSnapshot` 不认字段别名** → 弹幕正文与整表名单静默丢失。加 `nickOf/textOf/tsOf` + roster 双结构（DEF-11）。
12. **`toCsv` 只认对象列定义** → 字符串列写法产出错表。两种写法都支持（DEF-12）。
13. **`scanSecrets` 检不出拼接式密钥**（`"wbpk_"+"…"`）→ 密钥能从自查里漏过去。加粘合二次扫描（DEF-13）。

### Security —— 凭据与隐私
- **改动文件**：`src/classflow-config.js`、`baseline/classflow-cloud.js`、`baseline/classflow.js`、
  `tools/selfcheck.js`、`../01-规划与可行性.md`
- **改动原因**：一票否决项 —— 交付物内不得出现 PAT、发布密钥、明文口令、真实学号。
- **验证命令**：`node tools/selfcheck.js`
- **验证结果**：PASS 8 / FAIL 0，扫描 34 个文件（另识别 12 处合成桩件，不计为泄露）。教师口令由明文改为仅存摘要；
  基线留档副本中的 `publishableKey` 与明文口令就地脱敏为 `wbpk_REDACTED` /
  `REDACTED_TEACHER_CODE`；`01-规划与可行性.md` 引用的基线口令同步脱敏；
  `baseline/` 纳入扫描范围（不再豁免），并新增 C4b 项证明运行时不加载基线副本。
- **自查脚本自身的一处误判修正**：首版 `selfcheck.js` 报 3 项 FAIL，逐行核查后确认
  全部为「脚本正则字面量 / 测试桩件假令牌 / 断言夹具」自指命中，非真实泄露。
  处理方式不是放宽规则，而是：禁串改为分段拼接书写（脚本自身不再含禁串）、
  令牌豁免只看被匹配的 token 是否含 `MOCK/DEMO/REDACT` 等合成特征
  （真实凭据是随机字符，不可能命中，因此该豁免在逻辑上不可能掩盖真实泄露）。
  复跑 8/8 全绿。

---

## [1.0.0] - 课程基线（未改动）

数字教材配套工具条原始形态：悬浮条 + 名单 + 弹幕 + 单选题 + 统计，
寄生在 `html教材/` 站点上，纯原生 ES5，无构建链。
脱敏留档见 `baseline/`，问题诊断见 `../01-规划与可行性.md` 第二节 P1–P8。

| 文件 | md5（脱敏后副本） | 行数 |
|---|---|---|
| `baseline/classflow.js` | `479b66648cc77894fa5ca42e7468e282` | 1143 |
| `baseline/classflow-cloud.js` | `2ac7a190916207bf0e016714027dab0f` | 208 |

> 原始未脱敏文件 md5（留作与课程材料比对的依据，不含凭据）：
> `adad0a033c750bed3681346de0302c65` / `b4965292293541ad6d5a9aab125405dd`。

---

## 版本对应关系

| 文档 | 内容 | 阶段 |
|---|---|---|
| `../00-选题说明.md` | 选题背景与目标 | Week 14 |
| `../01-规划与可行性.md` | 可行性分析 + P1–P8 问题清单 | 阶段一 |
| `../02-需求分析.md` | UC01–UC20 / US-01–06 / FR-01–24 / NFR-01–13 | 阶段二 |
| `../03-总体设计.md` | 架构、模块划分、数据设计、遗留项 | 阶段三 |
| `../04-详细设计.md` | ER + DDL + 时序 + 状态 + 线框 + 威胁模型 | 阶段四 |
| **本目录** | 可运行平台 + 测试 + 证据 | 阶段五 |
| `../06-测试报告.md` | ≥12 用例 / 五类覆盖 / 缺陷 / 回归 | 阶段六 |
| `../07-部署交付.md` | 交付流程 / 演示记录 / 回滚 / 监控 / 时间日志 | 阶段七 |
| `../08-AI交互过程证明.md` | AI 辅助声明与交互归档索引 | D8 |
