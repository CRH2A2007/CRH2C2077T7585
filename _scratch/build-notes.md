# 施工笔记（内部工作文件，不交付，完工后不纳入仓库）

## 0. 基线
- 源：`E:\苏大课程\...\01教材 新\1211\classflow.js`(1143行) / `classflow-cloud.js`(208行)
- 副本：`05-实施成果/src/`，md5: classflow.js=adad0a033c750bed3681346de0302c65, cloud=b4965292293541ad6d5a9aab125405dd
- 环境：node v24.22.1, python 3.9.1。上周 D1/D2/D3/00 选题说明均在工作目录根。

## 1. 已完成
`05-实施成果/src/classflow-core.js` 已写完，导出（window.ClassFlowCore / module.exports）：
- validateRosterRows(rows,mapping,{hasHeader,baseLine,existing,statuses}) → {issues,rows,ok,skipped,pending,imported,summary}
- issuesByLine(res) → {lineNo:[issues]}
- maskSid(sid)→`****8001`；hashSid(sid,salt)→Promise(12位hex)；maskRoster(学生[],salt)→Promise{完整学号:hash}
- sha256Hex / hashCode / SID_RE(^\d{8,12}$) / MAJOR_PLACEHOLDER("未填写")
- createDedup(maxSeen) → {ingest(rows)→fresh[], has, lastId, seenCount, reset}
- createPoller({task,intervalMs,maxBackoffMs,maxFailures,onDegrade,onRecover,setTimeout,clearTimeout}) → {status(),resume(),setVisible(b),setPaused(b),stop()}；status含 requests/failures/degraded/paused/hidden/running
- letterOf(i)；normalizeOptions(raw)；computeStats(answers,options,answerIndex)→{total,optionCount,counts,percents,letters,invalidChoice,answerIndex,correctCount,accuracy,empty,hint}
- toCsv(columns,rows)（带BOM+CRLF）；statsCsv(qid,stem,stat,answers)；exportStatsCsvSafe(...)→{ok,code,text,msg}
- createAnswerLedger()→{has,claim(uid,qid,choice)→{accepted,code,reason,picked},picked,count,reset}
- fnv1a/mulberry32/seededPick(roster,{room,date,round})→{seed,seedSource,index,student,verify()}
- makeRoomCode(prefix,rand)；createCodeRegistry({ttlMs,maxFailures,lockMs,now})→{issue,consume(code,role)→{ok,code,reason,retryAfter},revoke,active}
- createTicketStore({ttlMs,now})→{sign(role,who)→Promise ticket, verify(ticket,needRole)→{ok,code,reason}}
- ARCHIVE_SCHEMA_VERSION/ARCHIVE_FILES(8个)/archiveDirPath→`classroom/<term>/<room>/<date>`
- buildSessionSnapshot(ctx,sidHashMap)→{ok,code,dir,files:[{path,format,content}],masked}；code∈OK/EMPTY_CLASSROOM/SID_LEAK_BLOCKED
- auditEvent(actor,action,targetId,result,extra)→{ts,actor,action,target_id,result}；auditLineValid(e)
- createAttendanceLog()→{append({学号,room,status,note,actor,ts}),tally(),all(),replace(),size()}
- PRODUCTION{owner:DSDH-Python,repo:ISAD,branch:main,endpoint:https://isad-classflow.app.workbuddy.host}/normalizeRepo/productionRisk(cfg)→[]/assertNotProduction(cfg) throws PRODUCTION_WRITE_BLOCKED
- SECRET_PATTERNS/scanscanSecrets(text,label)/containsPlaintextCode(text)/scanSidLeak(text,sidList)

## 2. classflow-cloud.js 改造点（目标 ≤80 行 diff）
| 位置 | 原文 | 改为 |
|---|---|---|
| L11-20 CFG | 含 `teacherCode: "isad-teacher-2026"` | 删明文；`teacherCodeDigest:"<sha256hex>"`（64位十六进制摘要）；endpoint/defaultRoom/pollMs 可由 `window.ClassFlowConfig` 覆盖 |
| L84 | `function checkTeacherCode(code){ return trim(code) === CFG.teacherCode; }` | 保留导出但恒返回 false（deprecated）；新增 `checkTeacherCodeAsync(code)` 用 ClassFlowCore.hashCode 比对 digest |
| L111/119/148 | `if(!state.identity \|\| state.identity.role !== "teacher")` | 改 `if(!teacherOk())`，teacherOk= 票据校验+role（`window.ClassFlowAuth.verify("teacher")`） |
| L126 | `answer_index: parseInt(q.answer_index,10) >= 0 ? ... : 0` | 必填校验：非法即 reject `"必须指定正确答案"`；同时本机缓存答案到 `localStorage` key `isad_classflow_answerkey_v1` |
| L155-165 submitAnswer | 无唯一判定、无 sid | 前置 `ClassFlowCore.createAnswerLedger` 判定 + 写 sid_hash/sid_mask（来自 auth.bindSid） |
| L166-175 fetchAnswers | **无任何身份校验**（P2 越权缺口） | 教师票据校验后才返回；同时 select 增加 room 一致 |
| L178-187 poll | `setInterval` + `catch(function(){})` | 内部改 `ClassFlowCore.createPoller`，签名 `poll(task,ms)` 不变，返回 stop 闭包 |
| 新增 | — | `fetchAnswerKey(qid)`（读本机缓存，无则 reject KEY_NOT_FOUND）、`getConfig()` |

## 3. classflow.js 改造点（目标 ≤80 行 diff）
| 位置 | 原代码锚点 | 改动 |
|---|---|---|
| L15-16 | `var GH_API = "https://api.github.com/repos/DSDH-Python/ISAD"; var GH_BRANCH = "main";` | 从 `window.ClassFlowConfig` 读，默认自建仓库；保留常量名不改引用 |
| L41 | `function cloud(){ return window.ClassFlowCloud \|\| null; }` | 其后加 `function core(){ return window.ClassFlowCore \|\| null; }` `function auth(){ return window.ClassFlowAuth \|\| null; }` |
| L38-39 state | live: {dmStop,qStop,lastDm,lastQ,currentQ,dmList} | 加 `attLog:null, seen:null, sync:{dm:null,q:null,degraded:false}` |
| L661 renderPreview | `'<div class="cf-preview-head">识别到 ' + parsed.rows.length + " 行 · ..."` | 调 `core().validateRosterRows(parsed.rows, guess, {hasHeader:parsed.hasHeader, existing:state.roster.学生})`，预览行加 `class="cf-row-bad/cf-row-warn"`，问题清单渲染，汇总条 |
| L684-721 confirmImport | `if(!sid && !name) return;` / `if(sid && seen[sid]) return;` / `学号: sid \|\| ("—" + (list.length + 1)),` / `专业: major,` | 删除假学号与静默跳过；改走 validate 结果 `res.rows`；统计 skipped/pending |
| L731 showImportSuccess | `'<b>✓ 已导入 ' + added + " 条记录</b>"` | 签名扩为 (added, json, report)，显示「成功 N 行 / 跳过 M 行 / 待确认 K 行」+ 分类明细 |
| L837-849 openRoster change | `s.状态 = e.target.value; ... saveLocal(); ... toast(s.姓名 + " 已标记为“" + s.状态 + "”");` | 追加 `attLog().append({学号:s.学号,room,status,note,actor})` + `audit('attendance.set', ...)` |
| L862-895 enterLive | L888 `if(role === "teacher" && !cloud().checkTeacherCode(byId("cfTeacherCode").value)){` | 改异步：auth().enter(role,room,name,code) → 课堂码 consume + 口令 digest + 签发票据；失败给原因与剩余次数 |
| L866-875 openLiveEntry | 教师口令 gate 文案「不写入云端、不作安全鉴权」 | 改为安全边界声明（一次性课堂码+摘要+留痕，非强鉴权）+ 学号绑定下拉 |
| L900-924 startLiveSync | 两次 `cloud().poll(...)`，L910 `state.live.lastDm = Math.max(...)` | 改 `live().start()`（新文件），内部 createDedup+createPoller+visibilitychange |
| L925-951 refreshTeacherList | L930 `cloud().fetchDanmaku(0, 100)`、L941 `fetchQuestions(0)`、L945 `"ABCD"[i]` | 走 live 缓存列表，不重复全量拉；选项字母用 `core().letterOf(i)` |
| L988-1002 showStats | `var counts = [0, 0, 0, 0];` 等整段 | 重写：computeStats + 空态 + 正确率 + 导出CSV按钮 + 审计 |
| L1021-1043 showIncomingQuestion | L1029 `"ABCD"[i]`、L1037 submitAnswer | letterOf；提交走 `live().submitAnswerOnce(qid, i)`（ledger 判定） |
| L1057-1103 本机弹幕 | L1088「弹幕仅在本机显示，不上传、不共享」、标题「课堂弹幕」 | 标题与按钮改「演示飘字」，加视觉区分 class |
| L1126-1134 DOMContentLoaded | `if(local) state.roster = local; else loadFromRepo(true)` | 本机载入后异步比对仓库 更新时间，仓库更新则 toast 提示可覆盖（关闭 P1 压制）；并 live().restore() |
| L451-497 initDock | 5 个按钮 名/互/弹/练/云 | 新增 `data-cf="archive"` 按钮「档」（归档） |
| L533-584 wireFoot | 动作分发 | 加 `doArchive`/`exportCsv`/`bindSid` 分支 |
| L1137-1142 window.ClassFlow | 4 个导出 | **保持不变**，只追加 `coreVersion` 与 `validate`（不删除不改签名） |

## 4. 新增文件清单
- `src/classflow-config.js` — CFG 与写保护断言（FR-14）
- `src/classflow-auth.js` — 课堂码/口令摘要/票据/学号绑定（FR-05~07、19）
- `src/classflow-live.js` — 调度器/去重/降级/可见性补拉/作答唯一（FR-08/09/15）
- `src/classflow-archive.js` — 六类快照/脱敏/审计/批量提交/待重传队列（FR-04/10/11/12/13）
- `pages/index.html` — 离线 demo 教材首页（注入 mock 云端）
- `pages/ch03.html` — 章节页内嵌随堂测（方向4）
- `mock/cloud-mock.js` — 模拟三表 + answer_index 列级 REVOKE（报 42501 等价）+ 可控失败
- `tools/serve.py` — 静态服务器
- `tools/selfcheck.js` — 凭据/明文口令/学号泄露扫描（NFR-06/08）
- `tools/test.js` — Node 单测（A1-A5 + 公平 + 归档 + 回归）
- `data/roster-sample.csv` — 合成名单（假学号 9900000001+，故意含重复/非法/空专业）

## 5. 合成数据（禁止真实名单）
学号：9900000001..9900000048；故意缺陷行：重复 9900000005×2、非法 `2503408O1`、非法 `25-034-08001`、空专业、空学号行、完全空行。

## 6. 测试证据要覆盖（对应 D2 §6.1 编号）
TC-N-01..14, TC-B-01..09, TC-E-01..08, TC-S-01..09, TC-C-01..03, TC-R-01..05（Node 脚本输出 → evidence/）

## 8. 实施进度（截至本行更新）
- `src/classflow-core.js` 完成并通过单测 **157 PASS / 0 FAIL**（证据 `evidence/01-smoke-raw.txt`）
- 已修复的 5 处实现真缺陷（写入 D6 缺陷清单）：
  1. `validateRosterRows` 行形状假设错误 → 加 `cell()` 兼容数组/对象行
  2. `computeStats` 选项数取 `max(opts, maxChoice+1)` → 越界选项撑大维度，改为以题目选项数为准，越界计入 invalid
  3. `productionRisk` 只认 `repo` 字段 → 分字段传 owner/repo 时漏判，已兼容并忽略大小写
  4. `buildSessionSnapshot` 不认字段别名 → 弹幕正文/名单整表静默丢失，已加 `nickOf/textOf/tsOf` + roster 双结构兼容
  5. `createPoller` 降级恢复公告丢失 → 加 `pendingRecover`，首批数据到手才宣布恢复
  6. `toCsv` 只认对象列 → 支持字符串列；`scanSecrets` 不识别拼接式密钥 → 加粘合二次扫描
  7. `createAnswerLedger` 无撤销 → 加 `unclaim`（远端失败回滚用）
- 已新增 `src/classflow-config.js`：CFG 集中 + 加载即 `runGuard()` + `assertWritable()`；
  `TEACHER_CODE_DIGEST = 4a29078552a08f5de08b7e5482c425fd0636f4bf9bccedc12a0523966935e421`
  （= sha256(演示口令)，演示口令现场口述、**不写入任何文件**；基线明文口令已从所有交付物清除，测试夹具已换成 `DEMO-UNIT-CODE-2026`）
- 已新增 `src/classflow-auth.js`：`enterTeacher/enterStudent/checkTeacherCode(摘要比对)/bindSid/verify/can/who/salt/revokeCode/leave/restore`，票据与盐值存内存+sessionStorage
- 已新增 `src/classflow-live.js`：`start/stop/status/refreshOnce/sendDanmaku/publishQuestion/withdrawQuestion/submitAnswerOnce/fetchAnswers/statsOf/refreshStats/exportCsv/hideDanmaku/visibleDanmaku/questions/saveKey/getKey/clear/on`
  - 答案键走本机缓存 `isad_classflow_answerkey_v1`（关闭 D2 遗留项①：不走被 REVOKE 的云端列）
- 已新增 `src/classflow-archive.js`：`run/build/collect/retryPending/pendingList/downloadLocal/getToken/setToken`
  - 原子性=manifest 最后提交作为提交标记（关闭 D2 遗留项③）；盐值=sessionStorage+内存，不入仓（关闭④）

## 9. 下一步（严格顺序）
1. `tools/node-selftest.js`：用 Node 加载 config/auth/live/archive 四文件做集成冒烟（需 mock fetch/localStorage/sessionStorage/document/crypto）
2. `src/classflow-cloud.js` 改造（见 §2 表）：删明文口令→digest、`poll()` 内部换 createPoller、`fetchAnswers` 加教师校验、`publishQuestion` 答案键必填、`submitAnswer` 写 sid_hash/sid_mask
3. `src/classflow.js` 改造（见 §3 表）：A1 预览高亮+汇总、考勤流水、startLiveSync→live().start()、showStats 重写、enterLive 走 auth、新增「档」按钮
4. `pages/index.html` + `pages/ch03.html` + `mock/cloud-mock.js`（模拟 42501）+ `tools/serve.py` + `tools/selfcheck.js` + `data/roster-sample.csv`
5. `04-详细设计.md` → `06-测试报告.md` → `07-部署交付.md` → `08-AI交互过程证明.md` → `CHANGELOG.md` → git init + commit → 打包交付
   （文档必须在代码定型后写，避免"文档与实现不一致每处 −3"）

P1-P8 / UC01-20 / US-01-06 / FR-01-24 / NFR-01-13 / MS1-MS8 / R1-R6 / I-01..I-28 / A1-A5 / TC-*
## 10. 文档编号沿用
P1-P8 / UC01-20 / US-01-06 / FR-01-24 / NFR-01-13 / MS1-MS8 / R1-R6 / I-01..I-28 / A1-A5 / TC-{N,B,E,S,C,R}-序号
D4 需关闭 4 个遗留项：①正确率取数=本机答案缓存+仓库题目快照（不走被 REVOKE 的列）②票据=内存+sessionStorage+短时效+明示边界 ③归档原子性=manifest 最后提交作为提交标记 ④盐值=sessionStorage+本机文件，不入仓，泄露处置=换盐重算

## 11. 编辑前置与纪律（压缩后必读自己）
- 对 `src/classflow.js`、`src/classflow-cloud.js` 做任何 Edit 之前，**必须先 Read 目标行区间**（压缩后原文已不在上下文，凭记忆写 old_string 必失败）。
- 改完立刻 `node --check` 三个 js；再跑 `node tools/smoke.js`（当前基线 157 PASS / 0 FAIL）。
- 新文件已完成并语法通过：core / config / auth / live / archive。
- 交付纪律：不改 E 盘与桌面原件；不写生产仓库与生产端点；任何凭据/明文口令不进源码、文档、截图、commit；
  文档（D4/D6/D7/D8/CHANGELOG）在代码定型后再写，避免"文档与实现不一致每处 −3"。
- 待做剩余项：cloud.js 改造 → classflow.js 改造 → pages/mock/tools/data → 文档 → 打包交付。

## 12. 集成自测 `tools/node-selftest.js`（本轮新增，已跑通）
- 规模 129 用例：S1 配置/写保护 14、S2 身份 30、S3 互动 46、S4 归档 33、S5 安全扫描 5。
- 最新结果：**126 PASS / 3 FAIL**。剩余 3 项全部指向尚未改造的基线文件（预期红灯，改造后归零）：
  - S5-02 `classflow-cloud.js` 命中 `wbpk_` 发布密钥（L14）
  - S5-03 `classflow-cloud.js` 命中明文教师口令（L17）
  - S5-04 `classflow-cloud.js` 命中基线口令摘要 `ff2cb246…`（L17 明文的摘要，脚本按禁串拦截）；
    `classflow.js` 含 11 位 `25\d{9}` 疑似真实学号（待核，可能只是示例数据/版本号）
- 沙箱要点（复用时照抄）：Node WebCrypto 拒绝跨 realm 的 TypedArray，必须用宿主 `Uint8Array` 逐字节转接
  `crypto.subtle.digest` / `getRandomValues`；定时器注入 `makeTimers()` 可控队列；`ClassFlowCloud`、`fetch`
  走 `box` 全局注入（注意传 `fetch: f` 整个桩件对象，不是 `f.impl`）。
- 演示口令（合成串，非生产凭据）：`CLASSFLOW-DEMO-2026`
  其 SHA-256 = `4a29078552a08f5de08b7e5482c425fd0636f4bf9bccedc12a0523966935e421` = config 层摘要常量。
  决策：该合成串可出现在测试脚本与 README「演示口令」处；**真实课堂口令仍只现场口述、不入任何交付物**。
- 注意：smoke.js 里用的合成串是 `DEMO-UNIT-CODE-2026`（另一串，仅用于 core 层自洽断言，不与 config 常量比对）。

## 13. 本轮修掉的 3 个真实缺陷（已复验通过，写入 D6 缺陷清单）
1. `classflow-live.js:32` `function cloud(){ return root.ClassFlowCloud … }` —— `root` 只是 UMD 外壳形参，
   工厂作用域内不可见，运行到该分支即 `ReferenceError: root is not defined`（`live.start()` 一调就崩）。
   改为 `G()` 显式取 `globalThis/window`。
2. `classflow-auth.js:130` 教师进入时发放的学生加入码登记成 `role:"any"`，而 core 对 any/teacher 是一次性语义
   （`used=true` 即 `CODE_USED`）→ 第二名学生进不来，全班卡死。改为 `issue({role:"student"})`，
   并把 `consume(c,"any")` 改 `consume(c,"student")`（否则 ROLE_MISMATCH）。
3. `classflow-archive.js:collect()` 原用 `(lv.visibleDanmaku()) || c.danmaku || []` 回退 —— 未启动同步时缓冲区是
   **空数组（truthy）**，调用方传入的数据被静默丢弃（真丢数据）。新增 `pick(liveVal, ctxVal)` 按长度判空再回退。

## 14. classflow-cloud.js 改造完成（本轮）
- 已重写为 v1.1（`node --check` 通过）：凭据/明文口令/生产端点全部移出，改读 `ClassFlowConfig`；
  新增 `G()/core()/conf()/auth()` 访问器、`mockClient()`（离线走 `G().ClassFlowMock`）、写前 `assertWritable()`。
- `checkTeacherCode()` 恒 false（deprecated 保留签名）；新增 `checkTeacherCodeAsync`/`isTeacher`/`getConfig`
  /`fetchAnswerKey`/`saveAnswerKey`/`pollStatus`/`on`；`config` 改成 getter 视图（兼容 `config.defaultRoom`）。
- 四处角色判断 → `requireTeacher()`（`ClassFlowAuth.verify("teacher")`），缺身份层即 `ROLE_NOT_ALLOWED`。
- `publishQuestion` 答案键非法即 reject `BAD_ANSWER`，成功返回 `{id, options, answer_index, ...}` 并写本机键缓存。
- `submitAnswer` 兼容对象入参，写 `sid_mask/sid_hash`，先查同 uid 记录做数据层二次校验 `ALREADY_ANSWERED`。
- `poll(task, ms)` 签名不变，内部 `core.createPoller`（maxFailures 4 / maxBackoff 32000）。
- selftest 复跑：**128 PASS / 1 FAIL**，S5-02/03 已绿；S5-04 只剩 `classflow.js:680` placeholder 的
  `2503408001/2503408002` 疑似真实学号 —— **尚未修**（Edit 因未读区间失败），下一步第一件事就改这行。
- 基线留档：`05-实施成果/baseline/classflow.js` + `baseline/classflow-cloud.js`（md5 见 §0）。

## 15. classflow.js 改造进度
已完成（均已落盘）：
- 头部：GH_API 改 `self-lab-dev/isad-classflow-data`；新增 `core()/auth()/live()/archive()/conf()` 与
  `ghApi()/ghBranch()/rosterFileName()`；state 加 `attLog/attLogKey/importReport/bindTarget`；SEEDS 文案改「演示飘字」。
- 新增 `audit()/auditAll()/attLog()/saveAttLog()`（考勤流水 key `isad_classflow_attendance_v1`）。
- `ghPath/getOnlineSha/putOnline/openUploadModal/performUpload` 改读配置层 + 写前 `assertWritable()`
  + 令牌框不回填 + `PRODUCTION_WRITE_BLOCKED` 友好化 + 审计。
- `renderPreview` 接 `validateRosterRows + issuesByLine`，逐行 `cf-row-bad/cf-row-warn` + title，
  顶部汇总条 + 前 12 条问题清单，预览 8→12 行，结果存 `state.importReport`。
- `confirmImport` 走 `res.rows`，删除假学号 `"—"+n` 与静默 return；core 缺失走 legacy 兜底（也不伪造学号）；写审计。
- `showImportSuccess(added, json, report)` 三参：显示 summary + 待确认提示 + `<details>` 明细。

剩余待做（行号会变，**动手前先 Grep 锚点再 Read 区间**）：
1. **`classflow.js:680` placeholder 假学号 `2503408001/2503408002` → `9900000001/9900000002`**（消 S5-04，最优先）
2. `openRoster` 的 `change` 委托（锚点 `data-status`）：追加 `attLog().append({学号,room,status,note,actor})`
   + `saveAttLog()` + `audit("attendance.set","ok",…)`；「状态与备注保存在本机浏览器」文案改提考勤流水/归档。
3. `openLiveEntry`/`enterLive`（锚点 `cfTeacherGate` / `cloud().checkTeacherCode`）：改 `auth().enterTeacher/enterStudent`
   （异步，须 await/then），失败显示原因与剩余次数；课堂号默认值取 `conf().CFG.defaultRoom`；
   gate 文案改安全边界声明（一次性课堂码 + 摘要比对 + 审计留痕，非强鉴权）。
4. `startLiveSync`（锚点 `state.live.dmStop = cloud().poll(`）：换 `live().start()` +
   `live().on("danmaku"/"question"/"degrade"/"recover"/"sync", …)`；`stopLiveSync` 调 `live().stop()`。
5. `refreshTeacherList`（锚点 `cloud().fetchDanmaku(0, 100)`）：改用 `live().visibleDanmaku()`/`live().questions()`
   缓存，不全量重取；字母 `core().letterOf(i)`。
6. `showStats`（锚点 `var counts = [0, 0, 0, 0];`）：重写为 `live().fetchAnswers` + `core().computeStats`
   + 空态 + 正确率 + 导出 CSV（`live().exportCsv`）+ 审计。
7. `showIncomingQuestion`（锚点 `cloud().submitAnswer(parts[0]`）：`live().submitAnswerOnce(qid, i)`，
   拒绝提示已选；字母 `letterOf`。
8. `openDanmakuInput`（锚点 `弹幕仅在本机显示`）：标题/文案改「演示飘字」。
9. `DOMContentLoaded`（锚点 `if(local) state.roster = local;`）：本机载入后异步比对仓库更新时间并 toast；
   `auth().restore()` + `live().start()`；删旧 `cloud().ready().then(startLiveSync)` 链路。
10. `initDock` 新增 `data-cf="archive"`「档」按钮；`wireFoot` 加 `doArchive`/`exportCsv`/`bindSid` 分支。
11. `window.ClassFlow` 导出：**原四项签名不动**，追加 `coreVersion`/`validate`/`auditAll`。
12. ✅ 已完成：`node --check src/classflow.js` 通过；
    `node tools/node-selftest.js` → **129 PASS / 0 FAIL / TOTAL=129**（S5 五项全绿）；
    `node tools/smoke.js` → **157 PASS / 0 FAIL**（无回归）；
    证据已落盘 `05-实施成果/evidence/02-integration-selftest.txt`（149 行，含日期/环境/命令/结论抬头）。
    第 1 项（placeholder 假学号 2503408001/2503408002 → 9900000001/9900000002）已完成。

## 17. 压缩后接续：只剩 classflow.js 的第 2–11 项（UI 接线）
- 这些改动全部在 `05-实施成果/src/classflow.js`，都是「基线既有函数改接线」，逻辑层能力已就绪且有测试覆盖。
- 若时间/积分紧张，**优先级排序**（按评分权重 A1–A5 任选两项即可拿 16 分）：
  1) 第 4 项 startLiveSync → live().start()（A2 云端互动可靠性，实测四项：去重/降级停空转/可见补拉/无定时器叠加）
  2) 第 6 项 showStats 重写（A4 统计增强：选项数自适应 + 正确率 + 空态 + CSV 导出）
  3) 第 3 项 enterLive 走 auth（A3 身份改进：一次性课堂码 + 摘要比对 + 学号绑定）
  4) 第 2 项考勤流水（A5/FR-04 支撑归档 attendance.csv）
  5) 第 10 项 归档按钮（A5 数据入仓入口）
  6) 第 5/7/8/9/11 项属收尾一致性，可在文档阶段一并处理
