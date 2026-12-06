# Slice 63 — 所有配置保存与发布只做本地校验

```text
Slice ID: 63
Name: Local Validation for All Configuration Saves and Publications
Owner: A — Slice Owner / Architect / Final Reviewer
Status: READY FOR A REVIEW
Base SHA: d4314c7f209fa3975b76d9d9783e0b3a231ab333
Implementation Head: 96b83a3faa3eacd6ad06aca7020a8ac01fe6e64e
Working Branch: slice/63-local-config-publication
Development Authorization: NO ACTIVE IMPLEMENTATION TASK; A FINAL REVIEW NEXT
Risk: High
Target Test Level: T4
Next Action: A FINAL REVIEW OF ENTIRE SLICE BASE..IMPLEMENTATION HEAD
```

## 用户目标与授权

操作员使用现有 Web 或 API 保存或发布配置，服务端只做本地校验，通过后照常原子生效。
新实例启动时由系统自动发布第一版默认 Active，管理员无需手动初始化。
覆盖单项管理、完整 JSON、便携配置包和损坏 Active 的完整替换。外部依赖不可用、部署凭据未设置或为空、
诊断未运行或未通过，都不阻断合法提交。用户授权 B 以 A 身份修订本合同，角色例外仅限本次合同修订，
不包含 Task 实施或 A 终审。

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
替代配置保存和发布所需的外部依赖、部署凭据及诊断证据检查，以及 `V2-SETUP-001/002` 中由管理员显式首发的要求。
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
2. **所有配置保存和发布都不查询部署凭据。** 提交、发布及写入回执均不查凭据是否存在或非空，
   包括 SMB 用户名和密码、S3/R2 等的访问密钥和会话令牌、OpenList/TMDB 令牌及 Webhook 签名密钥。
   仍校验凭据引用的格式和必填字段，拒绝明文凭据。随后独立的状态读取仍可报告部署就绪情况，
   显式诊断和实际运行照旧；请求鉴权和操作权限不变，凭据值不进入配置、响应或审计。
3. **现有界面直接提交，测试与发布独立。** 保留 Webhook 签名测试按钮、权限、与测试表单的绑定及结果展示，
   但未测、测试失败或改动使结果过期，均不锁住合法的保存；前端与后端均不要求测试凭证。保留本地 URL
   安全规则和实际投递、测试时的网络安全及授权边界。其他手动测试和诊断继续按原行为运行；保存不自动执行它们，
   也不把保存成功描述为连接已验证。存储确认卡说明保存只校验配置，不检查凭据或连接；
   可用性由现有「查看」检查。不改页面布局及提交方式。
4. **原子生效不变。** 一次提交完整不可变快照及脱敏审计；仅在成功后读回真实 Active，后续新准入使用新 Active，
   已受理工作保留原 pin。非法输入、越权、过期或提交失败保留旧 Active。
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
| `mediaflow/application/configuration_snapshot.py` | 默认配置首发、整文档发布与对象激活的本地校验；移除部署凭据查询。保留本地引用保护、Active 围栏、事务、审计和任务 pin。 |
| `mediaflow/application/configuration_objects.py` | 通用对象及存储／两类库命令的发布门槛，从全量证据改为本地校验；存储复制、启停的候选和写入回执只取配置。只读检查、策略测试、目标预检的诊断实现不改。 |
| `mediaflow/application/rules_workspace_commands.py` | 规则命令接入同一门槛，移除发布凭据拒绝，保留本地引用校验和 TMDB 就绪状态；不改单项测试、完整流程检查和规则模型。 |
| `mediaflow/application/package_exchange.py` | 去除配置导入触发远端检查及发布凭据拒绝的分支；保留包格式、摘要、基线、权限与导出行为。 |
| `mediaflow/interfaces/service_api.py` | 配置保存／发布入口接线，退役手动初始化写入，发布冲突反馈，移除发布专用的缺凭据拒绝；存储写入回执取已发布配置而不查询凭据状态，Webhook 不再要求签名测试证据。保留其余 API 路径、权限、回执与运行时采用。 |
| `web/src/features/configuration/ConfigurationPage.tsx`、`web/src/shared/api/configuration-api.ts` | 去掉手动初始化和对应请求；显示已生效的空配置及适用的失败恢复提示。仅按需调整完整 JSON 的基线与反馈；保留原导入和显式替换入口。 |
| `web/src/features/operations/NotificationNewPage.tsx`、`web/src/features/operations/NotificationEditorPage.tsx`、`web/src/shared/api/api-client.ts` | 只解除 Webhook 提交对测试证据的依赖，修正因此失效的提示；共享客户端只改 Webhook 新建和更新的请求。签名测试、表单布局、回执不改。 |

其他产品代码只在对应问题被复现时允许最小改动：

- `web/src/entities/rules/rules-form.ts`、`web/src/features/rules/RulesWorkspacePage.tsx`、
  `web/src/features/storage/StorageManagementPage.tsx`、`web/src/features/library/StorageFilesPage.tsx`、
  `web/src/features/library/MediaLibraryFilesPage.tsx`：
  仅补无法正确呈现的本地拒绝原因和下一步，或移除当前提交仍依赖探测的提示。不改页面结构、确认与动效。
  存储复制的恢复只比较配置值，不把凭据就绪变化当作源配置变化。
  读取仅允许 `MediaLibraryFilesPage.tsx` 在已确认的保存改变 Storage 或根路径后重读新根，
  复用现有目录读取与失败恢复；单纯改名留在原目录。
