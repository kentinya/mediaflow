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

**Developer — 新增／修改与直接受影响测试。** 先核对原生成功旅程，再覆盖本轮改动。后端在仓库根目录，Web 命令在 `web/` 执行。

- `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle` 核对发布、拒绝、并发、原请求归属、审计及兼容。
- `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts`，覆盖三个按钮、共享计时和清单读回。改到请求编解码或登录恢复时，同跑对应变更用例。
- `npm run typecheck`、`npm run build`。在既有 `automation-create-dialog.python.spec.ts`、`automation-lifecycle.python.spec.ts` 中更新原来断言两秒关闭／刷新核对的保存用例，将此次变更及新增原生用例标记为 `Task66.3`。运行 `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`。使用真实 Python 和隔离 SQLite，只在实际已发出的请求上控制传输时序。
- 每轮测试墙钟耗时小于该轮总耗时的一半。优先使用包含定向用例的同一次运行，交接记录实际耗时、命令、结果及未完成项。

**B — 独立验收与完整回归。** 在 Developer 提交 READY FOR B REVIEW 后独立审查完整 Task Base..候选。先复现双页同值、换版核对、丢回执与重新登录，再以生产资产核对明暗主题、桌面、390×520、1482×460、减动效及键盘。对固定稿 `#preview` 核对文案、静态截图和提交连续帧，保存实际请求数、Active 与审计结果。真实浏览器运行两个上述 spec 的完整文件，复用其中的定向结果。按[工作流 T4](docs/development-workflow.md#shared-full-regression-commands)完成全量回归、安全与打包验收后判定 PASS 或 FIX REQUIRED。证据放在 Git common dir 的 `validation-evidence/<候选 SHA>/`。

## B 当前复核

复核范围 `247d436a..8a81d5d8`，源码候选 `7d3517e2`。上轮「运行一次」进场阻塞已解除：
实页确认运行收到 202 后，「已受理」随确认卡退场淡入，原关闭按钮仍在。
390×520 长任务名创建提示仍按固定稿显示。两条原生定向用例 2/2 通过。
明暗主题下的六组保存截图与帧采样记录一次写入、按钮尺寸稳定及收卡回焦；
证据位于 `.git/validation-evidence/7d3517e2dab4a6202a2cd980ee06ecd3ea7c352b/b-review/`。
无新增返工项；保留 READY FOR B REVIEW，固定稿剩余对照和当前候选的完整 T4 由 B 完成后再判定。

**Slice 66 复评。** 清单、执行记录、开卡及表单内浏览沿用原结论；
三种保存定向复验已通过，待完整验收。移除和运行一次的新版交互尚未交付，不开下一 Task。

## B 上次提示动画复核

**FIX REQUIRED，继续 Task 66.3。** 复核 `247d436a..f2e22557`，源码候选 `63108d43`。
390×520 从任务列表新建停用任务并保存，提示位置、尺寸、文字列和文案与固定稿一致，无额外关闭按钮。
真实 Python 定向用例 1/1 通过，验证只发一次保存、任务生效。

### P1 · 保存样式改变了「运行一次」的结果提示

从同一任务列表点「运行一次 → 确认运行」。两版都收到真实 API 的 202 受理结果。
上一候选的「已受理」在确认卡退场时平滑淡入；`63108d43` 的新规则让它在约 160 毫秒的退场期间保持透明，
卡片离场时直接跳到接近不透明。原因是 `styles.css` 的退场延迟选中了所有共用提示，而非仅保存变体。

1. 将新退场延迟限于已有的保存变体。保留保存提示的对齐结果，不改「运行一次」、移除、通知的提示布局或节奏。
2. 复用真实任务列表的「运行一次」流程，在原生用例对照卡片退场帧，确认「已受理」按原节奏淡入。
   在 `web/` 跑 `npm run typecheck`、`npm run build`，再跑新增定向用例和
   `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'a narrow save result uses the fixed toast placement'`。

证据见 `.git/validation-evidence/63108d4338610a2f3868730fab3a0d8f6fb91ac6/b-review/` 的
`narrow-toast.log`、`run-once-toast.log` 和连续帧记录。固定稿和产品文案未改。当前候选的剩余视觉及 T4 门禁仍由 B 完成。

**Slice 66 复评。** 清单、执行记录、开卡及表单内浏览沿用验收结论。三种保存待解除对现有「运行一次」提示的回归；
移除和运行一次的新版交互仍未交付。不启动下一 Task。

## B 上次固定稿复核

维持源码候选 `5f97243d45151f971395e4f85cd7592f7ea06c65`。通知读取拒绝仍留在原页，浏览器用例 12/12 通过；
自动化编辑保存收到 401 后，同一管理员重新登录能返回原卡取回草稿，无自动重发，原生用例 1/1 通过。

撤回 `054d2e81` 的文案返工要求。固定稿 `#preview` 已覆盖新配置切换失败，实页文案一致，不属于可补文案的缺失。
实页验证本次未发布、旧配置及草稿保留、恢复后由用户再次明确保存。固定稿与产品均不修改。

### P1 · 保存后的提示位置和文字区域没有按固定稿还原（AC-01）

复核范围 `247d436a..23babfd2`。管理员在 390×520 的任务列表新建「周末电影整理和节假日期间的原盘电影归档任务」，
保持停用并保存。两边收卡后提示文案逐字一致，但固定稿 `#preview` 在距视口顶部 12 像素处显示提示，
实页在 72 像素处；实页多出的关闭按钮将文字区域从 305 像素缩到 269 像素，任务名因此在不同位置断行。
实页保存反馈仍沿用原 `AutomationSuccessToast` 的位置和三列布局。

1. 从 `AutomationListPage` 的三个保存结果接入现有提示组件，在保存场景应用固定稿的提示位置、内边距和内容列，
   保持结果文案、提示时间、回焦及匹配行高亮机制。不要把预览脚本移入产品，不改离线稿，不改变通知、
   移除或运行一次的提示。
2. 在现有 Automation 原生用例中走同一新建入口，用 390×520 和固定稿相同的长任务名核对收卡后提示位置与断行，
   并确认任务生效、只写一次和焦点返回。以 1482×460 对照保存提示，确认不遮挡当前卡片或操作焦点。
   在 `web/` 运行 `npm run typecheck`、`npm run build`，再运行包含本轮新增用例的 Automation Python 浏览器定向测试。

**Slice 66 复评。** Outcome 1 的清单与执行记录、Outcome 2 的开卡与表单内浏览保留原验收结论。
Outcome 3 与 5 的三种保存已见一次写入、收卡回焦和稳定按钮，结果提示仍有上述布局差异。
Outcome 4 与 Outcome 5 的移除及运行一次待交付；不开下一 Task。

实页与固定稿截图和测量：`.git/validation-evidence/5f97243d45151f971395e4f85cd7592f7ea06c65/b-review-resumed/` 下的
`narrow-toast-*.png`、`narrow-toast-rerun.log`。同目录保留三种保存的明暗主题采样和回归日志。

## B 前轮复核与返工指导

**FIX REQUIRED，继续 Task 66.3。** 审查范围 `247d436a15852ac32f6cac8d103462de0cc7c696..fdacf4c0be37e7b4fb968804f1bc54210ad1e351`，其中 `fdacf4c0` 仅更新 B 的滚动验收用例。

### P1 · 通知列表的读取拒绝不应跳走

1. 沿 `NotificationListPage` 与 `shared/auth/form-sign-in.ts` 区分读取拒绝与明确操作收到的 401。读取拒绝继续由现有权限边界处理；只有现有命令明确发起重新登录时，才记录返回位置并进入正式登录。保留通知命令原有的回跳与重新选择方式，不改全局 401／403 处理。
2. 核对两条入口：通过通知列表地址进入，使用服务已拒绝的会话时，仍在通知列表看到 `Not authorized`，无可执行操作；在自动化编辑卡明确保存收到 401 时，走正式登录。同一管理员回到原卡取回草稿，核对后主动再次保存；登录及返回不重发原保存。三个自动化保存入口共用这条命令回跳路径，账号隔离和 403 行为不变。
3. 在 `web/` 跑 `npm run typecheck`、`npm run build`、`npm run test:e2e -- tests/e2e/notifications.spec.ts`，以及 `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 're-login keeps the name draft'`。保留通知的现有拒绝断言。

**实测。** 通知拒绝用例在 Base 通过、在候选失败。全量 Web E2E 347 通过、1 失败；Web 单测 2062 通过。两份真实 Python／Chromium 自动化 spec 80/80 通过，包含第二次保存超时后旧读回不覆盖提示、迟到响应不补写反馈，以及真实滚动、开卡和回焦。发布 wheel 实测和 Docker 发布安全验收通过。Python 全量共 2416 项，7 跳过、1 失败；唯一失败是本 Task 缺少测试归属标记，由 B 在本次文档修订补齐。固定稿其余视觉验收及后续候选的 T4 门禁归 B。证据见 `.git/validation-evidence/d5e6cdbed01ea38a17f221b095b070ea682cc471/b-review/`。

**Slice 66 复评。** Outcome 1 的清单和执行记录、Outcome 2 的开卡和表单浏览沿用已验收结果。Outcome 3 与 5 的三种保存已通过真实浏览器自动化用例，Task 仍受通知回归阻塞，固定稿验收未完成。Outcome 4 和 Outcome 5 中移除、运行一次待交付。不开下一 Task。

## 上轮 B 复核与返工指导

**FIX REQUIRED，继续 Task 66.3。** 独立审查
`247d436a15852ac32f6cac8d103462de0cc7c696..3da5c197fa92c41869cbafde8553811c92baf2ec`。
源码与测试候选为 `2f088e0fd9432009ae161d281d393f6d43d11586`，随后仅有 Task 交接变更。
连续两次保存均收到明确回执时，最新提示及高亮已通过复验。

### P1 · 第二次保存超时后，第一次的读回覆盖超时提示（Outcome 3、5，AC-02）

在新窗口打开第 21 条任务的编辑链接并登录，保存「周末电影整理」。它的单条读回还在等待时，
从可见列表编辑另一条为「每天整理剧集」并保存。第二次保存的回执一直未到，八秒后页面收卡并显示
「操作超时，请以实际页面为准」。第一条读回随后到达，右上角随即改成「已保存『周末电影整理』」，
第二次操作的超时结论消失。两条定义均已生效，浏览器各发送了一次 PUT。

1. 在 `AutomationListPage` 复用现有的保存交接序号。新保存到达八秒结论时接管反馈，
   旧保存的清单读回、按 ID 查询和手动核对均结束本次反馈交接。当前清单读回与退场沿用现有节奏，
   收卡后显示原有超时提示。
2. 在 `automation-lifecycle.python.spec.ts` 用既有连续保存旅程覆盖第二次保存超时。
   只控制实际已发出的读取和回执，在超时提示出现后放行第一条读回，再放行第二次迟到回执。
   核对超时提示保持、两次保存各写一次、超时后旧请求核对次数不再增长。保留连续确认成功及
   分页只读恢复用例。新用例标题包含 `[Task66.3] late paged readback`。在 `web/` 跑
   `npm run typecheck`、`npm run build` 和下列原生用例。

   ```sh
   npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'late paged readback|paged readback recovery|failed list re-read'
   ```

**B 实测。** 治理、完整区间差异检查和生产构建通过。两份真实浏览器 spec 共 79 项，78 项通过，
包含全部 25 项 Task 66.3 用例，以及分页与第一页恢复。第 21 条的已确认保存也在按 ID 读回结束前显示。
剩余一项滚动用例在 Base 和候选均只准备出 17 像素可滚距离，用例在开卡前要求超过 20 像素。
补入多条真实任务后，该用例仍等待旧版开卡提示。由 B 按现行合同补齐采样，保留对背景几何、滚动和回焦的验收。
第二次保存超时用例复现上述 P1。日志、脚本和截图见
`.git/validation-evidence/2f088e0fd9432009ae161d281d393f6d43d11586/b-review/`。
其余视觉及 T4 门禁继续由 B 验收。

**Slice 66 复评。** Outcome 1 的清单和执行记录、Outcome 2 的开卡和表单浏览沿用已验收结果。
Outcome 3 的分页恢复与连续成功通过复验，Outcome 5 的保存超时交接仍受阻。
Outcome 4 及 Outcome 5 的移除、运行一次待交付。

过往复核与交接见 `3da5c197:TASK.md`。

## Developer 交付 — READY FOR B REVIEW（最新超时接管保存反馈）

- 源码候选 `d5e6cdbed01ea38a17f221b095b070ea682cc471`，修正区间
  `cf1b7807..d5e6cdbed01ea38a17f221b095b070ea682cc471`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **超时取得同一交接归属。** 八秒结论也递增保存交接序号，并撤销前一次保存尚未完成的清单交接和分页待核对提示；
  旧保存的清单读回、按 ID 查询和手动核对在应用前检查序号，不再覆盖新超时提示、高亮或恢复入口。
  超时读回、收卡和原提示节奏保持不变。
- **实际验证（本轮约 17 分钟，测试墙钟约 4 分钟）。**
  - B 的 `newer-timeout.python.spec.ts`：1/1；第二次保存回执扣留、核对断开后出现「操作超时，请以实际页面为准」；
    放行第一条分页读回后提示仍为超时，两次定义均已生效、PUT 各一次、超时后核对次数不再增长。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'late paged readback|paged readback recovery|failed list re-read'`：4/4，20.8s。
  - 新增 `[Task66.3] late paged readback keeps a newer save timeout`。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：26/26，约 114s。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts`：71/71。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：99/99，46.5s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整两个 Python spec、全量安全与打包。Base 同现的 17px 滚动断言由 B 按现行合同补齐采样；
  其余视觉及 T4 门禁由 B 复核。

## Developer 交付 — READY FOR B REVIEW（读取拒绝与命令重新登录分离）

- 源码候选 `5f97243d45151f971395e4f85cd7592f7ea06c65`，修正区间
  `598ef566..5f97243d45151f971395e4f85cd7592f7ea06c65`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **只有明确命令触发正式登录跳转。** `authStore` 暴露“当前返回位置是否由命令显式记录”。
  `useNotificationFormSignIn` 仅在 rejected 且该标记存在时导航 `/`；读取拒绝继续由权限边界留在原页，
  全局 401／403 处理不变。命令仍先记录自己的返回位置，自动化编辑保存 401 的草稿恢复路径不变。
- **实际验证（本轮约 45 分钟，测试墙钟约 3 分钟）。**
  - `npm run test:e2e -- tests/e2e/notifications.spec.ts`（cwd `web/`）：12/12，20.2s；通知列表读取拒绝
    仍停在 `/operations/notifications` 并显示 `Not authorized`，无自动跳转。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 're-login keeps the name draft'`：1/1，4.2s；
    自动化编辑明确 401 后进入正式登录，同一管理员返回原卡取得名称草稿，核对后主动保存；未重发。
  - `npm run test -- run NotificationRouter.test.tsx`：77/77。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts`：71/71。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：99/99，46.8s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整 Python／Web 全量、视觉矩阵、安全与打包；由 B 在修正候选上完成剩余 T4 与固定稿验收。

## Developer 交付 — READY FOR B REVIEW（保存结果提示按固定稿）

- 源码候选 `63108d4338610a2f3868730fab3a0d8f6fb91ac6`，修正区间
  `51d09ddf..63108d4338610a2f3868730fab3a0d8f6fb91ac6`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **保存反馈使用独立变体。** 三个保存入口的提示在 390×520 下距顶部/右侧 12px、宽 366px、
  内容列约 305px、无额外关闭按钮，任务名按固定稿断行；成功、拒绝/读取失败、超时提示均沿用该保存位置。
  通知、移除和运行一次继续使用原提示布局与关闭按钮。
- **保持机制。** 结果文案、提示时间、回焦和完整匹配行高亮不变；仅成功/超时保存结果标记 `variant: "save"`。
- **实际验证（本轮约 32 分钟，测试墙钟约 6 分钟）。**
  - 新增 `[Task66.3] a narrow save result uses the fixed toast placement and text width`：390×520、长任务名；
    实测 `[12,12,366,68]`、内容宽 305、关闭按钮 0、只写一次、任务生效。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：27/27，约 114s。
  - 旧 `deadline.python.spec.ts`：1/1，36.2s；三卡超时保持进度、关闭帧提示和回焦不变。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts`：71/71；`NotificationRouter.test.tsx`：77/77。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：99/99，49.1s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整 Python／Web 全量、全部视觉矩阵、安全与打包；由 B 在修正候选上完成剩余 T4 与固定稿验收。

## Developer 交付 — READY FOR B REVIEW（保存退场延迟不再影响运行一次）

- 源码候选 `7d3517e2dab4a6202a2cd980ee06ecd3ea7c352b`，修正区间
  `1fc40d52..7d3517e2dab4a6202a2cd980ee06ecd3ea7c352b`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **退场延迟限定保存变体。** `html:has(...exiting) .mf-automation-success-toast` 改为
  `.mf-automation-success-toast.is-save`。运行一次、移除和通知提示恢复原有进场／退场节奏，
  保存提示的 12px 对齐与无关闭按钮布局保持。
- **实际验证（本轮约 10 分钟，测试墙钟约 3 分钟）。**
  - 新增 `[Task66.3] a run-once receipt keeps the shared toast entrance`：任务列表真实「运行一次 → 确认运行」
    收到 202；「已受理」100ms 后透明度大于 0.1（旧全局延迟会为 0），关闭按钮仍在。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'a narrow save result uses the fixed toast placement|run-once receipt keeps the shared toast entrance'`：2/2，4.3s。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：28/28，约 120s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑完整 Python／Web 全量、全部视觉矩阵、安全与打包；由 B 在修正候选上完成剩余 T4 与固定稿验收。
