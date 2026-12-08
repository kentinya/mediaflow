# Task 65.1 — 通知清单、只读详情与开卡体验

依据：已激活的 [Slice 65](SLICE.md) Outcome 1 与 AC-01 的读路径、Outcome 6 的现有退出行为。
按用户委托由 A 代 B 规划；用户已确认激活 Task 65.1。Developer 按本 Task 实施，随后交 B 独立评审。
[Development Workflow](docs/development-workflow.md) 规定实施与测试分工。

```text
Task ID: 65.1
Task Type: SLICE
Parent Slice: 65
Status: READY FOR B REVIEW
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

### B Review Result

**FIX REQUIRED — 留在 Task 65.1。** B 独立审查
`7d69508859426573f29f51798d1a4e4ae119a5f2..97a5455e1dd8d3b216c828c3c7500e7710f6569b`；
复审起始分支 `main`，工作区干净。生产 Web 构建通过；真实 API／SQLite 浏览器 2 通过、1 失败（26.3 秒）。
通过项覆盖上轮阻塞：编辑读 503、超时重开独立 GET、静默期 Escape、重新入队后读回超时标旧及清单 HTTP 204。
失败项为固定稿和候选的编辑卡慢读连续帧对照。截图、帧数据、复现源和日志：
`.git/validation-evidence/97a5455e1dd8d3b216c828c3c7500e7710f6569b/b-task65.1-review/`。

#### 阻塞与开发指导

管理员登录 → 侧栏「通知」→ 键盘打开「编辑定义」→ 等到「加载中」→ 定义返回。
在 1280×760、影院深色、未开启减动效时，固定稿中卡片从 424px 连续展开至 666px，焦点留在卡内；
候选直接跳到 666px，焦点掉到网页正文。两项都属于本 Task 的同卡开场，不涉及表单内容改版。

1. 在 `notification-opening.ts` 保留本次开卡是否已显示加载态，结算为就绪或失败时仍交给
   `CardOpeningSurface`；在 `notification-card.tsx` 让同一呈现实例保留紧凑卡尺寸，
   用现有交接过渡，不重挂遮罩。保留快读直开、0.5／2／8 秒、原入口重开和减动效。
2. 紧凑卡的「关闭」移除时，把焦点交给完整卡的可操作控件；快读直接打开完整卡时也让焦点进入卡内。
   关卡回原入口，脏表单继续编辑后仍恢复原编辑位置。
3. Developer 用原 `[Task65.1]` 浏览器命令补上慢读编辑连续帧／同卡、卡内焦点、关卡回焦及减动效断言；
   用原 Vitest 命令（含 `src/features/operations/notification-opening.test.ts`）验证慢读结算保留展示状态，
   并复跑本轮已通过的开卡与投递用例。修复集中在通知接线，保持 Storage 的现有共用开卡行为。
   B 在修复候选上完成原 T3 门禁和两主题、三类视口对照；本轮因已确认阻塞未运行其余门禁。

#### Slice 65 结果复盘

| Outcome | 当前 |
|---|---|
| 1 清单、详情与开卡 | 两页签、错误恢复、投递结果已落地；慢读展开与焦点未通过，1:1 未验收。 |
| 2 新建／编辑／复制 | 既有新建、编辑仍在；按稿表单、可编辑复制和保存后定位待交付。 |
| 3 启停／删除与写入反馈 | 既有详情内启停仍在；行内确认、删除和六类提交／核对反馈待交付。 |
| 4 两种签名测试 | 既有详情和表单入口仍在；清单确认、结果分类和 8 秒未知结果交接待交付。 |
| 5 查看投递与恢复 | 真实死信恢复结果和读回超时分开；按稿确认、租约变化核对与未知回执恢复待交付。 |
| 6 退出、登录与稿外状态 | 静默期 Escape 与原位回焦复验通过；慢读进入完整卡的焦点未通过，命令后的续转随对应路径验收。 |

下一步：Developer 修复 65.1 后交 B 复审。未开启下一 Task。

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
