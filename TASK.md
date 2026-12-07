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
行「编辑」或「更多 → 复制」走完四步，点「保存」后能区分本次已生效、明确未生效、仍未确认。保存时编辑对象或复制源已被移除，
直接收卡并刷新当前清单；其他明确拒绝在原卡修正；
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
   只高亮经读回证实的目标，不把历史发布显示为当前值。读回失败标明「清单未更新」，原页只重读清单。保存时编辑对象或复制源
   已被移除的拒绝直接收卡、提示后只读刷新当前页；其他明确拒绝沿用
   `storageSaveFailure` 和 `rereadSaveAuthority`，在卡内保留输入、给具体下一步；复制源有变化时，点「重新读取」直接回填最新源设置，
   不再给二选一，仍需核对后显式保存。明确的提交 401 走正式登录（参考规则页的内存恢复和 `authStore.clearRejectedAuthority`）：仅原管理员可取回原表单的可修正输入，
   先核对当前配置再显式保存；异主体不显示也不继承该草稿。403 是权限拒绝，不引导重新登录；核对请求的 401 不证明原写未执行。

## Acceptance Criteria

- [ ] 管理员分别从添加、编辑、复制走完四步；快回执无进度，慢回执仅主按钮进度，重复点击只发一次写请求。按固定稿对照 0.5／2／8 秒、
  退场、提示、表格接入和高亮；两主题、桌面、390×520 和矮窗下保持键盘、回焦、滚动、减动效。慢读回不闪换背景；
  失败重读不重发写请求、不重复提示且分页不跳动。
- [ ] 保存时编辑对象或复制源已被移除：明确拒绝后直接收卡，右上角说明本次未保存的原因，再自动只读刷新当前清单页。
  字段无效、ID 重复、对象仍在的版本冲突、编辑停用受启用库引用阻断、整图校验、Active 不可用、写入或运行时切换失败
  均在拒绝时保留原输入并说明原因。复制源换版后点「重新读取」直接显示最新源设置，保留副本名称和 ID，副本仍为停用；
  不出现额外选择，重读不提交。读失败保留原输入。真实登录过期和 403 走不同路径；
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

- 收卡时保留提交按钮已有状态，退场结束后由 `closeDrawer` 清除；仅留卡拒绝立即恢复按钮。未改请求、等待时限、退场或清单接入。
- 深色桌面 1276×858、浅色 390×520 的真实添加慢保存截图显示：退场中「保存」透明度为 0，「正在保存」为 1，转圈仍在；
  成功提示与高亮行在退场后出现。首次截图脚本的样式插入被 CSP 拒绝，改用浏览器动画 API 取样后两个视口均验证通过。
- 两套 Playwright 的 `[Task64.2]` 各 13 项通过，覆盖添加／编辑／复制慢保存退场、快回执不显示进度、减动效、留卡拒绝和原回归。
  四个指定 Vitest 文件分组共 191 项通过；TypeScript、ESLint、Prettier、构建、治理及差异检查通过。Vite 仍有大 chunk 提示。
  并行验证按墙钟计共 61 秒，含补充取样。
- 候选：本提交交 B 审查；加入报告前的源码／测试 Git tree 为 `de8f433b54b4e3d47b78f2221fef2f0f6e7797f7`。
  本机日志与截图在 `.git/validation-evidence/<本提交完整 SHA>/task-64.2-exit-progress-developer/`。
  完整固定稿逐帧对照及 T4 门禁待 B 续验。

## B Review Result

```text
Reviewed: eccef26d64291897468c3e442dc9f442c6c40512..90fab2b1ea1b6a1fc7de27c4ecc98f903557bfb4
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

**退场修复通过。** 正式登录后添加本地存储，慢回执的「正在保存」与转圈随卡片淡出，退完才显示成功提示和读回行。
生产 Web 与真实 API 的桌面 1276×858、窄屏 390×520、矮窗 1276×410 已对照固定稿、连续帧和键盘回焦。

**阻塞 — 默认浏览器回归仍按旧请求格式验收。** 从「存储管理 → 添加存储」填完四步并保存，卡片关闭，清单读回新行。
`web/tests/e2e/storage-management.spec.ts:2263` 的精确匹配没有列出本次保存编号 `submissionId`，这是实际请求和旧期望的唯一区别。

### 本轮返工 — Developer 指导

- 只改现有新增回归的精确请求匹配：把 `submissionId` 加入预期对象，校验其为合法 UUID。继续精确匹配整份请求，
  保留单次 POST、原 Active 身份、表单字段、不外露权限信息与清单读回断言。产品代码不变。
- 在 `web/` 复跑 `npm run test:e2e -- tests/e2e/storage-management.spec.ts -g 'add publishes one checked Active successor'`，
  并对该文件执行 `npx eslint tests/e2e/storage-management.spec.ts` 和
  `npx prettier --check tests/e2e/storage-management.spec.ts`。B 负责续验 T4。

### 本轮验收与 Slice 重评

- 真实存储浏览器 41 项通过：包括 SMB 保存与独立「查看」、保存时目标已被移除则收卡刷新、复制冲突直接回填最新源且不自动保存、
  超时及登录恢复。另以真实 API 确认改用只读账号登录时不继承草稿、不重发。默认浏览器的 5 项保存退场用例通过。
- Python 全量 2,389 项（7 跳过、无失败）。Python 静态门禁、Web 类型／Lint／格式、生产构建、wheel 安装冒烟、
  Docker 发布安全冒烟及 Worker 重启通过。
- 默认浏览器全量在上述断言失败后中止：332 通过、1 失败、1 中止、13 未运行。Vitest 全量中止，T4 未通过。
- 证据：Git common dir 下 `validation-evidence/90fab2b1ea1b6a1fc7de27c4ecc98f903557bfb4/task-64.2-b-review/`，
  包含 `default.log`、失败 trace、`native.log`、`visual-frames.json`、`fade.log` 和固定稿对照截图。
- Slice 结果 1–3 保留 64.1 验收；结果 4 的表单待通过全量门禁，启用／停用／移除仍用旧提交反馈。
  不启动下一 Task，不交 A 收尾。
