# Task RULES-LAYOUT — 统一整理规则页签布局、空态与加载体验

Authority: 用户确认的独立 Web 修正；遵循 [Development Workflow](docs/development-workflow.md#31-independent-minor-bugs)。

```text
Task ID: RULES-LAYOUT
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: e553aae7c5723bd7e6182bc11dabee28db66330b
Difficulty: Medium
Test Level: T2
Planner / Reviewer: B
```

## Goal and Scope

从侧栏「整理规则」进入 `/rules` 并切换页签。现有四个策略页签把「添加」单独放在工具行，
空清单显示独立说明卡。统一收进「识别配置」的标题、描述与添加布局，复用紧凑空态。
用户补充修正「识别配置」切换时清单先消失后撑开：只在当前工作区、当前会话保留清单读取，
切回时复用仍适用的结果并后台重读；不改四个策略页签的读取。保持原清单接口、会话隔离和错误恢复。
浏览器刷新复现会话恢复阶段短暂显示「Not connected」，随后标题、页签、清单分段出现。
会话恢复与首次读取共用整理规则框架；只等当前会话与真实清单，不持久缓存。
仅改 Web；保留现有策略表格、字段、引用、权限、卡片与写入路径。
不改 Settings、API、运行态或已接受的 Slice。

## Acceptance

- 四个策略页签与「识别配置」使用相同的清单区布局：宽屏「添加」在标题右侧，窄屏在描述下方。
- 真正为空时显示「暂无…。」；有创建权限时保留精确入口「添加第一条…」。不再显示旧说明卡、Active/Draft 或依赖说明。
- 「添加第一条…」打开相同的策略表单；关闭未修改的表单后焦点返回触发按钮。只读不显示写入口。
- 非空时现有表格列和操作不变；不可用/读取失败不冒充空清单。
- 从策略页切回「识别配置」时，确认未见更新的 Active 就保留清单和高度，等待后台 GET；
  首次或已见更新版本而无可用清单时留出清单位置。读取失败维持重试，过期会话不复用旧清单，整页刷新不复用。
- 已登录从浏览器刷新 `/rules` 时，不闪未登录提示；标题和页签位置保持，加载完成后启用可用入口。
  保留未登录跳转、失败反馈、深链及禁止读取/操作的边界。

## Required Tests

- Developer: `cd web && npm run test -- run src/features/rules/RulesWorkspacePage.test.tsx src/shared/ui/rules-form-styles.test.ts`；
  `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`。
  跑 `npm run test:e2e -- tests/e2e/rules-readiness.spec.ts tests/e2e/rules-identity.spec.ts` 和
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/rules-workspace.python.spec.ts -g '启动自动首发'`，
  覆盖 1440/390px、可操作空态与新部署实际清单。`git diff --check`。
- B: 独立检查 Base..候选并复现首发空态、非空表格与只读入口，运行上述 T2 相关回归与静态检查。
- 切换修正：Developer 将 `src/features/rules/RecognitionConfigurationRead.test.tsx` 加入单测，
  浏览器过滤改为 `-g '切回识别配置|清单断连|启动自动首发|六个按钮、真实条件|原卡核对无关换版'`，
  复核识别发布后的焦点返回。静态检查按类型检查与改动文件的 lint/格式执行。
  B 检查实际在途帧与 Active 更新、读失败、会话改变时的清单处理。
- 刷新修正：真实 Python 过滤增加 `浏览器刷新.*框架`，按真实刷新验证会话恢复与清单读取在途。

## Developer Completion Report

- 候选包含五页签布局/空态修正、识别清单切换与浏览器刷新防闪；保持保存后同行回焦，移除后回到标题。
- 隔离候选：98 项单测、20 项 Chromium 模拟 API 测试、8 项真实 Python/SQLite 浏览器测试通过，
  类型检查、改动文件 lint/格式与构建通过。日志：`.git/validation-evidence/2c683657/rules-reload/`。
- 本地测试站已更新，既有 Settings 改动仍留在工作区，未纳入候选。待 B 独立复核。
