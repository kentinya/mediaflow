# Task 66.4 · 自动化任务的移除与运行一次

```text
Task ID: 66.4
Task Type: SLICE
Parent Slice: 66
Status: FIX REQUIRED
Task Base: d2bb87c8ce811877feadded56f090abd462392a6
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

依据已提交的 [Slice 66](SLICE.md) Outcome 4、Outcome 5 中余下的两类提交，
对应 AC-01～04、V2-AUTO-002/010/011/015、V2-AUTH-005/010/011。现行行为见
[自动化旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)与
[执行合同](docs/architecture.md#automation-and-unattended-execution)。前序 Task 66.3 的 PASS 见 `d2bb87c8:TASK.md`。

## 目标与代码现状

管理员从侧栏进入「自动化 → 任务列表」。「移除」先核对影响，再确认移除；结果回到清单，历史记录还在。
「运行一次」先核对已保存的任务、来源和上限，再确认；「已受理」只表示创建了执行任务，实际结果到「执行记录」核对。
取消不提交。拒绝时从清单按当前状态重新选择；超时先查看实际页面。

两个入口已有权限读取、确认卡及原请求身份。当前仍用 `awaitAutomationReceipt`：约一秒后尝试核对、两秒后以待核对结束；
`AutomationListPage` 挂载时还读取旧请求。移除收到明确拒绝目前留在卡内，清单读回从退场回调发起。这四处是本 Task 的改动起点。

## 开发指导

1. **沿现有入口绑定确认内容。** `AutomationRemovalDialog` 沿用移除影响和操作权限读取，以同一已发布版本确认精确对象、真实引用和权限。
   对照固定稿的移除前置读取失败：需要的证据不可用时不发 DELETE，按发生阶段交接结果，不新增重复读。
   `AutomationRunOnceConfirmDialog` 沿用当前保存的定义、资源库和来源范围，展示 `min(配置上限, 100)`，取消先获焦。
   命令沿用该卡所见版本；没有确认不提交，卡打开后不把其他版本悄悄换进请求。
2. **接共享提交节奏。** 在移除确认和 `AutomationListPage.confirmRunOnce` 接入 `shared/ui/command-submission.ts`
   及已有按钮反馈、弹卡退场。最终点击立即锁定输入并记录原请求；记录或必要前置读取失败时不写，按稿交接。
   前 0.5 秒不显示进度，慢时只在主按钮显示「正在移除／正在提交」，至少显示 2 秒。按钮和卡片尺寸保持；
   请求、业务结论及必要的清单读回不等动画，按稿交接显示、退场、行变化及回焦。不改变已验收的保存节奏。
3. **在窗口内核对原请求。** 复用原 DELETE、定义绑定的 `run-once` POST 与现有只读核对。
   移除匹配操作者、动作、目标、所见 Active 和请求 ID，历史移除与当前对象状态分开；
   运行一次匹配本次操作者、目标和受理请求，沿用已准入 Task 的版本与范围。
   明确拒绝使用现有服务分类；丢失拒绝回包时，只采用能归属本次请求的明确拒绝证据。
   如现有命令证据缺项，仅在既有命令或审计链路补所需分类，保持 API 兼容；对象消失、未查到记录、同一任务的其他运行不算证据。
   八秒仍未知就收卡，右上角只显示「操作超时，请以实际页面为准」，结束原请求核对和占用，不取消已发出的写。
   删除这两类旧请求的挂载核对和待核对占用；刷新只读当前清单，迟到结果不接管后续操作或执行记录页签。
4. **按稿交接结果与权限。** 移除成功从当前清单确认行变化，保留滚动，焦点回到可用控件；明确拒绝收卡并说明原因，
   另一页先移除只说明本次没有移除。运行一次受理只提示「已受理」，不加链接、不改计划；
   换版、缺失、队列已满、来源范围无效和服务未受理，按服务实际阶段反馈。提交收到明确 401 复用正式登录，
   回任务清单由用户重选，不自动开卡或重发；403 按权限拒绝，换账号不承接前一账号的结果。
   固定稿以 [Slice 合同](SLICE.md) 指定的 `#preview` 为准；已有文案逐字用原稿，只有真实冲突或缺失才补最短准确表述并记录场景。

## 验收

