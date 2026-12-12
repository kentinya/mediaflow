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
`247d436a15852ac32f6cac8d103462de0cc7c696..bf33df151f3387985585410d2bd08d5da080f89f`。
实现是 `9a7e04f4c1af018378905ff3859bf78cd29adbb2`，开发交接和上轮返工记录见 `bf33df15:TASK.md`。

1. **P1，收到明确结果就结束回执核对。** 管理员从侧栏进入「自动化」，编辑任务名称并保存。
   浏览器收到成功回执后立即读回了清单，收卡前又查了一次本次回执，随后以「已核对」提示结束。
   在 `command-submission.ts` 收到首个明确回包或可信证据时固定结果，结束回执查询和等待回执的计时。
   让三个保存入口将现有读取的取消信号传给实际请求。主按钮继续完成已显示的两秒，必要清单读回立即开始，
   整轮只交接一次结果。用一次约 850 毫秒返回的真实保存验证，明确回执后新增回执查询为零，写入保持一次。
2. **P1，分别说明本次保存与当前生效值。** 管理员保存并启用「电影整理」，回包交付前另一标签页把同一任务改成
   「剧集整理」并停用。收卡后清单和 Active 都显示「剧集整理／停用」，第一标签页仍只提示
   「已保存并启用『电影整理』」。让新建、编辑、复制的成功提示和清单高亮使用同一次当前读回的判断，
   普通回包和丢回执核对走相同交接。与保存内容一致时按稿提示并高亮对应行。后来被修改、移除，或读回失败时，
   分别说明实际保存结果和现状，读回失败沿用清单只读恢复入口。已有当前读回可用于收卡交接，避免再次读同一清单。
   用两个真实标签页验证改名并停用、移除，以及保存已确认但清单读失败后重新读取。

Developer 在上述定向 Web 测试与既有 `automation-lifecycle.python.spec.ts` 中覆盖两个场景。
沿正式登录、侧栏、任务列表和保存按钮操作，记录请求顺序、收卡后的提示和行高亮。共享时序变更同时跑
`notification-submission.test.ts`，核对通知按钮节奏。B 在修正候选上复验并完成 T4 门禁。

**B 已验证。** 治理、完整区间差异检查和生产构建通过。真实 Python／隔离 SQLite／Chromium 下，
目标移除、无关换版核对、重新登录保留草稿、同值并发丢失 409 回包四条原生旅程通过。
定向运行另复现两项阻塞，双页场景单独复跑也复现了普通回包的提示问题。首次脚本因侧栏定位写错超时，改用实际
入口重跑。浏览器运行约 90 秒，低于本轮总耗时一半。日志和截图见
`.git/validation-evidence/9a7e04f4c1af018378905ff3859bf78cd29adbb2/b-review-663-recheck/`。
完整原生套件、视觉矩阵和 T4 全量回归、安全及打包在修正候选上验收。

**Slice 66 复评。** Outcome 1 的任务清单与执行记录、Outcome 2 的五类开卡和表单内浏览沿用既有验收。
Outcome 3 的保存读回与 Outcome 5 的保存回执仍有上述阻塞。Outcome 4 及 Outcome 5 中移除和运行一次的
提交反馈、原请求核对与恢复仍待交付。

## Developer 交付 — READY FOR B REVIEW（回执冻结与当前清单交接）

- 源码候选 `1d6c1512932a553511af936a3047080ebcc99ff4`，修正区间
  `a5befe62..1d6c1512932a553511af936a3047080ebcc99ff4`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **首个明确结果即冻结回执。** `command-submission.ts` 在首个明确回包或可信证据到达时立即关闭回执控制器、
  清除回执查询计时和八秒结果等待计时；已显示的主按钮进度仍单独完成两秒，之后只交付一次结果。
  三个保存入口把该请求信号传给实际 PUT／POST。约 850 毫秒成功保存的原生用例记录到
  `核对@752ms → 保存回执200@1127ms → 清单GET@1128ms`，回执后新增核对为零，PUT 仍为一次。
- **成功提示和行高亮使用同一次当前清单读回。** 新建、编辑、复制成功后不再使用旧回包的文档直接提示；
  首个确认结果启动的唯一清单读回成为收卡交接依据。与保存内容一致时按稿提示并高亮；后来改名／停用、
  移除或读回失败时分别说明实际保存结果与现状，读回失败沿用既有清单只读恢复入口。
  双页原生用例在首卡回包前把「电影整理／启用」改为「剧集整理／停用」：收卡后清单和 Active 为
  「剧集整理／停用」，提示包含「当前为『剧集整理』，已停用」，且只有一次当前读回；不再二次读同一清单。
  丢回执核对的新建／编辑／复制也走同一交接。
- **实际验证（本轮约 104 分钟，测试墙钟约 8 分钟，低于 30%）。**
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts NotificationRouter.test.tsx`（cwd `web/`）：147/147。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：12/12，约 66s；含回执后零核对、双页更新提示、保存已确认但清单读失败后的只读恢复。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：98/98，47.2s（后端本轮未改，防回归）。
  - `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、治理检查、`git diff --check`：通过。
- **剩余风险。** 未跑两个 Python spec 完整文件、全量 Python/Web 回归、明暗主题与桌面／390×520／1482×460
  视觉矩阵、减动效、键盘和打包；仍由 B 在修正候选上按 T4 完成。未保留本轮截图，原生断言以实际请求顺序、
  清单行状态和提示文本为准。
