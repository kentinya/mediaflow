# Task 65.1 — 通知清单、只读详情与开卡体验

依据：已激活的 [Slice 65](SLICE.md) Outcome 1 与 AC-01 的读路径、Outcome 6 的现有退出行为。
按用户委托由 A 代 B 规划；用户已确认激活 Task 65.1。Developer 按本 Task 实施，随后交 B 独立评审。
[Development Workflow](docs/development-workflow.md) 规定实施与测试分工。

```text
Task ID: 65.1
Task Type: SLICE
Parent Slice: 65
Status: FIX REQUIRED
Task Base: 7d69508859426573f29f51798d1a4e4ae119a5f2
Difficulty: Medium
Test Level: T3
Planner: A for B (user-authorized)
Reviewer: Independent B
```

Task Base 沿用规划时的 `main` 基线。激活前工作区和暂存区干净，已核对实施输入未变化。

### Goal

管理员从侧栏打开「通知」，在 **Webhook／投递记录** 清单读到真实定义和投递。打开查看定义或查看投递时，
快读直接看到详情；慢读能在同一卡内等到详情；读取失败或超时后，可以关卡并从原处重开。
「新建 Webhook」「编辑定义」也用同一开卡节奏，进入后仍使用现有表单和命令。

现有[页签头部](web/src/features/operations/NotificationWorkspaceHeader.tsx)常驻刷新，
[投递清单](web/src/features/operations/DeliveryListPage.tsx)常驻筛选并使用有界游标。
[通知路由](web/src/routes/router.tsx)已有保留清单的嵌套路由，但四个子页面立即渲染普通状态卡，
没有按 0.5／2／8 秒分段，也没有统一的开卡期限。已有
[请求与缓存](web/src/features/operations/notification-query.ts)和
[弹卡及退出保护](web/src/features/operations/notification-card.tsx)可复用，不重建数据或操作协议。

### Implementation Scope

1. 对照固定稿 `#preview` 调整页头、两个页签、Webhook 卡、投递卡及两种详情的只读信息区。
   Webhook 展示 ID、启停、HTTPS 地址及四种可读事件；密钥引用状态和修订归入折叠诊断。
   投递卡展示事件、真实状态、目标、时间、尝试次数及最近结果；详情保留已知效果及目标阻断原因。
   只调整当前已可用入口，不加不可用的占位按钮；已有签名测试、复制、启停及投递恢复留在现有位置和提交路径。
2. 保留通知路由、标准读取与服务端动作投影。新建使用定义清单的 Active 和创建权限；查看／编辑用定义详情；
   查看投递用对应投递详情。区分真实空清单、没有可用 Active、权限拒绝及请求失败；
   失败只提供读恢复。默认页不渲染稿外刷新或常驻筛选工具栏；当有续页或已有状态条件时提供切换／清除。
   大清单保留既有有界读取、截断说明和投递游标；不要无界补抓。开关卡保留所处状态、分页位置、原有展开项和滚动位置。
3. 在通知页适配现成 [开卡计时](web/src/shared/ui/card-opening.ts)及 [同卡呈现](web/src/shared/ui/CardOpening.tsx)。
   新建、查看定义、编辑和查看投递均从点击或进入对应已认证深链开始计时；共享一次打开的 8 秒期限。
   前 0.5 秒仍在读取时不挂载遮罩、锁定背景或转移焦点；快读直接挂载完整卡。慢读在 0.5 秒时显示可关闭的紧凑卡，至少保留 2 秒，
   就绪时在同一遮罩和卡内展开；失败／超时分态，关闭后可重开。区分开卡读取和已打开后的重读，
   后者不重播进场，不擦掉确认输入或已知命令结果。
4. 只接纳当前开卡意图的读结果；同入口重复点击不续时。关闭、Back、切页、换对象、失效身份或到期时撤销该意图，
   能取消的读取即终止，不取消背景清单或其他合法读取。路由、焦点和卡片保持一致：
   关闭回原入口，不存在则回当前清单；迟到结果既不打开旧卡，也不让旧授权或旧数据进入当前卡。
   复用正式 401 续转、403 边界与脏表单独立确认，不改命令许可、回执核对或防重行为。

### Acceptance Criteria