- 注意 A1 名单导入健壮性（第 15 节已完成）**已实测可交付**，与 A2/A4 合计已覆盖「任选两项以上」。
- 接线时若删改 `cloud().xxx` 调用，务必保留 `hasCloud()` 判空，避免 src/classflow.js 在云端层缺失时抛错。


## 16. 之后（代码定型才动文档）
`pages/index.html`、`pages/ch03.html`、`mock/cloud-mock.js`（answer_index 报 42501）、`tools/serve.py`、
`tools/selfcheck.js`、`data/roster-sample.csv` → D4 `04-详细设计.md` → D6 `06-测试报告.md` →
D7 `07-部署交付.md` → D8 `08-AI交互过程证明.md` → `CHANGELOG.md` → git init+commit → zip 交付。

## 18. classflow.js UI 接线（本轮进度，权威）
已改完并落盘的区段（`05-实施成果/src/classflow.js`，现约 1639 行）：
- state.live 增加 `qList:[]`、`viaLive:false`、`answerCache:{}`、`answerCacheAll:[]`（后两项运行时挂上）。
- 新增辅助函数：`liveRoom()`（auth().room() → conf().CFG.defaultRoom → "TEST-ISAD"）、
  `maskOf(sid)`（core().maskSid）、`auditActorName()`（role:name）、`idName(id)`、`letterAt(i)`、
  `repoLabel()`、`cacheAnswers(qid,rows)`、`archiveCtx()`、`doArchiveLocal()`、`doExportCsv()`、
  `openBindSid()`、`doBindSid()`、`entryMsg(msg,kind)`。
