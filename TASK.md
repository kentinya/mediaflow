# Task PATCH-20261129-2 — OpenList 同挂载手动整理修复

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

操作员从「文件」选择资源库文件，完成准备并明确确认本批整理。在打开的原任务详情中查看实际进度，
逐个核对主文件、附件及结果证据。每个文件执行后立即沿用原有核验，以目录缓存读取检查目标存在、
大小相符且源已消失，并逐项发布结果。超时或核验未通过时，在原任务详情显示发生阶段、已知效果，
以及检查源、最终目标和适用的中间位置的下一步。
适用 `REQ-STO-002`、`REQ-ORG-007/008/010/012`、`V2-OPS-019/021` 和 `V2-TASK-012–014`。
[Requirements](docs/requirements.md) · [V2 Requirements](docs/v2-requirements.md) ·
[手动整理与任务详情](docs/product-experience.md#current--files-organize-overview-and-task-center-slice59-pass--closed)

用户现场批量整理 100 个文件时，回包成功但强刷后出现文件未移动或只完成其中一步。加上两段等待后
现场现象消失。基线已逐项串行，但换目录且改名的两次原生请求紧接执行，逐项结果核验只读目录缓存。
基线用 OpenList 客户端替身、真实 Worker 和 SQLite 复现了 A 实际移动后回包超时，A 结果记为效果未确认，
随后 B 通过检查进入处理状态，却被 A 留下的 Task 级变更标记拦在发请求之前。
[OpenList 适配器](mediaflow/infrastructure/openlist_storage.py) ·
[手动执行](mediaflow/application/manual_organize_execution.py) · [SQLite 调度](mediaflow/infrastructure/sqlite_runtime.py)

### 实施步骤与文件范围

1. **限定入口和原生请求节奏。** 只在 Files 手动整理已确认批次中的 OpenList 同挂载原生 Move 启用。
   保留已确认计划、原配置 pin、逐项源文件指纹、能力、目标冲突、权限和锁检查。需要移动又改名时，
   同步移动成功回包后等 0.5 秒，再改名，改名成功回包后等 0.5 秒，再做该文件的原有核验和结果落库。
   单步移动或改名走原生单个请求，在其成功回包后等待一次。目录读取使用现有 `refresh: false`，
   主文件核验、附件处理和已授权源目录清理沿用现有顺序。当前项结算后进入下一项。
   等待使用可测试的注入时钟或等待函数，保持 Worker 心跳及取消安全边界。
   只有 OrganizerExecutor 能发起 Storage 变更。
   [OpenList 适配器](mediaflow/infrastructure/openlist_storage.py) · [OrganizerExecutor](mediaflow/application/organizer.py)
2. **记录已结束调用并继续独立文件。** 主文件的源路径、最终目标及改名前的中间路径都参与路径保护，
   附件用实际计划路径。A 的移动超时后，跳过 A 的改名、回滚和移动结果核验，
   保留原失败记录、已知步骤及效果未确认状态。只有原调用已返回、结果已落库且 Worker 仍持有有效
   claim 时，才关闭 A 的执行占用。A 的防重发证据及路径保护继续有效。已确认且路径独立的 B
   在同一 Task、同一次确认下通过现有前置检查即可发出请求。使用相同文件路径或依赖 A 效果的项
   按现有证据拒绝或留待核对，共用目录本身可以继续。来源清理也须避开 A 未确认效果涉及的路径。
   遇到结果落库失败、调用未结束或失去 claim 时走既有安全收尾。
   [手动执行](mediaflow/application/manual_organize_execution.py) ·
   [调度服务](mediaflow/application/task_scheduling.py) · [SQLite 实现](mediaflow/infrastructure/sqlite_runtime.py) ·
   [调度端口](mediaflow/domain/task_scheduling.py) · [持久化端口](mediaflow/domain/task_persistence.py)

### 前端页面影响

本 Task 的生产代码改动限于后端。用户继续使用现有 Files 手动整理入口、确认页和原 Task 详情页，
沿用现有路由、布局、组件、样式、文案和交互。`web/` 的改动范围仅限浏览器测试及测试夹具。

执行中仍显示「正在整理文件」。每个文件的结果落库后，页面通过现有轮询更新处理进度和成功数。
文件 A 移动超时时，其结果沿用「效果未确认」。路径独立的文件 B 在原 Task 继续执行，核验成功并落库后
计入成功数。重新打开任务详情，仍可从现有入口查看各文件的结果、证据及下一步。

### 验收条件

- [ ] 使用不计真实等待的测试时钟，核对每个文件的原生请求、两次 0.5 秒等待及下一项顺序，覆盖
  只移动、只改名、中间路径冲突、源指纹变化和权限拒绝。确认前 Storage 变更数为零。
- [ ] 分别模拟 A 已实际移动但回包超时，以及 A 未移动即超时。两个场景中 A 都只发一次移动，
  效果记录独立可查。已确认且路径独立的 B 在同一 Task 发出请求。中间路径重叠的 C 及
  未获本次确认的项保持无变更。重新读取任务或重启 Worker 后，核对 A 的历史与防重发。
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

- `.venv/bin/python -m unittest tests.test_openlist_storage tests.test_organizer tests.test_organizer_rollback tests.test_manual_organize_execution tests.test_manual_task_engine`
  覆盖原生请求节奏、缓存读取、逐项结果和 Files Worker 场景。
- `.venv/bin/python -m unittest tests.test_task_scheduling tests.test_task_scheduling_fencing tests.test_direct_file_transfers`
  覆盖 claim、取消、未知效果和普通移动回归。
- 从 `web/` 运行 `npm run build`，再运行
  `npm run test:e2e -- --config=playwright.openlist-metadata.python.config.ts tests/e2e/openlist-metadata.python.spec.ts`。
  使用本地 OpenList 测试桩和真实 API/SQLite/Worker 验证确认到结果回读。
- `.venv/bin/python scripts/check_governance.py` 与 `git diff --check`，并对变更文件运行相应格式和静态检查。

**B 独立验收**

- 在候选 SHA 上独立核对 A 实际移动后回包丢失、同一 Task 的 B 请求证据、中间路径冲突、
  100 文件串行处理并逐项结算，以及重启防重发。用上面的 OpenList Playwright 命令验收原生页面旅程，
  使用本地服务和隔离测试目录。
- 运行适用的 [T4 全量、生产构建和安全门禁](docs/development-workflow.md#shared-full-regression-commands)，
  记录实际命令、结果、当前候选 SHA 和测试环境限制。Developer 交付受影响测试，B 执行全量验收。

### 范围边界

本次修复授权覆盖已确认的 Files 手动整理和同步 OpenList 同挂载原生 Move。
OpenList 跨挂载任务轮询、普通文件操作、自动化整理、其他 Storage、旧任务修复、配置界面、发布和部署
属于独立范围。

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

- **B-01 · P1。** 用真实 API/Worker/SQLite 和临时 Local Storage 在确认两项整理后注入 A 的目标写入超时。
  Base 只尝试 A，候选还尝试 B 的写入并实际移走 B。两版的 A 都保留「效果未确认」。将关闭本次变更占用、
  继续兄弟项的例外限定到已确认的 Files OpenList 同挂载原生移动。使用当前调用返回且同一项结果在有效 claim
  下落库的证据，保留其他 Storage、操作和调用失败原有的安全收尾。验收时对照 `local-scope-base.log`、
  `local-scope-candidate.log`，并用真实 Worker 和 OpenList 测试桩覆盖移动前超时、移动后回包丢失两种情况。
- **B-02 · P1。** OpenList 已确认移动，改名超时时，测试桩中原名停在目标目录。现有结果仅报
  `OpenList move failed: timeout`，没有移动已回包的步骤和中间位置。将错误阶段、已回包的移动及可核对的
  中间位置写入已有结果证据，保持改名效果未确认。用现有 Task 详情核对落库和重开后的证据，并断言超时后
  当前项无重发、补偿和核验请求。复现见 `openlist-effects.log`。
- **B-03 · P1。** 同一测试桩上，主文件完成后字幕移动成功、改名超时，旧名 `first.srt` 停在目标目录。
  路径保护只包含字幕源和最终名 `Film.srt`，对仍可能占用的 `first.srt` 判定为无冲突。把已尝试附件的
  中间位置纳入同一保护范围，核对后续重叠项和涉及该路径的来源清理均无法写入，路径独立的项可以继续。
  保持附件结果独立，并用现有页面完成逐项回读。复现见 `openlist-effects.log`。
