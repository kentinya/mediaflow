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
Next Action: B REVIEWS A64-01 IN TASK 64.2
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

## Acceptance Criteria

- [ ] 添加、编辑、复制最终保存遇到确证回滚：各只发一次写请求；直接回执和原请求 GET 均明确未发布。
  至少一条真实浏览器用例丢掉写响应，仍在等待窗内凭原请求 GET 显示同一失败，而不是八秒后超时收卡。
- [ ] 三种表单保留确认步和输入，卡内说明写入失败及检查配置存储的下一步；不发成功提示、不改变清单。
  恢复写入后，在原卡显式保存才产生新提交 ID，成功后按现有动效收卡并读回新状态；复制仍默认停用。
- [ ] 回滚不改变 Active、运行时绑定、激活审计或媒体；另有归属正确、脱敏的原请求拒绝记录。
  同 ID 同请求返回已定回执，不重复发布；无原请求确证不能判失败，丢失发布返回值但已有激活审计仍可确认已发布。
  既有旧 API 行为、精确 Active、权限和引用检查保持。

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
  运行 `git diff --check`。如改 Web 产品代码，再跑 `npm run typecheck` 和该文件对应的单测。
  只跑受影响测试，测试耗时低于该轮总用时的一半。

### B — acceptance and full regression

独立审查完整 Task Base..候选 SHA，先从正式登录和侧栏复验 A64-01 的三种表单与丢回执，再跑
`cd web && npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`
及 [T4 全量门禁](docs/development-workflow.md#shared-full-regression-commands)。
检查失败浮层、确认步和恢复后的清单接入；按流程核对既有视觉证据是否可沿用。
测试耗时低于该轮总用时的一半；未完成的必跑门禁保持待验收。PASS 后重评 Slice 64 全部结果，
更新 Closure Packet 并交 A，不另开 Task。

## Non-goals

不改清单、开卡、只读查看、生命周期反馈、八秒等待窗、事务实现或审计结构；不新增 API、权限、迁移或测试工具。

## Developer Completion Report

- 源码候选：`bef073a32b3b2cba15c7d1dfa28cf164bcb3c1b1`。本轮从干净的
  `main@fbcca8f5cb5da747dc9402a51b18b0d8aa2bb7f9` 开始；交接提交仅改本文件。
- 添加、编辑、复制复用 SQLite 已完成回滚的信号，以原提交 ID 写入未发布回执。
  浏览器保留确认步和输入；复制丢失写响应时在等待窗内凭原请求 GET 显示同一失败。
  恢复后显式保存使用新提交 ID、收卡并读回清单，副本为停用。
- 按上文 Developer 命令实测：Python API／SQLite **40 项通过**（2.58 秒）；
  生产 Web 构建成功、Chromium **4 项通过**（14.98 秒，含原移除回滚回归）；
  Ruff 格式与检查、Prettier、Git 空白检查通过。合计约 19 秒（含构建和静态检查），
  低于本轮耗时的 30%。
- 日志、产物散列和失败卡截图：Git common dir 的
  `validation-evidence/bef073a32b3b2cba15c7d1dfa28cf164bcb3c1b1/task-64.2-developer/`。
- 拒绝回执无法持久化或读回时仍按未确认处理。完整浏览器 spec、T4 门禁与视觉验收由 B 复核。

## B Review Result

**FIX REQUIRED — A64-01。** 当前实现 `62f5dbcfc1e8d6460227dc188f8b9d14b2f16008`：
在隔离 SQLite 用正式 Web 将三类保存复现为各一次写入、回执未确认、约八秒收卡丢输入；
Active、激活审计和媒体均未变化。解除故障后，显式新添加成功。
本轮证据：Git common dir 的
`validation-evidence/80c1922f5c970f0a2cba0cd6570b11db7669213a/task-64.2-b-correction/`。

按原 B Closure Packet（`aae464c9e693428a196156fcf7e95c762aca9803:TASK.md`）
逐项复核：结果 1 清单与卡片、结果 2 开卡、结果 3 查看沿用原验收记录；
结果 4 中启停、移除（Task 64.3）及其余表单场景无本次返工项，只有 A64-01 尚未满足。
Slice 64 不交回 A，等同一 Task 修正后复审。
