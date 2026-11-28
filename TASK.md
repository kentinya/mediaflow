# Task 60.1 — 真实认证入口与页面交接

Next Action: B REVIEWS THE TASK 60.1 FIX CANDIDATE

用户已授权实施 Task 60.1。Developer 开始返工时将状态从 `FIX REQUIRED` 转为 `IN PROGRESS`。
Task ID、Base、范围和验收标准沿用。A 代 B 的授权仅限首次规划，B 独立复核候选，A 负责
[Slice 60](SLICE.md) 终审。

```text
Task ID: 60.1
Task Type: SLICE
Parent Slice: 60
Status: READY FOR B REVIEW
Task Base: ebcc84712fd13f6033f5f89e10213718a1a9c70e
Difficulty: Medium
Test Level: T3
Planner / Reviewer: A plans once under explicit user authorization / independent B reviews
Implementation Authorization: AUTHORIZED BY USER FOR TASK 60.1
```

### Goal

交付 Slice 60 的 RO-1 认证旅程，落实 AC-01 及 AC-04 的入口、回跳和交接部分。用户打开根地址，
看到实际的会话检查、登录、首位管理员设置或密码重置，在同一套认证卡片里完成操作或按可见
提示恢复。成功后进入现有探索、系统设置或原允许页面；从真实账号菜单退出后回到改版入口。
RO-1 中的「保留已选外观」依赖 RO-2 的用户偏好，不在本 Task 假造。

