# Task 65.3 — Webhook 行内启用、停用与删除确认

依据已提交的 [Slice 65](SLICE.md)：Outcome 1 的三个行内入口、Outcome 3 的配置确认与反馈、
Outcome 6 的退出与正式登录；验收 AC-01/02 的相应部分和 AC-04 的删除后历史。测试分工见
[开发流程](docs/development-workflow.md)。Task 65.2 已 PASS，六项复盘见
`7b6a7c12a4d280a707d0e2fefca2fe529352a5de:TASK.md`。

```text
Task ID: 65.3
Task Type: SLICE
Parent Slice: 65
Status: FIX REQUIRED
Task Base: 7b6a7c12a4d280a707d0e2fefca2fe529352a5de
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

规划开始于 `/Users/songzhidong/mediaflow` 的 `main`，HEAD 为上列 Task Base，工作区与暂存区干净。
用户已授权激活。Developer 完成受影响测试后提交候选 SHA 与实际结果，交 B 独立复核。

## B 独立复核 — FIX REQUIRED

- 完整区间：`7b6a7c12a4d280a707d0e2fefca2fe529352a5de..c2aa10d7e1b2e73432988ae0ef521aab18a1434e`。
  复核从干净的 `main` 开始；上轮结论见 `ea824260:TASK.md`。
- **提交中按浏览器后退丢失本次结果（P1）。** 管理员登录后从「探索」通过侧栏进入「通知」，点击一行的「停用」和「确认停用」。
  服务端已经返回 200，浏览器还在等响应时按后退，页面直接回到「探索」，确认卡消失。再次进入「通知」看到该条已停用，
  但没有本次操作反馈。确认卡锁住了卡内关闭和 Escape，没有拦截站内路由退出；卸载时停止了原请求核对。
- **启停确认的常态内容不按稿（P1）。** 从同一清单分别点「启用」或「停用」；固定稿的卡片在标识符、地址后直接接底部按钮，
  产品都额外放一段说明。桌面实拍停用卡，额外说明占了一行，卡片从固定稿的 234 px 高变成 270 px；删除卡保留必要的历史说明。
- **共用提交逻辑的生产回归有一条红测。** 新建表单点「保存」，服务端已提交、只暂扣原响应：浏览器读取了原请求回执（HTTP 200），
  收卡后清单出现新定义。原用例却要求 8 秒超时且零次回执读取，实测失败。这不是要恢复旧行为：有原请求确证就应报告成功，
  另用回执确实不可达的场景验收 8 秒超时及迟到响应。
- **本轮通过。** 治理检查、完整区间空白检查、生产构建通过；生产 Chromium `[Task65.3]` **13/13**。
  上轮三项均已复验：并发换版／删除收卡并读回，响应未到时可确认原请求已应用／明确拒绝，无确证时到期收卡且不补查、不重放，
  删除卡键盘重开不默认聚焦「确认删除」。另跑上一 Task 的延迟保存用例 **1 条失败**，原因如上。
- 已确认产品阻塞，未继续完整 T4；固定稿其余逐态对照、401/403 生产旅程和真实 Worker 删除后对账待 B 完成，不转交 Developer。
  证据：`.git/validation-evidence/c2aa10d7e1b2e73432988ae0ef521aab18a1434e/task65-3-b/`
  （专项日志、失败 trace、后退复现日志和确认卡截图）。

### Slice 65 六项交付现状

| Outcome | 交付与剩余 |
|---|---|
| 1 清单、详情与开卡 | 两页签、详情、分页和开卡已验收；启停删除已接入，启停卡按稿收齐；行内发送测试仍未接入。 |
| 2 新建／编辑／复制 | 65.2 已验收；本次修改共用节奏后有一条过时预期失败，修正后回归三张表单。 |
| 3 启停／删除与配置提交反馈 | 三条成功路径及上轮拒绝、回执、焦点问题已复验；提交中后退仍会丢失本次反馈。 |
| 4 两种签名测试 | 保留现有入口；清单入口、按稿反馈、失败分类与恢复尚未交付。 |
| 5 查看投递与安全恢复 | 只读详情已验收；按稿安全恢复尚未交付。删除保留已有记录的用例已有，后续真实匹配事件的 Worker 对账待 B 验收。 |
| 6 退出、登录与稿外状态 | 删除卡取消和键盘回焦已复验；提交中后退未达标，正式重新登录和权限结果待 B 完成专项。 |

继续修正 Task 65.3，保留原 Task Base；不启动下一 Task。

## Goal

管理员正式登录后，从侧栏「通知」的 Webhook 清单选中一条定义，核对标识符和接收地址，再明确启用、停用或删除。
操作成功后回到清单，看到真正生效的状态；删除后仍可在「投递记录」查看历史。换版、目标被移除或结果未知时，
知道该从哪里核对，不会自动提交第二次。

[清单](web/src/features/operations/NotificationListPage.tsx)已有查看、编辑、复制入口；
[详情](web/src/features/operations/NotificationDetailPage.tsx)仍可直接启停。把启停迁到清单确认，
并把现有服务端删除命令接入同行；查看深链和原有表单保持可用。

## 本轮修正 / 开发指导

1. 在[行内确认卡](web/src/features/operations/NotificationActionConfirmation.tsx)复用仓库现有路由阻挡：从最终确认到结果退场，
   站内浏览器后退留在原清单和原卡，继续核对唯一一次写请求。不要新增历史记录或退出弹窗，不拦合同允许的刷新和明确 401 后的
   正式登录。用现有生产浏览器夹具从「探索 → 通知 → 停用 → 确认停用 → 浏览器后退」验收：暂扣真实写响应时仍显示原卡；
   确证后收卡、提示并读回已停用，只写一次，之后后退正常。保留未提交时的 Escape、取消和回焦。
2. 按固定稿整理启停卡：默认只显示标识符和接收地址，接取消和对应确认按钮；只在删除卡保留停止生成新通知、历史仍可读的说明。
   保留稿外的真实故障提示，不改共享卡片或其他页面。复用当前生产用例核对启停和删除的双主题、390×520、桌面与矮窗。
3. 在[现有生产浏览器用例](web/tests/e2e/operations-inventory.python.spec.ts)修正延迟保存场景：原写已提交且回执可读时，
   断言窗内以原请求确认成功、只写一次、读回真实定义；要验收超时与迟到响应，就在 8 秒内让原请求回执不可达，
   保留超时、关闭后零次旧回执读取、不补成功提示和不重放的断言。跑受影响的 `[Task65.2]`、`[Task65.3]` 与下列共用提交单测，
   保留本轮已通过的并发拒绝、回执窗口和键盘重开结果。全量门禁仍由 B 执行。

## Implementation Scope / 开发指导

1. **接清单确认。** 以 Slice 固定稿的 `#preview` 为准，复用 `notification-card.tsx`。行内按真实状态呈现「启用」
   或「停用」及「删除」，用服务端动作投影决定可用性。卡片展示所选标识符、接收地址和对应确认按钮；
   删除说明停止为该定义生成新通知、历史投递仍可查看。取消或关闭零写并回原入口。
   移除详情直接启停入口，保留查看深链、编辑、复制和现有独立签名测试。
