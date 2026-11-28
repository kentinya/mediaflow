# Task 60.3 — 九个后台页面的统一外观

Next Action: B REVIEWS THE RESULT-CONTEXT CARRIER FIX FOR TASK 60.3

Developer 已按 B 的探索结果上下文与自动化列表状态阻塞修正并提交候选，状态转为
`READY FOR B REVIEW`。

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

修正候选 `f44c9c055b1da31ce8a3df1390c7e047ead785c1`，范围
`a1231bb378c05c1240fdd07c9456221b40413df5..f44c9c055b1da31ce8a3df1390c7e047ead785c1`。
这是 B 在 `cc13ee0b98852bf5947815f7bec5e1ca6af9c8f1` 上要求的结果上下文和列表状态阻塞修正；
Developer 未自签 PASS，未推送。

- 本次修正：
  - 在共享主题层补齐页级「结果上下文和状态」承载面：探索的搜索模式说明、已应用条件、
    筛选选项等待、作品列表等待、目标页等待和分页范围；自动化任务列表与执行记录的任务数和
    翻页提示；通知定义被截断时的列表提示。继续复用 `--theme-panel`、`--theme-edge`、
    `--theme-shadow`，以更小的负 inset 画在现有单行文本背后，不移动文本、分页、筛选或焦点。
  - 其余结果区已在既有内容表面内，未重复加层：文件与媒体库的列表和分页在
    `.mf-files-pane`；任务中心的运行清单在 `.mf-task-center-panel`；整理规则整页为
    `--theme-panel`；通知卡片、存储卡片和库存表已有共享表面；自动化表格在
    `.mf-run-table-wrap`。系统设置、存储管理、文件页头等仍沿用上一轮承载面。
  - 将像素承载面测量提取为
    [text-carrier.ts](web/tests/e2e/text-carrier.ts)，供两个真实浏览器用例共用。仍先等页面、
    内容和卡片过渡停在真实静止状态，再隐藏文字本身并对真实截图取样。隐藏方式从
    `visibility` 改为「隐藏字形但保留该元素自身的承载面伪元素」，避免把新加的同一元素承载面
    一并隐藏；生产 CSP 只允许同源样式表，伪装通过修改已加载同源样式表实现，不新增内联样式。
  - [action-readability.python.spec.ts](web/tests/e2e/action-readability.python.spec.ts) 的
    `[Task60.3]` 真实 Python 旅程新增自动化任务计数：浅色＋雪山桌面和 390，深色＋雪山桌面。
  - [page-transition.spec.ts](web/tests/e2e/page-transition.spec.ts) 新增 `[Task60.3]` 旅程：
    从真实「系统设置 → 外观设置」选择「通透浅色」并确认默认「雪山星空」，经原侧栏进入探索，
    等真实热门结果；选择「科幻」「英语 (en)」后读取已应用条件；输入「深空」执行真实搜索，读取
    搜索模式和搜索条件；桌面与 390 测量；退出搜索核对原条件、原选中状态和真实非零滚动位置；
    再从原侧栏进入自动化，等列表到达后读取任务计数并在桌面与 390 测量。
- 实际执行并通过：
  - 根目录：`python3 scripts/check_governance.py` → PASS；`git diff --check` → 无输出。
  - `web/`：`npm run typecheck`、`npm run lint`、`npm run format:check` → 通过；
    `npm run build` → 通过（既有大 chunk 警告非失败）。
  - `npm run test -- run src/features/appearance src/features/entry/EntryPage.test.tsx
    src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx`
    → 7 files / 86 tests passed。
  - `npm run test:e2e -- --config=playwright.python.config.ts
    tests/e2e/action-readability.python.spec.ts` → 9 passed（47.5 s）。
  - `npm run test:e2e -- tests/e2e/page-transition.spec.ts
    tests/e2e/files-interactions.spec.ts` → 17 passed（55.1 s）。
  - `npm run test:e2e -- tests/e2e/notifications.spec.ts` → 11 passed（8.8 s）。
  - 结果区真实像素对比度（普通字号，全部 ≥4.5:1）：
    - 浅色＋雪山，桌面／390：探索已应用条件 6.53（浏览）／6.40（搜索）、6.46（搜索）；
      搜索模式 6.34／6.42；自动化任务计数 6.57／6.59。
    - 实 Python 夹具，浅色＋雪山桌面／390 自动化任务计数 6.59／6.59；深色＋雪山桌面 8.42。
  - 浏览器证据（测试输出，未提交）：`web/test-results/task60-3-result-lines/` 的
    `readings.json` 与四张桌面／390 截图；本地副本在
    `.git/validation-evidence/task60.3-dev/`。Python 用例的读数与截图在
    `.git/validation-evidence/task60.3-dev/action-readability/`。
  - 本轮 Python 组合入口未配置 Explore 提供方，因此探索结果上下文由内置产物的
    page-transition 真实浏览器旅程使用仓库既有 Explore 夹具数据核对；自动化计数另有实
    Python/SQLite 夹具读数。两者都不是静态选择器或合成 DOM。
