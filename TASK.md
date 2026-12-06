# Task 63.4 — 配置发布不检查部署令牌

用户已授权激活。Developer 开始实施时转为 `IN PROGRESS`。
依据 [Slice 63](SLICE.md) 的修订 `4e7b9427`，RO-1/2/4、AC-01/02/03/05。
Task 63.3 已通过 B 复核，结果见 `ed1842a8`。

```text
Task ID: 63.4
Task Type: SLICE
Parent Slice: 63
Status: READY FOR B REVIEW
Task Base: ed1842a856bf2b4c7e0b2acda7b30fcbc86ecaa5
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
```

## B 复核 — 令牌改动专项通过，T4 待完成

已独立审查完整 `ed1842a856bf2b4c7e0b2acda7b30fcbc86ecaa5..2ccd47e5ea4ca292b7c63e492d266185fe05292a`。
API 专项 82 项、用生产构建的真实 Web 专项 6 项通过。OpenList 无令牌可保存、启用和改绑两类库；
TMDB 策略无令牌可保存和启用；完整 JSON、配置包和显式替换均可发布。S3 缺访问密钥、SMB 缺凭据和
Webhook 缺签名密钥仍在相应发布入口拒绝；核实了导入回包丢失不重发。
T4 未运行完，Task 保持 `READY FOR B REVIEW`，不要求 Developer 为下述 Slice 缺口返工。
日志：工作树 Git 目录 `validation-evidence/2ccd47e5ea4ca292b7c63e492d266185fe05292a/b-task63.4/`。

### Slice 63 重评 — FIX REQUIRED，暂不送 A 终审

- **P1 · RO-1/2/4、AC-03：新启用的自动化绕过非令牌凭据检查。** 管理员在 SMB 用户名和密码已配置时启用
  资源库，服务在缺少这两个变量的环境中重启。从「自动化 → 新建自动化任务」选择该库并点击「创建并启用」，
  页面提示成功，读回的 Active 中任务确实已启用；在同一实例用完整 JSON 给该库新增一条等价的启用任务，
  返回 422、指出两个变量，并保留提交前的 Active。见 `production-automation-credential.log`。
- **原因与范围：** `b27a0471` 给整份发布加入依赖凭据校验；自动化定义的 `_publish → activate` 未接入。
  这是已有的入口差异，不是 63.4 移除令牌检查造成的。请 A 放行自动化定义发布及现有表单的缺项提示、
  对应 API／真实浏览器测试。获批后由 B 规划：同一校验只检查本次新增、改绑或启用依赖所需的非令牌凭据，
  拒绝时保留输入和 Active，指出变量及补齐后如何继续；原定时授权、版本基线、回执和零探测不变。
- **其余结果：** 令牌政策通过专项；RO-3 的诊断独立、RO-4 的回执与快照固定、RO-5 的自动首发沿用已验收路径，
  仍需在最终候选完成回归。

## 目标与旅程

管理员在新环境从「存储管理 → 添加存储」填入 OpenList 地址和令牌变量名。令牌值没设置也能保存，
列表读回新存储；随后可把资源库绑到该存储并保存。「整理规则 → 元数据策略」的保存、启用同样不要求 TMDB 令牌。
从「系统设置 → 配置工具」导入完整 JSON 或配置包、或从原恢复卡「应用完整替换」也遵循同一规则。
保存成功不等于连接已验证，实际使用凭据时仍按原规则。缺本次所需的非令牌凭据时，保留输入和原状态，
指出对象、变量和下一步；补齐并重新加载服务环境后再提交。回包丢失时先核实原请求。

## Developer — 开发指导与文件范围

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

## 验收

- [ ] 单项新增 OpenList、启用、两类库绑定及 TMDB 策略保存／启用，令牌缺失或为空仍读回新 Active。
  确认卡不要求补齐令牌才保存；保存不调用远端、不发送通知、不受理工作。
- [ ] JSON、配置包、显式替换也按同一规则；结构、引用、权限、陈旧基线和包完整性仍按原规则拒绝。
  缺 S3 会话令牌可发布，缺适用的访问密钥、SMB 密码或 Webhook 签名密钥仍拒绝，响应不含凭据值。
- [ ] 原 Web 导入失败后可修正并提交。丢回包仍核实原请求，不重发；已受理工作保持原 pin。

## 测试

### Developer — 新增／修改与直接受影响测试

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

### B — acceptance and full regression

B 独立从存储管理、规则和配置工具核对发布和读回，用原 API 核对配置包与显式替换，审查完整 Base..候选并执行适用的
[T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
不改自动化授权、页面动作、配置包格式、实际诊断或运行。