- 从正式侧栏进入两个页签。双主题、桌面、390×520 和矮窗，比对本 Task 涉及的清单、只读详情和开卡。
  标题、状态、图标、诊断、滚动及焦点可用；短清单与稿一致，有续页的清单可翻页和清除状态条件。
  从筛选后的续页打开投递详情，关闭回同页、同位置；深链刷新和认证后能回原对象。
- 四个真实入口均覆盖首次开卡快、慢、明确失败、未返回及迟到。快读不闪卡；
  慢读可关闭且加载至少 2 秒；8 秒未就绪显示「加载超时」，有明确读取失败显示「加载失败」；
  未就绪不显示可写表单或恢复动作。既有无权/无 Active 原因可辨，不把 403 误作 401 或把失败误作空清单。
- 用连续帧核对同卡接入、背景不动、没有双遮罩或整页重播；键盘、Escape、减动效及自然滚到卡片末端可用。
  覆盖重复点击、开卡中退出、超时后同项重开与晚到响应、从一项快速切到另一项、认证变化。
  同一失败可关闭重开读到新状态，不用刷新浏览器或写请求。
- 清单、打开、关闭、只读恢复、切换或翻页没有配置写入、签名测试、投递恢复或媒体写入；
  现有显式 Save／Test／Recover 和独立退出保护仍走原路径，既有竞态和非重放断言保留。

### Required Tests

**Developer — 直接受影响**

- 根目录：`python3 scripts/check_governance.py`、`git diff --check`。
- `web/`：`npm run typecheck`；
  `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-presentation.test.ts src/entities/operations/notification.test.ts src/shared/ui/card-opening.test.ts src/shared/ui/modal-card.test.tsx`。
  在通知路由用可控时钟和悬置读取覆盖四入口的时序、归属、权限和无命令请求；保留既有 Save、签名测试和回执断言。
  对改动 Web 文件用 `npx eslint <changed-ts-files>` 和 `npx prettier --check <changed-web-files>`。
- `web/`：`npm run build` 后用真实 Python/SQLite 的现有运维浏览器夹具，新增用例标记 `[Task65.1]` 后运行
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.1' --output=test-results/65-1-developer`。
  正式侧栏验证快／慢开卡、失败重开和原位返回；延迟或丢响应在读边界注入，正常数据取自服务。

**B — 独立验收**

- 根目录：`.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`，复核实际读投影及现有权限／命令边界。
  `web/`：重复上面的相关 Vitest 和构建，跑 `npm run test:e2e -- tests/e2e/notifications.spec.ts --output=test-results/65-1-b-web`，
  验证已交付的打开、退出、测试和恢复旅程。既有筛选用例迁至有续页的场景或已筛选深链，不删除命令安全断言。
- 以生产资产跑 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.1|Notification|Webhook|two editors|outbox delivery|dead-letter delivery' --output=test-results/65-1-b-python`。
  复验正式登录续转、聚焦、选择不同对象、真实空态和有界续页、旧响应不串卡、显式命令不回归。
  按固定稿保留两种主题、三类视口的并排截图和关键连续帧；验收证据绑定候选 SHA 与设计稿 SHA-256。
  本 Task 为 T3，不变更 Python 写入或共享 UI 行为；Slice 最终 T4 门禁仍按 Contract 执行。

### Non-goals

不实现可编辑复制、行内启停／删除／发送测试的新增入口、三类表单重排或新提交节奏／回执；不改投递恢复命令和确认流程。
不改后端发布、签名、Outbox、权限、数据库和共享 Shell，不搭建页外新功能。

### Developer Completion Report

- Checkpoint: Status READY FOR B REVIEW（见该 Checkpoint 提交说明；本轮为 FIX REQUIRED 后的修复候选）。

#### FIX REQUIRED 修复轮次

1. **开卡失败后重新读取。** 编辑卡的定界开卡改由本次入口自己的读取决定：
   `notificationDefinitionDetailQueryOptions` 变为每次进入都读取，且该查询携带自身取消信号；
   `useNotificationQueryOpening` 以 `isFetchedAfterMount` 判定本次读取是否已落定，5xx 的**失败文档**
   （`data.ok === false`）与抛出错误归为同一 `failed`。关闭编辑卡时
   `cancelQueries` 结束本次读取，重开即新 GET。开卡失败不再显示「当前生效配置不包含这个 Webhook 定义」，
   卡片在失败标记下给出定界原因行；新建仍只使用清单本身的有效读取，Escape 取消仅结束本次开卡意图。
