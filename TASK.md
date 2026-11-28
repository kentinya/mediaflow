# Task 60.3 — 九个后台页面的统一外观

Next Action: B REVIEWS THE CORRECTED TASK 60.3 CANDIDATE

Developer 已按 B 的两项阻塞修正并提交候选，状态转为 `READY FOR B REVIEW`。

```text
Task ID: 60.3
Task Type: SLICE
Parent Slice: 60
Status: READY FOR B REVIEW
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

修正候选 `666553c561fa929c215d283faefdb095793b1f7e`，范围
`a1231bb378c05c1240fdd07c9456221b40413df5..666553c561fa929c215d283faefdb095793b1f7e`。
这是 B 在 `75783af8fc31fe2092589b179fa959d7ff9c2051` 上要求的两项阻塞修正；Developer 未自签
PASS，未推送。

- 本次修正：
  - 共享危险按钮改为 `--theme-bad` 前景配 `--theme-bad-bg` 背景，两种主题的普通、悬停和键盘
    焦点均达到 AA；禁用态继续使用共享不可用配色。真实 Python/SQLite 实测：浅色删除按钮
    7.02:1，深色 8.42:1；读取删除影响范围时禁用态浅色 6.01:1、深色 7.71:1；键盘焦点轮廓
    为 3 px。危险语义保持为红色文字和红色边界，危险与取消在底色和文字上仍可区分。
  - 共享网格的已选悬停改用 `--theme-raise` 背景和更强边界。两种主题下默认、已选、已选并悬停
    的单元格与卡片底色均不同；移开鼠标恢复已选表面，不再把已选悬停画成已选同一色。
  - 验证入口从真实「系统设置 → 外观设置」选择主题。`action-readability.python.spec.ts` 的
    `[Task60.3]` 用例在「文件」和「媒体库」打开 `Beta.txt` 的删除确认：按住真实
    delete-impact 读取时检查禁用，读回启用后检查普通、悬停和键盘焦点；选「取消」回到原文件并
    确认 `Beta.txt` 仍在。`files-interactions.spec.ts` 的 `[Task60.3]` 用例按两种主题 × 两种
    媒体库核对默认、已选、已选并悬停、移开鼠标仍选中、键盘 Space 取消/恢复及原路径重命名；
    原有 Resource/Media 交互断言保留并补充移开鼠标后的选中状态。
- 实际执行并通过：
  - 根目录：`python3 scripts/check_governance.py` → PASS；`git diff --check` → 无输出。
  - `web/`：`npm run typecheck`、`npm run lint`、`npm run format:check` → 通过。
  - `npm run test -- run src/features/appearance src/features/entry/EntryPage.test.tsx
    src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx`
    → 7 files / 86 tests passed。
  - `npm run build` → 通过（Vite，既有大 chunk 警告非失败）。
  - `npm run test:e2e -- --config=playwright.python.config.ts
    tests/e2e/action-readability.python.spec.ts` → 8 passed（真实 Python/SQLite；新增
    `[Task60.3]` 1 passed）。
  - `npm run test:e2e -- tests/e2e/files-interactions.spec.ts` → 5 passed（新增
    `[Task60.3]` 1 passed）。
  - `npm run test:e2e -- tests/e2e/page-transition.spec.ts tests/e2e/notifications.spec.ts`
    → 22 passed，其中 `[Task60.3]` 1 passed。
  - 证据：`web/test-results/action-readability/` 的两主题删除确认截图与测量 JSON，以及
    `web/test-results/` 下的 trace（测试输出，未提交）。
- 剩余风险：B 仍需执行本 Task 的全量 Vitest、全量默认 E2E、其余真实 Python 表面、390 px／短窗
  逐页视觉对照，以及本机图／纯色场景；本轮未运行这些 B 级门禁。修正仅涉及共享 CSS 和两个浏览器
  规格，未改 API、认证、权限、CSP、配置读写、媒体行为或路由。Base 上已披露的既有门禁与失败
  仍按 B 在 `75783af8fc31fe2092589b179fa959d7ff9c2051` 的记录处理。

## B Review Result

```text
Reviewed: a1231bb378c05c1240fdd07c9456221b40413df5..75783af8fc31fe2092589b179fa959d7ff9c2051
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

### Task 阻塞与开发指导

1. 在[共享危险按钮](web/src/shared/ui/styles.css#L4289)中为两种主题配对前景和背景，让普通、
   悬停及键盘聚焦下启用的「删除」均达到 4.5:1，危险语义和可见焦点清楚。沿
   「系统设置 → 外观设置」分别选择两种主题，从「文件」和「媒体库」打开文件菜单的
   「删除」。在已有[真实可读性测试](web/tests/e2e/action-readability.python.spec.ts#L602)
   中检查影响范围读取中禁用、读回后启用、悬停和键盘聚焦；选「取消」回到原文件，确认文件仍在。
2. 在[共享网格样式](web/src/shared/ui/styles.css#L1993)中恢复已选卡片的悬停反馈，让默认、
   已选、已选并悬停在两种主题里可区分。从「文件」的列表勾选文件，切到网格后移动鼠标验证
   悬停，移开后仍显示选中。媒体库复用同一网格，在同样操作下核对。保留现有
   [文件交互断言](web/tests/e2e/files-interactions.spec.ts#L185)，验证键盘取消选择及原路径操作。
3. 在 `web/` 运行 `npm run build`、`npm run test:e2e -- tests/e2e/files-interactions.spec.ts`
   和 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/action-readability.python.spec.ts`，
   加上本 Task 的 Developer 受影响检查。提交不可变候选，交接两种主题的实际结果与失败信息。

### B 验收证据

- 生产构建、类型、Lint、Prettier、Python UI 15 项通过。九页双主题浏览器用例通过，并在真实
  Python/SQLite 中从设置和侧栏核对了两种主题的九页入口。真实可读性原套件 7 项及文件、存储、
  任务中心的代表旅程 16 项通过。
- 真实「文件」和「媒体库」的浅色删除确认中，按钮启用后的普通、悬停和键盘焦点均为
  1.19:1，深色为 13.14:1。两种主题检查均用取消返回原文件。
- 默认浏览器回归在确认阻塞后停止，100 项通过，已选网格缺少悬停反馈用例失败。
  Base 上同一文件用例通过。停止时进行中的旧扫描地址用例在候选上单跑通过。
- 全量 Vitest 在确认阻塞后停止，自动化引擎设置的快速交接测试在候选与 Base 均失败。
  原生 Explore 套件有 7 例停在登录状态检查，其中桌面浏览用例在候选与 Base 的测试服务
  都收到登录状态接口 404。相关门禁和剩余视觉验收由 B 在修复候选上补验。
- 原始日志、截图和 trace 位于
  `.git/validation-evidence/75783af8fc31fe2092589b179fa959d7ff9c2051/b-review/`。

RO-1 与 RO-2 分别已有 Task 60.1、60.2 的验收依据。RO-3 的九页主题接入已有实测，
上述控件仍影响真实文件旅程。AC-01–03 的先前验收仍是本轮重评的依据，AC-04 待修复复验
及完整视觉交接。Slice 仍为 ACTIVE，A 终审待 B 完成验收。
