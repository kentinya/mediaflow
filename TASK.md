# Task 60.3 — 九个后台页面的统一外观

Next Action: DEVELOPER SIMPLIFIES SIGN-IN AND FIXES CONFIRMED VISUAL ISSUES IN TASK 60.3

上轮三个行内操作已复验通过。本轮按用户反馈复现了登录文案、页面层级、无内容溢出和按钮泛白，
在同一 Task 的下一轮修正，不改业务流程。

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

本轮候选 `8ec6a82773a18a2978bea80b47ed2616cef286c3`：调整任务详情链接与两种库目录链接
的前景色，增加两组双主题原生浏览器用例；未附新 Developer 测试结果。上一轮交接和 B 结论在
`eae59197ea263acd48632873c89ee80b85232878:TASK.md` 和 `74483c71:TASK.md`。

## B Review Result

```text
Reviewed: a1231bb378c05c1240fdd07c9456221b40413df5..8ec6a82773a18a2978bea80b47ed2616cef286c3
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

### 下一轮开发指导与验收（按用户反馈顺序）

1. **简化日常登录。** 复现：未登录打开「系统设置 → 运行设置」的现有地址
   `/configuration?panel=runtime`。登录卡显示两段英文，分别解释 Cookie 和回跳／不重放；
   实测填表后已回到原页，除登录外没有写请求。直接删除 [EntryPage](web/src/features/entry/EntryPage.tsx#L724)
   两处说明及只为说明使用的局部值，不换成中文长说明。预期正常登录只呈现品牌、标题、表单和
   操作，不显示技术文案或原路径；保留真实错误和可执行的下一步。首位管理员创建、服务不可用、
   重置密码保留必要指引。用 [EntryPage 测试](web/src/features/entry/EntryPage.test.tsx) 和
   [原生认证旅程](web/tests/e2e/web-account-auth.python.spec.ts#L346)核对从根入口和带参入口实际
   登录、带参回原位置且不重放；确认现有领码/重置、服务不可用和错密码后纠正的提示仍可用。
   不改认证协议、Cookie、路由续转或鉴权。
2. **统一切页时的可见层级。** 复现：登录后依次进入「文件 → 整理规则 → 系统设置」，再在
   390 px 用同一菜单重复。桌面标题左起点已一致；不齐的是标题、分区导航与正文的承载边界：
   文件和设置的标题底板比首块业务内容向外伸；设置分区条的底板又被滚动区裁掉。390 px 下
   整理规则标题和正文从 23 px 起，其他两页从 14 px 起。收口到现有[共享内容区与背景规则](web/src/shared/ui/styles.css#L14628)：
   同一级的标题、分区切换和正文有稳定的内容边界、留白和阅读顺序；承载面留在所属内容块内。
   从实际侧栏对照两种主题的桌面和 390 px 截图，以三页为对照，再确认自动化和通知的分区
   导航边界一致。保留探索不另显示页标题，保留必要折行、可读对比度、原分组和操作位置；
   不要求按固定高度对齐内容量不同的页面，也不改业务信息架构。
3. **去掉无内容的滚动。** 复现：1440×900 打开「文件／媒体库／存储管理」短内容页，滚轮还能
   把整页滚入 40 px 空白；外壳和内页重复占视口高度后又叠了外壳底部留白。另在「自动化／通知／
   系统设置」分区条上滚轮会把标签向上推 8 px，桌面还多 12 px 横向范围，无新标签；向外凸出的
   装饰底板被当成可滚内容。分别收口[外壳和文件系内页高度](web/src/shared/ui/styles.css#L2586)
   和[分区条底板](web/src/shared/ui/styles.css#L14669)，不要全局隐藏滚动或滚动条。复验上述
   短页面和标签齐全时无空滚；在 390 px 或矮窗下仍能浏览长页、宽表格与已有卡内内容，
   点标签或关详情能返回原焦点与位置。
4. **全站按钮点击后保持可读，不只修「探索」。** 从「系统设置 → 外观设置」选「影院深色＋雪山星空」，
   到「探索」输入作品名，点「搜索」再移开鼠标。按钮保留焦点，白字落在浅紫底上，只有
   **1.58:1**；影院深色＋无图纯色也复现，通透浅色＋雪山未复现。更新后的本地站还复现了
   独立的页内样式：从「文件」或「媒体库」打开「新建文件夹」，留空点「创建」再移开鼠标。
   名称提示正确出现，但两个弹层的「创建」都从 **5.97:1** 降到 **1.58:1**；「取消」返回
   原入口，未发业务写请求。实测记录见本地
   `.git/validation-evidence/ae66395d33a55105df555bab7c546bd70c2f2363/review-site/other-buttons.log`。

   - 在[共享按钮](web/src/shared/ui/styles.css#L961)分开按钮填充色和行内强调前景色，同时查明
     [文件系](web/src/shared/ui/styles.css#L1569)、[任务中心](web/src/shared/ui/styles.css#L4836)
     等覆盖实际按钮状态的规则。逐页沿现有入口核对主、次、危险、禁用／进行中按钮、按钮式链接、
     选项、菜单与弹层操作；修共享根因及仍覆盖了共享样式的规则，不给单个文字逐一打补丁，
     不移除焦点，也不把危险按钮、链接或选中反馈涂成同一种颜色。
   - **覆盖入口：** 探索「搜索」；文件与媒体库「新建文件夹 → 创建」和现有删除确认；
     存储管理「查看存储 → 运行只读检查」；整理规则「添加分类规则 → 保存」；任务中心
     「需要处理 → 查看任务详情」及详情读失败后的「重新读取任务」；自动化「新建自动化任务」卡；
     通知「新建 Webhook」；系统设置「外观设置 → 恢复默认外观」；另查真实登录和账号菜单。
     复用现有用例或隔离夹具，在可停留的操作上点击移开，在跳页或关卡的操作上检查到达后的
     原有反馈与焦点返回；危险操作沿影响范围读回到取消，不为验色提交破坏性命令。
   - **验收：** 两种主题都沿实际入口检查常态、悬停、鼠标点击后移开、Tab 焦点和适用的选中、
     等待、禁用状态；深色雪山与深色纯色复验已知三处，390 px 核对窄屏触控布局和代表弹层。
     启用按钮正常字号文字至少 **4.5:1**，键盘轮廓清楚，危险和不可用可辨。退出搜索、取消弹层或
     完成可读操作后，原有位置、请求和结果不变。两种库目录及任务详情链接上轮通过的结果不得退回。

**Developer 验证：** 沿用上方受影响检查。在 `web/` 复用已有用例，按上述路径补断言，
不另建工具或测试站：

```sh
npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts \
  -g 'deep link, refresh|native entry|host reset code'
