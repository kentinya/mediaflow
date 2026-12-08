# Task 65.2 — Webhook 新建、编辑与可编辑复制

依据：[Slice 65](SLICE.md) Outcome 2、Outcome 1 的「复制」行内入口、Outcome 3 的三个表单提交反馈、
Outcome 6 的表单退出与登录续转；验收 AC-01/02 的相应部分。[开发流程](docs/development-workflow.md)规定测试分工。
Task 65.1 已 PASS，验收与 Slice 六项复盘见 `208df992d6a939cd8f9aa6da174130508de74b85:TASK.md`。

```text
Task ID: 65.2
Task Type: SLICE
Parent Slice: 65
Status: FIX REQUIRED
Task Base: 208df992d6a939cd8f9aa6da174130508de74b85
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。Developer 按本 Task 实施，完成受影响测试后交 B 独立评审。
Task Base 不变；激活前 `main` 的 HEAD 为 `370b932972041adb2d874d19b0f02199a9efe4c2`，
当时工作区与暂存区干净，规划和激活提交仅变更了 `TASK.md`。

## Developer 返工交接 — READY FOR B REVIEW

- 本轮从干净的 `main@9cb0f04cb3123fd2f2993ba12b937e77e1684c1a` 开始。
  源码候选：`4b9eb3d141e87ac25b52d173ee3c0a2d1aedd6dd`；原 Task Base 不变。
- 三卡的四个订阅事件在 390×520 保持两列。新建和编辑把「发送签名测试」移到固定底栏，与「取消／保存」同屏，
  保留原测试请求与结果；复制保持固定停用，无测试按钮，窄窗标识符与密钥上下排，折叠区可滚动查看。
- 成功、明确移除和未知超时收卡先播放既有 160ms 退场，再回清单显示短提示、读回和回焦；退场期间仍锁定，
  减动效跳过动画。影院深色 390×520 实测三卡约 0.50 秒显示等待、2.50 秒开始退场、2.67 秒卸载。
  原 8 秒核对窗口、401 续转及迟到回包不重发保持不变。
- 受影响验证：真实生产资产 Chromium／Python API／SQLite 的 19 条非稿面回归通过；最终稿面矩阵 6/6（两主题、
  桌面／390×520／1280×380，共 18 次表单保存）。首轮 23/25，两个失败把窄窗复制的折叠项误要求为首屏可见；
  参考稿需滚动到该项，修正为验证滚动、键盘展开及固定底栏，复跑矩阵 6/6。两批产品验证墙钟合计 126 秒。
  Python 通知 37/37、配置对象 70/70、Storage 兼容 5/5；Vitest 115/115。治理、差异、类型、变更文件 ESLint／Prettier、
  生产构建通过，构建仍有包体积提示。
- 命令、结果、固定稿与产品截图、连续退出时间记录、源码和产物 SHA-256：
  `.git/validation-evidence/4b9eb3d141e87ac25b52d173ee3c0a2d1aedd6dd/task65.2-developer/`。
  窄窗立即打开下一卡时，上一条短提示仍可短暂遮到标题；本轮未调整既有提示寿命。全量 T4、独立视觉确认和打包门禁交 B。

## B 独立复核 — FIX REQUIRED

- 完整复核 `208df992d6a939cd8f9aa6da174130508de74b85..faa5e35d00f3bf339654b845f985a61b33afdbae`。
  `main` 开始干净；源码候选为 `4b9eb3d141e87ac25b52d173ee3c0a2d1aedd6dd`，之后只改了交接文档。
  上轮结论见 `9cb0f04c:TASK.md`，Developer 本轮交接见 `faa5e35d:TASK.md`。
- **上轮两项已修复。** 生产 Web／真实 Python API／临时 SQLite，影院深色 390×520 三卡四个事件保持两列，
  新建和编辑的签名测试与取消、保存同屏；复制没有测试按钮。约 1.2 秒回包时，三卡都在等待后播放 160ms 退场，
  然后回清单读取 Active。通透浅色 1280×380 减动效按预期跳过退场。现有定向 Playwright 测试 2/2。
- **开下一张卡时，上一次保存提示遮挡卡头（AC-01）。** 影院深色 390×520，管理员登录后从侧栏进入「通知」，
  新建 Webhook 并保存；成功提示出现、清单读回新行后，立即点该行「编辑定义」。产品里上一条提示挡住标题后半和
  右上角关闭图标，但不拦截点击。固定稿在点「编辑定义」时撤下上一条提示，编辑卡进场即可读到完整标题和关闭图标。
  原因是 `26a3fb24` 将保存提示移到卡片上层显示，清单在开子卡时仍保留提示，等 4 秒计时结束才清除。
- 已通过治理、完整候选差异空白检查和生产构建（仍有包体积提示）。两边同数据截图、位置记录、复现日志见
  `.git/validation-evidence/4b9eb3d141e87ac25b52d173ee3c0a2d1aedd6dd/b-task65.2-review/`。
  首次探针用了旧编辑标题，属测试定位错误；修正后复现，开卡动画结束后截帧仍遮挡。浏览器运行合计 39 秒。
  已实证阻塞，未跑全量 T4、两主题三视口逐态终验和打包门禁。

### 返工开发指导（同一 Task）

1. 在通知清单开卡入口清除上一条清单命令结果短提示，对齐固定稿的 `openCard → dismissToast` 顺序：
   开始读取下一张卡前撤下提示，返回清单不恢复它。停留清单时仍按原时长显示；不要移位置、缩短整个清单提示的
   寿命或等待提示消失才开卡。不改保存、回执核对、Active 读回、回焦或其他页面。
2. 在现有生产资产 Playwright 矩阵复用「新建 → 保存 → 清单显示成功和真实新行 → 立即打开该行编辑」，
   断言点击前提示可见、编辑卡开出时上一条提示已消失；390×520 两主题核对标题和关闭图标完整。
   再核对编辑或复制保存后可直接开下一张卡，并保留现有签名入口布局、保存退场和减动效测试。
   不新增过程工具。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 已通过两个页签、详情、分页与开卡；复制入口已接通。行内发送测试／启停／删除待交付。 |
| 2 新建／编辑／复制 | 前轮通过并发移除、旧清单与精确定位。本轮通过三卡两列、底栏布局与成功退场的定向复验；保存后连开编辑卡仍遮挡卡头，阻塞终验。 |
| 3 启停／删除与配置提交反馈 | 三卡的慢保存按钮等待与退场已复验；上一条结果提示未在开下一卡时撤下。行内启停／删除待交付。 |
| 4 两种签名测试 | 表单测试入口已移到底栏；两种测试的确认、结果分类、超时及恢复待交付。 |
| 5 查看投递与安全恢复 | 65.1 已通过只读详情；恢复确认、并发状态与丢回执处理待交付。 |
| 6 退出、登录与稿外状态 | 前轮通过三卡正式登录续转；本轮通过矮窗减动效。后续卡头遮挡待修，全视口终验及其他命令随对应 Task 完成。 |

下一步：Developer 修复同一 Task，原 Base、High／T4 不变，不开下一 Task。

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
