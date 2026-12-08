# Task 65.2 — Webhook 新建、编辑与可编辑复制

依据：[Slice 65](SLICE.md) Outcome 2、Outcome 1 的「复制」行内入口、Outcome 3 的三个表单提交反馈、
Outcome 6 的表单退出与登录续转；验收 AC-01/02 的相应部分。[开发流程](docs/development-workflow.md)规定测试分工。
Task 65.1 已 PASS，验收与 Slice 六项复盘见 `208df992d6a939cd8f9aa6da174130508de74b85:TASK.md`。

```text
Task ID: 65.2
Task Type: SLICE
Parent Slice: 65
Status: READY FOR B REVIEW
Task Base: 208df992d6a939cd8f9aa6da174130508de74b85
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。Developer 按本 Task 实施，完成受影响测试后交 B 独立评审。
Task Base 不变；激活前 `main` 的 HEAD 为 `370b932972041adb2d874d19b0f02199a9efe4c2`，
当时工作区与暂存区干净，规划和激活提交仅变更了 `TASK.md`。

## B 独立复核 — FIX REQUIRED

- 已审完整 Task Base `208df992d6a939cd8f9aa6da174130508de74b85` 到提交时 HEAD
  `5c98ad2cc775779f69b79bc9b715a51192ce25da`；产品候选
  `9d619a122a2b19d603ce0c980cb98eb09e2df9bf` 到该 HEAD 仅变更 `TASK.md`。
  [Developer 交接](https://github.com/kentinya/mediaflow/blob/5c98ad2cc775779f69b79bc9b715a51192ce25da/TASK.md#developer-交接)。
  复核开始时 `main` 工作区与暂存区干净。
- 生产资产 Web 构建通过（仍有包体积提示）；真实浏览器／Python API／SQLite 的 4 条既有用例通过，
  其中可编辑复制确认只写停用副本、不改源；另外三条分别确认了仍打开详情、仍走编辑旧核对流程、
  新建丢回执后错报为「已保存停用副本」的路径，原断言不能算本 Task 通过。
- 独立浏览器复现失败：从侧栏新建并保存，服务端已写入，浏览器第 8 秒提示超时回到清单，
  清单已能读到新定义；放行原响应后页面仍被跳转到新定义详情。
- 兼容 Storage 生命周期套件：Base 5/5 通过；候选 4/5 通过，既有 API 创建 Storage 后复制返回
  409 而非 200。治理与完整差异空白检查通过。本轮定向运行约 22 秒；全量 T4 和稿面终验留待修复候选。
  日志与原生 trace：`.git/validation-evidence/9d619a122a2b19d603ce0c980cb98eb09e2df9bf/b-task65.2-review/`。

### 返工开发指导（同一 Task）

1. **三张表单共用一次提交结果。** 在新建、编辑、复制都先保留原请求核对信息，再发一次写入；
   保留失败则留卡、零写。让 HTTP 回包和原请求核对只通过同一计时结果更新界面；移除
   `NotificationNewPage`、`NotificationCopyPage` 中绕过窗口的 mutation 回调，以及新建和编辑跨刷新、
   重连恢复旧核对的路径。管理员点保存后锁定输入和退出，前 0.5 秒不显示进度，之后只在主按钮转圈，
   转圈至少 2 秒；窗口内没有确证时到 8 秒收卡。已发请求继续执行，窗口外无旧核对、补提示或跳页。
   401 走正式登录、同管理员回表单核对草稿后显式操作；403 留在已登录状态。明确未写入按原因给出修正或部署恢复，
   不把普通传输错误当作已回滚。
2. **让管理员核对真实发布的变化。** 在通知打开编辑或复制后，如果另一个会话从系统设置发布完整配置，
   后端按同一 Active 区分「仍存在，但配置换版」和「目标／源已经移除」。现在版本检查先走，移除分支只有
   请求直接指向已经没有该对象的当前版本才会到达，不能代表开卡后被删。修正真实发布路径及原请求回执的分类；
   明确移除收卡提示「本次未保存」并重读。仍存在则留输入、只读「核对当前配置」；比较表单打开时的完整目标／源，
   包括启用状态。没变才能在核对过的基线显式重存；已变请关闭后重开。新建换版也须显式核对，别自动换版写入。
3. **成功回到真实清单。** 快回包与窗内审计确证走相同交接：新建收卡并置顶，编辑收卡，复制紧跟源并定位高亮。
   按实际动作给右上角短提示，不把新建说成复制。以读回的当前 Active 为准；若目标超出清单上限，用既有详情读
   精确目标，不用提交内容拼接；等真实行到达再定位。清单读失败仍保留已知成功，标记旧读并只重读。
4. **把复制改动收回到 Webhook。** 修正 `service_api.py` 的共享对象复制分派：非 Webhook 保持原对象类型和
   行为；重复 ID 的 Webhook 专用错误只用于 Webhook。可编辑与旧式 Webhook 复制共用既有运行态发布入口
   （候选运行绑定准备、精确 Active 发布、发布后切换），继续强制副本停用且不改源。用既有 Storage 兼容用例
   验证创建后能连续复制，不只检查通知测试。

用现有正式登录和 Python 浏览器夹具改接旧断言。至少覆盖三卡保存和失败回卡、慢回包刚露出进度后的最短展示、
8 秒后回包不跳页／重读／重发、另一个会话换版与移除、成功但清单读失败及清单上限。保留真实 Active、
精确核对和零重放断言；不用新增测试工具。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 已通过两页签、详情、分页与开卡；本候选增加可编辑复制入口；行内发送测试／启停／删除待交付。 |
| 2 新建／编辑／复制 | 共用字段和只写停用副本已接通；三条完整保存旅程、换版／移除、真实清单交接仍受上述问题阻塞。 |
| 3 启停／删除与配置提交反馈 | 本 Task 三种表单提交反馈未通过；行内启停／删除的按稿确认与提交未交付。 |
| 4 两种签名测试 | 既有测试入口仍在；按稿确认、结果分类、超时与恢复待交付。 |
| 5 查看投递与安全恢复 | 65.1 已通过只读详情；按稿恢复确认、并发状态与丢回执待交付。 |
| 6 退出、登录与稿外状态 | 65.1 已通过读卡回焦与减动效；三表单的新提交及登录续转随本 Task 验收，其他命令随各自交付。 |

下一步：Developer 修复 Task 65.2，保留 Task Base、High／T4。B 复验后再决定下一 Task。

## Developer 返工交接

```text
Candidate: 工作区候选（未提交）；Task Base 208df992，返工起点 8e077f29
Status: READY FOR B REVIEW
```

**按 B 的四条返工指导实施**

1. **三张表单共用一次提交结果。** 新建／编辑／复制都先保留原请求核对信息（主体、动作、目标、复制源、
   基线），保留失败则留卡、零写；发送后由同一 `startNotificationSubmission` 计时结果更新界面。移除了
   `NotificationNewPage`、`NotificationCopyPage` 的旁路 mutation 回调，以及新建、编辑跨刷新／重连恢复旧核对的
   路径（`notification-publication.ts` 只剩请求身份的生成与一次性保留，读回函数已删除）。点保存后锁定输入与
   退出，前 0.5 秒无进度，之后只在主按钮（`Button` 的 `progress`）转圈并至少 2 秒；8 秒无确证收卡，
   已发请求不取消，窗口外无旧核对、补提示或跳页。401 走正式登录续转（同一管理员回表单核对草稿后显式操作），
   403 留在已登录状态。
2. **核对真实发布的变化。** 开卡后另一个会话发布后，后端按同一 Active 区分换版与移除：换版走
   `configuration_version_conflict`，编辑／复制目标已不在当前 Active 走 `webhook_definition_not_found`
   （`active_preserved`、`sideEffects: none`，并写该请求的 `settings_outcome` 未提交回执）。卡内用
   「核对当前配置」只读：目标／源未变则采用实际核对过的基线并可显式重存；已变则要求关闭后从清单重开；
   移除分支收卡提示「本次未保存」并重读。新建换版也必须显式核对后才可保存。
3. **成功回到真实清单。** 三卡成功统一走 `notification-form-result.ts`：收卡、右上短提示（新建／保存／
   复制各自的措辞）、按读回结果放置（新建置顶、复制紧跟源）、高亮实际读回的行；清单读失败保留已知成功
   结论并标旧读、只提供重读；超出清单上限的行不伪造，改用既有行/详情入口。
4. **把复制改动收回 Webhook。** `service_api.py` 的共享 copy 分派改为：非 Webhook 仍走原对象复制路径
   （`_publish_configuration_object`，保留原类型与运行态发布）；只有 Webhook 使用表单副本发布。
   Storage 兼容用例恢复创建后连续复制。

**本轮实际验证**

| 命令（cwd） | 结果 |
|---|---|
| `python3 scripts/check_governance.py`（根） | PASS |
| `git diff --check`（根） | 无输出 |
| `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py` | 36 项通过（新增编辑对象移除与换版分类） |
| `.venv/bin/python -m unittest discover -s tests -p test_configuration_objects.py` | 70 项通过 |
| `.venv/bin/python -m unittest discover -s tests -p test_guided_storage_lifecycle.py` | 5 项通过（创建后连续复制恢复） |
| `.venv/bin/ruff format --check mediaflow tests` / `ruff check mediaflow tests` | 316 文件已格式化 / All checks passed |
| `npm run typecheck`（web） | 通过 |
| `npm run test -- run`（web） | 124 文件 1990 项通过 |
| 改动 Web 文件 ESLint 与 `npm run format:check` | 无告警 / 全部匹配 |
| `npm run build`（web） | 通过（仍有既有包体积提示） |
| `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.2|Task63\.3|Task63\.5' --output=test-results/65-2-developer` | 8 项通过 |

