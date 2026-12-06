# Task 63.3 — Webhook 保存与签名测试分离

用户已授权实施 Task 63.3。
两处文件改动已由 A 在 `16c68c1b` 放行；Task Base 不变。

```text
Task ID: 63.3
Task Type: SLICE
Parent Slice: 63
Status: READY FOR B REVIEW
Task Base: 1a6c1694513af539b1e8711563c84304136eb08f
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

依据已提交的 [Slice 63](SLICE.md) RO-1–4、AC-01/03/04/05 和 [V2-CONFIG-005](docs/v2-requirements.md#target--local-validation-for-all-configuration-saves-and-publications-slice-63)。

## B 复核 — FIX REQUIRED

完整复核 `1a6c1694513af539b1e8711563c84304136eb08f..907ed096a4a963d8eaf3cfae6cc1b15c14446721`。

- **P1 · 并发新建同名 Webhook 时，读回后的提示不能指导下一步。** 两位管理员从「通知 → 新建 Webhook」
  都填写 `library-alerts`，但接收地址不同。第一份保存成功，另一份收到版本冲突。「读取最新配置」读到了已占用的
  标识符，卡片却提示「可以保存保留的输入」；再保存只显示「修正表单后重试」，没有指出该改哪一项。
  实测仅改标识符即可保存，先发布的接收地址不变。
- 真实 Web/API 专项 8 项和 Python 专项 51 项通过；查阅桌面冲突及 390px 窄屏缺密钥反馈。
  证据在工作树 Git 目录 `validation-evidence/907ed096a4a963d8eaf3cfae6cc1b15c14446721/b-task63.3/`，
  同名路径见 `same-id.log`。先修复该路径，T4 全量尚未执行。
- **Slice 重评：** RO-1/2 的 Webhook 本地发布和凭据范围已通过专项；RO-3 已验证签名测试与保存分离。
  RO-4 的新建并发恢复尚未满足，发布围栏未被绕过。63.1/63.2 已接受的整份发布、其他单项保存和 RO-5 自动首发
  不重开；候选的最终回归待完成。Slice 保持 ACTIVE。

### Developer — 本轮修正

1. 在新建卡的「读取最新配置」成功后，若读回的定义已经占用当前标识符，直接指出要换标识符；
   保留地址、密钥引用和订阅。不要求诊断，也不自动提交。已知重名时改标识符即可继续。
2. 复用现有本地发布对重复 ID 的拒绝，在新建 API 响应中区分「标识符已占用」与「版本已变化」，
   让表单在保存被判重时也提示同一下一步。不解析异常文案，不把有限列表当作唯一判重来源。
   保留现有提交回执、版本围栏和禁止覆盖的规则。不改编辑、签名测试、投递或其他对象命令。
3. 扩展已有同基线并发新建用例：两个表单使用同一标识符、不同地址。败方读回后收到重名提示，
   只换标识符后明确保存成功，首次保存的定义和地址保持不变，整个过程无签名测试。
   在既有 API 重名用例断言响应和原生效配置保留。仅改
   `configuration_objects.py`、`service_api.py`、`NotificationNewPage.tsx` 及这两处对应测试。

本轮 Developer 运行相关静态检查、生产 Web 构建及以下直接受影响测试；B 在修正候选上复核并完成 T4：

```sh
# 仓库根
.venv/bin/python -m unittest -v tests.test_v2_notification_operations.WebhookMutationJourneyTests
# web/
npm run test:e2e -- --config=playwright.python.config.ts operations-inventory.python.spec.ts \
  -g 'Task63[.]3.*concurrent Webhook creation' --output=test-results/task63.3-create-conflict
