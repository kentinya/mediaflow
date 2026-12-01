# Task PATCH-20261201-2 — 整理规则列表停用确认卡

```text
Task ID: PATCH-20261201-2
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: 578a423932f0428807dbc887bb8568553839a64b
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

用户要求整理规则列表的「停用」也用弹卡。当前从「整理规则 → 识别类型」点击已启用对象行里的「停用」，确认条出现在表格区域顶部。同行的「移除」使用居中弹卡。两处入口均已在实际列表组件与现有组件测试中核对。规划前本地 `main`、工作区和暂存区干净，治理检查通过。
[列表及现有确认条](web/src/features/rules/RulesWorkspacePage.tsx#L778) · [整理规则旅程](docs/product-experience.md#recognition-and-rules) · [规则要求](docs/v2-requirements.md#current--organizing-rules-dialogs-and-readability-slice54-pass--closed)

## 范围与验收

- 从概览的类型策略清单，或识别类型、识别规则、元数据策略、命名规则、分类规则清单，点击已启用对象的「停用」。在原清单上打开与「移除」同样居中的确认卡，标题显示「停用」和对象类型，正文显示名称、ID 和确认后会发布新配置的说明。390px 窄屏可见「取消」和「确认停用」，支持键盘操作。
- 打开、取消、按 Escape 或点关闭共发送零次状态修改请求。取消回到原按钮，搜索、状态筛选和列表位置保留。
- 点「确认停用」后通过现有发布命令提交一次，发布中卡片显示进度。发布成功后读回「已停用」，保留筛选及搜索。若「已启用」筛选使原行退出清单，焦点回到该清单的搜索框等可用控件。
- 服务端因引用或发布冲突拒绝时，卡片显示失败原因和下一步，清单显示已发布状态。提交结果未确认时，卡片提供「读取当前清单核对结果」，按实际读回的对象状态给出结论。核对动作只发送读取请求。适用 `UX-001/002/004`、`V2-UX-004` 与 `V2-RULES-002/004/007/008/010`。
- 本 Task 的界面改动限于上述六个清单里的「停用」确认。整理策略清单仅展示其操作配置。既有「启用」和「移除」入口纳入回归。

## 开发指导

1. 在 `RulesWorkspacePage.tsx` 按已有 `PendingListCommand` 的目标状态接入停用卡。参考 `RemoveObjectCard` 的 `ModalCardShell`、`useModalLayer`、标题及页脚。停用卡与表格滚动区分开呈现，筛选后清单为空时也能完成当前结果核对。移除卡的引用预检用于移除，停用卡直接让用户确认本次操作。
2. 复用 `fetchRuleActiveAuthority`、`setRuleObjectEnabled(..., false, ...)`、原发布权限和清单读回。确认成功后按原行是否仍在筛选结果中恢复焦点。只读用户沿用现有清单操作权限。
3. 将停用的已知拒绝和结果未确认分别落在卡片内，使用停用文案。沿用当前清单读回，在未知结果时说明当前状态以及接下来可做什么。当前已停用只证明清单状态。只读核对跑通后再由用户决定是否重新确认操作。引用与冲突的判断以服务端结果为准。

## 测试与交接

### Developer — affected tests

- 更新现有 `RulesWorkspacePage.test.tsx` 的停用和移除旅程，同一用例覆盖开卡、取消、确认、一次提交和清单读回。对停用补引用或冲突拒绝，以及提交成功但回复未送达后仅核对清单的覆盖。保留移除和只读用例。
- 在现有 `rules-workspace.python.spec.ts` 从真实清单选择可停用的启用对象。核对窄屏取消与焦点恢复，再确认停用并验证已启用筛选下的列表及已停用状态。
- 根目录运行 `python3 scripts/check_governance.py`、`git diff --check` 和 `.venv/bin/python -m unittest tests.test_v2_rules_workspace_commands`。在 `web/` 运行 `npm run test -- run src/features/rules/RulesWorkspacePage.test.tsx src/shared/api/rules-workspace-api.test.ts`、`npm run typecheck`、`npm run build` 和 `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/rules-workspace.python.spec.ts`。交接记录候选提交与实际结果。测试实例由测试命令自行清理。

### B — acceptance and full regression

独立审查完整 Base..候选。沿实际清单复验弹卡、取消、引用拦截、发布后读回、筛选退场及结果核对。因「确认停用」会发布新的 Active，按 T4 验证发布冲突、权限与运行时读回，再跑适用的完整回归。集中运行关联门禁，测试时间少于本轮的 50%。
[开发流程和 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)

Base 的现有停用与移除组件用例已通过，核对的是当前确认条。实现后按本 Task 验收确认卡。

### Developer 交接 · 六个清单停用确认卡

源码候选 `3b5cd7330744d284975caabde034b499d48e1e5e`；B 以 Task Base
`578a423932f0428807dbc887bb8568553839a64b` 至该候选复核。未推送、未发布、未自签 PASS。

- **真实入口与行为。** 概览类型策略及识别类型、识别规则、元数据策略、命名规则、分类规则的行内「停用」均在原清单上打开居中卡，显示对象名称、ID 和新 Active 发布说明。取消、Escape、关闭不发送修改并回到原按钮；确认沿用精确 Active 权限读取和一次现有停用发布。成功后保留搜索与筛选，原行退出时焦点到搜索框；已停用状态从清单读回。启用确认条、移除卡及只读权限入口保留。
- **失败与核对。** 引用或发布冲突在卡内显示原因和下一步。未知结果不自动重放，只提供当前清单读取；读回已停用、仍启用或对象不存在分别给出清单状态结论，不把已停用读回写成原请求已执行的证明。空筛选结果和空清单上方仍可完成核对。
- **实际验证。** 根目录治理检查 PASS、`git diff --check` 通过，`tests.test_v2_rules_workspace_commands` 45 项通过。`web/` 的规则组件与 API 两个测试文件最终 99 项通过，`typecheck`、`build` 通过；真实 Python/SQLite `rules-workspace.python.spec.ts` 24 项通过（2.1 分钟），新增 390×300 清单旅程覆盖取消、焦点、一次发布、筛选退场和已停用读回。构建资产为 `index-BcupQxVj.js` / `index-ac2T461h.css`。
- **过程记录。** 首轮前端 97/99 通过，两项失败是自定义 409 测试分支未登记调用日志；类型检查同时指出 Testing Library 不支持 Playwright 的 `exact` 选项。已修正测试桩记录与选项后完整重跑上述两个文件及类型检查通过，业务断言未削弱。
- **剩余风险与分工。** Developer 未执行全仓 T4 门禁。真实浏览器本轮执行成功旅程；引用、冲突和停用回包丢失由组件测试覆盖，B 仍需按 Task 独立复验真实发布冲突、权限、运行时读回及完整回归。生产构建保留既有 chunk-size 提示；无未解决的 Task 测试失败。

## B 复核 · FIX REQUIRED

完整复核 `578a423932f0428807dbc887bb8568553839a64b..070c20b5f383230bc613b0bd2004314c06d930e1`。
末次交接只改了 Task，实际运行候选为 `3b5cd7330744d284975caabde034b499d48e1e5e`。

- **B01 · 引用拒绝缺少处理指引。** 从「整理规则 → 识别类型」对 Special（C）确认停用。服务端返回
  `422 rules_validation_failed`，保留原 Active，并指出识别规则 `special-library` 引用了要停用的类型。
  卡片只提示「完整配置校验未通过，请按提示修正后重新保存」，读回仍为已启用后又提示重新确认。
  用户从确认卡找不到要处理的识别规则，按提示再确认仍会遇到相同拒绝。
- **B02 · 关闭并重开可绕过未知结果核对。** 从同一清单添加一个无引用的识别类型并确认停用。
  服务端完成发布，浏览器未收到回包。用户看到「停用结果未确认」，点「取消」回清单，立即从仍显示
  「已启用」的原行重开。卡片直接恢复「确认停用」。第二次确认也收到 200，两个响应对应不同的
  已发布修订。用户本应在重开时继续核对，并在读回「已停用」后结束操作。

**实际验证。** 使用提交候选的 Web 构建与真实 Python/SQLite 测试实例。复跑三条浏览器旅程，
窄屏取消、焦点恢复、一次正常发布与筛选读回通过。其余两条确认了上述阻塞。首次复现把识别类型
行名里的视觉分隔符当作无障碍名称的一部分，并误用修订内版本号比较两次发布。修正行定位并比较
发布修订 ID 后复跑。浏览器两次执行约 21 秒，少于本轮复核时间的 50%。本地日志、trace 与复现
用例保存在 `.git/validation-evidence/3b5cd733/patch-20261201-2-b/`。完整 T4 门禁留待修正候选。

### 本 Task 返修开发指导

1. 从停用命令的真实校验结果显示可操作的拒绝说明。识别类型 C 的卡片应说明当前发布配置保留，
   指出引用它的 `special-library` 及「整理规则 → 识别规则」入口，让用户能去编辑该规则、改指
   有效类型。复用现有有界校验或引用证据。读回仍为已启用时保留
   已知拒绝原因和处理指引，引用是否阻止停用继续由服务端裁定。
2. 未确认状态跟随同一清单中的这次停用对象。允许关闭并回到原行，同一对象重开时继续提供
   「读取当前清单核对结果」。读回已停用时结束；读回仍为启用时说明观察到的状态，由用户
   决定是否再次确认。
3. 在现有规则浏览器用例中复验真实引用拒绝及其核对提示，再复验真实发布后回包丢失、关闭、
   从原行重开和只读核对，断言前后仅一次停用提交。保留现有窄屏成功、启用和移除回归。
   Developer 按上文受影响测试命令交接，B 对修正候选独立复核并运行完整回归。

## Developer 返修交接 · B01/B02

源码候选 `c1f3a47df1eef7f79ed5073c2095717f676f5c62`；B 以 Task Base
`578a423932f0428807dbc887bb8568553839a64b` 至该候选复核。本轮源码相对上一候选
`3b5cd7330744d284975caabde034b499d48e1e5e`。未推送、未发布、未自签 PASS。

- **B01 · 引用拒绝恢复。** 已知 `rules_validation_failed` 停用拒绝后，卡片通过现有只读
  `impact` API 读取当前 Active 的有界引用关系，显示依赖名称、ID 和可点击的
  「整理规则 → 对应清单」编辑入口；`rules_object_referenced` 继续使用命令返回的引用证据。
  真实 Special（C）旅程显示 `Special resource library（ID special-library）`，可进入其
  识别规则编辑卡。读取清单仍为已启用后，原校验拒绝、依赖入口和处理指引继续保留。
- **B02 · 未知结果关闭重开。** 未知停用按清单和对象保留原命令及失败上下文。关闭后从同一
  原行重开仍只提供「读取当前清单核对结果」，不显示第二次「确认停用」。读回已停用或对象
  不存在后结束；读回仍启用时保留实际观察结果，再由用户决定是否重新确认。没有自动重放。
- **实际验证。** 根目录治理检查 PASS、`git diff --check` 通过，
  `tests.test_v2_rules_workspace_commands` 45 项通过。`web/` 的规则组件与 API 两个测试文件
  最终 100 项通过，`typecheck`、`build` 通过；真实 Python/SQLite
  `rules-workspace.python.spec.ts` 26 项通过（2.1 分钟）。三条本轮重点旅程另集中运行并全部
  通过：390px 正常停用、真实引用拒绝及编辑入口、未知结果关闭重开后只读核对且仅一次发布。
  构建资产为 `index-Ce3jGlL5.js` / `index-ac2T461h.css`。
- **过程记录。** 首轮组件测试 98/100 通过：一项既有引用文案断言因统一文案改动失败，另一项
  在读回后使用了已重渲染的旧链接节点。已恢复既有引用文案并改为重新定位链接，最终完整
  重跑通过，业务断言未削弱。
- **剩余风险与分工。** Developer 未执行全仓 T4 门禁。真实浏览器已覆盖本轮两个阻塞和正常
  旅程；组件测试覆盖其他冲突及移除回归。B 仍需独立复验发布冲突、权限、运行时读回并运行
  完整回归。生产构建保留既有 chunk-size 提示；无未解决的 Task 测试失败。

## B 返修复核 · FIX REQUIRED

完整审查 `578a423932f0428807dbc887bb8568553839a64b..38ea8b7890346d044cb459b53aaeae867bd97e43`，执行候选为
`c1f3a47df1eef7f79ed5073c2095717f676f5c62`。窄屏正常停用、引用链接与读回、未知结果
关闭后重开核对、移除卡四条真实浏览器旅程通过。

**B01 剩余阻塞。** 从识别类型 C 的停用卡按「停用该依赖」的指引打开 `special-library`，
关闭它的启用开关并保存。识别规则清单已读回「已停用」。返回识别类型再次确认停用 C，
服务端仍因同一规则的引用拒绝。停用规则会停止它参与识别，但规则的输出类型仍指向 C。

**开发指导。** 删除确认卡中通用的「停用该依赖」指引。此处直接提示「编辑该识别规则，将输出
类型改为另一个已启用的识别类型」，保留实际依赖和编辑链接。复用现有发布校验。将现有真实引用用例
从打开编辑卡走到修改输出并保存，返回原清单后核对这条引用已解除，其他阻塞继续以服务端
读回为准。

两次真实 Python/SQLite 浏览器执行约 10 秒，低于本轮复核时间的 50%。证据在
`.git/validation-evidence/c1f3a47df1eef7f79ed5073c2095717f676f5c62/B-review/`。
完整 T4 回归待修正候选。

```text
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

