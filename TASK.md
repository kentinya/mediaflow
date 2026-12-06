# NO ACTIVE IMPLEMENTATION TASK

## Task 63.4 — 配置发布不检查部署令牌 · B PASS

完整复核 `ed1842a856bf2b4c7e0b2acda7b30fcbc86ecaa5..2ccd47e5ea4ca292b7c63e492d266185fe05292a`。
候选之后只改合同及复核文档；源码、测试、构建和部署输入未变。

- 从「存储管理 → 添加存储」保存没有部署令牌的 OpenList，读回已保存的存储和未配置的令牌状态；
  「整理规则 → 元数据策略」可直接保存并启用没有令牌的 TMDB 策略。JSON、配置包及显式替换同样可发布。
  S3 缺会话令牌仍可发布，缺访问密钥、SMB 凭据或 Webhook 签名密钥仍按适用规则拒绝。
- 从「系统设置 → 配置工具」提交失败后可修正再提交；回包丢失只核对原请求。
  Files 新任务读到新快照，已受理任务保留原快照。
- T4：Python 2,415 项，2,408 通过，7 项专用 Storage／耐久环境未配置而跳过；Web 单测 1,933 项、浏览器全量 346 项通过。
  真实 Python 浏览器 75 项（配置 18、规则和存储 45、Files 和通知 12）通过。
  治理、Ruff、编译、样例、Web 静态检查及构建、源码外 wheel、Docker 两套部署及发布安全通过。
  本地虚拟环境无 pip，依赖检查和隔离 wheel 构建使用 uv；真实通知复核首次用了错误端口，按该用例现有配置运行后全过。
- 原始证据：工作树 Git 目录 `validation-evidence/2ccd47e5ea4ca292b7c63e492d266185fe05292a/`
  下的 `b-task63.4/`（专项和真实 SMB 对照）及 `b-task63.4-t4/`（全量门禁）。

## Slice 63 重评 — FIX REQUIRED

63.4 的 PASS 按当时合同保留。按新合同，自动化现有发布能在缺 SMB 凭据时保存，不应增加检查。
当前阻塞是完整 JSON 和共享发布仍会因缺 SMB、S3/R2 或 Webhook 凭据拒绝；
存储复制、启停及部分写入回执仍读取部署凭据状态，确认卡也提示保存要查凭据。
诊断与提交分离、原子生效和回执、任务快照固定、默认首发及损坏恢复已有复核证据；
新候选仍须按新口径复评全部 RO-1～5、AC-01～06。

## Task 63.5 草案 — 配置保存和发布不查外部依赖或部署凭据

依据 Slice 63 合同 `8f65f1e17a8638c8008907deb0a3d8223321022f`，RO-1～4、AC-01～05。
类型：SLICE（父 Slice 63）。难度：Medium；测试级别：T4。
本草案未激活；获实施授权后记录正式 Task Base。

### 目标与旅程

管理员从「存储管理 → 添加存储」选 SMB，填主机、共享和凭据变量名。即使变量为空或未设置，
按「保存」也能读回已生效的存储。主动点「查看」才检查连接并报告缺凭据；补齐部署环境后重新查看，
不重发保存。把这个存储绑定到资源库后，从「自动化 → 新建自动化任务」选该库并「创建并启用」，
与在配置工具提交等价 JSON 一样能读回启用结果。规则、设置、Webhook、配置包和显式替换遵循同一原则。
配置错误或越权不改变 Active；已知拒绝修正后再提交，丢回执只核对原请求。

### Developer — 开发指导与文件范围

1. 在 `mediaflow/application/configuration_snapshot.py` 的 `publish_document` 和
   `publish_validated_successor` 共用校验中，删除凭据收集、环境变量查询和只服务于凭据检查的依赖遍历。
   保留候选／原 Active 的本地引用比较：启用中的库不能新指向停用 Storage，仍拒绝停用被启用库引用的 Storage。
   保留字段、凭据引用格式和明文限制、运行时绑定、并发基线及原子审计。不改变自动化的发布方法或运行授权。
2. `mediaflow/application/configuration_objects.py` 中，存储复制和启停现在通过
   `storage_form_document` 取候选，却读了随后丢弃的 `secretReadiness`。
   让候选和写入回执复用只取配置的投影；`mediaflow/interfaces/service_api.py` 中的
   `_storage_save_response` 及 revision 对象 API 的 Storage 创建、更新回执只从已发布快照回显目标。
   后两者不调用包含 Storage/Webhook 凭据就绪状态和测试证据的 `revision_detail`。
   保留现有字段、脱敏和 Active 身份。存储表单的写入回执用 `secretReadiness: []` 保留原数组格式，
   独立 GET 及「查看」继续按原逻辑读取就绪状态。
   同步移除这两个文件及 `mediaflow/application/package_exchange.py`、
   `mediaflow/application/rules_workspace_commands.py` 对发布专用 `ConfigurationPublicationCredentialMissing`
   的映射或传播分支。包完整性、授权、冲突及其他错误不变。
