# Task 66.1 — 自动化清单与五类开卡

用户委托 A 代 B 规划并已确认激活 Task 66.1。Developer 实施后交独立 B 评审。
范围对应已激活 Slice 的 Outcome 1、Outcome 2 的五个开卡入口及 AC-01／AC-02 的读取验收。 [Slice 66](SLICE.md) · [开发工作流](docs/development-workflow.md)

```text
Task ID: 66.1
Task Type: SLICE
Parent Slice: 66
Status: READY FOR B REVIEW
Task Base: 5aca2208efd846a27dab8f740546cfc758b2a9d6
Difficulty: Medium
Test Level: T3
Planner: A for B (user-authorized)
Reviewer: Independent B
```

Task Base 沿用规划时的 `main` 基线。激活前已核对代码与离线稿摘要，暂存区为空。工作区已有 `AGENTS.md` 改动。

### Goal

管理员从侧栏进入「自动化」，在「任务列表」查看当前配置下的任务，在「执行记录」按条件定位并展开真实结果。
从新建或某一行发起操作时，快读直接开完整卡，慢读在同一卡内展开，失败或超时可关闭并从原处重开。
关闭后回到原页签、滚动位置和入口。已打开的表单和确认卡接回现有操作。

现有清单、统计和记录已接入正式 API。统计和新建入口依赖任务列表首批数据，而该读取只在「任务列表」页签启用，
直接打开「执行记录」深链时没有这些数据。「结果」筛选还提供服务端拒绝的 `paused`。新建／编辑／复制／移除使用
`CardOpeningHint` 和 `ReadFailureCard`，运行一次在列表单独读取表单授权。失败和超时都显示「读取失败」。
[页面](web/src/features/operations/AutomationListPage.tsx) · [路由](web/src/routes/router.tsx) · [记录查询](mediaflow/interfaces/service_api.py)

### Implementation Scope

1. 对照固定离线稿 `#preview` 校准页首、四张统计卡、页签、任务表和执行记录表。保留九列任务和五列记录、
   行内动作顺序、同一行展开、日期与条目格式。以 `/api/operations/automation/task-definitions` 和
   `/api/operations/automation/records` 为读路径。直达记录页签时并行取得所需的现有统计和动作投影，
   与任务页签复用首批读取，滚动追加仍由任务列表触发。统计沿用后端全量口径。
2. 使用现有有界读取、URL 和滚动容器。任务列表沿用发布顺序和 10,000 条上限。执行记录保留筛选、清除、
   前后翻页和行内展开。移除「已暂停」选项，等待阶段和证据不可用按各自真实含义展示，兼容合法的既有记录深链。
   已退役筛选的旧链接给出清除入口。区分首次未读、真实空、过滤后无匹配、无 Active、权限拒绝和读失败。
   同条件后台读取保留当前有效内容，失败时标明需要核对并提供原条件重读，权限撤销时收起无权信息。
3. 将五个入口接入共享开卡计时和同卡交接。沿用新建的表单授权、编辑的已保存投影、复制的候选、
   移除的影响与权限证据，以及运行一次的已保存定义和配套授权。需要首次计划预览时继续走现有零变更计算。
   依赖读取共用从点击或正式深链进入起算的期限。前 0.5 秒保持原画面，齐备则直接开完整卡。
   慢读显示紧凑「加载中」，至少可见 2 秒，再以同一遮罩和卡框过渡。明确失败显示「加载失败」，
   8 秒无结果显示「加载超时」。按稿交接标题、图标、卡身和页脚，运行一次和移除在就绪后将焦点交给取消。
   使用现成定时和动效，按需在共享机制中适配不同卡框。 [计时](web/src/shared/ui/card-opening.ts) · [同卡交接](web/src/shared/ui/CardOpening.tsx)
4. 以当前对象、开卡意图和会话约束读结果。相同入口重复触发共用一次期限。关闭、返回、切页、换对象或
   登录身份变化时终止旧卡读取并忽略迟到结果。并行读取的候选和授权须来自匹配的 Active。
   401 走正式登录续转，403 显示权限反馈。沿用已有独立退出确认和提交保护。关闭恢复原入口焦点，
   入口消失时回当前清单内可操作的位置。已开卡内的合法重读维持卡片和上下文。

### Acceptance Criteria

- [ ] 从正式登录到侧栏和记录深链完成两个页签的浏览。深浅两色、桌面、390×520、1482×460 与固定稿并排比对。
  验收列宽、文字尺寸、标点、长度与换行、时间／单位模板和长名称。实测自然横向滚动、键盘和矮窗末项。
  记录展开分别核对流程已完成但文件失败、无工作、范围失败、取消和证据缺失，统计与真实分母一致。
- [ ] 验证任务滚动追加、记录筛选和前后翻页、过期条件的清除及空态。首次慢读与空态可区分。
  同条件刷新和失败重读保持正确的页签、筛选、位置和焦点，切换时只呈现对应查询的结果。
- [ ] 五入口各验证直接开卡、慢读就地展开、明确失败、迟到和一直未回。以可控时钟测 0.5／2／8 秒，
  以连续帧检查单卡、单遮罩、背景和交接顺序，覆盖减动效。失败和超时可关闭并从原处重开。
  补验重复点击、关闭后迟到、换对象、返回、认证续转、403 和基线不一致。旧响应不会打开旧卡或带入旧授权。
- [ ] 清单、筛选、开卡、退出及计划预览的发布、任务准入、媒体变更计数均为零。完整卡继续使用现有命令，
  初始焦点、保存或确认前的保护、脏表单的继续编辑和放弃均有回归覆盖。