2. **静默 0.5 秒可 Escape。** `NotificationCard` 在 `reading` 阶段挂一个只作用于本卡的开卡退出监听：
   不建遮罩、不锁滚动、不设焦点陷阱，回原入口；进卡后的 Escape、脏表单退出与浏览器返回仍走 `useModalCardGuard`。
   它复用同一 `attemptClose`，因此静默期按 Escape 与按关闭走完全相同的退出与脏输入确认，不新增旁路。
3. **投递结果与旧状态。** `useNotificationReadback` 新增 `attempted`：本次开卡一旦重读，卡片只由该重读决定；
   重读在途时保留旧行并提示「正在读取最新投递」，重读失败或超时标为「最新读取失败」并禁用恢复；
   已完成的命令结论（如「重新入队已完成」）继续显示。`notification-presentation` 新增
   `deliveryLatestResultLabel`：HTTP 2xx 回执直接显示 `HTTP 204`，`http_NNN` 失败类别只显示一次，
   清单与详情都改用它；详情去掉重复的「响应证据」并新增「最近结果」，命令与恢复路径未改。
- 新增 `notification-opening.ts`：一次开卡只拥有一个意图，复用 `startCardOpening` 的 0.5／2／8 秒；
  同一主体就地重读（不重播进场），换主体、换账号、关闭或超时后撤销并中止，迟到结果不入卡。
- 四个入口（新建、查看定义、编辑、查看投递）接线：`reading` 不挂载任何遮罩、锁定或焦点陷阱，
  `loading` 才挂最紧凑卡并在同卡交接到内容。清单的读数改为路由级开卡读取，命令结果后再就地读回。
- 清单：去掉稿外常驻刷新与筛选工具栏；投递列表在已应用状态时只保留该状态的切换与清除，
  续页时才出现翻页。真实空清单、无可用 Active、权限拒绝与读失败仍分开呈现。
- 详情页保留已知命令结果：命令成功后的读回失败不抹掉「定义已发布」等结论，并提示关闭后重开。
- 合法命令与回执路径未改：Save／签名测试／启停／复制／投递恢复仍走原 mutation 与既有防重；
  仅把最终的「读回」从被 invalidate 的 query 换成卡片自己的就地读。

测试（修复候选实际执行，均通过）：

- `web/`：`npm run typecheck`；`npx eslint`／`npx prettier --check`（改动 Web 文件）；
  `npm run build`。
- `web/`：`npm run test -- run src/features/operations/NotificationRouter.test.tsx
  src/features/operations/notification-opening.test.ts src/features/operations/notification-presentation.test.ts
  src/entities/operations/notification.test.ts src/shared/ui/card-opening.test.ts src/shared/ui/modal-card.test.tsx`
  （6 个文件，117 passed），含新增的编辑 503、编辑超时后重开新 GET、静默期 Escape（查看定义与新建深链）、
  投递读回超时后旧状态标记与已知命令结果、以及投递最近结果映射。
