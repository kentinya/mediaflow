# Task 64.3 — 存储启用、停用、移除的最终确认

范围由已提交的 [Slice 64](SLICE.md) 结果 4、AC-02／AC-04 决定；流程见 [开发流程](docs/development-workflow.md)，实施见 [Developer 指南](docs/agent-experience/developer-implementation-role.md)。
用户已授权激活 Task 64.3。Task 64.2 已通过 T4，复核结果见 `git show 01dc1301:TASK.md`。

```text
Task ID: 64.3
Task Type: SLICE
Parent Slice: 64
Status: READY FOR B REVIEW
Task Base: 87349e0152cafb3a7d0d5472eb7ef07e8bedd4bf
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## Goal

管理员从「存储管理 → 更多」选择启用、停用或移除，核对卡片后点最终确认。能看出本次未提交、已生效、明确未生效或未能确认，结果出现后回到原清单继续操作。现在 `confirmLifecycle` 直接按开卡时读取的配置发命令，仍走两秒旧回执、按当前对象推断及刷新续查；提交后的明确拒绝留卡。

## Implementation Scope — Developer 指导

1. **确认时先读，再发一次命令。** 在 `StorageManagementPage.tsx` 的 `confirmLifecycle` 锁定卡片显示的操作、对象、账号及 Active。用现有 `fetchStorageAuthority` 只读核对修订 ID、序号和摘要；同一快照才按原确认发写入。读不到则零写，按稿收卡提示「本次未提交」；版本变化则零写、更新原清单，管理员从原入口核对再确认。确认前读取、写入和回执核对共用最终点击开始的等待窗；读超时不能继续发写。保留开卡引用卡：停用检查启用的库，移除检查全部库，启用不套用停用条件。
2. **复用精确原请求回执。** 接现有启用／停用 POST、移除 DELETE、`StorageSubmission` 和现有回执 GET；未带提交 ID 的调用保留原契约。把提交 ID 和脱敏请求摘要传到 `set_storage_enabled_checked`、`remove_storage_checked` 的发布审计，用同一事务写入发布成功证据；只在确知未发布时记录拒绝。保留服务端版本与引用检查；读后有并发写仍不能绕过。按原回执证明本次结果，不用清单里的同状态或对象缺失代替证据；原移除已生效后对象若被新建，说明当前已变更。
3. **按稿显示并退场。** 复用 64.2 的等待时钟：前 0.5 秒静默；其后仅主按钮显示对应的「正在启用／正在停用／正在移除」和转圈，显示后至少 2 秒并随卡退场。明确拒绝收卡，右上角说明原因及下一步；401 走正式登录、回清单重选，403 说明权限不足。已发写入仍未确认，到 8 秒收卡，仅提示「操作超时，请以实际页面为准」，停止核对旧操作。关闭、离页或换账号后不接受迟到回执。移除旧配置续查；刷新只读清单，「查看」的独立证据恢复不动。
4. **接入原页真实清单。** 用现有退场、当前页读回与回焦；卡片淡完才显示提示和新清单。只有本次确证移除且当前页读回已无目标时，后续行才做一次移位。读回失败在原位只重读清单；再次打开从原入口读当前配置，不延续上次确认。

## Acceptance Criteria

- 从同一清单的三个正式入口核对快回执、慢回执、8 秒超时、迟到结果、减动效和键盘回焦；两主题、桌面、390×520 和矮窗按固定稿逐态对照。成功、明确拒绝及超时各一次提示，无背景闪动。
- 停用从有启用库引用的行只开引用卡；只有停用库时允许停用、不允许移除；启用不受此限制。在卡片打开后用另一会话新增引用、修改或移除存储：确认前读到新版本时零写；确认读后发生的竞争由后端拒绝，回到原清单重开显示当前状态。无法读取配置时零写，提示本次未提交。
- 拦截真实回执：确证已发布、未发布、曾生效但当前已变更分别呈现；并发方达成同一状态或移除不算本次成功。读回失败、刷新、重开、重复点击和登录恢复均不重放；新的明确确认也不能覆盖较新的 Active。核对请求数、审计、旧 API 兼容、原有工作 pin 和媒体零更改。

## Required Tests

按 [测试分工](docs/development-workflow.md#6-test-levels) 执行。

### Developer — affected tests

- 根目录：`.venv/bin/python -m unittest discover -s tests -p 'test_guided_storage_lifecycle.py'`、`.venv/bin/python -m unittest discover -s tests -p 'test_storage_page_local_save.py'` 和 `.venv/bin/python -m unittest discover -s tests -p 'test_storage_configuration_management.py'`。验证引用、原回执、权限、旧请求格式和配置发布；改动共享证据时加跑 `.venv/bin/python -m unittest discover -s tests -p 'test_v2_rules_workspace_commands.py'`。
- `web/`：`npm run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts`；在已有两套浏览器 spec 更新生命周期用例并标记 `[Task64.3]`，先 `npm run build`，再运行 `npm run test:e2e -- tests/e2e/storage-management.spec.ts -g 'Task64[.]3'` 与 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64[.]3'`。对变更文件执行 Ruff／ESLint／Prettier 检查，另跑 `npm run typecheck` 和 `git diff --check`。
- 从现有真实用例 `lifecycle feedback verifies a real removal after the reply is lost` 和 `lifecycle feedback verifies a timed-out removal after reloading` 改起：保留真实 API 写入和请求计数，把旧的当前状态核对及刷新续查断言替换为原回执与刷新只读清单。保留引用卡和媒体无变化的验证。

