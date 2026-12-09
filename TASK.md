# Task 65.4 — Webhook 清单与表单签名测试

依据已提交的 [Slice 65](SLICE.md) Outcome 1、3、4、6 和 AC-01 至 AC-03 的相关部分。
Task 65.3 的 B 独立复核 PASS 和 Slice 六项交付复盘见 `3192eb2acdf122f005c88e37355a4733379f04e6:TASK.md`。

```text
Task ID: 65.4
Task Type: SLICE
Parent Slice: 65
Status: READY FOR B REVIEW
Task Base: 3192eb2acdf122f005c88e37355a4733379f04e6
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。激活前 `main` 的 HEAD 为 `2f5b4f9d4fe1b1d4636665690a7977d8148799ce`，工作区和暂存区干净。
Developer 按本 Task 实施，完成受影响测试后提交候选 SHA 与实际结果，交 B 独立复核。

## Developer 交接 — READY FOR B REVIEW

- 源码候选 `468148fc`，候选区间 `3192eb2acdf122f005c88e37355a4733379f04e6..468148fc`；
  从 clean Task Base 开始，包含 B 已提交的激活文档与本次源码提交，未改写历史、未推送。
- **清单入口。** Webhook 行在「编辑定义」与「复制」之间新增「发送测试」，沿用
  `actions.test`；确认卡复用 `NotificationActionConfirmation` 的标识符、地址、取消、退场和回焦，
  只在确认后发一次 `POST .../webhooks/{id}/test`，只提交 `expectedRevisionId`／`expectedVersion`。
  确定结果后先收卡：成功显示短提示，明确拒绝显示可关闭的红色提示，8 秒无确证提示
  「测试结果未知」并请先核对接收端；随后正常读回清单，读回失败沿用原清单的重读和回焦规则。
  详情深链保留只读查看，不再渲染签名测试。
- **表单测试节奏。** 新建和编辑改用 `notification-submission`：前 0.5 秒按钮不变，之后只在
  测试按钮显示「发送中」并至少 2 秒；8 秒无确证收卡并写入未知提示，编辑/新建草稿保留输入。
  结果留在原卡：按钮旁显示「✓ 已通过／签名测试失败」，失败在卡内给出分类、收到的 HTTP 状态
  与下一步，成功另显示右上角短提示。换地址、密钥引用、标识符或所见基线后旧结果消失。
- **测试冲突。** 409 时测试按钮锁定并出现「读取最新配置」；该操作只发一次 GET、保留输入、
  更新所见基线，不自动重测或保存。编辑对象内容变化时保存仍需原「核对当前配置」规则；对象
  移除时保留输入并显示读取失败/重读入口。401 沿用正式登录：清单收卡后登录再重选，表单写入
  待核对草稿后回原卡；403 保持登录并说明无权；接收端 403 单独按已送达的拒绝说明。
- **结果分类。** 新增 `notification-test-result.ts`，区分 MediaFlow 409/404/401/403/400、
  定义无效、部署缺密钥、接收端 403/429/5xx、传输失败、等待接收端超时；未知（transport、
  malformed、5xx 或丢回执）不当作未发送，也不从当前值推断结果。
- **超时分类。** `UrllibWebhookTransport` 先保留 `TimeoutError`（含 `URLError.reason` 为
  timeout 的连接超时），只有其他 `URLError`／`OSError` 归入传输失败；Worker 仍按原有异常路径
  退避和保留租约。
- **测试夹具。** `operations_inventory_harness.py` 的签名接收器改为可重置、可计数、可指定接收
  状态，并暴露仅测试用的 `/__harness__/webhook-requests`、`reset-webhook-requests`、
  `webhook-response`，用于核对实际 URL、HMAC 头、时间戳、请求体和外发次数；不改产品 API。

### 实际验证（Developer）

- `python3 scripts/check_governance.py`、`git diff --check`：通过。
- `PYTHONPATH=tests .venv/bin/python -m unittest test_v2_notification_operations.WebhookTestJourneyTests test_v2_notification_operations.WebhookDirectPublicationTests test_webhook_management test_notifications test_webhook_url_security`：
  **48 通过**，含新增适配器超时/传输与既有正常投递退避、租约用例。
- 改动 Python 文件：`ruff format --check`、`ruff check`、`compileall` 通过。
- `web/`：`npm run typecheck`、`npm run lint`、改动文件 Prettier 检查通过；`npm run build` 通过。
- `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-submission.test.ts src/entities/operations/notification.test.ts src/shared/api/api-client.test.ts src/features/operations/notification-test-result.test.ts`：
  **5 文件、133 通过**；其中清单单次确认/取消零请求、版本基线、接收端 403、409、
  0.5/2/8 秒进度与未知、表单冲突只读和 8 秒草稿重开覆盖在 `NotificationRouter.test.tsx`
  （**62 通过**）。
- `npm run test:e2e -- tests/e2e/notifications.spec.ts`：**11/11 通过**；原先从详情发送的用例
  已改走清单确认。
- `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task63\.3|Task63\.5|Task65\.2|Task65\.4'`：
  **47/47 通过**；其中 `[Task65.4]` **3/3**（清单 204 与真实接收器计数、接收端 403
  不改 Active、新建表单精确 URL/计数且零配置写）。证据输出在
  `web/test-results/65-4-developer/`、`web/test-results/65-4-developer-notifications/`。