浏览器证据在 `web/test-results/65-2-developer/`（已忽略）。

**剩余风险 / 待 B 判断**

- 未保留跨刷新的旧回执核对（按返工指导第 1 条移除），只保留未保存输入；刷新后一律读当前状态。
- 进度的 0.5／2／8 秒节奏由 `notification-submission` 计时，未新增真实计时探针，实际等待边界仍需 B 用真实
  浏览器连续帧核对。
- 清单仍有既有 100 条上限：超出上限的副本不伪造行，只能从既有行／详情入口查看，未新增精确读回。
- 未执行全量 Python／打包／Docker 与跨主题三视口终验（按工作流属 B）。

## Goal

管理员从侧栏「通知」新建、编辑或复制 Webhook，在卡内核对并修改设置，再明确保存。保存成功后回清单，
看到真正生效的定义；校验或换版时知道如何修正；回执未到时不会自动保存第二次。

[新建](web/src/features/operations/NotificationNewPage.tsx)和[编辑](web/src/features/operations/NotificationEditorPage.tsx)已经能直接发布，
但仍用旧表单和跨刷新核对流程；[查看定义](web/src/features/operations/NotificationDetailPage.tsx)的复制一点击就写入，
没有预填表单。延用既有对象发布、权限、退出保护和 65.1 开卡行为。

