# Task 60.3 — 九个后台页面的统一外观

Next Action: DEVELOPER REMOVES THE REMAINING SHORT LIBRARY PAGE SCROLL IN TASK 60.3

本轮独立复核了交付候选。媒体库短内容页还可以滚入空白，本 Task 只修这个已确认的剩余阻塞。
用户确认的滚动条 v1.3 显隐与布局方案列入下一修复草案，不并入当前修正。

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
Reviewed: a1231bb378c05c1240fdd07c9456221b40413df5..efb8d125ccd7c04df7c5d1635c74f57e4511dd1d
Decision: FIX REQUIRED
Task blocker: The short Media Library root scrolls 11 px into empty space at 390 × 844.
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

交接 HEAD `ff9251f85cf38bcc26f9511aeb5a924bd8811f7e` 相对候选只更新了本文件。B 检查完整
Task 差异，用候选的生产构建和独立 Python / 临时 SQLite 服务，从真实网页入口复验：

- 从未登录的「系统设置 → 运行设置」入口登录，原两段技术说明已移除；忘记密码仍有领码指引，
  登录后回到原带参页，除登录外没有写请求。
- 两种主题下从导航打开九个主页面，核对桌面和 390 px 的同级内容边界。两种库选中和清除后，
  折行的操作与分页仍在底栏内。桌面短文件系页面和已复查的桌面分区条不再出现上一轮的空滚。
- 两种主题下，探索「搜索」和两种库「新建文件夹 → 创建」的三个已知泛白触发点，从常态
  **5.97:1** 到点击后移开鼠标保留焦点 **8.44:1**，不再落到浅底白字。
- **剩余阻塞：** 在 390×844 登录，打开窄屏菜单进入「媒体库」。根目录读完后，最下面的分页
  按钮已在窗口内（下缘 816 px），底栏也完整可见（下缘 827 px）。用滚轮或触控上划仍只把整页搬动
  **11 px**，没有显示任何新内容。此时页面末尾是 28 px 的外层留白，超出窗口的只有这段留白。
- 生产构建和差异空白检查通过。实测与截图见本地
  `.git/validation-evidence/efb8d125ccd7c04df7c5d1635c74f57e4511dd1d/b-review/` 下的
  `build.log`、`real-presentation.log`、`real-wheel.log`、`real-touch.log`、`library-390-*.png`。
  已有产品阻塞，依流程在全量浏览器、其余真实 Python 表面和剩余视觉门禁前停下；修正后由 B 完成，
  不把交接中的跨文件测试基线问题当成这次返工。

### 当前 Task：开发指导与验收

