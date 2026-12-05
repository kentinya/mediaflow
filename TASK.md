# Task 63.1 — 默认配置自动首发与整份配置本地发布

以已提交的 [Slice 63](SLICE.md) 修订 `8db50034` 为准。由同一 Task 完成系统默认首发
及整份配置的本地发布（RO-1、RO-2、RO-4、RO-5；AC-02、AC-03、AC-05、AC-06）。
保留原 Base、现有候选和待修复的测试夹具，不开新 Task。

```text
Task ID: 63.1
Task Type: SLICE
Parent Slice: 63
Status: FIX REQUIRED
Task Base: cf0f293c0ef6bc69e4da1018431501eb28c8966b
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## 目标与旅程

新实例启动时自动发布一版默认配置，不需要媒体挂载、业务凭据或提前创建账号。
管理员按原流程创建账号并登录，在「系统设置 → 配置工具」看到实际生效的默认值和
「配置已激活，媒体业务尚未配置」。可直接保存设置或导入完整 JSON。已存在的 Active
在重启时不变；曾发布过但 Active 缺失或损坏，仍从现有恢复卡显式替换。若新实例首发提交失败，
启动错误说明原因和处理办法；修正后重启，不要求管理员补做初始化。

有 Active 后，完整 JSON、便携配置包和显式替换只做本地校验。缺本次适用凭据时，
保留输入与原状态，指出对象、变量和补齐方式。冲突时读回当前版本再决定；丢回包按原请求
只读核对，不自动重发。

## Developer — 开发指导

1. 将首发放在 `mediaflow/resident_entry.py` 的生产 API 路径：通过现有适用性检查并持有
   维护租约后，在 `main` 的 API 分支解析将实际消费的配置前调用
   `ManagedConfigurationService`。不在 Worker、健康检查、登录或 GET 请求上写配置。
2. 在 `configuration_snapshot.py` 复用 `build_first_setup_starter_document` 和当前
   `publish_document` 的本地校验、事务和审计。只有从未发布且当前没有 Active 才发布，
   审计记系统。并发启动时沿用事务的 Active 比对；先提交者发布，另一实例只读回胜出的配置。
   已有发布记录但 Active 无法消费时，保留原管理恢复路径。首发事务失败不报就绪；
   修正失败原因并重启后按同一流程发布。
3. 从 `service_api.py` 退役 `POST /api/configuration/initialize`，在
   `ConfigurationPage.tsx` 和 `configuration-api.ts` 移除按钮与请求。首次可用的 Web/API
   已有默认 Active；正常完整 JSON 从页面已读的 Active 提交，保留 revision、version、digest
   并发校验和原请求回执核对，不引入另一条首发路径。包导入和显式替换保留现有权限及基线。
4. 在已定位的四个成功发布夹具内补本地测试值：`test_configuration_successor_draft.py`、
   `test_execution_authorization.py`、`test_v2_automation_operations.py` 和
   `test_container_deployment.py`。TMDB 使用 `TMDB_ACCESS_TOKEN` 或 `TMDB_TOKEN` 任一项；
   OpenList 示例另提供 `OPENLIST_TOKEN`。不靠全局环境补值，不改变业务拒绝规则和原断言。

## 文件范围

- 本轮产品：步骤 1–3 的五个文件。候选中的 `configuration_objects.py` 和
  `package_exchange.py` 已接入本地发布，保留当前改动。
- 后端实测复用 `tests/test_configuration_status.py` 的 `run_api_entry` 夹具；
  `tests/test_management_setup.py`、`tests/test_guided_storage_lifecycle.py` 只迁移依赖
  手动首发的断言和夹具。四个旧发布夹具按步骤 4 调整。
  从生产启动到 Web 登录的链路复用 `scripts/docker_empty_baseline_smoke_test.py`。
- Web 单测使用 `web/src/features/configuration/ConfigurationPage.test.tsx`；
  迁移 `web/tests/e2e/rules-readiness.spec.ts`、`storage-management.spec.ts`
  的手动首发场景和 `web/tests/fake-server.mjs` 对应夹具，保留原入口、返回和只读断言。
  普通导入及原请求核对继续用 `web/tests/e2e/configuration-settings.python.spec.ts`。
  已交付的诊断、安全和 pin 测试继续运行。

## 验收

- [ ] 使用真实生产入口和临时 SQLite 启动：无挂载和业务凭据即可成功。首次登录前已写入
  一份默认配置和系统审计；登录、查看、刷新和重启均不增发。默认值与运行时读回相符，
  没有媒体业务对象、任务、投递或媒体写入。Web 不再出现初始化按钮，旧 API 不再发布。
- [ ] 同库并发启动只成功写入一版；首发事务失败不留发布记录，修正后重启可完成。已有
  Active 的实例不写默认配置；历史 Active 缺失或损坏的实例保留状态，不回到首次启动。
  显式替换成功才成为新 Active，失败不改旧状态。
- [ ] 合法完整 JSON 和业务配置包可离线发布；保留字段／路径、引用、RBAC、凭据范围、
  包格式及完整性校验。新增、改绑、启用和显式替换按适用范围检查凭据，缺失或空值能纠正，
  TMDB 任一变量即可；无关旧缺项、停用副本不阻断。响应与审计不含凭据值，提交零探测、
  零发送、零任务受理、零媒体写入。
- [ ] 两会话从同一已生效版本导入只能一方成功，另一方保留输入并读回当前版本。
  提交失败不发布；丢回包后按原请求核对，不重发，区分该请求结果与当前 Active。
  后续新准入采用新快照，已受理工作保留原 pin。

## Developer — 受影响测试

在仓库根验证真实启动、恢复、退役入口、整份发布及直接受影响回归：

```sh
.venv/bin/python -m unittest \
  tests.test_configuration_status tests.test_configuration_snapshot \
  tests.test_configuration_package_exchange tests.test_configuration_destination_activation \
  tests.test_configuration_objects tests.test_management_setup tests.test_guided_storage_lifecycle \
  tests.test_configuration_successor_draft tests.test_execution_authorization \
  tests.test_v2_automation_operations tests.test_container_deployment tests.test_webhook_url_security \
  tests.test_system_settings_management tests.test_automation_settings_management