2. **接现有发布命令。** 在 `mediaflow/interfaces/service_api.py` 为既有
   `POST /api/configuration/revisions/{revision}/objects/webhooks/{id}/{enable|disable}` 和同对象 `DELETE`
   补齐 Webhook 原请求核对及删除权限投影。沿用 `ConfigurationObjectService` 的本地校验、精确 Active／
   `expectedVersion`、原子发布和审计，保留旧 API 请求与响应。以 `enable`、`disable`、`guided_delete`
   记录对应动作，不按编辑表单记账。服务端校验配置管理与发布权限，只改变所选定义，保留已准入工作的原 pin。
   删除不清历史、不取消已经发出的请求；本次发布不查部署密钥、不探测接收地址、不外发、不建投递或媒体 Task。
3. **接一次提交与原请求核对。** 复用 `notification-submission.ts` 和 `notification-publication.ts`。
   确认时锁定目标和所见基线；原请求核对信息保留失败则留卡、说明未提交、零写，恢复后可显式确认。
   前 0.5 秒不显示进度；慢时只在确认按钮显示转圈和对应动作，一旦出现至少保留 2 秒。
   丢回执只在 8 秒内用操作者、对象、动作、基线核对原请求；当前值相同、行已消失或没查到记录都不是确证。
   8 秒仍无确证就收卡，仅提示「操作超时，请以实际页面为准」。不取消已经发出的写请求；刷新或重开只读当前状态，
   不读旧回执、不补旧提示、不重放。