```

## 目标与旅程

管理员从「通知 → 新建 Webhook」或已有定义的「编辑定义」进入原表单。填写合法的 HTTPS 接收地址、
密钥变量和订阅事件后直接保存；未测、接收端超时或测试后改了地址，都不要求先通过签名测试。
保存后列表和详情读回新配置，不把已保存当成已验证连接。「发送签名测试」仍单独检查当前表单；
测试失败后可以处理接收端，也可以先保存合规配置。

缺本次启用所需的密钥时，保留旧配置和表单，提示要设置的变量；补齐并重新加载服务环境后再保存或启用。
并发冲突时读回当前配置，再决定是否按保留的输入提交，不要求重测。丢回包时先核对原请求，不重发。

**现状已核对：** `NotificationNewPage.tsx` 和 `NotificationEditorPage.tsx` 用签名测试结果控制提交，
两个保存 API 经 `_publish_checked_webhook_object` 校验证据。使用现有 API 和临时 SQLite 实测：
签名变量已设置但未测，合法编辑仍返回 409；复制产生的停用定义在签名变量缺失时却能启用。
上述请求均未调用通知传输。

## Developer — 开发指导

1. 在 `configuration_objects.py` 让 Webhook 新建、编辑、复制、启用、停用和现有 API 移除
   统一使用 `publish_validated_successor`。复用 `configuration_snapshot.py` 已有 Webhook 凭据规则：
   新建或修改后启用、从停用转为启用时检查当前变量非空；无关旧定义缺项不拦提交，
   停用定义及停用副本可保存，停用和移除不查退出使用的密钥。继续使用领域 URL／字段校验、
   引用规则及整份候选校验。不改凭据算法、诊断服务或传输。
2. 在 `service_api.py` 保留现有
   `POST /api/configuration/revisions/{revisionId}/objects/webhooks`、
   `PUT /api/configuration/revisions/{revisionId}/objects/webhooks/{id}` 及同一路径下现有生命周期动作。
   新建和编辑改用现有本地对象发布和运行时准备路径，不调用签名测试服务，也不读取或消费测试凭证。
   已有 API 请求中的 `testEvidenceId` 可省略；旧客户端仍传时忽略该字段。保留管理和发布权限，
   在通用对象发布中用 URL 的修订 ID 与 `expectedVersion` 绑定操作者看到的 Active，
   不以最新版本替换提交基线；由现有事务围栏决定并发胜者。
   保留成功响应、`submissionId` 的原子审计和已知拒绝回执，以及 `GET /api/system/settings/reconcile` 的精确核对；
   不将后来读到的同值当成原请求成功。缺密钥复用 `configuration_credential_missing`，不回显密钥。
   更新新建、编辑和复制的动作说明，去掉保存前必测的描述。
3. 在两张表单解除保存按钮和提交处理对 `testedForCurrentForm`／`testEvidenceId` 的依赖；
   在 `api-client.ts` 仅去掉新建和编辑请求的该字段。保留原字段校验、权限、并发选择、未保存退出和回执流程。
   签名测试按钮、调用与结果展示留在原位；改地址或密钥引用后，旧结果不代表当前输入。
   缺密钥时在原卡片显示服务端 `nextAction`；并发时沿用现有读取和保留输入操作，读回成功后不用重测。
   不让保存自动测试，也不让测试失败或结果未知成为保存条件。
   详情页「启用定义」收到 `configuration_credential_missing` 时，在现有错误提示显示同一 `nextAction`。
4. 测试保留原签名、URL 安全、权限及投递断言。只把旧用例的发布前置测试改为直接发布，
   给原本应成功的启用或保存补局部测试密钥。投递隔离用例只给原创建请求补同一局部密钥，
   两次显式诊断和投递断言不变。显式诊断失败用现有 transport 替身；浏览器从通知菜单、
   新建或编辑卡进入。区分请求计数和实际发送次数，不新增探测入口或测试工具。

## 文件范围

- 产品：`mediaflow/application/configuration_objects.py`、`mediaflow/interfaces/service_api.py`；
  `web/src/features/operations/NotificationNewPage.tsx`、`NotificationEditorPage.tsx`、
  `web/src/shared/api/api-client.ts`。只改上述 Webhook 发布相关行为。
- 测试：`tests/test_v2_notification_operations.py`、`tests/test_webhook_management.py`、
  `tests/test_webhook_url_security.py`、`web/src/features/operations/NotificationRouter.test.tsx`、
  `web/tests/e2e/notifications.spec.ts`、`web/tests/e2e/operations-inventory.python.spec.ts` 的相关发布用例。
  复用已有临时 SQLite 和通知浏览器夹具。
- **A 放行的两处：** `web/src/features/operations/NotificationDetailPage.tsx` 只改「启用定义」缺密钥的提示，
  不改动作或布局；`tests/test_notification_delivery_management.py` 只改
  `test_definition_test_isolation_remains_with_delivery_recovery_surface` 的原创建请求密钥夹具。

## 验收

- [ ] 真实 Web 与 API：新建、编辑可在未测、显式测试失败、或测试后修改地址／密钥引用时直接保存合法表单。
  逐项读回新 Active 和定义，其他定义不变；保存前后传输、投递、任务与 Storage 调用没有增加。
  显式测试仍按原权限发一条绑定当前表单的签名请求，不新增投递、不发布配置，过期版本测试不发送。
- [ ] 新建或修改启用定义、以及详情页「启用定义」，缺失或空值均拒绝并保留原 Active；
  界面点明变量和补齐后的操作。补齐后无需先测试即可启用；无关旧定义缺项不影响本次，
  停用副本仍可保存、停用及现有 API 移除不要求原密钥。响应、日志和审计无密钥值。
- [ ] 非法 URL／字段、越权、引用阻断（若适用）和陈旧基线不发布。两会话同一基线只发布一次，
  败方保留输入，读取胜出版本并明确提交后才能保存；提交失败不留半成品。
  断开保存回包后，经重连或重载核对原请求的成功、后来被替换或明确拒绝；核对只读，不重发。
- [ ] 通知 Worker 按原有路径采用已发布定义；已经存在的投递不被改写或静默改投接收端。
  完整 JSON、便携包、损坏 Active 显式替换及自动首发沿用已有路径。

## 测试

### Developer — 新增与直接受影响

从仓库根运行：

```sh
env -u MEDIAFLOW_WEBHOOK_SECRET -u MEDIAFLOW_NOTIFICATION_TEST_SECRET .venv/bin/python -m unittest -v \
  tests.test_v2_notification_operations tests.test_webhook_management tests.test_webhook_url_security \
  tests.test_notification_delivery_management.NotificationDeliveryCompatibilityTests.test_definition_test_isolation_remains_with_delivery_recovery_surface
