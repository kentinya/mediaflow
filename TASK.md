# Task RULES-LAYOUT — 统一整理规则页签布局和空态

Authority: 用户确认的独立 Web 修正；遵循 [Development Workflow](docs/development-workflow.md#31-independent-minor-bugs)。

```text
Task ID: RULES-LAYOUT
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: e553aae7c5723bd7e6182bc11dabee28db66330b
Difficulty: Low
Test Level: T2
Planner / Reviewer: B
```

## Goal and Scope

从侧栏「整理规则」进入 `/rules` 并切换页签。现有四个策略页签把「添加」单独放在工具行，
空清单显示独立说明卡。统一收进「识别配置」的标题、描述与添加布局，复用紧凑空态。
仅改 Web 展示；保留现有策略表格、字段、引用、权限、卡片、读写、错误与恢复路径。
不改 Settings、API、运行态或已接受的 Slice。

## Acceptance

- 四个策略页签与「识别配置」使用相同的清单区布局：宽屏「添加」在标题右侧，窄屏在描述下方。
- 真正为空时显示「暂无…。」；有创建权限时保留精确入口「添加第一条…」。不再显示旧说明卡、Active/Draft 或依赖说明。
- 「添加第一条…」打开相同的策略表单；关闭未修改的表单后焦点返回触发按钮。只读不显示写入口。
- 非空时现有表格列和操作不变；不可用/读取失败不冒充空清单。

## Required Tests

- Developer: `cd web && npm run test -- run src/features/rules/RulesWorkspacePage.test.tsx src/shared/ui/rules-form-styles.test.ts`；
  `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`。
  跑 `npm run test:e2e -- tests/e2e/rules-readiness.spec.ts tests/e2e/rules-identity.spec.ts` 和
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/rules-workspace.python.spec.ts -g '启动自动首发'`，
  覆盖 1440/390px、可操作空态与新部署实际清单。`git diff --check`。
- B: 独立检查 Base..候选并复现首发空态、非空表格与只读入口，运行上述 T2 相关回归与静态检查。

## Developer Completion Report

- 提交本文件的 checkpoint 是本次候选。五页签共用标题区和紧凑空态；策略表格、表单和权限不变。
- 在独立暂存快照上跑上述命令：74 项单测、20 项 Chromium 测试、1 项隔离 Python/SQLite 浏览器测试通过；
  类型检查、lint、格式与构建通过。日志：`.git/validation-evidence/e553aae7c5723bd7e6182bc11dabee28db66330b/rules-layout/`。
- 本地测试站已更新，既有 Settings 改动仍留在工作区，未纳入本提交。待 B 独立复核。
