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
`247d436a15852ac32f6cac8d103462de0cc7c696..a98b2b62af2184dd5262a57bd5aabc3d5e34b1fb`。
源码候选为 `eb9747a970cfca8c41a3e67184772b1f9b7d0123`，之后仅有 Task 交接变更。

### P1 · 连续保存两条任务，第一条慢读回覆盖第二条结果（Outcome 3、AC-02）

从任务列表第 21 行取得编辑地址，在新窗口登录后把它改名为「周末电影整理」并保存。
卡片关闭，列表已读回，按 ID 核对第 21 条的读取还在等待。此时编辑列表第一条并保存为
「每天整理剧集」。页面先正确显示「已保存『每天整理剧集』」，第一条读回随后到达，右上角
却改回「已保存『周末电影整理』」。两次保存都已生效，各发了一次 PUT。

1. 在 `AutomationListPage` 让同一次保存的清单读回、按 ID 核对和手动重读共用同一结果归属。
   新的保存结果接管反馈后，旧读取的成功或失败均不再改动当前提示、高亮或恢复入口。
   保留第 21 条单独保存时的核对及只读恢复，不锁住列表等待读回。
2. 在 `automation-lifecycle.python.spec.ts` 沿用分页深链旅程。只延后第一条保存后实际发出的
   单条 GET 回包；第二条从可见行进入、保存并出现提示后，再放行第一条的回包。
   核对第二条提示及高亮不被覆盖，两条均与生效配置一致，各写一次。保留分页恢复和第一页恢复用例。
   新用例标题包含 `[Task66.3] late paged readback`。在 `web/` 运行下列原生用例、
   `npm run typecheck` 和 `npm run build`。

   ```sh
   npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'late paged readback|beyond the first list page|failed list re-read|paged readback recovery'
   ```

**B 实测。** 治理、完整区间差异检查和生产构建通过。真实 Chromium、Python API 和隔离 SQLite 下，
分页保存、分页断线恢复、第一页读回失败恢复 3/3 通过；连续保存用例复现上述阻塞。测试约 16 秒，
低于本轮总耗时一半。日志、两张截图和 trace 见
`.git/validation-evidence/eb9747a970cfca8c41a3e67184772b1f9b7d0123/b-review/`。
完整原生、其余视觉及 T4 门禁在修正候选继续。

**Slice 66 复评。** Outcome 1 的清单与记录、Outcome 2 的开卡及表单浏览沿用已验收结果。
Outcome 3 分页恢复已通过，连续保存仍受阻。Outcome 5 三种保存继续由本 Task 验收；
Outcome 4 及 Outcome 5 的移除、运行一次仍待交付。

## 上轮复核与交接

**FIX REQUIRED，继续 Task 66.3。** `main` 上独立审查
`247d436a15852ac32f6cac8d103462de0cc7c696..3331b0cfd53a9db9d5be9dd887fcaed9ca58175f`。
源码和测试候选为 `859af3680bec4a63725b5a52757c1e62ede2a12f`，之后仅有 Task 交接变更。
上轮复核和 Developer 交接见 `3331b0cf:TASK.md`。

### P1 · 第 21 条任务已保存，读回失败提示指向不存在的按钮（Outcome 3、AC-02／03）

管理员从自动化任务列表滚到第 21 行，点「编辑」，在新窗口打开该地址并登录。将任务改名为
「周末电影整理」、处理上限改为 9，点「保存」。Active 已保存这两个值。第一页 20 条正常读回，
核对第 21 条任务的查询断线后，卡片关闭，提示要求点「重新读取清单」，页面上找不到这个按钮。
继续滚到第 21 行并重开编辑，能读到新名称和上限 9。

1. 在 `AutomationListPage` 的保存交接中，将未加载行的按 ID 查询失败接到现有
   `AutomationReadbackNotice`。保留已确认的保存结论、当前可读的列表和滚动位置。提示说明
   当前任务尚未核对，并提供实际可点击的「重新读取清单」。
2. 点击后沿用现有清单读回。目标行仍未加载时，再按该任务 ID 读取当前生效值。
   核对完成后撤下待核对提示，沿用当前一致、随后被改或已移除的结果。
   整段操作只发送首次点击产生的一个 PUT，恢复只读当前配置。
3. 在 `automation-lifecycle.python.spec.ts` 复用 `seedTwoPages` 和第 21 行深链旅程，
   新用例标题包含 `[Task66.3] paged readback recovery`。
   在 PUT 成功、第一页读回后断开实际发出的单条 GET。断言已保存、恢复按钮可见并可点击。
   放行恢复读取，核对提示结束、任务行顺序、滚动与重开所见以及 Active。保留正常读回和原有
   「第一页读回失败」用例。运行下列命令和 Web 类型检查、生产构建。

   ```sh
   npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'beyond the first list page|failed list re-read|paged readback recovery'
   ```

