# Task 66.2 — 自动化表单与来源目录

承接 [Slice 66](SLICE.md) Outcome 2 的表单内使用体验和 AC-01／AC-02 的对应读取验收。
Task 66.1 已通过，原验收记录见 `2c45b4af:TASK.md`。
用户已授权激活 Task 66.2，由 Developer 实施后交独立 B 评审。
适用 `V2-AUTO-013/014`、`V2-UX-004/012`、`REQ-SCHED-004`。

```text
Task ID: 66.2
Task Type: SLICE
Parent Slice: 66
Status: READY FOR B REVIEW
Task Base: 2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
```

## 目标

管理员从「自动化」新建、编辑或复制任务，在同一套表单中设置来源和运行频率。
可以浏览并选中资源库内的目录，也可以手填合法相对路径。浏览失败或超时后，关闭目录卡即可回到原表单，继续输入或从原入口重开。
切换执行频率后，在原位核对服务端计算的首个下次运行时间。

三个入口已经复用 `AutomationDefinitionFormFields`。`AutomationSourceDirectoryCard` 仍使用旧的按钮旁等待提示和独立读取失败卡，
需与固定稿的目录开卡和表单布局对齐。计划预览已经由服务端计算，本 Task 沿用该读取。
[产品旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed) · [架构](docs/architecture.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)

## 开发指导

1. 在共享 `AutomationDefinitionFormFields` 内对照固定稿 `#preview` 校准新建、编辑、复制的字段分组、标题、说明、控件尺寸及页脚布局。
   复用既有表单模型和校验。保留间隔及单位、每日／每周、高级 Cron／时区、处理上限、启用选择及已保存值的精度。
   复制继续从停用候选开始，启停仍通过现有保存入口生效。
2. 从「指定子目录 → 浏览目录」复用 `AutomationSourceDirectoryCard` 与已有 `GET /api/resource-libraries/{id}/files` 的限域分页。
   参照稿中实际画面接入共享 0.5／2／8 秒开卡机制。快读直接打开，慢读在同一张目录卡内从加载过渡到目录内容。
   明确失败和超时各自显示，关闭回父表单。目录卡关闭后恢复原入口焦点；选根目录后回到仍可操作的「来源范围」。
   选子目录回填相对路径，切换资源库清除旧路径。验证深目录、返回上层、分页和不可遍历条目，列表由当前库和路径的真实结果驱动。
3. 切换频率时让选择器、预留预览行和其余字段保持位置。继续使用现有 `schedule-preview` 读取首个下次运行时间，切换启用沿用已显示的预览。
   正常动效按稿，减动效直接交接。父表单沿用独立退出确认，维持草稿、滚动和原开卡入口。
   三类保存、移除、运行一次的提交反馈及原请求核对按后续 Task 处理。

## 验收

- 从正式登录和侧栏进入，分别走新建、已保存任务编辑、可编辑的停用副本。两种主题、桌面、390×520 和 1482×460 对照固定稿。
  逐字核对可见字段、占位、说明、单位和时间格式，验证键盘到达末项及关闭回焦。
- 从一份已输入的表单选子目录、回到根目录、取消浏览、切换资源库并手填路径。快读、慢读、明确失败、迟到和超时各走到关闭重开或继续编辑。
  核对父表单原输入与阅读位置，目录操作及计划预览的配置发布、Task 准入和媒体变更计数为零。
- 在同一表单切换四类频率，核对字段与首个预览的真实结果。切换启用时预览行位置和请求数保持稳定。
  覆盖合法的分数间隔与高级 Cron、无效输入、目录读取失败、未保存提示中的继续编辑和放弃。

## 测试

**Developer — 直接受影响**

- 根目录运行 `python3 scripts/check_governance.py`、`git diff --check`。在 `web/` 运行 `npm run typecheck`、`npm run build`，并检查改动文件的 ESLint 与 Prettier。
- 在 `web/` 运行 `npm run test -- run src/features/operations/automation-create-form.test.ts src/features/operations/AutomationCreateDialog.test.tsx src/features/operations/AutomationLifecyclePage.test.tsx src/features/operations/AutomationListCopy.test.tsx src/shared/ui/card-opening.test.ts`。
- 扩充现有目录浏览旅程并标为 `[Task66.2]`，按新画面更新旧的按钮旁提示断言，保留目录、权限、回焦和零写入断言。在 `web/` 运行
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-create-dialog.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.2|confined directory|whole-library scope|changes execution frequency|fits narrow screens'`。

**B — 独立验收**