npm run test:e2e -- tests/e2e/page-transition.spec.ts -g '\[Task60\.3\]'
npm run test:e2e -- --config=playwright.python.config.ts \
  tests/e2e/action-readability.python.spec.ts tests/e2e/operations-task-center-visual.python.spec.ts \
  tests/e2e/live-files.python.spec.ts -g 'Task60.3|visible focus|disabled and busy'
```

其中按钮覆盖按上述九页和入口交接；共享行为复用可读性用例，页面自己的覆盖复用该页原有旅程，
不展开成全按钮与全背景的笛卡尔积。交接候选 SHA、各路径实测和同视口截图；全量门禁仍由 B 执行。

### 本轮 B 证据与 Slice 重评

- 生产构建通过。独立用临时 Python/SQLite 服务核对当前候选：深色「查看任务详情」在桌面、
  悬停和 390 px 为 **10.01:1**（原 2.65:1）；文件和媒体库目录名桌面悬停为 **9.97:1**
  （原 2.99:1）。浅色对应为 **8.90:1** 和 **8.83:1**。键盘开关详情回原筛选及原焦点，
  两种库均能打开实际目录。随后从侧栏走九个入口，核对两种尺寸的实际页面，并复现上述问题。
- 实际读数和截图在 `.git/validation-evidence/8ec6a82773a18a2978bea80b47ed2616cef286c3/b-review/`
  （`contrast.log`、`entry-layout.log`、`tab-wheel.log`、`button-states.log`）。确认阻塞后不跑
  全量回归和剩余视觉门禁；仍由 B 在修正候选上完成。此前披露的基线失败不转为产品返工。
- **RO-1 / AC-01：** Task 60.1 原生验收的认证行为保留；本轮再次验证带参回跳且无业务写入，
  入口文案按用户要求待改。**RO-2 / AC-02–03：** 外观设置、持久化与失败恢复仍沿用 Task 60.2
  的证据；本轮从现有设置入口换主题和背景。**RO-3 / AC-04：** 上轮三个入口修复通过，
  当前布局、滚动与实心按钮阻塞未解决。Slice 60 保持 ACTIVE，不提交 A 终审，不创建新 Task。