**B 实测。** 治理、完整区间差异检查和生产构建通过。Chromium、真实 Python API、隔离 SQLite 下，
5 个原生用例中 4 个通过，包括第 21 行正常保存读回、同值并发丢拒绝回执、重新登录保留草稿和慢编辑退场。
读回断线用例复现上述阻塞。实测一个 PUT，Active 为「周末电影整理／9」，恢复按钮为 0 个。
测试墙钟约 19 秒，低于本轮总耗时一半。日志、截图、trace 与复现脚本见
`.git/validation-evidence/859af3680bec4a63725b5a52757c1e62ede2a12f/b-review/`。
完整两个原生 spec、其余视觉验收和 T4 全量、安全、打包门禁留待修正候选。

**Slice 66 复评。** Outcome 1 的清单和执行记录、Outcome 2 的开卡和表单浏览沿用已验收结果。
Outcome 3 的第 21 行正常读回通过，读回失败恢复仍阻塞。Outcome 5 的三种保存进入本 Task 的最终验收，
本轮复验了慢编辑退场与 401 恢复。Outcome 4 及 Outcome 5 的移除、运行一次继续待交付。

## Developer 交付 — READY FOR B REVIEW（分页保存读回恢复）

- 源码候选 `eb9747a970cfca8c41a3e67184772b1f9b7d0123`，修正区间
  `88d3ade3..eb9747a970cfca8c41a3e67184772b1f9b7d0123`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **失败接入实际恢复入口。** 未加载行按 ID 读取失败时保留“已确认保存”结论，同时显示
  `AutomationReadbackNotice`「任务读回待核对」，消息说明当前任务尚未核对，并提供真实可点击的
  「重新读取清单」；不再只提示一个页面上不存在的按钮。
- **恢复沿用现有清单读回。** 点击后重读当前分页清单，再按保存 ID 只读核对当前 Active。成功时撤下提示，
  按一致／随后被修改／已移除分别显示；再次失败仍保留提示可重试。列表保持滚动追加和前 20 行顺序，
  整段只保留首次点击的一次 PUT。
- **实际验证（本轮约 12 分钟，测试墙钟约 4 分钟）。**
  - B 的 `paged-recovery.python.spec.ts`：1/1；PUT 一次，首条 POST 后 GET 断线，Active 为
    「周末电影整理／9」，警告与「重新读取清单」按钮均可见，恢复后第 21 行顺序、值和重开一致。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'beyond the first list page|failed list re-read|paged readback recovery'`：3/3，8.8s。
  - 新增 `[Task66.3] paged readback recovery verifies the saved row by identity`：点击恢复后提示撤下、
    恢复成功提示、首行仍为 `A Fixture 19`、第 21 行上限 9、重开一致、写入一次。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：24/24，约 96s。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts`：71/71。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：99/99，47.5s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整两个 Python spec、全量安全与打包。Base 同现的 17px 滚动断言仍待 B 后续门禁；
  其余明暗主题与视口视觉由 B 复核。

## Developer 交付 — READY FOR B REVIEW（最新保存结果归属）

- 源码候选 `2f088e0fd9432009ae161d281d393f6d43d11586`，修正区间
  `208f5686..2f088e0fd9432009ae161d281d393f6d43d11586`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **保存交接使用单调结果归属。** 每次新保存结果取得新的交接序号；该次清单读回、分页按 ID 核对和手动重读
  共用同一序号。旧保存的迟到读取在应用提示、高亮或恢复入口前检查序号，已被新保存接管时直接丢弃。
- **列表不等待读回。** 第 21 条单独保存仍立即核对并提供只读恢复；新保存无需等待旧分页读取，也不改变
  既有追加顺序。
- **实际验证（本轮约 12 分钟，测试墙钟约 3 分钟）。**
  - B 的 `late-readback.python.spec.ts`：1/1；第一次保存的分页 GET 被扣留，第二条可见行保存为
    「每天整理剧集」后提示与高亮正确；放行旧 GET 后提示仍为「每天整理剧集」，两条 Active 均已生效，
    PUT 共 2 次。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'late paged readback|beyond the first list page|failed list re-read|paged readback recovery'`：4/4，11.7s。
  - 新增 `[Task66.3] late paged readback does not replace a newer save result`。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：25/25，约 102s。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts`：71/71。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：99/99，46.4s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整两个 Python spec、全量安全与打包。Base 同现的 17px 滚动断言仍待 B 后续门禁；
  其余明暗主题与视口视觉由 B 复核。