- 剩余风险：B 仍需按 Task 执行全量 Vitest、全量默认 E2E、真实 Python 其余表面、生产构建逐页
  两种主题／390 px／短窗视觉对照、本机图、减少动态效果及原 CSP／网络证据；本轮未运行这些 B 级
  门禁。修正只涉及共享 CSS 和测试，未改 API、认证、权限、CSP、配置读写、媒体行为或路由。
  Base 上已披露的既有门禁与失败仍按 B 在 `cc13ee0b98852bf5947815f7bec5e1ca6af9c8f1` 的记录处理。

## B Review Result

```text
Reviewed: a1231bb378c05c1240fdd07c9456221b40413df5..cc13ee0b98852bf5947815f7bec5e1ca6af9c8f1
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

### Task 阻塞与开发指导

1. 在[共享工作区样式](web/src/shared/ui/styles.css#L14624)中复用既有内容表面，覆盖页面的结果
   上下文和状态。以现有结果区或状态区承载[探索的搜索模式、已应用条件](web/src/features/explore/ExplorePage.tsx#L630)
   及[自动化列表的任务数和翻页提示](web/src/features/operations/AutomationListPage.tsx#L2476)。
   保留页面位置、滚动、筛选、翻页、退出搜索返回位置及焦点。核对九页现有结果区的可读性时，
   等实际数据到达后再看成功列表、计数、已应用条件和用户会用到的等待、失败及恢复提示。
2. 扩展已有真实浏览器旅程。从外观设置选择「通透浅色＋雪山星空」，从侧栏进入探索，等真实
   热门结果，输入「深空」并搜索，读取搜索模式和已应用条件，然后退出搜索核对原条件与位置。
   从原侧栏进入自动化，等列表到达后核对任务计数。桌面与 390 px 按真实渲染背景检查这些普通
   字号文本至少 4.5:1，同时用前轮的可读性用例核对两主题、纯色和本机图的既有行为。
   浏览、搜索与返回可沿用 [Explore 原生用例](web/tests/e2e/explore.python.spec.ts#L562) 中的
   提供方数据。B 在下列证据目录的 `explore-validation/` 保存了临时登录配置。
3. 在 `web/` 运行 `npm run build`、
   `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/action-readability.python.spec.ts`
   以及 `npm run test:e2e -- tests/e2e/page-transition.spec.ts tests/e2e/files-interactions.spec.ts`。
   按本 Task 的 Developer 计划运行其余受影响检查，提交候选并附结果区的实际对比度和截图。

### B 验收证据

- 生产构建、类型、Lint、Prettier 与 Python UI 15 项通过。上轮的页头、搜索框标签、库状态、
  投递记录文字对比度已通过真实原生复验。前轮的双主题删除、网格悬停及九页入口用例也通过。
- 浅色＋雪山的桌面／390 px 实测文字对比度中位数：探索结果「已应用」3.96／4.12:1，
  搜索模式说明 2.71／3.51:1，自动化「共 2 个自动化任务」3.92／4.17:1。Task Base 的
  桌面探索两项均为 5.46:1。证据来自真实搜索结果和真实任务列表。
- 确认阻塞后停止长套件。默认浏览器 140 项通过、1 项中断、154 项未跑。原生组合 38 项通过、
  5 项自动化失败、1 项中断、39 项未跑；Vitest 再现 Base 已知的自动化快速交接失败。此前在
  Base 复跑的代表性自动化创建和取消用例仍有登录请求统计问题。
- Explore 采用原专用夹具和本仓库已有测试账号服务的临时组合，原规格 23 项通过、2 项失败，
  包含真实详情、搜索返回和重读恢复。凭据拒绝用例仍寻找已退役的 Disconnect 按钮，Base 同样
  失败。跨页对齐用例在组合运行时停在整理规则读取失败，候选和 Base 单跑通过。原始配置的
  登录适配和剩余回归门禁由 B 继续核对。
- 原始日志、截图和 trace 位于
  `.git/validation-evidence/cc13ee0b98852bf5947815f7bec5e1ca6af9c8f1/b-review/`。

RO-1 与 RO-2 分别已有 Task 60.1、60.2 的验收依据。AC-01–03 的先前验收仍是本轮重评依据。
RO-3 的结果上下文和状态可读性尚未满足 AC-04，剩余视觉交接由 B 在修复候选上补验。
Slice 仍为 ACTIVE，A 终审待 B 完成验收。
