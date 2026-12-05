# Task 62.2 — 管理员令牌授权自动化并可撤销

依据已提交的 [Slice 62](SLICE.md)，交付 RO-3、RO-1 的自动化权限说明、AC-03 和 AC-04
的同版本自动化部分。Slice 61 集成仍按父合同另行验收。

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

管理员在系统设置为整理脚本签发管理员令牌。脚本经现有 API 检查并启用计划，或对已保存的
计划显式「运行一次」。预期的任务和文件结果在自动化与任务中心可核对。令牌到期或被吊销，
原计划仍显示已启用，但说明为什么不能再定时执行、已经开始的工作停在何处，以及如何编辑
原计划重新授权。重新授权只让新的工作运行；旧任务与其他计划各自保留结果和权限。

## 开发指导

1. **复用凭证的当前权限。** `ApiTokenService`／SQLite 已按哈希查令牌及签发账号状态，HTTP
   使用令牌自身 ID；`service_api.py` 的 `_CurrentConfiguredPermissionAuthority` 和
   `mediaflow/resident_entry.py` 的 `_ConfiguredPermissionAuthority` 目前不能解析令牌身份。
   共用一个按已记录身份查实时权限的应用边界，读取令牌档位、当前许可、有效期、吊销和签发
   账号状态，不读明文、不更新脚本最后使用时间。账号继续以自身权限运行。新签发的管理员令牌
   取得 `GRANT_UNATTENDED_EXECUTION`；只读仍只读。沿用数据库版本边界，不改写已有令牌权限。
2. **接通现有入口和消费。** 移除 62.1 对 Bearer 「运行一次」的临时限制，沿用
   `AutomationRunOnceService` 的保存定义、请求身份、范围和 Active 校验。checked Enabled 的
   聚焦保存、通用发布和包导入继续走 `publication_intents`；审计记录实际授权主体，未改变的计划
   保留原授权。对失效授权，只能由当前有权限的身份显式重新授权原计划；普通发布、轮换和重启
   不接管原计划。`IntervalScheduler` 在现有准入处核验，记录令牌授权停止而非笼统的调度失败；
   `AutomationExecutionAuthority` 在 Worker 原认领和未执行效果的检查处重读实时权限。已开始的
   Storage 调用返回实际结果，原任务和快照不替换，不增加脚本专用入口或确认捷径。
3. **把真实结果接回现有页面。** 让 `executionReadiness` 表达当前定时授权，
   `web/src/entities/operations/automation.ts` 解析该状态，`AutomationInventory.tsx` 的行保留
   保存的启用状态，另显示授权失效原因，不把计划时间当成可执行时间；执行记录保留任务和独立
   文件结果。指向原编辑卡的停用再启用流程。更新 API 令牌页的管理员能力说明和吊销反馈：
   依赖该令牌的计划会停止，其他计划不受影响。不新增授权页面。

## 验收

- [ ] 新实例签发两档。用管理员令牌经真实端点启用计划，发布时不受理任务；独立 Scheduler 到期
  受理一次，独立 Worker 用原快照完成真实 Local 文件整理，列表和执行记录读回。用同档令牌对
  已停用定义「运行一次」，只产生一个任务，不启用或推进定时计划；同一身份的丢回复可读回原任务，
  新令牌不会认领该请求。只读与失效令牌不能授权或提交执行；签发账号失效也会停止该令牌的
  自动化权限。Web 原有路径不变。
- [ ] 分别在到期受理前及 Worker 执行期间使令牌过期、吊销：未进入的工作不受理；已开始的任务
  下次权限检查起不发出后续 Storage 写入，已有成功与不确定效果保留。查看自动化列表和执行记录
  能区分已启用、授权失效和各项实际结果；签发替代令牌、无关发布和重启都不自动恢复。
  同时验证独立 Web 授权计划及其他有效令牌授权计划继续运行。
- [ ] 从原计划显式停用再启用（或等效的已检查显式授权）后，新到期工作使用新授权和原定义，
  旧任务不换授权、不重放，审计可区分签发、授权、吊销与业务结果，且无明文。
  同版本备份恢复后再核对有效与已失效计划、令牌状态、Active、原任务快照和审计；配置包仍不含凭证。

## 测试

### Developer — affected tests

- 根目录：`.venv/bin/python -m unittest tests.test_api_token_automation_authority tests.test_api_token_business_authority tests.test_v2_automation_operations.AutomationDisabledScheduleJourneyTests tests.test_automation_definition_publication.AutomationPublicationTests.test_create_enablement_requires_scheduled_execution_permission tests.test_v2_automation_run_once.RunOnceApiTests.test_disabled_definition_admits_task_before_worker_and_executes_without_confirmation`。
  在新用例用真实签发令牌、临时 SQLite／Local 和可控测试时钟核对授予、失效、受理及文件效果；
  复用既有独立项和 Worker 边界用例，更新 62.1 的临时拒绝断言，不削弱只读和会话边界。
- `web/`：`npm run test -- run src/entities/operations/automation.test.ts src/features/operations/AutomationRouter.test.tsx src/features/operations/AutomationCreateDialog.test.tsx src/features/configuration/ConfigurationPage.test.tsx`；
  `npm run typecheck`；`npm run build` 后运行
  `npm run test:e2e -- --config=playwright.python.automation.config.ts automation-lifecycle.python.spec.ts -g 'token authorization|disabling a plan|re-enabling' --output=test-results/slice62-task2-automation`。
  复用现有生命周期用例和夹具，新增 `token authorization` 旅程，核对真实列表、停跑原因与重新授权。
- 运行变更文件的格式和静态检查、`python3 scripts/check_governance.py`、`git diff --check`。

### B — acceptance and full regression

在精确候选上跑 [适用 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
用现有服务入口和临时数据运行独立 API、Scheduler、Worker，验证真实令牌持久身份、时间和吊销发生
在受理前／执行中的差异，并核对媒体、原任务和审计。以生产 Web 构建从已启用计划进入停跑原因、
原编辑卡重新授权和执行记录，核对桌面、窄屏和同版本重启／离线恢复。集成候选另按 AC-04
在新版规则工作区重验读写权限和原 pin。

## 非目标

不扩展账号或令牌档位，不另建授权管理、定时重试、强行中断已开始的 Storage 调用或跨版本迁移。
不改规则模型、业务范围、整理算法或主线工作树；本 Task 不做 Slice 61 集成。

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
  管理员档的自动化说明、RO-3 自动化授权／执行／撤销、RO-4 的自动化恢复和 Slice 61 集成
  仍未完成。下一步是本 Task；不提交 A 终审。
