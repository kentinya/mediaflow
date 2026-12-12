# Task 66.3 — 自动化任务的新建、编辑和复制保存

```text
Task ID: 66.3
Task Type: SLICE
Parent Slice: 66
Status: READY FOR B REVIEW
Task Base: 247d436a15852ac32f6cac8d103462de0cc7c696
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## 目标与范围

管理员登录，从侧栏进入「自动化 → 任务列表」，新建任务或点某行的「编辑／复制」。提交后能确认这次保存了什么，在清单看到当前生效值。若保存被拒绝，可以在原表单修正；若等满八秒仍未得到结果，可以回清单查看现状，再决定下一步。

本 Task 交付 Outcome 3 和 Outcome 5 中的三种保存，对应 AC-01～03、V2-AUTO-002/010/013/014、V2-AUTH-005/010/011、REQ-CONFIG-005/006/008。66.1、66.2 已交付 Outcome 1 的清单和记录、Outcome 2 的开卡和表单内浏览，验收指针见 `247d436a:TASK.md`。Outcome 4 及移除／运行一次的提交节奏留待后续。依据[已提交合同](SLICE.md)、[自动化表单旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)及[发布合同](docs/architecture.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)。

## 开发指导

1. **沿三个保存按钮接线。** 从 `AutomationListPage` 进入 `AutomationCreateDialog`、`AutomationEditDialog`、`AutomationCopyDialog`。沿用共享字段、现有表单校验、已读基线和原子发布。保存前记录本次请求及冻结的输入，记录失败直接在卡内说明未提交。新建用明确的启用选择，编辑保留原 ID 和精确计划，复制用新 ID、停用状态和实际编辑后的值。
2. **复用提交节奏。** `automation-receipt.ts` 当前一秒探读、两秒收卡，列表挂载时还会读旧请求。将 `notification-submission.ts` 已有的通用计时能力提到共享层，供三个保存入口使用。最终点击立即锁定并发送一次。前 0.5 秒维持按钮原貌，慢时仅主按钮出现转圈和「正在保存」，至少显示两秒。收到明确结果立即结束核对并发起必要读回，视觉交接单独完成。按固定稿处理按钮宽度、卡片退场、列表更新和焦点。通知原消费者沿用原有表现。
3. **让回执能认出这一次保存。** 沿 `api-client.ts → service_api.py → automation_workspace_commands.py` 扩展现有发布、审计与只读核对。当前 `publication_intent` 用主体、动作、对象、版本和候选比对成功记录，新建／编辑还缺本次请求 ID。参考已有 copy 请求 ID，把一次点击的标识贯穿命令、耐久证据和核对；复制还要绑定来源、复制 ID 和冻结候选。旧 API 调用维持兼容。为服务实际能确认的拒绝保存有界原因。区分本次成功、本次明确拒绝和未知，另读当前 Active。沿用现有配置发布事务与审计存储。
4. **从拒绝回到原表单。** 将服务实际返回的字段、完整配置、资源库、容量、持久化与生效错误对照固定稿。配置已换版时，页脚「核对当前配置」只读最新定义及同次基线。新建核对候选 ID 和当前创建条件；编辑／复制比较开卡时的目标／源。对象未变则保留输入，绑定核对过的版本，等用户再次保存。已变则保留输入并提示关闭重开。提交时明确目标／源已移除，收卡提示未保存并读回。401 接正式登录，同一管理员恢复输入，核对后明确提交。403 显示权限原因并保留可修正输入。
5. **在清单区分提交与现状。** 成功提示使用已确认的保存结果，新建和副本置顶，编辑保持顺序。仅高亮与已确认候选相符的读回行。对随后被改、被移除或无法读取的行，分别说明历史保存和当前状态。八秒窗内遇到丢回执，只读核对原请求；届时仍未知，收卡且右上角只显示「操作超时，请以实际页面为准」。结束本轮读回执和占用，保留已发出的写。刷新只读当前清单，忽略迟到结果。草稿恢复按已确认的账号隔离。列表中移除和运行一次仍走其现有处理。

## 验收

| 从真实入口操作 | 可观察结果 |
|---|---|
| 新建停用、创建并启用、编辑启停、修改副本名后保存 | 每次明确点击只发一次写。收卡、提示、清单及重开所见与真实 Active 一致。副本停用，源任务、已准入任务的 pin 和历史保留。单次配置发布仅产生相应配置和审计变化。 |
| 三个按钮分别快返、慢返、连续点击、一直未回、超时后迟到 | 核对 0.5／2／8 秒边界、请求与读回起点、按钮尺寸、文本、收卡回焦及高亮。刷新后旧请求的核对和重发次数均为零；从清单重新作出的明确选择可提交。 |
| 两个标签页编辑同一任务为相同值；另测本次保存后另一页改名或移除 | 同一基线只发布一次。丢回执的标签页只接受自己请求的成功／拒绝证据。当前值相同、行消失或证据缺失均不足以结案。读回失败时保留已知结论，清单提供只读恢复。 |
| 开卡后另一页改了无关定义、目标或复制源，再保存并核对 | 无关变更时，核对保留草稿，再点保存才发布。目标或源已变时引导重开；提交时明确已被移除则收卡说明原因。三种情况下均能从原清单继续操作。 |
| 输入不合法、资源库被停用或移除、新建／复制达到上限、服务明确拒绝发布 | 按实际失败阶段显示固定稿文案。可修正的输入保留，旧 Active 可核验。原请求记录失败时写请求数为零。拒绝回包丢失时，有本次拒绝证据才提示未保存。 |
| 保存遇到 401，完成正式登录；另验 403、切换账号 | 同一管理员可取回草稿，核对后主动保存。403 留在原交互。另一账号只看到自己的数据，登录与返回均无自动写入。 |

## 测试与交接

Developer 先核对原生成功旅程，再覆盖本轮改动。后端在仓库根目录，Web 命令在 `web/` 执行。

- `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle` 核对发布、拒绝、并发、原请求归属、审计及兼容。
- `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts`，覆盖三个按钮、共享计时和清单读回。改到请求编解码或登录恢复时，同跑对应变更用例。
- `npm run typecheck`、`npm run build`。在既有 `automation-create-dialog.python.spec.ts`、`automation-lifecycle.python.spec.ts` 中更新原来断言两秒关闭／刷新核对的保存用例，将此次变更及新增原生用例标记为 `Task66.3`。运行 `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`。使用真实 Python 和隔离 SQLite，只在实际已发出的请求上控制传输时序。
- 每轮测试墙钟耗时小于该轮总耗时的一半。优先使用包含定向用例的同一次运行，交接记录实际耗时、命令、结果及未完成项。
- B 在 Developer 提交 READY FOR B REVIEW 后独立审查完整 Task Base..候选。先复现双页同值、换版核对、丢回执与重新登录，再以生产资产核对明暗主题、桌面、390×520、1482×460、减动效及键盘。对固定稿 `#preview` 核对文案、静态截图和提交连续帧，保存实际请求数、Active 与审计结果。真实浏览器运行两个上述 spec 的完整文件，复用其中的定向结果。按[工作流 T4](docs/development-workflow.md#shared-full-regression-commands)完成全量回归、安全与打包验收后判定 PASS 或 FIX REQUIRED。证据放在 Git common dir 的 `validation-evidence/<候选 SHA>/`。

