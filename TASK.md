# Task 60.1 — 真实认证入口与页面交接

Next Action: DEVELOPER CORRECTS TASK 60.1 AND RESUBMITS FOR B REVIEW

用户已授权实施 Task 60.1。Developer 开始返工时将状态从 `FIX REQUIRED` 转为 `IN PROGRESS`。
Task ID、Base、范围和验收标准沿用。A 代 B 的授权仅限本次规划；B 独立复核候选，A 负责
[Slice 60](SLICE.md) 终审。

```text
Task ID: 60.1
Task Type: SLICE
Parent Slice: 60
Status: FIX REQUIRED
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
`READY FOR B REVIEW` checkpoint（提交 SHA 由交接回复给出）。工作区原为干净，未触碰治理/私有文件。

**实现。** 根入口改用独占认证场景（`EntryScene`）：雪山星空同源背景、遮罩、品牌与卡片覆盖
会话检查、登录、首位管理员、重置、服务不可用和已登录交接；会话检查/核对期间不渲染可提交表单。
表单复用原提交/校验/领码/未知结果核对/回跳逻辑，新增可键盘展开的主机命令、复制与焦点切换，
保留登录名、密码清空和防重复写入；提交、核对或仍待原提交核对时禁用按钮与表单提交，并用同步
ref 关闭同 tick 双击窗口。AppShell 仅在 `/` 展示入口并隐藏后台侧栏/账号工具，AuthBoundary、
SessionScope、Outlet 和既有路由均不重挂；离开入口进入真实页面时不再叠加一次浅色页面淡入。
背景使用项目自有矢量 `web/public/appearance/snow-mountain-night.svg`（SVG 已在现有静态白名单，
未改 Python 加载器/CSP/MIME 表），来源与视觉替代差异见同目录 `NOTICE.md`。无后端、API、数据库、
权限、Cookie 或认证协议改动。

**实际验证。**

- 根：`python3 scripts/check_governance.py` PASS；`git diff --check` 无输出；
  `.venv/bin/python -m unittest discover -s tests -p 'test_v2_ui.py'` 15 passed。
- `web/`：`npm run typecheck` pass；目标 Vitest 6 个文件 109 passed；目标 ESLint 无问题；
  `prettier --check` 通过；`npm run build` 成功，`dist/appearance/snow-mountain-night.svg` 与
  `NOTICE.md` 随构建输出。
- `web/`：`npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts` 13 passed（含
  `[Task60.1]` 原生空实例/等待态/领码复制/建号/退出/重置视图/缺图回退/真实资产 MIME 断言）；
  `action-readability.python.spec.ts` 7 passed（含迁移后的 `[Task60.1]` 账号表单、坏输入、深链、
  账号菜单、退出、桌面/390 px/矮窗对比度与凭证不落盘）；`page-transition.spec.ts` 10 passed。
- 视觉证据保存于 `.git/validation-evidence/task60.1/`（登录、建号、重置、错误、窄屏、账号菜单）。
- 本轮约 29 分钟，实际命令测试执行约 5–6 分钟（约 20%，低于 30%）。

**剩余风险/边界。** 定稿照片的再分发权利未确认，采用等价的原创矢量场景并在 NOTICE 记录差异；
RO-2 主题/预设/本地图片和全站后台换肤不在本 Task。B 仍需执行任务书的全量 Web 静态/单测/构建、
完整认证/深链/页面切换和独立旅程验收；未推送、未发布。

### B Review Result

```text
Reviewed: ebcc84712fd13f6033f5f89e10213718a1a9c70e..052419f633517232c70cd49171b1eb42984ff7a3
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

- 生产构建成功，Python 静态服务检查 15 项通过。用临时 SQLite、生产 `resident_entry api` 和
  主机领码命令复现。建号请求在到达 API 前收到 504，入口只读回三次，实例仍待建号。重新领码填入
  后，提交按钮禁用，回车也没有发出第二次建号请求。刷新后提交同一新码，进入真实系统设置，仍可
  初始化空配置。根入口第一次按 Tab 到领码指引，原有「Skip to main content」不可达。
- 独立浏览器回归 3 项通过，覆盖允许的带参深链及刷新、403 保留账号、建号原请求晚到后在同页
  核对并进入系统设置。1 项失败，`deep-link.spec.ts` 的「更换回跳目的地」仍点击登录前旧侧栏。
  首次验证用的账号 harness 缺配置读取服务，真实系统设置交接已改由生产入口确认。其余 T3 门禁留待
  修订候选。日志及 390 px 截图在本机 `.git/validation-evidence/052419f633517232c70cd49171b1eb42984ff7a3/b-review/`。

### 本次修正的开发指导

1. **让新设置码能完成建号恢复。** 在 `EntryPage.tsx` 保留「Check current status」的只读核对。
   一次过早的空读回仍显示原提交待确认。服务恢复并读到仍需创建管理员时，给出可执行的「使用新
   设置码」操作，沿用原领码指引和建号表单。该操作先读取当前账号状态。仍待建号时，用户用新码
   显式提交一次。旧码和密码清空，登录名保留。若读回或提交确认管理员已创建，按现有会话状态直接
   继续系统设置，或引导用户登录后进入系统设置。用现有 API 的唯一管理员约束处理两个提交相遇的
   情况。状态检查本身只读，按钮和回车执行相同的提交规则。
2. **恢复入口的键盘跳转。** 在 `AppShell.tsx` 及入口样式恢复原跳转链接的键盘焦点。按 Tab
   时链接可见，按 Enter 后焦点到认证卡所属主内容区，之后可以继续操作领码指引或表单。
3. **通过真实入口保留深链断言。** 在 `deep-link.spec.ts` 从媒体库地址到登录入口之后，通过浏览器
   打开实际的 `/rules` 地址。登录后核对整理规则地址、真实标题和侧栏选中态。

**Developer 交接前验证。** 在现有原生认证 spec 补建号请求未到服务端的 504 用例，用独立临时库。
覆盖读回、领新码、明确提交、请求数、缺会话与已建号交接中的适用分支，并保留原有晚到用例。
在原生入口用例核对跳转链接的 Tab/Enter。在 `web/` 运行 `npm run typecheck`、`npm run build`、
`npm run test -- run src/features/entry/EntryPage.test.tsx src/shared/ui/AppShell.test.tsx src/shared/auth/AuthBoundary.test.tsx`、
`npm run test:e2e -- tests/e2e/web-account-auth.python.spec.ts tests/e2e/deep-link.spec.ts --grep 'Task60[.]1|setup 504|explicit route choice'`
及改动文件的 ESLint、Prettier。根目录跑治理和 `git diff --check`。交接实际结果与精确 SHA，B
用修订候选复验生产交接和本 Task 的原 T3 门禁。

**Slice 60 结果重评。** RO-1 已有原生入口、主机领码及真实业务页面交接，建号恢复和键盘入口待修正。
RO-2 的系统设置外观分区、主题及背景选择和本地偏好恢复未交付。RO-3 的主题覆盖和九个后台页面
验收未交付。保留 Task 60.1 返工，修订候选通过后再判断下一 Task。