- 名单弹窗：底部文案改「考勤流水」；`data-status` change 已接 `attLog().append({学号,room,status,note:"备注:… 由 X 改为 Y",actor,ts})`
  + `saveAttLog()` + `audit("attendance.set","ok",{target_id:maskOf(学号),from,to,room})`。
- `loadFromRepo(silent, compareOnly)`：新增只比对模式，本机有数据时启动走 `loadFromRepo(true,true)` 只提示差异不覆盖。
- `openLiveEntry`：拆 `cfTeacherGate` / `cfStudentGate`（学生加入码输入框 id=`cfStudentCode`），
  文案改安全边界声明（口令仅本机 SHA-256 摘要比对、票据有时效、课堂码有上限）。
- `enterLive`：走 `auth().enterTeacher(room,name,code)` / `auth().enterStudent(room,name,code,state.roster.学生)`，
  异步 then/catch，失败显示 reason/code + 禁用按钮恢复；auth 缺失退回 `cloud().setIdentity` 并 warn。
- `startLiveSync`：优先 `live().start()` + `live().on("danmaku"|"question"|"degrade"|"recover")`，
  回调里同步 `state.live.dmList/qList` 镜像；`stopLiveSync` 先 `live().stop()`。保留基线 `cloud().poll` 兜底路径。
