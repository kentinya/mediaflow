# NO ACTIVE IMPLEMENTATION TASK

Next Action: B FREEZES THE FOLLOW-UP WHEN AUTHORIZED

## Task 60.3 — B 独立复核 PASS

```text
Reviewed: a1231bb378c05c1240fdd07c9456221b40413df5..15c848a664f3d955c7d8182b57f27fb34816ea83
Task decision: PASS
```

- **原阻塞已关闭。** 在「系统设置 → 外观设置」选「通透浅色＋雪山星空」，退出后点「Forgot password?」。
  领码指引在 1440×900 和 390×600 的静止、悬停（桌面）、键盘聚焦和展开状态实测
  12.31–13.93:1，达到 4.5:1。深色最低 8.92:1。Tab 可见焦点，Enter 展开，复制得到原命令。
  短媒体库在 390×844 没有空滚，之前的 390×640 真实溢出和到达分页证据见 `c6216fa6:TASK.md`。
- **验证。** 类型、Lint、Prettier、生产构建和 `git diff --check` 通过。入口等受影响单测
  86 条通过，真实账号浏览器 16 条、设置／文件／可读性／任务中心／存储 43 条、探索 25 条、
  自动化 14 条通过。双主题桌面和窄屏的 36 个页面组合通过布局、现有同源背景和 CSP 检查。
  Python 全量 2335 条通过、7 条跳过。wheel 安装 smoke 和 Docker release security smoke 通过。
- **回归差异。** 原样 Vitest 1777 条通过、1 条失败。默认浏览器 297 条通过、1 条失败。
  引擎设置读取时机和整理规则旧顶栏断言都在 Base 复现，按实际读取和账号入口单独复验通过。
  手动整理合跑 28 条通过、2 条失败，此前候选同样复现。两条分别用新临时 SQLite 库按原断言
  复跑通过。探索与自动化的验证使用 B 的临时夹具修正，详见前一轮记录。
- **Slice 60 重评。** RO-1／AC-01 的真实建号、登录、失效回跳、重置和退出通过。RO-2／AC-02–03 的
  两种主题、本机图、恢复和失败反馈有 Task 60.2 与本候选的证据。RO-3／AC-04 的九页外观、真实
  入口可读性和短窗操作有本轮证据。下列草案是用户指定的后续修整，待激活。Slice 保持 ACTIVE。
- **证据。** `.git/validation-evidence/15c848a664f3d955c7d8182b57f27fb34816ea83/b-review/` 下有
  `entry-host-contrast.log`、`screens/`、`auth-focused.log`、`native-port-fixed.log`、
  `native-visual-matrix.log`、`native-explore-managed.log`、`automation-write-aligned.log`、
  `manual-port-fixed.log`、`manual-*-isolated.log`、`default-e2e.log`、`vitest.log`、
  `python-full.log`、`wheel-smoke.log` 和 `docker-release.log`。本地原始记录中的
  `native-mixed-port.log` 和 `manual-mixed-port.log` 对应误用现有测试站 4183 的中断运行。
  以上验收结果取自改正端口后用临时 SQLite 库重跑的批次。

## 下一次修复 Task 草案：滚动体验 v1.3、卡片边缘、按钮松手和重置密码文案

用户确认滚动条按 v1.3，并要求合并第 1 项（部分卡片看起来不完整）和第 3 项（按钮松手仍像被按住）。
另按用户要求合并忘记密码页的中文和文案精简。
草案待激活。激活时按当时的代码和 Slice 边界冻结 ID、Base 和范围。拟定难度 **High**、测试级别
**T3**，共享呈现覆盖九个主页面、入口、表格、侧栏和弹层。切页闪淡仍单独留待处理。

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

从登录页点「Forgot password?」进入重置页，标题、字段和操作都是英文。默认显示的
“Issue a one-time reset code …” 占据窄屏四行，且复述了折叠区的领码指引。见
`.git/validation-evidence/4ec0570dab4d4203f4ac639f2c510af8e2f295fc/b-review/reset-copy-review.log`。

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
6. 在 [EntryPage](web/src/features/entry/EntryPage.tsx) 删除重置页标题下的整段英文。
   「忘记密码？」入口、重置页标题、字段、操作和重置反馈用简短中文。在提交按钮旁留一句
   「重置后，其他设备也需要重新登录。」领码步骤、一次性和有效期放在
   [EntryHostHelp](web/src/features/entry/EntryScene.tsx) 的「如何获取重置码」折叠区。
   中文文案包含重置入口、重置分支的可见文字和对应无障碍名称。折叠区继续提供现有 Docker Compose
   和源码安装的可复制命令，沿用原命令与配置变量。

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
- **重置密码：** 桌面与 390×600、两种主题下，从登录页点「忘记密码？」。首屏直接显示字段、提交操作和一句会话提醒。键盘可展开「如何获取重置码」，复制内容与原命令一致。
  在临时账号上核对无效码提示指向重新领码；成功后回到登录，用新密码进入，原会话仍失效。
  保留原提交失联后先核对状态的路径，并复验当前 Task 已修复的领码入口对比度。
- **Developer：** 复用原测试和临时 Python 夹具，扩展已有 Task Center、Storage 和文件用例。
  卡片边界与鼠标／触控／键盘用例复用现有 action readability 和 page transition 入口；重置文案
  更新现有 Entry 和真实账号浏览器旅程，不另做本地化框架。
  在 `web/` 运行 `npm run typecheck`、`npm run build`、改动文件检查，
  `npm run test -- run src/shared/ui/AppShell.test.tsx src/shared/ui/modal-card.test.tsx src/features/entry/EntryPage.test.tsx`，以及：

```sh
npm run test:e2e -- --config=playwright.python.config.ts \
  tests/e2e/operations-task-center-visual.python.spec.ts \
  tests/e2e/storage-dialog.python.spec.ts tests/e2e/live-files.python.spec.ts \
  tests/e2e/action-readability.python.spec.ts
npm run test:e2e -- tests/e2e/page-transition.spec.ts tests/e2e/web-account-auth.python.spec.ts
```

- **B：** 独立复现上述旅程和九页、侧栏、入口及弹层矩阵，以实际滚动位移、布局坐标和截图验收；
  因共享外壳和弹层覆盖全 Web，完成现有全 Web 回归，另复用当前 Task 的真实 Python 相关表面，
  不另建站或流程工具。
