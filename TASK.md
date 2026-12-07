# Task 64.2 — 存储表单保存反馈与原请求核对

范围由已提交的 [Slice 64](SLICE.md) 决定；流程见 [开发流程](docs/development-workflow.md)，实施见 [Developer 指南](docs/agent-experience/developer-implementation-role.md)。
用户已授权激活 Task 64.2。Task 64.1 的存储清单、开卡和只读查看已通过 T4 验收，记录见 `git show eccef26d:TASK.md`。

```text
Task ID: 64.2
Task Type: SLICE
Parent Slice: 64
Status: FIX REQUIRED
Task Base: eccef26d64291897468c3e442dc9f442c6c40512
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## Goal

完成 Slice 64 结果 4 的添加／编辑／复制，以及 AC-02、AC-04 的表单提交部分。管理员从侧栏进入「存储管理」，从「添加存储」、
行「编辑」或「更多 → 复制」走完四步，点「保存」后能区分本次已生效、明确未生效、仍未确认。明确拒绝就在原卡修正；
结果未明则到时收卡，可直接从原入口重开。现在 `submitDrawer` 仍借用两秒回执和刷新续查机制，按当前配置指纹核对，不能证明是哪一次请求生效。

## Implementation Scope — Developer 指导

1. **冻结这次点击。** 从 `StorageEditDrawer.tsx` 的确认步接到 `StorageManagementPage.tsx` 的 `submitDrawer`：
   冻结操作、目标、复制源、候选和表单所见精确 Active，分配一个提交 ID。立即锁住本次提交，只调用一次
   `POST /api/storages`、`PUT /api/storages/{id}` 或 `POST /api/storages/{sourceId}/copy`。保留四步、类型字段、
   编辑 ID 不可变、同类型未编辑选项、复制默认停用和未保存退出确认。未带提交 ID 的调用保持原契约，包括旧式 `newStorageId/name` 复制。
2. **把原请求证据接到现有发布。** 以 `recognition_submission.py`、`_rules_object_write` 为现有范例，在 Storage 独立命名空间复用配置审计。
   绑定真实主体、提交 ID 及含操作、目标、复制源、精确基线和候选的规范请求摘要。从 `save_storage` 与 `copy_storage_checked`
   把身份和脱敏元数据带入 `publish_validated_successor`，成功证据和后继 Active 在同一 SQLite 事务写入。
   明确未发布的拒绝与成功共用唯一审计身份；同 ID 同请求返回已定结果，换内容拒绝，不再发布。仅在现有命令边界确知未发布时记录拒绝；
   事务或响应不明就读已有证据，仍无证则未知。保留原权限、精确 Active、运行时切换和审计，不把未定结果或通用 5xx 包装成拒绝。
3. **在等待窗只读核对。** 在既有 `/api/operations/storage-management` 路由族补一个按提交 ID 读取的 Storage 回执（计划
   `GET /api/operations/storage-management/submission?submissionId=…`）。服务端用当前认证主体限域，沿用保存所需权限，不接受指定操作者；
   只给有界脱敏的终态、发布版本或拒绝原因。先用原请求审计证明发布；如真实当前 Active 已修改或移除该对象，说明「曾生效但当前已变更」。
   当前同值、对象缺失、读证据失败或无记录不能证明原请求的任何结果；当前清单不可读也不能推翻已有发布证据。
4. **换掉表单的旧回执与反馈。** 参考 `waitForRulesCommand`，以最终点击为时钟：前 0.5 秒静默，之后只让主按钮显示转圈和「正在保存」，
   出现后至少保留 2 秒；8 秒仍无确证就收卡，右上角只提示「操作超时，请以实际页面为准」。停止旧核对，关闭、离页或换账号后不接受迟到回执。
   表单不再写入 `storage-receipt-check.ts` 的刷新／重连记录，已有旧表单记录也不再续查；保留生命周期记录与 `storage-detail-check.ts` 的独立恢复。
   超时不取消服务端写入；刷新只读当前清单，不查原请求、不恢复旧草稿、不重发；立即重开使用新投影，仍须显式点保存。
5. **按确证回到原旅程。** 成功沿用卡片与遮罩退场、右上角一次短提示、真实清单读回和目标行高亮；可并行读回但不提前改变背景，
   只高亮经读回证实的目标，不把历史发布显示为当前值。读回失败标明「清单未更新」，原页只重读清单。明确拒绝沿用
   `storageSaveFailure` 和 `rereadSaveAuthority`，在卡内保留输入、给具体下一步；基线变化必须重读及核对，目标或复制源有变化须显式处理，
   不静默换版。明确的提交 401 走正式登录（参考规则页的内存恢复和 `authStore.clearRejectedAuthority`）：仅原管理员可取回原表单的可修正输入，
   先核对当前配置再显式保存；异主体不显示也不继承该草稿。403 是权限拒绝，不引导重新登录；核对请求的 401 不证明原写未执行。

## Acceptance Criteria

- [ ] 管理员分别从添加、编辑、复制走完四步；快回执无进度，慢回执仅主按钮进度，重复点击只发一次写请求。按固定稿对照 0.5／2／8 秒、
  退场、提示、表格接入和高亮；两主题、桌面、390×520 和矮窗下保持键盘、回焦、滚动、减动效。慢读回不闪换背景；
  失败重读不重发写请求、不重复提示且分页不跳动。
- [ ] 表单分别解释字段无效、ID 重复、编辑对象或复制源丢失、版本冲突、编辑停用受启用库引用阻断、整图校验、Active 不可用、
  写入或运行时切换失败。明确拒绝先保留原输入；重读确认编辑对象或复制源已移除时自动收卡，再刷新当前清单页。
  重读不会自动提交或用新版本覆盖他人改动。真实登录过期和 403 走不同路径；
  原管理员恢复后还须核对与保存，另一个账号不继承输入。
- [ ] 隐去正式 API 的回执：8 秒内能核对该次确证发布或未发布；别的会话后来编辑或移除目标时不冒充当前配置；
  别的请求恰好保存同值、对象不见、读不到记录或出现通用错误时不推断本次结果。超时后迟到无旧卡／提示，刷新与重开不查不重放；
  新显式确认与旧在途请求竞争不能覆盖新 Active，同一基线最多发布一个后继。核对同 ID 重复、内容不符和权限隔离。
- [ ] 对照请求数、真实 Active、运行时与审计操作者；证据、错误和日志不泄露秘密。合法但无法连通的配置仍可保存；保存和核对
  不查部署凭据、不探测存储、不启动工作、不改媒体，已受理工作保留原 pin。64.1 的开卡、引用卡和只读检查不变。

## Required Tests

测试级别与分工见[开发流程](docs/development-workflow.md#6-test-levels)。

### Developer — affected tests

- 根目录：`.venv/bin/python -m unittest discover -s tests -p 'test_storage_page_local_save.py'`、
  `.venv/bin/python -m unittest discover -s tests -p 'test_storage_configuration_management.py'`、
  `.venv/bin/python -m unittest discover -s tests -p 'test_guided_storage_lifecycle.py'`。在现有真实 API／SQLite 夹具补发布、拒绝、缺证、并发、权限和旧调用；
  如改动共享证据边界，加跑 `.venv/bin/python -m unittest discover -s tests -p 'test_v2_rules_workspace_commands.py'`。
  用 `.venv/bin/ruff format --check`、`.venv/bin/ruff check` 检查变更的 Python 文件，另跑 `git diff --check`。
- `web/`：`npm run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/entities/storage/storage-form.test.ts src/entities/storage/storage-management.test.ts`；
  `npm run typecheck`、对变更文件执行 `npx eslint` 与 `npx prettier --check`、`npm run build`。
- `web/`：在现有用例增补或修改时标记 `[Task64.2]`，用
  `npm run test:e2e -- tests/e2e/storage-management.spec.ts -g 'Task64[.]2'` 和
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64[.]2'`
  验证表单正式入口、时序、回执及恢复。让真实 API 处理写请求，用现有测试截取／延迟回执；只替换旧表单续查断言，保留生命周期及只读回归。