| 从真实入口操作 | 可观察结果 |
|---|---|
| 打开移除确认后取消；再确认移除一个已启用任务 | 打开和取消均零 DELETE。成功仅一次 DELETE、一次相应发布；后续定时意图撤销，已完成文件效果、历史、审计及原已准入任务的固定版本不变。读回真实清单，保留位置并回焦。 |
| 移除前置读取不可用、引用或权限不允许；两页确认同一对象，其中一页先移除 | 前置证据不足时零 DELETE；已发出的明确拒绝收卡说明原因。同一基线只成功发布一次，失败页不借另一页的移除报成功；清单状态与本次结果分开。 |
| 从停用任务点「运行一次」，先取消，再重新确认；另试换版／缺失、队列满、来源范围无效和服务未受理 | 确认前零 POST，取消先获焦。正常只受理一项有固定版本和范围的 Task，不启用、不推进定时计划。「已受理」与执行记录的流程、文件结果分开；范围不完整或超限不执行前 N 项。 |
| 两入口分别快返、慢返、连点、丢成功或拒绝回包、一直无结果；超时后刷新再从清单明确操作 | 核对 0.5／2／8 秒、请求数、必要读回时点、卡片和按钮尺寸、退场和回焦。窗内只认本请求证据；窗外零旧核对、零原操作重发，迟到结果不覆盖新结论。清单读回失败只重读清单。 |
| 两入口分别遇到 401、403；重新登录和切换账号 | 401 经正式登录回清单重新选择；403 不跳登录。登录、回跳、换账号均零重发，不显示上一账号结果。 |

## 测试与交付

**Developer：** 后端运行 `.venv/bin/python -m unittest tests.test_v2_automation_lifecycle tests.test_v2_automation_run_once`，
核对移除发布和审计、请求归属、允许和拒绝的受理、固定版本、范围与队列边界。
在 `web/` 运行
`npm run test -- run AutomationListRemoval.test.tsx AutomationListRunOnce.test.tsx automation-run-once-session.test.ts automation-receipt.test.ts AutomationSuccessToast.test.tsx`，
核对确认、反馈和会话归属，再跑 `npm run typecheck`、`npm run build`。
在现有 `automation-lifecycle.python.spec.ts` 更新旧的移除刷新核对断言，新增两入口的关键旅程，
并给本轮新增或修改用例加 `[Task66.4]`；跑
`npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]4'`。
只控制真实已发出的请求或回包；交接提交 SHA、命令、实测耗时和结果。

**B：** 独立审查完整 Task Base..候选。用生产资产和隔离 Python／SQLite，从正式管理员登录和侧栏进入；
同浏览器、数据及状态对照固定稿：明暗主题、桌面、390×520、1482×460、键盘和减动效，保存逐态截图、逐字对照和连续帧。
核对原请求、Active／审计、实际 Scheduler／Worker 与 Local 夹具、Task 和执行记录。
跑两份原生自动化 spec 及 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)，复用同一次全量里的定向结果。
各轮测试墙钟低于该轮总耗时的 50%，记录实际用时，证据放 Git common dir 的 `validation-evidence/<候选 SHA>/`。
通过后复评全部 Slice Outcomes；都满足才整理 Closure Packet 交 A。

**不在范围：** 重做已验收的清单、开卡、表单保存、执行记录；改权限模型、队列、Scheduler／Worker 行为、数据结构或迁移；
改离线稿、引入批量操作或生产部署。

## Developer 交付 — READY FOR B REVIEW（移除与运行一次的提交节奏）

- 源码候选 `710acf0b3e22ce3fdf3a5dd35def51dc472b5f12`（`7ef3bafc` 主体 + `710acf0b` 截止读取中止），
  Task Base `d2bb87c8ce811877feadded56f090abd462392a6`，仅本地提交，未推送、未发布。
  `AGENTS.md` 的既有改动保持未暂存，未进入提交。
- **移除。** 确认卡继续只使用开启时读到的同一发布版本、真实引用和操作权限；删除旧 pending
  会话与挂载核对，清单和卡片不再被旧请求占用。确认后立即锁定并按共享节奏在 0.5 秒后把
  「确认移除」切换为「正在移除」，至少显示 2 秒；请求、业务结果和清单读回不等待动画。
  丢回执时只按本次 requestId 读取原请求：已发布证据收卡提示实际结果；同一请求的明确拒绝
  （新增在既有配置审计链路，`removal-intent` 返回 `rejection`）收卡提示具体原因；8 秒仍未知
  收卡并只提示「操作超时，请以实际页面为准」，清除本次占用，不重发、不取消已发出的 DELETE。
  401 进入正式登录并在回任务清单后重选；403 留在卡内说明未提交。刷新只读当前清单。
