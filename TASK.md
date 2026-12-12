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
`247d436a15852ac32f6cac8d103462de0cc7c696..1fe1ad8a5486781db2b83d1697a8f349375f90fa`。
源码候选 `1d6c1512932a553511af936a3047080ebcc99ff4`。上轮指导和本轮交接见 `1fe1ad8a:TASK.md`。

1. **P1，八秒到期只结束核对。** 从「自动化 → 编辑」把「周末整理」改名并保存。延迟交付实际保存和核对的响应，
   到时浏览器取消了 PUT，清单仍读到了已保存的新名称。将 `command-submission.ts` 的取消信号只传给
   `verify` 下的 `readAutomationPublication` 和 `readAutomationCopy`，让三张卡的写请求独立完成。
   到时收卡、提示超时，核对停止，写请求保持一次，迟到回包不再改变页面。保留明确回执到达后零新增核对。
2. **P1，只高亮与本次保存相符的行。** 第一页启用「电影整理」，另一页随即改成「剧集整理」并停用。
   第一页提示已区分两次修改，但把「剧集整理」标绿。将 `completeSaveHandoff` 中的高亮放到完整匹配分支。
   复制丢回执时用已确认的副本 ID 和本次冻结的完整副本内容比对。实测另一页只把副本上限从 5 改为 9，
   服务核对已返回 `modified`，页面仍只提示副本已保存，并把上限为 9 的行标绿。验收时两条旅程均应说明后续修改，
   高亮只出现在读回值一致时。
3. **P1，收卡时告知已确认的保存结果。** 在 390×520 复制任务，保存已经成功，清单慢读时收卡后仍无提示。
   清单读回立即启动，收卡时即可说明已保存的事实。若当前值稍后读到有变化或读取失败，在同一提示中更新现状。
   编辑停用任务并打开定时计划，读回一致时使用固定稿的 `已保存并启用「任务名」。` 模板，
   保留原本已启用时的普通保存反馈。

**开发与验收。** 沿上方 Web 定向命令和 `automation-lifecycle.python.spec.ts` 覆盖上述操作。
从登录、侧栏、清单发起，核对浏览器请求结束方式、提示出现时机、当前行与实际生效值。
复跑该文件中编辑启用、丢回执新建／编辑／复制和窄窗复制用例。按固定稿同步旧的「已核对」前缀断言，
保留原请求归属、写入次数和实际结果断言。按钮取样按实际可见标签核对，现有 `textContent` 把隐藏的
「正在保存」也算进了空闲文字。共享时序同时回归通知消费者。

**B 复验。** 治理、完整区间差异检查和生产构建通过。Chromium、真实 Python 和隔离 SQLite 下，
普通慢保存只写一次，收到 200 后约 1 毫秒开始读清单，后续零核对。移除后拒绝、无关换版、重新登录和同值丢 409
四条旅程通过。双页提示已区分先后保存。独立原生复验确认以上三项阻塞。现有启用、丢回执创建与窄窗复制用例
分别停在启用文案、旧核对前缀和按钮取样。首次独立脚本提前刷新导致开卡等待，改在收卡后刷新复跑。
慢读复跑已排除上次创建提示。测试墙钟约 115 秒，低于本轮总耗时一半。日志和截图见
`.git/validation-evidence/1d6c1512932a553511af936a3047080ebcc99ff4/b-save-review/`。B 在修正候选上完成其余原生、视觉和 T4 门禁。

**Slice 66 复评。** Outcome 1、2 的清单、执行记录、五类开卡和表单内浏览沿用既有验收。
Outcome 3 和 5 的三个保存入口按上述指导修正。Outcome 4 和 5 的移除、运行一次提交与恢复待交付。

## Developer 交付 — READY FOR B REVIEW（独立写入、匹配高亮与及时提示）

- 源码候选 `4b15712552033b4183e59747463eda2570af1994`，修正区间
  `8a6f43c9..4b15712552033b4183e59747463eda2570af1994`，Task Base 不变。
  仅本地提交，未推送、未发布；既有 `AGENTS.md` 改动保持未暂存。
- **八秒到期不取消写入。** `command-submission.ts` 的取消信号只交给 `verify` 下精确的
  `readAutomationPublication`／`readAutomationCopy`；三个保存入口的实际 PUT／POST 独立完成。
  首个明确回包或可信证据仍立即停止回执查询和八秒计时。B 的四条原生复验全部通过：
  超时后 PUT 无 `requestfailed`、回执后无新增核对、双页当前提示、丢回执副本上限变化。
- **只高亮本次保存完整匹配的行。** `completeSaveHandoff` 仅在读回文档与确认保存内容完整一致时设置高亮；
  后来改名／停用、移除、读回失败都不再把当前行标绿。复制丢回执改用本次冻结的完整副本候选比对；
  只改上限为 9 时提示先后结果与当前值，行不高亮。
- **收卡即说明已确认保存。** 当前清单仍在读时，收卡先显示确认的保存事实；同一提示随后由唯一当前读回
  更新为一致、已变更或读取失败。编辑停用任务打开定时计划且读回一致时使用
  `已保存并启用「任务名」。`；原本启用时保留普通 `已保存「任务名」，当前启用。` 反馈。
- **按钮取样按可见标签。** 共享取样改为按钮 `aria-label`（空闲／正在保存的真实可见词），
  不再把 DOM 中隐藏的「正在保存」并入空闲文字；同时同步旧的「已核对」前缀断言。
- **实际验证（本轮约 60 分钟，测试墙钟约 8 分钟）。**
  - B 的独立 spec 复跑：4/4，24.2s；超时无 PUT 取消、匹配行高亮且回执后零核对、双页当前提示不误高亮、
    丢回执副本上限变化不误高亮。
  - `npm run test -- run AutomationCreateDialog.test.tsx AutomationLifecyclePage.test.tsx AutomationListCopy.test.tsx automation-receipt.test.ts notification-submission.test.ts automation-form-draft.test.ts NotificationRouter.test.tsx`（cwd `web/`）：147/147。
  - `npm run test:e2e -- --config=playwright.python.automation.config.ts --grep 'Task66[.]3'`：12/12，约 66s。
  - 指定旧原生用例（编辑启用、丢回执新建／复制、窄窗复制、提交中离开、窄窗编辑）：6/6，23.6s。
  - 两个完整 Python e2e 文件：65/67。`keeps the close choice reachable from every close entry` 在整文件顺序下
    一次焦点失败（单跑通过）；`opens create and edit cards from a scrolled list...` 仍在既有 `targetY > 20`
    布局断言失败（当前该屏可滚动 17px），两条均非本轮保存路径改动；需 B 在完整门禁中判定。
  - `.venv/bin/python -m unittest tests.test_automation_definition_publication tests.test_v2_automation_lifecycle`：98/98，51.4s。
  - `typecheck`、`lint`、`format:check`、`build`、治理和 `git diff --check`：通过。
- **剩余风险。** 未跑明暗主题／桌面／390×520／1482×460 视觉矩阵、减动效逐帧截图和 T4 全量、安全、打包；
  上述两条完整 spec 失败仍未修复，由 B 以修正候选完成门禁并判定。