- 在候选上复跑上述定向 Vitest、构建和真实浏览器旅程。从真实资源库目录和服务端预览对账，控制既有读取边界的失败、迟到和超时。
- 另跑 `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'separate durable commands|protects unsaved input|a later authority read'`，核对已接受的写入入口、保存值与退出行为。按候选 SHA 和固定稿摘要保留三类视口、两种主题和关键连续帧。


## Developer 交接 — READY FOR B REVIEW（表单内来源目录）

- 源码候选 `444fa6dd5b42c2498fc6df63f274ce1cbe5a8a8a`，Task Base 仍为
  `2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb`。未改写历史、未推送。
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **同一张目录卡。** `浏览目录` 复用共享 `useAutomationQueryOpening` 与 `CardOpeningSurface`：
  0.5 秒内读完直接打开完整目录，慢读先显示同一张紧凑「加载中」卡并至少保留 2 秒再交接；
  读取失败显示「加载失败」，8 秒无结果显示「加载超时」。关闭回父表单，原入口获焦。
  旧的按钮旁「读取中…」提示和独立 `ReadFailureCard` 已无消费者，连同样式移除。
- **目录与回填。** 保留既有 `GET /api/resource-libraries/{id}/files`、限域游标分页和真实目录内容。
  深目录、面包屑返回、加载更多、不可遍历项、取消浏览和手填路径沿用原读取。
  选择子目录回填相对路径；选择资源库根目录收卡后「来源范围」获焦并保持可操作；
  切换资源库继续清除旧路径。目录读取关闭后不再复用超时／迟到结果。
- **表单与频率。** 三个入口继续共用 `AutomationDefinitionFormFields`。字段分组、说明、单位和页脚
  已与固定稿目标代码一致，未改表单模型、校验或保存入口；间隔精度、每日／每周、Cron／时区、
  处理上限和复制停用候选保持不变。频率切换继续原位过渡，预览仍由现有 `schedule-preview` 计算，
  启用切换不重发预览。预览和目录操作不发布配置、不创建 Task、不修改媒体。

### 实际结果（Developer）

- `python3 scripts/check_governance.py` → **PASS**；`git diff --check` → 通过。
- `web/`：`npm run typecheck`、`npm run build`、改动文件 ESLint、Prettier → 通过。
- Vitest 指定 5 个文件 → **5 文件、66/66 通过**，墙钟 20.4 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-create-dialog.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.2|confined directory|whole-library scope|changes execution frequency|fits narrow screens'`
  → **7/7 通过**，墙钟 12.3 秒。覆盖快读、慢读 0.5／2 秒、明确失败、8 秒超时、迟到丢弃、
  目录深进与返回、真实 API 游标分页、根目录回焦、取消、编辑／复制入口和零写入。
- 本轮测试墙钟合计约 2 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- T4 全量 Python／Web、打包、安全门禁、完整浏览器矩阵和 Slice Final 验证仍由 B 在候选上执行。
- 分页旅程通过生产 API 的 `limit=1` 使用真实目录和真实游标验证；默认 50 条边界及更大分页夹具由 B 复核。
- Developer 未另存两种主题、三类视口和关键连续帧截图；固定稿逐帧／逐字对照由 B 按 Task 验收。

## B 复核 · 2026-12-11

**FIX REQUIRED。** 完整审查 `2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb..3486f8fad3ee7a8eeb211cc7bc589443dca31437`。
可执行候选 `444fa6dd5b42c2498fc6df63f274ce1cbe5a8a8a`，后继提交仅补交接文档。

从正式登录和侧栏进入「自动化 → 新建自动化任务 → 指定子目录 → 浏览目录」，在 1482×460 的 Chromium 中用真实 Python API 和隔离 SQLite 验证。

1. **P1 · 慢读卡和展开偏离固定稿（AC-01／02）。** 加载卡的标题、右上角关闭按钮、底色和页脚按钮与稿中不同。真实目录回来后，同一外框从 194 px 直接跳到 380 px，标题和页脚在第一帧就完全显示。稿中的外框逐帧展开，标题、正文和页脚同步淡入。正式页面取消后回到原表单，输入和浏览入口焦点都保留。
2. **P1 · 关闭时到达的目录结果仍会展开（Outcome 2）。** 在「加载中」点「关闭」，同一次真实目录读回恰好在退场期间到达时，目录卡在消失前展开，页脚短暂换成「取消／选择资源库根目录」。收卡后原输入和焦点都保留。

### 返工开发指导