python3 scripts/check_governance.py
git diff --check
```

在 `web/`，用相关单测和已存在的两类浏览器套件覆盖发布、诊断、缺项、并发与回包恢复。
真实浏览器记录现有请求；发送次数和接收端超时用现有 Python 传输替身验证，不扩充测试服务。
将本 Task 直接改变的真实用例标为 `[Task63.3]`。

```sh
npm run typecheck
npm run test -- run src/features/operations/NotificationRouter.test.tsx
npm run build
npm run test:e2e -- notifications.spec.ts --output=test-results/task63.3-notifications
npm run test:e2e -- --config=playwright.python.config.ts operations-inventory.python.spec.ts \
  -g 'Task63[.]3' --output=test-results/task63.3-native
```

Ruff／Prettier 检查所改文件，提交候选和实际结果供 B 复核。

### B — 独立验收与全量回归

审查完整 Task Base..候选。先用上面的真实通知旅程核对不测试也能保存、失败后保留输入、
两会话与丢回包的读回，并在桌面和 390px 窄屏查看反馈和恢复按钮。
用原生套件中既有死信恢复用例核对投递身份与接收方：

```sh
npm run test:e2e -- --config=playwright.python.config.ts operations-inventory.python.spec.ts \
  -g 'Task63[.]3|the dead-letter delivery the browser requeues' --output=test-results/task63.3-b-native
```

执行适用的 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)，
复核 JSON／配置包／显式替换、首发、已接受的单项保存及运行时采用。先核对候选与已有证据的执行输入；
全量包含的用例不重复跑，匹配结果用于 Slice 最终验证。各轮测试时间少于该轮总耗时的 50%。
Task PASS 后重评全部 Slice 结果；齐备时提交 Closure Packet，不另拆 Task。

## 非目标

不新增 Webhook 删除按钮、测试入口、持久状态或回执协议。不改签名测试与实际投递的权限和网络安全、
Worker／投递恢复、配置包格式、数据库结构、页面布局、其他单项配置及整理流程。
不处理 Task 63.2 已确认与本 Slice 无关的自动化设置旧失败。