- **运行一次。** 确认卡展示已保存任务、资源库、来源范围和 `min(配置上限, 100)`，取消先获焦。
  确认后仅提交一次固定版本/范围的 POST；共享节奏在 0.5 秒后把「确认运行」切换为「正在提交」，
  至少 2 秒；受理只提示「已受理」，不改计划、不启用、不加链接。明确拒绝按现有分类说明；
  401 进入正式登录并从清单重选；403 不跳登录。8 秒仍未知只提示超时，并中止本次核对读取；
  刷新不再读取或重放旧请求。丢回执的拒绝若没有可归属证据，仍按未知超时处理，不猜测。
- **验证。** 后端 `.venv/bin/python -m unittest tests.test_v2_automation_lifecycle
  tests.test_v2_automation_run_once`：100 tests OK，37.1s。Web 定向
  `npm run test -- run AutomationListRemoval.test.tsx AutomationListRunOnce.test.tsx
  automation-run-once-session.test.ts automation-receipt.test.ts AutomationSuccessToast.test.tsx
  automation-lifecycle.test.ts`：69 tests passed，12.4s。`npm run typecheck`、`lint`、
  `format:check`、`build` 通过。E2E
  `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]4'`：
  5 passed，34.0s；最终候选上重跑通过。Ruff、`compileall`、治理和 `git diff --check` 通过。
  本轮约 29 分钟，测试命令墙钟约 6 分钟，低于 30%。
- **剩余风险。** 完整 Python/Web 回归、打包/安全门禁、明暗主题与桌面/窄窗/矮窗逐态视觉、
  连续帧和 401/403 的真实浏览器矩阵仍由 B 在候选上执行；产品旅程文档待 A 最终同步。

## B 复核 · FIX REQUIRED · 2026-12-13

完整复核区间为 `d2bb87c8ce811877feadded56f090abd462392a6..5bebd8e50f57c23e71b9b33f713bf5a319fb8ca2`。
生产资产来自 `710acf0b3e22ce3fdf3a5dd35def51dc472b5f12`，其后仅更新 Task 交接。

1. **P1 · 确认后的清单读回等了动效（Outcome 5、AC-02）。** 管理员登录后从侧栏进入「自动化」，
   对已保存的任务确认移除或确认运行。进度按钮出现后放行这一次真实请求，移除收到 200 后 **1842 ms**
   才开始读回清单，运行一次收到 202 后 **1858 ms** 才开始读回。两次各只提交一次，最终显示对应结果。
   修正时复用共享提交的首次确认回调，在原回执或匹配证据确定结果时启动一次当前清单读取。
   卡片保持规定的按钮进度时长，清单仍按稿在移除卡退场后呈现变化，并将焦点交给可用入口。
   在现有两个慢回执浏览器用例断言读回在反馈交接之前发出，再核对一次提交、结果文案和退场。
2. **P1 · 另一页先移除时提示错了（Outcome 4、AC-03）。** 在两页为同一任务打开移除卡，
   第一页确认并移除后，第二页再确认。隔离服务对第二页返回 409。丢掉第二页的回包后，
   页面查到本次拒绝并收卡，仍显示「未移除：配置已更新。请刷新清单后重新确认。」，清单上还有旧任务行。
   当服务能确认对象已不存在时，在既有拒绝和审计中使用对象已移除的分类，让直接回包和原请求核对都显示
   「未移除：对象已被其他操作移除。请刷新清单后重新选择。」。保留对象仍在时的换版提示。
   补同一旅程的正常回包和丢回包断言，核对两页只有一次发布，第二页按提示刷新后只读当前清单。

生产构建、治理及区间差异检查通过。Chromium 使用真实 Python API 和隔离 SQLite，三条复现命中上述阻塞。
首轮脚本把侧栏可访问名称写成了显示文字，定位超时保留在日志内。改用实际名称后完成复现。
计入首轮定位超时，本轮测试墙钟约 79 秒，低于复核耗时的 50%。日志和 trace 位于
`.git/validation-evidence/5bebd8e50f57c23e71b9b33f713bf5a319fb8ca2/b-task66.4/`。
修复后 Developer 运行上述受影响断言和本 Task 定向测试，B 在新候选上继续 T4 和原生视觉验收。

