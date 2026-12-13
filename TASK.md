# Task PATCH-20261213-1 — 存储管理反馈与清单体验修复

Next Action: Developer 修正 B 复审项，运行失败用例及受影响验证，提交新候选供 B 复审。

用户已授权激活，按[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)执行。
激活前 `main` 为 `9cbac35f46081cda91d6eb9d616e787b205fe0ca`，相对 Task Base 仅增加规划文档。
工作区和暂存区干净，治理预检通过，固定稿散列吻合。

```text
Task ID: PATCH-20261213-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: 2ed9dfdaa9b4a7290882c7e9bb8d1d964505cf11
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

### B 审核与修正

已审候选 `932babdb6e601204b47498da80cc71b29013c0ff`。工作树干净时完成治理检查及
Base..候选空白检查。构建通过，候选真实 Python／SQLite 存储浏览器用例 53 项通过，Node 夹具的
Task 专项 4 项通过。B 在独立夹具中从正式入口补做的 8 项复验保留在候选证据中。
保留的独立滚动续载可在等待慢保存时追加同版本批次，按用户确认验收。

1. **04a 收卡时读回，收卡后通知。** 六类操作拿到已发布回执便同时开始退场和清单读取，即使保存进度仍在显示。
   收卡完成时发一次右上角成功通知。回执已验证该存储后来换版时，同一时点提示「曾生效，当前配置已变更」。
   B 复验慢编辑在回执送达后约 1.8 秒才开始 GET。复审需验证确证后收卡和 GET 同时启动，收卡后通知，
   清单读回且收卡完成后更新列表。
   [提交等待](web/src/features/storage/storage-form-feedback.ts#L38) ·
   [表单](web/src/features/storage/StorageManagementPage.tsx#L3226) ·
   [启停和移除](web/src/features/storage/StorageManagementPage.tsx#L2942)
2. **04b 读回失败或超时。** 清单读取明确失败时，立即在右上角提示「读取清单失败」；
   从发起读回起满 8 秒时仍未读回，立即提示「读取清单超时」。保持旧列表和滚动位置，按原约定允许一次静默清单刷新。
   后续清单变化不补发成功或高亮。只有实际续载失败才显示该批的「重新加载」。B 复验首次 GET 503 后未立即提示读取异常，
   还出现了页底重试。两次 GET 均失败时页底重试仍可操作。
   [读回结算](web/src/features/storage/StorageManagementPage.tsx#L2065) ·
   [续载状态](web/src/features/storage/StorageManagementPage.tsx#L3345)
3. **跨版本续载。** 先验证每个批次的 Active 与当前浏览版本一致。发现变化时保留当前整份清单和滚动锚点，
   从首游标重建已浏览范围，验齐后整份替换。B 复验 220 条临时存储的真实清单时，第二批读到同伴刚发布的版本，
   重建首批尚未返回期间旧表消失。补覆盖重建期间再次换版。
   [批次合并](web/src/features/storage/storage-management-query.ts#L37) ·
   [重建](web/src/features/storage/StorageManagementPage.tsx#L1928)
4. **读回权限。** 缓存保留仅适用于普通读取故障，401／403 继续进入共享权限边界。B 撤销真实会话后触底，
   后端回复 401，旧编辑入口和续载重试仍可操作。复验会话恢复、403 分流及零写。
   [权限边界调用](web/src/features/storage/StorageManagementPage.tsx#L3268)
5. **重读浮层。** 将版式作用域收回 09a／09b／10c／12／14／15 对应的重读阶段。按固定稿逐项校对文字、
   文字区与右侧「×」的布局、宽度、字号和留白，恢复普通保存拒绝样式。固定稿采用两列，未加独立感叹号列。
   B 使用真实重复 ID 拒绝复验，普通拒绝也显示了新增图标。
   [浮层](web/src/features/storage/StorageEditDrawer.tsx#L620)
6. **共享文件命令退场。** 补齐文件命令卡遮罩第 80–160 ms 的独立淡出，保留已有关闭和确认交接。
   B 从文件页取消已输入名称的「新建文件夹」实测，卡片已淡出，遮罩直到交接前保持原色和原透明度。
   [文件命令遮罩](web/src/shared/ui/styles.css#L4277)

修复后同步 [V2 当前要求](docs/v2-requirements.md#current--storage-management-workspace-slice-64-pass--closed)
里的手动分页、原页重读与通知时序描述。保全既有 Slice 验收记录。

日志、失败断言、截图、trace 和复验脚本均在 Git common dir 的
`validation-evidence/932babdb6e601204b47498da80cc71b29013c0ff/b-storage-review/`。
以 `independent-confirmed.log` 和 `supplemental-verified.log` 为额外验收的执行结果。候选已存在确定阻塞，
其余 T4 门禁待修正候选复审，包括生产空库启动和六个浮层的完整设计稿对照。

### 目标与基线

管理员登录后从侧栏进入「存储管理」。新实例可直接添加第一个存储，有多批数据时向下滚动继续浏览。
表单需要重新读取时，原卡浮层按稿显示。后端确认保存成功时同时开始收卡和读取清单，收卡完成时在右上角通知成功。
收卡完成且读回成功后更新列表，读取失败或超时在右上角直接提示，继续显示旧列表。清单可随自动刷新或网页刷新恢复。
共享卡片按统一节奏退场，列表位置和键盘焦点稳定。

规划前 `main` 指向 Task Base，工作区和暂存区干净，仓库可写，治理检查通过。适用
`REQ-STO-004/005`、`REQ-CONFIG-005/006/008/009`、`V2-UX-007/008`、`V2-SETUP-001/002`、
`V2-CONFIG-005` 和 `V2-AUTH-010/011`。
[存储旅程](docs/product-experience.md#storage-management-and-root-recovery) ·
[发布与回执合同](docs/architecture.md#storage-abstraction) ·
[Slice 64 验收](docs/progress.md#latest-accepted-closure--slice-64)

浮层参考《MediaFlow-存储管理操作反馈-现有代码离线设计稿.html》的 `#preview`，SHA-256
`2e9d7b0ef87358459faa1fc19cb1679d8a6f1a0f0c56fa13f9b53aa332bd03d2`。固定副本在 Git common dir 的
`validation-evidence/<Task Base>/patch-20261213-1/reference.html`。验收比对稿中相同可见阶段的浮层。
录制索引的编号用于定位场景，03d 来自跳过生产引导的隔离夹具。正式 API 在服务前自动发布默认空配置。
[生产启动入口](mediaflow/resident_entry.py#L1552)

### 实施顺序

1. **09a／09b／10c／12／14／15 的重读浮层。** 当前 `StorageEditDrawer` 把重读区铺满网格两列，之后的
   关闭按钮被自动排到下方。按稿给文字、操作和右侧「×」明确位置，对齐可见文案、字号、行距、比例、换行与留白。
   范围限这类浮层，保留原卡几何、关闭和重读的现有挂载点。09a 保留现有换版处理，09b 沿用直接回填及保留副本名称和 ID，
   10c 沿用引用阻断，12／14 沿用原配置恢复，15 沿用正式登录和同管理员恢复。动态原因继续使用真实、脱敏的数据。
   [表单浮层](web/src/features/storage/StorageEditDrawer.tsx#L620) · [重读链路](web/src/features/storage/StorageManagementPage.tsx#L2952)
2. **03d 与存储页配置不可用。** 用正式启动后的空清单替换手工初始化录制。清理存储页 `StorageSetupHandoff` 和相关
   保存反馈里指向手工初始化的遗留入口与文字。健康空配置显示「没有存储」和添加入口。无可用配置或已有配置损坏，
   按实际情况显示配置不可用并沿用可用的配置排查入口。首次管理员设置、API 自动发布和已有配置恢复走现行链路。
   [遗留入口](web/src/features/storage/StorageManagementPage.tsx#L1635)
3. **04a／04b 与六类配置提交。** 原提交回执确认发布时，立即开始收卡并同时发起清单读回。收卡完成时发右上角成功通知。
   若回执已证实本次发布且随后换版，同一时点提示「曾生效，当前配置已变更」。相同字段、行消失和未验证缓存均不能证明发布。
   收卡期间保留背景列表，收卡完成且成功读回后接入已验证的真实 Active。
   从最终点击起 8 秒仍无原提交确证时，收卡并提示「操作超时，请以实际页面为准」。读回从发起时计独立的 8 秒上限。
   明确读回失败立即在右上角提示「读取清单失败」，读回等满 8 秒立即提示「读取清单超时」。两种情况都继续显示旧列表，
   并移除「清单未更新」及其重试入口。明确读回失败后安排一次有界后台清单刷新，已在途的 GET 和网页刷新可更新当前清单。
   后续清单更新不补成功提示、旧行高亮或原请求核对。明确拒绝继续保留具体结果，401／403 分流。
   沿用共享反馈时序及本次请求和会话关联，隔离旧响应。
   [表单结果](web/src/features/storage/StorageManagementPage.tsx#L3074) · [确认结果](web/src/features/storage/StorageManagementPage.tsx#L2763)
4. **清单向下续载。** 把当前 `afterCursor` 换页改为接近底部时追加一批，复用探索页的触底交互和自动化清单的有界读取模式。
   撤下分页提示与「继续显示更多」「返回第一页」按钮。继续使用正式清单的 `after`／`nextAfter`／`hasMore`，按稳定 ID
   排序去重。同一游标单飞，末批停止。续载失败保留已读行，复用探索页的单批恢复。不同 Active 的批次不可拼接，从首游标
   重建已经浏览的范围，再接入新清单。提交后也采用这条读回路径，尽量锚定原行和滚动位置，移除时回焦相邻可用行。
   [存储清单查询](web/src/features/storage/storage-management-query.ts) ·
   [探索续载](web/src/features/explore/ExplorePosterGrid.tsx#L95) ·
   [自动化追加](web/src/features/operations/AutomationListPage.tsx#L425)
5. **共享退场。** 在共享样式中统一现有动效消费者的退场节奏：总长 160 ms，卡片在前 100 ms 沿用轻微下移与缩小并淡出，
   遮罩在 80–160 ms 淡出。核对 `ModalCardShell`、自动化卡、规则子卡和引用同一退场关键帧的文件命令卡，
   将卡片内容与遮罩的淡出时序分开。沿用共享退场完成点、退出确认、滚动锁与回焦，减动效直接完成。
   提交和原回执核对在各自就绪时立即执行。保存确认成功后，清单读回与收卡同时开始。
   [退场样式](web/src/shared/ui/styles.css#L10567) · [关闭时序](web/src/shared/ui/modal-card.tsx#L86)

### 验收

- [ ] 六个浮层同视口同主题对照稿，桌面和 390×520 的「×」位于右侧，文字和按钮可操作，浮层不挤动表单。
  保留原输入与各场景现有行为。重读零写，保存仍需明确点击，登录恢复限同一管理员。
- [ ] 从真实空数据库启动生产 API，经正式入口进入存储页，直接看到可添加的空清单。已发布配置不可用时显示真实异常与
  适用的排查路径。空清单和异常都不会产生额外发布或媒体操作。
- [ ] 六类提交的直接或核对回执一旦确认发布，立即开始退场和清单读回。收卡期间保留旧列表，收卡完成时发一次右上角通知。
  分别验证清单快于退场和慢于退场返回，两种情况都在收卡完成且读回成功后更新列表。分别验证操作未确证、明确读回失败和
  读回超时，右上角文案与阶段相符，读回异常时旧列表仍在原位。
  后台刷新和网页刷新只发清单读请求。用迟到响应、并发换版、明确拒绝、真实 401／403、提交后换会话和刷新验证
  无误报、无重放，后端发布、审计和媒体效果与原合同一致。
- [ ] 真实清单超过两批时可一直向下看完。慢续载不清空已读行，重复触底不重复请求，末尾无额外请求；
  续载失败可恢复该批。分页间遇到换版、在已续载的位置提交或移除时，无跨版本拼页、重复行和明显跳位。
- [ ] 两种主题、桌面和 390×520 验证查看关闭、保存成功收卡、脏表单取消与共享消费者代表入口。保留连续帧或录屏，
  验证卡片／遮罩时序、列表「类型」列稳定、键盘回焦、移除交接和减动效。表单与确认卡的提交锁及业务反馈仍按真实状态结束。

### 测试分工

**Developer** 在仓库根目录运行 `python3 scripts/check_governance.py`、`git diff --check` 和
`.venv/bin/python -m unittest tests.test_storage_page_local_save tests.test_management_setup`。
在 `web/` 运行：

```sh
npm run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/shared/ui/modal-card.test.tsx src/shared/ui/form-exit.test.tsx src/shared/ui/form-exit-styles.test.ts src/features/library/FileCommandDialogs.form-exit.test.tsx
npm run typecheck
npx eslint src/features/storage src/shared/ui/modal-card.tsx src/shared/ui/form-exit.tsx tests/e2e/storage-management.spec.ts tests/e2e/storage-dialog.python.spec.ts
npx prettier --check src/features/storage src/shared/ui/modal-card.tsx src/shared/ui/form-exit.tsx src/shared/ui/styles.css tests/e2e/storage-management.spec.ts tests/e2e/storage-dialog.python.spec.ts
npm run build
npm run test:e2e -- tests/e2e/storage-management.spec.ts tests/e2e/notifications.spec.ts -g 'PATCH-20261213-1|exit|dismiss|reduced motion'
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'PATCH-20261213-1|shared visible exit|reduced motion|Copy reread|signed-out Save'
```

给本 Task 新增的针对性浏览器用例标注 `PATCH-20261213-1`，覆盖六个浮层、读回时序与竞态、续载和共享退场。
对变更 Web 文件执行 ESLint 和 Prettier 检查。保留原用例的权限、回执、明确提交和零媒体效果断言。

**B** 审查完整 Base..候选，独立复现五项验收并运行[适用 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
在 `web/` 分次运行原生用例，每次启动独立的 Python 夹具：

```sh
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/rules-workspace.python.spec.ts
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts
```

用候选镜像运行 `.venv/bin/python scripts/docker_empty_baseline_smoke_test.py --image <candidate-image>`，
在其生产启动验证中补存储页空清单入口。核对发布次数、原请求证据、Active、窗口内读回与媒体零效果。
保存候选 SHA、设计散列、逐态对照和连续帧至 Git common dir 的 `validation-evidence/<候选 SHA>/<run>/`。

### 范围边界

存储页继续使用现有路由、表单步骤、发布与引用权威、只读检查和回执。共享改动限已复用的退场动效。
范围排除其他页面业务、配置初始化机制、API 契约变更、媒体执行、数据库迁移和部署。实现验收后同步适用 CURRENT
规则及旅程文档，既有 Slice 验收事实按原记录保留。Developer 交接记录候选和受影响测试，B 负责独立验收与结案。