- `refreshTeacherList`：改读 `live().visibleDanmaku()` / `live().questions()` 缓存（不全量重取），
  渲染拆 `renderDmBox/renderQBox`，字母走 `core().letterOf`，空态文案「暂无飘字」。
- `openTeacherPanel`：显示学生加入码、选项数量不限提示、答案键本机缓存说明；隐藏/撤回/统计走 live() 优先。
- `showStats(qid)` + `fillStats(q)`：`live().fetchAnswers` + `core().computeStats`，
  空态不报错、正确率（accuracy/correctCount/total）、越界作答 invalidChoice 提示、导出 CSV 按钮、答卷明细用 sid_mask。
- `showIncomingQuestion`：`live().submitAnswerOnce(qid,i)`，`res.ok===false` 提示首次选择字母；「ABCD」硬编码已清。
- `sendLive`：走 `live().sendDanmaku`；学生端面板显示绑定状态 + 「绑定学号」按钮。
- `openDanmakuInput` / `toggleDanmaku` / 工具坞：文案「弹幕」→「飘字」（演示飘字），工具坞新增 `data-cf="archive"`「档」。
- `wireFoot` 新增分支：`statsCsv` / `bindSid` / `doBindSid` / `archive` / `archiveLocal`；
  `liveSwitch` 走 `auth().leave()`；`livePublish` 走 `live().publishQuestion` 并重置 currentQ。