- 测试墙钟约 4 分钟，低于本轮总用时的 30%。

### 剩余风险

- 未做 B 的完整 T4、两主题/桌面/390×520/矮窗/减动效截图与连续帧；Developer 只验证了行为、
  尺寸相关既有断言和 DOM/请求证据，视觉 1:1 仍由 B 对照固定稿复核。
- 适配器超时用本地受控 HTTP 接收器验证真实等待分类；HTTPS 地址本身由既有配置校验负责，
  未在开发阶段启动真实 TLS 接收端。B 可结合受控接收端复核接收超时与丢回执。
- 迟到测试响应的不变性由既有提交节奏与新增 8 秒用例覆盖；未重复执行 B 的全量门禁。

## B 独立复核 — FIX REQUIRED

- 审查完整区间 `3192eb2acdf122f005c88e37355a4733379f04e6..468148fc3d1ec002f9a3f2323707df5cf8788b35`。交接提交 `ba7b08372b2985c43e1b0b72eddabdfbea15ae92` 只改 Task 文档。
- 生产构建和 48 项 Python 专项通过。真实 Python／SQLite Chromium 的 65.4 三项通过。另用正式登录从侧栏进入通知，在新建和编辑卡重现了下面两项表单问题。两会话专项中，测试响应被暂扣、另一会话发布新版后，原会话等满 8 秒看到结果未知，回原入口找到草稿，接收端记录该草稿的一次请求。
- 本地证据见 `.git/validation-evidence/468148fc3d1ec002f9a3f2323707df5cf8788b35/task65-4-b/`，包括 `playwright.log`、`python-focused.log`、`form-review-rerun.log`、`editor-review.log`、`editor-draft-review.log` 和窄窗截图。下列阻塞确认后，全量 T4 和完整固定稿对照留给修订候选。

### 同一 Task 的修正与复验

1. **新建和编辑的测试结果随输入一起更新。** 正式登录后在任一表单发出测试并收到 204，马上改接收地址，按钮旁的「已通过」消失，右上角仍显示上一地址的通过提示。将右上角提示和按钮旁结果绑定到同一次测试及同一表单上下文。改地址、密钥引用、对象或所见基线时一起清除。正常消失的提示保留用户正在编辑的字段焦点。回归时核对界面和接收端计数，确认新地址还未被测试。
2. **保留键盘发起测试的焦点。** 在 390×520 的新建和编辑卡，用 Enter 发送一条慢测试，焦点立刻离开按钮并落到页面，按 Tab 跳回第一个字段。发送中沿用已有提交按钮的焦点保持方式，阻止重复提交，同时让原测试按钮保有焦点。用键盘复验静默期、按钮出现「发送中」、结果返回后的焦点和一次请求。
3. **更新六个清单操作的回归断言。** 深色 390×520 的生产浏览器用例在打开停用卡之前因行内操作从五个变成六个而失败。将该参数化用例改为验证按稿的六个入口及顺序，继续验证启停／删除卡尺寸、地址换行和回焦。跑修改过的两主题三视口用例及直接受影响的 65.4 用例，再交 B 复核。


