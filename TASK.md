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

### Slice 63 重评 — FIX REQUIRED，暂不送 A 终审

- **P1 · RO-1/2/4、AC-03：** 管理员在 SMB 用户名和密码齐备时启用资源库，服务在缺少这两个变量的环境中重启。
  在「自动化 → 新建自动化任务」选该库并点击「创建并启用」，页面报成功，读回的生效配置确实启用了任务；
  同一部署从完整 JSON 添加等价定义，却拒绝并保留原配置。已有 API 的启用命令也能发布同一缺项
  （`automation-existing-api-comparison.log`）。原因是现有定义发布没有接上 `b27a0471` 引入的共享依赖校验，
  不是 63.4 移除令牌检查造成的。A 已放行修复范围（`d6fe7a4c`）。
- **其余合同结果：** 规则、存储、两类库、系统设置、通知和整份发布保留本地校验；所有发布不要求令牌值。
  RO-3 的测试与保存独立、RO-4 的原子发布／原请求核对／快照固定、RO-5 的默认首发、重启和损坏恢复均有验证。
  最终候选仍须完成适用的 Slice 门禁。

## Task 63.5 草案 — 自动化定义发布校验新依赖

依据 Slice 63 合同修订 `d6fe7a4c`，RO-1/2/4、AC-01/03/05。类型：SLICE（父 Slice 63）。难度：Medium；测试级别：T4。
此草案未激活；获实施授权后，记录正式 Task Base。

### 目标与旅程

管理员在 SMB 凭据齐备时启用资源库。重启后如果缺少 SMB 用户名或密码，从「自动化 → 新建自动化任务」
选库并点「创建并启用」，或从已有「编辑」卡启用或改绑到该库后保存，均与完整 JSON 一样拒绝。
卡片保留输入和启用选择，指出缺少的变量名；补齐变量、重新加载服务环境后，在原表单再次提交即可，不必先做连接测试。
保存成功后回列表读回启用状态；保存本身不运行任务。

### Developer — 开发指导与文件范围

1. `mediaflow/application/automation_workspace_commands.py` 的 `_publish` 使用
   `mediaflow/application/configuration_snapshot.py` 中的 `publish_validated_successor`，
   传入组合候选时捕获的 Active。沿用已有依赖图和凭据规则，不在自动化重写。保留 `automation_intent_ids`
   传到 `_publish_prepared`，保留候选校验、`before_publish`、事务围栏、请求审计和精确回执。
   按现有 Rules 保存方式释放临时候选；让 `ConfigurationPublicationCredentialMissing` 到达已有 API 422 映射，不包装为 503。
   移除只删除依赖边，不引入新凭据检查；保留原移除流程。
2. `mediaflow/application/configuration_objects.py` 中 `SCHEDULE` 的既有通用发布也接到同一规则：
   `/api/automation/task-definitions` 的兼容命令和 revision 对象命令共用此路径。
   保留请求、原 Active 基线、权限与回执；不新增路由。仅需接线时改 `mediaflow/interfaces/service_api.py`。
3. 在 `web/src/features/operations/AutomationCreateDialog.tsx` 和 `AutomationEditDialog.tsx`
   的已知拒绝分支处理 `configuration_credential_missing`。用客户端现有 `details.nextAction`
   展示变量名和恢复步骤，保留输入。正常成功、冲突、未知结果核对使用原入口和逻辑。

### 验收

- [ ] 新建并启用、编辑启用、启用中改绑和已有 API 启用，对本次新用 SMB 依赖报告同样的缺项；读回确认原 Active 未变。
  补齐变量后再次提交成功，审计、定时授权和生效配置一致；发布不探测存储、不受理 Task、不发送通知。
- [ ] OpenList 缺令牌不拦启用；旧的无关缺项不拦发布；停用、移除和停用副本不要求补齐其退出使用或未投入使用的凭据。
- [ ] 仍拒绝越权和旧基线；已受理任务的快照不变，丢回包只核对原命令，不重新发布。

### Developer — 新增／修改与直接受影响测试

复用 `tests/test_v2_automation_lifecycle.py` 的真实 API／SQLite 夹具，覆盖上述发布、恢复和兼容 API 的 422，
再跑原直接受影响的定义生命周期用例。仓库根运行：

```sh
.venv/bin/python -m unittest -v tests.test_v2_automation_lifecycle tests.test_automation_task_definition
```

在 `web/tests/e2e/automation-lifecycle.python.spec.ts` 增加 `[Task63.5]` 用例。用临时 SQLite、
现有 `python -m mediaflow.resident_entry api` 和真实构建复走「先配好 SMB 库 → 移除变量后重启 →
同一表单拒绝并保留输入 → 补齐变量后重启 → 原表单提交并读回」；不改共享夹具或增加测试端点。
从 `web/` 运行：

```sh
npm run build
npm run test:e2e -- --config=playwright.python.automation.config.ts automation-lifecycle.python.spec.ts \
  -g 'Task63[.]5|one submission with the explicit choice|edit, enable, copy and removal|committed create with a lost response|a submitting save blocks accidental departure'
```

另对所改 Python 跑 Ruff（format/check），所改 Web 文件跑 Prettier（check），并跑治理与差异检查。

### B — acceptance and full regression

独立从原 Web 创建、编辑入口及已有 API 核对 SMB 拒绝、恢复和缺令牌仍可发布，核对旧 Active、
定时授权及读回；复核完整 Base..Head，执行 [T4](docs/development-workflow.md#shared-full-regression-commands)。
不改系统／自动化运行设置、执行授权、Scheduler／Worker、schema、独立诊断或运行一次。
