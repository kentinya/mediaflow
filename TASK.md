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
`247d436a15852ac32f6cac8d103462de0cc7c696..c23b2c8102e9b6e288eabd1b4f6d392dd22633e0`。
源码候选 `c7c02a05383554c87d5f191ef1988ab69d4ec1f3`。上轮指导和交接见 `c23b2c81:TASK.md`。

### 换版核对（Outcome 3、5，AC-01～03）

1. **P1，编辑核对保留最新输入。** 在「自动化 → 任务列表」编辑「每日电影整理」，改名「周末电影整理」。
   另一页新增任务后，原页保存被拒绝。点「核对当前配置」，读取期间把名称改成「周末电影整理新版」。
   核对返回后应保留新版名称，再点保存才发布新版。实测名称回退，最终生效的也是旧名。
   在 `AutomationEditDialog.reviewCurrentConfiguration` 用最新表单状态更新基线、版本和脏状态，
   保留核对期间的输入。核对本身只读。
2. **P1，核对复制源的实际定义。** 复制停用的「周末整理」，填入「周末整理备份」。
   另一页只开启来源的定时计划并保存。原页保存被拒后点核对，应保留副本名、提示来源已变并引导关闭重开。
   实测提示核对成功，再点保存发布了副本。沿 `copy_projection → normalizeAutomationCopyCandidate →
   AutomationCopyDialog`，在同次读取中用已有 `_definition_fingerprint(stored)` 标识来源定义，
   开卡与核对比较来源本身。副本仍固定停用。来源只改上限也需重开，另一页只新增无关任务则可核对后主动保存。
3. **AC-01，三张卡按固定稿呈现换版。** 新建、编辑、复制遇到配置换版时，复用 `AutomationFormMessage`，
   标题「配置已更新，未保存」，正文「输入已保留。请先核对当前配置。」。按稿区分核对成功、对象已变和读取失败。
   页脚顺序为「取消」「核对当前配置」「创建任务／创建并启用／保存」。在 `styles.css` 调整这三张卡核对时的布局，
   390×520 三个按钮同排。核对期间保持按钮标题和位置，保留单次读取。

**开发验证。** 在现有两份 Python 浏览器用例中走正式登录、侧栏及两页操作。编辑只延迟核对读回，
通过键盘继续改名，核对后检查输入、再次保存的内容和重开值。复制验证上述三种变化，记录核对零写入、
保存可用性、提示和实际生效值。三张卡核对换版提示、按钮顺序和窄窗布局。更新原先匹配旧提示的断言，
保留业务断言。按上方受影响的 Web、Python 和 `Task66.3` 原生命令执行。

**B 复验。** 治理、完整差异检查、生产构建通过。真实 Python、隔离 SQLite 和 Chromium 首轮 12/14。
上轮整库、Live 子目录、连续复制及副本上限变化均通过。两项失败均已继续到再次保存，复跑 1/3，
其中窄窗新建可完成，截图与固定稿的文案、按钮顺序和行数有差异。编辑逐字输入另跑一次，确认旧名生效。
测试墙钟约 75 秒，低于本轮总耗时一半。日志、截图与复验用例见
`.git/validation-evidence/c7c02a05383554c87d5f191ef1988ab69d4ec1f3/b-review/`。
B 在修正候选上继续核对 Base 同现的滚动断言、完整原生旅程、视觉和剩余 T4 门禁。

**Slice 66 复评。** Outcome 1、2 的清单、执行记录、五类开卡与表单浏览沿用已验收结果。
Outcome 3 和 5 的保存仍受换版核对阻塞。Outcome 4 和 5 的移除、运行一次提交及恢复待交付。

## Developer 交付 — READY FOR B REVIEW（换版核对与三卡固定稿）

- 源码候选 `708eb3fc643f283965d40cf6c97dab5e7303ed61`，修正区间
  `8015a922..708eb3fc643f283965d40cf6c97dab5e7303ed61`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **编辑核对保留核对期间输入。** `reviewCurrentConfiguration` 通过最新表单引用取回用户在此期间键入的名称，
  再与同次读取的定义和 Active 绑定；核对后保存发布最新名称。原生用例在延迟读回中填入
  `周末电影整理新版`，核对后仍为该值，再次保存后 Active 也是该值。
- **复制核对比来源定义。** `copy_projection` 新增同次读取的 `sourceFingerprint`（已有
  `_definition_fingerprint(stored)`）；客户端规范化并在开卡时冻结。核对只比较来源指纹：来源启用或改上限
  都显示「当前配置已被修改」、保留副本名、禁用保存并引导关闭重开；另一页只新增无关任务则核对成功，
  可再明确保存。副本仍固定停用。
- **三张卡按固定稿换版。** 新建、编辑、复制复用 `AutomationFormMessage`，冲突为
  「配置已更新，未保存／输入已保留。请先核对当前配置。」，对象已变为
  「当前配置已被修改／本次输入不会覆盖新配置。请关闭后从清单重新打开。」，读取失败为
  「暂无法核对／请重新读取当前配置。」。核对成功改为「已核对当前配置」提示。
  页脚顺序统一为「取消」「核对当前配置」「创建任务／创建并启用／保存」；390×520 核对态三按钮同排。
- **实际验证（本轮约 125 分钟，测试墙钟约 8 分钟）。**
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：18/18，约 84s；
    新增核对期间改名、来源启用、无关新增后保存三种原生旅程。
  - B 的 `journey.python.spec.ts`：来源启用和窄窗新建 2/2 通过；其逐字输入用例的断言期望
    `周末电影整理新版`，但该脚本实际把「新版」插到「周末」后得到 `周末新版电影整理`，页面已正确保留并发布
    该实际输入；独立 Task66.3 用例用整段填入验证了目标名称。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts NotificationRouter.test.tsx`（cwd `web/`）：147/147。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：99/99，47.4s；新增复制来源指纹稳定性用例。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整两个 Python spec、全量安全与打包、明暗主题和全部视口逐帧矩阵；
  B 已确认的 Base 同现 17px 滚动断言仍待 B 后续门禁处理。三卡换版视觉以生产资产和 390×520 截图由 B 复核。
