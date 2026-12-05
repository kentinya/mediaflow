# Task 63.1 — 整份配置本地校验后原子发布

用户已授权实施 Task 63.1。范围以已提交的 [Slice 63](SLICE.md) RO-1、RO-2、RO-4 和
AC-02、AC-03、AC-05 的整份发布部分为准；A 仅代 B 规划，后续由 B 独立验收。

```text
Task ID: 63.1
Task Type: SLICE
Parent Slice: 63
Status: READY FOR B REVIEW
Task Base: cf0f293c0ef6bc69e4da1018431501eb28c8966b
Difficulty: High
Test Level: T4
Planner / Reviewer: A FOR B (PLANNING ONLY) / B
```

## 目标与旅程

管理员在「系统设置 → 配置工具」首次初始化空配置，或在「导入配置」粘贴完整 JSON
／便携配置包并选择「核对并应用」。Active 不可用时继续走现有显式完整替换。
远端不可用或本地媒体目录未挂载，不妨碍本地校验通过的候选成为真实 Active；
缺本次适用凭据时，指出对象、变量名和补齐方式，保留原输入和原状态。冲突时读回当前
版本再决定；若回包丢失，完整发布、导入和替换沿用原请求的只读核对，不自动重发。
空初始化成功仍显示媒体业务尚未配置。

## 实施步骤

1. `configuration_objects.py` 的 `publish_document` 目前通过 `readiness` 调用
   `_checked_successor_evidence`；`package_exchange.py` 根据业务区段差异传
   `run_checks`。只替换这条整份发布门槛，空初始化、完整 JSON、显式替换和便携包
   都走同一服务端本地校验。去掉导入的探测分流，不去掉格式、完整性、适用性、来源
   revision/digest 及接收部署校验。不改现有对象保存和诊断路径。
2. 在 `configuration_snapshot.py` 的发布准备阶段复用规范化候选和同一次读取的可信
   Active，为适用凭据检查提供准确基线，不另读一份 Active 来决定差异。凭据差异基线
   与事务围栏分开：不能信任旧对象内容时，不省略原并发约束。按父 Slice 口径
   检查本次新增、改动并投入使用的对象及新增、改绑或启用的依赖；首次或既有显式恢复
   无可信基线时检查候选中投入使用的对象和必要依赖。空初始化、单纯退出使用和无关旧
   缺项不阻断。复用已有 Storage 环境变量定义、TMDB 两变量择一及适用的 Webhook
   `secretEnv` 规则；只检查本地是否存在，缺失或空值返回脱敏、可纠正的错误。
3. 保留结构、字段／路径、依赖引用、Webhook URL 安全、部署身份及执行授权校验。
   发布仍经过原运行时准备和原子事务，保留基线围栏、审计与既有回执核对。
   `service_api.py` 仅按需接线或映射缺凭据错误；若原页面无法正确显示拒绝原因，
   或出现要求先探测的提交提示，才最小调整 `ConfigurationPage.tsx`。

## 文件范围

- 拟改产品：`mediaflow/application/configuration_snapshot.py`、
  `mediaflow/application/configuration_objects.py`、`mediaflow/application/package_exchange.py`。
  按上面的条件才改 `mediaflow/interfaces/service_api.py` 或
  `web/src/features/configuration/ConfigurationPage.tsx`。
- 测试：`tests/test_configuration_snapshot.py`、`tests/test_configuration_status.py`、
  `tests/test_configuration_package_exchange.py`、`tests/test_configuration_destination_activation.py`
  和 `web/tests/e2e/configuration-settings.python.spec.ts`。目的地验收文件只更新
  整文档发布的旧门槛断言，保留显式诊断和对象激活覆盖。仅在既有发布夹具直接受影响时，
  才调整 `tests/test_configuration_objects.py`、`tests/test_webhook_url_security.py`
  或 `scripts/operations_inventory_harness.py`；不弱化安全断言。其他文件不改。

## 验收标准

