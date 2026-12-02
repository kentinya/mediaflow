# Task PATCH-20261202-1 — 自动化页弹卡、操作反馈与执行记录

用户授权以离线稿 V7 激活本独立修复。Developer 按本 Task 实施，完成受影响验证后交 B 独立复核。

```text
Task ID: PATCH-20261202-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: c5cb219bfff8ce55ce06879934af9a9e818c64d5
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

**A 范围裁定：完整 V7 可纳入本独立修复。** 用户授权本轮由同一助手以 A 身份作范围裁定；
依据 [独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)，不创建或重开 Slice。
这些改动调整现有运维操作的入口、提交时机和反馈，不新增业务能力，也不放宽发布、运行或移除授权。

本 Task 的目标约定：

- `V2-AUTO-002/014`：自动化 Web 列表「复制」先打开按已保存值预填的可编辑卡；点击「保存」才发布一个停用副本。原 API 调用兼容，源任务和授权不变。
- `V2-AUTO-004/011/015`：仅替换自动化 Web 列表“行按钮直接提交、无二次确认”的交互；改为「运行一次 → 确认运行」后提交同一个受理命令。确认前不分析、不授权、不入队；不增加受理后的二次执行门槛，不改变 API／CLI、手动整理或定时运行。
- `V2-AUTO-006`：保留一个可键盘操作的展开按钮，放在定义列；取消独立「操作」列并支持整行点击。记录证据、统计、故障恢复与读权限不变。

本裁定不改写基线的 CURRENT 或历史验收；交付时按实际实现同步现行需求、产品旅程和受影响的架构说明。B 仍按 T4 独立验收。

基线：规划前 `main` 与 `origin/main` 同指上述 Base，工作区和暂存区干净；激活前仅有本 Task 草案，治理检查通过。
上一独立修复的验收保留在 [PATCH-20261201-4](https://github.com/kentinya/mediaflow/blob/6219f892ec78ff40f749c093ef32e5a284ffa985/TASK.md)。
基线 Web 专项：下列 5 个 Vitest 文件共 71 个用例通过（有 jsdom `window.scrollTo` 提示）。
设计参考：本机 `.git/validation-evidence/patch-20261202-1-design/MediaFlow-自动化页-离线设计稿-V7.html`，
SHA-256 `91f16e9d38983342fe0f37511a59ad6c3076283a90b9bfc166f426d0836ec385`。
V7 的样式和交互为参考；演示场景、数据和模拟时序不进入产品。

### 目标与基线差异

在「自动化」原列表内完成任务配置、单次运行和移除，并在「执行记录」原地查看同一次执行的证据。反馈不挤动列表，失败和待核对仍有明确入口。

- [执行记录与最近结果](web/src/features/operations/AutomationInventory.tsx)：记录详情由「操作」列按钮控制；任务列表的「最近结果」当前已是普通状态标签，保留此行为。
- [共用表单字段](web/src/features/operations/AutomationDefinitionFormFields.tsx)：保留三个分区的可见标题，间隔控件未按 V7 合并布局。
- [任务列表](web/src/features/operations/AutomationListPage.tsx)：复制与运行一次由行按钮直接提交；保存使用页内成功提示，复制／运行受理另有行内或列表常驻反馈。现有“直接复制”后端只接收所见 Active 身份，不接收修改后的副本表单。
- [编辑卡](web/src/features/operations/AutomationEditDialog.tsx)：编辑时读取移除影响，靠卡内复选框确认并发送 DELETE；没有独立的列表移除卡和这次移除未知结果的持久核对入口。

适用约束：[V2-AUTO-001/002/004–006/010–016](docs/v2-requirements.md#automation-workspace-requirements--current-slice-43-pass--closed)、
[当前旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)、
[当前契约](docs/architecture.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)；
沿用 `V2-UX-004/013`、`V2-TASK-012–014`。T4 覆盖副本发布、移除及运行请求的权限、并发与不重复提交。

### 实施步骤

1. 在 `AutomationInventory` 和 `RecordsTab` 移除执行记录的「操作」列。定义格放带展开状态的原生按钮，整行点击同步展开／收起，详情就在该行下方；不改变表格语义、分页筛选、记录归属和时间／结果读法。任务列表的「最近结果」继续只显示状态。
2. 在共用字段卡删除「基本信息与来源」「运行时间」「处理限制与启用状态」的可见标题，保留可访问分组名称；间隔数值和单位紧邻同一行。沿用字段校验、目录浏览、后端时间预览、显式启用、退出保护和深链。
3. 复制参照整理规则：打开共享表单，从已有 `copy-candidate` 只读投影带入已保存值和新身份，名称为「原名称（副本）」并可修改，复制保存时只能停用，后续启用仍走普通编辑。只在「保存」提交一次。优先复用现有 checked Copy 发布链路；若需接收编辑后的候选，仅做兼容原请求的扩展并继续校验同一来源／所见 Active、候选身份、停用及原权限。变更审计和核对必须绑定实际提交的候选，不为省接口把它伪装成普通新建或先创建后编辑。原 Copy 接口及留存待核对请求继续有效。
4. 运行一次打开确认卡，显示已保存的任务名、资源库、来源范围和实际单次上限（任务配置上限与现行 Run once 上限取较小值）；「取消」为默认焦点，「确认运行」才调用现有受理链路。确认用弹卡所见的定义／Active 且继续以后端为准；发生变更时重新读取并请用户复核，不自动采用新版本提交。用既有请求身份核对未知结果，受理后提供「查看本次任务」的精确入口，定时计划不变。
5. 从列表增加「移除」，删除编辑卡里的旧移除区。复用整理规则的紧凑确认样式和自动化的 `removal-impact` / checked DELETE。影响未读到、引用阻塞或权限不满足不显示可执行确认；并发拒绝重读影响再决定。未知响应保留对象、操作者及观察基线，只核对不重发；使用确切 Active 对象读回而非当前筛选页的缺行。区分「当前已不在 Active」和「证明是本次移除」；现有 publication-intent 不支持 remove，不得拿它当作已有精确证明。在需要补证据时只扩展既有核对链，不改移除事务、权限或历史。
6. 新建（含创建并启用）、编辑、复制、移除成功及运行受理均改为 OpenList 风格的右上角短暂提示；参考已交付的存储成功提示。仅替换普通成功反馈，保留拒绝、未知、历史发布与当前状态不同、列表读取失败等可处理提示。用服务结果及读回描述真实状态，不把未刷新或不可读当作被筛掉；保留精确任务和副本入口（副本入口可随 toast 展示）。不推广全站改造。

### 验收标准

- [ ] 「执行记录」只有定义、结果、开始（本地时间）、结束（本地时间）、条目五列。点同一记录展开／再点收起，键盘 Enter/Space 可操作，不挤到外页；完成、失败、等待中均保留真实证据。任务列表最近结果无下划线、无操作入口。
- [ ] 新建／编辑／复制卡无上述三个标题；间隔数值和单位在桌面及 390px 同行且可操作。创建默认停用，显式启用为一次 checked 发布；编辑保持原身份。复制打开、取消都不写；保存只创建一个实际提交的停用副本，不改变源任务，也不继承运行授权。
- [ ] 运行确认前无受理请求；取消、Escape 或关闭不创建任务，确认至多受理一个且不改定时；任务配置上限超过 100 时，卡片不把配置值标成实际单次上限。「查看本次任务」只打开原 Task；等待中不等于文件成功。引用阻塞／影响读取失败均不能移除；已确认移除停止后续定时及未执行的定时效果（在安全边界），不回滚已完成文件操作，记录与审计保留。
- [ ] 正常成功返回原筛选／有效分页和滚动位置，恢复触发焦点（目标已消失时回到可见列表控件）；成功无常驻横幅、行内成功块或二次弹卡。右上角提示不抢焦点，约 6 秒退场，可手动关闭，悬停／聚焦暂停。两种主题、桌面／390px／矮窗、减少动态效果下可读，不挡必需操作。
- [ ] 无效输入、权限拒绝、并发变化、网络中断／已提交但回复丢失分别给出真实状态和下一步。页刷新／重开后仍可核对原提交；筛选不丢核对入口，换账号不串结果。未证明前不报成功、不生成第二个副本／Task、不重复 DELETE。先前成功、别的对象或他人发布不可冒认成本次结果。保留 API 旧调用及现存待核对兼容。

### 验证计划

**Developer — 新增／修改与直接受影响测试。** 在现有用例内补充上面的交互及请求计数，验证卡片取消、双击、不同对象结果、错误与原请求核对，不能只改断言文案。

```sh
# cwd: web/
npm run test -- run src/features/operations/{AutomationWorkspaceReadModel,AutomationCreateDialog,AutomationLifecyclePage,AutomationListCopy,AutomationListRunOnce}.test.tsx
npm run typecheck
npm run build
npm run test:e2e -- tests/e2e/automation-presentation.spec.ts
# cwd: repo root（涉及副本发布或移除核对的应用/API 扩展）
.venv/bin/python -m unittest discover -s tests -p 'test_v2_automation_lifecycle.py'
.venv/bin/python -m unittest discover -s tests -p 'test_automation_definition_publication.py'
git diff --check
```

**B — 独立验收与完整回归。** 在精确候选上执行 [T4 全量门禁](docs/development-workflow.md#shared-full-regression-commands)；
另用实际 Python／临时 SQLite／真实 Web 构建验证失响应后重开、别的操作者发布、引用阻塞及已启用定义移除后的历史和 Worker 边界。比对两种主题的桌面、窄屏截图与键盘操作。原生专项命令：

```sh
# cwd: web/（使用构建好的前端）
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-{create-dialog,lifecycle,run-once,workspace}.python.spec.ts
```

### 非目标

不改 Scheduler、Worker、文件执行或状态／成功率规则，不增队列、数据库结构、全站提示系统或旧 Web 路由；不改整理规则、OpenList 或存储管理自身交互。不发布、不部署。已验收 Slice、Roadmap 和 Progress 保持不变。

### Developer Handoff — READY FOR B REVIEW

- 实施：可编辑副本卡、运行确认卡、列表移除确认与只读核对、五列执行记录就地展开、右上角短提示，以及复用原发布／运行／移除命令的兼容后端扩展。
- Web 受影响专项：7 个交互测试文件 71 个用例、2 个模型／表单测试文件 32 个用例通过；`npm run lint`、`npm run typecheck`、`npm run build` 通过。构建保留既有单包超过 500 kB 的提示。
- 展示门禁：`automation-presentation.spec.ts` 10 个用例通过；真实 Python 自动化 Harness 的 6 个关键旅程通过。
- 后端专项：`test_v2_automation_lifecycle.py` 41 个用例、`test_automation_definition_publication.py` 50 个用例通过。
- 未执行：B 所有的 T4 全量门禁与完整原生验收矩阵；本候选不声明 Task PASS。

### B 独立复核 — FIX REQUIRED

复核范围：`c5cb219bfff8ce55ce06879934af9a9e818c64d5..f15831e7bb74589485fbc22c9885eda0a1a1568c`。

1. **P1 — 复制／移除的未知结果过早解除。** 修正 `AutomationCopyDialog`、`AutomationListPage` 和 `AutomationRemovalDialog` 的核对逻辑：完整扫描里没有找到记录，只代表本次读取时没找到，不证明原请求未提交。只有取得原请求确定未提交的证据才允许用户重新发起；否则保留待核对状态和只读入口。补齐「首次核对早于原请求入审计 → 原请求随后发布 → 再核对得到原结果」用例，断言全过程只发送一次 POST／DELETE。
2. **P1 — 复制核对可能把另一个草稿当作本次成功。** 可编辑复制的核对证据须绑定实际提交的原请求及冻结候选，不能只匹配操作者、来源、Active 基线和副本 ID。成功提示只能使用已核实的副本事实，不得读取重开卡片时重新生成的表单名称；历史发布与当前状态分别核对。保留旧 Copy 请求和已有待核对记录的兼容路径。补同账号双标签页、同源同基线、不同草稿的回归：A 发布成功、B 被拒但未收到响应，B 不得把 A 的副本认作本次结果。

B 实跑：`python3 scripts/check_governance.py` 和 `git diff --check c5cb219b..f15831e7` 通过。两个 Vitest 复现失败：复制 POST／移除 DELETE 均期望 1 次、实测 2 次。真实 Python API／临时 SQLite 复现失败：A 返回 200、B 返回 409，随后 B 核对却得到 `committed: true`。复现脚本和日志保存在 `.git/validation-evidence/f15831e7/b-automation-review/`。

Next: B REVIEW THE FIX CANDIDATE。复核上述两项 P1、精确候选执行 T4 全量门禁与完整原生验收。

### Developer Fix Handoff — READY FOR B REVIEW

- 源码：实现 `49ca683da8ff20de48dbf573e76b592511671e4a`，位于 Task Base
  `c5cb219bfff8ce55ce06879934af9a9e818c64d5` 之后。工作区无未提交业务文件，未推送。
- P1-1：复制和移除的空证据读取不再解除待核对状态；原请求随后入审计时，可再次核对得到原结果。
- P1-2：可编辑复制在冻结候选后生成并持久保存单次 `requestId`，随 POST 进入持久命令证据；核对按
  principal、来源、Active 基线、副本 ID 和 `requestId` 精确匹配。成功名称来自已核对候选，
  当前保存状态单独读取。仅凭副本 ID 的旧待核对记录保持只读未知，不冒认另一草稿的发布。
- Web 受影响回归：7 个文件 91 个用例通过。新增空证据保持及随后发布、同入口复制/移除恢复用例。
- Python 专项：`test_v2_automation_lifecycle.py` 43 个用例、`test_automation_definition_publication.py`
  50 个用例通过；B 的 `repro_copy_identity.py` 复现通过。
- 质量与展示：`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `automation-presentation.spec.ts` 10 个用例、Ruff、治理检查和 `git diff --check` 通过。
  Vitest 仍输出既有 jsdom `window.scrollTo` 提示；构建仍有既有单包超过 500 kB 提示。
