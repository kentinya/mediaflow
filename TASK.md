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

**FIX REQUIRED，继续 Task 66.3。** 独立审查
`247d436a15852ac32f6cac8d103462de0cc7c696..1bd41ead34acd617c978b11881c0ed0acd4dbc33`。
源码候选 `06ccbb98e92705cac302f35800572aba9590eb3f`。上轮指导和交接见 `1bd41ead:TASK.md`。

### P1，慢保存成功时按钮叠字（Outcome 3、5，AC-01、02）

管理员从「自动化 → 任务列表」新建「周末电影整理」，选择资源库，点「创建任务」。
慢保存时按钮显示「正在保存」。成功收卡的一瞬间，「创建任务」又浮在「正在保存」上，
卡片消失后才出现成功提示。编辑、复制也出现「保存」和「正在保存」重叠。
固定稿从收卡开始显示成功提示，按钮保持转圈和「正在保存」直至卡片退完。

1. 检查 `AutomationCreateDialog`、`AutomationEditDialog`、`AutomationCopyDialog` 中
   `setSavingProgress(false)` 和 `beginExit` 的顺序。沿用共享按钮、提交流程和收卡动效。
   已显示进度的成功提交保持该状态直至卸载。快返保持原按钮，明确拒绝留卡时恢复可操作状态。
   桌面普通保存主按钮按稿最小宽度 114px，保留核对态和窄窗布局。
2. 在 `AutomationListPage` 将已确认结果的提示与收卡起点对齐，收卡结束再完成导航和回焦。
   保留收到回执立即发起的一次清单读取、后续修改和读取失败提示，以及只高亮完整匹配行的规则。
3. 在既有 `automation-create-dialog.python.spec.ts` 和 `automation-lifecycle.python.spec.ts`
   从实际保存按钮触发，复用 `submission-presentation.ts` 取样。区分快返和进度已显示的退场，
   核对可见文字、转圈、按钮尺寸、提示与收卡的先后。保留一次写入、原请求核对、读回、回焦和减动效断言。
   按上方 Web 定向、类型、构建和 `Task66.3` 原生命令验证，改动共享机制时回归通知消费者。

**B 复验。** 治理、完整区间差异检查及生产构建通过。Chromium、真实 Python 和隔离 SQLite 下，
新建、编辑、复制跨页换库 3/3 通过，旧库停用后未多写，改选新库后一次保存，重开值正确。
与固定稿同视口逐帧对照，深色桌面三张卡和浅色 390×520 新建、复制均有叠字。
窄窗新建点击后约 2.58 秒，两层文字同时可见。浅色 1482×460 减动效编辑直接收卡。
浅色首次采集误等探索页，改用配置页登录后复跑。测试墙钟约 71 秒，低于本轮总耗时一半。
证据见 `.git/validation-evidence/06ccbb98e92705cac302f35800572aba9590eb3f/b-review/`，
其中 `frames/`、`light2/` 含固定稿与实际页面的截图和连续帧。B 在修正候选上继续核对
Base 同现的滚动断言、完整原生旅程、其余视觉及 T4 门禁。

**Slice 66 复评。** Outcome 1、2 的列表、记录、开卡和表单浏览沿用已验收结果。
Outcome 3、5 的保存仍受收卡反馈阻塞。Outcome 4、5 的移除、运行一次提交与恢复待交付。

## Developer 交付 — READY FOR B REVIEW（收卡反馈与按钮进度）

- 源码候选 `5052c09aa9662467ee676217b9a49a664d5eb8d6`，修正区间
  `70ca4306..5052c09aa9662467ee676217b9a49a664d5eb8d6`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **成功提交保持已显示进度直至卸载。** 新建、编辑、复制在明确成功后不再提前清除 `savingProgress`；
  已显示的转圈和「正在保存」覆盖收卡全过程。失败、拒绝、401、超时仍恢复为空闲按钮或按既有阶段收卡。
  快返从未显示进度，保持原按钮。
- **提示与收卡起点对齐。** 已确认结果通过新的 `onSaveResult` 在 `beginExit` 前交给清单，提示和当前读回同时开始；
  导航与回焦仍在卡片退场后完成。清单后续变化／读取失败继续更新同一提示，只高亮完整匹配行。
- **按钮宽度。** 桌面普通保存主按钮最小宽度 114px；核对态 102px 与窄窗同排布局保持。
- **实际验证（本轮约 100 分钟，测试墙钟约 8 分钟）。**
  - B 的 `frames.python.spec.ts` 逐帧对照：1/1；新建、编辑、复制实际按钮均为 114×40，进度阶段只显示
    「正在保存」，退场帧 idle 透明度 0／busy 1 直至关闭，提示分别在收卡开始前 10～60ms 出现。
  - B 的 `light2.python.spec.ts`：1/1；390×520 新建、复制与 1482×460 编辑均无叠字。
  - B 的 `library.python.spec.ts`：1/1；`alternatives.python.spec.ts`：2/2；跨页换库仍通过。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：21/21，约 90s。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts`：71/71；`NotificationRouter.test.tsx` 单文件 77/77。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：99/99，50.2s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整两个 Python spec、全量安全与打包。B 已确认 Base 与候选均为 17px 的既有滚动断言仍在
  后续门禁核对；其余明暗主题与视口视觉由 B 复核。