## B 复核与返工指导

**FIX REQUIRED，继续 Task 66.3。** 审查 `247d436a15852ac32f6cac8d103462de0cc7c696..b13b411588806568f0caf01ad43900df75ba9f44`。源码候选 `8dc91aae9e364e9b6a2f129b321bc846d8c66d78`，交接仅改 TASK.md，见 `b13b4115:TASK.md`。

1. **P0，重新登录后保住他人已保存的修改。** 三个保存入口收到 401 后直接进入正式登录。在列表与弹卡交接处完成跳转。恢复同一账号的输入时，用开卡原值与当前任务或复制源核对。验收时只改名称，在登录期间让另一会话把处理上限从 5 改到 9。返回后留住名称草稿，提示重开，不能把上限写回 5。另验对象未变时核对后可主动保存。
2. **P1，原卡核对与移除反馈。** 三张卡按稿提供页脚「核对当前配置」。另一页仅新建「剧集」时，编辑「电影」的名称和副本输入均应原样保留，核对零写，再点保存才生效。目标或源改变时按上表处理。另一页先移除时，服务应在判定版本冲突时明确区分对象已移除，编辑和复制均收卡、提示未保存并读回。
3. **P1，记录请求和拒绝。** 让 `writePendingAutomationPublication` 返回写入结果，新建和编辑同复制一样在记录失败时留卡，验证浏览器存储已满时零写。用现有审计记录可确认的拒绝，贯通三种保存的服务和 Web 核对。两页同值保存，丢弃后提交者的真实 409 回包，凭本次证据恢复拒绝和核对入口。无证据仍按八秒超时。
4. **P1，读回与动效分开。** 在 `command-submission.ts` 收到首个明确结果时结束核对，立即启动所需读回。按钮显示时长、收卡及清单展示按稿交接。慢保存期间另一页改名，核对原请求结果、最新读回、提示和高亮。保持通知的交互节奏。

