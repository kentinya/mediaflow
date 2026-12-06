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

## B 复核 — Webhook 修复确认，T4 待完成

已复核完整 `1a6c1694513af539b1e8711563c84304136eb08f..da84d101965354eab15e3c2609671073fc8e78ac`。
两位管理员从「通知 → 新建 Webhook」用同一标识符填入不同地址。后一位读取最新配置后，页面指出标识符已占用，
保留地址、密钥变量和订阅；只改标识符即可再次点击保存，无需签名测试，先保存的地址不变。
真实浏览器 8 项、直接 API 3 项通过，核对了桌面冲突与 390px 窄屏缺密钥反馈。

T4 全量中止：Python 未跑完；Web 单测记录两项 Storage 失败；浏览器全量 190 项通过、1 项失败
（窄屏自动化草稿未恢复名称输入框焦点）、1 项中止、154 项未运行。本轮单独复跑这三项，全部通过；
全量仍由 B 补齐。合同修订 `4e7b9427` 不改变 Webhook 签名密钥验收，Task 保持
`READY FOR B REVIEW`，不要求 Developer 返工。
原始记录：工作树 Git 目录 `validation-evidence/da84d101965354eab15e3c2609671073fc8e78ac/b-task63.3/`。
本轮专项记录：`validation-evidence/07c124da6835bab5b959a011684856f57ec4e6e3/b-contract-reassessment/`。

### Slice 63 重评 — FIX REQUIRED，暂不送 A 终审

- **RO-1/2、AC-01/02/03：** 现有完整 JSON、配置包和损坏 Active 替换的三项 API 回归通过旧的「缺令牌则拒绝」
  断言。代码中完整发布与单项 Storage、库和规则发布调用同一依赖校验，单项的已有用例也仍要求缺令牌则拒绝。
  63.4 统一修改这道门槛。此前「创建并启用」自动化时缺 OpenList 令牌仍能发布的实测符合新合同，不再是阻塞项。
- **其余结果：** RO-3 的签名测试与保存独立、RO-4 的 Webhook 并发与丢回包恢复已通过专项。
  RO-5 自动首发及 63.1/63.2 已接受的其他入口不重开。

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

## 后续 Task 63.4 — 配置发布不检查部署令牌（已授权，待激活）

依据 `4e7b9427` 的 RO-1/2/4、AC-01/02/03/05。难度：Medium；测试级别：T4。
用户已授权激活 63.4。B 完成 63.3 的 T4 并判 PASS 后切换当前 Task，记录 63.4 的正式 Base；
切换前不开始实施。

### 目标与旅程

管理员在新环境从「存储管理 → 添加存储」填入 OpenList 地址和令牌变量名。令牌值没设置也能保存，
列表读回新存储；随后可把资源库绑到该存储并保存。「整理规则 → 元数据策略」的保存、启用同样不要求 TMDB 令牌。
从「系统设置 → 配置工具」导入完整 JSON 或配置包、或从原恢复卡「应用完整替换」也遵循同一规则。
保存成功不等于连接已验证，实际使用凭据时仍按原规则。缺本次所需的非令牌凭据时，保留输入和原状态，
指出对象、变量和下一步；补齐并重新加载服务环境后再提交。回包丢失时先核实原请求。

### Developer — 开发指导与文件范围

1. 在 `mediaflow/application/configuration_snapshot.py` 的 `_publication_credentials` 只收集发布仍需检查的
   非令牌项：去掉 OpenList 的 `tokenEnv`、S3/R2/S3 兼容的 `sessionTokenEnv` 和 TMDB 令牌。
   完整发布与对象保存共用该规则，无需改各入口或加开关。按配置字段用途区分，不按用户自取的环境变量名判断。
   保留 `STORAGE_SECRET_ENV_FIELDS` 供现有就绪显示；不改实际鉴权、诊断、引用和非令牌影响范围、
   拒绝明文秘密及 Active 事务、基线、审计和回执。
