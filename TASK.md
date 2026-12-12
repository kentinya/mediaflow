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
`247d436a15852ac32f6cac8d103462de0cc7c696..c7037e1d0f3b7b3649c5590b6f78f0c3cc342084`。
源码候选 `2ffe35214b7f7e34212d50ef54879a7800260ae1`，上轮指导和交接见 `c7037e1d:TASK.md`。

### P1，编辑第 21 条任务后误报「当前不在任务列表」（Outcome 3、AC-01、03）

管理员在任务列表滚到第 21 行，点「编辑」，把此时的地址复制到新窗口，登录后将任务改名为
「周末电影整理」，处理上限改为 9，点「保存」。页面提示“已保存「周末电影整理」，保存时停用；
当前不在任务列表。”往下滚动，提示仍在，第 21 行同时显示新名称和上限 9。重开编辑也能读到这两个值。

1. 在 `AutomationListPage.completeSaveHandoff` 区分「已加载的行中找不到」和「当前清单已无该任务」。
   保留现有清单读回和发布顺序。读回还有 `nextCursor` 且未找到目标时，复用
   `fetchAutomationEditProjection(token, definition.id)` 按 ID 只读核对该任务，保持列表按滚动追加。
2. 用 `definitionState` 和完整定义核对当前生效值。与已确认候选一致时显示正常保存结果，
   行出现时只高亮完整匹配的值。沿用随后被修改、已移除、读取失败各自的提示和恢复入口。
   验收时同一次保存只有一次 PUT，前 20 行顺序不变，滚动到原行和重开所得值与 Active 一致。
3. 在 `automation-lifecycle.python.spec.ts` 复用 `seedTwoPages`，从末行按钮取得真实编辑地址，
   用新窗口登录并完成上述旅程。保存后先核对提示，再滚动、重开和对账。保留已有同页、读回失败和另一页修改的覆盖。

### 修正直接受影响的慢保存验收

`automation-lifecycle.python.spec.ts:2735` 仍要求慢编辑退场最后一帧恢复「保存」。
按固定稿核对已显示进度时的整个退场保持「正在保存」和转圈，原文字隐藏。
保留返回键、禁用、页脚、最终写入及后半段丢回包核对。把本用例和新增深链用例标为 `Task66.3`。
复用现有逐帧取样，把上轮三卡超时的退场与提示顺序纳入原生回归。运行上方 Web 定向、类型、构建及
`Task66.3` 原生命令。

**B 实测。** 治理、完整区间差异检查和生产构建通过。Chromium、真实 Python、隔离 SQLite 下，
浅色 390×520 三卡超时与固定稿逐帧对照通过，每次各写一次，卡片消失当帧显示提示，回焦正确，
刷新时自动化接口仅收到两次 GET。另跑 8 个保存相关原生用例，7 通过，1 个失败为上述慢编辑旧断言。
第 21 行深链旅程中，Active 共 21 条，首次读回 20 条；实测提示与滚动后的行相矛盾。
测试墙钟约 61 秒，低于本轮总耗时一半。证据见
`.git/validation-evidence/2ffe35214b7f7e34212d50ef54879a7800260ae1/b-review/`，
其中 `deep/` 存有同屏截图，`deadline/` 为超时对照，`native.log` 记录旧断言失败。
B 在修正候选上继续核对 Base 同现的滚动断言、完整原生旅程、其余视觉及 T4 门禁。

**Slice 66 复评。** Outcome 1、2 的列表、记录、开卡和表单浏览沿用已验收结果。
Outcome 3 的保存读回受阻，Outcome 5 的三卡超时已复验通过。Outcome 4、5 的移除和运行一次待交付。

## Developer 交付 — READY FOR B REVIEW（超出已加载清单的保存核对）

- 源码候选 `859af3680bec4a63725b5a52757c1e62ede2a12f`，修正区间
  `46bf8437..859af3680bec4a63725b5a52757c1e62ede2a12f`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **区分未加载与已移除。** `completeSaveHandoff` 在当前已加载页找不到目标且 `nextCursor` 仍存在时，
  只读调用 `fetchAutomationEditProjection(token, definition.id)` 按 ID 核对；不再直接提示不在任务列表。
  列表保持既有滚动追加和前 20 行顺序。
- **按当前定义结案。** 只有 `definitionState === "active"` 且完整定义与已确认候选一致时显示正常保存提示；
  后续修改显示当前名称／启停／上限，历史或缺失显示不在清单，投影读取失败沿用只读恢复提示。
  因目标行未渲染，此路径不伪造高亮；滚到该行时仍按完整匹配规则处理。
- **慢编辑退场断言。** 已显示进度时整个退场保持「正在保存」和转圈，原文字保持隐藏；用例标记 `Task66.3`。
- **实际验证（本轮约 15 分钟，测试墙钟约 4 分钟）。**
  - B 的 `deep.python.spec.ts`：1/1；Active 21 条，首读 20 条；新窗口保存「周末电影整理／9」后显示
    `已保存「周末电影整理」，当前停用。`，不再出现“当前不在任务列表”；滚到第 21 行看到名称和上限 9，
    重开同样读到 9；PUT 一次。
  - B 的 `deadline.python.spec.ts` 上轮已通过，本轮仅改清单交接未触及超时收卡。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：23/23，约 96s；
    含新增第 21 行深链用例和更新后的慢编辑退场断言。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts`：71/71。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：99/99，46.3s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整两个 Python spec、全量安全与打包。Base 同现的 17px 滚动断言仍待 B 后续门禁；
  其余明暗主题与视口视觉由 B 复核。