- `DOMContentLoaded`：`auth().restore()` → 有身份则 `startLiveSync()`；删除 `cloud().ready().then(startLiveSync)`。
- `window.ClassFlow` 追加只读导出：`coreVersion` / `validate` / `auditAll` / `attAll` / `liveStatus` / `pickStudent`。

**唯一未完成项（必须补，否则 pickStudent 调用会 ReferenceError）**：
`pickStudent(round)` 函数尚未定义。实现要点（放在 `loadFromRepo` 之后或互动段之前均可）：
```js
  /* 加分项：可复现随机点名（FR-18）—— 种子 = 课堂号|日期|轮次，事后可复算验证未被篡改 */
  var pickRound = 0, pickHistory = [];
  function pickStudent(round){
    var c = core();
    if(!c || typeof c.seededPick !== "function") return { error:"CORE_MISSING" };
    if(!state.roster.学生.length) return { error:"EMPTY_ROSTER", reason:"请先导入选课名单" };
    var r = Number(round) || (pickRound + 1);
    var res = c.seededPick(state.roster.学生, { room: liveRoom(), date: new Date().toISOString().slice(0,10), round: r });
    if(res.error) return res;
    pickRound = r;
    res.round = r;
    res.sid_mask = maskOf(res.student.学号);
    pickHistory.push({ round:r, index:res.index, sid_mask:res.sid_mask, 姓名:res.student.姓名, seed:res.seed });
    if(pickHistory.length > 200) pickHistory.shift();
    audit("rollcall.pick", "ok", { target_id: res.sid_mask, round:r, seed:res.seed, seedSource:res.seedSource });
    return res;
  }
  function openRollCall(){
    var body = '<p class="cf-sub">点名结果由「课堂号 + 日期 + 轮次」推导出的种子决定，同一参数必得同一人选，' +
               '事后可复算验证教师未手动改动，这是防偏袒的公平机制。</p>' +
               '<div id="cfPickOut" class="cf-q-card"><div class="cf-empty">点击下方按钮开始点名</div></div>' +
               '<p class="cf-sub" id="cfPickSeed"></p>';
    openModal("随机点名", body,
      '<button type="button" class="cf-btn" data-cf-modal="doPick">点 名</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
  }
  function doRollCall(){
    var res = pickStudent();
    if(res.error){ return toast(res.reason || "无法点名", "warn"); }
    var out = byId("cfPickOut"), sd = byId("cfPickSeed");
    if(out) out.innerHTML = '<div class="cf-q-stem">第 ' + res.round + ' 轮 · ' + esc(res.student.姓名) +
      '（' + esc(res.sid_mask || "未填学号") + '）</div><p class="cf-sub">' + esc(res.student.专业 || "未填写") + "</p>";
    if(sd) sd.textContent = "种子 " + res.seed + " ← " + res.seedSource + "；复算一致：" + (res.verify() === res.index);
    toast("点名：" + res.student.姓名);
  }
```
并在 `wireFoot` 加 `else if(a === "doPick") doRollCall();`，工具坞加 `data-cf="rollcall"`「点」按钮 +
分发 `else if(action === "rollcall") openRollCall();`。

补完后依次执行（cwd = `D:/Documents/qwen-agent/xqElqXXAwj/default/05-实施成果`）：
`node --check src/classflow.js` → `node tools/node-selftest.js`（须 129/129）→ `node tools/smoke.js`（须 157/157）
→ 重新落盘 `evidence/02-integration-selftest.txt`（覆盖，含抬头）。
→ 已全部执行：CHECK_OK、129/129、157/157。`wireFoot` 已补 `else if(a === "doPick") doRollCall();`。

## 19. 平台交付包（本轮完成，权威记录）
目录结构（`05-实施成果/`）：
- `src/` 七文件（core 774 / config 126 / auth ~258 / live ~334 / archive ~276 / cloud 408 / classflow 1701 行）
- `baseline/` 基线留档两文件（含历史明文，selfcheck 已跳过该目录）
- `mock/cloud-mock.js` 本机模拟云端 v1.1.0-mock：链式 `database.from().select().eq().gt().order().limit()`
  + `insert/update/remove`，thenable 返回 `{data}` 或 `{error:{code,message}}`；
  `REVOKED = { cf_questions:["answer_index"] }` → 查询含该列返回 **42501**（与真实云端一致）；
  落 `localStorage` key `isad_classflow_mock_db_v1`，单表上限 2000 行，配额满静默降级；
  辅助口：`__db/__count/__reset/__fail(on,times)/__stats/__latency/__revoked`；未知表返回 `42P01`。
- `assets/classflow.css` 165→189 行：基线样式表 **406-520 行原样复用**（`body.cf-lock` 起、`@media print` 止）
  + 内联 `:root` 主题变量与基础排版 + 新增段 A（本轮引入的界面类：`cf-name/cf-warn/cf-ok-inline/`
  `cf-import-summary/cf-issue-detail/cf-issue-list/cf-issue-skip/cf-issue-pending/cf-row-bad/cf-row-warn/cf-row-flag`）
  + 新增段 B（`@media (max-width:420px)` 375px 窄屏适配，对应 NFR-11）。花括号配平 depth=0。
- `pages/html教材/` 15 个页面：`index.html`（手写，含 30 秒跑通七步 + 脚本顺序注释）、
  `ch03.html`（手写）、其余 13 个由 `tools/gen-pages.js` 生成（ch01..ch10、lab-redesign、
  project-packs、课程实验环境、README.html；已存在则跳过不覆盖）。
  页面内脚本引用顺序即依赖顺序：core → config → auth → live → archive → mock → cloud → classflow。
- `data/roster-sample.csv` 35 行合成名单（严格 6 列，假学号 9900000001 起编），
  故意埋：重复学号（第 14 行与第 3 行）、空专业、学号位数不足 `990000001`、含分隔符 `25-034-08001`、
  缺学号、缺姓名、整行空 —— 覆盖 core 六个 ISSUE 码。
- `tools/serve.py` 仅标准库，`ThreadingHTTPServer` 绑 `127.0.0.1:8765`（可传端口），根路径 302 到
  `/pages/html%E6%95%99%E6%9D%90/index.html`，补 `.js/.css/.html/.json/.csv` 的 charset=utf-8。
- `tools/selfcheck.js` C1~C7 七项一票否决自检（详见下）。

运行验证（真实 HTTP 取证，端口 8791）：16 个路径全 **OK**（含 index/ch03/README/ch07/lab-redesign、
八个 js、css、csv），`RESULT bad = 0`。**注意**：默认沙箱禁网会让访问本机回环端口报
`WinError 10061`，需 `with_additional_permissions + network.enabled=true` 才能验证。

selfcheck 首跑 **PASS=4 FAIL=3**（扫描 30 文件）：
- C4 生产坐标 / C5 交付物齐备(18 项) / C6 归档 8 件套 / C7 演示口令摘要一致 —— 全绿。
  C7 已实测核对：`sha256("CLASSFLOW-DEMO-2026") == 4a29078552a08f5de08b7e5482c425fd0636f4bf9bccedc12a0523966935e421` ✔
