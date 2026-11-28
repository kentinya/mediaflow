# Task 60.3 — 九个后台页面的统一外观

Next Action: DEVELOPER FIXES LIGHT THEME RESET CODE HELP IN TASK 60.3

B 已复验通过短媒体库根目录的空滚修正。当前 Task 退回修复浅色主题下几乎看不见的重置码指引；
滚动条 v1.3、卡片边缘和按钮松手状态仍属于下一修复草案。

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

**Developer — 新增／修改与直接受影响测试**

- 在根目录运行 `python3 scripts/check_governance.py` 和 `git diff --check`。改动文件运行 ESLint
  和 Prettier。在 `web/` 运行 `npm run typecheck` 及
  `npm run test -- run src/features/appearance src/features/entry/EntryPage.test.tsx src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx`。
- 复用现有可读性和切页用例，从原设置入口选主题。新增或改动的双主题断言用 `[Task60.3]` 标记。
  运行 `npm run build`、
  `npm run test:e2e -- tests/e2e/page-transition.spec.ts tests/e2e/notifications.spec.ts` 及
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/action-readability.python.spec.ts`。
  交接九页主题检查、直接受影响的弹层和失败状态、实际结果及候选 SHA。

**B — 独立验收与完整回归**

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

修正候选 `4ec0570dab4d4203f4ac639f2c510af8e2f295fc`，范围
`f91804d4c151fb11a50ea5bbb595a7a5ae2b91cf..4ec0570dab4d4203f4ac639f2c510af8e2f295fc`；
Task Base 仍为 `a1231bb378c05c1240fdd07c9456221b40413df5`。Developer 未自签 PASS、未推送，
未运行 B 的全量门禁。

- 短页滚动：窄屏文件页的底栏使用自然高度，把页面原有的 28 px 底部留白改放在
  `.mf-files-footer` 的下外边距上。根目录列表与分页已完整显示时，该外边距在短页之外，不再
  为纯留白产生文档滚动；行或选中操作真正超过视口时，同样的 28 px 仍留在底栏之后。无底栏的
  存储管理保留自己的页面内边距。真实入口 390×844 媒体库根目录实测
  `scrollHeight=844`、底栏下缘 827、分页下缘 816，滚轮与触控上划后 `scrollY=0`；390×640
  实测 `scrollHeight=855`，可滚到分页（下缘 601）并在末尾保留 28 px；390×900、
  1440×900 分别为 900，1440×800 为 896（真实内容溢出）。
- 浏览器证据：[live-files.python.spec.ts](web/tests/e2e/live-files.python.spec.ts) 新增
  `[Task60.3]` 真实 Python／临时 SQLite 旅程：从登录与窄屏侧栏进入媒体库根目录，等真实列表与
  分页到达，核对最后一行、底栏和分页均在视口内；用真实滚轮和 Chromium 触控事件上划后仍停在
  原位；选中并清除 Live 后所有底栏控件仍在边框内；缩到 390×640 后再选中/清除并滚轮到达分页；
  再沿原侧栏进入文件与存储管理；全程无业务写。
- 实际执行：
  - 根目录：`python3 scripts/check_governance.py` → PASS；`git diff --check` → 无输出。
  - `web/`：`npm run typecheck`、改动文件 ESLint、Prettier → 通过；`npm run build` → 通过
    （既有大 chunk 警告非失败）。
  - `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/live-files.python.spec.ts`
    → 8 passed（8.2 s）。本机 4183 已被既有评审站占用，使用同一 Python harness 的临时 4191
    配置执行，配置未提交。
  - `npm run test:e2e -- tests/e2e/page-transition.spec.ts -g '\[Task60\.3\]'` → 2 passed
    （7.7 s）。首次整组执行时第二个用例在既有滚动恢复断言（49→0）处失败，随后单独执行又在
    既有 `anchor > 0` 处失败；该用例单独重跑及整组重跑均通过。它在 1280×400 的探索页执行，
    不经过本次改动的文件页样式。
- 剩余风险与未执行项：新增短滚动旅程只覆盖默认外观；两种主题的 390 px 底栏换行与链接可读性
  仍由既有 `[Task60.3]` 用例覆盖，未重复执行双主题短滚动。未运行 B 的全量 Vitest、默认浏览器
  全量、其余真实 Python 表面、生产构建逐页双主题／短窗视觉和 CSP/网络证据。修改仅为文件页
  窄屏呈现和浏览器用例，未改 API、认证、路由、权限、配置读写、媒体或 Storage 行为。

## B Review Result

```text
Reviewed: a1231bb378c05c1240fdd07c9456221b40413df5..4ec0570dab4d4203f4ac639f2c510af8e2f295fc
Short Media Library scroll correction: PASS
Task decision: FIX REQUIRED
Blocking acceptance: AC-04 — light-theme reset code help is not readable
Next: DEVELOPER FIXES THE BLOCKER IN TASK 60.3
```

交接 HEAD `f69a0d58` 相对产品候选只更新本文件。B 检查了完整 Task 差异，使用候选生产构建和
独立 Python／临时 SQLite 服务复验。上一轮退修及其他已验结果保留在 `f91804d4:TASK.md`。

- **原阻塞关闭。** 从「系统设置 → 运行设置」的未登录入口登录，在外观设置选择主题，打开窄屏
  菜单进入「媒体库」根目录。两种主题下，390×844 列表读完后分页和底栏均完整可见，滚轮、
  触控上划后的 `scrollY` 均为 0，不再空滚 11 px。缩到 390×640 后能滚到分页，末尾保留
  28 px；选中 Live 时底栏控件仍在卡内。继续从原菜单进入文件和存储管理，只在有内容溢出时滚动；
  这条旅程除登录外没有写请求。
- **通过项：** 生产构建、类型、Lint、Prettier、差异空白检查；Python UI 15 项；真实文件 8 项、
  按钮可读性 10 项、设置 14 项、任务中心／存储 11 项。默认浏览器中的两条双主题跨页用例和
  真实账号旅程通过。
- **当前唯一产品阻塞：** 在「系统设置 → 外观设置」选择「通透浅色＋雪山星空」，从账号菜单退出，
  点「Forgot password?」进入重置页。「How to get a reset code」已经显示并可操作，但浅蓝字与浅色
  卡面几乎无法区分。桌面 1440×900 和窄屏 390×600 的实际承载色测得静止及键盘聚焦均为
  **1.22:1**，桌面悬停降至 **1.08:1**，展开后也只有 **1.22–1.23:1**，低于普通文字
  WCAG AA 的 **4.5:1**。深色在对应状态至少为 8.92:1。键盘能聚焦和展开，复制也能拿到画面上的命令；
  缺的是用户能看到并找到获取重置码的下一步，不是命令、剪贴板或认证行为失败。
- **原生和视觉补验：** 隔离副本复用真实账号夹具和原有探索供给夹具，探索专项 25 条通过，含搜索、
  分页、详情与返回。完成候选生产构建九页 × 两种主题 × 两种宽度的 36 个页面组合和短窗入口对照；
  同源背景通过，无 CSP 违规、外站请求或额外业务写入，但重置入口视觉验收失败。手动整理合跑
  28 通过、2 失败；两条失败在各自新建临时 SQLite 库后按原断言分别通过。候选 wheel 构建和从
  wheel 安装的 smoke 通过；Docker 镜像构建完成，release smoke 卡在宿主机临时目录绑定，未记作通过。
- **Python 全量：** 候选归档运行 2342 条，2332 通过、7 跳过、3 失败。两条检查依赖归档没有的 Git
  元数据，一条检查 Task 测试分工标题。当前记录恢复模板标题；在真实 Git 工作区单独复跑治理和发布
  政策用例分别 20／8 条通过，见 `governance-repo-review.log` 与 `release-policy-repo-review.log`。
- **全量结果保留：** 原样运行的 Vitest 1777 通过、1 失败；默认浏览器 296 通过、1 失败。Base 也
  复现引擎设置读取时机和「整理规则」旧顶栏断言；原生合跑 56 通过、5 失败，5 条在 Base 和候选
  同样把登录请求计入自动化业务写入。B 在隔离副本分别按真实读取时机、实际账号入口和登录／业务请求
  边界复核，得到引擎设置 31 通过、规则旧断言替代用例通过、自动化 14 通过；不将这些结果记为
  原样全量通过。基线和环境项由 B 复核，不列为 Developer 本次返修项。
- 证据见 `.git/validation-evidence/4ec0570dab4d4203f4ac639f2c510af8e2f295fc/b-review/` 中的
  `entry-host-contrast.log`（Base 和候选）、`screens/*-host-help-*.png`、`real-library.log`、
  `native-explore-managed.log`、`native-visual-matrix-v2.log`、`native-manual.log`、
  `manual-*-isolated.log`、`vitest.log`、`default-e2e.log`、`base-*.log`、
  `python-full.log`、`wheel-smoke.log` 和 `docker-release.log`。

### 当前返修的开发指导与验收

1. [主机领码指引](web/src/features/entry/EntryScene.tsx) 是建号和重置共用的 `EntryHostHelp`。
   在[共享样式](web/src/shared/ui/styles.css)为浅色的 `.mf-entry-host-help summary` 采用现有
   浅色入口前景色，使文字和沿用 `currentColor` 的图标在实际卡面上清楚可辨。保留深色、现有键盘
   焦点环和展开指示；保持指引、命令复制和认证流程原样，不改整页外观、偏好或账号行为。
2. 在[真实账号浏览器用例](web/tests/e2e/web-account-auth.python.spec.ts)中复用生产构建和临时
   Python／SQLite。用真实账号从外观设置分别选浅色、深色并退出，走「Forgot password?」。
   复用 [measureTextCarrier](web/tests/e2e/text-carrier.ts) 测量指引文字：桌面 1440×900 和
   390×600 的静止、键盘焦点和展开均须 ≥ 4.5:1；桌面悬停同样达标。用 Tab 验证焦点可见，按
   Enter 展开并确认指引可读、仍能复制命令；保留空实例建号指引的现有回归。
3. Developer 在 `web/` 运行 `npm run typecheck`、`npm run build`、改动文件的 ESLint／
   Prettier、`npm run test -- run src/features/entry/EntryPage.test.tsx` 和
   `npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts`；在根目录运行治理检查和
   `git diff --check`。交接候选 SHA 及命令结果。B 独立复验该路径，再按当前 Task 的 T3 计划
   完成候选回归与 Slice 重评。

### Slice 60 重评

- **RO-1 / AC-01：** 已验的真实建号、登录、带参页回跳、重置及退出行为与 Task 60.1 一致，移除
  登录解释不改回跳。但浅色下的重置领码指引不满足 AC-04，尚未完成入口视觉验收。
- **RO-2 / AC-02–03：** Task 60.2 的持久化、错误及竞态证据仍适用；当前候选真实设置用例
  复验两种主题、本机图、退出和配置读取失败，不改变原业务设置。
- **RO-3 / AC-04：** 两种主题跨九页、真实探索和短媒体库修正已有验据；浅色重置码指引不达标，
  当前候选整体不通过。Slice 保持 ACTIVE，不提交 A 终审。

## 下一次修复 Task 草案：滚动体验 v1.3、卡片边缘和按钮松手状态

用户确认滚动条按 v1.3，并要求合并第 1 项（部分卡片看起来不完整）和第 3 项（按钮松手仍像被按住）。
这是待冻结的下一轮草案，不启动实施，也不扩大当前 Task 的验收条件。B 在当前 Task PASS 后按当时的代码
与 Slice 边界冻结 ID、Base 和范围。拟定难度 **High**、测试级别 **T3**：调整共享呈现，覆盖九个
主页面、入口、表格、侧栏和弹层；**不纳入第 2 项切页闪淡**，不改现有整页过渡、服务或数据。

**真实入口与现象。** 1440×900 登录进入「任务中心」，依次切「已结束 → 全部任务 → 已结束」：
上一轮对照中，「全部任务」分页已露出（下缘 855 px），却能向下滚 40 px；经典滚动条占去 15 px，
账号入口与内容右缘左移，回到「已结束」又弹回。1440×800 时分页确实需要滚动，但切页仍不应移位。
对照见同一候选的 `b-review/real-wheel.log` 和 `task-center-*-1440x900.png`。确认的离线稿本地留存为
`.git/validation-evidence/efb8d125ccd7c04df7c5d1635c74f57e4511dd1d/scroll-design/scroll-v1.3.html`，
SHA-256 `5e4a2d43337461601592b463fe763df6d9769a5d2da3a3b6e363eed4c50ec340`；以本段验收为准，
不把离线稿、截图或演示数据打进产品。

从「外观设置」选择「影院深色＋雪山星空」，再进「媒体库」或「整理规则」：有些标题卡只剩上下两条
边线，标题和操作靠近边缘，视觉上像卡片没有画完；浅色下也能看到。打开「探索」，点「搜索」后
把鼠标移开，或在 390 px 上点一下，按钮仍像被按住，点别处才退回。真实标签的选中态并不等于这类
按压残留。证据见 `.git/validation-evidence/f91804d4c151fb11a50ea5bbb595a7a5ae2b91cf/visual-follow-up/`
的双主题截图、`more-buttons.log` 和 `touch-button.log`。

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
4. 按实际侧栏入口逐页核对标题、工具栏和内容卡片。在 [共享样式](web/src/shared/ui/styles.css) 中
   给设计上是卡片的承载面补齐四边、圆角和左右内距，让标题、筛选和操作留在卡片内；普通状态横条
   保留原语义。不恢复伸到内容边界之外的伪元素，不重复添加页面标题或引入空白滚动。
5. 从共享 [Button](web/src/shared/ui/Button.tsx)（包括次按钮）到确有局部覆盖的按钮，分开短暂按压、悬停、键盘焦点和真实
   选中／忙碌状态。短暂按压用 `:active`；只在能悬停的输入上显示悬停效果；键盘用
   `:focus-visible` 保持清晰焦点环。保留原 DOM 焦点和弹层关闭后的焦点返回，不用 `blur()` 清理颜色，
   不把危险、禁用、真实等待或选中态改成普通按钮颜色。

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
- **九页卡片：** 两种主题都从侧栏走「探索、文件、媒体库、存储管理、整理规则、自动化、任务中心、
  通知、系统设置」，在桌面与 390 px 对照标题及工具栏。该有的卡片四边和圆角完整，标题与操作
  有内距；窄屏换行不盖住内容，不新增横向或仅为留白的纵向滚动。
- **按钮状态：** 同一矩阵核对各页现有按钮和局部样式，另复查登录和实际弹层。用「探索 → 搜索」、
  「整理规则 → 刷新」及文件／媒体库新建文件夹弹层覆盖主按钮、次按钮和弹层按钮。桌面鼠标松手
  并移开、窄屏触摸松手后，普通按钮不等下一次点击就恢复常态；移开前可显示正常的鼠标悬停。
  用 Tab 操作仍能看到焦点，从弹层 Escape 关闭后焦点回原入口；任务中心当前标签仍选中，
  真实请求未结束仍显示等待，危险和禁用状态仍可辨。
- **Developer：** 复用原测试和临时 Python 夹具，扩展已有 Task Center、Storage 和文件用例。
  卡片边界与鼠标／触控／键盘用例复用现有 action readability 和 page transition 入口。
  在 `web/` 运行 `npm run typecheck`、`npm run build`、改动文件检查，
  `npm run test -- run src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx`，以及：

```sh
npm run test:e2e -- --config=playwright.python.config.ts \
  tests/e2e/operations-task-center-visual.python.spec.ts \
  tests/e2e/storage-dialog.python.spec.ts tests/e2e/live-files.python.spec.ts \
  tests/e2e/action-readability.python.spec.ts
npm run test:e2e -- tests/e2e/page-transition.spec.ts
```

- **B：** 独立复现上述旅程和九页、侧栏、入口及弹层矩阵，以实际滚动位移、布局坐标和截图验收；
  因共享外壳和弹层覆盖全 Web，完成现有全 Web 回归，另复用当前 Task 的真实 Python 相关表面，
  不另建站或流程工具。