## Developer 返修交接 · 依赖改指与真实恢复旅程

源码候选 `b1a49dde9728c6a75b9c97496e39f7f1f37fbed3`；B 以 Task Base
`578a423932f0428807dbc887bb8568553839a64b` 至该候选复核。本轮源码相对上一候选
`c1f3a47df1eef7f79ed5073c2095717f676f5c62`。未推送、未发布、未自签 PASS。

- **恢复指引。** 删除「停用该依赖」建议。识别类型的引用包含识别规则时，卡片直接提示
  「编辑该识别规则，将输出类型改为另一个已启用的识别类型」，保留真实依赖名称、ID、编辑链接，
  以及当前 Active 未变和再次停用由服务端校验的说明。
- **真实恢复旅程。** 现有 Special（C）用例从停用卡进入 `special-library` 编辑卡，保持规则启用，
  将输出类型从 C 改为 A 并真实保存。返回识别类型清单再次停用 C，服务端当前引用不再包含
  `special-library`，仅显示仍阻塞发布的 `type-C`；没有停用识别规则或绕过其他发布校验。
- **实际验证。** 根目录治理检查 PASS、`git diff --check` 通过；
  `tests.test_v2_rules_workspace_commands` 45 项通过。`web/` 的规则组件与 API 两个测试文件
  100 项通过，`typecheck`、`build` 通过；真实 Python/SQLite
  `rules-workspace.python.spec.ts` 26 项通过（127.28 秒）。受影响测试累计约 2.5 分钟，
  低于本轮开发时间的 30%。构建资产为 `index-Bx8FLpNW.js` / `index-ac2T461h.css`。