1. 对照固定稿 `#preview` 校准目录专用的紧凑卡外观。`AutomationSourceDirectoryCard` 在紧凑态和展开态共用同一个正文容器及 `CardOpeningSurface` 实例。保留共享开卡已测量的紧凑尺寸，让它驱动展开，并让题头、正文和页脚同步交接。沿用共享动效及减动效处理。
2. 用共享开卡和弹卡退出机制，在点击关闭或按 Escape 时结束本次开卡，让当前画面退场。随后从原入口重开，读取当前目录。
3. 扩充现有 `[Task66.2]` 浏览器用例。使用同一个真实目录 GET 验证慢读成功展开，以及在收卡时放行结果。核对展开帧、退场期间的画面和回焦，再运行本 Task 的直接受影响检查。

治理、候选区间 `git diff --check` 和生产 Web 构建通过。真实目录读取、取消回焦及上述两处差异均已实测。固定稿的 iframe 取消回焦断言未通过，动效差异使用两边已取得的帧记录判定。其余定向回归和视口矩阵待修后执行。本轮测试用时低于复核用时的一半。截图和帧记录在 `.git/validation-evidence/444fa6dd5b42c2498fc6df63f274ce1cbe5a8a8a/task66.2-b/`。

Slice 进度沿用 Task 66.1 对 Outcome 1 和五类开卡入口的验收。Outcome 2 的表单内目录待本 Task 修正。Outcome 3 保存、Outcome 4 移除与运行一次、Outcome 5 提交反馈与恢复仍待后续交付。


## Developer 修正 — READY FOR B REVIEW（目录卡外观与退场）

- 源码候选 `f7f9183b6448f3984aa2b9bac0d9068b178a4b35`，修复区间
  `444fa6dd5b42c2498fc6df63f274ce1cbe5a8a8a..f7f9183b6448f3984aa2b9bac0d9068b178a4b35`，
  Task Base 仍为 `2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **紧凑卡按稿。** 目录专用紧凑态使用 424×194、`theme-pop` 底色、18/26/14 渐变题头、
  35×35 方形关闭按钮、8/26 页脚和 77×36 主按钮；不再套用通用详情卡的头部与页脚。
- **同一正文容器展开。** 紧凑态和展开态始终渲染同一个 `ScrollRegion` 与 `CardOpeningSurface`
  实例，紧凑尺寸由共享开卡测量并驱动外框展开。展开时题头、正文、页脚同步淡入，
  减动效直接交接。1482×460 实际帧采样为高度 194→224→253→279→302…，
  三块透明度 0→0.188→0.366→0.522…，不再首帧跳到终态。
- **收卡冻结当前画面。** `useAutomationQueryOpening` 暴露共享开卡取消；点击关闭、Escape
  或取消浏览时先结束本次开卡再走弹卡退场。退场期间放行的真实目录结果不再展开目录或替换页脚。
- **回归覆盖。** 新增 `[Task66.2]` 慢读成功展开与收卡放行用例，使用真实目录 GET、真实帧采样和
  `page.clock` 控制退场窗口；原失败、超时、分页、根目录回焦、编辑／复制和零写入断言保留。

### 实际结果（Developer）

- `python3 scripts/check_governance.py` → **PASS**；`git diff --check` → 通过。
- `web/`：`npm run typecheck`、`npm run build`、改动文件 ESLint、Prettier → 通过。
- Vitest 指定 6 个文件 → **6 文件、73/73 通过**，墙钟 20.9 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-create-dialog.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.2|confined directory|whole-library scope|changes execution frequency|fits narrow screens'`
  → **8/8 通过**，墙钟 17.0 秒。
- 本轮测试墙钟约 1 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- 两种主题、三类视口的最终逐字／逐帧截图仍由 B 在候选上对照固定稿保存。
- 默认 50 条分页边界继续由 B 用更大夹具复核；T4 全量、打包、安全门禁和 Slice Final 待 B 执行。

## B 复核 · 2026-12-12

**FIX REQUIRED。** 独立审查 `2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb..4dc2299f2440f9cc953fae399a7fc389273e31fd`。
可执行候选 `f7f9183b6448f3984aa2b9bac0d9068b178a4b35`，后继提交只补交接文档。

从管理员登录及侧栏进入「自动化 → 新建自动化任务 → 指定子目录 → 浏览目录」，在真实 Python API、隔离 SQLite 和 Chromium 上复验。原来的尺寸跳变已消失。让真实 GET 在关闭后的退场期间返回，目录卡保持「关闭」至退场结束。原草稿和焦点恢复，再点「浏览目录」能正常打开。