- 本轮新增/修改测试命令报告的执行时间合计约 2 分 10 秒，低于本轮总用时的 30%。
- 未执行：B 所有的 T4 全量门禁、完整 Python 原生 Playwright 矩阵及双浏览器/双主题验收。
  既有仅含 `candidateId` 的待核对记录无法证明同 ID 不同草稿属于哪次请求，会安全停留为未知；
  新提交使用 `requestId` 可精确核对。本交接不声明 PASS。

### B 返修复核 — FIX REQUIRED

复核范围：`c5cb219bfff8ce55ce06879934af9a9e818c64d5..0a34907352423220fdde6572fc58b425ec4ef094`。
实现 `49ca683da8ff20de48dbf573e76b592511671e4a` 后仅变更 `TASK.md`。

- **上一轮两项 P1 的复现已通过。** B 实跑复制、移除和 toast 现有 Vitest 专项（3 文件、12 例），包含空证据继续待核对、随后确认原写入。真实 Python API 专项 43 例、上一轮双草稿复现 1 例通过，覆盖有请求标识的精确核对与仅副本 ID 的旧记录。治理与候选 diff 空白检查通过。
- **P1 — 成功提示仍在悬停或聚焦时会自动关闭。** `AutomationSuccessToast.tsx:29–69` 共用一个暂停布尔值，鼠标离开即恢复计时，即使「查看本次任务」仍持有焦点；焦点离开也会在鼠标仍悬停时恢复计时。B 的两个组合交互复现均失败（预期不关闭，实测关闭一次）。独立跟踪悬停和焦点是否在提示内；任一仍存在就保持暂停，两者都离开后按剩余时长退场。保留手动关闭，补齐两个交错顺序及最终正常退场的回归。