## Developer 修正 — READY FOR B REVIEW（第 2 次）

- 源码候选 `2eb263d0`，修正区间 `468148fc..2eb263d0`；完整范围
  `3192eb2acdf122f005c88e37355a4733379f04e6..2eb263d0`。未改写历史、未推送。
- **表单结果跟随同一次测试。** `testToast` 现与本次测试的 `context`（标识符、接收地址、
  密钥引用与所见基线）同存；改地址、改密钥引用、改标识符或基线更新时，按钮旁结果和右上角
  提示一起清除。成功提示正常消失时不再强制移动焦点，正在编辑的字段保持焦点。
- **键盘焦点。** 新建和编辑的测试按钮在发送中改用 `aria-disabled` 和提交锁，不再设置
  HTML `disabled`，因此 Enter 发起后按钮保有焦点；`submitTest` 的 `busy` 守卫阻止重复提交。
  静默期、出现「发送中」、结果返回后均保持原按钮焦点。
- **六个入口回归。** 深色／浅色、桌面／390×520／矮窗参数化用例改为校验六个入口及顺序：
  查看定义、编辑定义、发送测试、复制、停用、删除；启停／删除卡尺寸、长地址换行和回焦断言保留。

### 修正验证（Developer）

- 重跑 B 的 `editor-review.cjs` 与 `form-review.cjs`（同正式登录、真实 API、390×520）：
  `progress before Tab` 与 `progress after Tab` 均为 `BUTTON / 发送中`；改新地址后旧成功提示
  `false`（已清除），焦点在 `INPUT notification-edit-url`／`notification-new-url`，提示到期后
  仍在该输入；接收端只记录新测试发出前的首地址请求，没有新地址请求。
- `npm run typecheck`、`npm run lint`、改动文件 Prettier、`npm run build`：通过。
- 指定 Vitest：**5 文件、135 通过**（`NotificationRouter` **64 通过**，新增键盘焦点与
  地址变化清结果用例）。
- 指定 Python 套件：**48 通过**。
- 默认 Playwright `notifications.spec.ts`：**11/11 通过**。
- 真实 Python／SQLite Chromium：
  `-g 'confirmation card reads as one column|Task65\.4'` **9/9 通过**（两主题三视口参数化
  **6/6**，`[Task65.4]` **3/3**），证据在 `web/test-results/65-4-developer-fix/`。
- `check_governance`、`git diff --check`：通过。本轮测试墙钟约 3 分钟，低于总用时 30%。

## B 修订复核 — FIX REQUIRED

完整区间 `3192eb2acdf122f005c88e37355a4733379f04e6..2eb263d02e3cb124eb81636a2ac82ccffb6821c5`。`fd30c26d65cb4cbf6dee2f296bb14b31cee4a56e` 只改交接文档。生产构建通过，真实 Python／SQLite Chromium 专项 9/9 通过。正式登录后在 390×520 的新建和编辑卡确认，慢测试时焦点留在按钮，换地址后两处旧结果消失，输入焦点保留。上轮六个行内入口与启停／删除卡回归也已通过。