**P1 · 目录开卡与固定稿的交接和窄窗布局仍有差异（AC-01／02）。** 慢读成功时，加载环在展开首帧从可见变为透明，正文比标题和页脚晚显。展开约 50 ms 时，正文的实际透明度约为 0.27，标题、页脚约为 0.52。固定稿三处均约为 0.52，加载环同期逐步淡出。390×520 下，紧凑卡仍用桌面标题字号、左右留白和圆角，截图中题头和关闭按钮的位置与稿中不同。

### 返工开发指导

1. 沿用 `CardOpeningSurface` 的正文淡入。目录卡再给题头和页脚接入同一节奏，去掉包住正文和加载环的重复淡入。加载环留在紧凑卡原来的位置，由共享开卡控制它的淡出。
2. 按固定稿 `#preview` 补齐 390×520 的紧凑态样式，核对题头、右上角和页脚的关闭按钮、分隔线及圆角。
3. 在现有 `[Task66.2]` 用例里，从真实目录 GET 放行后的首帧核对加载环和实际正文，覆盖正文只淡入一次和题头／页脚同步。保留慢读超过两秒后再关闭并放行响应的旅程，核对退场、回焦和重开。

治理、完整区间 `git diff --check` 和生产 Web 构建通过。首轮对照在复用固定稿窄窗时未取到加载态，重新打开固定稿后取得同屏截图。两种主题与三类视口的完整矩阵及其余定向回归待修后执行。本轮测试用时低于复核用时的一半。证据见 `.git/validation-evidence/f7f9183b6448f3984aa2b9bac0d9068b178a4b35/task66.2-b/`。

Outcome 1 和 Outcome 2 的五类开卡入口沿用 66.1 的验收。Outcome 2 的表单内目录仍在本 Task。Outcome 3 保存、Outcome 4 移除和运行一次、Outcome 5 提交反馈与恢复待后续交付。


## Developer 修正 — READY FOR B REVIEW（目录卡交接与窄窗）

- 源码候选 `485b39d8974342090b738b058bd7bfc16fbb444c`，修复区间
  `f7f9183b6448f3984aa2b9bac0d9068b178a4b35..485b39d8974342090b738b058bd7bfc16fbb444c`，
  Task Base 仍为 `2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **正文只淡入一次。** 删除目录卡正文容器上的重复淡入；正文继续由 `CardOpeningSurface`
  的 `mf-card-opening-content` 淡入，题头与页脚使用同一 240 ms 节奏。加载环不再被正文容器
  的透明度先清零，首帧保持可见并随共享开卡逐步淡出。
- **窄窗紧凑态。** 680 px 以下沿用固定稿：紧凑卡圆角 13 px、题头 `12px 14px 10px`、
  标题 19 px、页脚左右 14 px。390×520 实测紧凑卡 358×194，题头内边距 14 px，
  右上角 35×35 关闭按钮和页脚关闭按钮保持独立可点。
- **回归覆盖。** `[Task66.2]` 慢读成功用例从真实目录 GET 放行后的连续帧核对加载环首帧
  约 1、随后下降，正文与题头／页脚在同一帧的透明度差小于 0.08；390×520 用例核对
  紧凑卡尺寸、圆角、标题字号与题头／页脚内边距。慢读超时后退场放行、回焦与重开断言保留。

### 实际结果（Developer）

- `python3 scripts/check_governance.py` → **PASS**；`git diff --check` → 通过。
- `web/`：`npm run typecheck`、`npm run build`、改动文件 ESLint、Prettier → 通过。
- Vitest 指定 6 个文件 → **6 文件、73/73 通过**，墙钟 20.7 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-create-dialog.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.2|confined directory|whole-library scope|changes execution frequency|fits narrow screens'`
  → **8/8 通过**，墙钟 16.7 秒。
- 本轮测试墙钟约 1 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- 两种主题、桌面与桌面矮窗的最终逐字／逐帧截图仍由 B 在候选上对照固定稿保存。
- 默认 50 条分页边界、T4 全量、打包、安全门禁和 Slice Final 待 B 执行。

## B 复核 · 2026-12-12（目录卡第三轮）

**FIX REQUIRED。** 完整审查 `2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb..ec85db0d04853821a7b5faf1424a79e8ae18572b`。可执行候选 `485b39d8974342090b738b058bd7bfc16fbb444c`，后继提交仅补交接文档。