- **过程记录。** 两条前端命令首次误在仓库根目录执行，因没有 `package.json` 未启动；切换到
  Task 指定的 `web/` 后取得上述完整结果。生产构建保留既有 chunk-size 提示。
- **剩余风险与分工。** Developer 未执行全仓 T4 门禁。真实浏览器已复验本轮引用改指及后续
  服务端阻塞读回；未知结果关闭重开、窄屏成功、启用和移除回归同次通过。B 仍需独立复核并运行
  完整回归。

## B 复核 · FIX REQUIRED

完整审查 `578a423932f0428807dbc887bb8568553839a64b..82a05fc84ecf48d301f15870466a968c5854a61e`，
运行候选为 `b1a49dde9728c6a75b9c97496e39f7f1f37fbed3`。从 C 的停用卡修改
`special-library` 的输出为 A，保存后再次停用 C，原引用已解除，卡片显示剩余的
`type-C`。丢失回包后关闭重开仍可只读核对。两个会话同时操作时，旧停用请求收到 409，
核对保留另一会话的发布，重新确认后只读会话读到同一个新版本与已停用状态。

**返修开发指导。** 修正本 Task 的两处 Web 门禁。停用卡的 Escape 测试在按键前等待弹卡出现时，
保留 `await screen.findByRole(...)`，去掉未使用的 `card =`。用项目内 Prettier 格式化
`tests/e2e/rules-workspace.python.spec.ts`，补跑 `npm run lint`、`npm run format:check` 和
直接受影响的规则组件测试。保留 Escape、焦点恢复和零写入断言。