**同一 Task 的修正。** 对照固定稿，清单测试成功后使用右上角「测试发送成功。」短提示。表单保留按钮旁「✓ 已通过」，右上角使用固定稿的「签名测试通过。未发布配置，也未创建投递。」短提示。关闭清单确认、展示结果、读回清单的顺序沿用现有路径。打开编辑等下一张卡时清除旧清单测试提示。新建和编辑在再次点击测试时清除上一次提示，随后只显示本次发送进度及结果。复用通知的短提示样式和提交节奏，具体失败原因继续使用真实结果。验收时从清单测试成功后立即打开编辑，再连续测试两次并延迟第二次响应，核对清单、开卡、等待和结果画面。用同定义、同视口和主题对照固定稿，确认旧提示不会叠加或留在新请求的「发送中」阶段。

证据见 `.git/validation-evidence/2eb263d02e3cb124eb81636a2ac82ccffb6821c5/task65-4-b/` 的 `playwright.log`、`form-review.log`、`editor-review.log`、`test-feedback-compare.log` 和对照截图。当前候选已证实反馈与固定稿有差异，全量 T4 待修正后执行。

## Developer 修正 — READY FOR B REVIEW（第 3 次）

- 源码候选 `e490c760`，本轮区间 `2eb263d0..e490c760`；完整范围
  `3192eb2acdf122f005c88e37355a4733379f04e6..e490c760`。未改写历史、未推送。
- **固定稿短提示。** 清单测试成功统一显示「测试发送成功。」；新建和编辑保留按钮旁
  「✓ 已通过」，右上角改为固定稿的「签名测试通过。未发布配置，也未创建投递。」。
  两者复用通知短提示的 DOM/CSS（`NotificationShortNotice`），不再使用自动化提示样式。
- **旧提示清除。** 清单在打开查看、编辑、复制、新建或任一确认卡时清除上一条测试提示；
  新建和编辑在再次点击测试时先清除旧的成功提示与按钮旁结果，再进入本次静默期、发送中和结果。
- **真实结果保留。** 失败仍使用真实分类与 HTTP 状态；清单失败提示、8 秒未知提示和幂等节流不变。
- **新增覆盖。** 单元用例覆盖清单成功后打开编辑清除提示、表单连续两次测试且第二次延迟响应时
  旧提示不叠加；真实 Python／SQLite 用例从清单成功、打开编辑、连续两次表单测试并延迟第二次，
  核对精确文案、进度焦点和接收端三次请求。

### 修正验证（Developer）

- `npm run typecheck`、`npm run lint`、改动文件 Prettier、`npm run build`：通过。
- 指定 Vitest：**5 文件、136 通过**（`NotificationRouter` **65 通过**）。
- 指定 Python 套件：**48 通过**。
- 默认 Playwright `notifications.spec.ts`：**11/11 通过**。
- 真实 Python／SQLite Chromium：`[Task65.4]` **4/4 通过**，证据在
  `web/test-results/65-4-developer-fix2/`；两主题三视口参数化 **6/6 通过**，证据在
  `web/test-results/65-4-developer-fix3/`。
- `check_governance`、`git diff --check`：通过。本轮测试墙钟约 2 分钟，低于总用时 30%。
- 一次 `NotificationRouter.test.tsx` 文件级运行中，既有 Task65.3「keeps the sent command's
  progress label through the shared exit」因时序失败；该用例单跑和随后完整文件重跑均通过，
  本轮未修改该用例。剩余风险：完整 T4 与固定稿两主题连续画面仍由 B 复核。

## B 独立复核 — FIX REQUIRED

审查完整区间 `3192eb2acdf122f005c88e37355a4733379f04e6..e490c760ae7a5d7add91a3ae08589fe56c30c087`。交接提交 `787918bf6a15966321c6b8a41c5e93dd9b7cfb1b` 只改 Task 文档。生产构建与真实 Python／SQLite Chromium 专项 10/10 通过。深色 390×520 对照确认清单和表单的成功提示已同稿，打开编辑和再次测试均清掉上一条成功提示。

### 同一 Task 的修正与复验

