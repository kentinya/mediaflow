# Task 64.2 — 存储表单保存：发布回滚后保留输入

范围见已提交的 [Slice 64](SLICE.md#a-final-review--fix-required) 结果 4／AC-04。流程见
[开发流程](docs/development-workflow.md)。接续原 Task，只修 A64-01；目标和 Base 不变。
原计划见 `5add3706:TASK.md`，原 B 验收见 `01dc1301:TASK.md`。

```text
Task ID: 64.2
Task Type: SLICE
Parent Slice: 64
Status: READY FOR B REVIEW
Task Base: eccef26d64291897468c3e442dc9f442c6c40512
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: DEVELOPER MAY CORRECT A64-01 ONLY
Next Action: B REVIEWS THE A64-01 FORM FAILURE NOTICE
```

## Goal

管理员登录后从侧栏进入「存储管理」，从「添加存储」、行「编辑」或「更多 → 复制」完成四步并保存。
如果配置发布确实已回滚，原卡仍停在确认步，保留本次输入并说明「未保存」、原因和下一步。
排除写入问题后，管理员可在原卡再次显式保存；成功才收卡、提示并读回真实清单。

## Implementation Scope — Developer 指导

1. **接上现有回滚信号。** 按 `_storage_lifecycle_write` 的做法，在 `service_api.py` 的
   `_storage_form_write` 给带 `submissionId` 的写入传入本次请求的 `on_rollback`。
   添加和编辑的 `save_storage` 已把信号转交 `publish_validated_successor`；
   给 `copy_storage_checked` 补同一可选参数并传给它调用的 `save_storage`。
   沿用 SQLite 只在提交前失败且回滚完成时发出的信号，不改事务边界或不带提交 ID 的调用。
2. **用原请求回执告知未保存。** 收到该信号后，走现有 `StorageSubmission.refuse`，记录
   `NOT_COMMITTED`／`storage_persistence_failed`（写响应 503）；现有回执 GET 以同一操作者和提交 ID
   读回该结果。没有回滚信号时保留现有判定：已提交以激活审计为准，无确证仍未确认。
   复用 `submitDrawer` 和 `storageSaveFailure` 的留卡反馈；不为回滚另加状态、提示层或恢复按钮。
3. **在现有用例上补回归。** 复用 `test_storage_page_local_save.py` 与真实浏览器移除回滚用例的隔离 SQLite
   故障方式：在正式发布的激活审计 INSERT 处触发提交前回滚。三种表单都从正式入口发写入；丢回执场景
   只丢浏览器收到的写响应，服务端仍处理原请求。
4. **本轮只修写入失败提示。** 前三步已通过 B 定向复验。在 `storageSaveFailure` 的
   `storage_persistence_failed` 分支和 `StorageEditDrawer` 的原保存浮层中，对照固定稿
   `#preview` 的「添加／编辑／复制 → 配置写入失败」：警示图标、独立标题「保存失败」和正文
   「新配置写入失败，本次未生效。请检查系统设置中的配置存储状态。」。沿用原关闭和留卡行为，
   对齐浮层尺寸、间距和窄屏换行；确认步与页脚不移位。只变更该分支的呈现和对应断言，
   不改回执、其它错误、系统设置或生命周期卡。

## Acceptance Criteria

- [x] 添加、编辑、复制最终保存遇到确证回滚：各只发一次写请求；直接回执和原请求 GET 均明确未发布。
  至少一条真实浏览器用例丢掉写响应，仍在等待窗内凭原请求 GET 显示同一失败，而不是八秒后超时收卡。
- [x] 三种表单保留确认步和输入；不发成功提示、不改变清单。
  恢复写入后，在原卡显式保存才产生新提交 ID，成功后按现有动效收卡并读回新状态；复制仍默认停用。
- [x] 回滚不改变 Active、运行时绑定、激活审计或媒体；另有归属正确、脱敏的原请求拒绝记录。
  同 ID 同请求返回已定回执，不重复发布；无原请求确证不能判失败，丢失发布返回值但已有激活审计仍可确认已发布。
  既有旧 API 行为、精确 Active、权限和引用检查保持。
- [ ] 三种表单显示与固定稿一致的写入失败浮层。桌面和 390×520 下图标、标题、正文和关闭按钮可见；
  关闭提示不丢输入，恢复后仍在原卡显式保存。

## Required Tests

### Developer — affected tests

- 根目录：`.venv/bin/python -m unittest discover -s tests -p 'test_storage_page_local_save.py'`。
  覆盖三类真实 API／SQLite 回滚、回执 GET、重复请求、原 Active／运行时／审计、无证和已发布对照，
  并复跑同文件的生命周期回滚和旧 API 回归。
- `web/`：在 `tests/e2e/storage-dialog.python.spec.ts` 标记新增用例 `[A64-01]`，用
  `npm run build` 后执行
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'A64-01|SQLite publication rollback closes Remove'`。
  验证管理员登录、三种留卡、丢回执和显式保存后的清单读回，保留移除的已知失败收卡行为。
- 根目录对改动 Python 文件运行 `.venv/bin/ruff format --check` 和 `.venv/bin/ruff check`；
  `web/` 对改动的浏览器 spec 运行 `npx prettier --check tests/e2e/storage-dialog.python.spec.ts`；
  运行 `git diff --check`。本轮前端修正跑 `npm run typecheck` 和
  `npm run test -- run src/features/storage/StorageManagementPage.test.tsx`，
  对照固定稿核对新增回滚用例的桌面及窄屏浮层；Python 没改时不重跑 Python 定向测试。
  只跑受影响测试，测试耗时低于该轮总用时的一半。

### B — acceptance and full regression

独立审查完整 Task Base..候选 SHA，先从正式登录和侧栏复验 A64-01 的三种表单与丢回执，
以同视口核对固定稿失败浮层、确认步及恢复后的清单接入，再跑
`cd web && npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`
及 [T4 全量门禁](docs/development-workflow.md#shared-full-regression-commands)。
按流程核对其余既有视觉证据是否可沿用。
测试耗时低于该轮总用时的一半；未完成的必跑门禁保持待验收。PASS 后重评 Slice 64 全部结果，
更新 Closure Packet 并交 A，不另开 Task。

## Non-goals

不改清单、开卡、只读查看、生命周期反馈、八秒等待窗、事务实现或审计结构；不新增 API、权限、迁移或测试工具。

## Developer Completion Report

- 源码候选：`74a303d6bd6409c01d7678fdbc95ed32af10d9c3`。从干净的
  `main@abc2304b2a562cd1261ffdac2cdf1ed898409696` 开始；交接提交仅改本文件。
- 只按稿修正存储表单的写入失败浮层：警示图标、独立标题、正文和关闭按钮。对照固定稿
  1276×858 深色与 390×520 浅色；窄屏正文换行，确认摘要、步骤和页脚在提示前后位置一致。
  关闭提示保留输入，恢复后从原卡显式保存；回执、其它错误与生命周期反馈不变。
- 按上文 Developer 命令实测：Storage 页面单测 **121 项通过**；两次运行间的差异仅为 Vitest
  禁用的 CSS 和排除的浏览器 spec。最终生产构建成功，真实 Chromium **4 项通过**，
  含三种表单、复制丢回执与原移除回滚。首轮窄屏在登录完成前换页失败，改为从正式侧栏进入设置。
  TypeScript、Prettier、改动 TS 文件 ESLint、Git 空白检查通过；无 Python 改动，未重跑。
- 测试墙钟用时约 83 秒，含初跑与并行检查。日志、产物散列和同视口浮层截图见 Git common dir 的
  `validation-evidence/74a303d6bd6409c01d7678fdbc95ed32af10d9c3/task-64.2-notice-developer/`。
- 完整存储浏览器 spec、T4 门禁及整体视觉验收由 B 复核。上轮回执实现报告见 `910d9a7e:TASK.md`。

## B Review Result

**FIX REQUIRED — A64-01（P1，AC-02），只剩失败提示未按稿。**
审查 `eccef26d64291897468c3e442dc9f442c6c40512..bef073a32b3b2cba15c7d1dfa28cf164bcb3c1b1`。
正式登录后从「存储管理」添加、编辑、复制，真实 SQLite 回滚均只发一次写入并保留输入；
复制丢写响应仍能核对未发布，解除故障后原卡显式保存成功。不过，三张卡仍显示一段
「候选配置无法持久化…」，而固定稿同一回执有警示图标、独立「保存失败」标题，并指向系统设置。
只按上方第 4 步修正该浮层。

B 实测 Storage API **40 项通过**，正式浏览器回滚 **4 项通过**；生产构建、Web 静态检查、
真实账号浏览器 **16 项**、wheel 安装冒烟和 Docker 发布安全／Worker 重启通过。
发现阻塞后停跑 Python 全量与完整存储浏览器，T4 未完成。
日志及两边截图：Git common dir 的
`validation-evidence/bef073a32b3b2cba15c7d1dfa28cf164bcb3c1b1/task-64.2-b-review/`。

按原 B Closure Packet（`aae464c9e693428a196156fcf7e95c762aca9803:TASK.md`）
逐项复核：结果 1 清单与卡片、结果 2 开卡、结果 3 查看沿用原验收记录；
结果 4 中启停、移除（Task 64.3）及其余表单场景无本次返工项。
Slice 64 不交回 A，等同一 Task 修正后复审。