### B — acceptance and full regression

独立审查完整 Base..Head。以生产 Web、真实登录、真实 API 和临时 SQLite 完整执行 `cd web && npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`；复验第二会话换版、回执丢失、会话和分页读回，按 Slice 固定稿 `#preview` 对比等待到清单接入的截图和连续帧；执行 [T4 共享门禁](docs/development-workflow.md#shared-full-regression-commands)。通过后重评整个 Slice。

## Non-goals

清单与开卡改版、添加／编辑／复制改动、存储适配器、发布引擎重做、新权限或数据库迁移。


## Developer Completion Report

- 启用／停用／移除最终确认先读取精确 Active；读失败、超时或版本变化不发写请求。已提交的命令只用原请求回执判断；
  服务端同事务记录发布证据，旧 API 请求格式保留。8 秒未定即停止核对，不因刷新或重开续查。退场后才显示提示和读回的清单。
- 实测：Python 四个指定套件共 107 项通过。Vitest 两文件首次 140 项通过、3 项旧断言／时钟断言失败，修订测试后定向 5 项通过，
  未重跑两文件全组。Playwright `[Task64.3]` 本地 fixture 9 项、真实 Python／SQLite 8 项通过，另重跑移除退场帧和两主题窄屏截图用例。
  类型、变更文件 Ruff／ESLint／Prettier、治理、生产构建与差异检查通过。
- 本提交为审查候选；加入本报告前的源码与测试 Git tree 为 `b1979301c679b591ff449c4e5452268c42894307`。
  本地原始证据在 `.git/validation-evidence/<本提交完整 SHA>/task-64.3-developer/`。
- 待 B：按固定稿逐态、逐帧对照，复验新增库引用竞争、原有工作 pin 和分页回读，执行完整真实浏览器回归和 T4 门禁。

## B Review Result

```text
Reviewed: 87349e0152cafb3a7d0d5472eb7ef07e8bedd4bf..5bce6e21b2134abc310cceb6a190640b012a2f3e
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

- **P1／结果 4、AC-04：移除超时后，从原入口重开仍停在旧清单。** 管理员从「存储管理 → 临时周转盘 → 更多 → 移除配置」确认。
  SQLite 已发布移除，浏览器未在 8 秒内收到结果。超时收卡后，管理员直接从旧行重开两次，均只见「加载失败」，关闭后旧行仍在；
  没有读取当前页，必须刷新浏览器才能回到当前清单。新读取已明确返回目标不存在，不是读取故障，也不能据此替旧请求补发成功提示。
- **B 验证：** 生产资产校验通过；上一轮回滚阻塞已修正，真实浏览器回滚及重新确认用例通过。
  超时后直接重开未通过；T4 留待修正候选。日志和截图在 Git common dir
  `validation-evidence/5bce6e21b2134abc310cceb6a190640b012a2f3e/task-64.3-b-review/`。

### Developer 修正指导

1. 在 `loadLifecycleConfirmation` 区分「当前配置中已没有该存储」与读取失败。从旧行重新打开时，如果服务端明确返回目标不存在，
   不开可确认卡；说明该对象已不在当前配置，复用当前页只读刷新及原有读回失败恢复，回焦可用的清单入口。
   不查旧提交、不补旧结果、不发写请求；真正的读取故障仍按开卡失败处理。
2. 在 `storage-dialog.python.spec.ts` 现有 `[Task64.3]` 的超时移除用例中，在刷新浏览器之前从同一行直接重开。
   断言当前页读回后旧行消失、总写请求仍为一次、没有新增旧回执 GET 或成功提示，且无需浏览器刷新。
   保留刷新只读和明确回滚用例，执行上面的 Developer 受影响测试。

Slice 重评：结果 1–3 与添加／编辑／复制保留先前验收记录；结果 4 的已知回滚反馈已修正，仍缺超时后的直接重开恢复。留在 Task 64.3，不开新 Task，不交 A。

## Developer 修正交接

- SQLite 发布在尝试提交前失败、且回滚成功时，启用／停用／移除以原提交 ID 记录并返回
  `NOT_COMMITTED / storage_persistence_failed`。提交阶段异常不据此判失败；已有发布审计仍可证明该请求已生效。旧 API 响应不变。
- 从正式「更多 → 移除配置 → 确认移除」复验：退场后提示「移除未完成：配置写入失败，本次未生效。请检查配置存储状态。」，
  回焦「更多」，保留原行、Active 和媒体，只发一次写请求。解除故障后，重新确认才发新请求。
- 旧代码复现回执为 `UNRESOLVED`。修正后：Python 六组 168 项、Vitest 两文件 143 项、Playwright
  `[Task64.3]` fixture 与真实 Python／SQLite 各 9 项通过。类型、变更文件 Ruff／ESLint／Prettier、生产构建、治理和差异检查通过。
- 修正基于 `7ccd375d866b366075e647eddf5bb02f00627b37`；加入本报告前的源码与测试 Git tree 为
  `5f964f6033142bd0c218078877e099efb7cc56e0`。命令、日志、390×520 截图及资产摘要在
  `.git/validation-evidence/<本提交完整 SHA>/task-64.3-rollback-developer/`。
- 剩余：若拒绝审计也无法写入且无已发布证据，原请求仍无终局回执。交 B 独立复验回滚、固定稿逐态对照、完整真实浏览器回归与 T4。

## Developer 超时重开修正交接

- 旧行重开收到 `404 storage_not_found` 时不打开确认卡；慢读已显示的加载卡正常退场。提示「存储已不在当前配置中。」，
  仅重读当前页，不补旧请求结果。焦点回到仍可用的「添加存储」；若清单读回失败，可 Tab 到「重新读取」。其他开卡读取失败仍显示「加载失败」。
- 用真实「更多 → 移除配置 → 确认移除」在前一版本复现。候选构建复验直接重开、首个清单 GET 失败后的键盘恢复、浏览器刷新和明确回滚：
  前三条超时路径的原移除各只发一次，重开或刷新不查旧回执、不补成功提示。
- 受影响回归：Python 55 项；焦点调整前 Vitest 两文件 144 项、Playwright fixture 9 项、真实 SQLite 10 项通过。
  最终候选复验慢读与读回失败组件用例 1 项、真实 SQLite 的三条超时恢复路径和回滚用例；生产构建、类型、ESLint／Prettier、治理及差异检查通过。
- 修正基于 `b1f26051a890d1ecaa652bae38fbe4f3b38f15d1`；加入本报告前的源码与测试 Git tree 为
  `6dfda1785f5cb8e5fe0eb49cee70a9107646c07e`。命令、日志、截图及资产摘要见
  `.git/validation-evidence/<本提交完整 SHA>/task-64.3-timeout-reopen-developer/`。
- 本轮真实浏览器复验为清单首页；待 B 独立复验续页、固定稿逐态、完整真实浏览器回归与 T4。