2. 在 `web/src/features/storage/StorageEditDrawer.tsx` 的现有确认步骤说明保存不检查令牌；对未注入的
   令牌继续显示就绪状态，但不放进要求补齐再保存的提示。其他凭据说明、步骤与操作不变。
3. 把下列 API 用例中「缺令牌即拒绝」的断言改为保存成功并读回；保留诊断零调用、缺非令牌凭据拒绝、
   旧 Active 保护和回执断言。把两项单项用例分别改名为
   `test_missing_openlist_token_does_not_block_save_rebinding_or_enable` 和
   `test_offline_metadata_and_save_work_without_a_token`。
   用 `web/tests/e2e/storage-dialog.python.spec.ts` 验证 OpenList 添加并读回，
   用 `rules-workspace.python.spec.ts` 的现有元数据用例验证无令牌保存、启用，
   用 `configuration-settings.python.spec.ts` 的现有导入用例验证无令牌发布。相关用例标 `[Task63.4]`，
   保留 SMB 和 Webhook 缺非令牌凭据的拒绝、输入保留及丢回包核对。

### 验收

- [ ] 单项新增 OpenList、启用、两类库绑定及 TMDB 策略保存／启用，令牌缺失或为空仍读回新 Active。
  确认卡不要求补齐令牌才保存；保存不调用远端、不发送通知、不受理工作。
- [ ] JSON、配置包、显式替换也按同一规则；结构、引用、权限、陈旧基线和包完整性仍按原规则拒绝。
  缺 S3 会话令牌可发布，缺适用的访问密钥、SMB 密码或 Webhook 签名密钥仍拒绝，响应不含凭据值。
- [ ] 原 Web 导入失败后可修正并提交。丢回包仍核实原请求，不重发；已受理工作保持原 pin。

### 测试

Developer 在仓库根运行以下受影响的 API 测试，分别覆盖整份提交、替换、回执及单项对照；另运行 Ruff 所改 Python、
Prettier 所改 Web 测试文件及治理、空白检查。

```sh
.venv/bin/python -m unittest -v \
  tests.test_configuration_status.ConfigurationPublicationTests \
  tests.test_configuration_package_exchange.PackageExchangeApiTests \
  tests.test_configuration_destination_activation.DestinationPrecheckActivationTests \
  tests.test_configuration_snapshot.ManagedConfigurationSnapshotTests.test_unreadable_active_reports_identity_and_allows_replacement \
  tests.test_configuration_snapshot.ManagedConfigurationSnapshotTests.test_api_document_submission_reconciles_without_a_second_publish \
  tests.test_storage_page_local_save.StoragePageLocalSaveTests.test_missing_openlist_token_does_not_block_save_rebinding_or_enable \
  tests.test_storage_page_local_save.StoragePageLocalSaveTests.test_unavailable_secret_reference_fails_closed_with_recovery \
  tests.test_v2_rules_workspace_commands.RulesWorkspaceCommandTests \
  tests.test_v2_rules_object_analysis.RulesObjectAnalysisApiTests.test_offline_metadata_and_save_work_without_a_token \
  tests.test_v2_notification_operations.WebhookMutationJourneyTests.test_webhook_credentials_scope_through_existing_lifecycle_commands
```

在 `web/` 构建并跑直接受影响的真实配置旅程：

```sh
npm run build
npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts \
  -g 'Task63[.]4' --output=test-results/task63.4-native
npm run test:e2e -- --config=playwright.python.config.ts storage-dialog.python.spec.ts \
  -g 'Task63[.][24]' --output=test-results/task63.4-storage
TMDB_ACCESS_TOKEN= TMDB_TOKEN= npm run test:e2e -- --config=playwright.python.config.ts \
  rules-workspace.python.spec.ts -g 'Task63[.]4' --output=test-results/task63.4-rules
```

B 独立从存储管理、规则和配置工具核对发布和读回，用原 API 核对配置包与显式替换，审查完整 Base..候选并执行适用的
[T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
不改自动化授权、页面动作、配置包格式、实际诊断或运行。
