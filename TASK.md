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
- [ ] 全部九个主页面的同级内容边界和阅读顺序统一，两种主题在桌面和 390 px 均逐页核对；
  各页面保留原有业务层级。登录入口、代表性表格、筛选、表单、菜单、弹层和状态反馈符合定稿。
  启用文本达到 WCAG AA，焦点、选中、危险与禁用可辨；短窗、键盘和减少动态效果下可操作。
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

修正候选 `efb8d125ccd7c04df7c5d1635c74f57e4511dd1d`，范围
`a1231bb378c05c1240fdd07c9456221b40413df5..efb8d125ccd7c04df7c5d1635c74f57e4511dd1d`。
Developer 未自签 PASS，未推送，未运行 B 的全量门禁。

- 日常登录：删除 [EntryPage](web/src/features/entry/EntryPage.tsx) 的 Cookie/会话说明和回跳地址说明，
  以及只供该说明使用的 `useIntendedPath`／`useIntendedSearch`；`EntryIntro` 的 children 改为可选。
  登录卡仍只呈现品牌、标题、表单、记住登录和操作；真实错误、领码/重置、服务不可用和重认证提示
  保留。新增单测与真实 SQLite 带参深链断言，确认卡片不含技术文案、`/operations` 或 `view=ended`，
  而登录后仍回到原带参地址且无业务写。
- 按钮填充与强调前景分离：新增 `--button-fill`／`--button-fill-strong`，共享 `.mf-button`、文件页
  与任务中心的主操作状态改用按钮填充；`--accent-strong` 继续只承担行内强调文字。探索「搜索」和
  两种库「新建文件夹 → 创建」在点击后移开鼠标、焦点保留时保持深紫填充（白字 8.44:1；常态 5.97:1），
  不再落到浅紫底 1.58:1。新增真实 Python 双主题用例覆盖这三处，并保持无业务写。
- 页面底板与边界：把原先负 inset 的主题伪底板改为元素自身表面（标题/工具栏用上下边界，分区条用
  自身边框和背景），不再向外覆盖正文、不再给滚动区增加 8 px 纵向或 12 px 横向范围。九个主页面
  桌面统一 23 px、390 px 统一 14 px 内容内缩；文件页去掉重复的视口高度和外壳 40 px 尾部留白，
  移动端主区不再重复计算 64 px 导航与 58 px 顶栏。实测 1440×900 文件/媒体库/存储页
  `scrollHeight=900`；标题/工具栏左右边界与正文一致；分区条桌面无多余滚动范围。
- 库页底栏：`.mf-files-footer` 由固定 64 px 改为自然高度、最小 64 px、10 px 纵向内边距。390 px
  媒体库选中 Live 后底栏增高并完整包住删除/复制/移动/取消选择/分页；取消选择同样包含分页。
  新增双主题、两种库的选中与清除浏览器用例，所有可见控件均在底栏边框内，且无业务写。
- 像素承载面测量改为只隐藏字形和装饰图标、保留承载背景，再对元素内部（跳过 1–2 px 边框）取样；
  生产 CSP 下仍修改已加载同源样式表，不新增内联样式或测试站。

实际执行并通过：

- 根目录：`python3 scripts/check_governance.py` → PASS；`git diff --check` → 无输出。
- `web/`：`npm run typecheck`、改动文件 ESLint、Prettier、`npm run build` → 通过（既有大 chunk
  警告非失败）。
- `npm run test -- run src/features/appearance src/features/entry/EntryPage.test.tsx
  src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx` → 7 files / 86 tests passed。
- `npm run test:e2e -- tests/e2e/page-transition.spec.ts tests/e2e/notifications.spec.ts`
  → 23 passed（54.9 s）。
- `npm run test:e2e -- tests/e2e/files-interactions.spec.ts` → 6 passed（11.0 s）。
- `npm run test:e2e -- --config=playwright.python.config.ts
  tests/e2e/action-readability.python.spec.ts` → 10 passed（51.5 s）。因本机 4183 已被既有评审站占用，
  本地用同一 Python harness 的临时端口配置执行后即删除；未提交该配置。
- `npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts
  -g 'a first administrator created after a lost reply|a deep link, refresh'` → 2 passed（2.3 s）。
  单跑深链用例会缺前置管理员而失败，故按同文件前置旅程执行；失败原因是夹具状态，不是本候选缺陷。

剩余风险与基线：

- 同一 Playwright 进程先跑 `files-interactions` 的既有 `[Task60.3]` 网格用例、再跑
  `page-transition` 的探索结果上下文用例时，探索搜索退出后的滚动位置会变为 0。该组合在父版本
  `dd4f6297` 的同一订单上同样失败（更早停在 `anchor > 0`），说明是既有跨文件顺序/滚动恢复不稳定；
  两个文件独立全量执行均通过，本轮未改该业务逻辑。B 的全量 E2E 需按实际顺序记录。