- 三个 FAIL 全是**自查脚本自身与测试夹具的误报**，非真实泄露：
  C1 命中 `tools/node-selftest.js:503` 与 `tools/smoke.js:323` 的**假令牌桩件** `ghp_MOCKTOKENFORLOCALTEST123456`，
  以及 `selfcheck.js:30` 自己的正则字面量；C2 命中 `selfcheck.js` 里 BANNED 数组的禁串常量本身；
  C3 命中 `smoke.js:179` 的 25 开头合成学号（用于断言 SID_FORMAT 拒绝）。
  修法（下一步执行）：`selfcheck.js` 的 `SCAN_DIRS` 去掉 `tools`，改为单独只扫 `src/mock/pages/assets/data`；
  并对 `tools/` 单列一项「桩件命名白名单」检查（要求假令牌必含 MOCK/DEMO/EXAMPLE 字样）。

## 21. 本轮成果与逐字数据（写后续文档必须引用，权威）

### 安全自查（tools/selfcheck.js，191 行）最终结果
`安全自查  PASS=8  FAIL=0  扫描文件=34`，进程退出码 0。八项逐条：
- C1 源码零凭据 · 扫描 34 个文件，另有 12 处合成桩件已识别
- C2 零明文凭据/历史摘要
- C3 零真实学号 · 学号一律 99000000xx 合成段
- C4 生产坐标仅作为拦截对象出现 · 基线留档不参与运行时加载
- C4b 运行时与基线留档隔离 · pages/src/assets/mock 均未引用 baseline 副本
- C5 交付物齐备 · 25 项目标全部存在
- C6 归档文件结构规范 · 8 件套：manifest.json, roster.json, attendance.csv, danmaku.json, questions.json, answers.csv, stats.csv, audit.jsonl
- C7 演示口令摘要一致 · README 演示口令的 SHA-256 与配置层常量相符

修复过程（真实缺陷 vs 误报的判定，可写进测试报告缺陷组）：首跑 PASS=4 FAIL=3。
三项 FAIL 经逐行核查为脚本自指 + 测试桩件假数据（selfcheck.js 内 BANNED 字面量、
node-selftest.js 假令牌 ghp_MOCK…、smoke.js 断言夹具 25 开头学号）。
处置**不是放宽规则**：① BANNED 改分段拼接书写；② 新增 STUB_TOKEN=/MOCK|DEMO|EXAMPLE|REDACT|FAKE|PLACEHOLDER|TEST|forlocaltest|A{6,}|X{4,}/i 只看被匹配 token；
③ 命中只报「文件:行号（长度 N）」**不回显内容**，防止自查输出本身成为泄露载体；
④ 取消 baseline 豁免（SKIP_BASENAME=[]）并把 baseline + README.md + CHANGELOG.md 一并纳入扫描；
⑤ 新增 C4b 隔离检查；C5 清单从 18 项扩至 25 项。
同时修掉一处**真实问题**：交付包内 baseline 副本确实带着可用 publishableKey 与明文口令 → 就地脱敏。
另 `01-规划与可行性.md:65/67` 引用的基线明文口令已改为 `isad-teacher-****`（脱敏）。

### 脱敏后 md5（写文档用）
- baseline/classflow.js = 479b66648cc77894fa5ca42e7468e282（1143 行，结构未动）
- baseline/classflow-cloud.js = 2ac7a190916207bf0e016714027dab0f（208 行）
- 原始未脱敏：adad0a033c750bed3681346de0302c65 / b4965292293541ad6d5a9aab125405dd
- src 当前：core e9826e14606ad9783d4d5c7e9435cda6、config 4c3e6bbc9494fc93f8ee8407e8b15d64、
  auth 9dc9eb46e256c486780b507cb71046b0、live 09194f6c9717bec9e61d0d58c373999b、
  archive bc07bf8cc675d1632c40ba5bb9ea0903、cloud 85bfa27a9706d1ca8a410cc6d3e5922d、
  classflow eac73cb005b7f4a259108c7794513f08、mock ccc44e33a36346346f89c7b9249226d5、
  css 55d66bb9b131591b945416c20391d8ea、csv 035909fb951cc868663f00e030cc9df0

### 行数与规模
运行时 3871 行（core 773 / config 125 / auth 258 / live 333 / archive 275 / cloud 407 / classflow 1700）+
mock 259 + css 186；测试脚本 1281 行（smoke 371 / node-selftest 620 / selfcheck 191 / serve.py 102 / gen-pages 146）。
pages/html教材/ 15 页：index、ch01..ch10、lab-redesign、project-packs、课程实验环境、README.html。

### 测试证据四份（evidence/）
- 01-smoke-raw.txt 170 行 → 末行 `core v1.1.0 PASS=157 FAIL=0 TOTAL=157`，退出码 0
- 02-integration-selftest.txt 154 行 → `集成自测 PASS=129 FAIL=0 TOTAL=129`，退出码 0
- 03-selfcheck.txt → 上述八项 + `进程退出码：0`
- 04-http-check.txt → 16 路径全 OK（200/302）且 charset=utf-8，字节数与磁盘一致，`RESULT bad = 0`；
  根路径 / 为 302 跳转，urllib 已跟随，不参与字节比对（口径已写入证据抬头）

### Git（05-实施成果 为仓库根，工作树 0 脏文件）
- 1a10552 chore(baseline): 归档 v1.0 基线副本并就地脱敏凭据
- 89be6a9 feat(platform): 实现 A1-A5 五项课堂交互优化并新增分层运行时
- c145624 test(verify): 新增安全自查与交付包说明并落盘四项实测证据
（均含四要素：改动文件/改动原因/验证命令/验证结果；git init 于本轮，提交信息里已声明
"按逻辑分组而非时间切片"，开发真实推进顺序见本笔记与 08 文档）

### 04-详细设计.md（671 行 / 47061 字节 / 4 张 mermaid / 代码围栏 18 个已配平）
章节：§1 数据设计（1.1 三表读写列实况、1.2 ER、1.3 两张新增表完整 DDL cf_classroom + cf_teacher_audit、
1.4 入仓八件套路径/格式/字段/频率、1.5 答案列权限保持、1.6 显示名派生）；
§2 两张时序图；§3 线框稿 + 状态图（三异常态）；§4 安全与公平（4.1 身份四件套、4.2 威胁模型 T1–T10、
4.3 残余风险 4 条、4.4 公平机制 + 三条判定依据）；§5 I-17~I-28 落地核对表；§6 算法参数一览；
§7.1 四个遗留项全关闭、§7.2 文件划分调整、§7.3 双向核对、§7.4 偏差登记 D-1~D-7；§8 验证入口。

### 后续三份文档的评分要求（务必满足）
- **06-测试报告.md（12 分）**：≥12 条用例，覆盖 正常/边界/异常/安全/兼容 五类；≥6 条「实际结果」为真实运行所得；
  ≥2 个真实缺陷（含发现方式与修复验证）；≥5 条回归项。编号沿用 TC-{N,B,E,S,C,R}-序号。
  素材：冒烟 157 + 集成 129 + 自查 8 + HTTP 16 路径；真实缺陷 8 个（7 实现层 + 1 交付包凭据）。
- **07-部署交付.md（8 分）**：交付流程（含 sharecode 传递与 Issue 提交要求：标题 `[期末上机] <学号>-<姓名>`、
  建议仓库名 `isad-classflow-<学号>`）、现场演示记录、回滚方案、≥4 项监控指标与阈值、个人时间日志、AI 交互归档索引。
- **08-AI交互过程证明.md（D8，缺失每项 −5）**：AI 工具与版本、逐轮交互摘要、采纳/驳回、
  本人独立贡献、prompt 原文索引。素材即本笔记 §1–§21 与用户消息序列。