1. 从上述真实媒体库根目录复现，修改 [窄屏文件系页面的间距](web/src/shared/ui/styles.css#L16565)
   和该页的内容边界：保留正常底部间距，但不让根目录已完整显示时仅为外层留白产生文档溢出。
   保留随内容自然增高的底栏和真实表格滚动，不固定底栏高度，不用隐藏滚动条掩盖空滚。
2. 扩展现有媒体库浏览器旅程；在 390×844 等到列表和分页读完，确认最后一行操作可见，
   用滚轮和触控上划后页面仍在原位置。然后选中并清除目录，再把窗口缩矮：操作换行仍在底栏内，
   有内容超出时能滚到分页。文件与存储管理沿原入口复验；保留桌面分区条和三处按钮修复。
3. Developer 在 `web/` 运行 `npm run typecheck`、`npm run build`、受改动文件检查，并复用下列
   已有浏览器入口。交接修正 SHA、实际短页／矮窗结果及仍未通过的项目，不跑 B 的全量门禁。

```sh
npm run test:e2e -- tests/e2e/page-transition.spec.ts -g '\[Task60\.3\]'
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/live-files.python.spec.ts
```

### Slice 60 重评

- **RO-1 / AC-01：** 已验的认证行为与历史 Task 60.1 一致；本轮日常登录已简化并复验带参回原位。
- **RO-2 / AC-02–03：** Task 60.2 的外观持久化和失败恢复证据仍适用；当前候选也能经现有设置切换两种主题。
- **RO-3 / AC-04：** 当前候选已修正上述页面呈现与按钮触发点，但短媒体库仍有空滚，未到 PASS。
  Slice 60 保持 ACTIVE，不提交 A 终审。

## 下一次修复 Task 草案：滚动体验 v1.3（待当前 Task 通过）

用户已确认 v1.3 方案，要求排在当前 Task 之后。此段是下一轮的计划，不是当前 Task 的验收条件，
也不是开发指令；B 在当前 Task PASS 后按当时的代码与 Slice 边界冻结下一 Task 的 ID、Base 和范围。
拟定难度 **High**、测试级别 **T3**：同一体验覆盖页面、表格、侧栏和弹层，不改服务或数据。

**真实入口与现象。** 1440×900 登录进入「任务中心」，依次切「已结束 → 全部任务 → 已结束」：
当前候选在「全部任务」分页已露出（下缘 855 px），却能向下滚 40 px；经典滚动条占去 15 px，
账号入口与内容右缘左移，回到「已结束」又弹回。1440×800 时分页确实需要滚动，但切页仍不应移位。
对照见同一候选的 `b-review/real-wheel.log` 和 `task-center-*-1440x900.png`。确认的离线稿本地留存为
`.git/validation-evidence/efb8d125ccd7c04df7c5d1635c74f57e4511dd1d/scroll-design/scroll-v1.3.html`，
SHA-256 `5e4a2d43337461601592b463fe763df6d9769a5d2da3a3b6e363eed4c50ec340`；以本段验收为准，
不把离线稿、截图或演示数据打进产品。

### 下一次修复的开发指导

1. 从 [AppShell](web/src/shared/ui/AppShell.tsx)、[共享样式](web/src/shared/ui/styles.css) 和
   [ModalCard](web/src/shared/ui/modal-card.tsx) 核对现有滚动容器：主区、短窗侧栏、文件系表格
   `.mf-files-table-scroll`、任务／自动化表格 `.mf-run-table-wrap`、规则表格
   `.mf-rules-table-wrap` 和弹层正文 `.mf-modal-body`。收掉只把留白算进可滚范围的重复高度／
   底部间距。标签本身能放下时，让滚轮作用于实际内容区；不改已有表头、分页和批量操作的归属。
2. 在现有容器上实现同一规则，用实际溢出和实际滚动位移决定该方向滑块是否可见。布局宽度不随
   滑块显隐和标签内容变化。用当前主题边线附近的低饱和色绘制细滑块，透明轨道、无阴影；
   强制高对比时沿用系统滚动条，减少动态效果时不播放淡出动画。保留键盘、滚轮、触控板和触屏的
   原有滚动方式，不用固定 15 px 模拟系统占宽。
3. 宽表格单独横滑。若右侧仍有未显示的操作列，保留「横滑查看操作」，不随滑块淡出；普通字段表格
   用离线稿里的右侧字段提示。弹层只锁背景一次，长正文在卡内滚，保留关闭、Escape 和原有返回路径。
   开关弹层不跳宽，回原焦点及纵／横位置，不重置同一表格已经横滑过的状态。只处理呈现，不改路由、
   业务分页、数据或偏好存储。

### 下一次修复的验收与测试

- **所有屏幕、两种主题：** 没有内容溢出就不显示该方向滚动条。纵向默认隐藏，真滚动时短暂出现，
  停下即淡出。横向只有实际宽度溢出才出现：第一次有效横滑前细滑块常驻、轨道透明；第一次滑后
  停下即淡出，再滑时短暂出现。首次手势没产生位移不触发淡出。滑块融入当前表面，提示由右侧
  列实际是否还有未显示内容决定，不以滑块可见与否决定。
- **桌面真实旅程：** 1440×900 和 1440×800 从「已结束」切「全部任务」再返回；对比标题、
  卡片和账号入口的横坐标，宽度不跳。分页已完整可见的短页不空滚；矮窗中能滚到实际分页。
  复查登录／重置、九个主页面短长状态、短窗侧栏和标签分区，两种主题均覆盖。
- **窄屏真实旅程：** 390 px 从菜单进入「存储管理」，等宽表格加载，先停留、再横滑到
  「查看 Source」、打开后关闭。核对滑块三态、右侧提示、整页不横移及关闭后的原焦点与表格位置。
  再从任务中心打开长详情，滚动正文，标题与关闭仍可见；关闭后原列表不移位。校验键盘、触控和
  系统高对比／减少动态效果。
- **Developer：** 复用原测试和临时 Python 夹具，扩展已有 Task Center、Storage 和文件用例。
  在 `web/` 运行 `npm run typecheck`、`npm run build`、改动文件检查，
  `npm run test -- run src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx`，以及：

```sh
npm run test:e2e -- --config=playwright.python.config.ts \
  tests/e2e/operations-task-center-visual.python.spec.ts \
  tests/e2e/storage-dialog.python.spec.ts tests/e2e/live-files.python.spec.ts
```

- **B：** 独立复现上述旅程和九页、侧栏、入口及弹层矩阵，以实际滚动位移、布局坐标和截图验收；
  因共享外壳和弹层覆盖全 Web，完成现有全 Web 回归，另复用当前 Task 的真实 Python 相关表面，
  不另建站或流程工具。