Slice 66 复评沿用 Task 66.1 对清单与执行记录（Outcome 1）的验收、Task 66.1／66.2 对五类开卡和表单内浏览
（Outcome 2）的验收，以及 Task 66.3 对三种保存（Outcome 3 和 Outcome 5 中保存部分）的验收。
Outcome 4 和 Outcome 5 中的移除／运行一次仍有上述缺口。Slice 保持 ACTIVE，继续 Task 66.4。

## Developer 修正 — READY FOR B REVIEW（确认后读回时点、对象已移除分类）

- 源码候选 `7f827c8c032ce4bf538ec5ce773f015213db85c9`，修正区间 `5bebd8e5..7f827c8c`，Task Base 不变。
  仅本地提交，未推送、未发布；`AGENTS.md` 的既有改动仍未暂存。
- **P1 读回时点。** `startAutomationLifecycleSubmission` 新增首次成功确认回调：直接回执成功或匹配证据证明
  提交成功时立即启动一次当前清单读取，不再等按钮至少 2 秒的进度和卡片退场。移除在确认时冻结当前可读清单，
  保持卡片/按钮尺寸和进度；清单读回可提前完成，行变化、行位移和焦点仍在卡片退场后呈现。运行一次在回执或
  证据确认受理时启动同一次读回，卡片退场和「已受理」提示不等待读回。
- **P1 对象已移除分类。** 删除的陈旧栅栏若确认目标已不在当前 Active，既有拒绝审计和直接回包都使用
  `automation_definition_not_found`（404）；移除卡和丢失回包核对都显示
  「未移除：对象已被其他操作移除。请刷新清单后重新选择。」。目标仍存在时保留「配置已更新」的 409 提示。
  补了同任务两页的正常回包和丢回包用例：两页各确认一次，仅第一页发布成功；第二页不借另一页报成功，
  刷新后只读当前清单。
- **验证。** 后端 `.venv/bin/python -m unittest tests.test_v2_automation_lifecycle
  tests.test_v2_automation_run_once`：100 tests OK，40.5s。Web 定向 6 个文件：71 tests passed，11.7s。
  `typecheck`、`lint`、`format:check`、`build` 通过。E2E
  `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]4'`：
  6 passed，36.6s；慢回执用例断言清单读回在反馈交接前发出。Ruff、`compileall`、治理和
  `git diff --check` 通过。本轮修正约 12 分钟，测试命令墙钟约 3 分钟，低于 30%。
- **剩余风险。** 完整 T4、明暗主题/桌面/390×520/1482×460/减动效逐态截图与连续帧、打包和安全门禁
  仍由 B 在候选上执行；产品旅程文档待 A 最终同步。

## B 复核 · 移除后回焦 · 2026-12-13

**FIX REQUIRED。** 复核 `d2bb87c8..b68a1d29`，生产源码候选 `caa1f0ff`。上轮迟到回执修复通过：
移除和运行一次各提交一次，超时后的成功回执不启动清单读回；刷新只读当前状态。

**P1（Outcome 4，AC-01／02）** 管理员在「自动化 → 任务列表」移除一条任务。成功提示出现，清单也已更新，
但焦点没有回到剩余任务的操作按钮。原生用例「the removal return lands on a rendered list control」在本候选失败，
同一用例在 Task Base 的等价可执行版本 `7d3517e2` 上有 B 通过记录。

**开发指导：** 保留确认成功即开始读回。把成功移除的回焦交给显示最终清单的页面：退场时如清单已读完，
直接回到剩余行的可用操作；如清单仍在读，在该清单呈现后完成回焦。取消仍回到原按钮，切到执行记录后
不抢焦点。复用现有回焦入口，不加动画计时器。运行上述原生回焦用例，同时保留慢回执、末行位移、
切换页签和超时后的读取次数断言。

生产构建、治理和差异检查通过。真实 Python／SQLite 浏览器复测 **9 通过、1 失败**，测试墙钟约 65 秒，
低于本轮耗时的 50%。日志与 trace 位于 `.git/validation-evidence/b68a1d291f91a970ee518b874cf200402d432d29/b-task66.4/`。
Outcome 1 至 3 和 Outcome 5 的保存部分沿用既有验收。移除回焦继续留在 Task 66.4，Slice 保持 ACTIVE，
不启动下一 Task；T4 和视觉验收留待修复候选。