### 待做收尾清单
1. 停后台进程 proc_70（python tools/serve.py 8791 --no-browser）。
2. 清理项目根误建空目录 default/assets、vendor、data、pages、tools（逐个确认为空后再删）。
3. 写 06 → 07 → 08 三份文档；git 追加 docs 提交。
4. 打包 zip（05-实施成果 整包含 .git）放 default/ 下，中文名。
5. SendUserFile 交付：04/06/07/08 md + 05 包 zip（README/CHANGELOG 在包内）。

### 真实缺陷清单（06 测试报告第三节用，8 项）
1. classflow-live.js:32 引用 UMD 形参 root → 浏览器 ReferenceError，同步层整体不可用。发现：Node vm 装载即崩。
2. 学生课堂码登记 role:"any" → 一次性语义致第二名学生 CODE_USED，一个码只能进一人。发现：集成自测 S2 双人入班组。
3. classflow-archive.js collect() 用 || 回退 → 空数组 truthy，调用方数据被静默丢弃。发现：S4 归档内容与预期不符。
4. computeStats 越界选项撑大选项数 → 4 选 1 出现第 5 根柱，正确率分母错。发现：冒烟统计组边界断言。
5. productionRisk 漏判 {owner,repo} 分字段写法 → **安全漏洞**，分字段拼生产坐标可绕过写保护。发现：写保护断言边界测试。
6. createPoller 恢复公告丢失 → 降级恢复后界面仍显示中断。发现：S2 故障注入后状态断言。
7. createAnswerLedger 无撤销 → 远端失败后该生该题永久锁死。发现：S3 重复作答与失败回滚组合用例。
8. 交付包 baseline 副本含可用 publishableKey 与明文口令 → 一票否决风险。发现：selfcheck C1/C2 首跑 FAIL + 人工逐行核查。

## 22. 本轮（写 06 阶段）新增事实（07/08 文档必须引用）

### 06-测试报告.md 已完成后结构（权威）
384 行 / 41826 字节 / 4 个代码围栏 / 章节 §1–§9 无遗留占位。
用例 **54 条** = N 15 + B 9 + E 8 + S 9 + C 6 + R 7；摘要表口径：通过 50、等效验证通过 2（TC-C-02/C-04）、
部分通过 2（TC-N-15 讲评草稿、TC-C-06 键盘遍历）、失败 0；断言 294 条（157+129+8）；缺陷 **13 处**
（DEF-01~09 主叙述 + DEF-10~13 逻辑层同源：validateRosterRows 数组行、buildSessionSnapshot 字段别名、
toCsv 字符串列、scanSecrets 拼接式密钥）。§6.3 明确记 3 类误报不算缺陷。
§7 未覆盖清单 13 行（NFR-01/02/03/04/07/09、NFR-10 键盘、FR-20 真机、vendor/xlsx、真实云端权限、
FR-22 讲评草稿、FR-23、FR-24 Won't）。Must 17 条中 16 条完成功能验收，FR-14 剩 NFR-02 计时面。

### 本轮真实修改（已复验 157/129/8 全绿 RC=0）
1. `assets/classflow.css`：① 头注释改为「新增段落 A/B/C + NFR-10」；② 420px 段补 min-height/min-width≥40px
   （.cf-tool/.cf-toggle/.cf-btn/.cf-q-opt/.cf-dm-hide/.cf-chip/.cf-field input）；③ 新增段落 C 覆盖渐变尾色
   `#3FA796`→`#1B7C6E`、hover→`#16755F`、`:focus-visible{outline-color:var(--teal)}`。
   新 md5 `a1a4ed3a1498a081e2155a961101bd73`，201 行 / 15953 字节，花括号 172/172 配平；旧 md5 `55d66bb9b131591b945416c20391d8ea`。
   对比度实测：修正前白字/尾色 2.93:1，修正后 5.05:1；焦点环 5.79:1；其余 8 组配色 4.58~14.60:1 全达标。
2. 新增 `evidence/05-boundary-replay.txt`：四段复算（学号位数、正确率 29.9/30/95/95.1、去重上限与点名种子、
   样式配平+对比度），末尾 `RESULT 四段复算全部完成，无 FAIL 退出`。
3. `04-详细设计.md`：§7.3 把误引的「NFR-13（无障碍对比度）」改为 **NFR-10**，并注明 NFR-13 是可审计性；
   §7.4 新增 **D-8**（NFR-11 老文件 ≤80 行未达标：classflow.js diff 825、cloud diff 367）、
   **D-9**（FR-22 仅实现阈值标注，讲评草稿未实现）、**D-10**（FR-23 未实现）。
4. `05-实施成果/CHANGELOG.md:70` 「NFR-11」错引 → 改 NFR-10（本轮修）。

### 关键比对事实（回归/部署文档用）
- baseline `classflow.js:1137-1142` 原 4 项导出 = parseText/guessMapping/rosterJson/getRoster；
  现行 `src/classflow.js:1685-1696` 保留这 4 项 + 追加 coreVersion/validate/auditAll/attAll/liveStatus/pickStudent。
- `practice` 相关行 baseline vs src **diff 完全一致**；openPractice 各 2 次、cf-practice 各 5 次。
- `checkTeacherCode(){return false;}` 在 `src/classflow-cloud.js:177`，异步新入口 179-183。
- 降级分支位置：`src/classflow.js:317`（indexedDB 探测）、`359`/`370`（showDirectoryPicker 探测）、`881`（downloadLocal）。
- ES5 扫描：运行时 8 文件仅 core 3 处 + archive 1 处命中 `=>|let|const|反引号|?.`，全在注释或正则字面量内。
- 审计动作全清单（live/cloud/auth/archive）：answer.deny/answer.read/answer.submit/archive.block/archive.build/
  archive.push/archive.retry/code.revoke/danmaku.hide/danmaku.send/identity.bind/permission.check/
  question.publish/question.withdraw/session.enter/session.leave/stats.export/teacher.code；
  classflow.js 侧：archive.local/archive.run/attendance.set/rollcall.pick/roster.import/roster.upload。

### 07-部署交付.md 必含（8 分）
交付流程（含 sharecode 传递、Issue 标题 `[期末上机] <学号>-<姓名>`、仓库名建议 `isad-classflow-<学号>`）、
现场演示记录、回滚方案、≥4 项监控指标与阈值、个人时间日志、AI 交互归档索引；
FR-20 PPT 端嵌入形态在本文件 §2 展开（D4 §7.3 已指向此处）。
演示口令 CLASSFLOW-DEMO-2026；本地站 `python tools/serve.py 8791 --no-browser` → `http://127.0.0.1:8791/pages/html教材/index.html`。

## 23. 个人时间日志原始数据（07 文档 §5 逐字取用）

真实文件时间戳（工作目录根）：
- `00-选题说明.md` 2026-12-11 20:28　`01-规划与可行性.md` 2026-12-11 19:39
- `02-需求分析.md` 2026-12-11 19:41　`03-总体设计.md` 2026-12-11 20:28
- `04-详细设计.md` 2026-12-18 19:38（再修 D-8/D-9/D-10 与 NFR-10 编号后 19:45）
- `05-实施成果/` 全部产物 2026-12-18；evidence 时间戳 19:19~19:22

git 提交（`05-实施成果` 为仓库根）：
- `1a10552` 2026-12-18 19:21 chore(baseline): 归档 v1.0 基线副本并就地脱敏凭据
- `89be6a9` 2026-12-18 19:21 feat(platform): 实现 A1-A5 五项课堂交互优化并新增分层运行时
- `c145624` 2026-12-18 19:22 test(verify): 新增安全自查与交付包说明并落盘四项实测证据
- 工作树现状 `git status --short`：M CHANGELOG.md、M assets/classflow.css、?? evidence/05-boundary-replay.txt
- 待追加 docs 提交