## Implementation Scope / 开发指导

1. **接表单。** 从固定稿 `#preview` 对齐新建、编辑与复制。复用通知的现有表单校验、路由下的开卡和退出确认；
   继续支持既有新建和编辑深链。按稿组织标识符、密钥环境变量名、HTTPS 地址、启用、四个订阅事件和折叠「超时与重试」。
   在定义行接「复制」并让旧复制入口改走同一表单，不保留直接写入的浏览器旁路。读精确源后预填，给可改、合法的副本 ID；
   副本固定停用、无签名测试，打开和放弃都不写。编辑 ID 不可改；新建和编辑保留现有独立签名测试，测试不是保存条件。
2. **接发布。** 在 `service_api.py` 的 Webhook 新建／编辑和现有 `/objects/webhooks/{source}/copy` 扩展表单提交，
   保留旧 API 请求和响应。沿用 `ConfigurationObjectService.publish_object` 的锁、精确 Active 检查与原子发布。
   可编辑复制在同一次发布检查源存在、目标唯一和本地字段，服务端强制停用，只写副本，不改单独的源或兄弟定义。
   在同一发布基线下区分重复 ID、字段无效、换版和对象／源已移除；已知本地写入失败给部署恢复动作，不把一般网络失败判为未提交。
3. **接原请求反馈。** 在发写请求前保存绑定操作者、动作、目标、复制源及基线的核对信息；失败则留卡、保留输入、零写。
   复用 `notification-publication.ts` 的身份管理及现有服务端审计回执；参考 [Storage 的提交计时](web/src/features/storage/storage-form-feedback.ts)。
   从最终点击起锁定输入和提交意图；前 0.5 秒无进度，慢时仅主按钮转圈且至少 2 秒；8 秒内只认原请求明确的成功或失败，
   不能以当前值相同、记录缺失或后来发布替代。成功、失败的核对要绑定原动作、对象及操作者，不把其他表单的回执当作自己的。
   无确证到 8 秒收卡，只提示「操作超时，请以实际页面为准」；停止旧回执读取，不取消已发写请求。
   刷新和重开只读当前状态，不补旧提示、不重放。明确 401 使用正式登录续转，同一管理员回表单核对后显式操作；
   403 保持登录，呈现无权状态。登录续转不延长原请求核对窗口。
