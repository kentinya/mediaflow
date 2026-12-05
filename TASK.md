# Task 62.2 — 管理员令牌启用定时计划与运行一次

按 A 已提交的 [Slice 62](SLICE.md) 修订（`9cba8613`）重规划同一 Task，保留原 Base 和
Task 62.1 的验收。交付 RO-3、RO-1 的自动化权限说明、AC-03 和 AC-04 的同版本自动化部分。

```text
Task ID: 62.2
Task Type: SLICE
Parent Slice: 62
Status: PLANNED
Task Base: d7913eb3e2df3f291abb8fd89e57e62b70460ba8
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## 目标

管理员在「系统设置 → API 令牌」为整理脚本签发管理员令牌。脚本通过现有 API 启用定时计划；
令牌到期或被吊销后（包括轮换时吊销旧令牌），旧令牌不能再发请求，但计划仍显示已启用、
按原时间运行，不用换令牌或重新启用。要停止定时整理，在「自动化」停用或移除计划。
脚本也可对保存的计划发起「运行一次」；
它不改变定时计划，原令牌失效后，在现有执行检查处停止尚未开始的文件操作，已发生的结果仍可核对。

## 开发指导

1. **启用时校验令牌，发布时保存计划授权。** 新签发的管理员令牌取得
   `GRANT_UNATTENDED_EXECUTION`；只读权限不变。聚焦保存、通用发布和配置包导入继续共用
   `publication_intents`，复用 `context()` 校验确切计划与执行范围。现有代码把发布人的
   `principalId` 同时用于审计和运行检查；对令牌发布，把实际发布令牌 ID 与执行时适用的
   管理员账号授权分别写入现有激活证据。账号关联由后端从签发记录确定，不由请求指定。
   新启用或执行范围变更在最终发布边界校验令牌及账号的当前权限，授权和审计随 Active 原子生效。
   吊销先提交则不授予；发布先成功则计划继续。未改变计划与范围的无关发布沿用原授权。
2. **定时工作读计划，不查发布令牌是否仍有效。** `resolve_principal` 从原 pin 读取已发布授权。
   `IntervalScheduler` 和 `AutomationExecutionAuthority` 在原准入、认领及文件效果检查处，
   校验该授权、现行管理员权限、当前计划状态和 `assert_schedule_continuity`。令牌到期、吊销
   或轮换不改变这些检查的结果。保留真实发布人，不把审计改成账号或替代令牌。显式停用或移除
   仍在现有边界停止新调度和后续效果；重新启用不恢复旧任务。原 Web 计划和业务 pin 沿用。
3. **「运行一次」继续查实际请求身份。** 移除 `service_api.py` 对 Bearer 的临时拒绝及对应
   动作投影限制；在 `AutomationRunOnceService` 和 Worker 共用按实际令牌 ID 读取实时权限的
   路径，供 API 和 resident 组装使用。不读明文、不更新最后使用时间、不换成账号身份。
   沿用原请求、保存定义、范围和 Active 校验；过期或吊销阻止新提交，已受理任务在下一次
   权限检查处停止后续文件操作，保留已完成和不确定的效果。回包不明先查原请求；令牌已失效时，
   从执行记录核对已受理任务，不用替代令牌认领原请求，不自动重发。
4. **沿用现有页面。** 在 `ApiTokensPanel.tsx` 写清管理员可启用定时计划和发起「运行一次」，
   吊销后旧令牌不能再请求，已启用计划照常运行。自动化列表、就绪状态、下次执行时间和执行记录
   继续反映实际计划及结果，不为令牌失效新增定时计划状态或要求重新授权。单次任务因令牌失效
   停止时，沿用原记录说明原因及已有结果。同步 `docs/deployment.md` 的脚本使用说明。

## 验收

- [ ] 从空库签发两档，使用真实 API 启用定时计划；发布本身不入队。用聚焦保存、通用发布和
  包导入核对新启用、变更范围和保留未变授权。只读请求得 403；已过期或吊销令牌发起的新请求
  得 401。失败的启用不改 Active、不留可执行授权。读回成功发布的确切范围和实际令牌审计。
- [ ] 独立 Scheduler／Worker 使用临时 Local 媒体：分别在到期受理前、已入队后和执行中吊销
  发布令牌或让它到期。旧令牌不能再请求；计划仍启用、就绪，吊销或到期不改下次执行时间。
  到期新工作和已受理工作照常执行、保留原 pin；列表和记录能读回实际文件结果。轮换、
  无关发布和重启后仍成立；Web 授权计划与其他计划不受影响。
- [ ] 通过现有入口显式停用或移除计划，新调度和未开始的定时文件效果停止。重新启用只受理后续
  工作，已完成和不确定的效果不重放。现行管理员账号授权不再有效时，定时执行仍受原约束。
- [ ] 管理员令牌对已停用的计划「运行一次」，只产生一个任务，不启用或推进定时计划。同一身份
  用原请求核对丢回包；替代令牌不能认领。过期或吊销后不受理新请求，已受理的单次任务在下一次
  检查处停止后续效果，不回滚、不重放、不打断已开始的 Storage 调用。
- [ ] 同版本备份恢复后，原令牌失效的已启用计划仍可运行；核对 Active、计划授权、令牌状态、
  原快照、文件结果和审计。审计区分账号、发布令牌、吊销和执行结果，日志与审计无令牌明文。
  便携配置包不携带凭证或原计划授权；导入需要启用时走当前权限检查。

## 测试

### Developer — affected tests

- 根目录：`.venv/bin/python -m unittest tests.test_api_token_automation_authority tests.test_api_token_business_authority tests.test_automation_execution_intent tests.test_v2_automation_operations.AutomationDisabledScheduleJourneyTests tests.test_automation_definition_publication.AutomationPublicationTests.test_create_enablement_requires_scheduled_execution_permission tests.test_v2_automation_run_once.RunOnceApiTests.test_disabled_definition_admits_task_before_worker_and_executes_without_confirmation`。
  新用例使用真实签发、临时 SQLite／Local 与可控时钟，核对两种发布／吊销顺序，以及定时和单次
  在令牌失效后的不同效果。更新 62.1 的临时拒绝断言，保留只读、会话边界和无关发布原授权断言。
- `web/`：`npm run test -- run src/features/configuration/ConfigurationPage.test.tsx src/features/operations/AutomationRouter.test.tsx`；
  `npm run typecheck`；`npm run build` 后运行
  `npm run test:e2e -- --config=playwright.python.automation.config.ts automation-lifecycle.python.spec.ts -g 'token schedule survives|disabling a plan|re-enabling|removal stops' --output=test-results/slice62-task2-automation`。
  复用现有真实 Web 生命周期夹具，新增 `token schedule survives`：用实际签发令牌启用计划，再在
  系统设置吊销，回到自动化核对状态、下次时间和后续执行记录，随后显式停用并核对停止结果。
- 运行变更文件的格式和静态检查、`python3 scripts/check_governance.py`、`git diff --check`。

### B — acceptance and full regression

在精确候选上跑 [适用 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
用现有服务入口和临时数据运行独立 API、Scheduler、Worker。对比定时与单次在到期、吊销、
显式停用后的准入和真实文件效果；核对原快照、审计、同版本重启／离线恢复。以生产 Web 构建
核对桌面和窄屏的签发、吊销反馈、计划状态及执行记录。集成候选另按 AC-04 在新版规则工作区
重验读写权限和原 pin。

## 非目标

不扩展账号或令牌档位，不新增授权页面、计划状态、接口或跨版本迁移；沿用运行库和配置包版本
边界，不提升旧令牌权限。不改规则模型、整理算法或主线工作树；本 Task 不做 Slice 61 集成。

## 上一 Task 复核

- Task 62.1：**PASS**，范围
  `be4f4f2e560d522b244338fad6cbc959658ace3b..d7913eb3e2df3f291abb8fd89e57e62b70460ba8`。
  从空库首设到签发，桌面和 390px 均验证填错时字段提示、按钮禁用且 Enter 不提交，
  改正可签发，下一次恢复只读／90 天。丢回包先读回，不重发。两档普通业务许可、真实文件结果、
  凭证管理边界和旧库拒绝已核对；最新会话夹具修正后，配置恢复、发布和 Worker 原快照三项均通过。
- 根目录 `.venv/bin/python -m unittest discover -s tests`：2,407 项，7 跳过、无失败。
  `web/` 的 `npm run test -- run`：1,933 项全过，前次 OpenList 核对失败未复现。
  默认 `npm run test:e2e` 分批覆盖 346/346：本轮续跑 89 过、2 失败（存储键盘焦点、
  Files 返回链接），两项原断言单独复跑通过。保留原失败日志；真实应用定向浏览器 7 项通过。
- 变更文件静态检查与治理通过。沿用 `64632479` 的全量静态、生产 Web 构建、浏览器、安装
  Wheel 与 Docker 四服务证据：之后仅变更 Task 状态和 Python 单测请求夹具，未改变这些门禁
  的输入。旧库拒绝使用 `6e3f5d17` 的实库证据，数据预检路径未变。日志在本工作树 Git 目录
  `validation-evidence/{d7913eb3,64632479,6e3f5d17}/task62-1-b/`。
- Slice 复评：RO-1 的双档签发、RO-2 的普通业务授权和 RO-4 的隔离数据边界已经交付。
  管理员档的自动化说明、RO-3 定时授权与单次执行、RO-4 的自动化恢复和 Slice 61 集成
  仍未完成。不提交 A 终审。