### B — acceptance and full regression

- 独立审查完整 Task Base..Head；以生产 Web 资产正式登录，使用真实 API、临时 SQLite／临时根复验三种表单、第二会话换版、
  缺回执、超时重开、登录与权限、只重读清单。执行完整真实存储浏览器 spec：
  `cd web && npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`，另执行
  [T4 共享全量门禁](docs/development-workflow.md#shared-full-regression-commands)，记录实际结果。
- 按 Slice 固定稿 SHA-256 `0bdaec32f16149b596ffca050e0b29f4964037a736f406301eb58b9502e15651` 的 `#preview`，
  用同主题／视口／内容并排截图与连续帧验收从保存到列表接入的全过程，不复刻外层演示。保留候选 SHA、对照证据与运行日志；
  PASS 后重评全部 Slice 结果。

## Non-goals

启用、停用、移除的最终确认前读取、新提交反馈和拒绝收卡留待后续 Task；不改变其现有行为。不重做发布引擎或其他页面，
不加权限或数据库迁移，也不改变存储适配器、媒体操作或 Slice 64.1 的独立只读核对。

## Developer Completion Report

- 实现：添加／编辑／复制冻结原点击和 Active，只发一次写请求。原请求证据与发布同事务，核对按认证主体限域；没有证据仍是未知。
  表单在 0.5 秒后只显示主按钮进度，至少保留 2 秒；8 秒未定则收卡并停止核对。成功退场后以实际清单接入，明确拒绝保留输入；
  原账号登录回来须先核对再保存。启停、移除及查看保留各自机制。
- 源码与验证：本提交是交 B 的 checkpoint；不含本报告改动的源码／测试 Git tree 为
  `4ef70b075492e5884a004bc7913b48f0f2355dd3`。本机原始日志在
  `.git/validation-evidence/<本提交完整 SHA>/task-64.2-developer/`，包含开发中失败及修复后的结果。
- 实测：Python 四个 Task 指定套件分别 34／11／5／54 项通过，另配置对象 70 项通过。Vitest 四文件按套件分组，
  存储页面 113 项（32／35／46）、SDK 与模型 78 项通过；分组过滤不计为未覆盖用例。Playwright `[Task64.2]`：Node 12 项、
  真实 Python API／SQLite 7 项通过。Ruff、ESLint、Prettier、TypeScript、生产构建、治理与差异检查通过；Vite 提示产物 chunk 较大。
- 待 B：独立复验第二浏览器会话改动／移除目标及异账号返回（Developer 已验证 API 证据隔离、换版和移除，同账号已走正式登录），
  依固定稿做同视口逐帧对照，并执行完整真实浏览器回归及 T4 门禁。

## B Review Result

```text
Reviewed: eccef26d64291897468c3e442dc9f442c6c40512..55054eb1516bfdea68d09c7fe7332244ff84db38
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

**P1 — 编辑对象被移除后，关闭表单回不到当前清单。** 两个浏览器会话以管理员登录。甲从存储清单打开编辑并修改名称，
乙从「更多 → 移除配置」移除同一个无引用存储。甲保存收到明确拒绝，原输入仍在；点击「重新读取」后按提示关闭，清单却未标明过期，
仍显示已移除的行。再次点该行「编辑」只会打开「加载失败」。移除已生效，甲的保存未发布。

### 本轮返工 — Developer 指导

1. 在 `StorageManagementPage.tsx` 的 `rereadSaveAuthority` 中，重读确认编辑对象或复制源已移除时，
   按启停确认卡的退出方式直接收卡，不再询问是否放弃；右上角短提示说明本次未保存及对象或复制源已移除。
   退场完成后自动只读刷新当前清单页；若清单读取失败，沿用「清单未更新 → 重新读取」。
   对象仍在或读取未确认时保留卡和输入，不重发保存、不替换表单基线、不改变启停或移除回执。
2. 在现有真实浏览器 spec 补 `[Task64.2]` 回归：两个管理员会话分别经「编辑」／「复制」和「更多 → 移除配置」操作同一存储。
   核对只有一次写请求且被明确拒绝、核对前输入仍在；确认对象已移除后自动收卡，再读取当前页，不出现放弃确认或旧行，
   不需刷新浏览器。清单读失败时明确标出旧结果，重试只发读请求。
   在 `web/` 跑 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64[.]2'`、
   `npm run test -- run src/features/storage/StorageManagementPage.test.tsx`（用相关用例名称筛选）和 `npm run typecheck`；
   变更文件跑 ESLint、Prettier 与 `git diff --check`。

### 本轮验收与 Slice 重评

- B 构建生产 Web 资产并用真实 API／临时 SQLite 运行三个浏览器场景：三种表单丢回执核对、同管理员重新登录恢复通过；
  双会话并发移除后的编辑恢复失败。原始日志、复现和 trace 在 Git common dir 的
  `validation-evidence/55054eb1516bfdea68d09c7fe7332244ff84db38/task-64.2-b-review/`。
  初次探测误用放弃按钮名，修正定位后确认上述产品问题。全量 T4 及同稿逐帧验收等修正提交。
- 结果 1–3 仍以 64.1 验收记录为准；结果 4 的表单恢复未通过，启用／停用／移除仍使用旧提交反馈。
  不开下一 Task，不交 A 收尾。