- `web/`：`npm run test:e2e -- tests/e2e/notifications.spec.ts`（11 passed）；
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts
  -g 'Task65\.1'`（5 passed，生产 Web 资产 + 真实 Python/API/SQLite/Notification Worker）。
- 根目录：`python3 scripts/check_governance.py`；`git diff --check`；
  `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`（30 passed，读投影未变）。
- 另外用 B 的复现源（B 证据目录中的三份 Playwright 用例）在修复候选上重跑：3/3 通过，
  其中超时后重开确实发出第二次定义 GET；投递复现用例在修复候选上通过（清单显示 `HTTP 204`）。
  这些临时用例已删除，不进入本次提交。

既有旅程的定位改动：`notifications.spec.ts` 的密钥就绪断言移到诊断信息内（与设计一致），
`operations-inventory.python.spec.ts` 的死信用例改为按已筛选深链进入（常态页不再有筛选工具栏）。
未改安全断言。

剩余风险与待 B 复核：B 仍须按 Task 跑 T3 门禁、两种主题／三类视口并排截图与连续帧，
并确认滑动、矮窗与分页状态条件。Slice 最终 T4 未在本轮执行。

### Developer Round 2 (after FIX REQUIRED)

Status: READY FOR B REVIEW。修复只落在通知开卡接线与用例，未改 Storage 共用开卡、后端或命令路径。

- `notification-opening.ts`：`useNotificationQueryOpening` 的 `shown` 改为「本次开卡已画出紧凑卡」的稳定事实
  （`phase === "timeout" || shownAt !== null`），结算为 `ready`／`failed` 时不再归零。慢读结算后仍把紧凑卡尺寸交给
  `CardOpeningSurface`，快读（从未画紧凑卡）保持 `shown: false`。
- `notification-card.tsx`：开卡期间只挂载**一个** `CardOpeningSurface` 实例，`loading → ready/failed/timeout`
  都在同一实例内切换；`ready` 阶段不再换成第二个 surface，因此 `compactBoxRef` 的紧凑盒尺寸与 280ms 交接动画继续生效，
  没有第二个遮罩或整页重播。焦点：紧凑期落在 `.mf-card-opening-dismiss`；交接时该按钮被移除后，
  `useNotificationOpeningFocus` 依 `phase` 再落到本卡 `.mf-modal-close`（其次首个可用按钮），
  快读直接打开完整卡时同样进入卡内；关卡仍由 `useModalLayer` 回到原入口。

测试（本轮修复候选实际执行，均通过）：

- `web/`：`npm run typecheck`；`npx eslint`（3 个改动 TS 文件）；
  `npx prettier --check`（改动 Web 文件）；`npm run build`。
- `web/`：`npm run test -- run src/features/operations/NotificationRouter.test.tsx
  src/features/operations/notification-opening.test.ts src/features/operations/notification-presentation.test.ts
  src/entities/operations/notification.test.ts src/shared/ui/card-opening.test.ts src/shared/ui/modal-card.test.tsx`
  （6 文件，118 passed）。新增 `notification-opening.test.ts` 用例断言慢读结算保留 `shown: true`。
- `web/`：`npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts
  -g 'Task65\.1'`（6 passed，生产 Web 资产 + 真实 Python/API/SQLite/Notification Worker）。
  新增 `[Task65.1] a slow edit grows the same card into its form and keeps focus inside`：连续帧采样宽度、
  是否挂载真实表单、焦点是否在卡内、有无 280ms 交接，断言出现中间宽度（424→…→666）、交接动画存在、
  每个已就绪帧焦点都在卡内；并核对关卡回原入口、减动效下无 280ms 动画且焦点仍进入卡内。
- `web/`：`npm run test:e2e -- tests/e2e/notifications.spec.ts`（11 passed）。
- 根目录：`python3 scripts/check_governance.py`；`git diff --check`；
  `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`（30 passed）。
- 另用 B 上一轮的复现源 `b-task65-1-handoff.python.spec.ts` 在本候选上重跑：通过；
  产品帧宽度为 424…666 的连续序列、`animate: true`、每帧 `inside: true`，与固定稿帧一致。
  该临时用例已删除，不进入提交。

本轮未复核的项：两种主题／三类视口并排截图、矮窗与分页状态条件、Slice 最终 T4；由 B 在复审候选上执行。

### B Review Result

**FIX REQUIRED — 留在 Task 65.1。** B 独立审查
`7d69508859426573f29f51798d1a4e4ae119a5f2..27f002cd18e697cbdeb71010d98e4c82952f91a1`；
起始分支 `main`，工作区干净。生产构建通过；Python 通知测试 30 通过，Vitest 118 通过，
模拟 API 浏览器 11 通过，真实 API／SQLite 通知回归和独立慢读帧对照 16 通过。
慢读编辑卡现从 424px 连续展开至 666px，焦点留在卡内，减动效和关闭回焦也通过。
另有两个产品验收用例失败：同数据双主题、三视口的只读详情对照，以及 21 条真实投递的分页状态切换。
原视觉夹具曾因读错 API 字段退出，修正后取得 24 组截图。日志、截图、连续帧及复现源在
`.git/validation-evidence/27f002cd18e697cbdeb71010d98e4c82952f91a1/b-task65.1-review/`。

#### 阻塞与开发指导

1. **按固定稿完成两种详情的只读信息区。** 管理员在 390×520 从「通知」点「查看定义」：
   候选在诊断折叠时仍两次占用主区显示密钥引用，地址、事件和重试参数被挤开；固定稿先给标识与状态，
   随后集中列出地址、事件、请求超时、最大尝试次数和重试间隔。点同数据的「查看投递」时，
   候选又用长 ID 和说明占据标题区，更新时间只在诊断里；固定稿的「查看投递」直接给事件／状态、
   Webhook、投递标识、更新时间、尝试次数及最近结果。调整 `NotificationDetailPage.tsx` 与
   `DeliveryDetailPage.tsx`：按稿排这两个事实区，把密钥引用状态和修订集中到折叠诊断；
   保留真实接收效果、阻断原因、读回失效提示及现有命令入口／提交路径。
   同步对照通知头部与清单卡间距、可用入口样式；不改共享 Shell，不做下一 Task 的表单和命令迁移。
2. **只有短的未筛选清单隐藏状态切换。** 管理员从侧栏进「投递记录」，有 21 条时可点「下一页」，
   但无法直接切到「死信」；只有事先打开带状态的深链才看得到状态控件。
   在 `DeliveryListPage.tsx` 用已有续页或已应用状态两个条件提供切换；只在有状态时显示清除。
   切换状态从该条件第一页读取，保留短清单无工具栏。验证第 2 页开详情、关卡回同一页和原入口，
   并确认清除时回全部的第一页，全程只发 GET。
3. Developer 按原 Required Tests 执行，Vitest 加 `src/features/operations/notification-opening.test.ts`；
   用既有 `[Task65.1]` 浏览器夹具给出真实续页切换、读详情、诊断和窄矮窗滚动的验收结果。
   保留已通过的慢读、回焦、读回及原命令用例。B 在修复候选上复验同数据截图及原 T3 门禁。

#### Slice 65 结果复盘

| Outcome | 当前 |
|---|---|
| 1 清单、详情与开卡 | 开卡节奏、慢读交接及焦点通过；只读信息区和续页状态切换未通过，1:1 未完成。 |
| 2 新建／编辑／复制 | 既有新建、编辑可发布；按稿表单、可编辑复制及保存后定位待交付。 |
| 3 启停／删除与写入反馈 | 既有详情内启停；行内确认、删除和统一提交／核对反馈待交付。 |
| 4 两种签名测试 | 既有详情和表单测试；清单确认、结果分类和超时交接待交付。 |
| 5 查看投递与恢复 | 真实投递、恢复及失败读回可辨；详情对照、按稿确认、租约变化核对与未知回执恢复未完成。 |
| 6 退出、登录与稿外状态 | 当前登录续转、关闭回焦与减动效通过；新命令的登录续转随对应路径验收。 |

下一步：Developer 修复 65.1 后交 B 复审。未开启下一 Task。

### Developer Round 3 (after FIX REQUIRED)

Status: READY FOR B REVIEW。修复只落在两个只读详情卡、投递清单工具栏和对应用例；
未改共享 Shell、后端、命令与回执路径。

- `NotificationDetailPage.tsx`：标题改为稿内「查看定义」，主体先给标识与启停的 identity 行，
  随后是一列事实：HTTPS 接收地址、订阅事件、请求超时、最大尝试次数、重试间隔。密钥环境变量、
  密钥引用状态、修订与发布方式移入折叠的「诊断信息」；主区不再重复密钥引用。可访问名仍是
  `Webhook <id>`，编辑、签名测试和读取最新定义的入口与提交路径未动。
- `DeliveryDetailPage.tsx`：标题改为「查看投递」，identity 行给事件名与状态；事实列给 Webhook、
  投递标识、更新时间、已尝试、最近结果和已知接收效果。长 ID 与更新时间不再占用标题区，
  诊断集中保留事件标识、失败类别、租约、下次自动尝试、服务端证据等。恢复命令、确认与回执未改。
- `NotificationListPage.tsx`、`DeliveryListPage.tsx`、`styles.css`：清单卡改为稿内的信息列＋
  入口列＋跨列诊断两行网格，入口最小高度与字号对齐稿内入口。投递清单在有续页或已有状态条件时
  提供状态切换，只在已应用状态时显示「清除筛选」；短清单仍无工具栏。
- `NotificationRouter.test.tsx`：新增三例——续页无状态条件时只给切换不给清除，且切换进入该条件；
  定义卡事实列与折叠诊断的归属（密钥引用不在主区）；投递卡 identity／事实列归属。
  既有用例的标题与状态计数断言随真实布局更新，安全断言未变。
- `operations-inventory.python.spec.ts`：新增两例真实夹具用例 `[Task65.1]`——21 条真实投递的
  续页切换、第 2 页开详情、关卡回同一页与同入口、清除回第一页且全程只发 GET；两种视口
  （390×520、1280×380）下两个详情卡的信息区、折叠诊断与卡内滚动、关闭可见。
- `notifications.spec.ts`：密钥就绪与「读取最新定义」断言移到诊断内，命令与防重断言未改。

测试（修复候选实际执行，均通过）：

- 根目录：`python3 scripts/check_governance.py`；`git diff --check`；
  `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`（30 passed）。
- `web/`：`npm run typecheck`；`npx eslint`／`npx prettier --check`（改动 Web 文件）；`npm run build`。
- `web/`：`npm run test -- run src/features/operations/NotificationRouter.test.tsx
  src/features/operations/notification-opening.test.ts
  src/features/operations/notification-presentation.test.ts
  src/entities/operations/notification.test.ts src/shared/ui/card-opening.test.ts
  src/shared/ui/modal-card.test.tsx`（6 文件，121 passed）；
  全量 Web 单测 `npm run test -- run`（122 文件，1964 passed）。
- `web/`：`npm run test:e2e -- tests/e2e/notifications.spec.ts`（11 passed）；
  `npm run test:e2e -- --config=playwright.python.config.ts
  tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.1'`（8 passed，生产 Web 资产 + 真实
  Python/API/SQLite/Notification Worker）。