当前 [EntryPage](web/src/features/entry/EntryPage.tsx) 有真实认证表单、领码命令、未知提交核对和
后续导航，仍作为普通内容嵌在 [AppShell](web/src/shared/ui/AppShell.tsx) 内。会话和回跳由
[AuthBoundary](web/src/shared/auth/AuthBoundary.tsx) 及 [路由](web/src/routes/router.tsx) 承载，
退出由 [AuthControls](web/src/shared/auth/AuthControls.tsx) 承载。改版需要重组入口的呈现，
不复制这些流程。生产 [静态资源加载](mediaflow/interfaces/v2_ui.py) 按扩展名限制资源，
目前不含常见壁纸栅格格式，不能只用 Vite 开发服务器验收。计划在上述已提交的激活 Base
上制定；规划前 `main` 干净、治理检查通过。视觉依据为 [Slice 60 固定定稿](SLICE.md#用户目标授权与基线)。

### Implementation Scope

1. **只替换根路由的认证外框和卡片。** 将同一入口框架用于会话检查、登录、建号、重置和错误。
   对齐定稿的品牌、雪山星空默认场景、遮罩、标题层级、表单和主次操作位置。仅入口使用专属呈现
   和外观变量；放置方式方便 Slice 后续复用，不提前引入可选主题、全局偏好或全站改色。
   认证入口不显示后台侧栏、账号工具或评审界面；已有受保护页面、未知路由和登录后框架不改。
   保留一个明确的主内容区和可用的跳转链接。只切换外框呈现，不让切换重复挂载 AuthBoundary、
   Router/Outlet 或重置账号隔离；沿用原 SessionScope 的账号变化行为。
2. **重组原表单及恢复反馈。** 复用原提交函数、校验、领码主机命令、账号和密码自动填充语义。
   在卡片内提供「忘记密码」、返回登录、适用的在此设备保持登录，以及可键盘展开的领码
   指引；保持 Compose 和源码安装指引可读、可复制。错误与状态说明贴近对应表单或检查动作，
   保留现有可保留的登录名，按原行为处理敏感输入。网络不可用、无效凭证、无效/过期/已用码、
   两次密码不一致和提交未知不混为一谈。使用明确且有界的反馈；不把一次性码、密码、会话材料
   写到浏览器持久化、URL、日志或错误详情。文案或可访问名称调整后，更新受影响的测试定位，
   不加隐藏的旧控件或跳过原断言。
3. **用实际状态控制等待和交接。** 会话检查未完成不呈现能提交的表单；已有有效会话不闪现登录框。
   提交中、核对中和仍待原提交核对都不放出重复写入，按钮和键盘提交遵守同一约束；继续沿用
   认证读回及其现有恢复入口，不因一次早到的空读回推断设置失败，也不因展示层计时宣布完成。
   新建管理员去原系统设置初始化业务配置，普通登录默认探索，过期后恢复准确的允许地址和查询，
   退出和密码重置按既有会话事实返回登录。在真实页面上核对标题、内容和账号，不创建替代页面、
   默认业务数据或自动发布配置。新外框的接入不造成中间白屏、重复导航、失去焦点或重播业务请求。
4. **把默认背景随生产构建交付。** 仅用可再分发的同源静态资产并记录来源和许可；不能确认定稿
   图片权利时，使用视觉等价的合规素材，记录差异。若用栅格且现有静态加载不支持，只允许为受限的
   外观构建资源目录补充所选固定图片类型和正确 MIME；不得开放任意扩展名、运行目录或用户文件。
   不嵌入远程或 `data:` 背景，不放宽 CSP 或静态安全头；未知资源、非 GET、路径穿越和 API
   路由仍按原约定。图片不出现或加载中时用可读的同主题底色，不卡住认证。适配桌面、390 px、
   矮窗口、键盘和减少动态效果，不在后台页面改变全局样式。

### Acceptance Criteria

- [ ] **建立及恢复管理员。** 从真实空实例进入，等待态不误显示日常登录。可展开主机领码指引；
  输入不一致、无效/已用或过期码不创建账户，提示可安全采取的下一步。有效码创建且只创建一个
  管理员，自动交接到原系统设置，实际仍是未初始化业务配置。从登录页打开重置，真实主机码重置
  后返回登录、新密码可用，旧会话失效。
- [ ] **日常登录与真实导航。** 错误密码留在原表单并保留登录名；正确登录默认进真实探索，
  刷新和新标签继承有效会话且不闪登录表单。401 从原入口重登回同一合法带参位置，403 保留账号及
  拒绝语义，额外或不合法参数不被放行；退出恢复新登录卡，原后台侧栏、设置和业务入口仍是 Base。
- [ ] **故障不重放。** 停止认证状态读或丢失提交回包时，反馈指出当前已知状态和下一步。
  首次建号 504 且原请求稍后提交的路径，核对早到无账号、原提交最终成功与同页再次读取；
  网络计数证明按钮、回车、重读与回跳没有重复认证写入或重放业务写入。
  复验原登录、重置、退出未知结果及改密回落，不引入新的请求或凭证载体。
- [ ] **定稿与原生交付。** 同状态比较登录、建号、重置、等待/错误、回跳和退出；留存桌面、
  390 px 及认证矮窗证据。键盘 Tab/Enter、正确标签与自动填充、反馈焦点、长命令折行、
  reduced-motion 和清晰的焦点/禁用状态可用；正文和主操作按 WCAG AA 核对对比度。
  在 Python 生产静态服务看到真实图片和正确 MIME，只有同源资产、无新增 CSP 违规；
  图片失败时仍可完成登录，对照定稿或 Base 的必要不同有记录。

### Required Tests

遵循[工作流测试分工](docs/development-workflow.md#6-test-levels)。新增的原生认证用例放进
`web-account-auth.python.spec.ts`，以 `Task60.1` 标记，使用独立临时账号/数据库，不依赖其他
串行用例的账户状态。新视觉检查可延续 `action-readability.python.spec.ts` 的渲染对比度测量。
该文件首个入口场景仍引用已退役的 `#api-token`、Connect/Disconnect；迁移该场景到实际账号
表单和账号菜单，保留坏输入、页面交接、不持久化凭证及可读性的等价断言，保留其余业务断言。

**Developer — 受影响检查**

- 仓库根：`python3 scripts/check_governance.py`、`git diff --check`、
  `.venv/bin/python -m unittest discover -s tests -p 'test_v2_ui.py'`（静态资源、现有安全头、
  未知资源、非 GET 与穿越）；若补静态图片支持，对触及的 Python 文件运行
  `.venv/bin/ruff check mediaflow/interfaces/v2_ui.py tests/test_v2_ui.py` 与
  `.venv/bin/ruff format --check mediaflow/interfaces/v2_ui.py tests/test_v2_ui.py`。
- 在 `web/`：`npm run typecheck`；
  `npm run test -- run src/features/entry/EntryPage.test.tsx src/shared/auth/AuthBoundary.test.tsx src/shared/auth/AuthControls.test.tsx src/shared/ui/AppShell.test.tsx src/shared/navigation/destination-model.test.ts src/routes/router.test.tsx`。
  覆盖状态呈现、输入、防重复与回跳守卫。用 `npm exec -- eslint src/features/entry src/shared/ui/AppShell.tsx src/routes/router.tsx`、
  `npm exec -- prettier --check src/features/entry src/shared/ui/AppShell.tsx src/routes/router.tsx`，
  并在对应命令补充实际改动的文件。
- 在 `web/`：`npm run build` 后，运行
  `npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts --grep 'Task60[.]1'` 和
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/action-readability.python.spec.ts --grep 'Task60[.]1'`。
  给新增及本次迁移的可读性场景同样加该标记。用真实构建检查受影响路径，交接精确实现提交
  和实际结果；不跑 B 的全量验收。

**B — 独立验收**

- 在候选重复受影响检查并在 `web/` 运行 `npm run lint`、`npm run format:check`、
  `npm run build`。运行
  `npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts tests/e2e/deep-link.spec.ts tests/e2e/page-transition.spec.ts` 和
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/action-readability.python.spec.ts`。
  前者的账号 spec 自启真实 Python/SQLite；其余路径覆盖认证、允许回跳与原 Shell 交互回归。
  若实际扩及这些入口之外的共享行为，按 T3 的实际影响补门禁，不用全项目回归替代专门验收。
- 从独立临时部署走空实例和已有会话真实旅程，复核过期带参回跳、服务不可用、晚到的原建号提交和
  账户切换边界。比较实际请求数、读回、真实页面与存储；记录原安全头、静态背景资源和视觉证据
  （含键盘、390 px 和真实页面交接）。若需放宽 CSP 或变更认证权威则退回 A，不在本 Task 内实施。
  PASS 后按 Slice 全部结果重新判断缺口，不由本计划预设下一 Task。

### Non-goals

不做「外观设置」分区、主题选择、预设列表、本地图片选择与持久化、已选外观恢复或九个后台页面的
样式迁移；这些仍是 Slice 60 的后续验收范围。依照原 API、数据库、权限、会话、领码与 Cookie
合约。不改现有已登录改密表单和业务页面布局，不移植离线模拟器，不发布或部署。

### Developer Completion Report

**候选。** Task Base `ebcc84712fd13f6033f5f89e10213718a1a9c70e`；候选为包含本报告的
`READY FOR B REVIEW` checkpoint（提交 SHA 由交接回复给出）。起点工作区干净、HEAD 为
B 的 `TASK.md` 评审提交 `e5c7cd85`；未触碰治理/私有文件，未推送或发布。

**实现。**

1. **建号未知结果可用新码恢复。** `EntryPage.tsx` 保留自动读回只显示原提交待确认；仅显式
   「Check current status」读到仍需建号时显示「Use a new setup code」。该操作先自行读一次
   状态：仍待建号才清空旧码与密码、保留登录名、聚焦新码输入；若读回管理员已建号，则按
   真实会话直接进入系统设置，或回到登录并保留登录名。建号提交返回 `setup_completed` 时
   也走同一状态核对，用现有唯一管理员约束处理两个提交相遇。状态检查只读，提交/回车仍由
   同一 `writeBlocked` 与同步 ref 阻挡重复写入。
2. **恢复入口键盘跳转。** `AppShell.tsx` 与入口样式不再在根入口隐藏「Skip to main content」；
   首 Tab 可见并聚焦该链接，Enter 后焦点进入认证卡所属 `#main-content`，下一 Tab 可到主机
   领码指引。未改 AuthBoundary、SessionScope、Outlet 或认证提交路径。
3. **深链断言走真实入口。** `deep-link.spec.ts` 不再点击登录前已退役侧栏，而是从媒体库地址
   回到登录入口后由浏览器打开真实 `/rules`，登录后核对地址、真实标题和侧栏选中态。
   原生认证 spec 新增「504 未到服务端」独立临时库用例：读回仍待建号、显式领新码、旧码/
   密码清空且登录名保留、请求数不增、缺会话按已建号回到登录后进入系统设置；保留原晚到
   建号用例。

**实际验证（cwd `web/`，除标明根目录）。**

| 命令 | 实际结果 |
|---|---|
| `python3 scripts/check_governance.py`；`git diff --check`（根） | PASS；无输出 |
| `npm run typecheck` | PASS |
| `npm run test -- run src/features/entry/EntryPage.test.tsx src/shared/ui/AppShell.test.tsx` | 2 文件 / 47 passed |
| `npm run test -- run src/shared/auth/AuthControls.test.tsx src/shared/navigation/destination-model.test.ts src/routes/router.test.tsx` | 3 文件 / 55 passed |
| `npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts tests/e2e/deep-link.spec.ts --grep 'Task60[.]1|setup 504|explicit route choice'` | 4 passed |
| `npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts` | 14 passed |
| `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/action-readability.python.spec.ts` | 7 passed |
| `npm run build` | 成功，生产 `dist` 生成 |
| 改动文件 ESLint、Prettier `--check` | 全部通过 |

新增/调整覆盖：`EntryPage.test.tsx` 新增显式读回才提供新码、新码操作读到仍待建号、读回
已建号缺会话、读回已建号带会话、`setup_completed` 冲突五个方向；`AppShell.test.tsx` 核对
入口跳转链接存在且未隐藏；原生认证 E2E 核对跳转链接 Tab/Enter、504 前后请求数与账号状态。

**既有失败。** 完整 `deep-link.spec.ts` 为 14 passed / 1 failed：首个「direct deep entry」
仍断言重定向前可见旧侧栏。已在父版本 `e5c7cd85` 的干净临时 worktree 复现同一失败；本次
迁移的「explicit route choice」通过。未修改该无关场景，B 可按原计划判断。

**剩余风险/边界。** B 尚未审查本候选；未运行 B 的完整验收/Git 发布矩阵。新码恢复依赖
真实状态读回，B 仍应在独立临时部署复核晚到原提交、服务不可用和已建号两条交接分支。
定稿图片权利与 RO-2/RO-3 外观范围仍按原 Task 记录。

本轮约 38 分钟；实际测试/构建命令执行累计约 2 分钟，低于 30%。

### B Review Result

```text
Reviewed: ebcc84712fd13f6033f5f89e10213718a1a9c70e..f361233f499d79ebc03a4d4948b5e686bb85b667
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

- 上一轮三项修正通过。在真实生产入口，390 px 下 Tab 和 Enter 可跳到认证内容并展开领码指引。
  504 后状态核对只读，用户领新码后按 Enter 只提交一次，进入实际仍待初始化的系统设置。浏览器
  回归确认原建号请求晚到后可核对并继续，也确认在地址栏换成整理规则后登录会进入整理规则。
- 两位操作者在空实例分别领码并打开建号页。第一位建号成功后，第二位从仍打开的表单提交，服务端
  返回 `setup_completed`，页面切到登录，却要求使用第二位刚填的账号和密码。实际按提示登录会被
  拒绝。使用已经创建的管理员账号才能继续到系统设置。生产 `resident_entry api` 配临时 SQLite、
  主机领码和两个独立的浏览器上下文复现。
- Web 类型检查、全量 ESLint、Prettier 和生产构建通过，Vitest 113 项、Python 静态服务 15 项和
  原生可读性 7 项通过。认证、深链及切页合跑 38 项通过、1 项失败。失败用例是从未登录的浏览器
  打开探索后寻找旧侧栏，Task Base 同一用例通过。生产会话复核另确认读状态失败可原地恢复，重置
  密码撤销原会话，重新登录返回带参任务中心，期间未发业务写入。产物提供同源图片及正确 MIME，
  未观察到 CSP 违规。日志及截图在本机 `.git/validation-evidence/f361233f499d79ebc03a4d4948b5e686bb85b667/b-review/`。

### 本次修正的开发指导

1. **建号冲突后引导使用现有管理员账号。** `EntryPage.tsx` 的建号读回确认已有管理员且当前浏览器
   无会话时，沿用「已有管理员」反馈，指引使用现有管理员登录。当前需要初始化配置时，说明登录后
   进入系统设置。复用新码入口已有的相同反馈。用两个独立浏览器的建号旅程验收，先完成一个账号，
   再提交另一个已填好的表单。后提交者能从提示知道该用哪个账号，登录后进入真实系统设置。核对
   实例只有一个管理员、后提交的请求被拒绝，保留掉回包和原请求晚到的用例。
2. **用新入口验证匿名直达。** 更新 `deep-link.spec.ts` 首个场景，从浏览器打开 `/explore` 并等
   确认到达根入口，再核对真实认证卡、登录字段和页面标题，确认侧栏隐藏。保留只有一次会话状态
   请求、登录前未发业务读取的断言。

**Developer 交接前验证。** 在 `web/` 运行 `npm run typecheck`、`npm run build`、
`npm run test -- run src/features/entry/EntryPage.test.tsx`、
`npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts tests/e2e/deep-link.spec.ts --grep 'Task60[.]1|setup 504|direct deep entry'`
及改动文件的 ESLint、Prettier。根目录跑治理和 `git diff --check`。交接实际结果与精确 SHA，B
用修订候选复验生产交接及 T3 验收。

**Slice 60 结果重评。** RO-1 已有原生入口、主机领码、同页新码恢复和真实业务页面交接，需完成建号
冲突后的登录指引和匿名直达验收。RO-2 的系统设置外观分区、主题及背景选择和本地偏好恢复未交付。
RO-3 的主题覆盖和九个后台页面验收未交付。保留 Task 60.1 返工，修订候选通过后再判断下一 Task。

### Developer Fix Report (Round 2)

**候选。** 前一轮 B 审到 `f361233f`；本修正候选为包含本报告的 `READY FOR B REVIEW`
checkpoint（提交 SHA 由交接回复给出），基于该审查提交。起点工作区干净，`main` 未推送；
未触碰治理/私有文件，未发布。

**本轮实现。**

1. **建号冲突反馈改指现有账号。** `EntryPage.tsx` 新增共享 `setupAlreadyCreatedFeedback`，
   建号读回确认已有管理员且当前浏览器无会话时，以及新码入口读到同一结果时，使用同一反馈：
   说明只有实际完成的建号提交创建了管理员，指引用该现有管理员的登录名和密码登录；配置仍
   待初始化时明确登录后进入系统设置。第二个提交的表单不再把刚填但已被拒绝的账号密码当作
   可登录账号。读回、会话交接、防重复写入和原晚到/丢回包路径未改。
2. **两个独立浏览器验收冲突。** `web-account-auth.python.spec.ts` 新增 `[Task60.1]`
   用例，起独立临时 SQLite，两个独立浏览器上下文各领一个主机码并填好表单；先提交者建成
   唯一管理员并交接到 `/configuration` 的真实框架，后提交者提交旧表单收到 409，页面读回
   显示「已有管理员」反馈、保留其登录名；再用其被拒凭证登录确认被拒绝，改用现有 `admin`
   登录后进入真实 `/configuration`。用例核对账号数始终为 1、`bootstrap` 只收到一次 409。
   既有丢回包、晚到原提交和 504 新码用例保留并复跑通过。
3. **匿名直达改用真实入口。** `deep-link.spec.ts` 首个场景在浏览器打开 `/explore`，等到
   根入口后核对真实认证卡、登录名/密码字段、标题 `Sign in | MediaFlow` 和后台侧栏隐藏；
   仍断言登录前只有一次 `/api/auth/status`、无业务读取。该场景在 Task Base 上因旧侧栏断言
   失败，本迁移修复后整套文件通过。

**实际验证（cwd `web/`，除标明根目录）。**

| 命令 | 实际结果 |
|---|---|
| `python3 scripts/check_governance.py`；`git diff --check`（根） | PASS；无输出 |
| `.venv/bin/python -m unittest discover -s tests -p 'test_v2_ui.py'`（根） | 15 passed（本轮未改 Python/静态资源，复跑现有门禁） |
| `npm run typecheck` | PASS |
| `npm run build` | 成功，生产 `dist` 生成 |
| `npm run test -- run src/features/entry/EntryPage.test.tsx src/shared/auth/AuthBoundary.test.tsx src/shared/auth/AuthControls.test.tsx src/shared/ui/AppShell.test.tsx src/shared/navigation/destination-model.test.ts src/routes/router.test.tsx` | 6 文件 / 113 passed |
| `npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts tests/e2e/deep-link.spec.ts --grep 'Task60[.]1\|setup 504\|direct deep entry'` | 6 passed |
| `npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts` | 15 passed |
| `npm run test:e2e -- tests/e2e/deep-link.spec.ts` | 15 passed（上一轮 14/1 的旧侧栏场景已改走真实入口并通过） |
| 改动文件 ESLint、Prettier `--check` | 全部通过 |

`EntryPage.test.tsx` 的丢回包与冲突用例更新为共享反馈文案并断言不再出现「用刚提交的账号
密码登录」，冲突用例还核对无「Use a new setup code」重复入口；原生 E2E 的跳转、504 新码、
晚到请求计数和真实交接断言仍通过。

**已知限制。** 账号 harness 未挂 `ManagedConfigurationService`，`/api/configuration/status`
在该 harness 上固定为 503，故冲突用例对「真实系统设置」的证明是 `/configuration` 地址、
真实后台侧栏/账号菜单/`admin` 账号且入口场景消失，未断言未初始化配置内容。B 仍应在其
全功能临时部署复核建号后实际仍待初始化的系统设置。

**剩余风险/边界。** B 尚未审查本候选；未运行 B 的完整验收与发布矩阵。共享反馈文案仍需 B
在真实双浏览器旅程确认可理解；新码入口、晚到原提交、服务不可用与已建号带/不带会话分支
由既有自动化覆盖，未新增请求或凭证载体。

本轮约 10 分钟；实际测试/构建命令执行累计约 1 分钟，低于 30%。
