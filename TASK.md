# NO ACTIVE IMPLEMENTATION TASK

## Task 64.2 — 存储表单保存反馈与原请求核对

```text
Reviewed: eccef26d64291897468c3e442dc9f442c6c40512..87349e0152cafb3a7d0d5472eb7ef07e8bedd4bf
Decision: PASS
Test Level: T4
Task blockers: NONE
Slice Required Outcomes / Surfaces all satisfied: NO
Next Action: WAIT FOR USER AUTHORIZATION TO ACTIVATE TASK 64.3
```

### B 验收

- 登录后从「存储管理」添加、编辑或复制，慢保存只有主按钮显示转圈和「正在保存」，随卡淡出，之后才提示并接入读回行。
  双会话先移除再保存：编辑或复制直接关卡并刷新原清单；对象仍在的换版拒绝保留表单，复制点「重新读取」直接载入最新源设置，
  保留副本名称和 ID、不自动保存。真实浏览器 41 项通过，含缺回执、超时、登录恢复和独立「查看」。固定稿、两主题及桌面／窄屏／矮窗对照通过。
- 上轮失败的新增用例在本候选独立复验通过：只发一次 POST，精确匹配 UUID v4 保存编号、原 Active 和表单字段；确认后关卡并读回新行。
  默认浏览器补跑新增用例与完整账号回归 17 项，沿用上一候选执行输入未变的 330 项，共 347 项通过。Vitest 全量 121 文件、1,925 项通过。
- Web 类型、Lint、格式通过。生产代码、配置、依赖、真实存储用例及其夹具未变，生产资产校验一致；沿用上一候选有效门禁：
  Python 全量 2,389 项（无失败，7 跳过）、静态检查、样例配置、生产构建、已安装 wheel 冒烟、Docker 发布安全与 Worker 重启通过。
- 日志在 Git common dir 的 `validation-evidence/87349e0152cafb3a7d0d5472eb7ef07e8bedd4bf/task-64.2-b-review/`；
  沿用依据见 `reuse.txt`，真实浏览器日志、固定稿对照截图与连续帧在 `validation-evidence/90fab2b1ea1b6a1fc7de27c4ecc98f903557bfb4/task-64.2-b-review/`。

### Slice 64 重评

结果 1–3 保留 Task 64.1 的清单与卡片、按读速开卡、独立只读查看验收（`git show eccef26d:TASK.md`）。
结果 4 的添加、编辑、复制已交付；启用、停用、移除仍需最终确认前读状态、原请求回执及失败／超时恢复。
[Slice 64](SLICE.md) 保持 **ACTIVE**，不交 A 收尾。

## Task 64.3 草案 — 存储启用、停用、移除的最终确认

**待用户授权激活，不实施。** 范围来自已提交的 [Slice 64](SLICE.md) 结果 4、AC-02／AC-04 的生命周期部分。拟从已审候选 `87349e0152cafb3a7d0d5472eb7ef07e8bedd4bf` 开始；难度 High，测试 T4。

### 目标与现状

管理员从「存储管理 → 更多」选择启用、停用或移除，核对卡片后点最终确认。能看出本次未提交、已生效、明确未生效或未能确认，结果出现后回到原清单继续操作。现在 `confirmLifecycle` 直接按开卡时读取的配置发命令，仍走两秒旧回执、按当前对象推断及刷新续查；提交后的明确拒绝留卡。

### 实施范围 — Developer 指导