- [ ] 空库可无部署业务凭据、无挂载初始化；首次及后续完整 JSON、变更业务区段的合法
  便携包与既有显式恢复入口可发布。Storage 根路径探测、TMDB 请求、Webhook 发送、
  任务受理与媒体写入次数均为零；读回的真实 Active 与成功回执一致。
- [ ] 新增、改绑、启用和无可信基线的候选缺适用 Storage、TMDB 或 Webhook 凭据时拒绝；
  覆盖缺失和空值、TMDB 任一变量单独存在、已有无关缺项和停用依赖。补齐本次缺项后
  可再提交，不要求连通或测试证明；错误和审计不含凭据值。
- [ ] 不合法字段、路径或引用、无权发布或替换、陈旧或损坏的包、并发冲突及事务失败
  都不发布。首次失败仍未初始化；旧 Active 不可用时不会静默回到首次初始化。
  覆盖现有受支持的恢复场景，不新增修库路径。
- [ ] 两个会话以同一真实基线提交只能有一方成功；丢回包后按原请求核对，不重发，
  并区分「本次已发布」与「目前仍为 Active」。发布后新准入使用新快照，已受理工作
  保留原 pin。系统设置和自动化设置的既有本地应用不被无关缺项阻断。

## Developer — 受影响测试

- 仓库根，覆盖初始化／恢复、凭据差异、包完整性、并发／事务、回执、pin，
  以及保留的对象诊断、安全和设置门槛：

  ```sh
  .venv/bin/python -m unittest \
    tests.test_configuration_snapshot tests.test_configuration_status \
    tests.test_configuration_package_exchange tests.test_configuration_destination_activation \
    tests.test_configuration_objects tests.test_webhook_url_security \
    tests.test_system_settings_management tests.test_automation_settings_management
  ```
- `web/`，在既有真实 Python / 临时 SQLite 配置中补 `[Task63.1]` 用例，验证
  配置工具离线发布、拒绝后的原输入和原请求核对。对空初始化和故障替换复用 API
  临时库夹具，不用模拟 HTTP 成功代替真实发布。

  ```sh
  npm run typecheck
  npm run build
  npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts -g 'Task63[.]1|log retention|refused apply|two sessions|lost apply answer' --output=test-results/slice63-task1-settings
  ```

  端口占用则错峰运行，不复用其他工作树的服务。用 Ruff 检查改动的 Python 文件；
  在 `web/` 用 `npx prettier --check tests/e2e/configuration-settings.python.spec.ts`
  检查浏览器用例，若改配置页面也对该文件执行 Prettier 检查。提交前运行
  `python3 scripts/check_governance.py` 和 `git diff --check`。

## B — 独立验收与全量回归

在提交候选上运行 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)
及真实 Web 用例（在 `web/`，使用 T4 门禁生成的候选构建）：

```sh
npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts --output=test-results/slice63-task1-b
```

用生产 Web、真实 API 和临时 SQLite 核对桌面／窄屏的发布、拒绝和只读恢复；
分别用空库、带可信 Active 的库与既有媒体运行时不可用的库验证初始化、发布、
导入与显式恢复。用可计数的本地替身证明零探测，而不只以 HTTP 成功作为证据；
检查权限、事务、精确回执及新旧 pin。记录候选范围、实际结果和脱敏证据。

## 非目标

不切换规则、存储、两类库的单项命令或 Webhook 表单／签名测试门槛，不改系统设置和
自动化的业务逻辑。不改显式诊断、实际整理和投递、持久化 schema、包格式、部署或
发布回执协议。Slice 63 仍须在后续 Task 完成其余入口后才能验收。

## Developer 交接

Task 受影响回归 244 项、真实 Python / SQLite 浏览器 5 项已通过。额外验证发现 4 个现有测试文件的
首发夹具未提供新门槛所需的部署凭据：原 HEAD 的 6 个抽查用例均通过，候选在清空凭据后均以 422
拒绝，补入本地测试值后均通过。夹具超出当前改动清单，交 B 复核并请 A 确认调整范围。
