# NO ACTIVE IMPLEMENTATION TASK

独立 Task PATCH-20261213-1「存储管理反馈与清单体验修复」已由 B 验收 PASS。
验收对象为 `eb310bbf04bd5b491aef48d180baf35477ee745a`，完整范围和原验收条目见该提交的 `TASK.md`。

重读浮层已按正式预览核对，真实 API 已验证配置恢复及六类提交的收卡、清单读回和成功通知。生产空库启动、清单失败与续载恢复、退场和减动效通过。
Python 2,416 项（7 项跳过），Web 单测 2,079 项，Web 浏览器 354 项，原生存储、规则和自动化 115 项。Web 单测首轮有一项在文件页等待表格超时，同一候选的整文件 79 项隔离复验通过。
构建、静态检查、wheel 和 Docker 门禁通过。日志、截图及逐帧证据见
`validation-evidence/eb310bbf04bd5b491aef48d180baf35477ee745a/b-storage-review/review-index.md`（Git common dir）。

既有 Slice 66 已由 [A 终审关闭](SLICE.md#a-final-review--pass--closed)。

Next Action: PATCH-20261214-1 已规划，等待实施授权。

## 规划草案 — PATCH-20261214-1 — 通知页反馈与投递清单续载

依据用户确认的通知页优化范围及[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)。

```text
Task ID: PATCH-20261214-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: PLANNED
Task Base: 2c89f39b7a207bd72fe6f7f5d5cb6dc37d517713
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: PLANNING ONLY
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