## B 复核 · 迟到回执 · 2026-12-13

**FIX REQUIRED。** 完整复核区间为
`d2bb87c8ce811877feadded56f090abd462392a6..29d34b9c9d380a399db037b0cdfde2d331e2d723`。
生产资产来自 `7f827c8c032ce4bf538ec5ce773f015213db85c9`。上轮两项修正的四条浏览器用例通过。

**P1（Outcome 5、AC-02）** 管理员从侧栏进入「自动化」，确认「移除」或「运行一次」。
网络延迟使操作超时并收卡，真实服务随后返回成功。两个入口都因迟到回执各发出一次额外清单读取。
移除后，服务已经返回不含该任务的当前清单，管理员切到「执行记录」再回「任务列表」，仍看到已移除的任务。

**开发指导**

1. 将启动清单读回的回调接到共享提交机制首次接纳结果的位置。把已接纳的回执或证据传给调用方，
   仅在它证明成功时读回。移除发送和核对包装中提前触发回调的逻辑。
2. 在现有两类原生超时用例中延迟真实操作至收卡后，再放行并收到 200／202。断言迟到结果触发的清单
   读回为零，原操作各一次，超时提示保持原样。切换页签后核对当前读回的清单。保留窗内确认立即读回、
   进度显示时长和退场后呈现移除行变化的断言。

生产构建和差异检查通过。真实 Python／SQLite 的浏览器复测四条通过，两个入口的迟到回执及移除后
切换页签均复现缺口。切换页签脚本首轮匹配到两个同名前缀的区域，已改用精确名称重跑。
计入该次运行，测试墙钟约 62 秒，低于本轮复核耗时的 50%。日志和 trace 位于
`.git/validation-evidence/29d34b9c/b-task66.4/`。新候选继续 T4 和视觉验收。

Outcome 1 至 3 及 Outcome 5 的保存部分沿用既有验收。移除和运行一次在 Outcome 5 的超时恢复仍有
上述缺口，继续 Task 66.4，Slice 保持 ACTIVE。

## Developer 修正 — READY FOR B REVIEW（迟到回执不再触发读回）

- 源码候选 `caa1f0ff9ce8c59718365522f7ff4d8222232805`，修正区间 `29d34b9c..caa1f0ff`，Task Base 不变。
  仅本地提交，未推送、未发布；`AGENTS.md` 的既有改动仍未暂存。
- **回执接纳位置。** `shared/ui/command-submission.ts` 的首次确认回调改为接收已接纳的回执或证据，
  并且只在原提交仍未超时、未被替换时调用；超时后的迟到 200／202 不再进入该回调。
  移除与运行一次的生命周期包装删除 send/verify 内的提前回调，只有回执成功或证据证明成功才启动一次
  当前清单读回；拒绝、超时和迟到回执均不读回。共享 timeout 结果、已有进度与退场节奏不变。
- **迟到回执回归。** 移除超时用例现在延迟真实 DELETE 至收卡后再放行 200：断言仅一次 DELETE、
  迟到结果产生零次清单读取、超时提示保持；刷新并切换「执行记录 → 任务列表」后显示当前空清单，
  不再出现已移除的任务。运行一次新增同类用例，延迟真实 POST 至收卡后再放行 202：断言仅一次 POST、
  零次额外清单读取、超时提示保持，同时该迟到 Task 在服务端真实存在；刷新和切换页签后核对当前清单。
  原慢回执用例仍断言窗内成功确认立即读回、进度显示与退场后行变化。
- **验证。** 后端 `.venv/bin/python -m unittest tests.test_v2_automation_lifecycle
  tests.test_v2_automation_run_once`：100 tests OK，38.1s（本轮未改后端）。Web 定向 6 个文件：
  72 tests passed，11.7s。`typecheck`、`lint`、`format:check`、`build` 通过。E2E
  `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]4'`：
  7 passed，47.5s。Ruff 334 文件、`compileall`、治理和 `git diff --check` 通过。
  本轮修正约 10 分钟，测试命令墙钟约 2.5 分钟，低于 30%。
- **剩余风险。** 完整 T4、明暗主题/桌面/390×520/1482×460/减动效逐态截图与连续帧、打包和安全门禁
  仍由 B 在候选上执行；产品旅程文档待 A 最终同步。