3. `web/src/features/storage/StorageEditDrawer.tsx` 的确认步骤写清「保存只校验配置，不检查凭据或连接；
   保存后可用『查看』检查」，去掉要求保存前补环境变量的警告。
   `web/src/features/storage/StorageManagementPage.tsx` 的已拒绝复制恢复只按配置比较来源，
   不因部署就绪变化要求重新选用来源；保留真实源变更提示及未知结果核对。不改表单布局或操作。

### 验收

- [ ] SMB 增改、复制及启停、S3/R2 保存、两类库保存或改绑、Webhook 创建／编辑／启用，
  在适用凭据未设置或为空时直接发布。写入和回执不查询这些变量，不探测外部依赖；
  从已有页面读回确切 Active。主动「查看」和签名测试仍能报告欠缺，无自动测试、通知、任务受理或媒体写入。
- [ ] 已有自动化创建并启用、编辑启用和改绑、兼容 API 与等价完整 JSON 都能使用该 SMB 资源库并读回；
  便携包导入及损坏 Active 的授权显式替换同样可用。保留原定时执行权限与回执。
- [ ] 保留非法凭据引用、明文凭据、存储引用、权限、旧基线、包校验及持久化失败的拒绝；
  旧 Active 不变，按原入口修正；丢回包不重发，原任务快照不变。回执和审计不含凭据值。

### Developer — 新增／修改与直接受影响测试

- `test_storage_page_local_save.py`、`test_guided_storage_lifecycle.py`：改造已有 Add/Edit、复制、启停、revision 对象
  API 用例。在写入调用范围观察所用测试变量零查询及零适配器操作，然后用现有读接口单独核对已发布值和就绪状态。
  保留本地路径和引用失败的用例。
- `test_configuration_status.py`、`test_configuration_snapshot.py`、`test_configuration_package_exchange.py`：
  复用真实发布、损坏恢复及包导入夹具，将凭据拒绝改为无凭据成功；保留非法候选、失败回滚、权限和回执。
- `test_v2_notification_operations.py`、`test_v2_automation_lifecycle.py`：通过已有命令覆盖无签名密钥的
  Webhook 生命周期、无部署凭据的 SMB 资源库与自动化的创建／编辑及兼容入口；
  分开断言显式诊断及实际运行的权限不变。
- 复用 `test_resource_library_activation.py` 和 `test_media_library_activation.py` 的保存入口，
  核对改绑到已启用但凭据尚未配置的 Storage 可以发布，改绑到停用 Storage 仍拒绝。运行受影响模块：

```sh
.venv/bin/python -m unittest -v \
  tests.test_storage_page_local_save tests.test_guided_storage_lifecycle \
  tests.test_configuration_status tests.test_configuration_snapshot tests.test_configuration_package_exchange \
  tests.test_v2_notification_operations tests.test_v2_automation_lifecycle \
  tests.test_resource_library_activation tests.test_media_library_activation tests.test_v2_rules_workspace_commands
```

复用 `StorageManagementPage.test.tsx` 覆盖复制恢复。更新 `storage-dialog.python.spec.ts` 的 SMB 与确认说明、
`configuration-settings.python.spec.ts` 的完整 JSON 拒绝／回执用例（用实际非法字段保持拒绝路径，合法稿保留无密钥 Webhook）、
`operations-inventory.python.spec.ts` 的无签名密钥新建与启用，用已有测试入口查明缺项；
`automation-lifecycle.python.spec.ts` 用现有自动化卡片核对选用 SMB 资源库后能发布。
改动的真实浏览器用例加 `[Task63.5]`，沿用现有夹具，不加测试端点。于 `web/` 运行：

```sh
npm run test -- run src/features/storage/StorageManagementPage.test.tsx
npm run build
npm run test:e2e -- --config=playwright.python.config.ts storage-dialog.python.spec.ts -g 'Task63[.]5'
npm run test:e2e -- --config=playwright.python.config.ts configuration-settings.python.spec.ts -g 'Task63[.]5'
npm run test:e2e -- --config=playwright.python.config.ts operations-inventory.python.spec.ts -g 'Task63[.]5'
npm run test:e2e -- --config=playwright.python.automation.config.ts automation-lifecycle.python.spec.ts -g 'Task63[.]5'
```

对所改文件运行 Ruff format/check 或 Prettier check，并跑治理和 `git diff --check`。

### B — acceptance and full regression

独立审查完整 Task Base..Head，先从存储、Webhook、自动化及配置工具真实入口验证保存、Active 读回、显式诊断、
失败与核对路径，再复评全部 Slice 结果。执行 [T4](docs/development-workflow.md#shared-full-regression-commands)；
旧 63.4 结果不替代改动后的门禁。测试墙钟时间少于本轮复核时间的一半，时间不足则保留未跑门禁，不出 PASS。
不改诊断、实际运行、Scheduler／Worker、RBAC、持久化或部署；不新增入口。