证据：`.git/validation-evidence/0a349073/b-automation-review/`（专项日志和 toast 复现）。
Next: B REVIEW THE TOAST FIX。B 对精确候选继续 T4 全量门禁与完整原生验收。

### Developer Toast Fix Handoff — READY FOR B REVIEW

- 源码：实现 `7ee2e6af72e9a6bee98a955a7525747547e4e522`，位于 Task Base
  `c5cb219bfff8ce55ce06879934af9a9e818c64d5` 之后。仅修改
  `AutomationSuccessToast.tsx` 及其测试；未推送。
- 修正：hover 与 toast 内焦点分别记录；任一仍存在即暂停，两项都消失后按剩余时长继续。
  手动关闭保留。回归覆盖焦点保留、hover 保留两种交错顺序、正常 6 秒退场及手动关闭。
- Web 受影响回归：`AutomationSuccessToast.test.tsx` 4 例、`AutomationListRunOnce.test.tsx`
  10 例通过。Vitest 实跑合计约 7 秒；列表用例保留既有 jsdom `window.scrollTo` 提示。
- 质量检查：`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `git diff --check` 通过。构建保留既有单包超过 500 kB 提示。
- 未执行：B 所有的 T4 全量门禁、完整 Python 原生 Playwright 矩阵及双主题浏览器验收。
  既有仅含 `candidateId` 的待核对复制记录仍安全停留为未知。本交接不声明 PASS。

### B T4 复核 — FIX REQUIRED

复核范围：`c5cb219bfff8ce55ce06879934af9a9e818c64d5..e38ff0af6ce86bb4475ae52408effd55b3aff9d9`。

- **已验证修正：** toast 悬停／焦点两种交错均保持暂停，两者都离开后才恢复；专项 4 例通过。真实 Python／SQLite／生产 Web 验证了明暗主题、1440px 与 390×520px、减少动态效果、间隔控件同行和键盘取消。「移除」响应丢失后刷新可确认原提交，全程 1 次 DELETE。
- **P1 — 复制核对只显示历史发布，遗漏当前状态。** 真实浏览器复现：复制已发布但响应丢失，另一会话移除副本，刷新后从来源行核对。API 返回 `committed: true`、`currentDefinitionState: absent`；界面只显示「发布了停用副本」，没有说明副本现在已移除。修正 `AutomationListPage` 的列表核对与卡片回调：只有当前保存状态与原发布一致才走普通成功提示；已变更、已移除、不可读分别显示历史事实、当前状态及下一步，只在可确认对象存在时提供准确的编辑入口。复用两入口的结果展示；覆盖已改名／启用、已移除和当前不可读，保留原请求不重发的断言。
- **受影响原生回归随修正补齐。** 保留验证目标，更新已被本 Task 替换的 UI 定位（创建并启用 toast、带实际任务名的创建反馈、定义列展开按钮、复制预填与核对结果）。分页证据用例要先验证原 POST 已实际发布并仅丢失响应，再推进 260 次发布；候选的「待核对」会在请求完成前出现，现有用例因此会让 260 次发布与原 POST 抢同一 Active。保留跨审计页、精确副本和每次命令写入次数断言。

**B 实跑：** Python 全量 2403 例，1 个 Task 文档分工标记失败、7 跳过；B 修正标题后原发布策略 8 例通过，不改测试。Web 全量 1888 例通过；通用 E2E 317 例通过，B 补充 harness 与账号套件端口冲突导致的 1 失败、15 未执行；释放端口后原账号套件 16 例通过。真实自动化 Playwright 39 通过、15 失败。Base 对照复现了创建时误计登录 POST 和编辑放弃按钮退场时机两个问题；这两项由 B 继续区分基线与验收脚本，不列产品返工。Ruff、前端类型／lint／格式／构建、示例配置、依赖审计、wheel 安装冒烟、Docker 发布安全检查均通过；Docker 初次在宿主默认临时目录的挂载失败，改到 Docker 共享目录后通过。

证据：`.git/validation-evidence/e38ff0af/b-final/`（原始日志、基线对照、截图和真实浏览器复现脚本）。
Next: SAME TASK FIX LOOP。Developer 修正上述 P1 及其受影响回归；B 负责余下验收与全量门禁，不另开 Task。

### Developer Current-State Fix Handoff — READY FOR B REVIEW

- 源码：`39b87c7983fe5914bf6b5997657e2ff1805bb51d`，位于 Task Base
  `c5cb219bfff8ce55ce06879934af9a9e818c64d5` 之后；未推送。
- 修正：复制核对模型保留后端已返回的当前定义摘要。当前保存状态与原发布一致时继续使用右上角
  成功提示；已改名或启用、已移除、不可读及未确认状态改为页内持久提示，分别展示持久发布事实、
  当前保存状态和下一步。只有同一副本仍能确认存在时提供「编辑当前副本」。
- 两条核对入口共用处理：复制卡回调与来源行「核对复制结果」进入同一结果分流；清空本次
  pending 后不再提供重复 POST 路径。真实路由用例覆盖当前一致、改名并启用、已移除、
  不可读，均断言全程只有 1 次复制 POST。
- Web 受影响专项：任务规定的 5 个文件 70 个用例通过；当前修复直接相关的 2 个文件 28 个用例
  通过。既有 jsdom `window.scrollTo` 提示仍存在。
- 质量与展示：`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`、
  `automation-presentation.spec.ts` 10 个用例、治理检查和 `git diff --check` 通过。构建仍保留
  既有单包超过 500 kB 提示。
- 本轮验证命令实际执行时间合计约 2 分 2 秒，低于本轮总用时的 30%。
- 未执行：B 所有的 T4 全量门禁、真实 Python／临时 SQLite 原生复制核对矩阵及双主题浏览器截图；
  本修复未修改 Python、数据库、权限、命令或执行器，因此没有重跑后端专项。既有仅含
  `candidateId` 的待核对记录仍安全停留为未知。本交接不声明 PASS。

### B 返修及原生复核 — FIX REQUIRED

复核范围：`c5cb219bfff8ce55ce06879934af9a9e818c64d5..47389c324bb1067f4f24444f1f9e1cacdff944bb`。
B 补齐 4 个原生回归文件，测试检查点 `02530c9420c4ac9ab7becbc292265bb58b5aebab`，没有改产品代码。

- **上一轮复制核对 P1 已通过。** 真实 Python／SQLite／生产 Web 验证了副本已被移除、之后改名并启用，
  以及注入当前读失败（历史审计仍可读）。三个场景分别显示历史发布、当前状态和下一步，各仅 1 次
  复制 POST；「编辑当前副本」只在确认副本存在时打开准确对象。原生回归验证了原 POST 先落地、
  再经 260 次真实发布跨审计页核对，不重发原请求。
- **P1 — 拒绝的移除被误认成本次移除。** 真实浏览器用同一账号打开两个同对象、同 Active 的移除卡；
  A 返回 200，B 返回 409 且只丢掉其响应。B 刷新后核对却得到 `committed: true`，并出现「已移除」。
  在同一 checked DELETE／审计／核对链绑定并验证每次提交的请求身份，保留原权限与旧 API 兼容。
  旧待核对记录若只能证明对象当前已不在 Active，不能冒认本次发布。补齐双卡真实回归，核对只读，
  不再发送 DELETE。
- **P1 — 移除的历史结果与当前状态不同，仍用自动退场的成功提示。** 移除发布后只丢回包，另一会话
  用同 ID 发布新定义。核对返回 `committed: true`、`currentDefinitionState: present`，但差异仅显示
  为右上角成功提示，约 6 秒后消失。只把仍为 `absent` 的已证明结果当作普通成功；`present`、
  `unreadable` 或未确认要保留可关闭的页内说明，分别写清历史移除、当前状态及下一步，不重复发请求。
- **P1 — 复制被并发修改拒绝后，返回的列表仍显示旧值。** 真实原生用例：复制卡看到上限 5，另一会话
  保存上限 9，原卡保存明确被拒，关闭卡片后列表仍显示 5。拒绝分支只重读候选和权限，漏了列表。
  在原筛选及有效分页内重新读取，不重发复制或把旧表单悄悄替换成新值；原样保留回归中的新值 9、
  新 Active 与下一次明确保存才可提交的断言。

**B 实跑：** Python 全量 2403 例（7 个既有跳过）；Web Vitest 1891 例；Ruff、前端类型／Lint／格式／构建、
示例配置、禁止依赖审计、wheel 安装冒烟、Docker 发布安全检查通过。适配后的原生自动化 53 通过、1 失败
（上述复制冲突列表）；真实浏览器补充复现覆盖上述两项移除缺口，明暗主题、宽窄窗口及键盘取消通过。
原生适配保留命令次数、审计跨页、Worker 和文件证据的断言；Base 也复现了原记录区模糊定位匹配两个区域。
通用 E2E 332 通过、1 个存储页的焦点恢复失败，原样单跑该用例通过；保留初次失败日志，不列入自动化返工。

证据：`.git/validation-evidence/47389c32/b-review/`（日志、trace、截图和补充复现脚本）。
Next: SAME TASK FIX LOOP。Developer 只修同一 Task 的三个阻塞并运行受影响专项；B 负责最终全量与验收。

### Developer Fix Handoff — READY FOR B REVIEW

- 源码：实现 `bb93f3b5`，位于 Task Base
  `c5cb219bfff8ce55ce06879934af9a9e818c64d5` 之后；工作区无未提交业务文件，未推送。
- P1-1：移除提交在冻结影响与 Active 基线后生成并持久保存单次 `requestId`，随 checked DELETE
  进入审计；`removal-intent` 按 principal、来源、Active 基线和 `requestId` 精确匹配。同一对象、
  同一基线的另一张卡或旧待核对记录不能冒认这次移除；旧 DELETE／核对调用仍兼容，但未带请求身份
  的旧记录不会匹配较新的已标识提交。新增真实双标签页原生回归，核对只读且全程 1 次 DELETE。
- P1-2：只有 `committed && currentDefinitionState === "absent"` 才使用右上角成功提示；副本 ID
  被重新创建或当前状态不可读时改为可关闭的页内说明，分别写清历史移除、当前状态和下一步，
  不重发请求。Web 用例覆盖 `present`、`unreadable` 与关闭入口。
- P1-3：复制因并发变更被拒后，在同一筛选／有效分页失效并重读任务列表，同时保留原提交表单与
  下一次明确保存；真实原生并发用例确认列表显示新值 9、新 Active 随后才可用于下一次复制。
- Web 受影响专项：5 个交互文件 71 个用例、移除专项 8 个用例通过；`npm run typecheck`、
  `npm run lint`、`npm run format:check`、`npm run build` 通过。构建保留既有单包超过 500 kB 提示。
- Python 专项：`test_v2_automation_lifecycle.py` 44 个用例、`test_automation_definition_publication.py`
  50 个用例通过；Ruff 格式／检查、治理检查和 `git diff --check` 通过。
- 展示与真实原生：`automation-presentation.spec.ts` 10 个用例、
  `automation-lifecycle.python.spec.ts` 24 个用例通过（含新增双卡移除归因与复制冲突列表回归）。
- 本轮测试命令实际执行时间合计约 2 分 15 秒，低于本轮总用时的 30%。
- 未执行：B 所有的 T4 全量门禁、完整 Python 原生 Playwright 矩阵及双主题截图；本交接不声明 PASS。
  Legacy 移除待核对记录若只匹配到旧的无标识命令仍可核对，若只存在较新的已标识提交则安全停留为未知。

### B T4 返修复核 — FIX REQUIRED

复核范围：`c5cb219bfff8ce55ce06879934af9a9e818c64d5..ad530a87341d72b3336a9638b0768cc347b8a2cd`。

- **上一轮三项已通过。** 真实双会话的同对象移除 A 成功、B 被拒且丢回包，B 核对不冒认成功；
  丢回包后同 ID 重建时，历史移除和当前状态仍用可关闭的页内说明；复制冲突返回列表可读到新的
  上限 9，再操作使用新 Active。原请求均未自动重发。
- **P1 — 移除后的分页恢复。** 真实浏览器在第二页仅一行时确认移除，DELETE 200 且右上角短提示正常，
  但列表退到旧的上一页游标后显示不可用。实际 API 证实该游标锚定刚移除的对象，GET 返回
  409 `stale_page`；去掉游标、保留相同筛选可读到剩余条目。另一个场景中，移除成功但响应丢失，
  另一会话用同 ID 重建，核对得 `committed: true`、`currentDefinitionState: present`；
  第二页仍有效且显示重建对象，却被强制切走。
  修正 `AutomationListPage.handleRemoved`：用刷新后的真实清单决定返回位置，不根据移除前的
  行数跳页。有效则保留原页；确认原页变空或游标失效才退到同筛选和排序下可读的页面，不再使用
  以已移除对象为锚的游标。保留原筛选、可用的滚动位置和可见列表焦点；普通成功仍用短提示，
  历史与当前不一致仍用可关闭的页内说明。补真实回归覆盖上述两种场景，断言剩余行／重建行、
  分页位置及全程只一次 DELETE。

**B 实跑：** Python 全量 2404 例（7 个跳过），Vitest 1895 例、通用 Playwright 333 例、
真实 Python 自动化 Playwright 55 例通过。治理、Ruff、compileall、依赖及示例配置检查，
Web 类型／Lint／格式／生产构建、wheel 安装冒烟与 Docker 发布安全检查通过。
另用真实浏览器验证明暗主题、桌面与 390×520 窄窗、键盘操作及普通成功短提示；
两项补充分页复现不通过，真实 API 已验证旧游标 409 和同筛选读回 200。

证据：`.git/validation-evidence/ad530a87/b-review/`，其中
`b-removal-empty-paged.log`、`b-removal-recreated-paged.log` 与
`b-removal-stale-cursor-api.log` 对应本轮唯一阻塞。
Next: SAME TASK FIX LOOP。Developer 仅修分页恢复并跑受影响测试，B 复核候选；不另开 Task。

### B 分页返修复核 — FIX REQUIRED

复核范围：`c5cb219bfff8ce55ce06879934af9a9e818c64d5..d602f47c665cfcd7ee4ee3a063ec60f44a1578fd`。
原两项分页复现已通过：移除第二页最后一条后能读到剩余条目；同 ID 重建后，核对保留第二页、
当前对象和历史说明。两项均只有一次 DELETE。

- **P1 — 移除后的读回未跟随当前页面和授权状态。** B 在真实浏览器分别复现：
  1. 延后原页的真实 GET，等用户切到「执行记录」再放回空页结果，旧请求把用户拉回「任务列表」。
  2. 原页读回遇到真实 401，页面产生未处理异常，不提示重新登录，仍显示已移除的行。
  3. 回到可读页时等待新页数据，条目出现后焦点仍留在页面主体，而不是可操作的列表控件。

  在 `AutomationListPage` 将只读恢复接入现有列表查询与授权边界。只有当前路由、原查询及会话
  仍对应这次移除时，才应用回页结果；切标签、改筛选或离开后不覆盖后续操作。在目标列表渲染
  且用户未改换操作时恢复可见控件焦点，不抢焦点。401／403 或不可读走已有恢复，不抛未处理异常，
  不把旧行当成读回成功。补齐以上三种复现的回归，继续保留原两项通过的实际用户结果和只一次 DELETE。

**B 实跑：** 移除 Vitest 12 例、真实 Python 自动化 Playwright 56 例通过；Web 类型、Lint、格式、
生产构建及治理、发布策略 8 例、差异空白检查通过。三项补充真实浏览器复现失败；脚本与日志在
`.git/validation-evidence/d602f47c/b-review/`。候选已确认有阻塞，本轮不启动剩余 T4 全量门禁。

Next: SAME TASK FIX LOOP。仅修同一移除读回旅程，不另开 Task。

### Developer Readback Fix Handoff — READY FOR B REVIEW

- 源码：实现 `190dad34`，位于 Task Base `c5cb219bfff8ce55ce06879934af9a9e818c64d5` 之后；未推送。本轮改动仅
  `web/src/features/operations/AutomationListPage.tsx`、
  `web/src/features/operations/AutomationListRemoval.test.tsx` 与
  `web/tests/e2e/automation-lifecycle.python.spec.ts`。
- P1-1（延后读回）：移除后的只读恢复改走本页已有的列表查询（`listQuery.refetch()`），不再自行
  `fetch`。答复只在会话 generation 未变、路径仍是 `/operations/automation`、路由搜索仍等于提交时的
  清单身份时应用；切到「执行记录」、改筛选或离开后不再跳转，也不把旧行当作结果。
- P1-2（401／不可读）：函数改为返回页内列表查询的结果，授权拒绝由既有
  `AuthorizedReadBoundary` 呈现；401 走 `OperationsApiError("unauthorized")` 的既有恢复
  （清拒绝态并给「Sign in again」），不再产生未处理异常，不把已移除的行当成读回成功。
- P1-3（焦点）：移除弹卡的退出不再由列表抢焦点；列表在目标页真实渲染完成（`isFetched` 且非
  `isFetching`，且该页不是即将被替换的失效页）后才把焦点放到始终存在的可见控件（搜索框），
  用户已移到的其它控件不被抢走。
- 三条回归（Vitest）与两条真实 Python／Playwright 回归均在上一版本实现上失败、在当前实现上通过：
  延后读回后留在执行记录、401 走既有授权恢复且不保留旧行、返回页渲染后焦点在列表控件；
  真实原生覆盖延后原页 GET 后切标签，以及无引用页回退后 `#automation-search` 获得焦点。
- 受影响专项：7 个自动化交互／模型文件 90 例、`AutomationRouter`+`AutomationRunOncePage` 18 例
  通过；`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build` 通过；
  真实 Python 自动化 `automation-lifecycle.python.spec.ts` 27 例通过；
  `test_v2_automation_lifecycle.py` 44 例、`test_automation_definition_publication.py` 50 例通过；
  治理检查与 `git diff --check` 通过。构建保留既有单包超过 500 kB 提示。
- 本轮全部验证命令实测执行时间合计约 3 分 5 秒，低于本轮总用时的 30%。
- 未执行：B 所有的 T4 全量门禁与完整原生矩阵（其余 3 个 Python 原生 spec、双主题与宽窄截图）；
  本轮未改 Python、API、权限或执行器，因此按 Task 只重跑受影响后端专项。本交接不声明 PASS。