1. **清单慢测试保持键盘焦点。** 侧栏进入通知后，用 Enter 打开同行「发送测试」并确认慢请求。当前确认按钮被禁用，显示「发送中」时焦点已经落到页面，按 Tab 仍回不到卡内。仅对清单测试复用已通过的新建／编辑提交方式，等待期间保持原确认按钮焦点，重复 Enter 只发送一次，收卡后回同行入口。
2. **新建测试按钮按标识符有效性显示。** 新建卡填入含空格的标识符 `my webhook`，其余字段合法。字段已经提示格式错误，「发送签名测试」仍可点击，点击无变化且零请求。让按钮和提交共用现有标识符校验。改为合法标识符后可发送一次，不发布配置。
3. **清单换版拒绝使用固定稿的短提示。** 一个会话开清单测试卡，另一会话编辑并保存同条定义，原会话再确认。真实 API 返回 409，接收端零请求，清单读回新地址。当前却使用可关闭的大错误提示，并提示读取最新配置。按固定稿使用右上角短提示，说明本次未发送并指向读回后的清单重新确认。已收到接收端响应的失败继续使用对应的可关闭提示。

证据见 `.git/validation-evidence/e490c760ae7a5d7add91a3ae08589fe56c30c087/task65-4-b/` 中的 `playwright.log`、`test-feedback-compare.log`、`entry-review.log`、`row-conflict-review.log` 和截图。阻塞已从正式操作复现，全量 T4 待修订候选。

## Developer 修正 — READY FOR B REVIEW（第 4 次）

- 源码候选 `a883f1a5`，本轮区间 `e490c760..a883f1a5`；完整范围
  `3192eb2acdf122f005c88e37355a4733379f04e6..a883f1a5`。未改写历史、未推送。
- **清单慢测试焦点。** 测试确认按钮在发送中改用 `aria-disabled` 和提交锁，不再设置 HTML
  `disabled`；Enter 发起后焦点留在原确认按钮，出现「发送中」时仍可聚焦，重复 Enter 被 `busy`
  守卫拦下。收卡后沿用同行「发送测试」回焦。启用／停用／删除的既有确认按钮行为未改。
- **新建标识符校验。** 「发送签名测试」按钮与保存共用 `invalidIdentifier`／`identifierInUse`，
  非法或已占用标识符时禁用；`submitTest` 同样拒绝。改为合法标识符后可发送一次，且不发布配置。
- **清单换版拒绝。** 409 使用固定稿短提示「未发送测试：配置已更新。请刷新清单后重新确认。」，
  随后正常读回清单并回同行入口；接收端 403／429／5xx、传输失败等已送达失败仍用可关闭提示。

### 修正验证（Developer）

- 指定 Vitest：**5 文件、138 通过**（`NotificationRouter` **67 通过**），新增清单慢测试键盘
  焦点、重复 Enter 单请求、非法标识符禁用和换版短提示用例。
- 真实 Python／SQLite Chromium `[Task65.4]`：**7/7 通过**，新增：
  慢清单测试确认按钮焦点与单请求；两会话换版后 409 短提示、零外发、读回新地址和回焦；
  新建非法标识符零请求、修正后单次发送且不发布。证据在
  `web/test-results/65-4-developer-fix5/`。
- 两主题三视口参数化：**6/6 通过**（`web/test-results/65-4-developer-fix6/`）。
- 默认 Playwright `notifications.spec.ts`：**11/11 通过**；指定 Python 套件：**48 通过**。
- `npm run typecheck`、`npm run lint`、改动文件 Prettier、`npm run build`、
  `check_governance`、`git diff --check`：通过。本轮测试墙钟约 3 分钟，低于总用时 30%。

## B 修订复核 — FIX REQUIRED

完整区间 `3192eb2acdf122f005c88e37355a4733379f04e6..a883f1a58d99e206af74318543d3f0bedb3857a4`。交接提交 `377324f51ca396049d9f30e91db2e78cd903f931` 只改 Task 文档。

