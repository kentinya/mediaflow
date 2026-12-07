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
Reviewed: 87349e0152cafb3a7d0d5472eb7ef07e8bedd4bf..e66aca1795d0387fe9479b8942a670ad7fbc4b11
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all verified: NO
Next: SAME TASK FIX LOOP
```

- **上一轮问题已通过。** 管理员点「更多 → 移除配置 → 确认移除」，另一会话抢先移除同一存储时，卡片退场后只提示一次，
  指引查看更新后的清单；清单确实不再显示该行。另一会话仅新增存储时，提示本次未生效，读回同时保留原行和新增行。
  暗色 390×520 两条提示与固定稿一致，各只发一次 DELETE。
- **AC-02 验收阻塞：完整真实浏览器回归还有两处断言失败。** 管理员点「更多 → 停用」还没确认时，画面只有「确认停用」；
  旧断言把按钮中为保持宽度而保留的透明等待文字也算入，读成「确认停用正在停用」。
  管理员滚到「Source → 编辑」，读失败后点「关闭」应回到该行；测试在滚到该行之前记录了页首位置，
  把 Playwright 为点击入口而产生的滚动算到了关卡上。两处修正都在浏览器用例，不改产品交互。
- **B 验证：** 真实浏览器 47 通过、2 失败，Task 64.3 的 13 项均通过。停用按钮等待、退场和状态接入按固定稿做了两主题、
  桌面／390×520／矮窗的截图和连续帧对照。Python 全量 2,393 项（7 跳过、无失败），静态检查、
  生产资产校验、wheel 和 Docker 发布安全复跑通过。Vitest 和默认浏览器全量提前停止（后者 275 通过）；续页生命周期读回未完成。
  日志、失败 trace 和截图在 Git common dir 的
  `validation-evidence/e66aca1795d0387fe9479b8942a670ad7fbc4b11/task-64.3-b-review/`。

### Developer 修正指导

1. 在 `storage-dialog.python.spec.ts` 的 `aligns View and Lifecycle card surfaces` 中，按按钮顺序核对精确可访问名称；
   确认按钮未提交时仍核对普通标签可见、等待标签透明。保留尺寸、颜色、焦点、开卡帧和零写请求断言。
2. 在同文件 `opens complete Add, Edit and Copy forms after closing a failed read` 中，先把实际入口滚入视口，再采样背景；
   保留失败退场前后几何、滚动、回焦、同入口重开和零写请求断言。
3. 在 `web/` 对生产资产复验两项：
   `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'aligns View and Lifecycle card surfaces|opens complete Add, Edit and Copy forms after closing a failed read'`。
   按现有受影响测试计划交接，B 重跑完整真实浏览器和剩余 T4 门禁。

Slice 重评：结果 1 的清单和结果 3 的独立只读查看保留验收；结果 2 的真实开卡回归需恢复上述两项断言。
结果 4 的添加／编辑／复制保留验收，生命周期定向 13 项通过；续页读回及完整 T4 尚未验完。
Slice 64 保持 ACTIVE，留在 Task 64.3，不开新 Task。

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

## Developer 现行配置重开修正交接

- 旧清单换版只触发当前页读回；开卡的发布基线、编辑投影和详情一致时，首次重开即展示当前对象及引用。
  已阻断时显示引用卡，启停已经达到原意图时不切换方向。开卡读错版不提供确认；确认点击后的精确 Active 检查不变。
- 真实双会话复现旧版首次重开不可确认。修正后，另一会话添加「新归档盘」，首次重开即可核对；旧移除迟到被拒，
  不改变新卡、不追加旧回执 GET。仅在新确认点击后按现行版本移除目标，并保留新归档盘。
- Python 三组 55 项通过。第一轮 Vitest 两文件 148 项、Playwright fixture 9 项通过；真实浏览器 11 项通过、1 项测试误期望通用冲突码，
  改为实测的 `storage_remove_stale` 后，最终候选 Vitest、真实 SQLite 各定向 8 项通过；构建、类型、ESLint／Prettier、治理及差异检查通过。
- 修正基于 `d1e1ad5ac722b44d39c95740415ec1e864937f47`，加入本报告前的源码与测试 Git tree 为
  `9694ce560179f2e9fe50377f1224cefce32b851b`。命令、日志、截图和资产摘要在
  `.git/validation-evidence/<本提交完整 SHA>/task-64.3-reopen-current-developer/`。
- 双会话回归覆盖了清单首页。待 B 独立复验续页、固定稿逐态及 T4。

## Developer 并发拒绝文案修正交接

- 最终写请求明确拒绝后，对象已不存在时提示查看更新后的清单；生效配置换版时明确本次未生效，提示核对清单再操作。确认前零写仍显示「本次未提交」。
- 真实双会话从「更多 → 移除配置」复验：读取前并发移除发零次 DELETE；读取后同一存储被移除返回
  `404 / NOT_COMMITTED / storage_not_found`，断线后只核对原回执，读回清单不再显示原行；读取后新增其他存储返回
  `409 / NOT_COMMITTED / storage_remove_stale`，读回保留目标和新增行。两条明确拒绝各发一次 DELETE，卡片退场后各提示一次，不补成功。
- Vitest 两文件 149 项、Playwright fixture 9 项、真实 Python／SQLite 13 项通过；指定双会话定向 2 项通过，最终候选重开定向 1 项通过。
  生产构建、类型、变更文件 ESLint／Prettier、治理与差异检查通过。
- 修正基于 `0aa65eadc343741aa7023fe783566bd53d242541`；加入本报告前的源码与测试 Git tree 为
  `cdeef40d492dc91981d27f82ba11169dec6b7200`。命令、固定稿文案、生产资产摘要和暗色 390×520 截图在
  `.git/validation-evidence/<本提交完整 SHA>/task-64.3-refusal-copy-developer/`。
- 本轮双会话复验覆盖清单首页；交 B 按真实错误原因独立对照固定稿，并执行完整真实浏览器回归与 T4。

## Developer 浏览器断言修正交接

- 生命周期卡按按钮顺序核对精确可访问名称，并分别核对普通标签可见、等待标签透明。表单读取失败用例在实际入口滚入视口后采样背景，继续核对退场后的几何、滚动、回焦、同入口重开及零写请求。保留卡片尺寸、颜色和开卡连续帧断言。
- 生产资产上的两项真实 Python／SQLite 浏览器复验均通过；构建、类型、变更文件 ESLint／Prettier、治理和差异检查通过。只改浏览器用例和本交接，重建产物 SHA-256 与 B 上轮审查的产物一致。
- 修正基于 `13ded23a731196e960d3232bc4faee764ab2ac2e`。日志、产物摘要、截图及源码身份记录在
  `.git/validation-evidence/<本提交完整 SHA>/task-64.3-browser-assertions-developer/`。完整真实浏览器、续页生命周期读回及剩余 T4 由 B 复验。
