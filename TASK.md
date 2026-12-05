# Task 62.2 — 管理员令牌授权任务与定时计划

按 A 已提交的 [Slice 62](SLICE.md) 修订（`4126eaba`）重规划同一 Task，保留原 Base 和
Task 62.1 的验收记录。交付 RO-2 已受理工作边界、RO-3 自动化、RO-1 的自动化权限说明，
以及 AC-02、AC-03、AC-04 对应验收。

```text
Task ID: 62.2
Task Type: SLICE
Parent Slice: 62
Status: READY FOR B REVIEW
Task Base: d7913eb3e2df3f291abb8fd89e57e62b70460ba8
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## 目标

管理员在「系统设置 → API 令牌」为脚本签发令牌。脚本可通过现有 API 启用定时计划、运行一次，
或提交已有的普通文件和整理任务。服务端受理后，即使还在排队或回包丢失，令牌到期、吊销或
权限变化也不改变本次工作；已启用计划仍按原时间运行。管理员可从任务中心、自动化执行记录
或原库「当前页面操作状态」查看实际结果；要停止工作，使用对应的取消、停用或移除入口。
只提交了准备或分析的，执行前仍须另行确认并校验当前权限。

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
   校验该授权、现行管理员权限、当前计划状态和 `assert_schedule_continuity`。发布令牌到期、
   吊销或权限变化不改变这些检查的结果。审计保留真实发布人。显式停用或移除仍在现有边界停止
   新调度和后续效果；重新启用不恢复旧任务。原 Web 计划和业务 pin 沿用。
3. **「运行一次」在受理前查令牌，受理后查任务证据。** 移除 `service_api.py` 的 Bearer
   临时拒绝及动作投影限制。在 `AutomationRunOnceService` 的现有持久化受理边界核验真实令牌
   当前权限，沿用 `admit_scheduled_task` 保存原身份、请求、执行意图、范围和 Active pin。
   `AutomationExecutionAuthority` 目前从调度记录取发起人并复查实时权限；对令牌已受理的
   单次任务，改为核对原任务授权，不在 Worker 认领或文件效果边界重查令牌。保留 Web 原有的
   账号约束，以及任务取消、路径、策略、认领围栏和结果检查。单次任务不启用或推进定时计划。
4. **普通文件和手动整理沿用同一受理边界。** `DirectFileTransferService.submit_transfer`、
   `DirectFileCommandService.submit_delete` 已通过 `admit_files_transfer` 保存清单、逐项授权和 pin；
   手动整理确认后，`ManualOrganizeExecutionService` 的 Worker 读取已消费的精确授权。复用这些
   记录和请求标识，在原受理提交中保存实际令牌身份及缺少的请求关联；不替换现有 Worker 流程。
   受理时令牌必须仍有效且有该动作权限，受理后 Worker 不查令牌。仅准备或分析不授权文件效果；
   确认、人工续接和取消走各自现有入口，重新校验当前权限、原范围和归属。
5. **沿用现有页面与读回。** 在 `ApiTokensPanel.tsx` 更新管理员说明和吊销反馈：旧令牌不能
   继续请求，已受理任务和已启用计划不受影响。回包不明用现有授权入口核对任务及结果，不重发、
   不用替代令牌认领原请求。复用任务中心、自动化执行记录和原库操作状态；不增加状态或页面。
   同步 `docs/deployment.md` 的脚本使用说明。

## 验收

- [ ] 从空库签发两档，使用真实 API 启用定时计划；发布本身不入队。用聚焦保存、通用发布和
  包导入核对新启用、变更范围和保留未变授权。只读请求得 403；已过期或吊销令牌发起的新请求
  得 401。失败的启用不改 Active、不留可执行授权。读回成功发布的确切范围和实际令牌审计。
- [ ] 独立 Scheduler／Worker 使用临时 Local 媒体，验证发布令牌到期、吊销或失去所需权限后，
  已启用计划仍就绪，下次时间不变；到期新工作和已受理的定时工作照常执行、保留原 pin；
  列表和记录能读回实际文件结果。无关发布和重启后仍成立，其他计划不受影响。
- [ ] 通过现有入口显式停用或移除计划，新调度和未开始的定时文件效果停止。重新启用只受理后续
  工作，已完成和不确定的效果不重放。现行管理员账号授权不再有效时，定时执行仍受原约束。
- [ ] 管理员令牌对停用计划「运行一次」，只产生一个任务，不启用或推进定时计划。将过期、吊销
  或失去所需权限分别放在受理前、排队后或执行中：前者拒绝新工作且无文件效果，后两者继续执行
  原任务。丢回包用现有获授权的入口核对原任务；替代令牌不能认领原请求，不新增任务。
  仍能以当前有权限的主体显式取消，已完成或不确定效果不重放。
- [ ] 用真实 API 和临时 Local 媒体提交普通文件传输与已确认的 Delete，以及经确切摘要确认的
  手动整理。令牌在排队或执行中失效，原授权范围内的文件效果和可读结果保持。若只完成准备或分析，
  旧令牌不能确认执行、人工续接或取消；已有分析结果保留，未获授权的文件不变。
- [ ] 同版本重启及备份恢复后，原令牌失效的排队任务与已启用计划继续运行，已完成工作不重放。
  核对 Active、原快照、令牌状态、文件结果和原发起令牌审计；日志与审计无令牌明文。
  便携配置包不携带凭证或原计划授权；导入需要启用时走当前权限检查。

## 测试

### Developer — affected tests

- 根目录：`.venv/bin/python -m unittest tests.test_api_token_automation_authority tests.test_api_token_business_authority tests.test_automation_execution_intent tests.test_v2_automation_operations.AutomationDisabledScheduleJourneyTests tests.test_automation_definition_publication.AutomationPublicationTests.test_create_enablement_requires_scheduled_execution_permission tests.test_v2_automation_run_once.RunOnceApiTests.test_disabled_definition_admits_task_before_worker_and_executes_without_confirmation tests.test_v2_automation_run_once.RunOnceApiTests.test_openlist_permission_loss_during_run_once_wait_stops_the_rename`。
  新用例经真实签发、持久受理和文件效果验证发布／受理与吊销的两种顺序；用临时 SQLite／Local
  与可控时钟覆盖失效，权限变化用测试数据驱动，不新增权限管理入口。更新 62.1 临时拒绝断言，
  保留只读、账号边界、无关发布和原 Web 账号权限丢失断言。
- 根目录：`.venv/bin/python -m unittest tests.test_direct_file_transfers.TransferApiTests tests.test_direct_file_operations.DirectFileOperationsTests.test_delete_admission_is_worker_owned_and_duplicate_confirmations_read_back`。
  在令牌业务用例复用上述真实入口、Worker 和精确摘要夹具，核对普通文件、手动整理实际结果及
  「只有准备、未确认」的边界。
- `web/`：`npm run test -- run src/features/configuration/ConfigurationPage.test.tsx src/features/operations/AutomationRouter.test.tsx`；
  `npm run typecheck`；`npm run build` 后运行
  `npm run test:e2e -- --config=playwright.python.automation.config.ts automation-lifecycle.python.spec.ts -g 'token admitted work|disabling a plan|re-enabling|removal stops' --output=test-results/slice62-task2-automation`。
  复用现有真实 Web 生命周期夹具，新增 `token admitted work`：实际签发令牌启用计划并受理单次
  工作，在系统设置吊销，回到自动化核对状态、下次时间和结果，再显式停用计划核对停止结果。
- 运行变更文件的格式和静态检查、`python3 scripts/check_governance.py`、`git diff --check`。

### B — acceptance and full regression

在精确候选上跑 [适用 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
用现有服务入口和临时数据运行独立 API、Scheduler、Worker。区分令牌在受理前和受理后失效：
核对定时、单次、普通文件与手动整理的准入和文件效果；对照仅分析、新确认、取消与停用的结果。
核对原快照、审计、同版本重启／离线恢复。以生产 Web 构建核对桌面和窄屏的签发、吊销反馈、
计划状态及执行记录，并从原库和任务中心读回文件结果。集成候选另按 AC-04 在新版规则工作区
重验读写权限和原 pin。

## 非目标

不扩展账号或令牌档位，不新增授权页面、计划状态、接口或跨版本迁移；沿用运行库和配置包版本
边界，不提升旧令牌权限。不改规则模型、整理算法或主线工作树；本 Task 不做 Slice 61 集成。

## B 复核：FIX REQUIRED

复核范围：`d7913eb3e2df3f291abb8fd89e57e62b70460ba8..25e79f8e0a39e19ef120f20780b46a0f41b64231`。

**P1：资源库原整理弹窗的「保存并重新分析」仍可用已吊销的令牌排队。** 从资源库选文件并开始
整理，文件等待识别。保存识别类型后，按弹窗现有请求重新分析；管理员在入队前完成吊销。弹窗
使用的分析 API 返回 200，脚本使用现有的整理意图分析 API 得 201，两次独立复现均把原任务从
等待人工处理改为已排队。识别选择仍在，文件未改动，但这次分析没有在受理时通过权限检查。

上轮问题已部分修复：从任务中心继续资源库整理或「运行一次」时，两条路径现均返回 401，
原任务仍等待人工处理；分析先入队后吊销，也能继续生成原任务的摘要。

### 本轮开发指导

1. 在现有 `POST /api/operations/organize/discoveries/{id}/analyze` 和
   `POST /api/operations/organize/intents/{id}/previews` 透传**本次请求**的令牌身份。
   `request_analysis` 和 `begin_intent_analysis` 对原任务重新入队时走同一个
   `_enter_analysis` → `requeue_scheduled_analysis`，复用已补上的事务内权限校验。
   不用原整理提交者代替本次请求人，不把校验移到 Worker，不新增入口。
2. 吊销或到期先完成则返回 401，权限移除返回 403；保留已保存的选择、原快照和已有结果，
   不更新排队或摘要状态。提示用有权限的凭证回到原整理继续。先入队则继续分析原范围；
   摘要仍须显式确认才可执行。
3. 在现有令牌恢复夹具从资源库选文件、等待识别、保存选择，再分别走这两个入口；
   核对入队前失效拒绝、管理员可续接原任务、先入队后吊销仍生成摘要。保留任务中心两个入口的
   用例，不重复添加同一套 Worker 或测试工具。

Developer 本轮受影响测试（根目录）：
`.venv/bin/python -m unittest tests.test_api_token_automation_authority tests.test_api_token_business_authority tests.test_v2_automation_run_once.RunOnceApiTests.test_recognition_decision_continues_analysis_summary_and_execution_on_one_task tests.test_manual_task_engine.ManualTaskDiscoveryTests.test_native_summary_is_confirmable_on_the_same_task_from_the_center tests.test_manual_task_engine.ManualTaskDiscoveryTests.test_partial_recognition_decision_keeps_the_undecided_sibling_actionable`，
另运行改动文件的静态检查、`python3 scripts/check_governance.py` 和 `git diff --check`。

B 实测 16 项定向回归、上轮 3 项独立复现通过；本轮两项入口复现失败。证据在本地 Git 目录
`validation-evidence/25e79f8e/task62-2-b/`，见 `affected-and-previous-repro.log` 与
`files-and-intent-review.log`。T4 全量门禁待修正候选。

Slice 复评：RO-1 保留 62.1 验收，管理员令牌说明已更新；RO-2 任务中心继续分析已修复，
资源库弹窗和意图分析入口仍阻塞；RO-3 定时和「运行一次」定向通过；RO-4 同版本恢复定向通过，
集成待 Slice 61 验收。留在 Task 62.2，不新增 Task，不提交 A 终审。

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
- Slice 复评：RO-1 的双档签发、RO-2 的原普通业务授权和 RO-4 的隔离数据边界已经交付。
  修订后 RO-2 的受理边界、RO-3 定时与单次执行、RO-1 自动化说明、RO-4 的照原授权恢复和
  Slice 61 集成仍待验收。不提交 A 终审。
