# Task 64.2 — 存储表单写入失败：在原卡恢复

按已提交 [Slice 64](SLICE.md#a-final-review--复审退回) 结果 4／AC-02、AC-04 接续 A64-02。
按 [开发流程](docs/development-workflow.md#6-test-levels) 验收。A64-01 已通过 A 复验；
原计划见 `5add3706:TASK.md`，上一轮 B 验收及四项结果见 `5c1aad79:TASK.md`。
本轮起点为干净的 `main@2536975894f30fbbe68c08e7e4b17ea8f3e8ea36`。

```text
Task ID: 64.2
Task Type: SLICE
Parent Slice: 64
Status: READY FOR B REVIEW
Task Base: eccef26d64291897468c3e442dc9f442c6c40512
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: DEVELOPER MAY CORRECT A64-02 ONLY
Next Action: B COMPLETES T4 ON THE CANDIDATE
```

## Goal

管理员从「存储管理」添加、编辑或复制，最终保存确证未发布时，原卡说明本次未生效、
部署侧要查什么，并保留输入。部署管理员排除写入故障后，操作者在原卡再次点保存，
成功后收卡并从实际 Active 读回清单。

## Implementation Scope — Developer 指导

1. 只改 `web/src/features/storage/StorageManagementPage.tsx` 中
   `storageSaveFailure` 的 `storage_persistence_failed` 表单提示。保留「保存失败」标题、
   警示图标和「关闭保存提示」。正文：
   「新配置写入失败，本次未生效。请联系部署管理员检查配置数据库的写入权限和磁盘空间，修复后在此卡再次保存。」
   复用原浮层和原保存按钮。
2. 在 [部署指南的故障恢复](docs/deployment.md#failure-and-recovery) 补一条对应流程：
   查配置数据库所在磁盘的空间，以及 API 服务对数据库文件和所在目录的写权限；
   恢复后让操作者在保留输入的原卡再保存。Web 提示直接给出行动，不要求另开页面才能读到下一步。
3. 对齐两套现有 E2E 的旧正文断言：默认浏览器的 `a failed Save keeps correctable input and the prior Active state`
   和真实浏览器的三条 `[A64-01]` 回滚用例。保留真实 SQLite 回滚、复制丢回执、
   窄屏正文换行、确认区域位置、写请求数、留输入及显式再保存后的读回断言。

## Acceptance Criteria

- [x] 从正式登录进入「存储管理」，添加、编辑、复制保存遇到确证回滚，原卡显示「本次未生效」并给出部署侧检查与原卡续存动作。
  复制丢写响应仍按原请求回执显示同一指引。桌面与 390×520 下正文、关闭按钮可见，确认步骤、摘要和页脚不移位。
- [x] 首次失败只发一次写请求，原 Active、运行时和媒体不变。关闭提示后原输入仍在；
  解除故障后在原卡显式保存，才发新请求、成功收卡并读回清单。缺确证的回执仍按未知处理。

## Required Tests

每轮测试用时少于总用时的一半；未完成的必跑门禁留待补验。

### Developer — affected tests

在 `web/` 运行：

```sh
npm run build
npm run test:e2e -- tests/e2e/storage-management.spec.ts -g 'a failed Save keeps correctable input and the prior Active state|storage feedback keeps the (add|edit) card and its confirmation in place'
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'A64-01'
npm run typecheck
npx eslint src/features/storage/StorageManagementPage.tsx tests/e2e/storage-management.spec.ts tests/e2e/storage-dialog.python.spec.ts
npx prettier --check src/features/storage/StorageManagementPage.tsx tests/e2e/storage-management.spec.ts tests/e2e/storage-dialog.python.spec.ts
```

核对真实回滚截图的正文、关闭按钮及确认区，保留写请求与读回结果。根目录运行 `git diff --check`。

### B — acceptance and full regression

独立审查完整 Task Base..候选 SHA。用候选生产资产走正式登录、三种回滚、复制丢回执和原卡恢复；
对照已提交合同验桌面和窄屏，核对部署指南能完成提示给出的检查。按
[T4 门禁](docs/development-workflow.md#shared-full-regression-commands) 复验受影响项，
只沿用源码、测试、夹具、配置、依赖和产物均匹配的证据。PASS 后重评 Slice 四项结果，更新 Closure Packet 交 A。

## Non-goals

不改系统设置、后端回执、提交状态、其它错误或启停／移除反馈。不新增诊断、写入探针或恢复按钮。

## Developer Completion Report

- 源码候选：`ca569c820a3ada315a4a109628e870d85cfc26ca`。开发从干净的
  `main@5e32c078c7de514775e5462ca0fbfe23c2c54c5f` 开始；交接提交只改本文件。
- 已确证未发布的表单提示指向数据库写权限和磁盘空间，修复后在原卡再次保存。
  部署指南补充定位数据库、检查所在卷和文件及父目录权限的步骤。回执和其它错误不变。
- 按上文 Developer 命令实测：生产构建成功；默认浏览器 **3 项通过**，真实 Python／SQLite
  浏览器 **3 项通过**（含复制丢回执）。核对桌面与 390×520 截图，正文和关闭按钮可见；
  断言覆盖确认区不移位、一次失败写入、关闭提示保留输入及再次显式保存的清单读回。
  TypeScript、ESLint、Prettier 和 Git 空白检查通过；并行验证墙钟约 14 秒，低于本轮用时的 30%。
- 日志、截图和产物散列：Git common dir 的
  `validation-evidence/ca569c820a3ada315a4a109628e870d85cfc26ca/task-64.2-a64-02-developer/`。
  浏览器用隔离 SQLite 提交前故障复验，未在部署环境制造磁盘或权限故障；T4 由 B 复核。

## B Review Result

**A64-02 行为验收通过；Task 保持 READY FOR B REVIEW，待 T4 补齐。**
审查 `eccef26d64291897468c3e442dc9f442c6c40512..ca569c820a3ada315a4a109628e870d85cfc26ca`。
从正式登录进「存储管理」，添加、编辑、复制遇到 SQLite 确证回滚，原卡提示查配置数据库权限和磁盘空间，
不再指向系统设置。部署指南的路径与实际 Compose 挂载及 bootstrap 的 `persistence.databasePath` 一致。
复制丢回执仍能认定本次未生效；关闭提示保留输入，解除故障后显式再保存才写入并读回清单。
桌面和 390×520 的实拍正文、关闭按钮可读，确认区未移位。

- B 重建生产资产，散列与候选交接一致；默认浏览器定向 **3 项**、真实浏览器定向 **3 项**通过。
  TypeScript、改动文件 ESLint／Prettier、发布规则 **8 项**、治理和 Git 空白检查通过。
- 后端及纯 Python 测试、打包输入不变：沿用 `5c1aad79:TASK.md` 的 Python 全量（2,394 项，7 跳过）和 wheel 证据，
  本轮复验读取 Task 文档的发布规则。Web 生产 JS 已变，**Web 单测全量、默认及真实浏览器全量与 Slice 专项、候选 Docker 发布安全／Worker 重启待 B 补验**。
- 证据：Git common dir 的
  `validation-evidence/ca569c820a3ada315a4a109628e870d85cfc26ca/task-64.2-a64-02-b-review/`。

对照 `5c1aad79:TASK.md` 重评：结果 1 清单与卡片、2 开卡、3 只读查看，本轮无实现变更；
结果 4 的表单恢复指引已复验，启停、移除与回执逻辑不变。未发现开发返工项，T4 齐全后再交 A。
