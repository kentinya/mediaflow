# Task PATCH-20261215-1 — 统一整理规则、存储管理、通知和自动化的操作反馈

Next Action: Developer 在同一 Task 修复清单阅读位置和减弱动态效果下的遮罩回焦，运行新增、修改及直接受影响的测试，提交候选和实际结果后交回 B。

用户已授权激活，按[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)执行。
激活前 `main` 为 `5deb14bede71f63320eba3756ba4c607acef4656`，相对 Task Base 仅修改 `TASK.md`。
工作区和暂存区干净，工作区与 Git 可写，治理预检通过。上一修复的验收记录见 `56d2b105:TASK.md`。

```text
Task ID: PATCH-20261215-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: 56d2b10547027051d8552d746b439ce11f9b2a4d
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

### B 复核 — 2026-12-17

```text
Reviewed: 56d2b10547027051d8552d746b439ce11f9b2a4d..d68665da2489d73940adb267da197743e5c8d6bb
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

正式交接 `36813f85` 相对实现只改 `TASK.md`。沿用原 Task、38 项验收和 High / T4。

#### 返修与复验

1. **设置返回时保留用户最后读到的行和偏移。** 命名规则、识别配置各读 200 行，自动化任务列表、投递记录各读 40 行。
   停在第二批，点侧栏「系统设置」再后退，暂缓首批响应。用 1440×620 窗口复现以下三种情况。
   - 保留后退时「系统设置」链接的焦点，按空格翻下一屏。四个清单都滚动了 580 px，读取完成又跳回原位。
     同位置按 Page Down 能保留新位置。验证空格和 Shift＋空格与 Page Down 和 Page Up 一致，保留重读按钮的空格和 Enter 激活。
   - 首批返回 503，失败页无滚动空间。用 Tab 到「重新读取」，按 ↑ 再按空格，重试后停在顶部。没有实际移动时应恢复原行。
   - 在仍可读的清单按两次 ↓ 或 Page Up，再让首批返回 503。另用滚轮滚动后让第二批返回 503。
     点「重新读取」后，四个清单均重建原两批却停在顶部。重试应回到滚动后选定的行和偏移。补测重试前在前面插入新行。
   - 修正[共享按键判断](web/src/shared/navigation/scroll-anchor.ts#L25)和[原生链接的单测预期](web/src/shared/navigation/scroll-anchor.test.ts#L82)。
     在[规则](web/src/features/rules/rules-inventory-data.ts#L605)、[自动化](web/src/features/operations/AutomationListPage.tsx#L930)
     和[投递](web/src/features/operations/DeliveryListPage.tsx#L313)共用一套处理，用户实际移动后更新待恢复的行与偏移。
     忽略失败页收缩、历史恢复与程序定位产生的滚动。补原生用例，核对可见行 ID、偏移、批数、游标、请求数和零写入。
2. **减弱动态效果下，点确认卡遮罩后能直接接着输入。** 在 1440×900 和 390×520 打开「自动化 → 新建自动化任务」，
   填写任务名，按两次 Shift＋← 选中末两字，按 Esc 出现放弃确认，点确认卡外遮罩。焦点短暂回到任务名又转到页面主体，
   直接打字没有替换选区。协调[共享确认卡的鼠标处理](web/src/shared/ui/modal-card.tsx#L543)与
   [表单恢复](web/src/shared/ui/form-exit.tsx#L444)，让本次点击结束后原字段保持焦点。保留原表单可交互后再回焦的处理。
   扩展[原生关闭用例](web/tests/e2e/automation-create-dialog.python.spec.ts#L1266)，两种动效都覆盖继续编辑、×、遮罩和 Esc。
   验证焦点、原值、选区、卡内滚动和直接键入结果，零写入。保留原有放弃、关闭锁定及焦点约束。

#### 复核证据

本机 Git common dir 下 `validation-evidence/d68665da2489d73940adb267da197743e5c8d6bb/b-patch-20261215-1/` 保留命令、原始记录和截图。

- `key-verify-*`、`after-scroll-*` 对照四个清单。先滚动再失败的 12 次均丢位置，未滚动的 4 次均恢复。
  `network-insert-delivery` 用连接中断和重试前新增一条投递复现。原空格、Enter 重读和慢成功时的方向键、Page Up 均通过。
- `narrow-focus` 和 `focus-events` 记录回焦。减弱动态效果下 4 次点遮罩均失焦，其他 16 次均能直接输入。
  `focus-control-previous` 与 `focus-control-prevent` 分别使用上一实现产物及仅在诊断中阻止遮罩按下的默认行为，两组各 6 次均正常。
- 投递 14 种入口首读一次，状态筛选保持退役。两次从设置返回均保留 40 条，读完 63 条后触底无请求。
  四页首读观察 28 个场景。原生规则 2、通知相关 4、自动化工作区 13、自动化新建 23、任务中心视觉 1 项通过。
  自动化关闭交接和滚动后开卡两例各重复 6 次通过。开发者报告的新建按钮偶发失焦本轮未复现。
- Python 2,417 项通过、7 项跳过，Vitest 2,084、默认 E2E 351 项通过。治理、区间空白、静态检查和生产构建通过。
  已复现阻塞，按工作流提前返修。剩余原生全量、wheel、Docker 与重启门禁由 B 在修正候选上执行。

### Developer 交接

实现提交 `d68665da2489d73940adb267da197743e5c8d6bb`（Task Base
`56d2b10547027051d8552d746b439ce11f9b2a4d`）；未推送、未发布、未自签 PASS。

- **修复范围：** 在共享 `scroll-anchor` 增加统一的键盘滚动判断，规则、自动化任务列表和投递记录复用：方向键、翻页键、Home/End 和无控件激活的 Space 记为文档滚动；聚焦按钮、链接及其他可激活控件时的 Space 和可编辑控件内的按键不记为滚动。失败态收缩、历史与锚点恢复产生的自动滚动仍不记为用户滚动。共享表单退出流程在确认层收起且原表单恢复可交互后的 effect 中恢复字段焦点、选区、卡内滚动与表单状态，继续编辑按钮、确认卡 ×、遮罩与 Esc 共用同一路径。
- **验证（实际运行）：** `python3 scripts/check_governance.py` PASS；`git diff --check 56d2b105` 通过；`compileall` 通过；定向 Python `unittest` 207 项通过（无 Python 源码改动）。`web/` 下改动文件 `eslint` 0 错误、`prettier --check` 通过、`typecheck` 通过、生产构建通过。Vitest：`NotificationRouter.test.tsx` 85 项通过；共享滚动判断、表单退出、弹卡、自动化表单、文件与规则消费者等 9 个文件 151 项通过。原生 E2E（生产构建 + Python harness）：投递清单键盘激活与滚轮/方向键/Page Up 用例 1 项通过；命名规则与识别配置键盘激活/键盘滚动用例各 1 项通过；自动化任务列表键盘用例 1 项通过；自动化新建关闭交接用例单例复跑 3/3 通过，整组第二次 23/23 通过；默认 E2E「放弃未保存」8 项通过。
- **已见波动：** 自动化新建整组首跑 22/23，失败在「opens create and edit cards from a scrolled list without moving or resizing the background」第 1815 行新建按钮焦点；该项单例复跑及整组复跑均通过，B 上轮已记录同类间歇焦点。
- **剩余风险：** 未执行完整 T4 全量回归、打包/镜像与默认 E2E 全量，由 B 独立执行；200/40 行大批量返回、失败重试与键盘用例使用受控清单响应（真实 Python 会话、路由、构建资产与写入端点），真实大批量种子数据由 B 验收。

### 目标与入口

管理员从侧栏进入任一页，能以相同方式打开卡片、提交一次、确认结果、回到当前清单。可纠正的错误保留输入，
读回失败只重读，未知写入不重放。共同流程适用于下表已有的入口，保留每页的业务资格和结果。

| 工作区 | 操作范围 | 保留的业务差异 |
|---|---|---|
| [整理规则](docs/product-experience.md#recognition-and-rules) `/rules` | 识别配置、元数据策略、命名规则、分类规则、整理策略。识别配置可查看，五类可新建、编辑、复制、移除，有启停状态的可启停 | 整理策略无启停。沿用各家族字段、复制默认值和状态能否编辑、引用阻断、设置与测试页签、分类子卡、单项测试和完整流程检查 |
| [存储管理](docs/product-experience.md#storage-management-and-root-recovery) `/storage` | 查看、新建、编辑及「更多」里的复制、启停、移除 | 六种存储选择、四步表单、两种 OpenList 根值、停用副本和引用规则。查看就绪后的独立只读诊断保持原权限和节奏，未知诊断不重发 |
| [通知](docs/product-experience.md#notification-definitions-and-deliveries) `/operations/notifications` | Webhook 查看、新建、编辑、复制、启停、删除，行内签名测试。投递记录统一列表、向下加载、查看与恢复 | 副本停用。保留清单行诊断、签名测试与投递恢复各自的确认、接收方、结果和恢复方式。删除定义保留投递历史 |
| [自动化](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed) `/operations/automation` | 任务列表的新建、编辑、复制、移除、运行一次，表单内目录选择及[执行记录](docs/product-experience.md#current--complete-native-automation-workspace-accepted43-amended46)的筛选、向下滚动续载和返回 | 名称仍为普通文本，ID 由系统生成且不可编辑。启停随表单保存。运行一次只确认受理，执行记录仍在行下展开 |

**实施前基线（`56d2b105`）**　[规则](web/src/features/rules/recognition-command-feedback.ts#L73)和[存储](web/src/features/storage/storage-form-feedback.ts#L50)用开卡机制等待写入，各自安排核对。
[通知](web/src/features/operations/notification-submission.ts#L50)在确证后再等 500 ms，[自动化](web/src/features/operations/automation-receipt.ts#L79)使用 2 秒进度下限。
规则启停和移除未接原回执核对，规则、存储在最终确认时仍有额外配置 GET。四页分别控制退场和清单读回。
自动化任务列表当前按发布顺序读取，副本置顶，使用[单独的高亮动画](web/src/shared/ui/styles.css#L9690)。

### 实施顺序

1. 用下方验收场景建立一组可跨页复用的用例。先固定请求顺序、实际时刻和可见结果，再按新约定更新旧时长、地址、
   草稿、额外 GET、校验锁定和列表断言。沿用原来的并发、权限、真实发布和故障覆盖。
2. 在 `web/src/shared/ui` 复用[开卡](web/src/shared/ui/card-opening.ts)、[提交](web/src/shared/ui/command-submission.ts)、
   [卡片退场](web/src/shared/ui/modal-card.tsx)、[退出确认](web/src/shared/ui/form-exit.tsx)和[读取提示](web/src/shared/ui/read-reveal.ts)。
   四页的加载小卡共用 500 ms 的显示延迟和 500 ms 的最短显示时间，替换整理规则的独立计时（`56d2b105:web/src/features/rules/recognition-view-opening.ts`）。
   四页清单首读提示延迟 200 ms，最短可见时间保持 400 ms。操作后读回的等待提示从收卡起延迟 200 ms。
   在共享层显式选用这组时序，保留其他页面的默认值。
   从[通知](web/src/features/operations/notification-inventory-readback.ts)和[存储](web/src/features/storage/StorageManagementPage.tsx#L2352)
   提取一份共用的清单读回逻辑。由它接收首次确证、卡片退出完成和清单响应，管理等待、补读与手动接替。
   页面提供实际读取、发送、原请求核对、结果判定、行入口和业务文案。四页共用存储管理的
   [行定位](web/src/features/storage/StorageManagementPage.tsx#L2225)、[高亮](web/src/shared/ui/styles.css#L4700)和
   [移除补位](web/src/features/storage/StorageManagementPage.tsx#L581)逻辑，计时与动画归共享层。
   移除被替代的页面计时、轮询和无调用方的旧实现，保持其余消费者原行为。
3. 按下文补齐规则的两条读路径和表单投影、自动化列表的 ID 排序，同步 [API 客户端](web/src/shared/api/api-client.ts)、类型校验和测试夹具。
   先接入识别配置和策略两类卡，再接入存储、通知、自动化。清单、弹卡和已提交请求各自保留所属账号、页面、对象与版本。
4. 同步[路由](web/src/routes/router.tsx)、[导航与认证回跳](web/src/shared/navigation/destination-model.ts)和[登录接续](web/src/shared/auth/form-sign-in.ts)。
   四页开卡读取共用下文的登录过期处理，回跳只保留所属清单和允许的浏览条件。接入清单定位与读回。
   用同一组操作从正式入口复验四页，再核对各页独有行为。
5. 实施时同步 [V2 要求](docs/v2-requirements.md#current--storage-and-notification-command-feedback-patch-20261214-2)、
   上表旅程和[架构](docs/architecture.md#current--unified-recognition-configuration-slice-61-pass--closed)中受影响的现行约定，
   包括四页首读、整页刷新、静默刷新、开卡和提交时长、地址、草稿、配置核对、清单分批读取和读回。同步 `V2-AUTO-001/006/014`、自动化旅程及
   [自动化架构](docs/architecture.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)中的任务列表排序、复制位置和动画。
   对齐[执行记录旅程](docs/product-experience.md#L1473)与[现行要求](docs/v2-requirements.md#L442)中的 Web 滚动续载、筛选及后端游标约定。
   同步修订[通知现行要求](docs/v2-requirements.md#L342)、[通知旅程](docs/product-experience.md#L1514)和
   [通知架构](docs/architecture.md#L2249)中投递筛选、返回、恢复定位和迟到读回的约定，保留历史验收事实。
   同步[配置指南](docs/configuration.md#native-v2-organizing-rules-management)
   的规则回执范围。保留历史验收事实。

### 规则清单和开卡数据

[工作区](web/src/features/rules/RulesWorkspacePage.tsx#L445)当前取完整清单，再由[识别页签](web/src/features/rules/RecognitionConfigurationRead.tsx#L98)
另取识别列表。撤下两处 5 秒轮询以及窗口回焦、页面重新可见时的自动重读。进入页面、切到未读或已落后页签、明确重读、
提交读回和实际观察到新版时，按需读取同版数据。保留本次访问内各页签的已读范围、位置和读取状态。新访问不接收上一次的请求。

| 既有 GET，前缀 `/api/operations/rules` | 本次兼容扩展 |
|---|---|
| [`/recognition-configurations`](mediaflow/interfaces/service_api.py#L16437) → [识别配置](mediaflow/application/rules_workspace_commands.py#L838) | 清单带分页参数时返回当批 `items`、`active`、与工作区相同的 `canManage` 及续载信息。保留无参原清单和单独 `?id=` 的精确详情，详情与分页参数互斥 |
| [`/inventory`](mediaflow/interfaces/service_api.py#L17025) → [规则投影](mediaflow/application/configuration_objects.py#L7560) | 分页指定当前策略 `family`，只填该家族的当批 `sections[family]`。保留全局统计、就绪信息、动作和权限。无分页调用及 `family/q/enabled` 合同不变。按 `family` 和精确 `id` 补读时返回同版清单中的零或一行，不与 `q`、`enabled` 或分页混用 |

- 沿用[存储续载](web/src/features/storage/storage-management-query.ts#L14)的 `limit`（1–100，分页默认 100）和 `after`。
  Web 首批显式传 `limit=100`。同一份 Active 按原始 ID 升序取严格大于游标的下一批，`hasMore` 为真时 `nextAfter` 为末项 ID，
  末批为 `null`。新增参数为空、非法、重复、越界或组合不相容时返回 400。合法 ID 按原值往返，含中文、标点和边界空格。
- 各批数据、统计与资格来自同一次 Active 读取。清单比对已有 `active.version` 和 `sequence`，不公开内部修订 ID 或摘要。
  识别页签不再为行数或资格取整份规则清单。区分真实空、配置不可用和读取失败。已打开的识别详情按已观测新版重新核对，
  不能把旧详情当新版。滚动续载、切页签和重新进入均验证无串版、无整表轮询。
- [识别编辑投影](mediaflow/application/rules_workspace_commands.py#L863)已有同版字段、选项和源对象摘要。
  [策略编辑](web/src/features/rules/RulesObjectCard.tsx#L88)目前并读表单依据和对象。复用[现有策略投影](mediaflow/application/rules_workspace_commands.py#L997)，
  让编辑需要的表单依据与对象来自同一份 Active，兼容既有读取。清单不能充当表单提交依据。

### 自动化任务列表读取

- [任务列表](web/src/features/operations/AutomationListPage.tsx#L425)首读、续载、读回和重试统一用
  `GET /api/operations/automation/task-definitions?sort=id&limit=20`，续载沿用服务端游标。同步查询缓存键和测试夹具。
  在[既有排序选项](mediaflow/interfaces/service_api.py#L13280)中增加 `id`，按存储管理的[原始 ID 升序](mediaflow/application/configuration_objects.py#L7925)
  先排完整授权范围再分页。保留默认排序、`published` 等已有选项、方向、筛选、统计和游标校验。保持配置文档中的定义顺序。
- 新建或副本排在已读范围外时，复用[单项读取](mediaflow/interfaces/service_api.py#L15764)按 ID 补齐同版的当前行。
  历史定义不进入清单。续载按原游标继续，遇到补入行按 ID 去重。换版或游标失效时从首批重建已浏览范围，避免拼接不同版本。

### 投递记录

按用户 2026-12-16 决定，Web 退役投递状态筛选，直接展示授权范围内所有状态的投递。
移除「投递状态」下拉框、「清除筛选」、空工具栏及其专用样式。自动化执行记录的筛选保持不变。

1. [投递清单](web/src/features/operations/DeliveryListPage.tsx#L170)只用 `/operations/notifications/deliveries`。
   旧链接中的 `status`（含合法、未知、空值、重复值）一律忽略，用替换当前历史条目的方式清理地址。
   从[导航与登录接续](web/src/shared/navigation/destination-model.ts#L783)、[详情](web/src/features/operations/DeliveryDetailPage.tsx#L487)、
   [恢复确认](web/src/features/operations/DeliveryRecoveryConfirmation.tsx#L221)和设置返回移除筛选参数的传递和还原。
2. 首批只发一次 `GET /api/notifications?limit=20`，接近底部按响应的 `next_cursor` 追加下一批。
   [查询](web/src/features/operations/notification-query.ts#L192)、[客户端](web/src/shared/api/api-client.ts#L5975)、续载、
   重试和读回均不传 `status`，前端不再过滤。去掉筛选切换引起的二次请求及[返回快照](web/src/features/operations/delivery-return.ts)、
   [读回](web/src/features/operations/notification-inventory-readback.ts#L174)里仅服务于筛选的分支，仍按账号、访问和请求隔离。
3. 保留每行及详情的真实状态、诊断、确认所需的 `expectedStatus` 和 `expectedUpdatedAt`。
   保留[服务端](mediaflow/interfaces/service_api.py#L6559)供独立 API 调用方使用的查询和游标校验。投递顺序、权限和 Worker 行为不变。

### 自动化执行记录向下滚动续载

按用户 2026-12-16 补充要求，「自动化 → 执行记录」也采用向下滚动加载。原[记录页签](web/src/features/operations/AutomationListPage.tsx#L1205)
一次只显示一批，[页尾](web/src/features/operations/AutomationListPage.tsx#L3088)用「上一页／下一页」替换当前记录。
本次按[任务列表](web/src/features/operations/AutomationListPage.tsx#L842)和[投递记录](web/src/features/operations/DeliveryListPage.tsx#L394)的交互向下追加。

1. 复用[记录查询](web/src/features/operations/automation-query.ts#L85)和[现有接口](mediaflow/interfaces/service_api.py#L13490)。
   `GET /api/operations/automation/records` 首批 20 条，接近列表底部用上一批的 `nextCursor` 读取下一批
   （`direction=next`）。按服务端顺序追加，以 `recordId` 去重。同一游标在途只读一次，末批停止。
   保留授权范围内的筛选总数、原有排序和 API 双向游标校验。去掉页码、翻页按钮及「还有更多，请翻页」。
2. 清单按账号、定义、触发方式、结果和起止时间隔离。切换或清空筛选从首批读，旧响应不能混入。
   触底保留当前地址和历史。刷新、重新登录及从设置返回保留页签和合法筛选。旧地址的 `cursor/dir` 不再定位单页，
   同步[导航](web/src/shared/navigation/destination-model.ts)和[回跳](web/src/shared/navigation/automation-return.ts)，保留已有参数校验。
3. 追加时保留已读行、行下详情、焦点和阅读位置。续载失败在尾部提供「重新加载」，仅重读失败批次。
   游标失效时用原条件从首批重建已读范围。普通同条件重读失败保留有效内容和展开项，沿用现有只读恢复。

### 共同流程与验收

各条在所有适用入口验证。规则同时覆盖识别配置和策略，通知覆盖定义和投递，自动化覆盖任务列表及执行记录的实际入口。
下表的最短显示时间从提示或进度首次可见时起算，只约束视觉交接。请求、结果判定和必要读回立即进行。

| 场景 | 何时显示 | 显示后何时切换 |
|---|---|---|
| 首次进入、整页刷新或从设置返回，尚无有效清单 | 主内容区先留空，满 200 ms 仍在等才显示当前清单的读取提示，180 ms 淡入 | 提示至少可见 400 ms，含淡入。数据到达立即呈现并可操作，提示独立淡出 |
| 已有同条件有效清单，普通静默刷新 | 保留原内容和交互，超过 200 ms 也不显示首读提示 | 收到有效结果后原位更新，失败按第 1 节处理 |
| 操作确认后的清单读回 | 收卡时仍在等则保留原清单并拦截操作，收卡满 200 ms 仍未返回才显示「正在读回清单」 | 结果到达立即交接，失败后的静默补读和手动重试见第 6 节 |
| 查看、新建、编辑、复制、配置确认、运行一次确认、目录选择 | 500 ms 后仍未读完才显示「加载中」小卡 | 从出现起至少显示 500 ms，读完后在原卡切换。配置确认发现对象缺失时按同一时长退场 |
| 配置提交、运行一次、签名测试、投递恢复 | 500 ms 后只在主按钮显示进度 | 成功和明确拒绝都至少 500 ms，满时立即开始退场或在原卡显示结果 |
| [完整流程检查](web/src/features/rules/RulesCompleteFlowCheck.tsx#L539)等已有按钮进度的规则测试 | 保留现有触发方式 | 按钮进度至少 500 ms，结果和过期判断仍归原测试。只在结果区显示等待的单项测试不新增按钮进度 |

#### 1. 进入、读取和返回

- [ ] 四页各清单按上表复验侧栏进入、直达、浏览器刷新、从系统设置后退和同页静默刷新。进入、整页刷新及设置返回立即读当前条件。
  尚无有效清单时保留应用导航，主内容区慢读时只显示本页读取提示。成功后页头、适用页签、可用操作和清单或空态一起出现。
  快读直接出内容。慢读分别在提示可见不足及已满 400 ms 时返回，核对退场、操作可用和旧请求隔离。
  已有同账号、同条件有效内容时，普通后台读取保持阅读位置、焦点和可用操作，不重播整页动画。切换条件不得展示其他条件的旧行。
- [ ] 有资格时，健康空配置的页头和空态均能打开同一新建表单。投递和执行记录沿用各自空态。
  首读或普通整表重读明确失败时显示页头和适用页签，清单区显示失败提示和「重新读取」，替换旧行。
  无法确认添加资格时禁用添加入口。点一次只重读一次，等待中原位保留提示和按钮文案，
  禁用按钮。成功立即恢复当前清单或真实空态，再次失败恢复按钮。续载、发布后读回和记录页独立恢复见下文。
- [ ] 当前生效配置不可用时，在配置状态区提供「刷新」和「打开配置页面排查」。刷新只读且防重复，恢复后回当前页签。
  排查用普通系统设置入口，去掉存储在此处的专用返回参数。分别从排查入口和侧栏进设置，浏览器后退恢复页签和执行记录的合法筛选，滚动清单保留已读范围，其他已有分页按原约定恢复。
  普通网络失败留在本页重读。其他页面原有的[设置返回](web/src/shared/navigation/settings-return.ts)不变。
- [ ] 从清单打开查看、新建、编辑和复制使用本页会话。新建沿用原清单地址和历史记录。空闲时后退直接丢弃并返回前一页，前进回原清单，
  不重新开卡或读表单。保留已有显式编辑入口和自动化新建入口，包括 `/rules?recognitionEdit=…`、`/rules/edit/$family/$objectId`、
  `/operations/automation/lifecycle` 及其编辑子路径。直达打开后用替换历史的方式保留所属清单地址，刷新回清单。
- [ ] 四类查看均留在清单地址，切换对象和关闭不改地址。删除规则 `view` 和通知 [`card=view`](web/src/features/operations/NotificationListPage.tsx#L710) 参数开卡逻辑，
  退役通知的 `/operations/notifications/webhooks/$webhookId` 和 `/operations/notifications/deliveries/$deliveryId` 查看路径，
  清理路由、内部跳转、回跳白名单和仅供查看的参数。
  旧详情路径普通未找到，旧查看参数不开卡。保留 `webhooks/new`、`editor/$webhookId` 等非查看入口及投递详情 API。
  投递清单旧链接、刷新、前进后退和登录回跳均显示所有状态的清单，无筛选控件、筛选参数或多余历史。清理旧链接不重复发请求。
  [投递清单](web/src/features/operations/DeliveryListPage.tsx#L813)在原页将选中项交给详情和恢复确认，关闭回原位置。

#### 2. 开卡和并发读取

- [ ] 查看和表单入口用按钮交互，点击、Enter 或空格只开一张卡。清单 Tab、Shift+Tab 跳过行容器和禁用的编辑 ID。
  点任何新入口立即收起上次成功或超时短提示。开卡只读，本次所需读取共用从点击起的 8 秒截止。同入口连点不续时。
- [ ] 小卡出现前按 Esc 立即取消，改点另一入口则只有最后一次生效。覆盖查看转新建、查看转停用、停用转新建，
  以及自动化表单和确认卡之间切换。卡片已显示时 Esc 正常退场。关闭、离页、换对象或账号后，迟到结果不弹卡、不提示、不写入。
  重开重新读取。保留列表位置，回焦原按钮，菜单入口回焦「更多」。
- [ ] 上表所有开卡入口均验证读取成功和明确失败。点击后约 300 ms 读完直接显示结果，700 ms 读完在约 1000 ms 切换，
  1200 ms 读完立即切换。普通读取失败显示「加载失败」，8 秒仍未读完显示「加载超时」，关闭后可重开，迟到结果无效。
  加载、失败和超时小卡普通高度 194 px，矮窗收缩，底部有「关闭」。初始聚焦右上角「×」，就绪卡同样处理，
  运行一次确认先聚焦「取消」。
  查看加载中已用键盘聚焦底部「关闭」时，详情仍有该按钮就保留焦点。底部变成投递恢复操作时回到「×」。
- [ ] 新建从本次生效配置和资格读取就绪后再显示表单，包括[新建 Webhook](web/src/features/operations/NotificationNewPage.tsx#L191)。
  编辑的对象、字段、选项与保存依据须同版。完整投影读出后另一会话换版，仍按所读版本开卡和提交，由后端拒绝过期保存。
  多份读取若不同版不得拼接。复制源、建议 ID 和资格须同版，检查覆盖已读范围外的占用。确证跨版且无法核对建议 ID 时，
  小卡说明「无法确认可用的副本标识符」，关闭重开。单次投影已含同版源和 ID 时直接使用。
- [ ] 从旧清单打开启用、停用或移除／删除确认卡，以本次新读的对象、状态、引用和资格为准。清单先前落后不阻止确认。
  本次开卡的多份读取相互跨版时，留卡提示「读取时当前配置已变化，本次没有提交」，锁定确认，点「重新读取」只读同版资格，
  恢复后仍须明确确认。已达到目标时显示「已启用」或「已停用」和「当前状态已达到本次操作意图」，禁用确认。
  引用阻断时只提供关闭，列出引用及处理方式，解除后从清单重开。上述不可操作状态均为零写入。
- [ ] **开卡发现对象或复制源已移除。** 查看、编辑、复制在失败小卡说明缺失，显示失败小卡时开始重读，旧清单保留到关卡后。
  启停、移除／删除在小卡出现前查明缺失，直接提示并读回。若小卡已显示，满 500 ms 即可开始退场，关完在右上角说明缺失并读回。
  旧行消失后回焦可用的添加入口或清单标题。分别验证快读、刚显示和已满 500 ms。一般读取失败和权限拒绝不作缺失处理。

#### 3. 表单、关闭与登录

- [ ] 规则、存储和 Webhook 编辑显示禁用的原 ID。四页的合法原值都可明确保存一次。仅有必填或格式错误时「保存／下一步」仍可点，
  失焦按字段提示，修改立即清除该字段本地错误，再失焦或提交时重验。未通过时留卡、定位到相应步骤和字段，零写入。
  覆盖折叠字段、存储步骤和规则设置／测试页签。权限不足、核对未通过和提交中的锁定各自有效。
- [ ] ID 可编辑时，新建填入重复 ID，复制将建议 ID 改为重复 ID，均可点击保存，由后端检查唯一性。覆盖已读范围内外的占用。
  明确拒绝提示「本次未保存」并指引换 ID，保留其他输入和原 Active。关闭浮层回焦 ID，存储回到第一步。
  未改 ID 时再次点击仍只发一次新请求，再次拒绝后改为可用 ID 才能保存成功。
- [ ] 主动关闭时逐项比较当前输入与表单初值。空 ID 输入空格算修改，删回初值直接关闭。有修改时原表单先退场，
  用[独立确认](docs/product-experience.md#current--form-discard-confirmation)询问「放弃未保存的修改？」。
  继续编辑、×、遮罩或 Esc 恢复输入及编辑位置。放弃并关闭后，新建读默认值，编辑读已保存值，复制重新读源和副本默认值。
- [ ] 空闲后退、刷新和关闭标签页直接丢弃。提交中拦住站内后退、关闭和重复提交，浏览器刷新无需离开确认。
  暂缓直接回执与核对响应，在「正在保存」时刷新。只读所属清单，原写仍只有一次，无旧回执读取、草稿恢复或迟到提示。
  清理[策略草稿](web/src/features/rules/rules-policy-session.ts#L45)和[自动化草稿](web/src/features/operations/automation-form-draft.ts#L72)
  的跨刷新恢复。保留本次正式登录所需的同账号输入，以及各命令原有的请求身份保护。

| 明确的 MediaFlow 401 发生阶段 | 验收 |
|---|---|
| 查看、新建、编辑、复制、确认开卡，含读取复制源或核对建议 ID | 立即结束开卡，直接跳到正式登录页并提示「登录已过期」。登录后回原清单，保留页签及执行记录的合法筛选，投递记录回统一清单，由用户重新打开 |
| 有输入的表单核对 | 原卡保留输入，错误浮层显示「登录已过期」和「重新登录」，保存锁定。点该入口才进入正式登录 |
| 明确拒绝本次提交 | 走正式登录。仅同一管理员可在本次页面会话恢复表单，先核对再明确保存。行内命令、移除和运行一次回清单重选 |

- [ ] 四页逐项验证上述开卡入口，确认卡覆盖启停、移除／删除和运行一次。在加载小卡出现前、刚出现和已满 500 ms 时分别返回 401，
  均立即跳转一次，无需等满 500 ms 或再点「重新登录」。开卡零写入，登录后不自动读取详情、重开卡片或继续命令。
- [ ] 换主体清除旧输入、结果及在途交接。403 保持当前身份并提示权限拒绝。核对原请求时未取得证据，不能据此认定原写被拒绝。
  外部接收端拒绝与本系统登录状态分开。

#### 4. 提交一次和确认结果

- [ ] 最终点击立即锁定，保留提交按钮焦点和尺寸。校验通过后冻结本次主体、动作、对象或源、候选、精确版本及请求身份。
  启停和移除／删除按[通知最终确认](web/src/features/operations/NotificationActionConfirmation.tsx#L518)，
  直接交给后端核验。去掉[识别配置](web/src/features/rules/RecognitionConfigurationCard.tsx#L446)、
  [策略](web/src/features/rules/RulesObjectCard.tsx#L507)及[存储](web/src/features/storage/StorageManagementPage.tsx#L3250)
  最终确认后的额外配置 GET。持有已核对版本时，即使另一会话刚换版、改变引用或移除目标，也只提交一次，由后端裁决。
  必需依据或原请求身份无法取得时，说明本次未提交和恢复办法，零写入。保留通知仅靠本页状态即可提交的能力。
- [ ] 共用 `startCommandSubmission` 的 `minimumProgressMs=500`，取消从回执起另等 500 ms 的设置。
  以点击后约 300、700、3200 ms 返回为例，分别直接交接、进度从 500 ms 显示至约 1000 ms、结果到达即交接。
  每种均覆盖成功和明确失败，含确认按钮在进度前后重复点击、Enter 和空格。无重复写入、焦点丢失或退场前按钮闪回。
- [ ] 在 `onConfirmed` 区分成功和拒绝，包括[自动化保存](web/src/features/operations/automation-receipt.ts#L88)的直接答复和核对结果。
  首次确证发布成功立即开始一轮清单读回，`onOutcome` 按可见时长交接。退场完成提示一次，读回仍在途也不等清单才提示。
  明确拒绝按下节处理。核对直接答复先到、原回执先到以及二者在等待退场时交错，
  同一次只认首个可信结论。换账号、离页或新操作后旧回调不得接管。
- [ ] 配置写入从最终点击起共用一个 8 秒窗。保留各自的核对边界，包括规则的 `recognition-configurations/submission` 和
  `objects/submission` 两类回执，覆盖所有合法的保存、启停和移除。存储、Webhook、自动化沿用各自的原请求证据。
  写已发出而直接回复丢失或挂起，只读核对该次请求。查实成功或拒绝均与直接回执同样处理。
- [ ] 同值、对象消失、另一标签同版同目标操作的回执、未查到记录均不能确证。到期仍未知则停止核对，收卡只提示一次
  「操作超时，请以实际页面为准」，保留清单。超时不撤销已发送的写入。迟到不改结果，刷新只读当前状态，重开后明确操作才可再写。
  验证确证后读回仍挂起不会转为提交超时。

#### 5. 拒绝与核对当前配置

- [ ] 普通保存拒绝用原卡上方浮层，说明原因和下一步，保留输入和位置。浮层先聚焦自己的「×」，关闭后回到出错字段或可用的「保存」。
  整套配置校验、持久化失败和重复 ID 各给出对应修正方式。已确认切换生效失败时原配置仍生效。
- [ ] 换版、配置不可用或新配置明确未生效时，浮层提供「重新读取」。核对中可继续编辑和重复只读核对，按钮文字不变。
  点「×」只关闭提示，保留原卡、输入和「重新读取」，已发出的读取继续。核对成功前保存始终锁定。
  让两轮核对倒序返回，只有当前账号当前卡的最新一轮能更新表单。
  保留在途期间的新输入，按当前可编辑 ID 核对占用。核对失败可重读。通过后右上角提示「已核对当前配置」，回焦可用的保存按钮。
- [ ] 分别让另一会话修改无关配置、编辑对象、复制源或占用候选 ID。原对象或源未变才可沿用输入并绑定新版本。
  编辑对象已变则保留输入，提示关闭重开。规则、存储和 Webhook 的复制源已变，在原卡回填最新源设置，保留已有副本名称和可编辑 ID。
  自动化依照下文核对源。仅改源启用状态也要识别。目标 ID 被占用走 ID 纠正流程。核对本身只读，之后保存仍由管理员明确发起。
- [ ] **区分缺失时点。** 发生版本冲突后手动核对才查明编辑对象或复制源已移除，保留输入，提示关闭重选。
  保存锁定，仍可只读核对。写请求本身明确因对象或源缺失被拒绝，则收卡提示本次未保存，关完才读回清单。
  启停、移除／删除提交被拒绝时，按按钮时长收卡后在右上角说明真实原因和下一步，换版或缺失自动读回。
  对照开卡就查明缺失时的零写入。

#### 6. 清单读回、续载与定位

- [ ] 表单核对、失败小卡、按钮等待及退场期间保持背景清单。收卡时读回已完成就立即显示，否则先保留原清单，收卡满 200 ms
  仍未返回才在清单区显示「正在读回清单」。暂留旧清单期间，工作区的页头、页签、行按钮和链接不变灰、不改字、不移位。
  鼠标或键盘激活直接丢弃，零开卡、零切换、零额外请求，恢复后不补执行。200 ms 内返回随即恢复交互。
- [ ] 已确认成功后读回失败，清单区显示「清单读取失败」和「重新读取」，结果提示不变。首次失败后 1 秒静默补读一次，
  等待中保持失败提示及按钮可点击。点「重新读取」立即发起一轮手动只读，原位切为「正在读回清单」。
  手动开始后取消未发出的补读，已在途的补读无论先后返回都不能覆盖手动结果。再失败只提供手动重试。
  分别验证首次成功、静默恢复、手动恢复、两种返回顺序和持续挂起。读回和重试不新增写入或成功提示。
- [ ] **四页配置清单均按存储管理定位。** 整理规则、存储管理、Webhook 和自动化任务列表首次进入及刷新后按原始 ID 升序。
  保存成功读回后，新建置顶、复制紧跟可见源项、编辑留在原位，启停原位显示实际状态。只调整本页显示位置，刷新清除临时位置。
  选按 ID 排序与源不相邻的副本验证。复制成功后暂缓回执，另一会话先移除源项，读回确认源已移除则立即按刷新顺序排列。
  未加载到源项不等于源已移除。投递记录和执行记录保留各自的顺序。
- [ ] **四页共用行高亮和补位动画。** 收卡和有效读回都完成后，按 ID 在原页签定位、就近滚入视区并回焦。
  只用实际读到的同版或更新版本。首次读回匹配本次保存的行按存储管理的底色高亮一次，560 ms 淡出。
  另一会话已改动、移除或重建同 ID 时呈现当前事实，不误标。读回失败后恢复直接显示普通行，续载和刷新不重播高亮。
  移除／删除后仅下方实际移动的行在 180 ms 内补位一次，回焦下一项、上一项或空清单的添加入口，尾行不跳页。
  无可定位行时回焦本页可用入口或标题。减动效直接定位及补位，不播放动画。
- [ ] 规则五个页签按稳定 ID 触底追加，保留行和滚动位置，同一游标合并请求，末批停读。尾批失败只在尾部「重新加载」该批。
  跨版时保留已读列表，从第一批重建已浏览范围，同版后整体替换。重建失败重试失败阶段，再次换版不拼批。
  保存读回同样处理，已读范围外的新建或副本按精确 ID 补同版行，续载按服务端游标继续并去重。
  用超过两批的真实识别及策略清单验证，覆盖换页签、后批编辑和移除、清单外 ID、空末批、非法参数、旧无参调用和详情。
  存储和 Webhook 保持各自续载合同。切换页签、变更执行记录筛选、离页或换账号均隔离旧读回。

### 各页专项验收

- [ ] **整理规则。** 保留五类行按钮的位置和资格、已有复制名称、启用默认值与长 ID 后缀生成规则。
  核对编辑、复制及确认所读版本，后端单次返回完整数据的入口验证响应内部同版和随后换版拒绝，多次读取的入口另验读间换版。
  复验引用阻断、输入与测试结果过期、完整流程检查零存储访问，识别类型 C 复用命名和分类 A 后仍为 C。
- [ ] **存储管理。** 覆盖停用时启用库引用阻断、移除时全部库引用阻断。复制固定停用，编辑原值保存保留根路径原值。
  查看失败不启动诊断，保存和列表读回不触发诊断。成功短提示以[存储位置](web/src/shared/ui/styles.css#L11154)为四页基准，
  桌面位于右上方工具栏下方，窄屏保持边距。超时和行内拒绝沿用角落提示。
- [ ] **通知。** 覆盖新建 Webhook 快慢读、失败、超时、同版复制、回执丢失和登录恢复。清单签名测试只对所见版本明确发一次，
  区分未发送、接收拒绝和未知，未知先核对接收端。死信重新入队和过期租约恢复都要明确确认，竞争后只读核对当前投递。
  用多种状态混排的真实投递向下读满两批，保留未读尾批。恢复后按原投递 ID 更新状态，重建已读范围并回焦原行，
  状态变化后仍能看到这条投递。原行确实不在重建范围时才回焦邻行。再向下加载至末批，核对无重复、无遗漏。
  验证原投递 ID 和接收方不变，同批其他投递不重放。
  这些动作沿用自身效果证据和未知反馈，不套用配置发布回执。
- [ ] **自动化表单。** [新建](web/src/features/operations/AutomationCreateDialog.tsx)、[编辑](web/src/features/operations/AutomationEditDialog.tsx)、
  [复制](web/src/features/operations/AutomationCopyDialog.tsx)共用表单。验证默认停用、明确创建并启用、编辑保存启停、停用副本无执行授权。
  保留合法 Cron、时区、小数间隔、上限及下次运行预览。换库清除旧的子目录，目录卡打开、选择根或子目录、取消、失败后重开均不发布。
  副本候选和权限须同版。核对比较原定义或复制源本身，已变化时保留输入并提示重开，不能用停用后的副本代替源比较。
  编辑对象或复制源在提交时已移除，保留约 4 秒的紧凑「未保存」提示。
- [ ] **自动化列表和移除。** 用超过两批且名称、ID、发布次序不同的任务，验证首读、跨批复制、编辑启停、移除和刷新。
  覆盖新行自然排序在已读范围外、源项在后批、补入后继续触底、游标失效和读回失败恢复。核对无漏行、重复或动画重播。
  保留 10,000 条上限、任务统计和最近结果。跨批核对已保存行，历史成功与当下不符时说明当前状态。
  [移除](web/src/features/operations/AutomationRemovalDialog.tsx#L190)确认影响和权限，取消、依据不足或无法记录请求身份时零 DELETE。
  确证移除后保留历史和已准入快照。验证两次同目标不同请求不会认领对方回执。
- [ ] **运行一次与执行记录。** [确认卡](web/src/features/operations/AutomationRunOnceConfirmDialog.tsx#L57)核对已保存定义、资源库、
  范围及 `min(itemLimit, 100)`，不一致先重读重开。取消零准入。停用定义也可依权限明确点「确认运行」一次，
  不启用或推进计划。8 秒内只核对本次准入请求，确证受理后立即读回，收卡仅提示「已受理」。到期仍未知则停止核对，不重发。
  覆盖权限拒绝和丢回执。队列满和任务已移除用可关闭宽提示（约 6 秒），换版用紧凑提示（约 4 秒）。
  执行记录保持筛选、行内展开和同条件重读失败时的有效内容与只读恢复。
  对账流程完成但文件失败、无工作、失败、取消和证据缺失，统计口径不变。浏览和刷新零准入。
- [ ] **执行记录滚动续载。** 使用[真实调度夹具](web/tests/e2e/automation-workspace.python.spec.ts#L484)生成超过两批的记录。
  桌面和窄屏分别展开一行，向下滚动。按夹具实际总数核对各批，例如 47 条依次显示 20、40、47 条，末尾停读。
  核对筛选总数、记录身份、原有行顺序、展开内容、焦点和位置，无翻页控件。覆盖慢读、重复触底、失败重试、游标失效、
  切筛选时旧请求迟到、切页签、刷新、登录回跳和旧地址。保留取消结果、原始时间、文件效果与只读断言，浏览零写入。

### 边界

沿用 `REQ-CONFIG-002/003/005/006/008–010`、`REQ-NOTIFY-001/002`、`REQ-SCHED-001–007` 及现行
`V2-RULES-013`、`V2-CONFIG-005`、`V2-UX-004/007/008/012/015`、`V2-AUTO-001/002/004/006/010–016`、
`V2-AUTH-005/010/011`、`V2-ROUTE-001/004`、`V2-RUNTIME-002`、`V2-TASK-012–014`。
配置沿用现有写 API、服务端权限与引用校验、精确 Active、原子发布、脱敏审计和不可变快照。
配置操作不探测凭据、不触发投递、任务准入或媒体写入。保留[自动化执行边界](docs/architecture.md#automation-and-unattended-execution)
和[通知投递边界](docs/architecture.md#notifications-and-operational-logging)。不改执行引擎、权限模型、持久化结构或迁移，
不增加业务入口、独立回执服务或其他页面改版。SLICE、Roadmap 和 Progress 保留原记录。

### 测试分工

按[测试分工](docs/development-workflow.md#6-test-levels)执行。用正式管理员登录、生产构建和隔离 Python／SQLite，
另一会话使用同一实例管理员。只读令牌、403 和不同主体隔离通过 API 或受控响应验证。使用临时 Local 目录和本地接收端。
通过暂缓、放行或丢弃真实答复控制先后，核对请求顺序、次数、精确版本、审计和实际效果。截图和连续帧覆盖两主题、桌面、
390×520、矮窗、键盘和减动效。共享时钟单测覆盖时间边界，浏览器验证实际可见时间、尺寸、焦点及清单位置。
首读从发起读取、读回从收卡完成分别计时。验证 199 ms 不显示，满 200 ms 仍在等待才显示。首读提示从实际显示起至少可见 400 ms。

#### **Developer — 新增／修改与直接受影响测试**

根目录核对规则查询兼容、越权、单版投影、回执、引用、测试和设置就绪信息。自动化验证 ID 排序和跨批边界、
不同排序或账号的游标不可混用、原有排序与容量限制不变。文件检查范围包括已纳入 Git 的新增文件。

```sh
python3 scripts/check_governance.py
git diff --check 56d2b105
git diff --name-only -z --diff-filter=ACMR 56d2b105 -- '*.py' | xargs -0 .venv/bin/ruff format --check
git diff --name-only -z --diff-filter=ACMR 56d2b105 -- '*.py' | xargs -0 .venv/bin/ruff check
.venv/bin/python -m unittest tests.test_v2_rules_workspace tests.test_v2_rules_workspace_commands tests.test_v2_rules_workspace_previews tests.test_v2_settings_rule_readiness
.venv/bin/python -m unittest tests.test_v2_automation_operations tests.test_v2_automation_lifecycle
```

`web/` 下验证共享时序、四页表单和清单、路由、登录及直接受影响的原生旅程。新增和改动的原生用例保留原标签，
标题含 `PATCH-20261215-1`。补跑筛选外实际改到的用例、已知失败和受影响的共享消费者。

投递筛选退役同步更新[路由](web/src/features/operations/NotificationRouter.test.tsx#L2544)、
[登录接续](web/src/shared/api/auth-store.test.ts#L72)和[键盘旅程](web/tests/e2e/notifications.spec.ts#L698)。
原生[已确认恢复](web/tests/e2e/operations-inventory.python.spec.ts#L8961)和[回执丢失](web/tests/e2e/operations-inventory.python.spec.ts#L9032)
在首次读回结束后切到 Webhook 再回投递记录，让本次首读失败。核对只发一次、失败可见、手动只读恢复，
旧结果不重现，迟到回执不改判，恢复命令不重发。[详情回焦](web/tests/e2e/operations-inventory.python.spec.ts#L9938)、
[跨批恢复](web/tests/e2e/operations-inventory.python.spec.ts#L10167)改用不同状态混排的数据，按 ID 选取目标。

```sh
git diff --relative --name-only -z --diff-filter=ACMR 56d2b105 -- '*.ts' '*.tsx' | xargs -0 ./node_modules/.bin/eslint
git diff --relative --name-only -z --diff-filter=ACMR 56d2b105 -- '*.ts' '*.tsx' '*.css' '*.mjs' | xargs -0 ./node_modules/.bin/prettier --check
npm run test -- run src/features/rules src/entities/rules src/features/storage src/entities/storage \
  src/features/operations/Automation src/features/operations/Notification src/features/operations/Delivery \
  src/entities/operations/automation src/entities/operations/notification src/shared/api/rules-workspace \
  src/shared/api/storage-management src/shared/api/auth-store src/routes/router src/shared/navigation src/shared/auth src/shared/ui/AppShell \
  src/shared/ui/card-opening src/shared/ui/command-submission src/shared/ui/modal-card src/shared/ui/read-reveal \
  src/shared/ui/form-exit src/shared/ui/automation-toast src/shared/ui/rules-form src/shared/ui/inventory- \
  src/shared/ui/opening-escape src/features/library/MediaLibraryFilesPage
npm run typecheck
npm run build
```

默认浏览器按本次标记和受影响场景复跑。七组原生用例用下方 Developer 筛选。按复核日志核对原失败场景和更新后的断言。

```sh
affected='PATCH-20261215-1|PATCH-20261129-4 放弃未保存|a referenced library cannot|notification entry exposes'
affected="$affected|a stale recovery|keyboard-only operators|keeps a slow recovery"
affected="$affected|unsaved automation input|same-page card open|Rules object identity|all five empty inventories"
affected="$affected|setup state without an Active|configuration troubleshooting|a read-only principal gets"
npm run test:e2e -- --grep "$affected"
```

#### **B — 独立验收与完整回归**

B 审查 Task Base 到 Developer 提交的精确候选，跑[完整 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)
和下方原生验收。默认 Web E2E 已含 `deep-link`、`rules-readiness`、`rules-identity`、`storage-management`、
`notifications`、`automation` 和 `automation-presentation`。独立复现四页同场景的快慢交接、丢回执、并发换版、手动抢先重读和认证接续。
逐页对照存储管理复验首读、整页刷新、静默刷新、写后读回及失败补读，覆盖投递记录和执行记录各自适用的场景。
检查四页是否共用读取提示、提交、读回、行定位与动画，以及其他消费者时序是否保持。验证位置、刷新顺序、560 ms 高亮和 180 ms 补位。
复验规则及自动化查询兼容、只读无写入、自动化真实受理、任务快照及历史，
在真实执行记录上验证多批续载、筛选重置、展开保持、过期与失败恢复。投递记录从旧链接和正式入口分别进入，
覆盖登录回跳、设置返回、两批以上续载、恢复后定位和迟到响应。核对清单请求不带 `status`，状态显示与确认依据完整。保留请求与逐帧证据。

#### 两个阶段的原生命令

每个阶段在 `web/` 分别执行。Developer 用第一组筛选，B 用第二组。每次执行单独启动对应夹具，顺序运行，
避免不同发布及投递状态互相影响。发起实际测试前可在各命令后加 `--list` 核对名称。

```sh
# Developer
cases='PATCH-20261215-1|丢.*回执|六个按钮|确认前只读|慢读同卡|同一行查看|重复 ID|真实 401|查看、刷新和重新登录'
cases="$cases|lifecycle feedback|a second session|detail card fast|slow copy|rejection and reread|missing duplicate reply|real signed-out Save"
cases="$cases|Task66\.[1345]|confined directory|failed records reread|retired filters|retired Web filters|id-ordered task list"
cases="$cases|creates one disabled definition|confirmed Copy|reduced-motion Copy|removes the last row|removal return"
cases="$cases|四类策略：|metadata diagnostics recover|新版识别配置：|识别配置写入：|离开整理规则|浏览器刷新：|切回识别配置"
cases="$cases|keyboard inside the referenced|closed opening card|explicit-default list|one directory card|close choice|opens create and edit"
cases="$cases|committed create|copy inserts first|second lost Copy|later authority read|reopening Copy|re-editing right|late removal read"
cases="$cases|the records page appends|execution records scroll|a direct records link|the records tab reports|a healthy empty history"
cases="$cases|edit, enable, copy and removal|removal stops the enabled|retained occurrence history|retained history shows|corrupt published evidence"
cases="$cases|repeated list Run once|non-empty library root|exact Run once|Run once preserves|over-bound ceiling"
notices='PATCH-20261215-1|Task65\.3|PATCH-20261214-2'
notices="$notices|Task63\.3|lost creation receipt|keyboard checks|outbox delivery|dead-letter delivery|slow opening"
notices="$notices|recovery readback|lost recovery|expired-lease recovery|confirmed recovery|delivery list appends|PATCH-20261214-1"
notices="$notices|SQLite rollback|associates a rejected timeout|three Webhook forms|of a concurrently removed definition"
notices="$notices|Notifications copies|invalid timeout|failed readback|readback locates|slow row test|late recovery|recovered last-page"
```

```sh
# B
cases='.*'
notices='Task63\.3|Task63\.5|Task65\.|PATCH-202612(10-1|14-[12]|15-1)|outbox delivery'
```

```sh
(
  set -e
  for spec in rules-workspace storage-dialog; do
    npm run test:e2e -- --config=playwright.python.config.ts "tests/e2e/$spec.python.spec.ts" --grep "$cases"
  done
  npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep "$notices"
  for spec in create-dialog lifecycle run-once workspace; do
    npm run test:e2e -- --config=playwright.python.automation.config.ts "tests/e2e/automation-$spec.python.spec.ts" --grep "$cases"
  done
)
```

Developer 交付 `READY FOR B REVIEW`，附候选 SHA、实际结果、失败和剩余风险。
B 记录复核区间、证据和 `PASS` 或 `FIX REQUIRED`，按独立修复流程收尾。