1. **把并发重名回归对齐固定稿。** 两个会话新建同名 Webhook，第一个保存成功，后一个核对当前配置后看到「标识符已被占用」。此时固定稿要求「发送签名测试」和「保存」均禁用。现有 Task63.3 生产浏览器用例在 `operations-inventory.python.spec.ts:5873` 还要求测试按钮可用。保留完整两会话流程，把此处改为验证禁用，再在改成未用标识符后验证按钮可用。保留原输入、只读核对、原定义和零自动外发的断言。直接复跑这条两会话用例。
2. **按稿整理新增测试后的清单行操作组。** 正式登录后打开「通知」，390×520 下产品第一行排四个按钮、第二行两个，固定稿为两行各三个等宽按钮。同定义、同主题的桌面截图也显示「发送测试」缺少固定稿的纸飞机图标。将 Webhook 行内六个入口按固定稿排列，桌面保留测试图标，窄窗沿用稿中的纯文字。把已有六入口顺序用例补上相应布局断言，复验两主题、桌面、390×520 和矮窗。

生产构建、Python 静态检查、Wheel 和 Docker 发布安全／Worker 重启冒烟通过。真实 Python／SQLite Chromium 专项 13/13 通过，含上轮三项。正式 401 经登录回清单或原表单、只读令牌 403、编辑测试 8 秒未知后重开保留草稿均复核通过。六组截图中确认卡和成功提示尺寸及位置与稿相同，行内操作组的差异见窄窗和桌面截图。扩大原生回归复现重名用例后，已中止其余未完成的全量回归。

证据目录 `.git/validation-evidence/a883f1a58d99e206af74318543d3f0bedb3857a4/task65-4-b/`。`native.log`、`native-regression.log` 与 trace 保存实际断言，`auth-review.log`、`editor-draft-review.log` 和 `visual-review-rerun.log` 保存旅程及对照；Docker 第一次因默认临时目录无法挂载失败，切换到 Docker 可访问的临时根后通过，见 `docker.log`、`docker-rerun.log`。

## Developer 修正 — READY FOR B REVIEW（第 5 次）

- 源码候选 `8fd1c7ca`，本轮区间 `a883f1a5..8fd1c7ca`；完整范围
  `3192eb2acdf122f005c88e37355a4733379f04e6..8fd1c7ca`。未改写历史、未推送。
- **并发重名对齐固定稿。** 两会话同名新建、只读核对后，新建卡的「发送签名测试」与「保存」
  均保持禁用；改成未使用标识符后两者恢复。Task63.3 原生用例由旧的「测试可用」断言改为
  禁用，再在换标识符后断言可用；输入保留、只读 GET、原定义和零自动外发断言未动。
- **行内六入口按稿布局。** Webhook 行操作组在所有宽度使用 3 列 × 2 行等宽按钮；桌面保留
  六个图标（含「发送测试」纸飞机），≤1060 按固定稿隐藏图标、窄窗纯文字。新增 Icon 名称
  `view／edit／test／copy／play／pause`，删除沿用既有 `trash`。
- **布局回归。** 参数化用例在原有六入口顺序断言后补充：两行各三个、按钮等宽、桌面／矮窗
  图标可见、390×520 图标隐藏；两主题、桌面、390×520、矮窗全部复跑。

### 修正验证（Developer）

- 并发重名用例：**1/1 通过**；按 `recovers a concurrent Webhook creation conflict` 展开的
  两条 Task63.3 用例 **2/2 通过**。
- `[Task65.4]` 真实 Python／SQLite Chromium：**7/7 通过**
  （`web/test-results/65-4-developer-fix8/`）。
- 两主题三视口参数化：**6/6 通过**（`web/test-results/65-4-developer-fix7/`）。
- 指定 Vitest：**5 文件、138 通过**；默认 Playwright `notifications.spec.ts`：**11/11 通过**；
  指定 Python 套件：**48 通过**。
