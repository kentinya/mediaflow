# Slice 63 — 所有配置保存与发布只做本地校验

```text
Slice ID: 63
Name: Local Validation for All Configuration Saves and Publications
Owner: A — Slice Owner / Architect / Final Reviewer
Status: ACTIVE
Base SHA: d4314c7f209fa3975b76d9d9783e0b3a231ab333
Implementation Head: NOT SET
Working Branch: slice/63-local-config-publication
Development Authorization: USER AUTHORIZED — SLICE ACTIVATION, FIRST-TASK PLANNING AND TASK 63.1; CONTRACT AMENDMENTS FOR TASK 63.2, TASK 63.3, DEPLOYMENT TOKEN CHECKS AND AUTOMATION DEFINITION PUBLICATION
Risk: High
Target Test Level: T4
Next Action: B COMPLETES TASK 63.4 REVIEW, THEN PLANS THE AUTOMATION DEFINITION PUBLICATION CORRECTION
```

## 用户目标与授权

操作员使用现有 Web 或 API 保存或发布配置，服务端只做本地校验，通过后照常原子生效。
新实例启动时由系统自动发布第一版默认 Active，管理员无需手动初始化。
覆盖单项管理、完整 JSON、便携配置包和损坏 Active 的完整替换。远端不可用和测试未通过不阻断合法提交；
所有配置发布均不因缺少部署令牌而拒绝，其余凭据按下列范围检查。
不新增测试入口，不改整理过程。用户授权激活 Slice 63，并由 A 代 B 规划首个 Task；
当时的角色例外仅限首个 Task 规划。用户另行授权激活 Task 63.1，
实施范围仅限该 Task；其余 Task、推送和部署不在本次授权内。用户随后要求改为系统自动首发，
授权当时的 B 以 A 身份修订本合同。用户授权 B 以 A 身份修订 Task 63.2 的文件边界，
仅限存储确认文案、媒体库保存后读回、下列 API 用例的本地凭据夹具，以及离线元数据用例的保存拒绝断言。
用户授权 B 以 A 身份修订 Task 63.3 的文件边界，仅限 Webhook 详情页启用时的缺凭据提示，
以及下列投递隔离用例的创建请求夹具。用户另授权 B 以 A 身份修订配置发布的令牌规则，适用于整份及单项发布。
用户本次授权 B 以 A 身份放行自动化定义发布的文件边界，仅限接入已有的非令牌凭据校验、
呈现拒绝后的恢复步骤及验证该旅程。角色例外仅限合同修订，不包含实施或 A 终审。

规划从已接受的 `d4314c7f209fa3975b76d9d9783e0b3a231ab333` 创建独立分支及工作树，
工作区和 Git 可写、起始工作树干净、治理通过。不纳入 `main` 上的 Slice 61，也不纳入
`slice/62-api-token-permissions` 上的 Slice 62；不改变两者的状态、任务或集成顺序。
本分支验证只用临时数据。不自动合并；后续集成时核对受影响入口及各自已接受合同。

## 现状与目标要求