4. **接结果与恢复。** 确认成功后收卡、短提示，读回真实 Active；启停成功聚焦同行反向动作。删除后聚焦后一行「查看定义」，
   没有后一行则前一行，空表回到可用的清单入口。明确换版、目标不存在或本地拒绝时，收卡说明本次未应用和下一步：
   核对最新清单后重选，或处理明确的校验／部署失败后再操作。发布成功后读回失败保留已知成功、标记旧清单，只提供重读。
   明确 401 走正式登录，回清单重选；403 保持登录并说明无权。两者都不重放。

## Acceptance Criteria

- 从正式登录进入侧栏「通知」，分别完成启用、停用、删除。与固定稿对照两主题、桌面、390×520 和矮窗的开卡、
  确认、等待、退场、提示和清单更新，核对键盘、回焦、减动效。取消零写；重复确认仅一写；详情没有直接启停旁路。
- 从两个正式会话核对换版和并发删除：一个管理员开确认卡，另一个先发布或删行，前一个再确认后看到本次未应用，
  不覆盖较新 Active，也不把别人删行当作本次删除。只读令牌不能提交。对账所选对象、审计、Active 和已准入 pins；
  明确本地校验或发布失败不显示为生效。
- 核对存不下原请求信息、0.5／2／8 秒、丢回执后确认已应用／明确未应用／仍无确证、超时后刷新或重开、
  成功后读回失败、401 和 403。用可见结果及请求计数证明没有旧回执补查或自动写入。已知成功后的重读只读。
- 删除后切到「投递记录」，原投递详情仍可查看，原接收方、投递结果与已发效果不变；后续匹配事件不为已删除定义
  生成新通知。确认启停、删除本身零外发、零媒体写入，不改变媒体结果或其他定义。

## Required Tests

### Developer — affected tests

- 根目录：`python3 scripts/check_governance.py`、`git diff --check`；
  `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`；
  `.venv/bin/python -m unittest discover -s tests -p test_configuration_objects.py`。
  覆盖三条命令、旧请求兼容、权限、并发、审计回执与删除后历史；用 `.venv/bin/ruff check` 和
  `.venv/bin/ruff format --check` 检查改动的 Python 文件。
- `web/`：`npm run typecheck`；
  `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-submission.test.ts src/entities/operations/notification.test.ts src/shared/api/api-client.test.ts`；
  用 `npx eslint` 和 `npx prettier --check` 检查改动的 Web 文件。覆盖确认、回焦、提交反馈与原请求窗口。
- `web/`：`npm run build`；在现有生产 Chromium 用例文件用 `[Task65.3]` 标记直接受影响用例，执行
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.3' --output=test-results/65-3-developer`。
  复用正式登录、真实 API／临时 SQLite 和受控响应夹具；从清单走完三条确认与失败恢复，不用新测试入口代替产品入口。

### B — acceptance and full regression

- 审查完整 Task Base..候选；独立从正式登录复核三条确认和两会话竞争，用上面的生产浏览器命令另存候选证据。
  对照固定稿双主题三视口、连续画面及键盘，按请求计数与审计核对 0.5／2／8 秒和原请求结果。
  用真实 SQLite／Notification Worker 对账删除前的投递、删除后的历史、后续匹配事件及媒体零效果。
- 运行[共享 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)中适用的全量、生产资产、持久化、安全和打包检查；
  记录精确候选和证据，决定 PASS 或 FIX REQUIRED。PASS 后重评 Slice 全部六项结果。

## Non-goals

不改版两种签名测试、投递恢复或三张配置表单。不改共享 Shell、其他对象行为、Outbox／Worker 协议或数据库结构。