**P1 · 加载环在交接首帧跳位（AC-01／02）。** 管理员从侧栏进入「自动化 → 新建自动化任务 → 指定子目录 → 浏览目录」。慢读返回时标题、正文和页脚已同步淡入，加载环也从完整可见开始淡出；但它随展开后的题头和正文重新定位。在 390×520 的深浅两种主题，卡片仍为 194 px 高时，加载环已从距卡顶 68 px 跳到 89 px。1482×460 的深色实测也从 73 px 跳到 84 px。固定稿在原来的加载区域开始淡出。窄窗的标题字号、内边距和圆角已修正。关闭回原表单、保留草稿及焦点通过。

### 返工开发指导

1. 复用共享 `CardOpeningSurface` 已有的加载区域定位机制，让目录卡的加载环在展开首帧从实际测得的紧凑态位置开始淡出，脱离展开后的标题和正文布局。沿用已通过的正文、标题及页脚淡入、减动效和退场取消。
2. 在现有 `[Task66.2]` 真实目录用例里比较最后一个紧凑帧与首个展开帧的加载环位置，覆盖 390×520 和 1482×460。保留现有时序、透明度和回焦断言。

治理、完整区间差异检查、生产构建通过；定向 Vitest 73/73、真实 Python／SQLite／Chromium 11/11。视觉矩阵首轮的窄窗登录后导航定位超时，改为从可见侧栏导航后调整到窄窗，两种主题均补取截图和帧记录。证据见 `.git/validation-evidence/485b39d8974342090b738b058bd7bfc16fbb444c/task66.2-b/` 的 `native.log`、`vitest.log`、`visual.log` 和 `handoff-and-narrow.log`。默认分页边界和最终视觉验收待修后继续。

Slice 的清单、执行记录和五类开卡入口沿用 66.1 验收。表单内目录仍在 66.2，保存、移除与运行一次、提交反馈和恢复待后续交付。


## Developer 修正 — READY FOR B REVIEW（目录加载环定位）

- 源码候选 `22f7ff1965a33e84c3b2b6712abb61857924cc3b`，修复区间
  `485b39d8974342090b738b058bd7bfc16fbb444c..22f7ff1965a33e84c3b2b6712abb61857924cc3b`，
  Task Base 仍为 `2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **复用共享加载区域定位。** `CardOpeningSurface` 原有的 Automation 紧凑区域测量同时识别
  `.mf-automation-source-directory-card`。目录卡离开紧凑态时，加载环通过同一份实测区域
  固定到原紧凑卡位置，脱离展开后的标题和正文布局，再按共享开卡淡出。
- **保留已通过交接。** 正文单次淡入、题头／页脚同步淡入、680 px 以下紧凑样式、
  收卡取消开卡、退场期间放行结果不展开、回焦与草稿保留均未改动。
- **回归覆盖。** 慢读成功用例分别在 1482×460 和 390×520 比较最后一个紧凑帧与首个展开帧的
  加载区域相对卡顶位置，差值不超过 1 px；同时保留正文／题头／页脚同步、加载环淡出和
  收卡退场断言。收卡前先让慢读保持 2.5 秒，再点击关闭并放行真实目录 GET。

### 实际结果（Developer）

- `python3 scripts/check_governance.py` → **PASS**；`git diff --check` → 通过。
- `web/`：`npm run typecheck`、`npm run build`、改动文件 ESLint、Prettier → 通过。
- Vitest 指定 6 个文件 → **6 文件、73/73 通过**，墙钟 20.5 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-create-dialog.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.2|confined directory|whole-library scope|changes execution frequency|fits narrow screens'`
  → **9/9 通过**，墙钟 20.5 秒。
- 本轮测试墙钟约 1 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- 两种主题、桌面与桌面矮窗的最终逐字／逐帧截图仍由 B 在候选上对照固定稿保存。
- 默认 50 条分页边界、T4 全量、打包、安全门禁和 Slice Final 待 B 执行。


## Developer 复核补强 — READY FOR B REVIEW（加载环实际位置）

- 补强候选 `cc70e971c17fd311ec25ad8ca0a8682a82eba3a9`，产品实现沿用
  `22f7ff1965a33e84c3b2b6712abb61857924cc3b`；仅补强浏览器断言。
- 现有用例改为测量加载圆环所在的 `.mf-card-opening-mark` 本身，而不是只测外层状态容器。
  390×520 下最后一个紧凑帧与首个展开帧的圆环距卡顶均为 68 px；1482×460 下均为 73 px。
  同时保留外层定位、透明度、题头／页脚同步、退场取消、回焦与重开断言。
- `npm run typecheck`、`npm run build`、改动 ESLint／Prettier：通过。
- 真实 Python／SQLite／Chromium 定向用例：**9/9 通过**，墙钟 20.5 秒。
