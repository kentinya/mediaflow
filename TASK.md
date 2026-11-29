# Task PATCH-20261129-2 — OpenList 同挂载移动节奏与整理批次续行

用户已授权激活本独立修复。Developer 按本页 B 复核结果修正同一 Task，完成受影响检查后提交候选。
[Development Workflow §3.1](docs/development-workflow.md#31-independent-minor-bugs)

```text
Task ID: PATCH-20261129-2
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: be93c69259b515425d34525081042d79ac8130c9
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

激活前 `main` 的 HEAD 即上述 Task Base。工作区仅有 `TASK.md` 草案，暂存区干净，工作区与 Git 可写，治理检查通过。
上一独立任务 `PATCH-20261129-1` 的 B 验收记录见 `cebdc76d:TASK.md`。

### 目标与基线

用户明确了两项范围。OpenList 同挂载原生移动的等待由 OpenList 适配器负责，覆盖手动整理和自动整理。
逐文件技术失败后的安全续行覆盖各整理入口、Storage 和单项阶段。Files 沿用准备和确认，自动化沿用定时
计划及「运行一次」的授权，原 Task 内分别保留主文件与附件的执行证据。现有核验继续以目录缓存读取检查
目标存在、大小相符且源消失。后端逐项结果保留失败阶段和已知效果，原 Task 详情沿用现有结果、证据及恢复入口。
适用 `REQ-STO-002`、`REQ-ORG-007/008/010/012`、`V2-OPS-019/021`、`V2-AUTO-010/011/015` 和 `V2-TASK-012–014`。
[Requirements](docs/requirements.md) · [V2 Requirements](docs/v2-requirements.md) ·
[手动整理与任务详情](docs/product-experience.md#current--files-organize-overview-and-task-center-slice59-pass--closed) ·
[自动整理现行契约](docs/architecture.md#current--automation-intent-and-real-run-once-slice46-pass--closed)

用户现场批量整理 100 个文件时，回包成功但强刷后出现文件未移动或只完成其中一步。加上两段等待后
现场现象消失。基线已逐项串行，但换目录且改名的两次原生请求紧接执行，逐项结果核验只读目录缓存。
基线用 OpenList 客户端替身、真实 Worker 和 SQLite 复现了 A 实际移动后回包超时，A 结果记为效果未确认，
随后 B 通过检查进入处理状态，却被 A 留下的 Task 级变更标记拦在发请求之前。
`77251cea` 把等待挂在手动执行的适配器开关上。自动整理经过 `MediaOrganizerService` 和 `KernelTaskCoordinator`，
走单独的 `publish_scheduled_item_outcome`，其 Task 级标记仍只在特定效果已核实后解除。手动和自动 Worker
各有整轮异常收尾，需要区分已经结束的单文件技术故障与真正需要停止整个 Task 的故障。
[OpenList 适配器](mediaflow/infrastructure/openlist_storage.py) ·
[手动执行](mediaflow/application/manual_organize_execution.py) · [SQLite 调度](mediaflow/infrastructure/sqlite_runtime.py)

### 实施步骤与文件范围

1. **OpenList 适配器统一控制等待。** 同挂载原生移动成功回包后等 0.5 秒，再发改名请求。改名成功回包后
   等 0.5 秒，再返回给 OrganizerExecutor 做现有核验。只有一个原生请求的移动或改名在成功后等一次。
   Files 手动整理、同 Task 的合法继续、自动化定时和「运行一次」复用适配器里的同一规则。移除目前仅由手动
   整理开启的等待作用域。等待可注入，Worker 心跳和自动化每个后续变更的授权边界须保持有效。
   目录读取沿用 `refresh: false`。OrganizerExecutor 仍是变更入口，按原顺序执行核验、附件和已授权清理，
   单项落库后才执行下一个文件。保留原配置 pin、源指纹、能力、目标冲突、权限和锁检查。
   [OpenList 适配器](mediaflow/infrastructure/openlist_storage.py) ·
   [Storage 端口](mediaflow/domain/storage.py) · [OrganizerExecutor](mediaflow/application/organizer.py)
2. **按单文件结算并继续已获授权的独立文件。** 核对手动与自动的单项循环、结果落库、Task 调度及异常收尾，
   覆盖单文件源读取与前置检查、识别和元数据处理、规划、目标准备、移动或改名、其他已授权整理操作、核验、
   附件及来源清理。对已经返回的局部故障，保留失败阶段、已知步骤和效果确定性。A 移动超时后结束 A，
   跳过它的改名、回滚与最终核验。改名超时则记录移动已回包及中间位置。附件结果独立记录。
   由仍持有效 claim 的 Worker 原子提交该次尝试的结果和防重发证据，关闭 A 的执行占用。B 沿用同一 Task
   已有的确认或自动化授权，通过原前置检查即可运行。对于未进入变更的单项故障，按现有阶段和确定性记录。
   手动专用结果发布及自动通用结果发布均要覆盖，逐项处理时识别可隔离失败，避免批次级异常收尾吞掉兄弟项。
   [手动执行](mediaflow/application/manual_organize_execution.py) ·
   [共享整理流程](mediaflow/application/media_organizer.py) · [自动化执行](mediaflow/application/automation_definition_execution.py) ·
   [Task 协调器](mediaflow/application/task_runtime.py) · [Worker](mediaflow/application/manual_task_engine.py) ·
   [调度服务](mediaflow/application/task_scheduling.py) · [SQLite 实现](mediaflow/infrastructure/sqlite_runtime.py)
3. **保留未知效果和路径保护。** 用主文件及已尝试附件的实际源、最终目标和中间路径判断后续文件是否独立，
   一并保护相关来源清理。共用目录内路径独立的文件可继续，路径重叠或依赖 A 效果的项留待核对。
   已保存的未知效果和已经完成的变更均受防重发保护。调用仍运行、结果未能可靠落库、Worker 失去 claim、
   取消、权限失效或 Task 范围与配置无法证明时，按原有安全规则处理。保留 Task 级错误、单项结果和真实人工
   处理的差异。 [调度端口](mediaflow/domain/task_scheduling.py) · [持久化端口](mediaflow/domain/task_persistence.py)

### 前端页面影响

本 Task 的生产代码改动限于后端。用户继续使用现有 Files 手动整理入口和确认页、自动化入口及原 Task 详情，
沿用现有路由、布局、组件、样式、文案和交互。`web/` 的改动范围仅限浏览器测试及测试夹具。

执行中仍显示「正在整理文件」。每个文件的结果落库后，页面通过现有轮询更新处理进度和成功数。
文件 A 移动超时时，其结果沿用「效果未确认」。路径独立的文件 B 在原 Task 继续执行，核验成功并落库后
计入成功数。重新打开任务详情，仍可从现有入口查看各文件的结果、证据及下一步。
移动或改名的具体失败阶段由后端记录，通过持久化结果和现有任务结果 API 验收。浏览器用例复验原有
「效果未确认」、证据回读和进度更新，沿用现有页面字段、文案和交互。

### 验收条件

- [ ] 使用不计真实等待的测试时钟，从 Files 确认、自动化定时和「运行一次」各核对 OpenList 原生请求、两次
  0.5 秒等待及下一项顺序。覆盖只移动、只改名、中间路径冲突、源指纹变化和权限拒绝。获授权前 Storage 变更数为零。
- [ ] 分别模拟 A 已实际移动但回包超时，以及 A 未移动即超时。两个场景中 A 都只发一次移动，
  效果记录独立可查。已获授权且路径独立的 B 在同一 Task 发出请求。中间路径重叠的 C 及未获授权的项保持
  无变更。重开任务或重启 Worker 后核对 A 的历史与防重发，覆盖主文件与附件的改名超时。
- [ ] 在手动和自动批次分别注入逐文件读取/分析、规划/前置检查、移动/改名或其他存储变更、验证、附件和清理故障，
  核对每种已返回且可隔离的故障都独立结算，B 在原 Task 继续。至少用 Local Storage 目标写入故障验证续行
  与 OpenList 无关。覆盖手动专用和自动通用两种落库路径。另验证整批范围读取失败、配置或权限失效、取消、
  调用仍运行、失去 claim 或落库失败时保留既有安全结果和防重发证据。
- [ ] 100 个文件从一个目录分到三个不同目标目录，现有合法确认覆盖全部 100 项。实际请求逐项串行，
  目录读取全程为 `refresh: false`。在下一文件发请求前可读取上一文件已落库的结果，
  逐项成功计数由核验后的结果驱动。若目录读取显示目标缺失、大小不符、源仍存在，或上游读取失败，
  按现有失败处理记录逐项结果。
- [ ] 在现有 Files 确认页和原 Task 详情页走通本地 Python/SQLite/Worker 浏览器链路。核对 A 显示
  「效果未确认」，B 在原 Task 继续，B 的结果落库后现有轮询增加成功数。重新打开详情后，核对成功、
  核验未通过与效果未确认的文件仍有各自的实际证据及下一步。覆盖已执行附件的独立结果和
  清理授权。注入取消、Worker 失去 claim、单项核验前退出及落库中断，核对已发出的操作均受防重发保护，
  且不把未完成核验当成功。复验普通文件 Move、非 OpenList 的 Move 及计划的旧 pin。
- [ ] 核对候选 diff 中的 `web/` 变更仅涉及浏览器测试及测试夹具。

### 测试计划

**Developer 受影响检查**

- `.venv/bin/python -m unittest tests.test_openlist_storage tests.test_organizer tests.test_organizer_rollback tests.test_manual_organize_execution tests.test_manual_task_engine tests.test_source_directory_cleanup`
  覆盖原生请求节奏、缓存读取、逐项结果和 Files Worker 场景。
- `.venv/bin/python -m unittest tests.test_task_scheduling tests.test_task_scheduling_fencing tests.test_automation_task_admission tests.test_v2_automation_run_once tests.test_automation_authorized_execution_matrix tests.test_direct_file_transfers`
  覆盖自动化定时及「运行一次」的 Worker 结果发布、claim、取消、未知效果和普通移动回归。
- 从 `web/` 运行 `npm run build`，再运行
  `npm run test:e2e -- --config=playwright.openlist-metadata.python.config.ts tests/e2e/openlist-metadata.python.spec.ts`。
  使用本地 OpenList 测试桩和真实 API/SQLite/Worker 验证确认到结果回读。
- `.venv/bin/python scripts/check_governance.py` 与 `git diff --check`，并对变更文件运行相应格式和静态检查。

**B 独立验收**

- 在候选 SHA 上独立核对手动及自动整理共享 OpenList 等待、A 实际移动后回包丢失、跨 Storage 类型的单项故障隔离、
  同 Task 的 B 请求、主文件和附件中间路径保护、100 文件串行逐项结算和重启防重发。用上面的 OpenList Playwright
  命令及现有自动化入口验证页面旅程，使用本地服务和隔离测试目录。
- 运行适用的 [T4 全量、生产构建和安全门禁](docs/development-workflow.md#shared-full-regression-commands)，
  记录实际命令、结果、当前候选 SHA 和测试环境限制。Developer 交付受影响测试，B 执行全量验收。

### 范围边界

等待范围为 OpenList 的同挂载原生 Move／Rename。续行范围为手动、自动及其现有合法继续入口的整理批次，
适用于各 Storage 的单文件局部故障。普通文件操作若调用同一 OpenList 原生移动接口，验收其与适配器等待兼容，
沿用其独立的转移和结果发布机制。OpenList 跨挂载任务轮询、旧任务修复、配置界面、发布和部署属于独立范围。

### B 独立复核

```text
Reviewed: be93c69259b515425d34525081042d79ac8130c9..77251cea946c894419adfcb49152dd887098621a
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

B 复跑了 351 项受影响 Python 测试、现有 OpenList 真实 Python/SQLite/Worker 浏览器用例 1 项、Web 构建及
变更文件 Ruff 检查，均通过。构建仍有包体告警。候选差异仅含后端实现和 Python 测试，外加 Task 激活文档。
按早期返修流程，T4 全量门禁和其余验收场景留待修正后的候选。本地复现脚本及日志在
`.git/validation-evidence/77251cea/b-review/`。

- **B-01 · P1。** 以用户补充确认的范围为准。上轮把 Local Storage 的 B 成功继续当作越界，此项判定撤回。
  `local-scope-base.log`、`local-scope-candidate.log` 记录了候选通过手动落库让 B 继续的行为，保留为回归场景。
  返修补齐自动整理由共享结果发布到下一项的链路，并核对手动与自动的逐文件阶段及异常收尾。
  用真实 Worker 和 OpenList 测试桩覆盖移动前超时、移动后回包丢失，同时验证非 OpenList 的单项故障隔离。
- **B-02 · P1。** OpenList 已确认移动，改名超时时，测试桩中原名停在目标目录。现有结果仅报
  `OpenList move failed: timeout`，没有移动已回包的步骤和中间位置。将错误阶段、已回包的移动及可核对的
  中间位置写入已有结果证据，保持改名效果未确认。用现有 Task 详情核对落库和重开后的证据，并断言超时后
  当前项无重发、补偿和核验请求。复现见 `openlist-effects.log`。
- **B-03 · P1。** 同一测试桩上，主文件完成后字幕移动成功、改名超时，旧名 `first.srt` 停在目标目录。
  路径保护只包含字幕源和最终名 `Film.srt`，对仍可能占用的 `first.srt` 判定为无冲突。把已尝试附件的
  中间位置纳入同一保护范围，核对后续重叠项和涉及该路径的来源清理均无法写入，路径独立的项可以继续。
  保持附件结果独立，并用现有页面完成逐项回读。复现见 `openlist-effects.log`。

### B 独立复核 · 返修候选

```text
Reviewed: be93c69259b515425d34525081042d79ac8130c9..2a6adecfd6c211c7ef2caac39025da68d2239e35
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

B 独立复跑 413 项受影响 Python 测试，现有 OpenList 浏览器用例 1 项、Web 构建、变更 Python 文件
Ruff 检查及治理检查均通过。候选 `web/` 差异为空。下列四个故障注入用例复现了三个阻塞问题，
按照早期返修流程，T4 全量门禁和剩余验收场景在下一候选执行。复现脚本和日志位于
`.git/validation-evidence/2a6adecf/b-review/`。

- **B-04 · P1。** 「运行一次」在移动回包后的 0.5 秒内撤销执行权限，当前项仍发出改名请求并记为成功。
  在每个尚未发送的原生变更请求前复用现有实时授权和执行控制检查，覆盖改名及可能发出的补偿移动。
  检查拒绝时保留首个移动已回包的证据及中间路径，继续保护本项。测试覆盖定时和「运行一次」，
  在首个等待期间分别撤销权限、接受取消及失去 claim，断言其后原生变更数为零。
  [OpenList 适配器](mediaflow/infrastructure/openlist_storage.py) ·
  [OrganizerExecutor](mediaflow/application/organizer.py)
- **B-05 · P1。** 自动整理在 Local Storage 实际写入目标后抛出异常，A 的持久结果为 `none`，目标路径为空，
  执行占用已解除。区分进入 Executor 前的失败与进入变更边界后返回的未知效果。后者用原计划保留相关路径、
  已知步骤和防重发证据，随单项结果在有效 claim 下结算。测试覆盖真实写入后异常、同路径项受保护及
  独立 B 在原 Task 继续，并在重开后检查持久证据。Base 也可复现。
  [共享整理流程](mediaflow/application/media_organizer.py) ·
  [Task 协调器](mediaflow/application/task_runtime.py)
- **B-02 仍未通过 · P1。** 只改名时实际调用 `/api/fs/rename`，超时却标记为 `move`。自动整理的组合
  移动后改名超时已保留移动和中间路径，持久结果仍只有泛化的效果未确认信息。按实际原生请求标记失败阶段，
  将受控的失败阶段保留到后端逐项结果和附件证据。覆盖只改名和组合改名超时，通过持久化结果及现有
  任务结果 API 核对阶段和未知效果。浏览器用例复验既有页面行为。
  [OpenList 适配器](mediaflow/infrastructure/openlist_storage.py) ·
  [结果说明](mediaflow/application/failure_explanation.py)

### B 独立复核 · 第二次返修候选

```text
Reviewed: be93c69259b515425d34525081042d79ac8130c9..4a32cad8aff86a03b2d3ce48fb06641a62f83212
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

上轮四项独立复现通过。自动整理在等待期间撤权会停止改名，Local 目标写入后异常会保留未知效果和目标路径，
只改名和组合改名超时均记录了原生改名阶段。121 项直接受影响的 Python 测试、现有 OpenList 真实浏览器用例、
Web 构建及 Python 静态检查通过。候选 `web/` 差异为空。四项新复现留在
`.git/validation-evidence/4a32cad8/b-review/`。T4 全量验收以修正后候选为准。

- **B-04 · P1，手动入口。** Files 经真实确认进入 Worker 后，首个 OpenList 原生移动回包。此时接受取消，
  或替换当前 claim 的令牌与代数，随后仍观察到新发出的改名请求。失去 claim 的复现还显示原 Worker 无法发布
  该次结果。让手动执行在尚未发出的原生改名及补偿移动前复用 claim、取消和 Storage 锁检查。仍可在有效
  claim 下落库时，保留已回包的移动及中间路径。失去 claim 时沿用既有围栏和防重发，保留待核对证据。
  用真实 Files 确认、Worker 和 SQLite 复现两项控制，断言后续原生请求数为零。
  [手动执行](mediaflow/application/manual_organize_execution.py) ·
  [OpenList 适配器](mediaflow/infrastructure/openlist_storage.py)
- **B-05 · P1，来源清理阶段。** 原 Task 自动整理已验证 A 的主文件移动，随后清理两个获授权的文件。
  第一个删除回包，第二个实际删除后模拟回包超时，A 的清理为部分完成，效果却记录为 `verified_complete`，
  缺少未确认删除的路径。第二个删除若抛出意外异常，A 的记录丢失主文件成功、目标路径及清理证据，
  效果写为 `none`。两个场景下独立 B 都继续成功，Base 也可复现证据问题。在来源清理的单项边界记录
  已确认删除和仍未确认的删除路径，保留主文件已核验及目标证据，让后续路径保护消费未知清理效果。
  覆盖手动和自动 Worker，验证与未知清理路径重叠的项受保护，独立 B 在原 Task 继续，重开后证据仍可读。
  [OrganizerExecutor](mediaflow/application/organizer.py) ·
  [路径保护](mediaflow/application/mutation_paths.py)
