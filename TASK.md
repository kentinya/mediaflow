# Task 65.3 — Webhook 行内启用、停用与删除确认

依据已提交的 [Slice 65](SLICE.md)：Outcome 1 的三个行内入口、Outcome 3 的配置确认与反馈、
Outcome 6 的退出与正式登录；验收 AC-01/02 的相应部分和 AC-04 的删除后历史。测试分工见
[开发流程](docs/development-workflow.md)。Task 65.2 已 PASS，六项复盘见
`7b6a7c12a4d280a707d0e2fefca2fe529352a5de:TASK.md`。

```text
Task ID: 65.3
Task Type: SLICE
Parent Slice: 65
Status: IN PROGRESS
Task Base: 7b6a7c12a4d280a707d0e2fefca2fe529352a5de
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

规划开始于 `/Users/songzhidong/mediaflow` 的 `main`，HEAD 为上列 Task Base，工作区与暂存区干净。
用户已授权激活。Developer 完成受影响测试后提交候选 SHA 与实际结果，交 B 独立复核。

## Goal

管理员正式登录后，从侧栏「通知」的 Webhook 清单选中一条定义，核对标识符和接收地址，再明确启用、停用或删除。
操作成功后回到清单，看到真正生效的状态；删除后仍可在「投递记录」查看历史。换版、目标被移除或结果未知时，
知道该从哪里核对，不会自动提交第二次。

[清单](web/src/features/operations/NotificationListPage.tsx)已有查看、编辑、复制入口；
[详情](web/src/features/operations/NotificationDetailPage.tsx)仍可直接启停。把启停迁到清单确认，
并把现有服务端删除命令接入同行；查看深链和原有表单保持可用。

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