**验证。** 真实整理规则浏览器 26 项、两会话停用冲突、Python 静态检查、Web 类型检查和构建、
wheel 安装与 Docker 发布安全通过。Docker 首次因 Colima 无法挂载默认临时目录失败，改用共享
目录后通过。ESLint 和 Prettier 失败后停止 Python、Vitest 与 Web 浏览器全量回归。本轮并行
测试约 3 分钟，超过本轮时间的 50%。日志位于
`.git/validation-evidence/b1a49dde9728c6a75b9c97496e39f7f1f37fbed3/B-review/`。

```text
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

## Developer 返修交接 · Web 质量门禁

源码候选 `ccce8cd58272dbbe81df6f291dbe0328e05d203a`；B 以 Task Base
`578a423932f0428807dbc887bb8568553839a64b` 至该候选复核。本轮仅修正测试源码质量门禁，
业务实现沿用上一候选 `b1a49dde9728c6a75b9c97496e39f7f1f37fbed3`。未推送、未发布、未自签 PASS。

- **修正内容。** 停用卡 Escape 用例在按键前继续等待弹卡出现，去掉未使用的 `card` 赋值；
  取消、焦点恢复和零写入断言保持不变。使用项目 Prettier 格式化真实规则浏览器用例，
  不改选择器、操作顺序或业务断言。
- **实际验证。** 根目录治理检查 PASS、`git diff --check` 通过。`web/` 下 `npm run lint`、
  `npm run format:check` 均通过；`RulesWorkspacePage.test.tsx` 87 项通过，耗时 15.01 秒。
  测试仅有既有 jsdom `Window's scrollTo()` 未实现提示，无失败或跳过。
