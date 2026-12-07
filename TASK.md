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
Next Action: B REVIEWS THE UPDATED SAVE FAILURE REGRESSION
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
4. **写入失败提示已按稿。** 在 `storageSaveFailure` 的
   `storage_persistence_failed` 分支和 `StorageEditDrawer` 的原保存浮层中，对照固定稿
   `#preview` 的「添加／编辑／复制 → 配置写入失败」：警示图标、独立标题「保存失败」和正文
   「新配置写入失败，本次未生效。请检查系统设置中的配置存储状态。」。沿用原关闭和留卡行为，
   对齐浮层尺寸、间距和窄屏换行；确认步与页脚不移位。只变更该分支的呈现和对应断言，
   不改回执、其它错误、系统设置或生命周期卡。
5. **当前只同步一条既有回归。** 在 `web/tests/e2e/storage-management.spec.ts` 的
   `a failed Save keeps correctable input and the prior Active state` 中，检查「保存失败」标题和
   「新配置写入失败，本次未生效。请检查系统设置中的配置存储状态。」正文，用浮层里的「关闭保存提示」关闭。
   保留回到基本信息核对输入、第一次只发一次请求、再次显式保存并读回新行的断言。不改产品代码或夹具。

## Acceptance Criteria

- [x] 添加、编辑、复制最终保存遇到确证回滚：各只发一次写请求；直接回执和原请求 GET 均明确未发布。
  至少一条真实浏览器用例丢掉写响应，仍在等待窗内凭原请求 GET 显示同一失败，而不是八秒后超时收卡。
- [x] 三种表单保留确认步和输入；不发成功提示、不改变清单。
  恢复写入后，在原卡显式保存才产生新提交 ID，成功后按现有动效收卡并读回新状态；复制仍默认停用。
- [x] 回滚不改变 Active、运行时绑定、激活审计或媒体；另有归属正确、脱敏的原请求拒绝记录。
  同 ID 同请求返回已定回执，不重复发布；无原请求确证不能判失败，丢失发布返回值但已有激活审计仍可确认已发布。
  既有旧 API 行为、精确 Active、权限和引用检查保持。
- [x] 三种表单显示与固定稿一致的写入失败浮层。桌面和 390×520 下图标、标题、正文和关闭按钮可见；
  关闭提示不丢输入，恢复后仍在原卡显式保存。
- [ ] 既有浏览器回归按新提示完整走通失败、关闭和再次显式保存。

## Required Tests

### Developer — affected tests

- `web/`：用候选生产资产运行
  `npm run test:e2e -- tests/e2e/storage-management.spec.ts -g 'a failed Save keeps correctable input and the prior Active state'`；
  再运行 `npx prettier --check tests/e2e/storage-management.spec.ts` 和 `git diff --check`。
  只验证这条回归，不重跑已验收的真实浏览器和 API 用例。测试耗时低于该轮总用时的一半。

### B — acceptance and full regression

独立审查完整 Task Base..候选 SHA，补验改动的默认浏览器回归，核对执行清单与原门禁逐项匹配。
同源、同测试、同夹具和同资产的已通过结果按流程沿用；执行输入有变的门禁重新验收。
以 [T4 全量门禁](docs/development-workflow.md#shared-full-regression-commands) 完成验收。
测试耗时低于该轮总用时的一半；未完成的必跑门禁保持待验收。PASS 后重评 Slice 64 全部结果，
更新 Closure Packet 并交 A，不另开 Task。

## Non-goals

不改清单、开卡、只读查看、生命周期反馈、八秒等待窗、事务实现或审计结构；不新增 API、权限、迁移或测试工具。

## Developer Completion Report

浮层候选及定向测试见 `644015ab:TASK.md`，回执实现见 `910d9a7e:TASK.md`。
- 测试候选：`1fc89f8de006c53513ee0226c47209cb81723590`，起点为干净的
  `main@6705b4ba5a220d690d5672fa2020bf09d961a09e`。只改指定浏览器用例；产品代码和夹具不变。
- 按上文 Developer 命令实测：Chromium **1 项通过**（命令墙钟 3.24 秒），验证新标题、正文、
  关闭提示后原输入仍在、首次失败未重发、显式再次保存后读回新行。Prettier 和 Git 空白检查通过。
  使用 B 审查过的 HTML、JS、CSS，散列核对一致。
- 证据：Git common dir 的
  `validation-evidence/1fc89f8de006c53513ee0226c47209cb81723590/task-64.2-default-developer/`。
  未重跑真实浏览器、API 或全量门禁；由 B 核对可沿用的验收证据。

## B Review Result

**FIX REQUIRED — T4 默认浏览器回归仍断言旧提示；没有新的产品修正项。**
审查 `eccef26d64291897468c3e442dc9f442c6c40512..74a303d6bd6409c01d7678fdbc95ed32af10d9c3`。
从正式登录进入存储管理，添加、编辑、复制遇到真实发布回滚均按稿留卡；复制丢回执亦确认本次未生效。
关闭提示后输入仍在，修复后再次点保存才写入、收卡并读回清单。
默认浏览器的既有失败保存用例仍在等旧文案，并使用旧关闭按钮名称；只按上方第 5 步对齐。

- 正式浏览器：定向回滚及移除 **4 项通过**；全量首跑 **48 通过、4 失败**，
  时间／拦截断言在并行首跑时失败，按原断言隔离复验 **4 项通过**。101 条存储续页恢复、双会话新增引用通过。
- 默认浏览器覆盖完整清单 **347 项**，**346 通过、1 失败**（上述旧提示断言）。生产构建、
  Python／Web 静态检查、wheel 安装冒烟和 Docker 发布安全／Worker 重启通过。
- Python 全量 **2,394 项，7 项跳过，其余通过**（约 6 分 52 秒）。Web 单测分片首跑 **1,932 通过、4 超时**；
  原 Storage 页面测试文件隔离复验 **121 项通过**（含这 4 项），合计覆盖 **1,936** 个不同用例。
日志及两边截图：Git common dir 的
`validation-evidence/74a303d6bd6409c01d7678fdbc95ed32af10d9c3/task-64.2-b-review/`。

按原 B Closure Packet（`aae464c9e693428a196156fcf7e95c762aca9803:TASK.md`）
逐项复核：结果 1 清单与卡片、结果 2 开卡、结果 3 查看沿用原验收记录；
结果 4 中启停、移除（Task 64.3）及其余表单场景无本次返工项。
Slice 64 不交回 A，等同一 Task 修正后复审。
