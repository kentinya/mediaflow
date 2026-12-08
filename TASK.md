# Task 65.2 — Webhook 新建、编辑与可编辑复制

依据：[Slice 65](SLICE.md) Outcome 2、Outcome 1 的「复制」行内入口、Outcome 3 的三个表单提交反馈、
Outcome 6 的表单退出与登录续转；验收 AC-01/02 的相应部分。[开发流程](docs/development-workflow.md)规定测试分工。
Task 65.1 已 PASS，验收与 Slice 六项复盘见 `208df992d6a939cd8f9aa6da174130508de74b85:TASK.md`。

```text
Task ID: 65.2
Task Type: SLICE
Parent Slice: 65
Status: IN PROGRESS
Task Base: 208df992d6a939cd8f9aa6da174130508de74b85
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。Developer 按本 Task 实施，完成受影响测试后交 B 独立评审。
Task Base 不变；激活前 `main` 的 HEAD 为 `370b932972041adb2d874d19b0f02199a9efe4c2`，
工作区与暂存区干净，规划至今仅变更了 `TASK.md`。

## Developer 交接

```text
Candidate: 9d619a12 (base 208df992)
Status: READY FOR B REVIEW
```

**已实施**

- 共用表单 `NotificationWebhookFormFields.tsx`：标识符、密钥环境变量、HTTPS 地址、四个订阅事件、
  「启用 Webhook」开关和折叠「超时与重试」，新建／编辑／复制三卡共用同一份标记与校验。
- 可编辑复制新路由 `/operations/notifications/copy/$webhookId`（`NotificationCopyPage.tsx`）：
  读精确源定义后预填源设置、可改且合法的建议副本 ID 与固定停用；打开、取消、放弃零写；无签名测试。
  清单行内新增「复制」，详情卡旧「复制定义」改为打开同一表单，浏览器不再有直接写入旁路。
- 后端在既有 `/objects/webhooks/{source}/copy` 上兼容旧 `{"expectedVersion"}` 请求，并接受
  `{"expectedVersion","newId","object","submissionId"}` 形式：仍由 `publish_object` 走锁、
  精确 Active 检查与原子发布，副本强制停用，只写副本；重复 ID 复用 409
  `webhook_id_already_exists`，源已离开基线返回 409 `webhook_definition_not_found`
  （`active_preserved`），不再表现为读取失败；`submissionId` 记录 `activate` 审计与
  `settings_outcome` 未提交回执。
- 提交节奏 `notification-submission.ts`：锁定输入与提交意图、前 0.5 秒无进度、之后仅主按钮转圈并至少
  2 秒、8 秒内只认原请求自身回执（同一 `submissionId` 的 reconcile），超时收卡提示
  「操作超时，请以实际页面为准」并停止旧回执读取，已发写请求不取消也不重发。
- 无法保留核对信息的写入不发送；换版留卡并用「核对当前配置」只读；编辑／复制的对象或源被移除时收卡
  提示「本次未保存」并刷新清单；新建／复制成功收卡、短提示并读真实 Active 清单，复制行标记读回的副本。

**本轮实际验证**

| 命令（cwd） | 结果 |
|---|---|
| `python3 scripts/check_governance.py`（根） | PASS |
| `git diff --check`（根） | 无输出 |
| `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py` | 34 项通过（新增 4 项复制表单） |
| `.venv/bin/python -m unittest discover -s tests -p test_configuration_objects.py` | 70 项通过 |
| `.venv/bin/ruff format --check mediaflow tests` / `ruff check mediaflow tests` | 316 文件已格式化 / All checks passed |
| `npm run typecheck`（web） | 通过 |
| `npm run test -- run NotificationRouter notification-opening notification notification-submission api-client` | 5 文件 108 项通过 |
| 改动 Web 文件 ESLint / Prettier（web） | 无告警 / 全部匹配 |
| `npm run build`（web） | 通过（仍有既有包体积提示） |
| `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.2|Task63\.3|Task63\.5' --output=test-results/65-2-developer` | 8 项通过 |
| 同上 `-g 'Task65\.1|Task65\.2|Task63\.3|Task63\.5'` | 16 项通过 |
| 复制稿面对照（两主题 390×520，临时用例后已删除） | 已核对；产物 `web/test-results/65-2-visual/` |

截图与 Playwright 输出另存 `.git/validation-evidence/9d619a12/b-task65.2-developer/`。

**剩余风险 / 待 B 判断**

- 编辑卡仍用既有跨刷新核对流程与本卡错误横幅，未迁移到统一的 0.5/2/8 秒提交节奏与「核对当前配置」
  文案；Task 要求「三种保存」共用效果，需 B 按 AC 判断是否阻塞。
- 新建成功仍进入详情卡（既有 Task63.5/63.3 用例依赖），尚未改为「收卡＋清单置顶」；复制已按稿收卡。
- 清单只显示前 100 条；复制的副本若落在上限之外不会出现在首屏，本轮未加「用定义详情精确读目标」。
- 未执行全量回归、生产镜像与 Docker 安全验证（按工作流属 B）。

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
  `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py` 与
  `.venv/bin/python -m unittest discover -s tests -p test_configuration_objects.py`。
  覆盖编辑复制、旧 API 兼容、精确基线、权限、原请求审计及本地发布失败。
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