### Required Tests

**Developer — 直接受影响**

- 根目录运行 `python3 scripts/check_governance.py` 和 `git diff --check`。`web/` 运行 `npm run typecheck`，
  对改动文件运行 `npx eslint <改动的 TS/TSX 文件>` 和 `npx prettier --check <改动的 Web 文件>`。
- `web/` 运行 `npm run test -- run src/features/operations/AutomationWorkspaceReadModel.test.tsx src/features/operations/AutomationRouter.test.tsx src/features/operations/AutomationCreateDialog.test.tsx src/features/operations/AutomationLifecyclePage.test.tsx src/features/operations/AutomationListCopy.test.tsx src/features/operations/AutomationListRemoval.test.tsx src/features/operations/AutomationListRunOnce.test.tsx src/shared/ui/card-opening.test.ts`。
  覆盖读状态、开卡归属、计时和零命令。仅更新旧行旁等待和失败文案的呈现断言，保留原有权限、业务结果与请求计数断言。
- `web/` 运行 `npm run build`，在现有 workspace／lifecycle Python 浏览器用例补齐上述旅程并标记 `[Task66.1]`。
  运行 `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.1' --output=test-results/66-1-developer`。
  复用 `tests/e2e/auth.ts` 从正式登录进入。正常数据由服务返回，慢读、迟到和失败在对应读边界控制。

**B — 独立验收**

- 根目录运行 `.venv/bin/python -m unittest discover -s tests -p test_v2_automation_operations.py`，核对记录投影、
  筛选和零副作用。`web/` 在候选上复跑定向 Vitest 和构建，再运行 `npm run test:e2e -- tests/e2e/automation.spec.ts tests/e2e/automation-presentation.spec.ts --output=test-results/66-1-b-web`。
- `web/` 运行 `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts --output=test-results/66-1-b-records`。
  用独立 Python harness 再跑 `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-lifecycle.python.spec.ts tests/e2e/automation-create-dialog.python.spec.ts -g 'Task66\.1|canonical create deep link|separate durable commands|protects unsaved input' --output=test-results/66-1-b-cards`。
  独立复现权限变化、迟到与读取失败后重开，按候选 SHA 和设计稿摘要保留三类视口、两种主题的截图和关键连续帧。
