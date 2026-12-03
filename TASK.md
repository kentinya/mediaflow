# Task PATCH-20261204-1 — 自动化编辑与复制验收修正

```text
Task ID: PATCH-20261204-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: 7bf5c1653005b45e43fdaccbcd87c58d060a143d
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
```

候选分支 `review/automation-storage-feedback`，Base 工作区及暂存区干净。用户授权继续修正至验收。
复现「自动化 → 编辑 → 保存 → 再次编辑」及「复制 → 保存 → 回执丢失 → 刷新」相关 17 项失败。
适用 [V2-AUTO-014](docs/v2-requirements.md#automation-forms-and-direct-run-once--current-slice49-pass--closed)
及 [编辑/复制旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)。

## 开发指导与验收

1. 从真实任务行编辑并保存，返回列表后重开。新鲜读取未完成时不开表单；读完显示保存过的值和同次
   配置版本，再次保存不会覆盖启用状态或其他字段。只计真实写请求，仍核对提交对象和版本。
2. 复制保存后，卡片退出才读回清单；仅当读到确认保存的副本时高亮一次。失败保留输入；
   并发拒绝后从原行重开读取新候选与新版本，重开发起的是读，不自动提交。
3. 两种卡片均无提交进度或手动核对入口。自动核对原请求；两秒无结果收卡并提示刷新。
   刷新仍核对同一请求，不重复写入；区分已保存时的结果和后来改名、移除或不可读的现状。
4. 对齐旧分页、旧回执控件及提交按钮断言，保留失败、权限、精确请求、并发和不重发的证据。
   不改后端权限、发布、回执接口与时限，不改存储行为、Slice、Roadmap、Progress 或 main。

## 测试

- Developer：在 `web` 运行 `npm test -- run src/features/operations/{AutomationLifecyclePage,AutomationListCopy}.test.tsx`；
  对修改文件执行格式、ESLint 和 TypeScript 检查。
- B：复核完整 Base..Head，重跑原 11 文件回归（含存储管理、自动化新建、运行一次、跳转、清单与回执单元），
  构建后用 `playwright.python.automation.config.ts` 的真实 API/SQLite 测试验收编辑重开、提交丢回执、
  复制退出读回、超时刷新与并发拒绝后重开。治理和差异检查必须通过。

## 开发交接

复制保存后用确认发布的副本匹配实际读回条目；回执核对的短提示区分提交结果与现在的状态。
两个受影响 Web 测试文件 31 项通过；TypeScript、变更文件格式与 ESLint 通过，待真实浏览器验收。
