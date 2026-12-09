# Task 65.4 — Webhook 清单与表单签名测试

依据已提交的 [Slice 65](SLICE.md) Outcome 1、3、4、6 和 AC-01 至 AC-03 的相关部分。
Task 65.3 的 B 独立复核 PASS 和 Slice 六项交付复盘见 `3192eb2acdf122f005c88e37355a4733379f04e6:TASK.md`。

```text
Task ID: 65.4
Task Type: SLICE
Parent Slice: 65
Status: IN PROGRESS
Task Base: 3192eb2acdf122f005c88e37355a4733379f04e6
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。激活前 `main` 的 HEAD 为 `2f5b4f9d4fe1b1d4636665690a7977d8148799ce`，工作区和暂存区干净。
Developer 按本 Task 实施，完成受影响测试后提交候选 SHA 与实际结果，交 B 独立复核。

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

### 测试

Developer 和 B 分别统计本轮测试墙钟时间，测试用时低于各自本轮总用时的 50%。优先复现关键旅程，独立门禁并行，适用的全量结果覆盖窄集时只跑一次。

**Developer · 直接受影响测试**

- 根目录执行 `python3 scripts/check_governance.py` 和 `git diff --check`。执行 `PYTHONPATH=tests .venv/bin/python -m unittest test_v2_notification_operations.WebhookTestJourneyTests test_v2_notification_operations.WebhookDirectPublicationTests test_webhook_management test_notifications test_webhook_url_security`，覆盖两种请求、版本竞争、兼容性、签名、超时与发送分类、保存无外发及投递回归。对改动的 Python 文件执行 Ruff 格式和静态检查。
- `web/` 执行 `npm run typecheck` 和 `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-submission.test.ts src/entities/operations/notification.test.ts src/shared/api/api-client.test.ts`。覆盖单次确认、按钮、结果时序、草稿、焦点及发布反馈回归。对改动文件执行 ESLint 和 Prettier 检查。
- `web/` 执行 `npm run build`。将原先从详情发送的用例改走清单确认，执行 `npm run test:e2e -- tests/e2e/notifications.spec.ts`。在现有生产用例文件中以 `[Task65.4]` 标记直接受影响场景，执行 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.4' --output=test-results/65-4-developer`。复用正式登录、真实 API、临时 SQLite 和请求计数夹具。用例从现有侧栏、清单和表单操作。

**B · 独立验收和全量回归**

- 审查完整 Task Base..候选，从正式入口独立复核两种测试及两会话竞争。运行上述原生 Chromium 专项，按固定稿留同数据截图和连续画面，对账测试请求、接收效果、Active、Outbox 和媒体结果。结合真实生产适配器验证接收超时分类。
- 运行[共享 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)中适用的全量、生产资产、安全、持久化和打包检查。按实际结果记录 PASS 或 FIX REQUIRED，PASS 后重评 Slice 全部六项结果。

### 边界

投递恢复交后续 Task。配置发布、复制和启停删除沿用已验收的业务协议。共享 Shell、Outbox／Worker 协议、数据库结构和其他通知类型在本 Task 范围之外。
