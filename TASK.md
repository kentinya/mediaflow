# Task 66.5 · 运行一次的队列满与任务不存在反馈

依据已提交的 [Slice 66](SLICE.md#a-final-review--fix-required) A66-01、Outcome 4／5、AC-01。
沿用 [开发流程](docs/development-workflow.md#6-test-levels)、`V2-AUTO-015` 及[执行合同](docs/architecture.md#automation-and-unattended-execution)。
既有 Task 66.1–66.4 交接见 `6afdfc9a:TASK.md`；A 复核及原始证据见 `5e56027a:SLICE.md`。

```text
Task ID: 66.5
Task Type: SLICE
Parent Slice: 66
Status: FIX REQUIRED
Task Base: 5e56027a605e3af5c9929b14d1af5432168ab8dc
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
```

## 目标与范围

管理员从正式登录经侧栏进入「自动化」，对一条任务明确确认「运行一次」。
队列满或所选任务已被另一页移除时，旧确认卡收起，显示固定稿的明确拒绝提示；管理员可关闭提示，按清单的当前状态继续操作。
拒绝不算受理，关闭提示、读回或取消不重发。保留换版拒绝已验收的紧凑提示。

`AutomationListPage.tsx` 的提交回执分支当前把所有明确拒绝送入 `showLifecycleFeedback`。
该样式在 `AutomationSuccessToast.tsx` 和 `styles.css` 固定为紧凑两列、× 图标、无关闭按钮和约 4 秒；适用于换版，不适用于 A66-01 的两种回执。

## 开发指导

1. 在 `AutomationListPage` 的运行一次回执分支，使用真实状态及错误码识别 `409 queue_full` 和 `404 run_once_rejected`。
   两种回执复用已有的 `showFeedback(message, "error")` 和原文案，不复制提示组件、样式或计时。
   `definition_changed` 继续走 `showLifecycleFeedback`，其他回执及非本功能调用方保持原行为。
2. 保留提交锁、收卡、现有清单读取时点和键盘回焦。队列满保留原行与定时任务；任务不存在读回后移除旧行，
   有相邻行回相邻「运行一次」，无相邻行回「新建自动化任务」。关闭提示仅影响提示，不触发 POST。
3. 复用 A 已走通的正式旅程及现有原生 spec。队列满：从系统设置保存队列上限 1，保留隔离夹具中已有的一条等候的定时任务，
   对另一条定义确认运行。任务不存在：一页打开卡，另一页从同一行移除，然后回旧卡确认。
   不拦截合成这两种业务拒绝；保持已有换版定向与回焦用例。

## 验收

- 队列满：一次 POST，真实 `409 queue_full`，无 Task ID、无新增受理；「当前整理任务已满，本次提交未受理。」。
  收卡后同一行仍可操作，已有等候任务不变；再次开卡取消不写入。
- 任务不存在：一次 POST，真实 `404 run_once_rejected`，无 Task ID、无新增受理；「这项任务已不存在，本次提交未受理。」。
  清单自动读回，旧行消失，键盘可从恢复焦点继续选择；开卡及取消不写入。
- 两种提示同固定稿 `#preview` 各自状态比对：深色 1482×460 稳态为 335×54，距右 18px、距顶 70px，
  左侧 !、右侧可键盘操作的「关闭提示」，不抢焦；不悬停或聚焦时约 6 秒退场。
  明暗主题和 390×520 按固定稿实际布局核对位置、断行、关闭、进退场及「新建自动化任务」可达性。
- 换版仍为右上紧凑 ×、无关闭按钮、约 4 秒；两页换版后重开读到当前上限，取消不重发。
  保持成功「已受理」和未知超时反馈、移除及保存既有行为。

## 测试

### Developer — affected tests

- 在 `web/` 跑 `npm run test -- run AutomationListRunOnce.test.tsx AutomationSuccessToast.test.tsx`，覆盖真实回执映射对应的呈现、
  可关闭的 6 秒提示及换版紧凑 4 秒。跑 `npm run typecheck`、`npm run build`。
- 将上述两条真实原生旅程加入或扩展在 `automation-run-once.python.spec.ts`，标注 `[Task66.5]`。
  跑 `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-run-once.python.spec.ts --grep 'Task66[.]5|a stale Run once card reads the updated inventory'`。
  检查原请求次数、读回、回焦、按钮关闭和自动退场；交接命令、实际结果、源码 SHA。

### B — acceptance and full regression

- 独立审查完整 Task Base..候选。以生产资产和真实 Python／SQLite／Local 夹具复现两条正式旅程；复用 A 的
  `refusal-parity.cjs` 对照固定稿，覆盖矮窗、窄窗和明暗主题。核对动画完成后的尺寸、文案、定位、入口与键盘、提前关闭及自然退场。
- 执行[适用 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。原生套件按 spec 隔离 Active 和记录夹具；
  保留原始日志，按执行输入证明可复用的结果。PASS 后复评全部 Outcome 并重新提交 Closure Packet 给 A。

## 不在范围

不改后端、权限、配置、队列、Scheduler／Worker、原请求证据或执行记录；不修改固定稿、不调整其他拒绝和其他页面，
不重做或关闭本 Slice。

## B 复核 · FIX REQUIRED · 2026-12-13

已审查 `5e56027a605e3af5c9929b14d1af5432168ab8dc..2de3a11fe74e4745883c28baaea87bcc70278bc9`。
P1：队列已满、另一页先移除这两种拒绝的提示与确认卡同时开始动；固定稿在确认卡退场的 160 ms 内保持提示不可见，随后才淡入。
两条真实旅程分别返回一次 `409 queue_full` 和 `404 run_once_rejected`，未受理任务。宽提示的位置、尺寸、文案和约 6 秒
自动退场已对上。类型检查、生产构建、19 条组件测试和运行一次原生套件 18 条通过（含换版、移除后回焦、关闭和取消不重发）。
在此阻塞修正后再完成 T4；对照和原始日志保存在 `.git/validation-evidence/2de3a11fe74e4745883c28baaea87bcc70278bc9/b-review/`。

### Developer — 同一 Task 的修正指导

1. 这两种宽拒绝继续复用现有提示。在确认卡退场时，让它们复用 `styles.css` 已有的 160 ms 进场延迟；只扩展这条样式的适用范围，
   不给宽提示套保存样式，不改请求、读回、回焦或 6 秒计时，也不改变换版的紧凑提示和减动效行为。
2. 扩展 `automation-run-once.python.spec.ts` 两条现有 `[Task66.5]` 正式旅程，核对确认卡退场时宽提示尚未开始淡入、
   退场后提示出现。保留真实拒绝、单次 POST、无新增受理、关闭和回焦断言。运行本 Task 的受影响测试和生产构建，交接实际结果及 SHA。

## B 复核 · FIX REQUIRED · 进场延迟越界

已审查 `5e56027a605e3af5c9929b14d1af5432168ab8dc..199b7f21cf03a3801a21a355c490639c1b5ec60e`。
两种「运行一次」拒绝已和固定稿一致：确认卡退场时提示不可见，收卡后显示；明暗主题、矮窗与窄窗、键盘关闭及约 6 秒自动退场均已复验。

**阻塞：** 管理员在「自动化」打开一项任务的编辑卡，修改名称，另一页移除该项，然后回旧卡点「保存」。真实服务返回一次 `PUT 404`，
未保存；原本随收卡开始淡入的「本次未保存」现在也等待 160 ms。`199b7f21` 将延迟扩展给所有共享提示，改变了不在本 Task 范围内的编辑拒绝。

**开发指导：** 保留保存样式原有的延迟，只将本次新增的两种「运行一次」宽拒绝纳入同一条时序规则。其他调用方不变，不另建计时。
复跑两条 `[Task66.5]` 用例，并沿用原生的「另一页移除后旧编辑卡保存」旅程，核对「本次未保存」不套用新延迟。

生产构建、静态检查、18 条运行一次和 23 条新建／开卡原生用例、wheel 安装及 Docker 安全烟测通过；确认阻塞后停止未完成的 T4。
逐帧记录及日志：`.git/validation-evidence/199b7f21cf03a3801a21a355c490639c1b5ec60e/b-task66.5/`。