- T3 覆盖本 Task 的真实 Web／API 读取和提交入口回归。Slice 最终验证按 T4 门禁执行。
  [测试分工](docs/development-workflow.md#6-test-levels)

### 后续范围

三类表单的字段与目录浏览改版，以及五类命令的提交动画、拒绝处理、回执和最终读回，由本 Slice 后续 Task 覆盖。
本 Task 的交付边界止于清单读取、卡片打开至完整可操作，以及关闭返回。

## Developer 交接 — READY FOR B REVIEW

- 源码候选 `18529da0b7ffb4e358b39e2bc9a0ba23a0e82621`，实现区间
  `5aca2208efd846a27dab8f740546cfc758b2a9d6..18529da0b7ffb4e358b39e2bc9a0ba23a0e82621`。
  未改写历史、未推送；`AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **清单读取。** 任务列表首批数据在任务页签和执行记录页签都读取，直达执行记录时与记录查询并行；
  统计和新建入口使用同一份后端全量投影，滚动追加仍只在任务列表触发。记录页签区分统计/入口读取中、
  初始化缺失、读取失败与记录本身的首次读取、真实空、筛选无匹配和权限边界。记录请求失败时保留清除筛选入口。
- **结果筛选与展开。** 移除「已暂停」筛选；旧 `rstatus=paused` 深链显示「结果筛选已退役」和清除入口。
  记录展开保留执行结果和时间、失败原因、下一步，并补上完成但有失败文件、取消、失败证据不可用和条目计数；
  不显示原始技术类别或恢复动作。
- **五类开卡。** 新建、编辑、复制、移除和运行一次统一使用共享 0.5／2／8 秒开卡期限与同卡交接。
  前 0.5 秒不挂卡；慢读显示紧凑「加载中」至少 2 秒后在同一卡内进入完整内容；明确失败显示「加载失败」，
  8 秒无结果显示「加载超时」；关闭回到原页签、滚动位置和入口。运行一次和移除就绪后将焦点交给取消。
  五卡按登录令牌重建，旧身份的表单、查询结果和未完成读取不进入新身份。
- **读取归属。** 复制、移除和运行一次的重复点击共用一次期限；关闭、切页、换对象、返回或身份变化后，
  旧卡不再接管迟到结果。401 走共享登录恢复，403 显示卡内权限失败。请求计数保持只读路径。

### 实际结果（Developer）

- Vitest：`npm run test -- run` 指定 9 个用例文件（Task 要求的 8 个加新增
  `automation-opening.test.ts`）→ **9 文件、120/120 通过**，墙钟约 28 秒。
  覆盖快速直开、慢读最少 2 秒、8 秒超时、明确失败、换对象、权限文案、记录深链并行读取、
  已退役筛选、完成但文件失败/取消/证据不可用和无写入。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.1'`
  → **3/3 通过**，墙钟约 12 秒。五入口慢读、失败和超时检查通过；直达记录页签并行显示统计和新建入口；
  旧 paused 筛选有清除入口。
- `Affected` 回归：完整 `automation-workspace.python.spec.ts` → **10/10 通过**，墙钟约 17 秒。
- `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `python3 scripts/check_governance.py`、`git diff --check`：通过。
- 本轮测试墙钟约 1 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- 未执行 T4 全量 Python／Web、打包、安全门禁和 Slice Final 验证；由 B 在候选上验收。
- 未在三种视口和两种主题逐帧截图比对紧凑卡、交接和记录展开；由 B 按 AC-01／AC-02 复核真实视觉。
- 未执行完整 `automation-lifecycle.python.spec.ts` 与 `automation-create-dialog.python.spec.ts`；
  B 按 Task 指定筛选复核。

### B Review Result

**FIX REQUIRED · 2026-12-11。** 独立 B 审查
`5aca2208efd846a27dab8f740546cfc758b2a9d6..18529da0b7ffb4e358b39e2bc9a0ba23a0e82621`。
交接提交 `8e8a5106` 仅修改本文件。修复留在 Task 66.1，沿用原 Base、Medium、T3。

| 阻塞 | 复现与验收结果 |
|---|---|
| P1 · 开卡画面与固定稿不符 | 管理员从侧栏进入「自动化」，点「新建自动化任务」并等待慢读。深浅两色和三个视口均出现差异。桌面标题实际 18px、稿中 21px，390×520 稿中 19px。实际页脚加了一行说明，次按钮靠左，焦点停在右上角。稿中只有靠右的主按钮「关闭」，打开时焦点在该按钮。窄窗实际进度文字跨到页脚分隔线。 |
| P1 · 移除确认未把焦点交给取消 | 在任务行点「移除」，等紧凑卡出现后返回真实影响数据。卡片展开为完整确认，焦点仍在右上角的关闭按钮。继续用键盘操作时，焦点应先落在「取消」。 |
| P1 · 明确读取失败被显示成超时 | 从任务行点「复制」，副本读取已返回 503，配套授权读仍未完成。等待超过加载卡的最短停留时间后仍显示「加载中」，满 8 秒转为「加载超时」。任一必需读取已经明确失败时，应显示「加载失败」，用户可关闭后从原行重开。 |

### 返工开发指导

1. 在共享开卡机制中接入表单和确认卡的紧凑布局及交接。对照稿内 `#preview` 校准五入口的标题、关闭按钮、加载标记、页脚和焦点。保留同一遮罩和卡框，以连续帧核对进场、内容交接、关闭和减动效。三类表单和五类命令的后续改版仍按原 Task 边界推进。
2. 让开卡的必需读取共用一次共享期限。明确失败在共享最短显示时间满足后交接，仍无结论才在第 8 秒超时。删除 `useAutomationQueryOpening` 自管的一组反馈定时器，沿用现有读取、正式登录、权限判定和版本匹配。关闭重开重新读取当前对象，开卡过程保持零发布、零准入和零媒体变更。
3. 以完整确认卡实际就绪作为移除回焦时机，将焦点交给已挂载的「取消」。补验快读、慢读和减动效。从正式入口走到取消，核对任务行焦点、原滚动位置及零 DELETE。收尾时在既有 `automation-lifecycle.python.spec.ts` 的 `[Task66.1]` 旅程复现「一个读取明确失败、另一读取未回」，并覆盖失败关闭后重开。使用上面的 Developer 命令跑受影响测试。B 在更正候选上跑原 T3 验收。

### B 本轮验证与 Slice 结果

- `npm run build`、治理和候选区间的 `git diff --check` 通过。Python `test_v2_automation_operations.py` 9/9 通过。
- 正式登录后的真实 Python／SQLite／Chromium 定向验收 7/7 通过，覆盖记录深链、窄宽窗、五入口失败后重开、编辑超时迟到、同一副本的版本绑定、独立命令和脏表单退出。独立浏览器复现另证实以上三个阻塞。固定稿摘要与合同一致。
- 日志和新建紧凑卡的六组对照图在 `.git/validation-evidence/18529da0b7ffb4e358b39e2bc9a0ba23a0e82621/task66.1-b/`。其余 T3 套件及完整视觉验收留待更正候选。
- Slice Outcome 1 的记录深链已读到统计与入口，完整视觉和读状态验收待完成。Outcome 2 的五入口仍有上述阻塞，表单内浏览属于后续交付。Outcome 3 的保存、Outcome 4 的移除／运行确认结果、Outcome 5 的提交反馈与恢复，均待各自 Slice 验收。当前继续 Task 66.1。


## Developer 修正 — READY FOR B REVIEW（紧凑卡、失败交接与移除回焦）

- 源码候选 `7235747d735b66dbda3b3cec8bbab3689e317fe0`，修正区间
  `18529da0b7ffb4e358b39e2bc9a0ba23a0e82621..7235747d735b66dbda3b3cec8bbab3689e317fe0`，
  Task Base 仍为 `5aca2208efd846a27dab8f740546cfc758b2a9d6`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **紧凑卡 1:1。** 五入口的紧凑卡沿用稿中 424×194 卡框：桌面标题 21px、390×520 标题 19px，
  窄窗圆角 13px；页脚不再加说明行，只保留靠右的主按钮「关闭」，打开时焦点落在该按钮；
  标题区、关闭按钮和页脚尺寸按稿校准。登录令牌仍用于重建卡实例。
- **移除回焦。** 移除确认以紧凑阶段进入完整确认后，焦点从紧凑关闭按钮交给已挂载的「取消」；
  快读、慢读和减动效走同一就绪时机。
- **失败与超时。** `useAutomationQueryOpening` 删除自管反馈定时器，改用共享 `startCardOpening`
  的 0.5／2／8 秒期限。任一必需读取明确失败时，在紧凑卡最短显示时间满足后进入「加载失败」，
  不再等待另一读取或拖到 8 秒超时；重新开卡时正在重试的旧失败缓存不当作当前结论。
- **回归用例。** `automation-lifecycle.python.spec.ts` 的 `[Task66.1]` 增加「副本读取明确失败、
  配套授权读未回」用例，核对先显示「加载失败」而非「加载超时」、关闭回原行、重新打开可取消；
  五入口紧凑卡增加焦点断言，移除完整确认增加取消获焦断言。

### 实际结果（Developer）

- 浏览器探针（真实 Python／SQLite／Chromium，慢读紧凑卡）：
  1482×830 与 1482×460 为 424×194、标题 21px、页脚「关闭」、焦点「关闭」、圆角 17px；
  390×520 为 358×194、标题 19px、页脚「关闭」、焦点「关闭」、圆角 13px。与 B 记录的固定稿目标一致。
- Vitest：`npm run test -- run` 指定 9 个用例文件 → **9 文件、120/120 通过**，墙钟约 30 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.1'`
  → **4/4 通过**，墙钟约 16 秒。覆盖五入口紧凑卡焦点、移除取消获焦、副本 503 与授权挂起、失败关闭重开和编辑超时迟到。
- `Affected` 回归：完整 `automation-workspace.python.spec.ts` → **10/10 通过**，墙钟约 18 秒。
- `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `python3 scripts/check_governance.py`、`git diff --check`：通过。
- 本轮测试墙钟约 1 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- T4 全量 Python／Web、打包、安全门禁和 Slice Final 验证仍由 B 在候选上验收。
- 未保存三视口、两主题的连续帧截图；已用浏览器探针核对关键尺寸、页脚、焦点和圆角，B 按 AC-01／AC-02 复核真实视觉。
- 完整 `automation-lifecycle.python.spec.ts` 与 `automation-create-dialog.python.spec.ts` 未执行；B 按 Task 指定筛选复核。

## B 复审 · 2026-12-11

**FIX REQUIRED。** 独立审查 `5aca2208efd846a27dab8f740546cfc758b2a9d6..7235747d735b66dbda3b3cec8bbab3689e317fe0`。
交接提交 `de336f5c` 仅修改本文件。上轮的紧凑卡标题、尺寸、页脚和初始焦点已复核，
移除确认的取消焦点及副本明确读取失败也已通过。当前有两项验收阻塞：

1. **慢读展开时焦点离开表单，内容交接跳动。** 从侧栏进入「自动化」并新建，慢读时焦点落在「关闭」。
   真实响应到达后，完整卡出现时焦点掉到页面正文，按 Tab 回到右上角关闭按钮。固定稿在展开时将焦点交给「任务名称」。
   同一组连续帧中，标题区已切换到完整内容，表单正文刚开始淡入，退出中的加载标记随标题区跳动。
2. **390px 执行记录的失败原因被新增汇总行推出当前视口。** 在「执行记录」展开来源目录缺失的定时任务，
   滚到「失败原因」时只到达标题，「来源目录不存在」仍在屏幕下方。新增的「条目：成功 0 / 共 0 · 失败 0」
   占用了原稿中的阅读空间。原 Base 的同一测试通过，候选两次失败。使用的记录由现有 Scheduler／Worker 测试与真实 API 对账。

### 本轮返工开发指导

1. 复用共享同卡交接，把任务表单的题头、正文和页脚按固定稿一起引入，加载标记从原位置退出。紧凑「关闭」
   交接后，在卡内将焦点交给任务名称。核对新建、编辑、复制的慢读成功，及移除／运行一次仍由「取消」先获焦。
   使用既有 `[Task66.1]` 原生用例补慢读成功后的焦点和连续帧验收，覆盖减动效、关闭返回原入口，以及开卡零写入。
2. 在现有记录行中消除展开后的重复计数，沿用「条目」列和稿中结果文案呈现独立文件结果。保留失败原因、下一步及证据缺失提示。
   跑 `npm run test:e2e -- tests/e2e/automation-presentation.spec.ts -g '390px'`，保留原可见性断言，
   并复用现有真实记录用例核对范围失败、无工作和流程完成但有文件失败。执行原计划的直接受影响测试。

### 本轮验证与 Slice 结果

- Web 构建、治理检查、候选区间 `git diff --check` 通过。定向 Vitest 120/120、Python 自动化记录 9/9、
  真实记录夹具对账 1/1、真实浏览器卡片 6/6 和执行记录 10/10 通过。Web 浏览器套件 19/20，失败为上述 390px 用例。
- 六组紧凑卡对照图、连续帧、原 Base 与候选的 390px 结果保存在
  `.git/validation-evidence/7235747d735b66dbda3b3cec8bbab3689e317fe0/task66.1-b/`。
- Outcome 1 的清单及记录读取已复跑，窄窗展开仍待修正。Outcome 2 的五类开卡仍有交接差异，表单浏览待后续交付。
  Outcome 3 的保存、Outcome 4 的移除／运行结果与 Outcome 5 的提交反馈均待各自 Slice 验收。继续 Task 66.1。


## Developer 修正 — READY FOR B REVIEW（表单交接焦点与 390px 记录）

- 源码候选 `2e22634a5c700fec38ac7b31240b12e9962f135e`，修正区间
  `7235747d735b66dbda3b3cec8bbab3689e317fe0..2e22634a5c700fec38ac7b31240b12e9962f135e`，
  Task Base 仍为 `5aca2208efd846a27dab8f740546cfc758b2a9d6`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **表单交接焦点。** 新建、编辑的慢读完整卡出现时把焦点交给「任务名称」；复制沿用同一就绪时机。
  紧凑「关闭」退出后不再把焦点留在卡外正文；移除和运行一次的完整确认仍先交给「取消」。
  `[Task66.1]` 原生用例覆盖新建、编辑、复制在正常和减动效下的慢读成功、任务名称获焦和关闭回原入口。
- **同卡交接。** 共享 `CardOpeningSurface` 为 Automation 表单保存紧凑正文带，完整题头、正文和页脚进入时
  退出的「加载中」标记固定在该原始正文带内，不再跟随标题区跳动；其它 ModalCard 消费者保持原交接。
- **390px 执行记录。** 删除展开正文中重复的条目录数汇总，沿用「条目」列、结果文案、失败原因、下一步和
  证据缺失提示。新增汇总行不再把「来源目录不存在」推出 390×520 视口。
- **回归校准。** 保留五入口紧凑卡尺寸、页脚、焦点和明确失败交接的原有用例；新增慢读成功焦点、减动效和
  390px 展开可见性回归。

### 实际结果（Developer）

- Vitest：`npm run test -- run` 指定 9 个用例文件 → **9 文件、120/120 通过**，墙钟约 30 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.1'`
  → **5/5 通过**，墙钟约 34 秒。覆盖五入口紧凑卡、移除取消获焦、新建／编辑／复制正常与减动效慢读后
  任务名称获焦、副本 503 与授权挂起、失败关闭重开和编辑超时迟到。
- `npm run test:e2e -- tests/e2e/automation-presentation.spec.ts -g '390px'` → **1/1 通过**，墙钟约 1 秒，
  保留原可见性断言。
- `Affected` 回归：完整 `automation-workspace.python.spec.ts` → **10/10 通过**，墙钟约 18 秒。
- `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `python3 scripts/check_governance.py`、`git diff --check`：通过。
- 本轮测试墙钟约 1.5 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- T4 全量 Python／Web、打包、安全门禁和 Slice Final 验证仍由 B 在候选上验收。
- 未保存本轮三视口、两主题的连续帧截图；交接标记位置已用浏览器探针核对，B 按 AC-01／AC-02 复验真实视觉。
- 完整 `automation-lifecycle.python.spec.ts` 与 `automation-create-dialog.python.spec.ts` 未执行；B 按 Task 指定筛选复核。

## B 再复审 · 2026-12-11

**FIX REQUIRED。** 独立审查 `5aca2208efd846a27dab8f740546cfc758b2a9d6..2e22634a5c700fec38ac7b31240b12e9962f135e`。
候选之后的 `3119de40` 仅更新本文件。新建、编辑、复制待完整表单出现时均已把焦点交给「任务名称」，
390px 执行记录展开已通过原失败原因可见性用例。

**剩余 P1 · 慢读完成后的画面交接。** 管理员从侧栏进入「自动化」，点击「新建自动化任务」并等到「加载中」。
真实读取返回时，同一卡片开始展开。1482×830 下的连续帧显示，候选标题区直接从 68px 切到 106px，第一帧已完全可见，
而固定稿的完整题头随正文淡入。候选退出中的加载环在展开中从距卡顶约 74px 移到 53px；固定稿在相应展开阶段仍位于
原正文带附近。1482×460 同样复现，390×520 也可看到题头提前切换。焦点在正确的字段上，画面交接仍需完成。

### 返工开发指导

1. 让紧凑和完整阶段沿用同一卡框以及同一个 `CardOpeningSurface`，包括编辑和复制。复用共享开卡交接，让完整题头、正文和页脚按稿一起进入。
   使用紧凑正文带相对卡框的位置绘制退出标记，使位置独立于已展开题头的高度和换行。替换 `CardOpeningSurface` 目前通过 Automation 专有选择器
   每 50ms 采样并将标记放回变化中正文的做法。保留普通开卡、共享读期限和已通过的回焦。
2. 在现有 `[Task66.1]` 的慢读成功旅程中核对同一遮罩、题头与正文的交接以及加载环在原正文带退出。对照 `#preview` 的桌面、390×520、
   1482×460 关键帧并保留两种主题和减动效的验证。沿用本 Task 的直接受影响测试命令和 390px 记录回归。

### 本轮验证与 Slice 结果

- 构建、治理检查、完整候选区间 `git diff --check` 通过。Python 记录 9/9，真实 Python／SQLite／Chromium 卡片 7/7，390px Web 回归 1/1 通过。
  候选与设计稿的连续帧保存在 `.git/validation-evidence/2e22634a5c700fec38ac7b31240b12e9962f135e/task66.1-b/continuity.log`。
  其余 T3 套件待交接修正后复跑。
- Outcome 1 的窄窗记录回归已通过。Outcome 2 的卡片交接仍待修正，表单内目录浏览由后续 Task 覆盖。
  Outcome 3 保存、Outcome 4 移除／运行结果和 Outcome 5 提交反馈与恢复均待 Slice 验收。继续 Task 66.1。


## Developer 修正 — READY FOR B REVIEW（题头交接与加载环原位退出）

- 源码候选 `4ecf18bee5c0b7bd1a6a23a9c20e010ded07b205`，本轮修正区间
  `2e22634a5c700fec38ac7b31240b12e9962f135e..4ecf18bee5c0b7bd1a6a23a9c20e010ded07b205`，
  Task Base 仍为 `5aca2208efd846a27dab8f740546cfc758b2a9d6`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **题头与正文一起进入。** 新建、编辑、复制在慢读完整卡交接时，完整题头与正文、页脚使用同一
  240ms 共享缓动进入；紧凑题头不再在首帧完全可见。减动效下关闭该动画。
- **加载环原位退出。** 退出的「加载中」标记直接挂到同一卡框，按紧凑正文带相对卡框的位置绘制，
  不再依赖展开后题头高度或采样正文位置。
- **编辑、复制同卡交接。** 两个入口改为紧凑与完整阶段共用同一个 `AutomationCardShell` 和同一个
  `CardOpeningSurface`；完整题头、正文、页脚一起进入，退出的加载环留在原紧凑正文带。
- **连续帧回归。** `[Task66.1]` 慢读成功旅程对新建、编辑、复制采样连续帧，断言单卡框／单表面、
  题头透明度经过中间值、加载环全程在紧凑正文带内，并覆盖正常与减动效。
- **保留已通过项。** 新建、编辑、复制慢读后「任务名称」获焦；移除、运行一次由「取消」先获焦；
  普通开卡、共享 8 秒期限、明确失败交接和 390px 执行记录展开不变。
- 本轮浏览器探针：交接中题头透明度处于淡入过程（实测 0.65），加载环距卡顶约 75px，接近固定稿
  记录的 74px；最终卡框与正文正常。

### 实际结果（Developer）

- Vitest：`npm run test -- run` 指定 9 个用例文件 → **9 文件、120/120 通过**，墙钟约 30 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.1'`
  → **5/5 通过**，墙钟约 34 秒。
- `npm run test:e2e -- tests/e2e/automation-presentation.spec.ts -g '390px'` → **1/1 通过**。
- `Affected` 回归：完整 `automation-workspace.python.spec.ts` → **10/10 通过**，墙钟约 18 秒。
- `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `python3 scripts/check_governance.py`、`git diff --check`：通过。
- 本轮测试墙钟约 1.5 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- T4 全量 Python／Web、打包、安全门禁和 Slice Final 验证仍由 B 在候选上验收。
- 未保存本轮三视口、两主题的连续帧截图；已用浏览器探针核对题头淡入与本位加载环，B 按 AC-01／AC-02 复验。
- 完整 `automation-lifecycle.python.spec.ts` 与 `automation-create-dialog.python.spec.ts` 未执行；B 按 Task 指定筛选复核。

## B 评审 · 2026-12-11

**FIX REQUIRED。** 独立审查 `5aca2208efd846a27dab8f740546cfc758b2a9d6..4ecf18bee5c0b7bd1a6a23a9c20e010ded07b205`。
交接提交 `134499b3` 仅修改本文件。慢读交接已复验：新建在深浅两色和三个目标视口均由题头随正文淡入，加载环留在紧凑正文带，
焦点进入「任务名称」。实际浏览器套件也通过编辑与复制的同卡交接、移除取消获焦、明确失败和迟到恢复，以及 390px 记录展开。

**P1 · 同条件后台重读失败会撤下整个任务列表。** 管理员在「自动化 → 任务列表」编辑其中一项、把处理上限改为 9 并保存。
真实保存返回 200，随后原清单首批读取返回 503。页面同时显示「已保存」和读取错误，正在查看的任务、其他任务及四张统计卡全部消失。
网络恢复后点「刷新」，处理上限读回为 9，整个旅程只有一次保存请求。Task 要求同条件重读失败时保留上次可用内容并标明待核对。

### 返工开发指导

1. 在现有任务清单查询中保留当前会话、同条件最后一次成功的清单结果。临时重读失败时在原页展示简短读回提示和原条件重读入口，
   保持清单位置、焦点和统计；确认新读结果后更新。首次读取、实际空和权限拒绝按各自状态呈现。
2. 在既有 `automation-lifecycle.python.spec.ts` 加到 `[Task66.1]` 的编辑旅程。保存走真实服务，只控制随后的清单 GET。
   验收同一列表仍可读、状态标明待核对、点击「刷新」读到新值和只有一次保存。跑原计划中的直接受影响 Vitest、构建及真实浏览器命令。

### 本轮验证与 Slice 结果

- Web 构建、治理、完整候选区间 `git diff --check` 通过。定向 Vitest 120/120、Python 记录 9/9、Web 浏览器 20/20、真实卡片 7/7 和执行记录 10/10 通过。
  连续帧、截图和额外的清单读回复现保存在 `.git/validation-evidence/4ecf18bee5c0b7bd1a6a23a9c20e010ded07b205/task66.1-b/`。
- Outcome 1 的清单后台重读仍待修正，Outcome 2 的慢读交接已验收，表单内目录浏览待后续交付。
  Outcome 3 保存、Outcome 4 移除／运行结果和 Outcome 5 提交反馈与恢复均待各自 Slice 验收。继续 Task 66.1。


## Developer 修正 — READY FOR B REVIEW（清单后台读回保留）

- 源码候选 `7cec628e59f3aaf685dadca18e52973378d07787`，本轮修正区间
  `4ecf18bee5c0b7bd1a6a23a9c20e010ded07b205..7cec628e59f3aaf685dadca18e52973378d07787`，
  Task Base 仍为 `5aca2208efd846a27dab8f740546cfc758b2a9d6`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **同条件后台重读保留。** 任务列表在同条件重读失败时沿用上次成功的清单数据，原表格、四张统计卡、
  滚动位置和焦点保持可读；在原页显示「清单读回待核对」和「重新读取清单」入口。首次读取失败、真实空、
  401／403 仍按各自状态呈现，权限拒绝不保留旧内容。
- **不改写读结果。** 失败保留由现有查询缓存承担：同条件后续失败让查询保留上次数据并标记错误，
  只有非权限失败才切换为保留展示；用户明确重新读取成功后清除提示并显示新值。
- **真实浏览器回归。** `automation-lifecycle.python.spec.ts` 新增 `[Task66.1]` 编辑旅程：保存通过真实服务
  返回 200，随后只控制一次清单 GET 返回 503，核对同一列表、统计和处理上限旧值仍可见，点击「重新读取清单」
  读到 9，整个旅程只有一次保存请求。

### 实际结果（Developer）

- Vitest：`npm run test -- run` 指定 9 个用例文件 → **9 文件、120/120 通过**，墙钟约 30 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.1'`
  → **6/6 通过**，墙钟约 38 秒。新增清单读回保留用例通过。
- `npm run test:e2e -- tests/e2e/automation-presentation.spec.ts -g '390px'` → **1/1 通过**。
- `Affected` 回归：完整 `automation-workspace.python.spec.ts` → **10/10 通过**，墙钟约 18 秒。
- `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `python3 scripts/check_governance.py`、`git diff --check`：通过。
- 本轮测试墙钟约 1.5 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- T4 全量 Python／Web、打包、安全门禁和 Slice Final 验证仍由 B 在候选上验收。
- 未保存本轮清单读回失败的截图与连续帧；真实浏览器用例覆盖列表、统计、旧值与重读新值。
- 完整 `automation-lifecycle.python.spec.ts` 与 `automation-create-dialog.python.spec.ts` 未执行；B 按 Task 指定筛选复核。

## B 复审 · 2026-12-11 · 两页签重读

**FIX REQUIRED。** 独立审查 `5aca2208efd846a27dab8f740546cfc758b2a9d6..7cec628e59f3aaf685dadca18e52973378d07787`。
交接提交 `3649602d` 仅修改本文件。保存成功后清单读取返回 503 时，原任务、统计和旧值已保留；重新读取可看到处理上限 9，保存请求一次。

1. **任务列表重读打断阅读位置与键盘操作。** 在桌面任务列表用键盘编辑并保存，503 后插入的提示将原任务行下推 151px。
   用 Enter 触发「重新读取清单」，新值出现时焦点掉到页面正文，下一次 Tab 回到表格容器。当前任务行的连续操作被中断。
2. **执行记录重读失败仍清空已有记录。** 管理员从「自动化」运行一次，在「执行记录」展开真实记录，切到「任务列表」再返回原记录页签。
   同条件后台 GET 返回 503 时，原记录表被错误提示替换。点「刷新」才重新读到同一条执行记录。

### 返工开发指导

1. 延续已实现的同条件结果保留，让两个页签共用这一读取语义。临时重读失败时保留各自最后成功的结果、原筛选与分页，清楚标明待核对，
   用现有读取入口恢复。权限拒绝按现有鉴权边界处理。
2. 提示出现和消失时保持操作者正在看的行位置。键盘触发重读后，复用清单回焦逻辑继续在原任务行或记录入口操作。
   在现有 `[Task66.1]` 编辑重读用例补位置与焦点断言，在真实执行记录用例补两个页签切换、同条件 503 和只读重读。
   按原计划运行直接受影响检查。

### 本轮验证与 Slice 结果

- 构建、治理检查、完整候选区间 `git diff --check` 通过。定向 Vitest 120/120、Python 记录 9/9、Web 浏览器 20/20、
  真实浏览器卡片 8/8、真实执行记录 10/10 通过。独立复现证据在 `.git/validation-evidence/7cec628e59f3aaf685dadca18e52973378d07787/task66.1-b/`。
- Outcome 1 仍有上述两页签验收问题。Outcome 2 的开卡已验收，表单目录浏览留待后续。
  Outcome 3 保存、Outcome 4 移除／运行结果、Outcome 5 提交反馈与恢复均待各自 Slice 验收。继续 Task 66.1。


## Developer 修正 — READY FOR B REVIEW（两页签保留与回焦）

- 源码候选 `6afb632e1545dc65c12601e909dc661b06e44b9a`，本轮修正区间
  `7cec628e59f3aaf685dadca18e52973378d07787..6afb632e1545dc65c12601e909dc661b06e44b9a`，
  Task Base 仍为 `5aca2208efd846a27dab8f740546cfc758b2a9d6`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **两个页签共用保留语义。** 任务列表与执行记录在同条件后台重读失败时都保留上次成功结果；
  记录页签保留原定义筛选、触发方式、结果与分页，任务页签保留任务行、统计和旧值。
- **提示不移动阅读位置。** 读回提示改为固定位置的简短通知，不再插入文档流，因此任务行和记录表不因提示出现或消失而下移。
- **重读后回焦。** 点击「重新读取清单／执行记录」成功后，焦点回到原任务行的编辑入口或原记录展开入口；
  筛选丢失时的回到页签也保留记录筛选。权限拒绝仍由鉴权边界收起旧内容。
- **真实回归。** 编辑保存后清单 503 用例补充任务行位置与重读后编辑入口焦点断言；新增执行记录用例，
  展开真实记录后切到任务列表并返回，控制同条件 503，核对筛选、记录表与页脚条目仍在，重读后记录入口获焦。

### 实际结果（Developer）

- Vitest：`npm run test -- run` 指定 9 个用例文件 → **9 文件、120/120 通过**，墙钟约 30 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.1'`
  → **7/7 通过**，墙钟约 45 秒。
- `npm run test:e2e -- tests/e2e/automation-presentation.spec.ts -g '390px'` → **1/1 通过**。
- `Affected` 回归：完整 `automation-workspace.python.spec.ts` → **11/11 通过**，墙钟约 25 秒。
- `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `python3 scripts/check_governance.py`、`git diff --check`：通过。
- 本轮测试墙钟约 1.5 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- T4 全量 Python／Web、打包、安全门禁和 Slice Final 验证仍由 B 在候选上验收。
- 未保存本轮两页签读回提示的截图；真实浏览器用例覆盖位置、筛选、旧值与重读回焦。
- 完整 `automation-lifecycle.python.spec.ts` 与 `automation-create-dialog.python.spec.ts` 未执行；B 按 Task 指定筛选复核。

## B 复审 · 2026-12-11 · 执行记录入口

**FIX REQUIRED。** 独立审查 `5aca2208efd846a27dab8f740546cfc758b2a9d6..6afb632e1545dc65c12601e909dc661b06e44b9a`。
交接提交 `d85062dd` 仅修改本文件。清单失败重读时，原任务行位置未移动，重读成功后回到该行「编辑」。执行记录遇到 503 时也保留原表格。

**P1 · 两条以上记录时，重读成功把焦点交给另一条。** 管理员运行两个自动化任务，在「执行记录」用键盘展开第二条「复验任务甲」，
切到「任务列表」再回来。同条件后台读取返回 503，表格和记录均保留，但原详情已收起。按 Enter 激活「重新读取执行记录」，焦点落在第一条
「复验任务乙」。下一次 Enter 将展开另一条运行。现有新增回归只有一条记录，因此无法验证焦点是否回到原入口。

### 返工开发指导

- 在当前执行记录查询上下文保存操作者最后展开的真实 `recordId`。切回原记录页和重读成功后，按该标识恢复展开和入口焦点。
  记录已离开当前结果时，把焦点交给该页仍可操作的入口。沿用现有记录查询、表格和只读重读命令。
- 扩充现有 `[Task66.1]` 执行记录重读用例，让同一结果页有至少两条真实记录，展开非首行，经切换、503、键盘重读后核对该条记录的展开与焦点。
  保留任务列表位置、原筛选和一次保存断言，按原计划运行直接受影响测试。

### 本轮验证与 Slice 结果

- Web 构建、治理、完整候选区间 `git diff --check` 通过。定向 Vitest 120/120、Python 记录 9/9、Web 浏览器 20/20、
  真实浏览器卡片 8/8、真实执行记录 11/11 通过。独立复现见 `.git/validation-evidence/6afb632e1545dc65c12601e909dc661b06e44b9a/task66.1-b/two-tabs.log`。
- Outcome 1 的执行记录入口仍待修正。Outcome 2 的五类开卡已验收，表单内目录浏览属于后续交付。
  Outcome 3 保存、Outcome 4 移除／运行结果、Outcome 5 提交反馈与恢复均待各自 Slice 验收。继续 Task 66.1。


## Developer 修正 — READY FOR B REVIEW（记录展开与入口恢复）

- 源码候选 `7d711eec7212c6bc3ff15aa8dbdd771c415adc13`，本轮修正区间
  `6afb632e1545dc65c12601e909dc661b06e44b9a..7d711eec7212c6bc3ff15aa8dbdd771c415adc13`，
  Task Base 仍为 `5aca2208efd846a27dab8f740546cfc758b2a9d6`。未改写历史、未推送；
  `AGENTS.md` 的既有改动保持在工作区，未纳入提交。
- **记录展开归当前查询上下文。** 执行记录展开状态由清单页按当前定义／触发方式／结果／时间／游标保存，
  支持同时展开多条，并记录最后展开的 `recordId`。切到任务列表再返回时同一记录仍保持展开。
- **重读后回原入口。** 同条件 503 保留原记录页后，键盘重读成功按最后展开的 `recordId` 找到该记录入口并聚焦；
  该记录已离开当前结果时，回退到本页仍展开或首个可用记录入口。
- **真实回归。** 同一结果页生成两条真实记录，键盘展开非首行，切到任务列表再返回并令同条件 GET 返回 503，
  核对原记录详情仍展开；键盘触发「重新读取执行记录」后同一 `recordId` 仍展开且其入口获焦。

### 实际结果（Developer）

- Vitest：`npm run test -- run` 指定 9 个用例文件 → **9 文件、120/120 通过**，墙钟约 30 秒。
- 真实 Python／SQLite／Chromium：
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.1'`
  → **7/7 通过**，墙钟约 46 秒。
- `npm run test:e2e -- tests/e2e/automation-presentation.spec.ts -g '390px'` → **1/1 通过**。
- `Affected` 回归：完整 `automation-workspace.python.spec.ts` → **11/11 通过**，墙钟约 26 秒。
- `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `python3 scripts/check_governance.py`、`git diff --check`：通过。
- 本轮测试墙钟约 1.5 分钟，低于本轮总耗时 30%。

### 未执行／剩余风险

- T4 全量 Python／Web、打包、安全门禁和 Slice Final 验证仍由 B 在候选上验收。
- 记录已离开当前结果时的回退焦点由同一恢复逻辑覆盖，未另造记录消失场景。
- 完整 `automation-lifecycle.python.spec.ts` 与 `automation-create-dialog.python.spec.ts` 未执行；B 按 Task 指定筛选复核。
