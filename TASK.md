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

待独立 B 评审。