- 390 与 1280 实测操作组按钮宽度分别一致（103px／95px），桌面六个图标 `display:block`，
  窄窗六个 `display:none`；截图核对 3×2 等宽与纯文字。
- `npm run typecheck`、`npm run lint`、改动文件 Prettier、`npm run build`、
  `check_governance`、`git diff --check`：通过。本轮测试墙钟约 2 分钟，低于总用时 30%。

### 用户目标与现状

管理员登录后从侧栏进入「通知」，在清单选择一条已发布定义，确认标识符及 HTTPS 地址后发送一次测试。也可在新建或编辑卡用当前输入测试，之后自行决定是否保存。收到失败时能判断是修正定义、补部署密钥，还是查接收端。8 秒仍无可确认结果时，先查接收端记录，之后可从原入口继续编辑或明确重测。

目前已发布定义从 [详情卡](web/src/features/operations/NotificationDetailPage.tsx) 直接发送，[清单](web/src/features/operations/NotificationListPage.tsx) 还没有测试入口。新建和编辑已有表单测试，但等待和反馈与固定稿不同。真实 [HTTPS 适配器](mediaflow/infrastructure/webhook.py) 把等待超时归入通用传输错误，绕过 [测试服务](mediaflow/application/webhook_test.py) 已有的超时分类。

### 开发指导

1. **接清单入口和结果。** 按固定稿在「编辑定义」与「复制」之间加「发送测试」，沿用服务端 `actions.test`。复用通知确认卡的标识符、接收地址、取消、退场和清单回焦。按所见 Active 确认后发送。确定结果后先收卡，再显示右上角短提示并读回清单。读回失败保留已知结果并提供重读，行消失时沿用清单回焦规则。详情深链保留只读查看，直接发送入口移到清单。
2. **接现有两种测试请求。** 沿用 `POST /api/operations/notifications/webhooks/{id}/test`、现有权限、`expectedRevisionId`／`expectedVersion` 和 `WebhookTestService`。清单只发版本基线，测试该版本所见的定义。新建和编辑提交当前合法表单，确认时绑定标识符、输入及基线。沿用服务端精确版本校验、无重试的 HMAC HTTPS 发送和有界审计。保留现有 API 请求和返回字段的兼容性。
3. **按真实结果反馈。** 复用 `notification-submission.ts` 的节奏。0.5 秒前按钮文字不变，之后只在触发按钮显示转圈和「发送中」，出现后至少 2 秒。清单慢结果保持该文字到退场结束。两种测试等满 8 秒仍无可确认结果时收卡，右上角提示「测试结果未知」并请先核对接收端。使用测试结果分类和 HTTP 状态显示中文短提示及对应动作。区分 MediaFlow 的 401／403、配置已更新／定义不存在、定义无效／部署缺密钥、接收端 403／429／5xx、连接传输失败和等待响应超时。保留适配器的实际超时分类，并回归正常投递的原有退避与租约。收到接收端或网关 HTTP 拒绝时，如实说明收到的响应。传输失败或等待接收端响应超时均提示尚无接收确认。测试仅有这次签名请求的返回结果和原有审计，超时后从正常清单读当前状态，迟到响应不再改界面。
4. **接表单反馈与继续编辑。** 在新建和编辑测试按钮旁按稿显示结果，保留输入。接收地址、密钥引用、测试对象或所见基线变化后清除旧结果。测试冲突时用「读取最新配置」只读核对。基线更新后，由管理员再决定是否测试。若编辑对象已变更或移除，保留输入供核对，并沿用编辑卡对保存的核对规则。切换基线或读取完成均不触发测试或保存。复用按账号与表单入口保存的草稿，8 秒收卡后从原入口重开可继续未保存输入；测试期间沿用提交锁和退场。
5. **接正式登录与权限。** 已明确 401 时，清单收卡后走正式登录，返回清单重选。表单保留输入，正式登录后同一账号回原卡核对再操作。MediaFlow 403 保持登录并说明当前无权。接收端 HTTP 403 走接收端失败反馈。复制表单仍只提供配置保存。