```

在 `web/` 给改动的浏览器场景加 `[Task63.1]`；由既有夹具验证 Web 直接读出已生效配置，
未发送初始化请求，并保留原导入和丢回包用例：

```sh
npm run typecheck
npm run test -- run src/features/configuration/ConfigurationPage.test.tsx
npm run build
npm run test:e2e -- rules-readiness.spec.ts storage-management.spec.ts -g 'Task63[.]1' --output=test-results/slice63-startup-web
npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts -g 'Task63[.]1|two sessions|lost apply answer' --output=test-results/slice63-publication
```

对改动文件跑 Ruff、Prettier 检查，提交前运行 `python3 scripts/check_governance.py`
和 `git diff --check`。不把 B 的 Docker 和全量门禁交给 Developer。

## B — 独立验收

复核完整 Task Base..候选，运行 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
用现有生产 Docker 和 Playwright 链路检查首启、登录、读回及零发布请求，保留原媒体执行回归：

```sh
.venv/bin/python scripts/docker_empty_baseline_smoke_test.py --image mediaflow:slice63-task1-b
```

在 `web/` 运行 `npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts --output=test-results/slice63-task1-b`。
核对生产入口的单版首发与系统审计、失败后重启、已发布库重启和显式恢复，再从真实 Web
核对桌面和窄屏的基线、拒绝后的输入与只读回执；用本地可计数替身核对零探测。

## 非目标

不改变账号创建、登录、SQLite schema、维护入口和部署参数；不生成业务对象。
不切换规则、存储、两类库的单项发布或 Webhook 表单测试门槛，不改单项诊断、系统设置与
自动化业务逻辑、媒体执行、通知投递和包格式。

## 上一候选复核

`cf0f293c..b27a0471` 的 B 结论为 FIX REQUIRED。独立抽查 19 项通过；6 个旧夹具在 Base
全过、候选无凭据均 422、补本地值后全过。T4 未运行。旧流程的「两个未初始化会话都能
提交首份 JSON」已实测；新合同退役这条首发旅程，改验收并发启动只生成一版，并保留
对已有 Active 的导入并发校验。原始日志在 Git 公共目录
`validation-evidence/b27a0471be3bc4c7a464b25cc1aa2632a1e9e766/b-task63.1/`。