4. **接结果。** 字段或重复 ID 错误留输入、展开出错设置。换版留卡，用「核对当前配置」只读；
   对象或复制源未变时使用实际核对过的基线等待显式再保存，已变则提示关卡从清单重开。
   保存时被服务端明确拒绝为编辑目标或复制源已移除，收卡提示「本次未保存」并刷新；开卡读不到仍是读取失败。
   成功收卡、短提示并读真实 Active 清单；新建置顶，复制接在源后，定位高亮实际读回的定义。
   清单仍有现有条数上限；必要时用既有定义详情精确读目标，不能用表单内容拼出成功行或无界补抓。
   读回失败保留已知发布结论并标旧清单，只提供重读；实际 Active 又变化时以最新读数为准。

## Acceptance Criteria

- 从正式登录后的通知清单完成三种表单。两主题、桌面、390×520、矮窗对照稿内开卡、保存节奏、退场、短提示和清单更新；
  支持键盘、回焦、减动效和脏表单独立退出确认。复制可先改地址、事件与 ID 后保存；取消零写，成功只新增停用副本。
- 三种保存都走现有本地原子发布；没测或测试失败也可合法保存。只读令牌无写权；核对 Active、审计、原 Task pins，
  保存不查部署密钥、不外发、不建投递或媒体 Task。失败不显示为生效。
- 用两个正式会话验证重复 ID、无关发布换版、目标或源被改／移除和旧在途请求不能覆盖新 Active。
  明确失败、401/403、核对信息保存失败与未知超时各有上述实际恢复动作。
- 按请求计数验证提交只发一次；在 8 秒内分别核对丢回执后已发布、明确未发布、无证据；
  超时后刷新／重开无旧核对、提示或写入。成功后的清单读回失败仍保留成功结论，重读不写。

## Required Tests

### Developer — 受影响测试

- 根目录：`python3 scripts/check_governance.py`、`git diff --check`；
  `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`、
  `.venv/bin/python -m unittest discover -s tests -p test_configuration_objects.py`、
  `.venv/bin/python -m unittest discover -s tests -p test_guided_storage_lifecycle.py`。
  覆盖编辑复制、Storage 旧 API 兼容、精确基线、权限、原请求审计及本地发布失败。
- `web/`：`npm run typecheck`；
  `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-opening.test.ts src/entities/operations/notification.test.ts src/shared/api/api-client.test.ts`；
  对改动 Web 文件运行 ESLint 与 Prettier 检查。覆盖三表单输入、续转、核对窗口及零重发。
- `web/`：`npm run build`，真实用例标 `[Task65.2]` 后用
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.2|Task63\.3|Task63\.5' --output=test-results/65-2-developer`。
  复用现有正式登录、SQLite 配置与受控读写响应；原跨刷新核对用例按新 8 秒合同改接，保留对原请求和零重发的断言。

### B — 独立验收

- 复查真实 API／SQLite 的三条发布及跨会话旅程，使用上面的生产资产浏览器命令，输出到候选证据目录；
  对照固定稿两主题三视口、关键连续帧，独立对账原请求、Active、审计和零外发／媒体写入。
- 按[共享门禁](docs/development-workflow.md#shared-full-regression-commands)执行适用的 T4 全量回归、
  权限／持久化／并发、生产资产和打包验证；只由 B 跑全量。

## Non-goals

不实现行内启停／删除、清单与表单签名测试的交互重做、投递恢复重做。不换发布协议，不改权限、数据库结构、Worker 或共享 Shell。