- **复用与剩余风险。** 本轮没有业务行为改动，未重复执行真实浏览器旅程；上一候选的 26 项
  真实 Python/SQLite 规则旅程及两会话冲突结果仍记录于上文。B 需在本候选独立复核并恢复
  完整 T4 回归，Developer 未执行全仓门禁。

## B 复核 · FIX REQUIRED

完整审查 `578a423932f0428807dbc887bb8568553839a64b..fc102c1268dece80aeaf5466ae3ba885acd000cf`，
运行候选为 `ccce8cd58272dbbe81df6f291dbe0328e05d203a`。ESLint、Prettier、类型检查与构建通过，
生产资源哈希与上一候选一致。Vitest 1847 项、真实浏览器定向 4 项通过。

**剩余阻塞。** 现有 Web 回归从「整理规则 → 识别类型」添加「加号对象」后打开编辑卡，
实际标题为「编辑识别类型 · 加号对象」，用例仍等含 ID 的标题。该用例稍后点击停用，
仍定位旧确认条上的「确认」。B 用两处实际界面定位走完同一条旅程，改名、复制、停用读回和移除通过。

**开发指导。** 在 `web/tests/e2e/rules-identity.spec.ts` 同一用例中，按对象名称定位编辑卡，
另外断言 ID 字段仍为 `proof+type`。停用时在「停用识别类型」卡片内点击「确认停用」。
保留已有生命周期与写入断言，交接前在 `web/` 运行
`npm run test:e2e -- tests/e2e/rules-identity.spec.ts`、`npm run lint` 和 `npm run format:check`。

Web 浏览器回归 315 项通过、1 项失败，其中复用 185 项输入相同的已完成用例。
Python 分组首次导入失败，补齐仓库导入路径后重跑。一项手动整理并发用例在并行运行中失败，
原断言单独重跑通过。B 停止尚未完成的 Python 分组。本轮并行测试窗口约 3 分 40 秒，
超过本轮时间的 50%。日志在
`.git/validation-evidence/ccce8cd58272dbbe81df6f291dbe0328e05d203a/B-review/`。

## Developer 返修交接 · 规则身份浏览器回归

源码候选 `95bf7a58563bcbfa9e745e043e0e07512c3e21d5`；B 以 Task Base
`578a423932f0428807dbc887bb8568553839a64b` 至该候选复核。本轮仅修改
`web/tests/e2e/rules-identity.spec.ts`，业务实现沿用上一候选。未推送、未发布、未自签 PASS。

- **真实生命周期定位。** 编辑卡按对象名称「加号对象」定位，并断言不可变 ID 仍为
  `proof+type`；行内停用后在「停用识别类型」卡内点击「确认停用」。改名、复制、发布读回、
  移除及写入请求断言保持不变。
- **实际验证。** 根目录治理检查 PASS、`git diff --check` 通过。`web/` 下
  `npm run test:e2e -- tests/e2e/rules-identity.spec.ts` 7 项通过（12.4 秒），
  `npm run lint`、`npm run format:check` 通过。首次两条 npm 命令误在仓库根目录执行，因无
  `package.json` 未启动；切换到 `web/` 后取得上述完整结果。测试耗时低于本轮开发时间的 30%。
- **剩余风险与分工。** Developer 未执行全仓 T4 门禁；本轮没有业务源码改动，未重复运行其他
  浏览器或组件套件。B 需在该候选恢复完整回归并独立验收。
