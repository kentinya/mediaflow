# Task 66.4 · 自动化任务的移除与运行一次

```text
Task ID: 66.4
Task Type: SLICE
Parent Slice: 66
Status: READY FOR B REVIEW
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