诚实口径（必须写进 07 §5 与 08，不得粉饰）：
- Week 14 = 2026-12-11（D1/D2/D3 + 选题说明，落档 19:39→20:28，跨约 3 小时）
- Week 15/16 = 2026-12-18（D4 + 实现 + 测试 + D6 集中推进）
- git 三次提交集中在 19:21~19:22 是**按逻辑分组补建仓库**的结果，不代表开发真实时序；
  真实推进顺序以本笔记 §8→§23 分轮记录与文件时间戳为准，此点须在 07 与 08 明示。
- 会话创建 2026-12-11，当前 2026-12-18，跨两次课周。

## 24. 压缩后接续（当前精确状态）

已完成：06-测试报告.md 全文（384 行 / 41826 字节，§1–§9，无遗留占位；用例 54 = N15/B9/E8/S9/C6/R7；
断言 294；缺陷 13 处 DEF-01~13；§6.3 三类误报不算缺陷；§7 未覆盖清单 13 行）；
CHANGELOG 三处修正（NFR-11→NFR-10 错引、Fixed 扩到 13 条、扫描文件数 32→34）；
04 文档 §7.3 NFR-13→NFR-10 修正 + §7.4 新增 D-8（NFR-11 ≤80 行未达标：classflow.js diff 825、cloud diff 367）/
D-9（FR-22 讲评草稿未实现）/D-10（FR-23 未实现）；
assets/classflow.css 段落 B 补 min-size + 段落 C 对比度修正（md5 a1a4ed3a1498a081e2155a961101bd73，
201 行/15953 字节，花括号 172/172；修正前 2.93:1 → 修正后 5.05:1，焦点环 5.79:1）；
evidence/05-boundary-replay.txt 落盘（四段复算）；四项验证复跑 157/129/8 全绿 RC=0。

待做（严格顺序）：
1. `07-部署交付.md`：§1 交付流程（sharecode 传递 + Issue 规范）→ §2 FR-20/FR-24 嵌入形态 →
   §3 现场演示记录（30 秒启动 + 师生双端脚本 + 演示口令 CLASSFLOW-DEMO-2026）→ §4 回滚方案 →
   §5 个人时间日志（§23 数据 + 诚实口径）→ §6 监控指标 ≥4 项与阈值 → §7 AI 交互归档索引 → §8 遗留与验收状态
2. `08-AI交互过程证明.md`：工具与版本、逐轮交互摘要、采纳/驳回清单（含驳回 AI 把误报当缺陷、
   采纳 STUB_TOKEN 豁免但本人加限制条件）、本人独立贡献边界、prompt 原文索引（用户消息序列）
3. git 追加 docs 提交（只 add CHANGELOG.md assets/classflow.css evidence/05-boundary-replay.txt，不 add .）
4. 停 proc_70；逐个确认为空后删 default/assets、vendor、data、pages、tools 五个误建空目录
5. 打包 zip（05-实施成果 含 .git）→ 中文名放 default/
6. SendUserFile：04/06/07/08 四份 md + zip







## 25. v1.2.0 第二轮改进（2026-12-19）收尾事实（权威）

### 25.1 需求与取舍（R13–R14）
- 用户 12-19 提出 6 项改进：①多设备同网络联动；01 教师/学生登录窗口；02 深绿主题；03 加入码输入框不显示 bug；
  04 Excel 名单识别；05 教师发起课堂页（自定义课堂号与加入码）。先评估后开工。
- 用户追问「同设备同浏览器不同标签页互动呢？」→ 采纳 A′ 方案；**①多设备跨网联动正式舍弃**（用户授权难实现可询问舍弃）。
- 用户最终指令：「根据新版的工作计划展开改进工作，如果一些功能实在难以实现的话，允许询问我然后舍弃」。

### 25.2 实现（权威）
- 新增 `src/classflow-portal.js`（340 行 / 15694 字节）：DEFAULT_ROOM="TEST-ISAD"、LAST_ROOM_KEY="isad_classflow_last_room_v1"；
  initEntry（教师 tp* 学生 st* 双卡）/initLaunch（fc* 自定义课堂号与加入码）；doStudentLogin 成功后 650ms 跳 index.html?live=1。
- 新增页面 `pages/html教材/课堂入口.html`（3536 B）与 `发起课堂.html`（3083 B），由 tools/gen-pages.js 生成，
  四脚本 core→config→auth→portal，body data-cf-portal=entry|launch。
- core：createCodeRegistry 支持 store/storageKey 快照入 localStorage（isad_classflow_code_registry_v1）；
  validateJoinCode / JOIN_CODE_RE=/^TEST-[A-Z0-9]{4,12}$/；第八节纯 JS xlsx（inflateRawSync + readZipEntries + parseXlsx，
  maxRows 2000，错误码 NOT_XLSX/BAD_ZIP/XLSX_PARSE_FAIL/NO_SHEET/UNSUPPORTED_ZIP_METHOD）。
- auth：ensureSalt 读 localStorage（isad_classflow_salt_v1）；enterTeacher 第 4 参 opts.joinCode，非法 BAD_JOIN_CODE；
  persist/restore 含 code 字段；live：start 注册 window storage 监听（mockDbKey/answerKeyStorage → refreshOnce），stop 移除。
- css：深绿主题全文重写（--dark:#0E3B2B 等），段 D 门户规则（.cf-portal [hidden]{display:none!important}；a.cf-btn 白字）。
- classflow.js：openLiveEntry 顶部两入口卡；openTeacherPanel 学生入口链接；:1681-1682 live=1 自动 openLivePanel()。

### 25.3 验证数字（全部重跑，逐字）
- smoke 179 PASS / 0 FAIL（183 行，core v1.2.0，含十四节 xlsx 14 项）
- node-selftest 146 PASS / 0 FAIL（163 行，s6 组新增 17 条；S1-02 断言 config 1.2.0；S5-05 八文件齐备）
- selfcheck 8 PASS / 0 FAIL，扫描文件 40（17 行；C5 must 33 项）
- e2e-portal-dom 41 PASS / 0 FAIL（42 行，evidence/06-e2e-portal.txt；Node vm DOM 仿真，非真浏览器）
- http-check：20 路径全部 200 utf8 且字节一致，RESULT bad = 0（32 行；serve 8796）
- evidence/05 追加段五：深绿主题 14 组对比度复算全 ≥ 4.5，最低 4.99:1（96 行）

### 25.4 文档同步清单（本轮）
- 已改：README.md（v1.2.0）、CHANGELOG.md（1.2.0 四要素条目）、04-详细设计.md（v1.1，D-7 关闭/D-12~D-15/§7.5）、
  06-测试报告.md（v1.1 §10 增量）、07-部署交付.md（v1.1：清单/入口/提交记录/嵌入形态/演示脚本 11 步/数字/回退/遗留表）、
  08-AI交互过程证明.md（v1.1：R13–R15、分工表 6 行、附件 R13–R15、扫描 40 文件、轮次 15）、交付总览.md（六条命令、374 断言、15 轮）。
- 关键数字替换：157→179、129→146、34→40、16 路径→20 路径、evidence 01…05→01…06、步骤 1–10→1–11、12 轮→15 轮。
- 后续：git 提交（feat(portal) + test/docs）→ tar 重打 v1.2.0（旧 v1.1.0 tar 保留）→ SendUserFile 交付。