[普通配置旅程](docs/product-experience.md#configuration-lifecycle)和
[存储旅程](docs/product-experience.md#storage-management-and-root-recovery)均已提供一次保存、
实际生效反馈与回执核对。现行[配置架构](docs/architecture.md#configuration-authority-and-runtime-binding)
及[检查合同](docs/configuration.md#checked-activation)把结构校验与发布前的只读检查放在同一路径。
整理规则、存储和库的对象命令与适用的整文档发布共用证据门槛；配置包导入对部分差异触发该门槛。
通知 Webhook 新建与编辑另有签名测试证据门槛，现有表单也据此限制提交。MetadataPolicy 保存已有
本地凭据存在性检查；远端签名测试与 TMDB 测试本身仍是独立诊断。

[V2-CONFIG-005](docs/v2-requirements.md#target--local-validation-for-all-configuration-saves-and-publications-slice-63)
替代配置保存和发布所需的远端检查，以及 `V2-SETUP-001/002` 中由管理员显式首发的要求。
`REQ-CONFIG-003–010/012`、`REQ-API-002`、`V2-CONFIG-001–004` 及
[通知旅程](docs/product-experience.md#notification-definitions-and-deliveries)中未被明确替代的
原子发布、引用、授权、凭据和运行时要求保留。验收前不把本目标写成 CURRENT。

## Required Outcomes and Surfaces

1. **所有现有保存和发布入口只做本地校验。** 整理规则、存储、两类库（含 Files 快捷添加）、系统设置、自动化
   定义与设置、通知定义的普通保存及已有启停、复制、移除，系统默认配置首发、完整 JSON 发布、
   便携配置包导入及显式完整替换，均只做服务端本地校验。同一命令的 Web、API 与底层发布不互相绕过。
   零联网鉴权、零 Storage／目标路径可达性探测，不要求曾通过识别策略、目标预检、签名测试或其他诊断。
   保留整文档结构与业务约束、字段／路径安全、引用保护、RBAC、精确并发基线、配置包格式／完整性／来源
   及适用性校验；不新加发布模式、接口或原来不支持的动作。启用中的库仍阻止停用其存储，任何库引用仍阻止移除其存储。
2. **所有配置发布都不查令牌是否存在。** 单项保存、设置保存、已有启用和改绑动作、完整 JSON、便携配置包导入
   及显式完整替换都不检查部署令牌变量是否存在或非空，包括 OpenList 令牌、S3/R2/S3 兼容存储的会话令牌
   及 TMDB 的 `TMDB_ACCESS_TOKEN` / `TMDB_TOKEN`。
   令牌仍通过配置中的环境变量引用提供；保留字段校验，明文令牌不允许写入配置。显式诊断和实际使用凭据的行为不变。
   SMB 用户名及密码、S3/R2 等的访问密钥和 Webhook 签名密钥仍按原规则检查。
   有可验证的 Active 时，只检查本次新增、改动并投入使用的对象及其相关新增、改绑或启用依赖的适用非令牌凭据；
   无可靠 Active 的显式完整替换，按候选配置中将启用的对象及其必要依赖检查适用的非令牌凭据。
   系统默认配置不要求业务凭据。
   停用和移除不要求补齐退出使用对象的凭据；停用副本仍可保存待配置。拒绝时指出对象、变量名和下一步，
   不回显凭据值。
3. **现有界面直接提交，测试与发布独立。** 保留 Webhook 签名测试按钮、权限、与测试表单的绑定及结果展示，
   但未测、测试失败或改动使结果过期，均不锁住合法的保存；前端与后端均不要求测试凭证。保留本地 URL
   安全规则和实际投递、测试时的网络安全及授权边界。其他手动测试和诊断继续按原行为运行；保存不自动执行它们，
   也不把保存成功描述为连接已验证。存储确认卡说明保存不检查连接，连接可用性由现有「查看」检查。
   必要的提示调整只解释缺凭据或如何提交，不改页面布局及提交方式。
4. **原子生效不变。** 一次提交完整不可变快照及脱敏审计；仅在成功后读回真实 Active，后续新准入使用新 Active，
   已受理工作保留原 pin。非法输入、缺本次所需凭据、越权、过期或提交失败保留旧 Active。
   损坏 Active 只能走现有授权的显式替换，失败不覆盖旧状态。原有表单恢复和回执核对保持，丢回执不重发。
   媒体库改绑 Storage 或更改根路径并保存生效后，在同页读取新根，不继续展示旧目录。
   若新根不可读，显示已有读取错误，处理后用现有「刷新」重读，不重发保存。
   发布及本地校验不启动任务、不触发计划、不发送通知、不写媒体。
5. **新实例无需手动初始化。** 生产 API 启动，在现有数据库适用性和维护租约检查通过后，
   对从未发布过配置的数据库使用现有空业务默认配置原子发布第一版，由系统记审计。
   保留系统运行设置默认值，不生成存储、库、整理规则、自动化定义或 Webhook。
   不依赖账号、挂载或业务凭据；同库并发启动只发布一版，重启读回同一版。
   首发失败不留半成品，指出启动失败原因和处理办法；修正后重启。曾有发布记录但 Active
   缺失或损坏时不补写默认值，仍由管理员显式替换。
   创建管理员和登录照旧；登录后在「配置工具」可直接看到已生效的空配置，不再提供手动
   初始化按钮及其写入 API。完整 JSON 导入更新已生效的配置，不作为绕过启动的首发入口。

## 不改的范围

- 不新增按钮、页面或必做测试；不改现有 TMDB 单项测试、存储「查看」只读检查、完整流程检查和 Webhook
  签名测试的实际行为。仅取消它们作为配置提交的门槛。
- 不为原本仅核对当前值的单项写入新增请求级回执；保留已有精确回执。
- 不改主机离线 SQLite 备份／恢复（复制已有发布状态，不是配置发布）、导出、账号与 API 令牌管理。
  不改业务准入、自动化执行授权、媒体执行、通知投递及各自故障恢复，不改 RBAC、配置包格式或持久化 schema。
  不扩大可写范围或更动历史快照。

## 文件改动边界

以下是允许清单，不是必须改完的文件列表。只改各项注明的职责，复用现有服务、表单和测试。
B 在 Task 中列出实际拟改文件；发现清单外文件确实必要时，先给出具体入口、代码证据和最小改动，
由 A 修订并提交本合同后再改。不顺手重构、改名、搬文件或清理历史实现。

### 产品代码

| 文件 | 仅允许改动 |
|---|---|
| `mediaflow/resident_entry.py` | 仅在现有生产 API 启动入口接入默认配置首发及读回；不改其他 resident、部署参数或维护入口。 |
| `mediaflow/application/configuration_snapshot.py` | 默认配置首发、整文档发布与对象激活的本地校验、凭据范围及错误；统一取消发布门槛中的令牌检查。保留 Active 围栏、事务、审计和任务 pin。 |
| `mediaflow/application/configuration_objects.py` | 通用对象及存储／两类库命令的发布门槛，从全量证据改为本地校验。只读检查、策略测试、目标预检的诊断实现不改。 |
| `mediaflow/application/rules_workspace_commands.py` | 规则命令接入同一门槛，保留本地引用校验和 TMDB 就绪状态；不改单项测试、完整流程检查和规则模型。 |
| `mediaflow/application/automation_workspace_commands.py` | 仅让已有自动化定义发布复用整份发布的本地依赖校验；保留定时计划授权、原 Active 基线、审计、精确回执和运行时采用。 |
| `mediaflow/application/package_exchange.py` | 去除配置导入触发远端检查的分支；保留包格式、摘要、基线、权限与导出行为。 |
| `mediaflow/interfaces/service_api.py` | 配置保存／发布入口接线，退役手动初始化写入，发布冲突和缺凭据反馈，Webhook 不再要求签名测试证据。保留其余 API 路径、权限、回执与运行时采用。 |
| `web/src/features/configuration/ConfigurationPage.tsx`、`web/src/shared/api/configuration-api.ts` | 去掉手动初始化和对应请求；显示已生效的空配置及适用的失败恢复提示。仅按需调整完整 JSON 的基线与反馈；保留原导入和显式替换入口。 |
| `web/src/features/operations/NotificationNewPage.tsx`、`web/src/features/operations/NotificationEditorPage.tsx`、`web/src/shared/api/api-client.ts` | 只解除 Webhook 提交对测试证据的依赖，修正因此失效的提示；共享客户端只改 Webhook 新建和更新的请求。签名测试、表单布局、回执不改。 |

其他产品代码只在对应问题被复现时允许最小改动：

- `web/src/entities/rules/rules-form.ts`、`web/src/features/rules/RulesWorkspacePage.tsx`、
  `web/src/features/storage/StorageManagementPage.tsx`、`web/src/features/library/StorageFilesPage.tsx`、
  `web/src/features/library/MediaLibraryFilesPage.tsx`：
  仅补无法正确呈现的本地拒绝原因和下一步，或移除当前提交仍依赖探测的提示；不改页面结构、确认与动效。
  读取仅允许 `MediaLibraryFilesPage.tsx` 在已确认的保存改变 Storage 或根路径后重读新根，
  复用现有目录读取与失败恢复；单纯改名留在原目录。
- `web/src/features/storage/StorageEditDrawer.tsx`：仅改确认步骤的保存说明和缺凭据提示；
  不改确认操作、布局、请求或「查看」诊断。
- `web/src/features/operations/NotificationDetailPage.tsx`：仅在「启用定义」因缺签名密钥被拒绝时，
  显示服务端给出的变量名和下一步；不改动作、布局、签名测试或投递。
- `web/src/features/operations/AutomationCreateDialog.tsx`、`web/src/features/operations/AutomationEditDialog.tsx`：
  仅在创建或编辑因缺本次所需的非令牌凭据被拒绝时，显示缺少的环境变量名及下一步：补齐后重新加载服务环境，
  回到原表单再提交。保留表单输入、操作、布局和回执核对。
- 系统设置和自动化运行设置只验证共享入口；不改 `system_settings.py`、`automation_settings.py` 或其界面。
  不改 Storage／TMDB／Webhook 适配器和显式测试服务、运行时加载器、Worker／Scheduler、执行器、
  SQLite 仓储／schema、部署文件与依赖。

### 测试与文档

- 后端测试优先复用 `tests/` 中的现有文件：`test_configuration_snapshot.py`、
  `test_configuration_status.py`、`test_configuration_package_exchange.py`、
  `test_configuration_objects.py`、`test_storage_page_local_save.py`、
  `test_resource_library_activation.py`、`test_media_library_activation.py`、
  `test_v2_rules_workspace_commands.py`、`test_v2_notification_operations.py`。
  若旧发布门槛退役直接影响夹具或旧断言，才同步改 `tests/test_configuration_destination_activation.py`、
  `tests/test_webhook_management.py`、`tests/test_webhook_url_security.py` 和
  `scripts/operations_inventory_harness.py` 中相应的发布部分；保留诊断证据、端点安全和权限断言。
- `tests/test_configuration_classification.py` 的 `test_authenticated_api_rejections_and_success_share_service`
  和 `tests/test_configuration_naming.py` 的 `test_authenticated_api_and_web_surface_share_the_application_service`：
  仅为现有合法发布夹具提供测试局部的占位 TMDB 凭据，保留原请求和断言。
- `tests/test_guided_storage_lifecycle.py` 的
  `test_all_kinds_api_rbac_readiness_defaults_and_no_external_operation` 和
  `test_storage_lifecycle_copy_edit_enable_disable_and_stale_version`：
  仅为原有成功创建和启用请求补齐测试局部的 Storage 占位凭据。保留原请求、凭据就绪检查及其他断言。
- `tests/test_v2_rules_object_analysis.py` 的
  `test_offline_metadata_works_without_a_credential_while_save_still_gates`：
  改用现有保存 API 核对缺令牌仍可保存和读回；保留离线诊断不发布、零 Provider 调用的断言。
- `tests/test_notification_delivery_management.py` 的
  `test_definition_test_isolation_remains_with_delivery_recovery_surface`：
  仅为原有启用状态的创建请求补同一局部签名密钥；保留两次显式签名测试、投递隔离和回读断言。
- 自动化定义只复用 `tests/test_v2_automation_lifecycle.py` 和
  `web/tests/e2e/automation-lifecycle.python.spec.ts` 验证已有发布入口的凭据范围、实际 Active、拒绝和恢复；
  保留执行授权、调度及回执断言。
- 默认配置首发复用 `test_configuration_status.py` 的生产启动夹具；仅调整
  `tests/test_management_setup.py`、`tests/test_guided_storage_lifecycle.py` 和
  `scripts/docker_empty_baseline_smoke_test.py` 中直接依赖手动首发的用例。
  `tests/test_configuration_successor_draft.py`、`tests/test_execution_authorization.py`、
  `tests/test_v2_automation_operations.py`、`tests/test_container_deployment.py` 只补齐现有
  成功发布夹具的本地凭据，保留原断言。
- Web 单测优先复用 `web/src/features/operations/NotificationRouter.test.tsx`、
  `web/src/features/rules/RulesWorkspacePage.test.tsx`、
  `web/src/features/storage/StorageManagementPage.test.tsx`、
  `web/src/features/library/MediaLibraryConfigDialogs.test.tsx`；浏览器用例限定在 `web/tests/e2e/` 的
  `notifications.spec.ts`、`operations-inventory.python.spec.ts`、`rules-workspace.python.spec.ts`、
  `storage-dialog.python.spec.ts`、`configuration-settings.python.spec.ts`。
  默认配置首发另允许 `web/src/features/configuration/ConfigurationPage.test.tsx`、
  `web/tests/e2e/rules-readiness.spec.ts`、`web/tests/e2e/storage-management.spec.ts` 与
  `web/tests/fake-server.mjs` 更新原手动首发的夹具和断言。
  只改配置提交断言或与之直接相关的夹具；既有诊断、执行、回执和安全回归不得削弱。
- 治理文件限 `SLICE.md`、`TASK.md`、`docs/roadmap.md`、`docs/progress.md`。
  合同修订同步更新 `docs/v2-requirements.md` 的 TARGET。验收通过后才更新现行
  `docs/v2-requirements.md`、`docs/requirements.md`、`docs/architecture.md`、
  `docs/product-experience.md`、`docs/configuration.md`、`docs/deployment.md` 中被替代的现行说明；
  不改旧 Slice 的验收记录。

## Acceptance Criteria

- **AC-01：所有单项操作离线可提交。** 用生产 Web、真实 API 与临时 SQLite 走规则、存储、两类库、
  系统设置、自动化和通知的已有配置入口，覆盖适用的保存、复制、启用、停用、移除。在受控的依赖断网、
  超时或无诊断证据下，具备仍适用的非令牌凭据的合法命令成功且零探测、零发送、零工作受理、零媒体写入；
  读回实际新 Active。
- **AC-02：整份发布和恢复走同一边界。** 覆盖系统默认首发、完整 JSON、修改业务区段的便携配置包导入、
  损坏 Active 的显式替换。管理员从「系统设置 → 配置工具」提交结构合法、令牌未配置的完整配置，仍能成功并读回
  新 Active；配置包导入和显式替换同样不查令牌，不探测根路径，也不显示连接已验证。
  缺仍适用的非令牌凭据、无权替换、陈旧或损坏的包、不兼容或无效文档仍在写入前拒绝。
- **AC-03：凭据与引用边界。** 单项保存、启用、改绑和整份发布都覆盖令牌缺失或空值；实际读回新 Active。
  同一 S3 存储缺会话令牌不拦提交，缺适用的访问密钥仍拒绝；保留 SMB 凭据和 Webhook 签名密钥的拒绝路径。
  管理员在凭据齐备时启用 SMB 资源库，移除用户名与密码变量后重启服务，再从「自动化 → 新建自动化任务」
  选择该库并点击「创建并启用」；它与完整 JSON 新增等价启用定义一样拒绝发布。表单保留输入，实际 Active 不变，
  并指出变量名；补齐变量并重新加载服务环境后，回到原表单再提交，无需连接测试即可启用并读回新 Active。
  从已有编辑卡启用定义或把已启用定义改绑到该库时也遵循同一规则。
  分别核对无可信基线的完整替换、无关老对象缺项和停用副本。
  缺凭据的对象允许按原引用规则停用、移除；有引用阻断仍拒绝并指出相关对象。响应与审计不含凭据值。
- **AC-04：测试不再拦发布，诊断和运行照旧。** Webhook 未测、测试失败、测试后修改表单均能直接保存合法输入；
  保存零发送，显式签名测试仍按原权限和表单范围发送。其他诊断仍可发现断网或配置欠缺；真实整理与通知投递
  仍走原权限、安全检查和故障处理。
- **AC-05：完整性与连续性。** 非法字段、路径或引用、权限、并发换版、提交失败、回包丢失均走原恢复路径；
  不发生半发布、陈旧覆盖或重复提交。核对已受理工作的原 pin 与后续新准入的实际快照。
- **AC-06：首启后直接可配置。** 用生产启动入口、临时 SQLite 和现有 Web 验证：新实例无挂载、
  无凭据也能自动生成一份真实 Active 和系统审计；并发启动、重启和登录均不增发。
  从「配置工具」直接查看默认值、提交完整 JSON，旧手动写入不再可用。首发提交失败后修正并重启只生成一版；
  曾发布过但丢失或损坏的 Active 不会自动被默认值替换。

## Final validation

B 按 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)执行完整回归，
独立核对离线、缺凭据、权限、并发和运行时采用，保留准确 Base..Head 和实际证据。
远端故障使用可控替身或本地服务，不接触生产服务或用户媒体。

## Closure Packet and A Final Review

待 B 提交 Closure Packet。未进入 A 终审。
