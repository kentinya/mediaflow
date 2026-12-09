# Task 65.5 — 投递确认与安全恢复

依据已提交的 [Slice 65](SLICE.md) 第 3、5、6 项，验收覆盖 AC-04 和 AC-01／02 的投递相关部分。
Task 65.4 的 B 独立复核 PASS 和 Slice 六项交付复盘见
`dad2dad43c3d381a1a3a5de1626c5034b2fc2249:TASK.md`。

```text
Task ID: 65.5
Task Type: SLICE
Parent Slice: 65
Status: FIX REQUIRED
Task Base: dad2dad43c3d381a1a3a5de1626c5034b2fc2249
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。激活前 `main` 的 HEAD 为 `3b83802612d324b2385c834148709c441c84a27e`，工作区和暂存区干净。
固定设计稿及 SHA-256 沿用 Slice 合同。Developer 完成受影响测试后，提交候选 SHA 与实际结果，交 B 独立复核。

### 用户目标与现状

管理员登录后从侧栏进入「通知 → 投递记录」，打开一条死信或租约已过期的投递，核对 Webhook 和最近结果，明确确认后恢复同一条投递。返回原清单后可查看 Worker 的后续结果。若另一会话先恢复或 Worker 先重新领取，留在确认卡核对；若没收到本次回应，从清单读当前状态再决定下一步。

[投递详情](web/src/features/operations/DeliveryDetailPage.tsx) 当前用勾选框提交，收到回应后在原卡自动读详情。[服务端](mediaflow/interfaces/service_api.py) 已提供权限、动作资格和按所见状态及更新时间校验的两个恢复命令。原生浏览器基线确认死信可恢复为同一 ID、同一 Webhook 的待投递记录，尝试次数归零。有效的短租约与慢接收端也已通过真实 SQLite、Notification Worker 和正式恢复 API 验证。第二次尝试收到 HTTP 204 后，旧尝试迟到的 HTTP 503 把同一条记录从已投递改回待重试，并把尝试次数从 2 改回 1。原因是 [Worker 回写](mediaflow/application/notification.py) 使用的 [SQLite 更新](mediaflow/infrastructure/sqlite_runtime.py) 仅按投递 ID 定位。

### 开发指导

1. **在原详情里接确认卡。** 沿用「投递记录 → 查看投递」和现有详情深链。保留事件、状态、Webhook、时间、尝试次数、最近结果，以及简短的接收效果或目标阻断原因。仅在服务端为当前操作者提供相应动作时，在详情底部显示「重新入队」或「恢复过期租约」。在同一弹卡位置切换至固定稿的确认卡，显示投递标识符、所属 Webhook、相应的重复投递说明及「取消／确认重新入队」或「取消／确认恢复」。取消时按稿收卡、回原清单和入口焦点。打开确认和取消均不提交命令。
2. **绑定所选投递与租约。** 打开确认时固定所见投递 ID、动作、状态、更新时间和租约资格。沿用 `GET /api/operations/notifications/deliveries/{id}` 和现有 `POST /api/notifications/{id}/requeue`、`/resolve-stale`，请求仍提交 `expectedStatus`、`expectedUpdatedAt`。沿用 `NotificationDeliveryService` 的校验和 SQLite 原子恢复。收到状态或租约冲突时停在确认卡，说明本次未恢复，并提供「核对当前投递」。核对只读取同一条投递。若事实未变化且仍符合资格，清除提示、恢复确认按钮焦点，等管理员明确操作。若投递、租约资格或权限已变，给出关闭后重开或权限恢复的下一步。核对失败时可再次读取，旧证据保持不可提交。
3. **沿用通知提交节奏和清单读回。** 复用 `notification-submission.ts`、通知卡进退场和短提示。确认时锁定操作，重复点击或 Enter 只发一次请求。0.5 秒前保留原按钮，之后只在主按钮显示转圈和「正在恢复」，已出现的进度至少保留 2 秒。明确成功后收卡，显示「已将投递重新入队。」或「已恢复过期租约。」并读回原筛选、分页和位置。若读回失败，保留已知成功，标明旧清单并提供只读重读。被恢复的行离开原筛选时，把焦点还给原清单相邻入口，空页可回到合法页。8 秒仍无确证，收卡提示「操作超时，请以实际页面为准」，只读当前清单和投递详情。迟到回应不改提示或重发；只凭后来出现待投递或已投递无法确认原请求。明确 401 走正式登录并回到原清单重选；403 保持登录并说明当前权限。
4. **补齐旧租约回写和目标说明。** 在现有 Worker 写投递结果的路径上，用领取时的状态、更新时间和尝试编号在同一个 SQLite 写操作中核对领取归属；成功、待重试和死信共用此检查。恢复或新领取已经更新记录时，丢弃旧 Worker 的回写，保留当前尝试及其结果。继续使用现有目标标识和匹配条件。将后端现有目标不可用证据映射为可读原因及下一步，使历史投递仍可查看，恢复仍保留原 ID 和原接收身份。恢复入队与接收端最终响应分别呈现，等待恢复原有目标的投递无需另建一条。

### 验收

- 正式管理员从侧栏进投递记录，打开死信和过期租约两条真实记录。对照固定稿检查详情、确认卡、重复风险、进退场、焦点、按钮与提示。覆盖深浅两主题、桌面、390×520、矮窗、键盘和减动效。取消零 POST，每次明确确认一 POST。正常待投递、自动重试、未过期租约、已送达与只读权限均无可执行人工恢复入口。
- 两会话恢复同一死信时，先提交者成功，另一会话收到明确拒绝。从确认卡核对后，若记录已变，只能关闭并从清单重开。用真实租约时长设置覆盖投递行未变、租约重新符合条件后可再次确认的分支。Worker 已重新领取时，旧确认拒绝并保留新租约。核对读失败可重读，刷新、返回及登录均不提交命令。只读 API 令牌直接提交返回 403，目标投递保持原状。
- 实测 0.5／2／8 秒、快速回应和慢回应。分别丢弃成功恢复与未应用恢复的回应，确认原清单和详情只展示实际读到的状态与合法动作。允许在 8 秒后读到迟完成的耐久状态，界面仍只对此次请求保留超时结论。明确成功而清单读回失败时，成功保留，重读只发 GET。验证原有筛选和分页位置，以及原行移出筛选后的焦点。
- 真实 SQLite 和 Notification Worker 对账。订阅匹配事件只为合法定义入队。死信重置尝试次数，过期租约恢复保留次数，后续 Worker 请求沿用同一投递、事件和接收身份。用合法短租约与受控慢响应覆盖旧尝试在人工恢复后才返回，以及新尝试收到 2xx 后旧尝试才返回两种顺序；保留已经生效的耐久状态、尝试次数及结果。删除、停用或换址后的历史仍可读，新目标零请求，恢复后按原接收目标的合法状态发送；同版本重开保持相同结果。比较出站计数、投递、相关审计、Active 和媒体任务与结果，确认所选项以外的记录保持原样，页面与证据中没有正文、签名、密钥、内部摘要或原始异常。

### Required Tests

测试分工遵循[工作流](docs/development-workflow.md#6-test-levels)。Developer 和 B 分别记录测试墙钟用时，均低于各自本轮总用时的 50%。独立检查可并行，已覆盖的相同候选用例无需重复运行。

### Developer — affected tests

- 根目录运行 `python3 scripts/check_governance.py`、`git diff --check`，并对改动的 Python 文件运行 Ruff 格式与静态检查。运行 `PYTHONPATH=tests .venv/bin/python -m unittest test_notification_delivery_management test_notifications test_v2_notification_operations`，覆盖真实 API、领取和回写竞争、作用范围、接收方身份、权限与兼容性。
- `web/` 运行 `npm run typecheck` 和 `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-submission.test.ts src/features/operations/notification-presentation.test.ts src/entities/operations/notification.test.ts src/shared/api/api-client.test.ts`，对改动文件运行 ESLint 和 Prettier 检查。运行 `npm run test:e2e -- tests/e2e/notifications.spec.ts` 覆盖现有通知入口的确认、权限、冲突与键盘操作。
- `web/` 运行 `npm run build`。在现有真实 Python 浏览器用例中更新受影响的恢复旅程并标记 `[Task65.5]`，运行 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.5' --output=test-results/task65-5-developer`。复用真实登录、临时 SQLite、事件发布及 Worker 传输夹具。新场景从现有清单或受支持深链进入；用受控 Worker/接收响应形成过期与竞争，避免直接改写 SQL 状态。

