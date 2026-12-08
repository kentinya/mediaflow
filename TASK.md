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

- 返工起点为干净的 `main@dac59101a1bb0a5ba140e606dd9be9c305baf9e7`；
  源码候选 `de576e2ea711e31ab4cd9209ea02df825a9b7ef7`，原 Task Base 不变。
- 从 Webhook 清单进入新建、查看、编辑或复制时，开始加载前撤下上一条结果提示。留在清单仍按原 4 秒显示；
  关卡回清单不恢复旧提示。不改保存、回执核对、Active 读回和回焦。
- 生产资产 Chromium／Python API／SQLite 覆盖新建保存后立即编辑、编辑保存后立即复制、复制保存后键盘查看并关闭回焦。
  两主题的 390×520 截图确认标题和关闭图标无旧提示遮挡；继续验证桌面、矮窗、签名入口布局、退场及减动效。
- 受影响浏览器用例按最终结果 23/23：首批 22/23，深色矮窗原几何断言分两帧采样导致失配；
  改为同帧测量，保留布局断言，复跑深色矮窗及浅色窄窗 2/2，产品资产没有变化。
  Vitest 115/115；Python 通知 37/37、配置对象 70/70、Storage 兼容 5/5。治理、差异、类型、
  变更文件 ESLint／Prettier 和生产构建通过。两批验证墙钟合计 78 秒。
- 命令、原始结果、两主题窄窗保存及开卡截图、产物摘要见
  `.git/validation-evidence/de576e2ea711e31ab4cd9209ea02df825a9b7ef7/task65.2-developer/`。
  构建仍有包体积提示；全量 T4、独立视觉终验及打包门禁交 B。

## B 独立复核 — FIX REQUIRED

- 完整复核 `208df992d6a939cd8f9aa6da174130508de74b85..05ed2a2a`；`main` 开始干净。
  源码候选为 `de576e2ea711e31ab4cd9209ea02df825a9b7ef7`，候选以后只变更交接文档。
  上轮决定见 `dac59101:TASK.md`，本轮 Developer 交接见 `05ed2a2a:TASK.md`。
- **上轮卡头遮挡已修复。** B 重建生产资产，以真实 Python API／临时 SQLite 运行 23 条通知旅程，23/23 通过。
  两主题三视口中，新建保存后立即开编辑、编辑保存后立即开复制、复制保存后用键盘开查看时，旧提示已撤下，
  标题和关闭按钮完整可见；关闭后回焦，不恢复旧提示。回归也覆盖慢保存退场、401、并发移除、旧清单和迟到回包。
- **窄窗的换版拒绝发生在视野之外（AC-01/02）。** 390×520，管理员从「通知」打开已有 Webhook，展开
  「超时与重试」，滚动到重试字段并修改最大尝试次数。另一正式会话先保存同一定义；原会话点「保存」收到真实
  409，输入保留，底栏出现「核对当前配置」，但屏幕内没有「配置已更新，未保存」及说明，需滚回顶部才读得到。
  固定稿同状态在卡内可视区上缘显示拒绝和下一步，仍保留表单滚动位置。本轮独立对照 1 条复现失败。
  该差异在 `011c0ab4` 对齐三种保存结果时保留为滚动正文最上方的横幅，没有按稿放在卡内可视区。
- 治理、完整差异空白检查和生产构建通过（构建仍有包体积提示）。日志、对照截图、裁剪位置及复现证据：
  `.git/validation-evidence/de576e2ea711e31ab4cd9209ea02df825a9b7ef7/b-task65.2-review/`。
  浏览器运行合计 71 秒；已证实阻塞，未跑全量 T4、其余逐态视觉终验和打包门禁。

### 返工开发指导（同一 Task）

1. 按固定稿调整新建／编辑／复制的换版保存反馈：把「配置已更新，未保存」和核对说明放在卡内可视区上缘，
   不让反馈随表单正文滚出视野，不跳回滚动顶部。保留输入、原滚动位置、固定底栏，按稿提供可聚焦的关闭提示；
   「核对当前配置」仍是只读，核对后按源是否变化决定能否显式重存。字段级校验仍留在相应字段，不改发布或换版规则。
2. 复用现有两个正式会话的编辑测试，390×520 先滚到展开的「超时与重试」底部再保存；核对真实 409 到达时，
   不做额外滚动就能读到拒绝及下一步，输入和滚动位置保留、保存不可误触、核对零写。核对矮窗和两主题，
   用新建与复制现有换版路径复查反馈位置，并保留保存后连开下一张卡、回焦和退场验证。不新增过程工具。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 已通过两个页签、详情、分页与开卡；复制入口已接通，本轮连开卡不遮挡。行内发送测试／启停／删除待交付。 |
| 2 新建／编辑／复制 | 三卡成功、并发移除、旧清单和精确定位通过回归；编辑窄窗收到换版拒绝后看不到原因，阻塞终验。 |
| 3 启停／删除与配置提交反馈 | 三卡提交等待、退场、短提示和开下一卡通过；表单换版拒绝的可见反馈待修。行内启停／删除待交付。 |
| 4 两种签名测试 | 表单入口已移到底栏；两种测试的确认、结果分类、超时及恢复待交付。 |
| 5 查看投递与安全恢复 | 65.1 已通过只读详情；恢复确认、并发状态与丢回执处理待交付。 |
| 6 退出、登录与稿外状态 | 三卡正式登录续转、矮窗减动效及连开回焦通过；换版提示的窄／矮窗及键盘焦点待修复复验。 |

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
