# Task 60.5 — 主页面首屏、指定设置分区与滚动

```text
Task ID: 60.5
Task Type: SLICE
Parent Slice: 60
Status: FIX REQUIRED
Task Base: 9cf7923b7cbc99d23460b2cf9c5366284a964051
Slice Outcomes: RO-3 / AC-04
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
Next Action: DEVELOPER FIX AND RESUBMIT
```

根据用户授权与 A 的验收决定，B 启用本修正 Task。Task 60.4 的 B 复核和原交接包见
`9cf7923b7cbc99d23460b2cf9c5366284a964051:TASK.md`。
[Slice 60 验收修正](SLICE.md#a-验收修正--fix-required) · [开发流程](docs/development-workflow.md#10-a-final-review-and-closure)

### 目标与设计基准

从侧栏依次打开九个主页面，首屏按用户确认的离线稿逐页对照。进入指定添加、编辑或配置内容入口后，
滚动行为沿用真实自动化表单的细滑块和透明轨道。视觉验收覆盖九个侧栏入口首屏和用户指定的三个系统设置分区。
从各自列表或分区的可见入口验收表单、配置内容、操作状态、自动化目录列表、长路径栏与复制／移动弹窗的滚动。
首屏离线稿 SHA-256 为 `ec573f246e99f2ed01aec04832b937588ca4e4792102eedbb7f612886ae0e4cb`。
[首屏离线稿](dist/design-previews/MediaFlow-page-layout-review.html) · [Slice 60](SLICE.md#acceptance-criteria)

补充滚动稿锁定背景的版本 SHA-256 为 `5659dfa60236c532467d2b8b53016786579db9414670f7915664114a41b8a4da`。
用户确认操作状态、自动化目录列表、长路径栏与复制／移动弹窗纳入本 Task。
[补充滚动稿](dist/design-previews/MediaFlow-page-layout-scroll-followup.html)

运行设置离线稿 SHA-256 为 `000e929c36bebcf10bf55e8b201b80d66b3204f3da3c30cae6e48e77a937d492`。
[运行设置离线稿](dist/design-previews/MediaFlow-runtime-settings-review.html)

### 九个主页面逐屏开发指导

| 侧栏首屏 | 按离线稿落地 |
| --- | --- |
| 探索 | 搜索卡即首屏顶部区域。对照卡片外缘、内边距、搜索框与搜索按钮的对齐，沿用离线稿的搜索布局。 |
| 文件 | 标题、说明及两个操作与离线稿对齐。选中资源库的路径与启用状态同区呈现，窄屏按内容换行。 |
| 媒体库 | 与文件共用标题和库摘要的视觉处理，保留媒体库自身的说明和添加入口。 |
| 存储管理 | 标题与说明同一层级，添加存储按钮归入同一标题区。 |
| 整理规则 | 对齐标题、说明和刷新按钮。规则分类与下方列表沿用现有布局。 |
| 自动化 | 以离线稿自身的标题、说明及新建按钮对照，保留任务列表选中线作为设置分区的参照。 |
| 任务中心 | 对齐标题和说明，保留原有任务检索与分页布局。短清单保持原有视口留白。 |
| 通知 | 标题下补「管理 Webhook，查看通知投递记录。」刷新和新建 Webhook 放在同一操作区。 |
| 系统设置 | 标题下补「管理系统运行参数、界面外观和 API 访问。」运行设置所在分区栏对照自动化任务列表一行，采用透明标签与选中下划线，窄屏换行。 |

1. 复用现有各页标题和按钮组件，为八个带标题的主页面复用一套标题区排布。按离线稿对齐四边卡片、
   标题和说明的起点及间距。已有标题操作统一为 40 px 高、8 px 圆角，桌面位于卡片右上，390 px
   下移到说明下方靠右排列。操作沿用离线稿对应的主次样式，长说明按可用宽度自然换行。
   探索按现有搜索工具条验收。系统设置分区直接复用自动化标签外观。
2. 文件和媒体库共用 `LibraryCardStrip`。沿用上游现有的选库与启用条件，当前库的路径与状态取正式
   数据，按离线稿整理成同一组。切库核对两者随选中库更新，长路径可读。首屏改动集中在上述呈现区域，
   验收由侧栏入口进入。保留标题操作的原有可用状态和点击去向。

### 系统设置的三个指定分区

- **运行设置。** 从「系统设置 → 运行设置」进入。在 `AutomationSettingsPanel.tsx` 移除可见的重复标题
  「系统运行设置」，表单区域保留无障碍名称。尚无已发布设置时直接显示原有首次设置提示。
  把表单下方的「部署整体采用」汇总与原「采用情况」合为一张「运行参数生效状态」卡，按离线稿顺序展示
  整理任务队列上限、执行服务（Worker）和调度器（Scheduler）。每项显示「已发布」「实际使用」和状态，
  窄屏换行。用现有 `AutomationSettingsModel` 读取状态与数值。队列上限按当前发布值检查，单列说明。
  服务状态以当前实例的报告为准。无运行实例、等待报告或生效、部分生效、覆盖值和状态不可读各有可读提示与
  对应下一步。有多个实际值时显示「各实例使用值不同」，展开可读逐项值。运行实例、历史注册和修订号按需展开，
  历史注册只用于诊断。沿用现有读回、编辑权限、三项表单和已发布／待生效的保存反馈。

- **外观设置。** 从「系统设置 → 外观设置」进入。在 `AppearancePanel.tsx` 删除重复的「外观设置」标题和
  「主题和背景会立即应用到登录入口……」那段总说明。直接展示「主题」「背景」「当前组合」，保留本地图片的
  格式与大小要求、错误反馈和恢复默认。
- **API 令牌。** 从「系统设置 → API 令牌」进入。在 `ApiTokensPanel.tsx` 删除内容区重复的「API 令牌」
  标题。上方卡片放签发表单，下方独立卡片放「已签发令牌」、刷新、列表状态和吊销入口。沿用一次性明文的
  保存提示与复制入口、签发权限、吊销确认和表格自身的窄屏横滚。指定分区都应有可读的无障碍名称。

### 指定滚动的调查与开发指导

390×560 的真实 Chromium／Python／SQLite 测试站从现有入口打开了下列表单。自动化新建的正文能滚动，
由 `ScrollRegion` 绘制滑块，移动时出现。资源库、媒体库、存储、七类规则的添加和编辑正文都有实际
纵向溢出，当前由浏览器提供滚动条。系统设置的配置 JSON 与脱敏配置包也测到了同类溢出和原生滚动条。
浅色桌面下，文件、媒体库、存储管理和任务中心的标题离卡片顶边 1 px，自动化为 10 px。原运行设置
选中项有浅紫底，自动化任务列表选中项底色透明。
同一矮窗下，文件的操作状态弹窗和记录列表都能独立滚动，自动化的「浏览目录」在打开含多项的目录后
显示原生滚动条，文件页的多级长路径挤出一条原生横向滚动条。
在独立的真实测试站从文件和媒体库勾选条目打开「复制」及「移动」，在遮罩上向上滚动 500 px，背景也向上移动。
正文回到顶端后继续向上滚，同样会带动背景。两个页面共用 `TransferDialog.tsx`，其 `ModalDialog` 使用固定遮罩和
整张卡片的原生滚动，未锁定背后的页面。

| 真实入口 | 修改位置与方法 |
| --- | --- |
| 文件 → 添加资源库／库卡菜单 → 编辑资源库 | 在 `StorageFilesPage.tsx` 的实际表单正文接入共享滚动区域。窄屏步骤导航在正文上方，宽屏仍按现有列布局。 |
| 媒体库 → 添加媒体库／库卡菜单 → 编辑媒体库 | 在 `MediaLibraryFilesPage.tsx` 的实际表单正文应用同一方式。 |
| 存储管理 → 添加存储／行上的编辑 | 在 `StorageEditDrawer.tsx` 的实际表单正文应用同一方式，覆盖两种模式及现有步骤。 |
| 整理规则 → 七个可编辑分类 → 添加／行上的编辑 | 在 `RulesObjectCard.tsx` 把共享滚动区域放到 `.mf-rules-card-scroll` 所在正文。分类规则正文内已有横向表格继续由表格自身滚动。 |
| 系统设置 → 配置工具 → 配置 JSON、脱敏配置包导出和导入输入框 | `ConfigurationPage.tsx` 的 `.mf-settings-json` 自身是滚动容器。连接共享滑块测量到 textarea 本身，保留读写、选字、键盘、调整高度与现有折行。可通过现有恢复表单看到的完整配置 JSON 输入框复用相同样式。 |
| 文件／媒体库 → 当前页面操作状态 | 在 `LibraryFileOperationsDialog.tsx` 将记录列表、页码和详情置于同一 `ScrollRegion`，将标题和底部关闭按钮放在滚动区之外。移除该弹窗记录列表的内层纵滚，在操作状态的弹窗调用中启用该布局。 |
| 自动化 → 新建／编辑自动化任务 → 选择支持子目录的来源 → 指定子目录 → 浏览目录 | 新建和编辑共用 `AutomationDefinitionFormFields.tsx`。在 `.mf-automation-create-directory-list` 的有界列表接入 `ScrollRegion`，保留目录导航和「选择当前目录」。 |
| 文件／媒体库 → 逐级进入目录 → 路径栏超宽 | 在共享 `FilesBreadcrumbs` 接入横向滑块，保留当前目录自动露出和点击面包屑返回。自动定位不计作首次有效横滑。 |
| 文件／媒体库 → 勾选条目 → 底部选择栏 → 复制／移动 | 在共享 `TransferDialog.tsx` 把目标和进度内容放进同一个可滚动正文，固定标题和底部操作区。复用 `modal-card.tsx` 的背景滚动锁定和滚动条占位处理，在同一弹窗显示进度时继续锁定。滚动到正文边缘后把手势留在弹窗，关闭时恢复页面滚动和触发按钮焦点。 |

3. 参考 `AutomationCreateDialog.tsx`、`AutomationEditDialog.tsx` 与 `shared/ui/scroll-area.tsx`。
   卡片标题、底部操作栏保持在正文滚动区域外。让现有网格或列布局把剩余高度交给内层正文，使其成为唯一
   的纵向滚动区域。共享滑块覆盖该滚动区域，正文宽度不随滑块显隐变化。配置 textarea 保持原控件，
   让实测溢出与偏移驱动同一滑块，覆盖读取、输入、重新排版及浏览器调整高度。
4. 竖向有溢出时，静止隐藏，移动时短暂显示，停下淡出。确有横向溢出才显示横向滑块，初次有效横滑前
   细滑块常驻，轨道透明，首次横滑后停下淡出，再滑动短暂出现。没有溢出时无滑块。继续使用现有原生
   滚轮、触控和键盘行为，以及共享组件的高对比模式。长路径栏不加「横滑查看操作」提示。
   滚动修正覆盖本表列出的区域。

### 验收与测试

- **AC1 首屏。** 从侧栏逐个进入九页，在 1440×900 和 390 px 下对照离线稿，检查浅色和深色的标题级别、
  说明、按钮尺寸与位置、分区选中线和卡片边界。文件与媒体库各切换一次选中库，核对路径和状态。
  任务中心从「已结束」切到「全部任务」再返回，检查卡片宽度与内容边缘稳定，短清单无空白滚动。
  同一组尺寸和主题下，从系统设置分区栏打开「外观设置」和「API 令牌」。核对重复标题与外观总说明已移除，
  签发表单和已签发列表独立成卡。用键盘进入两个分区，核对实际控件名称和焦点顺序。
  切到「运行设置」，核对顶部直接显示三个字段，无重复标题。对照运行设置离线稿核对卡片、三行信息的顺序、
  状态与下一步，390 px 下内容自然换行。用键盘展开运行实例和诊断，确认发布、实际值、覆盖来源和历史身份均可读。
- **AC2 滚动。** 从真实入口打开上述添加、编辑和配置控件，在常规高度和 390×560 下分别覆盖内容放得下
  和确有溢出两类。先看初始状态，再滚动到底、停下、反向滚动。核对滑块、正文实际偏移、固定操作键和
  背景位置。用触控、桌面滚轮和键盘覆盖代表性的正文。分类规则的宽表实测一次有效横滑与停留状态。
  在文件和媒体库各打开「当前页面操作状态」，用多条记录打开详情并翻页，核对正文只有一条竖向滚动区域、
  标题与关闭按钮位置固定。用 Escape 关闭，核对焦点返回入口。自动化新建与编辑各从「浏览目录」打开短列表
  和长列表，核对滑块显隐后选择当前目录，确认选择回填来源范围。文件和媒体库分别从短路径进入多级长路径，
  核对当前目录自动露出时细滑块仍常驻，实际横滑后停下淡出，再滑时重现。点击祖先目录返回，核对短路径
  无滑块、长路径滑动时无提示或布局位移。
  在文件和媒体库先滚动列表，勾选条目，再分别打开「复制」和「移动」。在遮罩上滚动，在正文上、下边缘继续滚动，
  核对背景位置和宽度不变。在正文内滚到目标目录和冲突选项，核对标题、取消和操作按钮位置固定。用「取消」或
  Escape 返回，核对选中项、焦点和原滚动位置，随后滚动确认列表恢复。未提交时确认没有传输请求。真实窄屏用触控
  复验正文和遮罩，桌面用滚轮，键盘可滚动已聚焦的正文。
- **AC3 原操作。** 从「文件 → 库卡菜单 → 编辑资源库」滚到表单后段并返回原步骤。取消后回到触发入口，
  在编辑发生变化的规则表单复验已有继续编辑或放弃修改选择。系统设置在读取 JSON 后选字、复制，再到
  导入框输入长内容，用键盘移动光标和滚动，确认保留输入且浏览滚动、切换步骤、取消均没有业务提交。
  通过既有设置用例复验主题切换即时生效，以及签发令牌后的明文提示、刷新列表和确认吊销。
  在真实运行设置中查看无运行实例时的提示。按既有旅程启动服务、修改执行服务间隔并保存，先核对已发布的值，
  再等当前实例读回，核对实际使用值和已生效状态。展开查看替换实例与旧实例的历史。用现有组件用例核对单个覆盖、
  部分生效和读回失败。打开状态卡和展开详情只读取数据。
  用既有测试数据选择目标库与目录，复验传输确认、进度、冲突或失败提示及本库「当前页面操作状态」的读回。
  确认同一弹窗从目标选择进入进度时，背景仍停在原位。
  原有加载、校验、保存与恢复由直接受影响的既有测试复验。

**Developer** 在 `web/` 运行 `npm run typecheck`、`npm run build`，并运行下列针对性检查。

```sh
npm run test -- run src/shared/ui/scroll-area.test.tsx src/shared/ui/files-path.test.tsx src/shared/ui/modal-card.test.tsx src/features/library/LibraryFileOperationsDialog.test.tsx src/features/library/MediaLibraryTransfers.test.tsx src/features/operations/AutomationCreateDialog.test.tsx src/features/operations/AutomationSettingsPage.test.tsx src/features/library/StorageFilesPage.test.tsx src/features/library/MediaLibraryFilesPage.test.tsx src/features/storage/StorageManagementPage.test.tsx src/features/rules/RulesWorkspacePage.test.tsx src/features/configuration/ConfigurationPage.test.tsx src/features/appearance/AppearancePanel.test.tsx
npm run test:e2e -- tests/e2e/library-files.spec.ts tests/e2e/medialib-config.spec.ts tests/e2e/medialib-transfers.spec.ts tests/e2e/storage-management.spec.ts tests/e2e/rules-readiness.spec.ts tests/e2e/configuration-settings.spec.ts tests/e2e/automation.spec.ts
```

**B** 独立审查完整 Task Base..候选。用候选生产构建和独立的真实 Python／SQLite 测试实例逐屏验收
AC1–AC3。在独立测试环境运行既有真实套件，覆盖已验收的自动化基准、存储卡、库表单、设置与任务中心。
在现有文件操作和自动化浏览器旅程中核对补充滚动稿的四处实测行为。文件操作使用其专用的真实 Python 测试配置。
运行设置用专用自动化配置验证发布、实际使用和历史，两个使用 4185 的专用配置依次运行。

```sh
npm run lint
npm run format:check
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/automation-create-dialog.python.spec.ts tests/e2e/storage-dialog.python.spec.ts tests/e2e/configuration-settings.python.spec.ts tests/e2e/operations-task-center-visual.python.spec.ts
npm run test:e2e -- --config=playwright.direct-files.python.config.ts tests/e2e/direct-files.python.spec.ts
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-settings.python.spec.ts --grep 'system runtime settings render|a live resident consumer|a graceful resident restart|a checked Save'
```

复核遵循 T3 分工及当前 Slice 的最终门禁。开发轮次与复核轮次分别预留测试时间，按用户要求少于当轮总时间
的一半，轮内未完成的门禁继续保留为待验收。[开发流程](docs/development-workflow.md#6-test-levels)

### B 复核 — FIX REQUIRED

审查范围为 `9cf7923b7cbc99d23460b2cf9c5366284a964051..dbccc7f7b7878fa5a771cf2ae49af2b05bd7e4ba`。
候选生产构建由独立 Python／SQLite 测试实例提供。以下三项留在 Task 60.5 返修。

1. **AC1 首屏标题区。** 从侧栏看完自动化，再打开文件、媒体库、存储管理或任务中心，标题贴住卡片上沿。
   实测四页标题离上沿 1 px，自动化和离线稿为 10 px。390 px 时，文件、媒体库与存储管理的标题操作
   离卡片底边也只有 1 px，离线稿为 10 px。修正 `.mf-files-page .mf-files-header` 和任务中心
   `.mf-operations-inventory > .mf-dashboard-head` 的旧纵向间距，让新 `PageHeader` 负责间距。
   用浅色和深色在 1440×900、390 px 重验四页与自动化，复验任务中心「已结束 → 全部任务 → 已结束」的宽度与短列表滚动。
2. **AC1 文件和媒体库的选中库摘要。** 从侧栏进入两页并切库，路径随选中库更新，但首屏仍先出现单独的
   「已启用」徽章，再显示「路径: …」。定稿先显示「路径」与实际值，再显示「状态」与状态值，两组在同一张摘要中。
   在共享 `LibraryCardStrip` 渲染这两组标签和值，沿用当前可浏览库的来源。通过真实切库验证摘要跟随选中库，
   并在 390 px 核对两组自然换行和路径可读。
3. **AC1、AC3 运行设置的下一步。** 在未启动执行服务和调度器的实例上，从侧栏打开「系统设置 → 运行设置」。
   两行中文启动提示后又显示英文，例如 `no worker process has registered; start it so it registers and adopts the published value`。
   `RuntimeService` 将已有的接口 `nextAction` 拼接到新提示中，实例展开也直接输出接口动作文本。
   按运行设置定稿，用已有的采用状态、当前实例和覆盖来源给出一句对应的中文下一步。分别核对默认状态卡和实例展开，
   保留发布值、实际使用值及折叠的诊断事实。补运行设置现有测试对无运行实例提示和展开指导的断言，并复跑保存、真实服务采用和历史用例。

本轮已通过治理、空白差异、前端类型、构建、lint 和格式检查。真实运行设置 4 项用例通过，覆盖发布与生效区分、保存、
常驻服务采用与替换后的历史。文件和媒体库跨存储移动、重新打开操作状态 4 项用例通过。390×560 下实测两个页面的
复制与移动弹窗，正文可滚，遮罩和正文顶端滚动时背景位置及宽度稳定，Escape 恢复焦点和选中项，取消前无写请求。
本轮浏览器截图和日志位于本地 `.git/validation-evidence/dbccc7f7/task60.5-b/`。

完整的表单与配置编辑滚动、长路径首次横滑、自动化目录列表、触控和键盘、任务中心切换及其余 T3 门禁，
待返修候选继续按 AC1–AC3 复核。

### B 复核 2026-11-29 — FIX REQUIRED

审查范围为 `9cf7923b7cbc99d23460b2cf9c5366284a964051..5adac47c402a2cfdcc4d379f255dfb3828147226`。
上轮三项通过复验。桌面和窄屏的标题区内边距已对齐，两页切库会更新分组后的路径与状态，运行设置在无运行实例时
仅显示相应的中文启动提示。任务中心「已结束 → 全部任务 → 已结束」的短清单未出现多余滚动。

**AC2 复制和移动弹窗的键盘操作。** 在 390×560 窗口从文件或媒体库勾选文件，滚到列表底部并用 Enter 打开
「复制」或「移动」。沿弹窗按 Tab 到底部确认按钮，再继续 Tab，焦点跳到背后的页面并把列表带回顶部。
按 Escape 关闭后选中项仍保留，焦点回到原按钮，但该按钮已在视口之外。两页的复制和移动均复现。
共享 `ModalDialog` 接入了滚轮用的 `useBodyScrollLock`，仍缺少共享弹窗已有的键盘焦点循环。
在共用弹窗中接入 `modal-card.tsx` 的焦点管理，保留正文键盘滚动和忙碌状态的关闭规则。
从两页底部选择栏复验 Tab、Shift+Tab、Page Down 和 Escape，覆盖弹窗首末控制、背景原位置和关闭后可见的原按钮。
复验选择目标进入进度时仍使用同一焦点范围，并运行现有文件操作状态和传输用例。

前端类型、构建、lint 和格式检查通过。受影响组件 319 项通过，真实运行设置 4 项通过。真实自动化／设置／任务中心／
存储综合套件 42 通过、2 失败。单跑的任务中心及自动化滚动视觉用例 3 项通过，综合套件的失败截图显示自动化清单
为空，待 B 补综合套件的数据初始化验据。真实文件操作套件 26 通过、2 失败。自动化创建用例多计登录 POST，及
两条非 localhost 删除用例的请求回放收到 403，均在 Task Base 用相同配置复现。日志与截图在本地
`.git/validation-evidence/5adac47c/task60.5-b/`。代表性表单、配置 JSON、新建自动化目录和两页长路径已实测，
返修后补齐复制／移动进度、操作状态和剩余 AC2／AC3 交互验收。

### B 复核 2026-11-29 — 传输进度焦点仍需修正

审查范围为 `9cf7923b7cbc99d23460b2cf9c5366284a964051..0704931f98442f9c3ffadd351b68b302234dd2a7`。
在真实 Python／SQLite 测试站的 390×560 窗口，从文件和媒体库底部选择栏打开复制、移动弹窗，共四条旅程。
选择目标阶段的 Tab、Shift+Tab 循环、Page Down 正文滚动和 Escape 返回验收通过。列表保持原位置和宽度，
选中项保留，焦点回到视口内的触发按钮，传输提交次数为零。

**AC2、AC3 从选择目标进入传输进度。** 在文件页勾选六个测试文件，从列表底部打开「复制」，选择目标库，
再在确认按钮上按 Enter。进度出现时焦点落到页面文档，六个文件完成后仍停在那里。正文还有 282 px 可滚，
直接按 Page Down 位移为 0，按两次 Tab 找回弹窗正文后同一按键滚动了 251 px。背景列表位置保持稳定。
文件和媒体库的移动进度也复现入队后焦点落到页面文档。上一候选 `5adac47c` 的对照运行中，焦点留在进度弹窗内。

在 `TransferDialog.tsx` 的目标选择转进度时，明确把焦点交给正在显示的进度正文。保留 `FileCommandDialogs.tsx`
中已通过复验的 Tab 循环、背景锁定和 Escape 忙碌规则。继续用两页的复制和移动验证提交后的实际焦点，
覆盖六项复制的可滚结果、Page Down 和关闭后的列表位置。现有进度组件用例先主动移开焦点再按 Tab，
补验实际提交到进度的焦点交接，再在现有真实文件操作浏览器旅程复验。

构建、类型、lint、格式和治理检查通过，受影响组件 320 项通过。真实文件操作套件 26 项通过，
包括两页的跨存储移动及操作状态读回。两条非 localhost 删除用例再次失败，同一失败已在 Task Base 复现。
原始日志及六项复制结果的前后截图在本地 `.git/validation-evidence/0704931f/task60.5-b/`。
本轮判定仍为 FIX REQUIRED，修正后继续完成其余 AC2／AC3 与综合套件验收。
