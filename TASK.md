# Task 60.3 — 九个后台页面的统一外观

Next Action: DEVELOPER FIXES DARK THEME ACTION CONTRAST IN TASK 60.3

上一轮探索和自动化结果已复验通过。本轮阻塞是影院深色下现有操作文字不够清楚；在同一 Task 修正。

```text
Task ID: 60.3
Task Type: SLICE
Parent Slice: 60
Status: FIX REQUIRED
Task Base: a1231bb378c05c1240fdd07c9456221b40413df5
Difficulty: High
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: AUTHORIZED BY USER FOR TASK 60.3
```

## Goal

交付 [Slice 60](SLICE.md) 剩余 RO-3 和 AC-04。用户从「系统设置 → 外观设置」选好外观，再从
侧栏进入任何主页面，都能在同一套主题和背景下完成原有工作。打开表格、表单、详情或确认框，
原来的状态、操作、失败反馈和返回位置保持可辨。退出后继续看到所选外观。

[AppearanceProvider](web/src/features/appearance/AppearanceProvider.tsx) 和
[SceneWall](web/src/features/appearance/SceneWall.tsx) 已提供跨路由的同一份外观。
[styles.css](web/src/shared/ui/styles.css) 已有两套色彩变量，但 `.mf-shell` 和 `.mf-shell-main`
在多数业务页仍用不透明的浅色底，多处列表、工具栏和弹层仍写死浅色。这轮从真实
[侧栏入口](web/src/shared/navigation/destination-model.ts) 和现有控件收齐呈现边界。
`main` 在 Task Base 上干净，治理检查通过。Task 60.2 的 PASS 与证据见
`a1231bb378c05c1240fdd07c9456221b40413df5:TASK.md`。

## Implementation Scope 与开发指导

1. **把共享外观带到实际内容区。** 复用当前场景墙和主题变量，让已选背景衬在九个主页面内容下方。
   以定稿为准设置底色、遮罩、容器、内容表面、边界和强调色。纯色和本机图使用同一层。让遮罩、
   文字及承载表面共同保持对比度。保留 Shell、Outlet、SessionScope 和原来的页面切换逻辑。
2. **用共享颜色覆盖现有控件。** 沿当前 `Button`、`StatusBanner`、`ModalCardShell` 及现有
   表格、菜单、标签和表单接入主题。核对悬停、选中、焦点、警告、危险、等待和禁用状态。
   把同一用途的硬编码浅色换成现有共享颜色，再补页面独有的表面。保留正文层级、原操作位置、
   弹层滚动、键盘顺序和焦点返回。
3. **沿九个主入口完成页面核对。**
   - 探索的搜索、筛选、海报和作品详情。保留图片与正文独立的可读层次。
   - 文件、媒体库的选库、面包屑、列表／网格、选中和菜单。文件整理摘要与媒体库普通操作
     各走现有弹层；核对底表稳定、危险动作可辨。
   - 存储管理、整理规则的列表、选中态和查看／编辑。保持现有授权、引用、失败提示和返回。
   - 自动化、任务中心、通知的列表、状态、菜单和详情。核对自动化编辑、任务结果与文件证据、
     Webhook 和投递详情的原弹层与恢复入口。
   - 系统设置、共享侧栏、顶栏、账号菜单及「关于与鸣谢」使用同一套颜色。保留外观、认证、
     未保存输入和原配置读取／应用的交接。
4. **验证切页和内容接入。** 用实际系统设置选择主题后沿原侧栏访问各页。在桌面、390 px 及代表性
   矮窗口检查加载、内容接入、错误、空态、权限拒绝和恢复。用现有刷新、后退、关闭和重认证
   恢复原位置。动效尊重减少动态效果，外观切换与现有读写分别按各自时机运行。

## Acceptance Criteria

- [ ] 从外观设置分别选择两种主题，经原侧栏打开全部九个页面。真实内容区、页内控件和共享框架
  呈现同一主题。内置背景、本机图、纯色可辨，文字和操作始终有清楚承载面。桌面与 390 px 均可
  读，可横滚和折行的内容仍可到达。
- [ ] 原生浏览的代表性表格、筛选、表单、菜单、弹层和状态反馈符合定稿层级。启用文本达到 WCAG AA，
  焦点、选中、危险与禁用可辨。在短窗、键盘和减少动态效果条件下可操作。
- [ ] 从登录进入实际探索或原带参页，切换九个页面时无浅色闪屏、错属旧页或重复入场。分页、筛选、
  开关弹层和刷新在各自页面原位运行。支持的详情及返回按原语义恢复焦点、位置与表单内容。
- [ ] 外观调整无业务请求、写入、重挂或回放。正常导航只触发该页既有读取。错误反馈保持原原因与
  下一步。生产构建以现有 CSP 提供同源背景，异常图片回到可用底色，退出和重登仍沿用所选外观。

## Required Tests

