# NO ACTIVE IMPLEMENTATION TASK

## Task 63.3 — Webhook 保存与签名测试分离 · B PASS

完整复核 `1a6c1694513af539b1e8711563c84304136eb08f..da84d101965354eab15e3c2609671073fc8e78ac`。
后续只修改 `SLICE.md`、`TASK.md` 和 V2 目标文档；源码、测试、夹具、依赖锁和 Web 构建摘要匹配。

- 从「通知 → 新建 Webhook」或「编辑定义」可直接保存，不要求签名测试。缺签名密钥保留原 Active，
  提示变量和下一步。两人新建同名定义时，后提交的人读取最新配置，只改标识符即可保存；先保存的地址不变。
  保存回包丢失只核实原请求；显式签名测试和已有投递的原接收方不变。
- T4 按匹配输入合并已完成结果：Python 2,408 项通过、7 项外部 Storage／耐久环境用例跳过；
  Web 单测覆盖 1,933 项，浏览器全量 346 项通过（190 + 156）。Python 唯一失败为本 Task
  测试分工标题，已按模板修正并复跑通过。Web 单测全量 1,932 通过、1 项自动化复制取消后的焦点断言失败，
  独立复跑该文件 13 项全过；保留原失败记录。
- 真实 Webhook 8 项，直接 API 3 项；真实配置、存储、规则、自动化生命周期、两类库回执和快照固定路径已核对。
  静态检查、生产构建、源码外 wheel、Docker 两种部署与发布安全通过。63.2 已确认为旧问题的自动化设置失败不重开。
- 原始日志：工作树 Git 目录 `validation-evidence/da84d101965354eab15e3c2609671073fc8e78ac/b-task63.3/`。
  补齐记录：`validation-evidence/7acf5fa9cd835fa4b0d9d6568ead0235ac4f714f/b-task63.3-completion/`。

### Slice 63 重评

RO-3 的签名测试与保存分离、RO-4 的 Webhook 并发和回包恢复、RO-5 的自动首发已验证。
RO-1/2 及相关 RO-4 仍有最后一项改动：缺部署令牌时，完整导入、配置包以及存储、两类库和元数据策略的
单项保存仍可能拒绝，须由 63.4 按修订合同统一取消；此前自动化创建并启用的实测符合新令牌规则。
Slice 保持 ACTIVE，不进入 A 终审。下一步激活已获授权的 63.4。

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
