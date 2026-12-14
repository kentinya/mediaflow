# Task PATCH-20261214-1 — 通知页反馈与投递清单续载

Next Action: Developer 修正投递恢复读回的已浏览范围、焦点与真实空态，再提交候选。

用户已授权激活，按[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)执行。
激活前 `main` 为 `554ea51ecbfc2575cb9330c612c30d1af43b3cc0`，相对 Task Base 仅增加规划文档。
工作区和暂存区干净，治理预检通过，固定稿散列吻合。

```text
Task ID: PATCH-20261214-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: 2c89f39b7a207bd72fe6f7f5d5cb6dc37d517713
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

### 目标与基线

管理员从侧栏进入「通知」。Webhook 开卡的等待、失败和超时在同一紧凑卡呈现。表单准确区分配置校验拒绝、
核对回执后确认未保存和签名测试结果未知，保留可继续编辑的输入。投递记录向下追加，开卡和恢复后回到
同一筛选与阅读位置。两张清单在慢读或失败时按已确认的数据状态呈现，可继续只读恢复。

规划前 `main` 指向 Task Base，工作区和暂存区干净，仓库可写，治理检查通过。适用
`REQ-NOTIFY-001/002`、`V2-CONFIG-005`、`V2-RUNTIME-002`、`V2-AUTH-005/010/011`、
`V2-ROUTE-001/004`、`V2-UX-004/012`。
[通知旅程](docs/product-experience.md#notification-definitions-and-deliveries) ·
[通知合同](docs/architecture.md#notifications-and-operational-logging) ·
[Slice 65 验收](docs/progress.md#latest-accepted-closure--slice-65)

视觉基准为《MediaFlow-Webhook-交互离线设计稿.html》的 `#preview`，SHA-256
`5c2a6b85e1a4ba43f9945a1a8bc170981bc214398dfafa274f4c8107c1071388`。固定副本位于 Git common dir 的
`validation-evidence/4df89b63d8d9b11239a363280eabd17ea5324fe9/webhook-design/<设计稿 SHA-256>/reference.html`。
列表整体读取反馈按「识别配置」，投递续载按「探索」的向下追加交互。实际回执、投递效果和可用动作由现有服务提供。
[识别配置清单](web/src/features/rules/RecognitionConfigurationRead.tsx#L98) ·
[探索续载](web/src/features/explore/ExplorePosterGrid.tsx#L95)

### 实施顺序

1. **固定紧凑开卡。** 当前失败和超时应用自动高度。新建、编辑、复制、查看定义、查看投递的「加载中／加载失败／
   加载超时」共用原卡，桌面外框为 424×194 px，窄屏沿用可用宽度，矮窗为三态使用相同视口上限。固定标题和关闭按钮，
   失败原因在卡内可读。沿用 0.5 秒揭示、可见后至少 2 秒、8 秒截止和迟到结果隔离。快读直接呈现完整卡，慢读成功
   在同一卡内展开，关闭后从原入口重新读取。覆盖键盘、深链和减动效。
   [通知卡](web/src/features/operations/notification-card.tsx#L469) ·
   [当前尺寸](web/src/shared/ui/styles.css#L22070)
2. **整套校验及确证拒绝。** 当前完整候选校验通过通用 `invalid_request` 返回，表单显示嵌入式通用错误。
   在现有 Webhook 响应和原请求回执中携带兼容、脱敏的候选整体校验分类。新建、编辑和复制共用已有卡内浮层，
   显示「未保存」及明确原因，保留输入、滚动和字段位置，关闭按钮接焦，关闭提示后回当前可用操作。字段错误继续定位
   对应字段；持久化回滚、运行态失败、版本和权限拒绝沿用各自原因和恢复动作。仅在原请求核对确证拒绝时显示
   「已确认：本次未保存」，保留该原因对应的恢复动作。
   [完整候选校验](mediaflow/application/configuration_objects.py#L841) ·
   [回执记录](mediaflow/interfaces/service_api.py#L18406) ·
   [原请求读取](web/src/features/operations/notification-publication.ts#L109)
3. **签名测试和表单呈现。** 8 秒无明确测试结果时收卡并保留现有提示。原账号从新建／编辑原入口重开时恢复输入与
   「超时与重试」开合；同一基线直接显示表单，换版时保留输入并提供核对。版本拒绝显示「本次测试未发送」，清掉
   「签名测试失败」标记。「读取最新配置」仅发读请求，完成后焦点回卡内；编辑对象已变时保存仍需核对。
   按离线稿收紧完整表单默认高度、间距和页脚位置；对齐删除成功与字段拒绝的文案。正式登录、放弃修改确认及接收端
   明确失败的原因、投递效果和恢复资格沿用现行合同。
   [新建重开](web/src/features/operations/NotificationNewPage.tsx#L290) ·
   [编辑核对](web/src/features/operations/NotificationEditorPage.tsx#L645)
4. **两张清单整体读回。** 现有读回失败仍展示旧行，投递恢复还会立即插入等待横幅。保留原操作的已确认结果；
   两张清单共用「有效数据原位保留、确证落后时同区域占位、慢读延迟提示、明确失败显示失败与重新读取」的规则。
   Webhook 用已确认的发布／Active 版本判断读回；从实际读回结果定位新建、复制和编辑行。投递恢复按当前筛选读回
   已浏览范围，已确认变更后只从当前数据恢复清单。整体重新读取只发清单 GET；列表 GET 与卡片开卡及原请求的
   8 秒核对窗独立。先确认结果，再据此提示；当前行同值、消失或晚到的清单变化均不能证明原请求结果。
   [Webhook 读回](web/src/features/operations/NotificationListPage.tsx#L115) ·
   [投递读回](web/src/features/operations/DeliveryListPage.tsx#L136)
5. **投递记录向下追加。** 撤下上一页／下一页及末页回首页逻辑。沿用 `GET /api/notifications` 的状态条件、每批
   20 条和向后游标，接近底部时追加一批，按投递 ID 去重，保留服务端顺序；同一游标单飞，确认到末尾后停止。
   单批慢读在尾部延迟提示；失败保留已读行，尾部只重试该批。筛选、会话、离页以及整体重读各自隔离旧响应。
   关闭详情或取消恢复保留已读范围、原滚动及焦点。恢复读回从同一筛选首游标重建已浏览范围，从新边界续载，
   优先锚定原行，原项离开筛选时回焦相邻可用行，真实空清单聚焦清单。保留既有状态深链与两种恢复动作。
   [当前翻页](web/src/features/operations/DeliveryListPage.tsx#L513) ·
   [耐久游标](mediaflow/interfaces/service_api.py#L6553)

### 验收

- [ ] 正式管理员从侧栏进入通知，五个读取入口覆盖快读、慢读后成功、慢读后失败、8 秒超时及迟到结果。
  桌面、390×520、矮窗、深浅两色和减动效核对连续帧；三种紧凑状态的外框、标题和关闭按钮等位，失败原因完整，
  关闭后焦点回原入口，重开可读。
- [ ] 新建、编辑、复制的整套校验失败都显示稿内浮层、明确原因和可关闭入口，输入及滚动保留。
  用真实候选校验拒绝和丢失直接回执验证确证提示，核对一次提交、原请求证据、已生效版本和审计；字段、换版、权限和
  写入失败反馈可区分。未知、超时及重开不重放写入或核对旧请求。
- [ ] 同账号签名测试未知后重开，填写值和高级设置开合恢复，同版本无额外横幅；换版有必要的核对。
  覆盖明确未发送、接收端拒绝、响应超时及换版后只读，确认焦点仍在卡内。每次确认最多发送一次签名请求，
  测试不发布配置、不创建投递；配置发布不发签名测试。
- [ ] 两张清单分别验证同版／有效数据慢读原位保留、已知落后保持占位、明确失败替换为失败状态及只读重试。
  成功通知以确证为依据，读取失败不改写已知结果。快读无等待闪烁，真实空、401／403 和传输失败分流。
- [ ] 真实投递清单至少三批，验证触底追加、同游标单飞、记录顺序及去重、末尾停止、尾部单批失败与恢复；
  切换筛选、离开标签或切换会话后释放迟到响应，当前列表、滚动及焦点保持正确。在后部打开、取消和恢复投递，
  验证已读范围与上下文、筛选项迁出时邻近回焦、只恢复所选投递，保留接收方及 Worker 租约围栏。
- [ ] 复录受影响场景至下载文件夹下按候选 SHA 命名的目录，并附索引。06m 用整套候选校验拒绝、丢弃直接回执、
  核对原请求确认未保存；12l／13j／14j 用约 1.3 秒后返回响应超时的本地接收端夹具，保留「发送中」至明确失败。
  逐态对照包含 06r、13k、14k、紧凑三态和连续清单，验收记录实际故障注入点及候选、设计稿散列。

### 测试分工

**Developer** 在仓库根目录运行：

```sh
python3 scripts/check_governance.py
git diff --check
.venv/bin/python -m unittest tests.test_webhook_management tests.test_v2_notification_operations tests.test_notification_delivery_management tests.test_webhook_url_security
```

在 `web/` 运行：

```sh
npm run typecheck
npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-opening.test.ts src/features/operations/notification-form-result.test.ts src/features/operations/notification-submission.test.ts src/features/operations/notification-test-result.test.ts src/entities/operations/notification.test.ts
npm run build
npm run test:e2e -- tests/e2e/notifications.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'PATCH-20261214-1|Task65'
```

新增浏览器用例标记 `PATCH-20261214-1`。将旧的翻页、末页回退及保留旧行的断言改为确认后的续载和整体读回规则，
保留原用例的权限、请求次数、结果确认、焦点和租约断言。对变更文件执行对应 Ruff、ESLint 和 Prettier 检查。

**B** 审查完整 Base..候选，运行[适用 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
用候选生产 Web 资产在独立 Python／SQLite 实例复跑上列原生通知用例，并独立复现读回和续载交叠、原请求明确拒绝、
签名测试未知草稿、401／403、只读令牌和 Worker 租约竞争。保留候选 SHA、真实结果、逐态对照和连续帧。PASS 后同步
通知旅程及相关 CURRENT 约定，沿用独立 Task 的结案流程。

### 范围边界

范围限通知页及支撑明确反馈所需的兼容回执字段。保留现有通知路由、Webhook 100 条清单边界、投递游标 API、原子发布、
审计、签名发送、单条投递恢复和媒体结果边界。范围排除其他工作区布局、通知渠道或事件扩充、批量恢复、自动重发、
数据库迁移和部署。Slice 65 与 Slice 66 的接受记录保留在仓库中。

### B 复核 · FIX REQUIRED

审查范围 `2c89f39b7a207bd72fe6f7f5d5cb6dc37d517713..dbc0a2c0cc804b797b1a94c535f2287adbe79329`。
候选生产构建及 79 项通知相关 Python 测试通过。独立 Python／SQLite 实例的三项浏览器用例通过，覆盖桌面及窄屏紧凑卡三态、
关闭详情后回原位置和焦点、切换筛选后隔离迟到的恢复读回。独立浏览器复验触发以下阻塞，T4 全量验收待修正候选。

1. **续载期间保留清单，恢复后继续续载。** 第二批请求挂起时首批 20 行消失，滚动归零。放行后显示 40 行，
   页面仍停在顶部。单条重新入队成功后，接口仍返回后续游标，滚到底没有续载请求。
   让已读同筛选清单在尾批等待、失败、重试期间持续挂载，等待或错误提示限于尾部。恢复读回重建清单时读足
   已浏览范围或到真实末尾，捕获原行索引，原项迁出时回到同范围的近邻。读回完成后重新启用尾部观察和新游标。
   用至少三批覆盖上述流程，并核对单批错误只重读该游标。
   [投递合并与尾部状态](web/src/features/operations/DeliveryListPage.tsx#L253)
2. **原操作回执和清单读回独立呈现。** 恢复请求超时后返回清单 GET 503，同一提示同时显示「本次恢复未确认」和
   「本次恢复结果已确认」。新建 Webhook 返回 200 后，清单 GET 被挂起，表单已关闭，保存成功提示一直等到 GET 完成。
   让确认、未知回执各自按已取得的证据显示，已确认结果在收卡后即提示一次。清单慢读、落后与失败由清单区域独立呈现，
   当前数据尚未读回时保持占位，真实空只由成功 GET 确定。整体失败的恢复入口只重读清单，保留仍有效的原位数据，
   确证落后的旧行保持隐藏。验证挂起、失败、只读重试及迟到清单响应。
   [投递读回提示](web/src/features/operations/DeliveryListPage.tsx#L557) ·
   [Webhook 回执和清单读回](web/src/features/operations/NotificationListPage.tsx#L163)
3. **对齐离线稿的表单回执和尺寸。** 新建与编辑的签名测试超时后，同版本重开已恢复输入和「超时与重试」开合，
   仍显示「保留的表单输入」横幅。移除这一流程的额外横幅，保留换版核对。深色 1280×800 视口下完整新建表单外框
   实测 666×704，离线稿为 666×552，按稿调整完整表单高度、间距和页脚位置。新建、编辑、复制收到直接整套校验拒绝时，
   卡内浮层标题应为「未保存」，从原请求核对确证拒绝时为「已确认：本次未保存」。核对输入、滚动和关闭后焦点。
   [新建重开和反馈](web/src/features/operations/NotificationNewPage.tsx#L323) ·
   [编辑重开和反馈](web/src/features/operations/NotificationEditorPage.tsx#L391)

复核日志 `reproduction.log`、`draft-reproduction.log`、`native.log`、`python-notifications.log` 和截图位于 Git common dir 下的
`validation-evidence/dbc0a2c0cc804b797b1a94c535f2287adbe79329/b-notifications-review/`。
候选 GIF 与索引未交付。修正后按本 Task 验收场景复录至下载文件夹，目录按修正候选 SHA 命名，记录故障注入点和离线稿散列。

### B 第二轮复核 · FIX REQUIRED

审查范围 `2c89f39b7a207bd72fe6f7f5d5cb6dc37d517713..f67792b0ed6447cd4125a42c8d20014d70eed2cb`。
生产构建、79 项通知相关 Python 测试、5 项 Task 原生浏览器用例通过。实页复验确认尾批慢读保留已读行与滚动、
单批恢复后可以继续触底续载、未知恢复与清单失败文案独立、
已确认保存提示在清单读回前显示。新建和编辑签名测试未知后同版重开无额外横幅，换版可核对。
深色 1280×800 下完整新建卡与离线稿均为 666×552，保存按钮同位。

投递恢复读回仍有两项阻塞。两次复验均通过真实单条重新入队。

1. **从原筛选读足已浏览范围再定位。** 「全部状态」读到 40 条后恢复首批内记录，目标仍在当前筛选中，读回只发出
   首批 GET，页面剩 20 条。「死信」读到 40 条后恢复第二批第 27 条，读回同样只发出首批 GET，页面剩 20 条，
   滚动从 4276 px 归零并回焦首批行。等待当前游标响应并入清单后，再用已合并批数与新游标决定是否结算。
   按恢复前已浏览批数重建，或在服务器确认末尾时结算。以恢复前原行及相邻行定位，筛选迁出时把邻近可用行滚入视口并回焦，
   再从新游标续载。用已浏览至少两批的用例覆盖原项仍在、原项迁出和下一批只读续载。
   [结算条件](web/src/features/operations/DeliveryListPage.tsx#L250) ·
   [滚动定位](web/src/features/operations/DeliveryListPage.tsx#L476)
2. **从成功读回判断真实空态。** 挂起恢复后的首批 GET 时，等待提示揭示前实测出现「暂无投递记录」。从读回开始就为
   尚未取得的清单保留区域，用共享延迟机制决定何时显示慢读提示。成功读回并确认无记录时才显示真实空态。用挂起 GET
   断言提示揭示前后均无误报，并覆盖快读和 503 后只读重试。
   [空态渲染](web/src/features/operations/DeliveryListPage.tsx#L648)

下载目录 `MediaFlow 通知 - main f67792b0 操作录屏` 有 17 个 GIF 与索引，其中 2 个为单帧证据。
修正候选需复录投递恢复到原位置及续载。按原验收补齐 12l 清单发送测试超时、14j 编辑签名测试超时和 14k 编辑签名测试
未知后重开。13k 应连续录完重开，06m／06r 需覆盖从真实候选拒绝、回执或核对到修正后明确重提的操作。

完整 T4 在上述阻塞确认后暂停。浏览器用例以原端口独立重跑的 `native-focused-clean.log` 为准。首次并行聚焦运行更改了
浏览器端口，测试内部分请求仍发往原端口，两个用例的首批种子数据检查因此失败。
复核探针、截图、GIF 盘点与测试日志位于 Git common dir 下的
`validation-evidence/f67792b0ed6447cd4125a42c8d20014d70eed2cb/b-notifications-review/`。