- `web/src/features/storage/StorageEditDrawer.tsx`：仅改确认步骤的保存说明和缺凭据提示；
  不改确认操作、布局、请求或「查看」诊断。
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
  核对创建、更新和启用不查询 Storage 部署凭据；独立读回保留原凭据就绪检查及其他断言。
- `tests/test_v2_rules_object_analysis.py` 的
  `test_offline_metadata_works_without_a_credential_while_save_still_gates`：
  改用现有保存 API 核对缺令牌仍可保存和读回；保留离线诊断不发布、零 Provider 调用的断言。
- `tests/test_notification_delivery_management.py` 的
  `test_definition_test_isolation_remains_with_delivery_recovery_surface`：
  仅为原有启用状态的创建请求补同一局部签名密钥；保留两次显式签名测试、投递隔离和回读断言。
- 复用 `tests/test_v2_automation_lifecycle.py` 和 `web/tests/e2e/automation-lifecycle.python.spec.ts` 验证自动化定义与整份
  发布在未提供部署凭据时均可保存并读回 Active；保留执行授权、调度及回执断言。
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
  超时、未配置部署凭据或无诊断证据下，合法命令成功且零探测、零凭据查询、零发送、零工作受理、零媒体写入；
  读回实际新 Active。
- **AC-02：整份发布和恢复走同一边界。** 覆盖系统默认首发、完整 JSON、修改业务区段的便携配置包导入、
  损坏 Active 的显式替换。管理员从「系统设置 → 配置工具」提交结构合法、部署凭据未配置的完整配置，成功并读回
  新 Active；配置包导入和显式替换同样不查凭据，不探测根路径，也不显示连接已验证。
  无权替换、陈旧或损坏的包、不兼容或无效文档仍在写入前拒绝。
- **AC-03：凭据与引用边界。** 配置只填合法的环境变量引用，变量未设置或为空，保存、启用、改绑和整份发布均成功。
  覆盖 SMB 用户名和密码、S3/R2 访问密钥和会话令牌、OpenList/TMDB 令牌、Webhook 签名密钥。
  管理员添加 SMB 存储并绑定资源库，再从「自动化 → 新建自动化任务」选该库并点「创建并启用」；读回真实 Active。
  从已有编辑卡启用或改绑以及从完整 JSON 提交等价定义均成功；保存本身不运行任务。
  停用、复制和移除遵循原引用规则；启用的库仍阻止停用其存储，任一库引用仍阻止移除其存储，并指出相关库。
  非法凭据引用或明文凭据仍拒绝；响应与审计不含凭据值。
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

B 已验收 Task 63.1–63.5（含 A63-01 修正），并重评全部结果。
[本轮复核与 Closure Packet](TASK.md#slice-63-closure-packet)。待 A 独立终审；Slice 尚未关闭。

### A Final Review — FIX REQUIRED

以下结论仅针对上次候选。2026-12-06 独立审查
`d4314c7f209fa3975b76d9d9783e0b3a231ab333..a61b50f542bc1fb1faf684d004f2d94982268263`。
Base 是首个 Slice 提交的父提交；候选到交接 HEAD 只改 `SLICE.md`、`TASK.md`。
审查在 `slice/63-local-config-publication` 进行，工作区及 Git 可写，保留原有 `AGENTS.md` 改动。

**A63-01（P1，RO-4／AC-05）：完整 JSON 导入在恢复时把旧正文绑定到新 Active，允许覆盖或重复发布。**
从「系统设置 → 配置工具 → 导入配置 → 完整配置 JSON」用生产 Web、真实 Python API 和临时 SQLite 实测：

- 两个管理员会话各改一个不同日志字段。会话 A 保存日志保留天数 30 → 31 后，会话 B 的整份导入先收到
  409，输入保持。B 未改输入，再点原「核对并应用」，同一正文带上胜出版本的基线并收到 200；
  读回新 Active，A 的 31 天被覆盖回 30 天。
- 服务器提交成功后只断开该次回包。页面按原请求证据确认「本次发布是当前生效值」，
  但原正文仍可提交。再点原按钮，收到 200，新建了第二份相同配置的发布记录。

`9a835efc`（2026-12-06）在 `ConfigurationPage.tsx` 的冲突刷新和回执核对中改写
`jsonImportBaseline`，却没有对应地更新正文或结束已确认的提交。服务端围栏首次正确拒绝，
第二次收到的是前端换过基线的新请求。B 的原浏览器证据覆盖首次拒绝和只读核对，没有继续检查恢复后的原按钮。

**退回验收：** 保留冲突输入，但只读刷新不得给旧正文换基线；从现有入口核对并处理当前配置后，
用户有意提交的完整正文仍可发布。回执确认曾发布时结束该提交，不把它留为未提交输入；
继续区分原请求结果与当前 Active。未确认时只读核对、不重发，明确未提交时保留可修正输入。
由 B 在[原 Task 63.1](TASK.md)内规划与复核，不扩大范围。

**证据：** 核对了 B 的完整回归、发布安全、产物及 Python 文档门禁补验。A 的 17 项 Python
专项、19 项现有真实浏览器用例通过；其中 Operations 首次误用另一夹具端口，换其原有配置后 11 项通过。
上述两条新增复核均复现失败。复跑脚本、日志和 trace 位于工作树 Git 目录下
`validation-evidence/a61b50f542bc1fb1faf684d004f2d94982268263/a-final-review/`。
Slice 未关闭，CURRENT 与验收账本不变。
