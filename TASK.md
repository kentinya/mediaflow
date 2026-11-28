# Task 60.4 — 滚动体验 v1.5、卡片边缘、按钮松手、认证文案和整理规则背景

Next Action: DEVELOPER RESTORES NOTIFICATION TAB CONTRAST AND CORRECTS AFFECTED WEB REGRESSIONS

按用户最新确认，横向滚动只通过滑块呈现，取消所有「横滑查看…」文案。补齐探索作品详情和通知弹层的竖向滑块。

```text
Task ID: 60.4
Task Type: SLICE
Parent Slice: 60
Status: FIX REQUIRED
Task Base: 7e2809f275e37323b31273fd90b3b27b52d948b9
Difficulty: High
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: AUTHORIZED BY USER FOR TASK 60.4
```

## Goal

用户在桌面、窄屏或矮窗使用任一主题时，内容只有溢出才可滚，滑块显隐不会挤动页面。标题和工具栏
在对应卡片内完整可读，普通按钮松手后恢复，键盘焦点和真实选中保持可辨。用户能用简短中文完成
登录、重置密码和关联的状态核对。整理规则的卡片间隙和页边能看到所选背景，卡片内容保持可读。
对应 RO-1／RO-3、AC-01／AC-04。
[Slice 60 合同](SLICE.md) · [开发流程](docs/development-workflow.md) ·
[认证旅程](docs/product-experience.md#current--single-web-administrator-and-scoped-api-tokens-slice57-pass--closed)

Task 60.3 已由 B 验收，完整结果见 `7e2809f275e37323b31273fd90b3b27b52d948b9:TASK.md`。
激活前 `main` 位于 Task Base，暂存区干净，工作区仅有上一轮补充的登录文案草案。工作区与 Git
可写，治理检查通过。本 Task 已纳入该草案。

## 基线现象

此前在 1440×900 登录进入「任务中心」，依次切「已结束 → 全部任务 → 已结束」。「全部任务」的分页
已露出（下缘 855 px），页面还能向下滚 40 px，经典滚动条占去 15 px，账号入口和内容右缘跟着移动。
1440×800 时分页确实需要滚动，也出现了同样的横向位移。对照见下列证据目录的 `b-review/real-wheel.log`
和 `b-review/task-center-*-1440x900.png`。确认的离线稿位于
`.git/validation-evidence/efb8d125ccd7c04df7c5d1635c74f57e4511dd1d/scroll-design/scroll-v1.3.html`，
SHA-256 `5e4a2d43337461601592b463fe763df6d9769a5d2da3a3b6e363eed4c50ec340`。该版本保留历史对照。
滚动规则见同目录 `scroll-v1.4.html`，SHA-256
`845d1f256a90626da455deb293abf4812c31ff035ec7cb4bbb2c09e93a01d5a0`，已移除「横滑查看操作」文案及箭头。
验收使用同目录 `scroll-v1.5.html`，SHA-256
`6fa43bf8e12df7576b4c84e4222ef4f039a2f6f7722c9186a54c94b9e70cacd4`，新增「整理规则 · 背景」场景。

从「外观设置」选择「影院深色＋雪山星空」，再进「媒体库」或「整理规则」：有些标题卡只剩上下两条
边线，标题和操作靠近边缘，视觉上像卡片没有画完；浅色下也能看到。打开「探索」，点「搜索」后
把鼠标移开，或在 390 px 上点一下，按钮仍像被按住，点别处才退回。真实标签的选中态并不等于这类
按压残留。证据见 `.git/validation-evidence/f91804d4c151fb11a50ea5bbb595a7a5ae2b91cf/visual-follow-up/`
的双主题截图、`more-buttons.log` 和 `touch-button.log`。

在 4183（`7e2809f2`）用中文浏览器打开根入口，1440×900 和 390×600 均看到 `Sign in`、
`Login name`、`Password`、`Keep me signed in on this device` 和 `Forgot password?`。原来两段
账号会话与回跳说明已删除。登录表单直接渲染英文，认证失败反馈把现有 API 的英文消息带进页面。
浏览器标题、Tab 首次聚焦时显示的跳转链接，以及密码显隐的无障碍名称也是英文。
[登录表单](web/src/features/entry/EntryPage.tsx#L713) · [浏览器标题和跳转链接](web/src/shared/ui/AppShell.tsx#L159) ·
[密码显隐](web/src/features/entry/EntryScene.tsx#L107)

从登录页点「Forgot password?」进入重置页，标题、字段和操作也都是英文。默认显示的
“Issue a one-time reset code …” 占据窄屏四行，且复述了折叠区的领码指引。见
`.git/validation-evidence/4ec0570dab4d4203f4ac639f2c510af8e2f295fc/b-review/reset-copy-review.log`。

## Implementation Scope 与开发指导

1. 从 [AppShell](web/src/shared/ui/AppShell.tsx)、[共享样式](web/src/shared/ui/styles.css) 和
   [ModalCard](web/src/shared/ui/modal-card.tsx) 核对现有滚动容器：主区、短窗侧栏、文件系表格
   `.mf-files-table-scroll`、任务／自动化表格 `.mf-run-table-wrap`、规则表格
   `.mf-rules-table-wrap` 和弹层正文 `.mf-modal-body`。收掉只把留白算进可滚范围的重复高度／
   底部间距。标签本身能放下时，让滚轮作用于实际内容区；不改已有表头、分页和批量操作的归属。
2. 在现有容器上实现同一规则，用实际溢出和实际滚动位移决定该方向滑块是否可见。布局宽度不随
   滑块显隐和标签内容变化。用当前主题边线附近的低饱和色绘制细滑块，透明轨道、无阴影；
   强制高对比时沿用系统滚动条，减少动态效果时不播放淡出动画。保留键盘、滚轮、触控板和触屏的
   原有滚动方式，不用固定 15 px 模拟系统占宽。
3. 宽表格单独横滑，普通模式只显示细滑块，强制高对比下由系统绘制滚动条。删除「横滑查看操作」、
   「横滑查看右侧字段」和配套箭头。弹层只锁背景一次，长正文在卡内滚，保留关闭、Escape 和原有返回路径。
   开关弹层不跳宽，回原焦点及纵／横位置，不重置同一表格已经横滑过的状态。只处理呈现，不改路由、
   业务分页、数据或偏好存储。
4. 按实际侧栏入口逐页核对标题、工具栏和内容卡片。在 [共享样式](web/src/shared/ui/styles.css) 中
   给设计上是卡片的承载面补齐四边、圆角和左右内距，让标题、筛选和操作留在卡片内；普通状态横条
   保留原语义。不恢复伸到内容边界之外的伪元素，不重复添加页面标题或引入空白滚动。
5. 从共享按钮（含次按钮）查到页面局部样式。短暂按压用 `:active`，悬停只在支持悬停的输入上
   显示，键盘焦点用 `:focus-visible` 绘制清晰焦点环。保留焦点、弹层关闭后的焦点返回，以及危险、
   禁用、等待和真实选中各自的样式。[Button](web/src/shared/ui/Button.tsx)
6. 把登录卡片的标题、账号和密码标签、保持登录、忘记密码和提交状态改为简短中文。去掉和账号标签
   重复的占位说明。把入口的浏览器标题、跳转到主要内容的链接和密码显隐的无障碍名称一起改为
   中文，并声明入口内容的语言。登录失败根据现有认证错误码显示中文原因和下一步，例如输错时显示
   「账号或密码不正确」并留在表单。检查会话时显示简短状态。服务不可用时说明无法检查登录状态，
   提供「重新检查」。首次建号保留完成领码和失败恢复所需的提示。沿用现有密码管理器填充、
   保持登录、会话回跳和读回确认。
7. 在 [EntryPage](web/src/features/entry/EntryPage.tsx) 删除重置页标题下的整段英文。
   「忘记密码？」入口、重置页标题、字段、操作和重置反馈用简短中文。在提交按钮旁留一句
   「重置后，其他设备也需要重新登录。」领码步骤、一次性和有效期放在
   [EntryHostHelp](web/src/features/entry/EntryScene.tsx) 的「如何获取重置码」折叠区。
   中文文案包含重置入口、重置分支的可见文字和对应无障碍名称。折叠区继续提供现有 Docker Compose
   和源码安装的可复制命令，沿用原命令与配置变量。
8. 删除 [共享样式](web/src/shared/ui/styles.css#L6457) 中 `.mf-rules-page` 的整页底色。
   让外壳已有的主题背景从页边和卡片间隙透出。标题、分类、内容及失败提示卡继续使用当前主题的
   承载面、边框与间距。「无图纯色」继续由外壳提供底色。

## Acceptance Criteria

- [ ] 所有屏幕和两种主题下，没有内容溢出就不显示该方向滚动条。纵向默认隐藏，真滚动时短暂出现，
  停下即淡出。横向只有实际宽度溢出才出现：第一次有效横滑前细滑块常驻、轨道透明；第一次滑后
  停下即淡出，再滑时短暂出现。首次手势没产生位移不触发淡出。桌面、窄屏和矮窗对照离线稿，
  纵向约 3 px、横向约 4 px，滑块用接近当前主题边线的低饱和色，轨道透明且无阴影，显隐不改变正文宽度。
  强制高对比使用系统滚动条，减少动态效果省略淡出动画。进表格、横滑停下和滑到两端均不显示横滑提示
  或配套箭头。
- [ ] 1440×900 和 1440×800 从「已结束」切「全部任务」再返回，标题、卡片和账号入口的横坐标
  保持一致。分页已完整可见的短页不空滚，矮窗中能滚到实际分页。
  复查登录／重置、九个主页面短长状态、短窗侧栏和标签分区，两种主题均覆盖。
- [ ] 390 px 从菜单进入「存储管理」，等宽表格加载，先停留、再横滑到
  「查看 Source」、打开后关闭。核对滑块三态、整页不横移及关闭后的原焦点与表格位置。
  再从任务中心打开长详情、从「通知」打开「新建 Webhook」，分别核对长正文隐藏、出现及淡出，
  标题和关闭仍可见，关闭后回到原入口。通知对照两种主题的桌面和 390×600，校验键盘、触控和
  系统高对比／减少动态效果。
- [ ] 两种主题都从侧栏走「探索、文件、媒体库、存储管理、整理规则、自动化、任务中心、
  通知、系统设置」，在桌面与 390 px 对照标题及工具栏。该有的卡片四边和圆角完整，标题与操作
  有内距；窄屏换行不盖住内容，不新增横向或仅为留白的纵向滚动。
- [ ] 1440×900 和 390×600 都从「系统设置 → 外观设置」选「影院深色＋雪山星空」，再走
  「存储管理 → 整理规则 → 概览 → 识别类型」。核对所选背景在两个规则分区的页边和卡片间隙可见，
  卡片标题、边框、操作和列表保持可读，切换分区时布局和滚动符合对应内容。刷新后仍为原背景。
  用「通透浅色＋极光蓝湾」重复旅程，再选「无图纯色」，规则页使用相应主题的纯色底。
- [ ] 同一矩阵核对各页现有按钮和局部样式，另复查登录和实际弹层。用「探索 → 搜索」、
  「整理规则 → 刷新」及文件／媒体库新建文件夹弹层覆盖主按钮、次按钮和弹层按钮。桌面鼠标松手
  并移开、窄屏触摸松手后，普通按钮直接恢复常态。移开前可显示正常的鼠标悬停。
  用 Tab 操作仍能看到焦点，从弹层 Escape 关闭后焦点回原入口。任务中心当前标签仍选中，
  真实请求未结束仍显示等待，危险和禁用状态仍可辨。
- [ ] 桌面与 390×600、两种主题下，打开根入口，核对中文浏览器标题，首屏直接看到中文字段和操作。
  用 Tab 核对跳转链接和密码显隐键。从「忘记密码？」进入重置页，点「返回登录」后焦点回到登录标题。
  在临时实例上从已有设置页书签进入，输错后看到可执行的中文提示，再用正确密码回到原分区。
  核对服务不可用后原地重新检查，以及提交结果未获确认时先读回当前登录状态。
- [ ] 桌面与 390×600、两种主题下，从登录页点「忘记密码？」。重置页首屏直接显示中文字段、提交操作
  和一句会话提醒。键盘可展开「如何获取重置码」，复制内容与原命令一致。
  在临时账号上核对无效码提示指向重新领码；成功后回到登录，用新密码进入，原会话仍失效。
  提交失联时先核对状态。复验 Task 60.3 已修复的领码入口对比度。

## Required Tests

### Developer — 直接受影响的测试

复用原测试和临时 Python 夹具，扩展已有 Task Center、Storage 和文件用例。卡片边界与鼠标／触控／
键盘用例复用现有 action readability 和 page transition 入口。登录／重置文案更新现有 Entry、
AppShell 和真实账号浏览器用例，并同步通过原英文名称登录或检查深链回跳的测试选择器。
整理规则复用 `configuration-settings.python.spec.ts` 的真实外观设置入口。检查规则工作区底色
透明、外壳绘制所选背景、标题和内容卡仍有承载面，并留两种主题和尺寸的规则页截图。

在隔离测试环境的 `web/` 中运行以下命令。改动的 Web 文件用 `npx eslint` 和 `npx prettier --check`
检查。操作夹具使用临时 SQLite。若本地 4183 在使用中，在临时测试副本里同步替换 Playwright 配置及
`operations-task-center-visual.python.spec.ts`、`action-readability.python.spec.ts` 里的 4183，
让启动端口、浏览器 baseURL 和用例的夹具地址指向同一个空闲端口。

```sh
npm run typecheck
npm run build
npm run test -- run src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx \
  src/shared/ui/scroll-area.test.tsx src/features/entry/EntryPage.test.tsx
npm run test:e2e -- --config=playwright.python.config.ts \
  tests/e2e/operations-task-center-visual.python.spec.ts \
  tests/e2e/storage-dialog.python.spec.ts tests/e2e/live-files.python.spec.ts \
  tests/e2e/action-readability.python.spec.ts
npm run test:e2e -- tests/e2e/page-transition.spec.ts tests/e2e/deep-link.spec.ts \
  tests/e2e/web-account-auth.python.spec.ts
npm run test:e2e -- tests/e2e/notifications.spec.ts --grep 'notification entry'
```

### B — 独立复核与回归

审查完整 Task Base..候选 Head。沿上述入口复核九页、侧栏、根入口、横滑表格和弹层，保留实际
滚动位移、边缘坐标和双主题桌面／窄屏截图。重点复验短媒体库和重置领码指引的可读性。
共享外壳、按钮和弹层覆盖全 Web，执行现有 Web 全量门禁，使用生产构建复跑上述真实 Python 用例。
依据结果给出 PASS 或 FIX REQUIRED。PASS 后重评 Slice 60 全部结果和适用的 Slice 最终验证。
[共用回归命令](docs/development-workflow.md#shared-full-regression-commands)

## Non-goals

切换主页面时的按钮闪淡继续作为单独议题。本 Task 授权范围为现有 Web 呈现、入口文案及其测试，
业务页面的信息架构、站点级语言设置和部署属于其他工作。

## Developer Completion Report

```text
Implementation checkpoint: bb4fe2cb (fix(task60.4), based on 7e2809f2)
Task Base: 7e2809f275e37323b31273fd90b3b27b52d948b9
State: READY FOR B REVIEW
Report successor: adds only this TASK.md completion report; executable inputs remain bb4fe2cb.
```

实现范围：

- 新增共享 `ScrollRegion`／测量轨道：主页面、短窗侧栏、文件与存储表格、任务／自动化表格、
  规则表格和弹层正文复用同一规则；原生滚动条只负责手势，不再占宽或挤动卡片边缘。
  纵向真实滚动时短暂出现；横向首次有效滑动前常驻，滑动结束后淡出；右侧剩余内容提示
  独立于滑块显隐。强制高对比恢复系统滚动条，减少动态效果取消淡出动画。
- 文件、存储、规则、自动化、任务中心、通知、系统设置和目录页标题／工具栏改为完整四边
  卡片；普通状态横条保留原块级语义。共享按钮区分 `:hover`（仅悬停输入）、`:active` 与
  `:focus-visible`，鼠标／触摸松手后回到常态。
- 入口改为简短中文：登录、创建首位管理员、密码重置、会话检查、失败原因与下一步；
  移除重复账号占位说明；浏览器标题、跳转主要内容的链接、密码显隐无障碍名称和入口语言
  同步；重置页删除整段英文，保留一句会话提醒，领码指引及原 Docker Compose／源码命令不变。
- 同步更新受影响的 Entry、AppShell、AuthBoundary、配置与真实账号浏览器选择器；新增
  `scroll-area.test.tsx` 覆盖溢出、首滑前常驻、滑动后淡出、右缘提示和纵向轨道。

直接受影响测试（实际结果）：

- `npm run typecheck`：通过。
- `npm run build`：通过；仅既有 chunk >500 kB 警告。
- `npm run test -- run AppShell.test.tsx modal-card.test.tsx EntryPage.test.tsx scroll-area.test.tsx`：
  61 passed。
- 真实 Python 临时端口 4300（本机 4183 已被既有 harness 使用；配置与四个 spec 在临时副本中
  仅替换端口）：`storage-dialog` 8 passed、`action-readability` 10 passed、`live-files`
  8 passed、`operations-task-center-visual` 3 passed；另用临时 Task60.4 入口检查验证卡片四边、
  存储 390 px 横滑三态／提示／页面不横移、搜索按钮松手恢复及减少动态效果，1 passed。
- 默认 fake 套件：`deep-link.spec.ts` 15 passed；`page-transition.spec.ts` 全量首次 26 passed
  / 1 failed（Files 短页多出 14 px 纵向滚动）。修正页头 padding 选择器后，仅重跑该失败用例
  1 passed；其余 26 个用例未重跑。
- `web-account-auth.python.spec.ts` 最终 16 passed（含真实建号、错误／重置、深链回跳、两种
  主题领码指引）。
- 改动文件 `npx eslint` 无 error（CSS 不在 ESLint 配置内，提示 ignored）；`npx prettier --check`
  通过；`git diff --check` 通过；治理检查通过。

剩余风险与交接：

- 仅重跑了 page-transition 的失败用例，未在最终候选重跑其整份清单；B 的完整 Web 回归负责
  全量确认。
- 强制高对比仅做样式实现核对，未用浏览器强制颜色模式实跑；请 B 在验收矩阵中复验。
- 完整 unit／E2E／Python／打包门禁未由 Developer 执行，按工作流由 B 负责。
- 未改动路由、业务分页、数据、存储或偏好协议；未推送。

## B Review Result

**FIX REQUIRED**。复核范围 `7e2809f275e37323b31273fd90b3b27b52d948b9..381d50fe4be46777335e3cb17f7e13a978772ba1`。
实现提交为 `bb4fe2cb453e98515c0f655e83c2d6178f07b7ec`，交接提交只修改了 `TASK.md`。

1. **任务中心短页仍可空滚。** 1440×900 下登录，进入「任务中心 → 已结束 → 全部任务」。
   七条记录和分页已完整露出，分页按钮下缘是 857 px，向下滚轮仍能推动页面 42 px。
   任务列表区留下了 28 px 底部内距，主区又追加 40 px。切三个标签时标题与账号入口横坐标一直一致。
   **开发修正。** 在共享样式里给任务中心保留一处底部留白，沿真实入口复验短页滚轮位移为零。
   在 1440×800 下再用同一批记录，确认滚轮仍可到达原本折叠在屏幕底部的分页。
2. **短窗侧栏和新建自动化弹层未用同一套竖向滚动条。** 窄屏 390×400 打开菜单，滚轮让侧栏移动
   95 px，测量滑块被样式隐藏，侧栏仍用原生滚动条。1200×400 的桌面侧栏同时启用了原生滚动条
   和测量滑块。390×600 从「自动化 → 新建自动化任务」滚到调度字段，弹层正文移动 185 px，
   背景未移动，正文仍用原生滚动条。
   **开发修正。** 给短窗菜单实际滚动的导航区以及 `.mf-automation-create-scroll` 接入共享竖向滑块。
   在两套主题实测静止、滚动、停止三态。核对强制高对比下恢复系统滚动条，减少动态效果下跳过淡出，
   并复验弹层标题、关闭及原列表焦点返回。
3. **自动化任务列表的提示没有指向实际藏在右侧的操作（验收已更新为删除提示）。**
   390 px 打开「自动化 → 任务列表」，表格还有 460 px 可横滑，最后一列是「操作」，提示显示
   「横滑查看右侧字段」。
   **开发修正。** 对任务列表用「横滑查看操作」。横滑一段停下时，若仍有右侧操作列，提示应在滑块淡出
   后继续显示。滑到最右能看见操作时移除提示。按表格实际列用途复查其他已接入的提示。

生产构建、类型检查、全 Web lint、格式检查、治理检查及完整范围 `git diff --check` 均通过。
真实 Python 账号浏览器用例 16 项通过，含建号、深链回跳、重置后旧会话失效和双主题领码指引。
390 px 存储列表初始显示横向滑块，横滑停止后滑块淡出且提示仍在，关闭 Source 详情后焦点回到
原按钮、表格保留横向位置。浏览器强制高对比下该表格恢复原生滚动条。任务中心和存储实测、截图、
生产构建的真实认证记录存于 `.git/validation-evidence/381d50fe/task60.4-b/`。

已复现验收阻塞，全量 Web 回归及其余真站验收留待修正候选。Developer 提交修正后，B 复核同一
Task 的完整 Base 到新候选范围，并完成剩余门禁。

## Developer Correction Report (Round 2)

```text
Implementation checkpoint: bfb360c2 (fix(task60.4), based on 7e2809f2)
Task Base: 7e2809f275e37323b31273fd90b3b27b52d948b9
State: READY FOR B REVIEW
Report successor: adds only this TASK.md correction report; executable inputs remain bfb360c2.
```

修正内容：

- **任务中心短页底部留白。** 共享主区对任务中心不再追加 40 px 尾部，任务中心页面保留
  一处 24 px 底部内距。`1440×900` 的七记录「全部任务」分页完整可见时页面真实滚动范围为
  0，滚轮不移动；`1440×800` 仍可滚到分页底缘。
- **短窗侧栏与自动化表单的共享竖向滑块。** 侧栏导航接入 `mf-scroll-native-hidden`，390 px
  下拉菜单的测量滑块改为固定在 64 px 菜单栏下方，1200 px 矮窗沿用同一滑块；不再同时出现
  原生滚动条与测量滑块。新建／编辑自动化任务的 `.mf-automation-create-scroll` 改用共享
  `ScrollRegion`。强制高对比恢复系统滚动条并隐藏测量滑块，减少动态效果沿用共享的无淡出
  过渡。
- **横滑提示指向实际隐藏列。** 自动化任务列表、自动化执行记录和两张规则表格的提示改为
  「横滑查看操作」，其中最后一列确为「操作」；任务中心运行清单仍为「右侧字段」。提示继续由
  实际剩余横向范围决定，滑块淡出后仍显示，到最右露出操作列后移除。
- 新增 Task60.4 真实 Python 浏览器用例：七个记录的 1440×900／1440×800 底部范围与分页可达、
  390×400 与 1200×400 侧栏滑块、390×600 自动化表单滑块、弹层关闭焦点返回，以及自动化
  列表横滑提示三态。

实际执行结果：

- `npm run typecheck`：通过。
- `npm run build`：通过；仅既有 chunk >500 kB 警告。
- `npm run test -- run AppShell.test.tsx modal-card.test.tsx scroll-area.test.tsx
  EntryPage.test.tsx AutomationCreateDialog.test.tsx OperationsInventory.test.tsx`：
  6 个文件、162 passed。
- 临时端口 4382 的真实 Python 浏览器套件
  `operations-task-center-visual.python.spec.ts`：5 passed（含本轮新增 2 项）。
- `automation-create-dialog.python.spec.ts --grep "fits narrow screens"`：1 passed。
- `page-transition.spec.ts` 全量：11 passed / 1 failed（Explore 搜索返回滚动位置），单独重跑
  该用例通过；改动文件 `npx eslint` 无 error、`npx prettier --check` 通过、
  `git diff --check` 与治理检查通过。

已知失败与剩余风险：

- `automation-create-dialog.python.spec.ts` 的「keeps the close choice...」在登录后仍会记录
  `/api/auth/login` POST（测试在 `connectOn` 前开始记录 API），「opens create and edit...」
  仍要求经典滚动条 gutter > 0；当前已验收设计全局隐藏原生滚动条。这两项断言与本轮三个修正
  无关，未修改其产品行为，交 B 全量回归确认。
- 强制高对比和减少动态效果已在侧栏实测；自动化表单仅核对共享样式规则，未逐项截图。
- 完整 Web 单元／E2E、真实存储与打包门禁仍由 B 执行。

## B Review Result (Round 2)

**FIX REQUIRED**。完整复核 `7e2809f275e37323b31273fd90b3b27b52d948b9..cc413ad6440a8d7ea1a6c0003c66c8150df1b2c8`。
实现提交 `bfb360c2d533313093d3a6bf0afd76cf8f822cab` 后的交接提交只修改 `TASK.md`。

复验通过的三条旅程为「任务中心 → 已结束 → 全部任务」的短页与矮窗分页、桌面矮窗和窄屏的
菜单与新建自动化表单滑块，以及普通显示模式下「自动化 → 任务列表」横滑到最右时移除
「横滑查看操作」。1440×900 的七条任务分页下缘为 857 px，剩余可滚范围归零。

**探索作品详情遗漏了共享竖向滑块。** 用生产构建登录，390×600 下从「探索」打开长简介作品
「城市边缘的光」。正文还有 2244 px 可滚。向下滚 155 px 时，正文只启用系统滚动条，静止、滚动中
和停止后三个时点都没有设计中的细滑块。背景仍停在原位置，原有关闭及焦点返回正常。
首次滚动改动 `bb4fe2cb` 在共享弹层中只为带 `mf-modal-body-scroll` 的正文启用了新滑块。
探索详情通过 `.mf-explore-detail` 自己滚动，本轮修正后仍走原有滚动样式。

**强制高对比模式屏蔽了右侧操作提示（用户确认取消提示后，撤回此阻塞）。**
390 px 下打开「自动化 → 任务列表」，右侧还有 460 px 可横滑，末尾的「操作」列没有露出。启用系统
强制高对比后，「横滑查看操作」随自绘滑块一起消失。
`bb4fe2cb` 引入的强制高对比样式同时隐藏了这两个元素。

**开发修正**

1. 让探索详情的实际正文通过共享 `ScrollRegion` 管理竖向滑块。用相同的现有入口检查同样
   自己滚动的共享弹层正文，例如「关于与鸣谢」，有真实溢出的正文沿用同一规则。短正文保持紧凑，
   长正文内滚，标题及关闭保持可见。保留强制高对比的系统滚动条和减少动态效果的当前规则。
2. 复用 `explore.python.spec.ts` 的长简介用例。使用已有临时账号夹具让 Explore 测试站走真实登录，
   在 390×600 下验证滚前隐藏、滚动出现、停止淡出，滚到「在 TMDB 查看」后关闭。核对原列表的滚动
   位置与焦点。两个主题各验一轮，再用短作品验证没有溢出时不显示滑块。
3. 从 `ScrollRegion` 删除横滑文案和箭头，以及专用于提示的 `horizontalHint`、`hasMoreX` 和样式。
   移除自动化、规则、存储、文件、媒体库和任务中心相关表格的提示参数。更新 `scroll-area.test.tsx`
   和 `operations-task-center-visual.python.spec.ts`，保留对滑块状态和实际横移的检查。用 390 px 的
   自动化任务列表复验初次进入、横滑停下及滑到最右均无提示，且能露出并使用「操作」列。普通模式
   验证细滑块规则，强制高对比验证系统滚动条。
4. 更新直接受影响的自动化弹层位置用例。基线能通过的旧用例要求系统滚动条占宽，候选按本 Task
   约定实际占宽为 0，旧断言在打开弹层前就退出。使用普通模式下确实可滚的原列表，保留新建、编辑
   读回前后背景位置、宽度、关闭及焦点的断言，并校验开关弹层全程占宽为 0。候选在隔离验证中按这套
   断言完成了两次弹层的原旅程。原「所有关闭入口」用例在 Base 也把正常登录的 POST 当成发布，
   从真实登录完成后开始记录，继续检查未保存的取消操作无写入、Active 修订及定义不变。

**验证结果**

- 生产构建、类型检查、全 Web lint 和格式检查、完整范围差异检查、治理检查通过。
- 真实 Python 的任务中心、存储、文件和操作可读性套件 31 项通过。认证、深链和页面切换组合跑了
  43 项，其中 42 项通过。失败出现在 Explore 页切换用例建立滚动锚点时，尚未开始第二次搜索。
  Base 的 12 项页面切换通过。候选的真实 Python Explore 搜索切类型再退出，已恢复筛选及原列表
  滚动锚点。B 在下一候选继续核对两条路径。
- 全 Web 单元测试 1779 项通过，1 项未通过。系统设置的快速交接测试在确认请求已发出时失败，
  同一旅程的浏览器用例通过。单元测试还记录了共享滚动观察器在测试环境结束时的 `document` 异常。
  B 在修正候选上重跑并核对两项结果。
- 自动化原回归两项失败，Base 对照和隔离验证结果见上。B 在修正候选上使用正式断言复跑。
- 日志、390×600 详情截图和复现用的临时账号夹具差异保存在
  `.git/validation-evidence/cc413ad6/task60.4-b/`。全量 Web 浏览器回归与剩余验收在修正候选上完成。

### B 补充核对离线稿与滚动覆盖

在 `a64bb2e0` 上隔离复制当前 Web 工作区，通过生产构建和现有通知浏览器夹具验证。390×600 从
「通知」点「新建 Webhook」，表单正文有 555 px 可滚，滚轮实际移动 150 px，仍启用原生滚动条，
没有离线稿要求的细滑块。该表单使用独立的 `.mf-notification-card-scroll` 滚动区。

让通知新建表单的实际滚动区复用共享竖向滑块。沿通知列表已有入口核对同样使用该滚动区的编辑和详情，
覆盖有溢出的正文。复用 `notifications.spec.ts` 现有桌面／窄屏入口测试，验证初始隐藏、滚动出现、
停止淡出，表单和关闭操作仍可达。记录见 `.git/validation-evidence/a64bb2e0/task60.4-b-scroll/`。

## Developer Correction Report (Round 3)

```text
Implementation checkpoint: 7ce3c2ce (fix(task60.4), based on 7e2809f2)
Task Base: 7e2809f275e37323b31273fd90b3b27b52d948b9
State: READY FOR B REVIEW
Report successor: adds only this TASK.md correction report; executable inputs remain 7ce3c2ce.
```

按最新验收修订，横向滚动只保留细滑块，不再显示任何横滑文案或箭头。

修正内容：

- **探索详情改用共享竖向滑块。** `ModalCardShell` 增加显式 `bodyScroll` 入口，探索作品详情和
  「关于与鸣谢」的自身滚动正文都通过共享 `ScrollRegion` 管理；`.mf-explore-detail` 的正文
  仍保留原卡内滚动、标题和关闭，短正文保持紧凑，无溢出时不显示滑块。强制高对比沿用系统
  滚动条，减少动态效果沿用共享的无淡出过渡。
- **删除全部横滑提示。** 从 `ScrollRegion` 移除 `horizontalHint`、`hasMoreX`、提示节点和
  `.mf-scroll-hint` 样式；自动化、规则、存储、文件、媒体库和任务中心的表格提示参数一并移除。
  强制高对比下只恢复系统滚动条并隐藏自绘滑块，不再显示文字提示。
- **自动化表格横滑状态跨弹层路由保留。** 编辑弹层位于同级路由，原列表组件会重新挂载；为
  自动化任务列表和执行记录增加按当前列表上下文隔离的横向位置记忆。关闭新建／编辑弹层后
  原焦点、纵向位置和表格横向位置保持，普通字段表格行为未改变。
- **自动化弹层位置用例更新。** 旧用例依赖注入的 15 px 经典滚动条，现改为普通模式下真实可滚
  的列表；保留新建、编辑前后背景纵坐标、标题宽度、关闭与焦点断言，并校验整个开关过程页面
  占宽和 `body` 内距均为 0。关闭入口用例从真实登录完成后开始记录 API，未保存取消仍证明无
  写入且 Active 修订与定义不变。
- **探索真实登录夹具。** Explore harness 原先只提供固定测试 principal，新增与其它真实 Python
  harness 相同的临时 viewer 账号和 `AccountService`，浏览器继续走真实登录表单和会话。
- **通知卡片正文接入共享竖向滑块。** 新建、编辑、只读详情和投递详情六处
  `.mf-notification-card-scroll` 改用 `ScrollRegion`；卡内正文仍独立滚动，标题和关闭保持可见，
  短正文无溢出时不显示滑块。编辑表单的保留输入回到顶部改为滚动其父级共享视口。
- **测试更新。** `scroll-area.test.tsx` 验证首次横滑前滑块常驻、滑动后淡出、右缘仍无文案；
  Explore 长简介用例在 390×600、两种主题下验证滚前隐藏、滚动出现、停止淡出、滚到
  「在 TMDB 查看」后关闭，并核对原列表滚动位置与焦点；短作品和「关于与鸣谢」验证无溢出不显示
  滑块。任务中心用例验证 390 px 自动化任务列表进入、停下、最右三态均无提示，最右可打开并
  关闭「编辑」，强制高对比下为系统滚动条且无自绘滑块／文案。

实际执行结果（`web/`）：

- `npm run typecheck`：通过。
- `npm run build`：通过；仅既有 chunk >500 kB 警告。
- `npm run test -- run AppShell.test.tsx modal-card.test.tsx scroll-area.test.tsx
  EntryPage.test.tsx`：4 个文件、62 passed。
- Explore：`--grep "detail body really scrolls"` 1 passed（390×600、两种主题、长／短正文与
  关于卡片）。
- 任务中心：临时端口 4188（本机 4183 被既有 harness 占用，临时配置仅替换端口，已删除）
  `--grep "short menus and the automation form use the measured vertical rail"` 1 passed。
- 自动化：`--grep "opens create and edit cards|keeps the close choice|restores the default list
  position"` 3 passed。
- 通知：`npm run test:e2e -- tests/e2e/notifications.spec.ts --grep "notification entry"`：
  1440×600 与 390×600、两种主题共 2 passed；核对新建表单滚前隐藏、流动出现、停下淡出、
  关闭可达且无写入。
- `NotificationRouter.test.tsx`：10 passed；通知六处表单／详情类型检查通过。
- 改动文件 `npx eslint` 无 error；`npx prettier --check` 通过；`scripts/explore_harness.py`
  `ruff format --check`、`ruff check` 通过；`git diff --check`、治理检查通过。

剩余风险与交接：

- 完整 Web 单元、E2E、Python 及打包门禁未由 Developer 执行；B 的完整回归负责确认。
- 存储、文件、操作可读性、页面切换、深链和真实账号套件本轮未重跑；横滑提示已从这些产品的
  表格参数中删除，既有断言不依赖提示。
- 强制高对比本轮实测范围是短窗侧栏、自动化任务列表和通知新建表单；其余表格沿用同一
  `forced-colors` 规则。通知卡片本轮用 1440×600 和 390×600 的两主题覆盖创建表单，
  编辑与详情沿同一共享容器，交由 B 在验收矩阵复验。
- 未改动路由、业务分页、数据、存储或偏好协议；未推送。

## B Review Result (Round 3)

**FIX REQUIRED**。独立复核完整范围
`7e2809f275e37323b31273fd90b3b27b52d948b9..cc0e3429431eb91b9d4babcecebf22f15cb433fe`。
实现提交为 `7ce3c2ce`，后续交接只修改 `TASK.md`。使用该候选的生产构建与隔离夹具复验。

1. **两处常用横滑区仍使用旧滚动条。** 390×600 下登录后，从「系统设置 → API 令牌」签发一枚
   隔离测试令牌。列表有 528 px 可横滑，实际移动 170 px，滑动前、滑动时和停下后都使用系统滚动条，
   没有 v1.4 的细滑块。「探索 → 剧集 → 题材」也一样，实际横滑 121 px 后可以选择「科幻与奇幻」，
   筛选条仍走系统滚动条。首轮 `bb4fe2cb` 未将这两处已有滚动容器接入共享实现。
2. **关闭自动化编辑卡后，已经淡出的滑块重新常驻。** 390×600 下从「自动化」把任务表滑到最右，
   等细滑块淡出，再点「编辑 → 关闭」。表格保持在 460 px，焦点回到原编辑按钮。滑块重新显示，
   再等 1.2 秒仍可见，继续横滑后才重新淡出。`d00b1e43` 恢复了横向位置，表格重新挂载时丢失了
   已经发生过首次横滑的状态。

### 开发修正

1. 将 API 令牌表格与探索实际横滑的筛选条接入共享横向滑块。沿现有入口复查其他未接入且可实际横滑
   的区域，处理能复现的同类遗漏。复用现有系统设置的窄屏令牌用例，验证横滑到「操作」列后依然可以
   吊销测试令牌。复用探索用例，验证横滑后仍可选择原本在屏幕外的筛选项。覆盖两种主题、有溢出的
   首滑前常驻／有效横滑后淡出／再滑出现、无溢出不显示，以及强制高对比切回系统滚动条。
2. 在原自动化列表上下文内一起恢复横向位置和是否已经实际横滑。用现有任务中心浏览器用例在横滑停稳后
   再打开编辑卡，核对关闭后原焦点、横纵位置和已淡出的滑块。再真实横滑一次，核对滑块重新出现后淡出。
   另核对有效横滑后返回最左仍算已经横滑，以及全新表格上下文首次有效横滑前的常驻状态。
   两条旅程均按 v1.4 验收，无横滑文案或箭头。

生产构建、Web 类型检查、lint、格式检查、治理和完整范围差异检查通过。任务中心、存储、文件和操作可读性
31 项通过，真实账号与通知组合 27 项通过，探索长详情 1 项通过。通知新建已覆盖两个主题和 1440／390 px。
早期隔离格式检查误扫进浏览器生成的报告，项目原有忽略规则下的正式格式检查通过。
两处回归已复现，全量 Web 回归与剩余验收留待修正候选。运行日志及画面保存在
`.git/validation-evidence/cc0e3429/task60.4-b/`。

## Developer Correction Report (Round 4)

```text
Implementation checkpoint: 998a2bd4 (fix(task60.4), based on 7e2809f2)
Task Base: 7e2809f275e37323b31273fd90b3b27b52d948b9
State: READY FOR B REVIEW
Report successor: adds only this TASK.md correction report; executable inputs remain 998a2bd4.
```

修正内容：

- **API 令牌表格接入共享横向滑块。** `mf-settings-token-table-wrap` 由 `ScrollRegion` 承载，
  首滑前细滑块常驻、有效横滑后淡出，操作列仍可打开并吊销令牌；强制高对比恢复系统滚动条，
  页面不横移。
- **探索题材／原始语言筛选条接入共享横向滑块。** 两条实际 `overflow-x` 筛选条改由
  `ScrollRegion` 管理，保留原 `role="group"`、名称和读取中状态。屏幕外的「科幻与奇幻」
  横滑后仍可选择并应用，两种主题均验证首滑前常驻、滑动出现、停下淡出、再次滑动出现，
  宽屏无溢出时不显示滑块。
- **同一规则复查后接入其余实际横滑容器。** 设置／任务中心／自动化／通知分区标签条、
  任务中心「问题类型」筛选条和设置页采用情况表格也使用共享横向滑块；语义角色与名称保留在
  实际滚动视口上。`page-transition` 的设置分区探针同步改为按角色与名称定位。
- **自动化列表关闭编辑卡后保留“已经横滑”状态。** `ScrollRegion` 的横向记忆同时保存真实
  偏移和是否发生过有效横滑；同一列表上下文重挂后恢复两者，列表上下文变化时替换测量视口，
  新表格重新从首滑前常驻开始。真实任务中心用例在滑到最右并等滑块淡出后打开／关闭编辑卡，
  核对原焦点、横向位置和已淡出滑块；继续向左回零仍算已横滑，再向右横滑会重新出现并淡出。
- 更新 `scroll-area.test.tsx` 覆盖同上下文重挂恢复已淡出状态、回零后仍为已使用、
  新上下文重新常驻；更新令牌、探索和任务中心真实浏览器用例，断言实际位移、滑块三态、
  强制高对比和无横滑文案。

实际执行结果（`web/`）：

- `npm run typecheck`：通过。
- `npm run build`：通过；仅既有 chunk >500 kB 警告。
- `npm run test -- run src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx
  src/shared/ui/scroll-area.test.tsx src/features/entry/EntryPage.test.tsx`：4 个文件、63 passed。
- `scroll-area.test.tsx` 单文件：3 passed。
- Explore 临时端口 4187：`--grep "Task60.4"` 1 passed（390×600、两种主题、题材条三态、
  屏幕外筛选、宽屏无溢出、强制高对比）。
- API 令牌：临时端口 4185（`playwright.python.automation.config.ts`）
  `--grep "390px touch Settings keeps"` 1 passed（两种主题、首滑前／滑动／停下、强制高对比、
  横滑到最右后吊销测试令牌）。
- 任务中心：临时端口 4391（配置与 spec 复制件仅替换端口，运行后删除）
  `--grep "short menus and the automation form"` 1 passed（含关闭编辑卡后滑块不复位、
  向左回零、再次右滑出现并淡出）；`--grep "finished task-center page"` 1 passed。
- `page-transition.spec.ts` 全量：12 passed；`deep-link.spec.ts` 全量：15 passed。
- 既有自动化／通知／任务中心窄屏入口 3 passed。
- Web 单元全量：112 个文件、1781 passed、1 failed。失败为
  `AutomationSettingsPage.test.tsx` 的「never flashes the engine wait line」，B 在上一轮
  已记录同一失败；本轮单独复跑同一用例仍失败，未修改该断言。
- `npm run lint`、`npm run format:check`、`git diff --check`、治理检查：通过。

剩余风险与交接：

- 本轮真实浏览器逐项复核覆盖 API 令牌表格、探索题材条和自动化任务表；设置／任务中心／
  自动化／通知分区标签条、问题类型筛选条及采用情况表格沿用同一 `ScrollRegion` 实现，
  未逐项录制三态截图，交 B 全量回归与视觉矩阵确认。
- 完整 Web 单元／E2E、真实 Python 全量与打包门禁未由 Developer 执行，按工作流由 B 负责。
- 未改动路由、业务分页、数据、存储或偏好协议；未推送。

## B Review Result (Round 4)

**FIX REQUIRED**。独立复核范围为
`7e2809f275e37323b31273fd90b3b27b52d948b9..6630dd6578d54a119ec3e1e4b3d0b8ced666ec90`。
生产构建与实现提交 `998a2bd4` 相同，之后两个提交仅更新交接。

- 上一轮三处问题通过复验。窄屏「系统设置 → API 令牌」可横滑并吊销测试令牌。「探索 → 题材」横滑后
  可选「科幻与奇幻」。从「自动化」横滑后等滑块淡出，打开编辑卡再关闭，表格和焦点回原位，滑块仍
  隐藏，再滑时正常出现。任务中心短列表和探索长详情也通过。真实浏览器共 5 项通过。
- 登录后在「外观设置」选择背景，进入「存储管理」可见所选图，进入「整理规则」后从「概览」切到
  「识别类型」，工作区仍近似纯色。`e576c517`（2026-11-28）给 `.mf-rules-page` 增加了约
  93% 不透明的整页底色，盖住外壳已绘制的图片。隔离生产构建中删去这条声明后，深色雪山、
  浅色极光和无图纯色均显示正确。按用户确认在本 Task 修正，适用 Slice 60 的 RO-3 和 AC-04。
- 生产构建、类型检查、lint 和完整范围差异检查通过。Web 聚焦单元 33 通过、1 失败。失败是
  自动化引擎测试在断言等待文案之前，期待分区标签出现时引擎读取已经发出；Task Base 同一断言也失败。
  页面切换与深链合跑 26 通过、1 失败，失败在探索矮窗建立非零滚动位置的步骤。单独复跑通过，真实
  Python 下进入和退出搜索、恢复非零位置与焦点的两条旅程也通过。两项留待全量回归再核对。

独立复核日志位于 `.git/validation-evidence/6630dd65/task60.4-b/`，整理规则的生产构建对照位于
`.git/validation-evidence/ead3c18e/rules-wallpaper/`。离线稿在 1440×900 和 390×600 验证通过，
可切换规则分区、双主题图片和纯色，存储表格横滑回到原焦点与位置。全量门禁和 Slice 结果重评留待修正候选。

## Developer Correction Report (Round 5)

```text
Implementation checkpoint: 618e9876 (fix(task60.4), based on 7e2809f2)
Task Base: 7e2809f275e37323b31273fd90b3b27b52d948b9
State: READY FOR B REVIEW
Report successor: updates this TASK.md status and correction report; executable inputs remain 618e9876.
```

修正内容：

- 删除共享样式中 `.mf-rules-page` 的整页 `background: var(--theme-panel)`。页面保留原 grid 间距与
  内距，所选背景从页边和 14 px 卡片间隙透出；没有改动布局、数据、路由、偏好或业务行为。
- 标题、分类导航和内容卡继续使用现有共享承载面规则（`--theme-panel`、`--theme-edge`、圆角与
  左右内距）；「无图纯色」继续由外框场景底色绘制。规则页面的失败／状态卡样式未改。
- `rules-form-styles.test.ts` 增加结构守卫：`.mf-rules-page` 不得重新声明整页背景，标题、分类和
  内容仍声明承载面与边框。
- `configuration-settings.python.spec.ts` 增加真实浏览器用例：从真实登录和系统设置外观入口选择
  「影院深色＋雪山星空」「通透浅色＋极光蓝湾」「无图纯色」，经「存储管理 → 整理规则 → 概览 →
  识别类型」检查页面透明、场景图／纯色底可见、标题／分类／内容卡承载面完整；1440×900 与
  390×600 各留存截图，并验证刷新后仍使用同一外观。

实际执行结果（`web/`）：

- `npm run typecheck`：通过。
- `npm run build`：通过；仅既有 chunk >500 kB 警告。
- `npm run test -- run src/shared/ui/rules-form-styles.test.ts`：6 passed。
- 真实 Python 浏览器（`playwright.python.automation.config.ts`，临时端口 4185，真实 SQLite）
  `--grep "the Rules workspace shows the chosen scene"`：1 passed；覆盖 1440×900／390×600、
  三种外观、概览与识别类型、存储到规则的真实侧栏入口。
- 改动文件 `npx eslint` 无 error；`npx prettier --check` 通过（CSS 亦检查）；`git diff --check`、
  治理检查通过。
- 截图与命令记录：`.git/validation-evidence/618e9876/task60.4-dev-rules-bg/`。

剩余风险与交接：

- 完整 Web 单元／E2E、真实 Python 全量与打包门禁按工作流由 B 执行；本修正只重跑了直接受影响的
  规则样式单测、构建和新增浏览器旅程。
- 本轮未重新触发规则页的失败／状态卡，也未逐项复跑外观设置的其余 Task 60.2 旅程；这些样式和
  行为未改动，交 B 在完整回归与验收矩阵确认。
- 未改动路由、业务分页、数据、存储或偏好协议；未推送。

## B Review Result (Round 5)

**FIX REQUIRED**。独立复核
`7e2809f275e37323b31273fd90b3b27b52d948b9..73afc98d5f907dc14f8a85016683ceaa03632f7d`。
执行输入与 `618e9876` 一致，后续只改了 `TASK.md`。

1. 整理规则背景通过。在真实「外观设置」选择深色雪山、浅色极光和无图纯色，切到整理规则，
   从「概览」进入「识别类型」并刷新。1440×900 和 390×600 下，页边和卡片间露出背景，卡片
   保持原有承载面、边框和内距。真实 Python 系统设置回归 15 项通过。
2. 通知分区仍有产品阻塞。选「通透浅色＋雪山星空」，从侧栏进「通知」，当前位于 Webhook 时，
   「投递记录」只有 2.39:1，对比度低于正文所需的 4.5:1。`998a2bd4`（2026-11-29 00:23，
   UTC+8）接入横向滚动后，原直接子元素选择器丢失对分区承载面的匹配。同样的浏览器矩阵在隔离构建中
   恢复一处选择器后通过。任务中心、存储、文件和操作可读性合跑 30 项通过，此项失败。
3. 1536×1024 下，从任务中心切到媒体库，两张标题卡的左上角一致，标题文字的纵坐标分别为
   88 和 79 px，相差 9 px，超过既有 8 px 验收。真实夹具的首行仍可见，未发现额外空滚。
   标题高度差来自 `bb4fe2cb`（2026-11-28 23:08，UTC+8）新增的标题卡纵向内距。

### 开发指导

1. 在 [共享样式](web/src/shared/ui/styles.css#L14805) 将通知的分区承载面规则指向
   `ScrollRegion` 中现有的 `.mf-run-tabs`，恢复主题底色、边框和圆角。保留共享滑块。运行
   `action-readability.python.spec.ts` 的 `page-level descriptions, labels` 用例。用真实外观入口
   选择「通透浅色＋雪山星空」，走「通知 → 投递记录 → Webhook」，在桌面和 390 px 核对文字、
   选中、键盘焦点与横向滚动。文字须达到 4.5:1。
2. 同一 Task 补齐本轮涉及的探索用例。源凭据被拒后，在真实账号菜单确认原账号仍有效，再用原刷新
   按钮读取成功。对齐用例以探索工具栏和整理规则标题卡的外缘为准，保留桌面 23 px 和窄屏 14 px
   的原页面边距，同时确认搜索表单在卡片内。跨页对齐放在已有可读到两页的 Python 夹具下验证。
   当前探索测试套件因旧的 `Disconnect` 入口和旧的搜索表单外缘断言得到 24 项通过、2 项失败。
   B 用现有账号入口独立走通失败恢复，并在真实业务夹具上测得 1440、1920 和 390 px 的两卡外缘一致。
3. 保留任务中心与媒体库的标题卡四边及内距，校准这两个页面的标题文字纵向位置。用现有
   `task-center-layout.spec.ts` 复核两页标题差不超过 8 px，同时核对首行可见及 1440×900
   的短清单不空滚。用 `rules-readiness.spec.ts` 的现有登出和登录旅程校正过时的顶栏断言。
   未登录与退出后检查中文登录卡和隐藏的顶栏，登录后继续检查桌面与窄屏的账号菜单和无通知铃。

构建、Web 类型检查、lint、格式检查和完整差异检查均通过。Web E2E 296 项通过、2 项失败，
失败为上述标题高度和顶栏断言。真实账号和重置密码旅程通过。B 在隔离副本改用中文登录入口的顶栏
检查后，该用例通过。Web 单元 1783 项通过、1 项失败，仍是 Task Base 也失败的自动化引擎读取时序
断言。浏览器中快速、缓慢和失败时的引擎读取旅程均通过。记录和截图在
`.git/validation-evidence/73afc98d/task60.4-b/`。Slice 结果重评待通过 Task。

## Developer Correction Report (Round 6)

```text
Implementation checkpoint: d77f8946 (fix(task60.4), based on d2005e88 / Task Base 7e2809f2)
Task Base: 7e2809f275e37323b31273fd90b3b27b52d948b9
State: READY FOR B REVIEW
Report successor: adds only this TASK.md correction report; executable inputs remain d77f8946.
```

修正内容：

- **通知分区承载面。** 共享 `ScrollRegion` 让分区标签条成为 `.mf-scroll-frame` 的子元素，
  原 `.mf-notifications-page > .mf-run-tabs` 直系选择器不再匹配，未选中的「投递记录」直接落在
  场景图上。承载面规则改为跟随标签条本身（`.mf-scroll-frame > .mf-run-tabs`），恢复
  `--theme-panel` 底色、`--theme-edge` 边线与 `--theme-radius` 圆角；共享滑块、文字色、选中态、
  键盘焦点和横向滚动均未改动。
- **同一处回归的另一名受害者。** `.mf-automation-create-background > .mf-run-tabs` 是同一条规则里
  被同一包装破坏的直系选择器（自动化分区标签条同样丢失承载面），一并指向 `.mf-scroll-frame`
  下的实际标签条；未改动其他选择器与布局。
- **任务中心与媒体库标题卡纵向对齐。** 媒体库／文件标题卡的高度是既有的 62 px 内容盒：
  给它补 9 px 纵向内距实测会让 1440×900 的 `/resourcelib/files` 多出 14 px、`/medialib/files`
  多出 17 px 的空滚，正好违反「短页不空滚」的既有断言。因此保留该参考卡的纵向度量，让任务中心
  标题卡采用同一度量（边框 1 px + 36 px 标题行盒，左右内距仍为 14 px、四边与圆角不变），
  两页标题文字纵坐标由相差 9 px 变为 0。
- **探索用例补齐。** 「源凭据被拒」用例改为以真实账号菜单确认原账号仍有效（菜单显示 `viewer`、
  「Sign out」可用）后，再用失败卡自带的刷新按钮读取成功；不再引用已移除的 `Disconnect` 入口。
  对齐用例以外缘为准：桌面 23 px、窄屏 14 px 用 `.mf-explore-toolbar` 与 `.mf-rules-header`
  两张标题卡的外缘测量，另断言搜索表单位于该卡内（≥14 px 内距、不越出右缘），并补窄屏
  「探索 → 整理规则」的跨页对齐与截图。
- **`rules-readiness.spec.ts` 顶栏断言。** 未登录与退出后改为核对中文登录卡（「登录」标题与
  「账号」字段）与隐藏的顶栏；登录后仍核对桌面／窄屏的账号菜单、无通知铃与无横向溢出。

实际执行结果（`web/`）：

- `npm run build`：通过；仅既有 chunk >500 kB 警告。
- `npm run typecheck`：通过。
- `npm run test -- run src/shared/ui/rules-form-styles.test.ts src/shared/ui/scroll-area.test.tsx`：
  2 个文件、9 passed。
- `task-center-layout.spec.ts -g "task center has one title"`：1 passed（两页标题差 0 ≤ 8，
  首行可见、无横向溢出）。
- `rules-readiness.spec.ts -g "shared topbar"`：1 passed。
- 真实 Python 探索夹具（4187）`explore.python.spec.ts -g "provider credential rejection|Explore
  content aligns"`：2 passed（桌面 1440／1920 与窄屏 390 的卡片外缘、搜索表单在卡内、
  真实账号菜单后刷新恢复）。
- 真实 Python `action-readability.python.spec.ts -g "page-level descriptions, labels"`：1 passed
  （临时端口 4189，配置与 spec 副本运行后删除；两种外观经真实「外观设置」选择，走
  「通知 → 投递记录 → Webhook」，未选中／选中文字达 4.5:1，焦点环与无横向溢出）。
- 真实 Python `operations-task-center-visual.python.spec.ts -g "a finished task-center page keeps
  one bottom inset"`：1 passed（临时端口 4189，1440×900 无空滚、1440×800 分页可达）。
- `task-center-layout.spec.ts` + `page-transition.spec.ts` 合跑：24 passed / 1 failed。失败为
  Explore 切换用例建立滚动锚点时的既有偶发（`anchor > 0`，B 第三轮合跑同样失败并单独复跑通过）；
  单独重跑该用例 1 passed。
- 改动文件 `npx eslint` 无 error；`npx prettier --check` 通过（含 CSS）；`git diff --check`、
  治理检查通过。
- 实测数据与截图：`.git/validation-evidence/d77f8946/task60.4-dev-r6/`（标题卡坐标、承载面取样、
  双主题桌面／390 px 截图、`measurements.log`）。

剩余风险与交接：

- 本轮未重跑完整 Web 单元／E2E、真实 Python 全量与打包门禁，按工作流由 B 执行；合跑中出现的
  Explore 锚点偶发失败已在隔离复跑通过，需要对全量回归再核对一次。
- 任务中心标题卡改为与媒体库一致的 0 纵向内距（左右 14 px、四边、圆角保留）。这是在该参考卡
  不能加高（否则短页空滚）的前提下唯一能同时满足「差 ≤ 8 px」和「短页不空滚」的做法；
  若 B 认为需要恢复纵向内距，必须同时给文件／媒体库页留出 18 px 的页面余量。
- 强制高对比与减少动态效果本轮未新增实测；承载面只改了选择器指向，沿用既有 `forced-colors`
  与过渡规则。
- 未改动路由、业务分页、数据、存储、权限或偏好协议；未推送。

## B Review Result (Round 6)

**FIX REQUIRED**。独立复核
`7e2809f275e37323b31273fd90b3b27b52d948b9..4f18c3824e4570ce332466bc3b8f824ee0a3b6c1`。
实施候选为 `d77f8946`，后续只修改 `TASK.md`。

1. 任务中心仍有空滚。登录后进入「任务中心 → 已结束 → 全部任务」。1440×900 下，「已结束」
   滚轮位移是 0。「全部任务」有八条记录，最后一行和分页已完整可见，分页按钮下缘在 899 px，
   向下滚轮仍让整页移动 40 px，只露出卡片和页面的底部留白。1440×800 下同一批任务的分页
   在首屏下方，向下滚动可以看到分页。`bfb360c2`（2026-11-28 23:32，UTC+8）移除了主区原有的
   40 px 尾部，但分页下方仍有清单卡片的 16 px 内距、1 px 边框和页面的 24 px 内距。七条记录
   单跑时能装下这段留白，前面的真实新建整理旅程留下第八条记录后可复现。
2. 通知分区、任务中心与媒体库标题对齐、整理规则背景均通过。真实服务下走「通透浅色＋雪山星空
   → 通知 → 投递记录 → Webhook」，分区文字达到 4.5:1。1536×1024 两页标题满足纵向差不超过
   8 px 的验收，任务首行可见。用真实配置服务走「探索 → 整理规则」，两张卡片外缘在 1440、
   1920 和 390 px 处对齐，搜索表单在卡内。规则页三种背景和窄屏的卡片承载面通过。

### 开发指导

1. 调整任务中心页底和清单卡片内距，把视觉留白和实际需要滚动的内容分开。
   复用任务中心和新建整理的真实浏览器旅程，覆盖七条和八条记录。1440×900 下分页完整可见时滚轮位移为 0，
   1440×800 下滚轮仍可到达原本在首屏下方的分页。来回切换「已结束」「全部任务」时对齐原有
   标题、卡片和账号入口，保留卡片边框与圆角。
   [任务中心页底](web/src/shared/ui/styles.css#L7803) · [清单卡片内距](web/src/shared/ui/styles.css#L7917) ·
   [任务中心真实浏览器旅程](web/tests/e2e/operations-task-center-visual.python.spec.ts#L570)
2. 本轮新增的跨页对齐断言应放在已有真实规则配置的 Python 夹具中，等规则清单成功加载后再量
   两张卡片外缘。Explore 夹具未配置规则服务，整套运行两次，进入规则均返回 HTTP 503；孤立
   运行虽通过，也没有证明成功读取了规则。这是测试环境与断言的问题。B 在具备真实规则配置的
   夹具上确认清单读到 HTTP 200，测得 1440 和 1920 px 的卡片均距侧栏 23 px，390 px 的卡片均距
   左缘 14 px，三种宽度的搜索表单内距均为 15 px。

构建、Web 类型检查、lint、格式检查及完整差异检查均通过。Web E2E 298 项全部通过。真实系统
设置 15 项通过，任务中心等真实服务用例 30 项通过、1 项失败，失败为上述空滚。探索整套首跑
24 项通过、2 项失败，复跑 25 项通过、1 项失败，仍失败的是跨页对齐的夹具。首次探索详情返回
锚点差 2 px，单跑和整套复跑均通过。Web 单元 1783 项通过、1 项失败，仍是 Task Base 同样失败的
自动化引擎快速读取断言。Slice 终验和打包门禁留待 Task 通过后执行。运行记录、DOM 测量和
「已结束」「全部任务」滚动前后截图在 `.git/validation-evidence/4f18c382/task60.4-b/`。

## Developer Correction Report (Round 7)

```text
Implementation checkpoint: 290c15d2 (fix(task60.4), based on 3a3a2feb / Task Base 7e2809f2)
Task Base: 7e2809f275e37323b31273fd90b3b27b52d948b9
State: READY FOR B REVIEW
Report successor: adds only this TASK.md correction report; executable inputs remain 290c15d2.
```

修正内容：

- **八条任务的短页空滚。** 任务中心页底不再用 24 px 文档内距制造可滚留白；清单卡片保留 8 px
  页脚，桌面「全部任务」的数据行改为 8 px 纵向内距。1440×900 下七条记录的分页下缘为 811 px、
  八条为 867 px，文档滚动范围均为 0，滚轮不移动；1440×800 下八条记录仍有 76 px 真实范围，
  分页首屏在下方，滚到底后完整可见。页边仍由外壳背景构成，卡片边框与圆角保留；窄屏布局的
  页底内距和触控行高未改。
- **跨页对齐断言移到真实规则夹具。** `explore.python.spec.ts` 只保留探索工具栏、搜索表单和
  窄屏内容边界，不再从无规则服务的 Explore 夹具进入整理规则。
  `configuration-settings.python.spec.ts` 新增旅程：从真实侧栏进入探索与整理规则，先等
  `/api/operations/rules/inventory` 返回 200 并出现已加载的 `.mf-rules-overview`，再量两张
  卡片外缘；1440 和 1920 px 距侧栏 23 px，390 px 距左缘 14 px，搜索表单内距不小于 14 px。
  这样不再把 HTTP 503 的不可用标题卡误当已加载页面。
- **任务中心旅程改为确定覆盖七条和八条。** 测试先按原 B 复核序列量七条记录，再通过现有
  `seed-queued-task` 的当前内核准入（bounded scope，不占用 Files 夹具源）补第八条并复量；
  不再依赖前序真实创建用例留下的状态。旅程移到真实创建用例之前，避免后序新增任务改变计数。

实际执行结果（`web/`，生产构建）：

- `npm run build`：通过；仅既有 chunk >500 kB 警告。
- `npm run typecheck`：通过。
- `npm run test -- run src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx
  src/shared/ui/scroll-area.test.tsx src/features/entry/EntryPage.test.tsx`：4 个文件、
  63 passed。
- 真实 Python 临时端口 4190（4183 被既有 harness 占用；配置与 spec 复制件仅替换端口，运行后
  删除）`operations-task-center-visual.python.spec.ts`：5 passed。其中
  「a finished task-center page keeps one bottom inset without an empty scroll」包含七条与
  八条的 1440×900 滚轮零位移和 1440×800 分页可达；该用例单独运行 1 passed。
- `configuration-settings.python.spec.ts -g "Explore and Rules keep one content edge"`：1 passed
  （真实端口 4185、真实 SQLite；首次规则清单 HTTP 200）。
- `explore.python.spec.ts -g "Explore content keeps the compact edge"`：1 passed（端口 4187）。
- `task-center-layout.spec.ts -g "task center has one title"`：1 passed。
- 改动文件 `npx eslint` 无 error；`npx prettier --check`（含 CSS）通过；
  `git diff --check`、治理检查通过。
- 八条任务 1440×900、1440×800 滚到底的截图与测量记录：
  `.git/validation-evidence/290c15d2/task60.4-dev-r7/`。

剩余风险与交接：

- 「全部任务」桌面数据行的纵向内距由 10 px 收到 8 px，八条记录因此能在 1440×900 装下卡片页脚；
  其他任务中心视图和窄屏行高未变。视觉密度请 B 在实际入口复核。
- 对齐用例只在首次规则导航等待一次真实 200；1920 与 390 px 在同一已加载清单上重新布局测量，
  未为每个宽度重复发起网络读取。
- 本轮未重跑完整 Web 单元／E2E、真实 Python 全量与打包门禁，按工作流由 B 执行；未改动路由、
  业务分页、数据、存储或偏好协议，未推送。