1. **确认时先读，再发一次命令。** 在 `StorageManagementPage.tsx` 的 `confirmLifecycle` 锁定卡片显示的操作、对象、账号及 Active。用现有 `fetchStorageAuthority` 只读核对修订 ID、序号和摘要；同一快照才按原确认发写入。读不到则零写，按稿收卡提示「本次未提交」；版本变化则零写、更新原清单，管理员从原入口核对再确认。确认前读取、写入和回执核对共用最终点击开始的等待窗；读超时不能继续发写。保留开卡引用卡：停用检查启用的库，移除检查全部库，启用不套用停用条件。
2. **复用精确原请求回执。** 接现有启用／停用 POST、移除 DELETE、`StorageSubmission` 和现有回执 GET；未带提交 ID 的调用保留原契约。把提交 ID 和脱敏请求摘要传到 `set_storage_enabled_checked`、`remove_storage_checked` 的发布审计，用同一事务写入发布成功证据；只在确知未发布时记录拒绝。保留服务端版本与引用检查；读后有并发写仍不能绕过。按原回执证明本次结果，不用清单里的同状态或对象缺失代替证据；原移除已生效后对象若被新建，说明当前已变更。
3. **按稿显示并退场。** 复用 64.2 的等待时钟：前 0.5 秒静默；其后仅主按钮显示对应的「正在启用／正在停用／正在移除」和转圈，显示后至少 2 秒并随卡退场。明确拒绝收卡，右上角说明原因及下一步；401 走正式登录、回清单重选，403 说明权限不足。已发写入仍未确认，到 8 秒收卡，仅提示「操作超时，请以实际页面为准」，停止核对旧操作。关闭、离页或换账号后不接受迟到回执。移除旧配置续查；刷新只读清单，「查看」的独立证据恢复不动。
4. **接入原页真实清单。** 用现有退场、当前页读回与回焦；卡片淡完才显示提示和新清单。只有本次确证移除且当前页读回已无目标时，后续行才做一次移位。读回失败在原位只重读清单；再次打开从原入口读当前配置，不延续上次确认。

### 验收

- 从同一清单的三个正式入口核对快回执、慢回执、8 秒超时、迟到结果、减动效和键盘回焦；两主题、桌面、390×520 和矮窗按固定稿逐态对照。成功、明确拒绝及超时各一次提示，无背景闪动。
- 停用从有启用库引用的行只开引用卡；只有停用库时允许停用、不允许移除；启用不受此限制。在卡片打开后用另一会话新增引用、修改或移除存储：确认前读到新版本时零写；确认读后发生的竞争由后端拒绝，回到原清单重开显示当前状态。无法读取配置时零写，提示本次未提交。
- 拦截真实回执：确证已发布、未发布、曾生效但当前已变更分别呈现；并发方达成同一状态或移除不算本次成功。读回失败、刷新、重开、重复点击和登录恢复均不重放；新的明确确认也不能覆盖较新的 Active。核对请求数、审计、旧 API 兼容、原有工作 pin 和媒体零更改。

### Required Tests

按 [测试分工](docs/development-workflow.md#6-test-levels) 执行。

#### Developer — affected tests

- 根目录：`.venv/bin/python -m unittest discover -s tests -p 'test_guided_storage_lifecycle.py'`、`.venv/bin/python -m unittest discover -s tests -p 'test_storage_page_local_save.py'` 和 `.venv/bin/python -m unittest discover -s tests -p 'test_storage_configuration_management.py'`。验证引用、原回执、权限、旧请求格式和配置发布；改动共享证据时加跑 `.venv/bin/python -m unittest discover -s tests -p 'test_v2_rules_workspace_commands.py'`。
- `web/`：`npm run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts`；在已有两套浏览器 spec 更新生命周期用例并标记 `[Task64.3]`，先 `npm run build`，再运行 `npm run test:e2e -- tests/e2e/storage-management.spec.ts -g 'Task64[.]3'` 与 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64[.]3'`。对变更文件执行 Ruff／ESLint／Prettier 检查，另跑 `npm run typecheck` 和 `git diff --check`。
- 从现有真实用例 `lifecycle feedback verifies a real removal after the reply is lost` 和 `lifecycle feedback verifies a timed-out removal after reloading` 改起：保留真实 API 写入和请求计数，把旧的当前状态核对及刷新续查断言替换为原回执与刷新只读清单。保留引用卡和媒体无变化的验证。

#### B — acceptance and full regression

独立审查完整 Base..Head。以生产 Web、真实登录、真实 API 和临时 SQLite 完整执行 `cd web && npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`；复验第二会话换版、回执丢失、会话和分页读回，按 Slice 固定稿 `#preview` 对比等待到清单接入的截图和连续帧；执行 [T4 共享门禁](docs/development-workflow.md#shared-full-regression-commands)。通过后重评整个 Slice。

**不纳入：** 清单与开卡改版、添加／编辑／复制改动、存储适配器、发布引擎重做、新权限或数据库迁移。