### B — acceptance and full regression

- 审查完整 Task Base..候选，先复核旧租约迟到结果、两类恢复和丢回执。运行上述真实浏览器专项并独立核对出站次数、行状态、原接收身份、媒体结果及同版本重开。用同数据对照设计稿截图及连续帧，核对 0.5／2／8 秒和收卡、提示及原清单读回顺序。
- 运行[共享 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)中适用的全量、原生、安全、打包及重启验证，记录 PASS 或 FIX REQUIRED。若 Task PASS，重新评估 Slice 六项结果与 AC-01–04，补齐最终候选缺少的证据后提交 A 审查。

### 边界

范围限于单条投递的详情、恢复、读回和这个 Worker 租约回写问题。保留现有 API、订阅、配置发布、测试发送、租约和退避协议。批量恢复、自动重发新入口、投递历史清理、数据库迁移、其他通知渠道及共享 Shell 调整均在本 Task 范围之外。

### B 独立复核

```text
Reviewed: dad2dad43c3d381a1a3a5de1626c5034b2fc2249..418dd3f0af29b8e908d520911b385b9be9bc5aa8
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

从干净的 `main` 复核。上轮阻塞记录见 `1bbee2c8:TASK.md`。生产构建、真实 Python／SQLite 浏览器专项 **3/3**、Worker 迟到回写专项通过。长按 Enter 打开确认卡为零 POST，慢提交在退场保持主按钮焦点和进度，核对遇到真实 401 后重新登录回清单。明确成功后，慢读回及 503 均保留本次恢复成功。以下两条相邻旅程仍有阻塞，T4 全量门禁留待修正候选。

1. **核对完成后仍须一次独立确认。** 管理员在过期租约确认卡遇到租约时长被调长，收到 409。另一会话恢复原租约时长后，管理员对「核对当前投递」按住 Enter。GET 证明原记录仍可恢复，焦点回到「确认恢复」，同一次按键的重复事件随即发出真实 POST。保留核对短提示和确认按钮回焦。保持这次按键只有核对效果，直到松键后重新明确确认才发送恢复。用真实租约设置和浏览器重复按键验证核对一 GET、松键前零 POST、新确认一 POST。
2. **超时后的清单读回要标明旧记录。** 管理员确认重新入队，服务端成功，浏览器未收到回执。8 秒收卡后已发起清单 GET，但 GET 返回前页面仍把旧「死信」作为正常清单呈现，此时实际投递已经待投递。将现有清单读回状态用于未知结果，等待期间明确标明旧清单。保持原超时短提示，读回后的当前状态仅用于当前清单和合法入口。用真实恢复及丢回执复验慢读、失败后的仅重读和迟到回执。每次确认只发一次 POST。

本地证据在 `.git/validation-evidence/418dd3f0af29b8e908d520911b385b9be9bc5aa8/task65-5-b/`。`review-delivery.log` 记录连续帧、真实 401 及固定稿底部操作对照，`review-readback.log` 记录已知成功的读回与真实租约核对，`review-timeout-and-check.log` 记录两条当前阻塞的请求与界面状态。