Developer 按上方定向命令覆盖四项，更新旧用例中「采用当前值」替换输入和复制只能重开的断言。原生用例从登录和任务列表操作，记录写入次数、回执与清单读取起点，以及重新打开后的生效值。

**B 已验证。** 治理、完整区间差异检查、生产构建通过。Chromium、真实 Python 和隔离 SQLite 复现上述问题。双页同值时后提交者没有误领成功，八秒后刷新未重发。日志和截图见 `.git/validation-evidence/8dc91aae9e364e9b6a2f129b321bc846d8c66d78/b-review-663/`。修正后由 B 复验并完成完整浏览器、视觉矩阵及 T4 门禁。

**Slice 66 未齐。** Outcome 1、2 保留既有验收。Outcome 3 和 5 的保存与恢复待修正。Outcome 4 和 5 的移除、运行一次提交待后续交付。

## Developer 交付 — READY FOR B REVIEW（保存恢复与读回修正）

- 源码候选 `9a7e04f4c1af018378905ff3859bf78cd29adbb2`，修正区间
  `b3a27fb4940fab0eb5e2130bb4e63893fdc8545b..9a7e04f4c1af018378905ff3859bf78cd29adbb2`，
  Task Base 不变。仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **重新登录保留输入且不写回旧值。** 新建／编辑／复制的 401 草稿同时记录开卡基线与本次输入；回卡时仅保留用户实际改过的字段，其余取当前任务／复制源值。相同账号重新登录后编辑原生用例让另一会话把上限 5 改为 9：名称草稿保留、上限显示 9、卡内提示关闭重开、保存保持禁用，真实 Active 未被写回 5。对象未变时页脚「核对当前配置」只读并保留输入，再点保存才发布。
- **原卡核对与移除。** 三张卡在冲突或恢复草稿后于页脚提供「核对当前配置」；核对要求一次新鲜定义／复制源与 Active 成对读取。对象值未变时保留输入并绑定核对过的版本；已变时保留输入并提示关闭重开。另一页仅新建无关任务时，编辑卡核对零写、输入原样保留，随后一次明确保存成功。目标或复制源在冲突前被移除时，服务返回明确的 `automation_definition_not_found`，编辑原生用例收卡、提示未保存并读回空清单；复制同路径由服务用例覆盖。
- **记录请求和明确拒绝。** `writePendingAutomationPublication` 返回可持久化结果，新建／编辑在发送前记录本次请求，浏览器存储满时卡内说明未提交且写请求数为零。服务把新建／编辑／复制的明确拒绝写入现有配置审计，`publication-intent`／`copy-intent` 仅凭同一请求身份恢复拒绝。双页同值、丢弃后提交者的真实 409 回包原生用例凭本次证据显示拒绝与「核对当前配置」，不补发、不误领成功。
- **读回与动效分开。** `command-submission.ts` 在首个明确结果到达时触发 `onConfirmed`，三个保存入口立即启动清单读回；主按钮 0.5／2 秒呈现与退卡仍按原节奏单独完成。慢保存、超时后迟到、刷新与迟到结果不重发/不接管由既有及定向用例保留。
- **实际验证（测试墙钟约 7 分钟，低于本轮约 30%）。**
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：98/98，46.5s；含同值真实 409 拒绝证据、编辑／复制源移除区分和拒绝回包核对。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts NotificationRouter.test.tsx`（cwd `web/`）：145/145；含存储满零写、拒绝核对、草稿按字段合并及通知消费者回归。
  - `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`：通过。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：10/10，58.7s；真实 Python／隔离 SQLite／Chromium，新增重新登录、无关新建核对、同值丢 409、移除收卡与既有超时／读回用例。
  - `python3 scripts/check_governance.py`、`ruff format --check`、`ruff check`、`git diff --check`：通过。
- **剩余风险。** 仅跑 `Task66.3` 定向 e2e，未跑两个 Python spec 完整文件、全量 Python/Web 回归、视觉矩阵、明暗主题、窄窗／矮窗及打包；这些仍由 B 按 T4 完成。新建／复制的 401 原生回卡未单独跑浏览器用例，使用与编辑相同的草稿合并和刷新路径并由单测覆盖。