### 验收

- 正式登录 → 侧栏「通知」→ 同行「发送测试」→ 核对并确认 → 短提示 → 回到读回后的清单。与固定稿对照双主题、桌面、390×520、矮窗和减动效，核对确认卡、按钮、提示、读回顺序和回焦。取消零请求，重复确认一请求。详情仍能通过原深链查看。
- 新建和编辑分别经实际表单发送，核对精确地址、基线、签名和发送次数。测试成功、收到失败或未测试时，合法表单均可明确保存。换地址、换密钥引用或换基线后旧结果消失。复制卡无测试入口。
- 两个会话从正常清单或编辑入口发起竞争。另一个会话先发布新版或移除定义后，旧确认呈现未发送，接收端零请求。表单「读取最新配置」保留输入，只发读请求；读失败后可显式重读。真实 401 经正式登录验证同一账号回原表单、清单重选。真实只读令牌 403 零外发，区分接收端 403。
- 通过受控 HTTPS 接收端或带计数的传输夹具核对 2xx、定义无效、缺密钥、403／429／5xx、传输失败、接收端响应超时和丢回执。分别核对无外发、一次请求已响应、一次尝试但无接收确认、浏览器未获结果。每次测试只尝试一次。以 SQLite、审计及请求计数核对 Active、Outbox、媒体工作和原 pin，测试本身不改变这些状态。
- 实测 0.5／2／8 秒和连续画面。丢清单和表单测试响应时，收卡提示先核对接收端；同一账号从原表单入口重开仍有未保存输入，刷新、重开和迟到结果不触发测试、配置发布或旧回执读取。确定结果后的清单读回失败只重读。

## 测试

Developer 和 B 分别统计本轮测试墙钟时间，测试用时低于各自本轮总用时的 50%。优先复现关键旅程，独立门禁并行，适用的全量结果覆盖窄集时只跑一次。

### Developer — affected tests

- 根目录执行 `python3 scripts/check_governance.py` 和 `git diff --check`。执行 `PYTHONPATH=tests .venv/bin/python -m unittest test_v2_notification_operations.WebhookTestJourneyTests test_v2_notification_operations.WebhookDirectPublicationTests test_webhook_management test_notifications test_webhook_url_security`，覆盖两种请求、版本竞争、兼容性、签名、超时与发送分类、保存无外发及投递回归。对改动的 Python 文件执行 Ruff 格式和静态检查。
- `web/` 执行 `npm run typecheck` 和 `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-submission.test.ts src/entities/operations/notification.test.ts src/shared/api/api-client.test.ts`。覆盖单次确认、按钮、结果时序、草稿、焦点及发布反馈回归。对改动文件执行 ESLint 和 Prettier 检查。
- `web/` 执行 `npm run build`。将原先从详情发送的用例改走清单确认，执行 `npm run test:e2e -- tests/e2e/notifications.spec.ts`。在现有生产用例文件中以 `[Task65.4]` 标记直接受影响场景，执行 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.4' --output=test-results/65-4-developer`。复用正式登录、真实 API、临时 SQLite 和请求计数夹具。用例从现有侧栏、清单和表单操作。

### B — acceptance and full regression

- 审查完整 Task Base..候选，从正式入口独立复核两种测试及两会话竞争。运行上述原生 Chromium 专项，按固定稿留同数据截图和连续画面，对账测试请求、接收效果、Active、Outbox 和媒体结果。结合真实生产适配器验证接收超时分类。
- 运行[共享 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)中适用的全量、生产资产、安全、持久化和打包检查。按实际结果记录 PASS 或 FIX REQUIRED，PASS 后重评 Slice 全部六项结果。

### 边界

投递恢复交后续 Task。配置发布、复制和启停删除沿用已验收的业务协议。共享 Shell、Outbox／Worker 协议、数据库结构和其他通知类型在本 Task 范围之外。