按[开发流程](docs/development-workflow.md#6-test-levels)分工，使用现有 Web、Python 和临时 SQLite 入口。

**Developer — 受影响检查**

- 在根目录运行 `python3 scripts/check_governance.py` 和 `git diff --check`。改动文件运行 ESLint
  和 Prettier。在 `web/` 运行 `npm run typecheck` 及
  `npm run test -- run src/features/appearance src/features/entry/EntryPage.test.tsx src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx`。
- 复用现有可读性和切页用例，从原设置入口选主题。新增或改动的双主题断言用 `[Task60.3]` 标记。
  运行 `npm run build`、
  `npm run test:e2e -- tests/e2e/page-transition.spec.ts tests/e2e/notifications.spec.ts` 及
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/action-readability.python.spec.ts`。
  交接九页主题检查、直接受影响的弹层和失败状态、实际结果及候选 SHA。

**B — 独立验收与 Slice 结果重评**

- 在 `web/` 运行类型、Lint、Prettier、全量 Vitest 和构建。共用主题影响全 Web，运行
  `npm run test:e2e` 的默认浏览器回归。以 `playwright.python.config.ts` 复验
  `configuration-settings.python.spec.ts`、`action-readability.python.spec.ts`、
  `explore.python.spec.ts`、`live-files.python.spec.ts`、`storage-dialog.python.spec.ts`、
  `automation-create-dialog.python.spec.ts`、`operations-task-center-visual.python.spec.ts`、
  `manual-organize-dialog.python.spec.ts` 的实际表面。
- 对生产构建逐页核对两种主题、桌面与 390 px，并保存与定稿对照。短窗重点看认证、外观和代表弹层。
  复验真实临时部署的登录、失效回跳、退出、主题图像保持、临时读取失败及一次现有弹层恢复。
  用生产响应及网络记录核对同源资源、原 CSP 和操作无业务副作用。根目录运行
  `.venv/bin/python -m unittest discover -s tests -p 'test_v2_ui.py'`。
- 重新逐项核对 Slice 合同的 RO-1／2／3 和 AC-01–04。全部满足时提交 Slice Closure Packet 给 A。

## Non-goals

交付范围是当前产品的共享外观和现有使用旅程。业务信息架构、路由、权限、配置读写、媒体行为、
账号、浏览器偏好和部署契约沿用 Slice 60 已定边界。

## Developer Handoff

受审代码 `f44c9c055b1da31ce8a3df1390c7e047ead785c1`。提交说明和 Developer 实测记录在
`eae59197ea263acd48632873c89ee80b85232878:TASK.md`；后者相对代码提交只改了 Task 文档。

## B Review Result

```text
Reviewed: a1231bb378c05c1240fdd07c9456221b40413df5..eae59197ea263acd48632873c89ee80b85232878
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

### 阻塞与开发指导

用户登录后从「系统设置 → 外观设置」选择「影院深色＋雪山星空」：

- 进入「任务中心 → 需要处理 → 元数据」。问题文件组已到达，也能打开详情并返回原筛选，但
  「查看任务详情」在桌面和 390 px 下都只有 **2.65:1**；桌面悬停后仍是 2.65:1。
- 进入文件或媒体库的现有目录列表。目录名平时清楚，鼠标移上可打开的目录名时却变暗，两页均
  从 **13.39:1** 降到 **2.99:1**。点击后仍能进入正确的目录。

修正的是同一个呈现问题：深色内容面上的行内操作复用了按钮填充色，达不到普通字号的
**4.5:1**。Task Base 同样操作分别为 4.64:1、5.83:1；候选浅色分别为 5.74:1、5.03:1。

1. 在[共享链接文字](web/src/shared/ui/styles.css#L7251)和[两种库的链接悬停规则](web/src/shared/ui/styles.css#L1607)
   使用现有的两主题前景色（如 `--accent-strong`、`--files-accent-strong`），与实心主按钮的填充色分开。
   不全局替换填充色，也不改操作位置、导航、权限或请求行为。
2. 复用[原生任务中心用例](web/tests/e2e/operations-task-center-visual.python.spec.ts#L44)的元数据
   问题文件与[两种库的目录用例](web/tests/e2e/live-files.python.spec.ts#L298)的真实可打开目录。
   从外观设置选择两种主题，复用已有 `measureTextCarrier`：任务详情入口在桌面与 390 px
   均达到 4.5:1，桌面悬停仍可读；两种库桌面目录名常态与悬停均达到 4.5:1。
   确认键盘打开、关闭后保留原筛选和焦点，点击目录仍出现正确内容。不另建测试工具或夹具。
3. 在 `web/` 运行 `npm run build` 和 `npm run test:e2e -- --config=playwright.python.config.ts
   tests/e2e/operations-task-center-visual.python.spec.ts tests/e2e/live-files.python.spec.ts`，
   并按本 Task 的 Developer 计划跑受影响检查。交接候选 SHA、实际读数及测试结果；全量门禁由 B 执行。

### 本轮 B 证据与 Slice 重评

- 构建、类型、ESLint、Prettier、治理和空白检查通过；Python 静态服务 15 项通过。
  默认浏览器定向 4 项、真实 Python/SQLite 定向 2 项通过。探索的搜索模式和已应用条件在桌面／
  390 px 为 6.34–6.53:1，退出搜索恢复条件和位置；自动化任务计数达到 6.57–6.59:1（浅色）
  和 8.42:1（原生深色桌面）。两种主题下查看存储详情和键盘关闭「更多」均回到原入口。
- 用相同的临时 SQLite 场景独立对照 Task Base 和候选的生产 Web 产物。日志、原始读数及截图在
  `.git/validation-evidence/eae59197ea263acd48632873c89ee80b85232878/b-review/`，以
  `contrast-compare.log` 为准。确认产品阻塞后不继续执行全量浏览器与其他长门禁；这些门禁仍由 B
  在修正候选上完成。此前披露的回归基线问题不转为本次产品返工。
- **RO-1 / AC-01：** 首次建号、登录／退出、重置与认证续转沿用 Task 60.1 的原生验收依据。
  **RO-2 / AC-02–03：** 外观设置、同浏览器持久化和失败恢复沿用 Task 60.2 的验收依据；
  本轮从原设置入口换主题后复验了页面与弹层。**RO-3 / AC-04：** 九页主题入口和上一轮结果区
  已复验；深色操作文字未达标。Slice 60 保持 ACTIVE，不提交 A 终审，不创建新 Task。