- 另用 B 上一轮的两份复现源在候选上重跑：视觉对照 6 组视口全部
  `readinessBeforeDiagnostics: false` 且标题一致；分页用例在 21 条投递上找到状态切换并通过。
  两份临时用例已删除，不进入提交。

本轮未复核的项：两种主题／三类视口并排截图的逐像素差、Slice 最终 T4；由 B 在复审候选上执行。

### B Review Result — Round 3

```text
Reviewed: 7d69508859426573f29f51798d1a4e4ae119a5f2..5d28b1d412a99735ae30c68c4fc760f752ed395e
Decision: FIX REQUIRED
Task blockers: 常态详情的读取按钮挤占首屏，两个只读信息区未达到固定稿的窄窗和矮窗布局。
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

- 已通过：21 条真实投递可切换状态，第 2 页查看后回原页和入口，清除回第一页，全程只读；
  两类详情已改正标题、事实归属和折叠诊断。慢读展开、失败和超时重开、回焦、恢复读回失败保留已知结论均通过。
- B 验收：正式 Python/API/SQLite 浏览器 19 项、模拟 API 浏览器 11 项、Vitest 6 文件 121 项、Python 通知专题 30 项通过；
  生产构建、类型检查、治理及 `git diff --check` 通过。日志、固定稿摘要、两主题三类视口截图及连续帧：
  `.git/validation-evidence/5d28b1d412a99735ae30c68c4fc760f752ed395e/b-task65.1-review/`。

#### 阻塞与开发指导

1. 管理员从侧栏进「通知」，用 390×520 打开「查看定义」核对密钥引用。固定稿打开后即可看到「诊断信息」；
   候选的「读取最新定义」在标识下另占一行，管理员须先滚卡才看见诊断，两种主题相同。
   同一管理员在 1280×380 的「投递记录」打开死信，固定稿首屏有「更新时间」，候选到「投递标识」即被底栏截断。
   对照 `light-390x520-view-{design,product}.png`、`dark-390x520-view-{design,product}.png` 和
   `dark-1280x380-delivery-{design,product}.png`。这是详情首屏的只读信息差异，不是签名测试或恢复入口的位置差异。
2. 在 `NotificationDetailPage.tsx`、`DeliveryDetailPage.tsx` 和通知详情样式中，让常态身份行仅显示标识／事件和状态，
   将两处手动读取入口移到诊断内；已知读取失败或读回失效时在提示旁仍可直接重新读取。
   按稿收齐事实行间距，在上述视口让诊断入口／更新时间在初始状态可见。保留卡内滚动、焦点、已知结果与现有命令路径。
3. 补现有 `[Task65.1]` 实际导航用例：不滚动先核对诊断入口和更新时间确实在卡片可视区，再打开诊断；
   走一次读回失败后的重读，确认只发 GET。原用例只检查 DOM 中有事实文字和诊断可点击，点击会自动滚动，不能证明首屏可见。
   Developer 跑原受影响门禁；B 在下一候选复核两主题的窄、矮视口及同卡读回。

#### Slice 65 结果复盘

| Outcome | 当前 |
|---|---|
| 1 清单、详情与开卡 | 清单和续页操作通过，开卡时序通过；两类详情的常态首屏仍需修正。 |
| 2 新建／编辑／复制 | 既有新建／编辑不回归；按稿表单、可编辑复制、保存后定位待交付。 |
| 3 启停／删除与配置提交反馈 | 既有启停不回归；行内确认、删除、按稿提交和原请求核对待交付。 |
| 4 两种签名测试 | 既有显式签名测试不回归；清单确认、结果分类和超时交接待交付。 |
| 5 查看投递与安全恢复 | 真实投递、既有重入队及失败读回通过；详情首屏和按稿确认、租约变化及未知回执恢复待交付。 |
| 6 退出、登录与稿外状态 | 现有续转、回焦及减动效保留；新增命令的认证和退出随对应 Task 验收。 |

### Developer Round 4 (after FIX REQUIRED)

Status: READY FOR B REVIEW。修复只落在两个只读详情卡、通知详情样式和对应用例；
未改共享 Shell、后端、命令提交与回执路径。

- `NotificationDetailPage.tsx`：身份行只保留标识与启停（及「定义无效」标记），手动「读取最新定义」移到折叠的
  「诊断信息」末尾；读回失效时「重新读取定义」直接出现在「最新读取失败」提示旁。事件徽标收进单个
  `dd` 值容器，事实列按稿连续排列，不再被两层网格叠加出一行额外间距。
- `DeliveryDetailPage.tsx`：身份行只保留事件与状态，手动「读取最新投递」移到诊断末尾；读回失效提示旁同样
  给出「重新读取投递」。事实列顺序与稿一致：Webhook、投递标识、更新时间、已尝试、最近结果、已知接收效果。
- `styles.css`：`.mf-notification-card-scroll` 与 `.mf-notification-facts` 的间距归零（稿内事实行只有
  自身的 10px 行距），新增 `.mf-notification-diagnostics-actions` 与事件值容器规则。命令、恢复与状态提示未动。
- `NotificationRouter.test.tsx`：两处详情归属用例改为断言诊断折叠时手动读取只在诊断内、身份行不含读取控件。
- `operations-inventory.python.spec.ts`：`[Task65.1]` 的两卡用例改为真实导航后测量首屏——未滚动时身份行与
  前四条事实在可见读数区内，390×520 的「诊断信息」入口也在可视区；打开诊断后点「读取最新定义」只增加
  一次该定义的 GET；投递卡同法核对「更新时间」在首屏、诊断内「读取最新投递」只增加一次投递 GET，
  两者都断言窗口内无任何非 GET。截图取样在未操作前完成。
- `notifications.spec.ts`：「读取最新投递」断言先打开诊断（与设计一致），命令与防重断言未改。

测试（本候选实际执行，均通过）：

- 根目录：`python3 scripts/check_governance.py`；`git diff --check`；
  `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`（30 passed）。
- `web/`：`npm run typecheck`；`npx eslint`／`npx prettier --check`（改动 Web 文件）；`npm run build`。
- `web/`：`npm run test -- run src/features/operations/NotificationRouter.test.tsx
  src/features/operations/notification-opening.test.ts src/features/operations/notification-presentation.test.ts
  src/entities/operations/notification.test.ts src/shared/ui/card-opening.test.ts src/shared/ui/modal-card.test.tsx`
  （6 文件，121 passed）。
- `web/`：`npm run test:e2e -- tests/e2e/notifications.spec.ts`（11 passed）；
  `npm run test:e2e -- --config=playwright.python.config.ts
  tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.1'`（8 passed）；
  同文件的 `-g 'Notification|Webhook|two editors|outbox delivery|dead-letter delivery'`（10 passed，
  生产 Web 资产 + 真实 Python/API/SQLite/Notification Worker）。

首屏实测（生产资产，未滚动、未点任何控件）：390×520 定义卡的身份行、五行事实与「诊断信息」入口都在
读数列可视区内；390×520 与 1280×380 的投递卡「更新时间」都在可视区内；1280×380 的定义卡身份行与前四条
事实在可视区内（稿内在该矮窗同样只到「请求超时」）。证据：
`.git/validation-evidence/878553689d575111e89bd9a39f4afbb146aca8ea/65-1-developer-round4/`。

本轮未复核：两种主题／三类视口并排截图的逐像素差、Slice 最终 T4；由 B 在复审候选执行。