- 尚未执行 B 的全量 Vitest、默认浏览器全量、其余真实 Python 表面、生产构建逐页两主题／390／短窗
  视觉、本机图、减少动态效果和原 CSP/网络证据；这些仍属 B 验收。候选只改 Web 呈现、入口文案和
  测试，未改 API、认证协议、Cookie、路由、权限、CSP、配置读写、媒体或 Storage 行为。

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
2. **统一九个主页面的可见层级，不只修对照页。** 登录沿侧栏实际访问各页。已有截图显示桌面
   标题左起点统一，但多个页面的标题或工具栏底板比正文向外伸，分区条底板又被滚动区裁掉；
   390 px 下从「文件」切到「整理规则」，内容整体往里缩了 9 px。另在 390 px 打开「媒体库」，
   勾选列表内的 `Live` 文件夹，底栏内容换行后「移动／取消选择／分页」落到背景框外；
   取消选择后分页仍在框外。调整[共享内容区及主题底板](web/src/shared/ui/styles.css#L14628)
   和受影响页面的间距，不靠向外扩张的底板来补齐可读性；让[两种库的底栏](web/src/shared/ui/styles.css#L3565)
   随换行内容增高，使操作和分页仍属于各自的内容块。

   - **探索：** 搜索、筛选和结果沿一条内容边界，输入搜索再退出仍回原浏览；不补独立页标题。
   - **文件、媒体库：** 各自选库、进目录、勾选和清除；标题、选库、面包屑、列表／网格和底部
     操作／分页各有明确归属，底栏折行仍包住控件，列表保留必要滚动。
   - **存储管理、整理规则：** 分别从存储列表「查看」及规则「概览」切到分类清单；核对标题、
     类型卡／分类导航、清单到详情的层次及返回位置。
   - **自动化、任务中心：** 分别切「任务列表／执行记录」及「需要处理 → 查看任务详情」；
     页面概览、分区、筛选、列表和详情的层次清晰，筛选不与结果或详情混在一起。
   - **通知、系统设置：** 分别切「Webhook／投递记录」及「运行设置／外观设置」；分区栏的
     边界和选中态完整，控制项和反馈与本分区内容保持分组。
   - **验收：** 经真实登录和侧栏在两种主题下逐页对照桌面、390 px 的同视口截图，核对同级
     内容边界、标题／主操作、分区及正文和反馈。另对照定稿的入口卡、共享导航及代表性弹层，
     核对开关不挤压底表，读回后正文、位置及焦点正常。保留必要折行和对比度；不把九页做成
     同一版式，不用固定高度凑齐不同内容，也不改路由、业务分组或操作顺序。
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
npm run test:e2e -- tests/e2e/files-interactions.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts \
  tests/e2e/action-readability.python.spec.ts tests/e2e/operations-task-center-visual.python.spec.ts \
  tests/e2e/live-files.python.spec.ts -g 'Task60.3|visible focus|disabled and busy'
```

层级使用已有切页用例作九页共用回归，窄屏库页复用现有选中与分页旅程核对换行后控件仍在底栏内。
按钮覆盖按上述九页和入口交接；共享行为复用可读性用例，页面自己的覆盖复用该页原有旅程。
交接候选 SHA、各页实测和同视口截图；全量门禁仍由 B 执行。

### 本轮 B 证据与 Slice 重评

- 生产构建通过。独立用临时 Python/SQLite 服务核对当前候选：深色「查看任务详情」在桌面、
  悬停和 390 px 为 **10.01:1**（原 2.65:1）；文件和媒体库目录名桌面悬停为 **9.97:1**
  （原 2.99:1）。浅色对应为 **8.90:1** 和 **8.83:1**。键盘开关详情回原筛选及原焦点，
  两种库均能打开实际目录。随后从侧栏走九个入口，核对两种尺寸的实际页面，并复现上述问题。
- 实际读数和截图在 `.git/validation-evidence/8ec6a82773a18a2978bea80b47ed2616cef286c3/b-review/`
  （`contrast.log`、`entry-layout.log`、`tab-wheel.log`、`button-states.log`）。确认阻塞后不跑
  全量回归和剩余视觉门禁；仍由 B 在修正候选上完成。此前披露的基线失败不转为产品返工。
- 同一代码在本地站补验 390 px 媒体库选中与清除：底栏始终高 64 px，分页区域在未选和选中后
  分别超过底栏下边 31 px、85 px；无业务写请求。日志见
  `.git/validation-evidence/ae66395d33a55105df555bab7c546bd70c2f2363/review-site/media-footer-layout.log`。
- **RO-1 / AC-01：** Task 60.1 原生验收的认证行为保留；本轮再次验证带参回跳且无业务写入，
  入口文案按用户要求待改。**RO-2 / AC-02–03：** 外观设置、持久化与失败恢复仍沿用 Task 60.2
  的证据；本轮从现有设置入口换主题和背景。**RO-3 / AC-04：** 上轮三个入口修复通过，
  当前布局、滚动与实心按钮阻塞未解决。Slice 60 保持 ACTIVE，不提交 A 终审，不创建新 Task。
