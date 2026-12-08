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

## B 独立复核 — FIX REQUIRED

- 已审完整 `208df992d6a939cd8f9aa6da174130508de74b85..42fe26b87e745bd94664c5d7379ed633a7387eb8`。
  `main` 开始干净；`26a3fb248380875957baa89d9c7b9ec0d3d434e5` 到该 HEAD 只变更 `TASK.md`。
  上轮决定见 `2c18e03a:TASK.md`，本轮 Developer 交接见 `42fe26b8:TASK.md`。
- 上轮四个阻塞已复验通过：并发移除收卡；新建、编辑、复制的真实 401 均返回登录且不重发，
  同一管理员回卡可核对输入；清单读回失败保留旧读及成功提示；100 条满页可定位并读到真实副本。
  对应生产资产 Chromium／Python API／SQLite 7/7；Python 通知 37/37、Storage 兼容 5/5，
  治理、完整差异空白检查及生产构建通过（仍有包体积提示）。
- **稿面仍不通过。** 影院深色 390×520，从侧栏「通知」进入新建，填写相同数据后：设计稿四个事件
  两列排列，「发送签名测试」在固定底栏，与「取消」「保存」同屏。产品把事件排成一列，测试按钮落在
  滚动正文末尾，填好字段和事件后仍需滚动才能按到；底栏为「关闭／保存」。
- **保存结束跳过退场。** 同一窄窗，约 1.2 秒到达成功回包：两边主按钮都在点击后约 0.50 秒显示等待。
  设计稿在约 2.50 秒开始退场、2.67 秒移除卡片；生产资产在约 2.51 秒直接移除卡片并回到清单，没有退场阶段。
  浏览器断言失败，已对照同数据两边截图。
- 定向运行约 53 秒（含首次窄窗探针遗漏「打开菜单」的超时；该次不是产品失败）。
  全量 T4、打包和两主题三视口终验留待修复候选。日志、稿面截图、实际界面截图和退场时间记录：
  `.git/validation-evidence/26a3fb248380875957baa89d9c7b9ec0d3d434e5/b-task65.2-review/`。

### 返工开发指导（同一 Task）

1. **把三张表单按固定稿交齐。** 对照 `#preview` 的新建／编辑／复制，同主题、同数据、同视口看打开后的首屏、
   字段、折叠区和底栏。390×520 四个事件保持稿内两列；新建／编辑将现有「发送签名测试」移到底栏，
   对齐「取消／保存」和页内滚动，保持测试不是保存条件；复制保留停用说明和无测试按钮。
   只调整表单呈现，不改签名请求和结果分类；不改共享 Shell。
2. **让提交结果走现有退场。** 三卡的确定结果、明确移除和未知超时，在需要收卡时先用通知卡现有退出动效，
   再更新清单、相应行和焦点、显示短提示。不要走会直接卸载卡的普通导航；减动效按现有机制跳过动画。
   0.5／2／8 秒仍由原请求窗口决定，退场不延长核对、不取消写入、不重发，也不重新启用按钮。
3. **验证完整用户旅程。** 复用登录、切主题、播放和现有 Python/Playwright 夹具。三卡在两主题、桌面、
   390×520 和矮窗验证开卡、首屏、等待、退场、短提示和读回；至少有一条慢保存看到连续退出，
   并核对超时、回焦、键盘和减动效。保留本轮已通过的四项恢复、迟到回包和既有 Storage 回归。
   不新增过程工具。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 已通过两个页签、详情、分页与开卡；复制入口已接通。行内发送测试／启停／删除待交付。 |
| 2 新建／编辑／复制 | 并发移除、清单旧读和有界定位已通过复验；表单稿面与退场仍阻塞。 |
| 3 启停／删除与配置提交反馈 | 三卡有统一计时，窄窗实测按钮 0.5／2 秒正常，终态退场未完成；行内启停／删除未交付。 |
| 4 两种签名测试 | 本 Task 仅对齐表单入口位置；两种测试的按稿确认、结果分类、超时与恢复待交付。 |
| 5 查看投递与安全恢复 | 65.1 已通过只读详情；按稿确认、并发状态与丢回执处理待交付。 |
| 6 退出、登录与稿外状态 | 三卡 401 正式登录续转已通过复验；表单提交退场、焦点和全视口待验，其他命令随对应 Task 交付。 |

下一步：Developer 修复同一 Task，保留 Base、High／T4，不开下一 Task。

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
