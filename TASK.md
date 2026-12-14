# Task PATCH-20261214-2 — 存储管理与通知的弹卡反馈和恢复

Next Action: Developer 按本 Task 实施，完成受影响验证后交 B 独立验收。

用户已授权激活独立修复。两页的收卡、正式登录接续和通知表单签名测试退役按
[已授权的目标修订](docs/v2-requirements.md#target--storage-and-notification-command-feedback-patch-20261214-2) 验收。
范围决定覆盖既有 Web 操作的交互修正，清单行签名测试、API 和业务能力继续适用。
激活在 `main`，规划前工作区和暂存区干净。原独立修复 `PATCH-20261214-1` 的验收记录保存在 `62555ef8:TASK.md`。

```text
Task ID: PATCH-20261214-2
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: PLANNED
Task Base: 9cd7db45339d8c9b3301cd21c18140c98d44e23d
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

## 目标与基线

从正式登录、侧栏和现有深链进入「存储管理」及「通知」。两页在可核实的成功后按相同节奏收卡，
清单读回和失败恢复保持真实。通知新建、编辑、复制可在稳定原卡内核对、修正或放弃；
存储管理明确 401 自动进入正式登录，同账号可按原意图继续。

- 通知新建核对直接刷新前景和背景共用的清单查询；表单保存则通过退场后的路由状态才启动列表读回。
- 存储管理成功回执一到即开始收卡；通知提交在进度已显示时按起始显示时间保留至少 2 秒。
  统一慢请求的成功交接：已经显示进度时，从确证成功起继续维持 0.5 秒，再播放退场动画，动画结束后关闭卡片。
- 录屏 13、14 的重复标识符只有字段提示，79、80 在服务端拒绝时还插入表单内横幅；按 15 统一为卡内浮层。
- 录屏 66、67 是表单签名测试回执未知后重开恢复旧输入。随表单签名测试入口一起退役。
- 存储管理写请求收到 401 后还需点「Sign in again」。通知明确 401 会直接进入正式登录并记录续接入口。

## 实施顺序

1. **统一成功时序。** 复用共享反馈定时机制，显式点击立即下发一次请求，0.5 秒后才可出现等待进度。
   从直接回执或合法回执核对第一次确证业务成功起，立即读回当前清单并维持提交锁。
   已经显示等待进度的慢操作，从确证成功起继续显示进度 0.5 秒，再开始退场动画，动画结束才关闭卡片。
   尚未显示进度的快操作保持原按钮，确证成功后立即开始原退场流程。覆盖存储的添加、编辑、复制、启用、停用、移除，以及通知的
   新建、编辑、复制、启用、停用、删除、清单签名测试和两种投递恢复。明确拒绝按原入口处理；8 秒未确证进入未知。
   期限内已确证的成功可跨过 8 秒完成退场。等待和退场期间持有旧列表；退场完成只提示一次，真实读回后再换行并回焦。
   回执确认发布与日后读到的 Active 各自建模；列表读取滞后或失败用清单区已有等待／只读重试。
   为同一操作、账号和页面代次隔离晚回执、晚读回及退出回调。
2. **通知卡内核对与重复 ID。** 核对使用已有只读接口，结果只更新卡内保存依据。
   对象或复制源未变时保留输入；已变时引导从清单重开；读回失败或读期间再次换版保持输入和提交禁用。
   已确认清单过期的情况下，在完成关闭后读最新清单并恢复原行或可见近邻焦点。
   重复是唯一待修正问题时，点保存出现录屏 15 的浮层。已知重复本地拦截，后端明确拒绝也进入同一字段反馈。
   浮层显示「本次未保存」「此标识符已存在，请换一个。」关闭提示回焦字段；重复值修正前禁止进一步提交。
3. **退出、草稿与测试入口。** 三种 Webhook 表单统一沿用退出确认。继续编辑保留输入，确认放弃清掉这一账号和对象
   的输入、展开状态与恢复记录。保存结果未知收卡后重开以当前初始值进入。移除新建与编辑表单内签名测试按钮、
   结果和由该测试触发的恢复，清单行的发送测试及现有 API 保留。更新要求相关用例，保留清单签名测试的明确同意、
   业务失败与未知不重发断言。
4. **存储管理 401。** 复用正式登录接续所需的路由和主体状态。添加、编辑、复制、启用、停用、移除收到明确 401 后
   直接进入登录页。表单同管理员回同一对象，恢复未确认放弃的输入，显示「已重新登录」并要求先「核对当前配置」；
   行内操作回清单重选。换账号清理上一账号输入和接续记录，403 维持权限拒绝；未知操作不按 401 重发或恢复提交。

## 验收条件

- **时序及回执。** 从真实入口逐个核对两页成功后自动收卡的操作，记录进度首次可见、首次确证、清单 GET、
  开始退场和退场完成。慢操作的清单 GET 在确证时发出，确证后前 500 ms 仍显示进度，随后播放退场动画，
  动画结束才关闭卡片。快操作在成功时直接进入原退场流程。两页各盯快回执、进度刚出现、长等待、
  期限内末段成功、缺失回执后原证据确认，以及真正超时。读回快、挂起、旧版、失败与只读重试时查可见清单、焦点和提示次数。
  减动效省略动画，慢操作仍保留确证后的等待；关闭、切换账号或离页时晚结果不改动新界面。
- **业务结果。** 清单测试成功与 HTTP 成功但测试失败分开，按接收次数对账。重新入队与恢复过期租约按原筛选
  重建两批已浏览范围，按原行／相邻行回焦并继续续载。恢复成功与 Worker 后续送达分别验证。
- **表单。** 两会话分别造成无关版本变化、目标变化、复制源变化、对象移除，以及核对期间再次换版。
  卡内核对仅读，核对和退场期间背景不跳变；查 13、14 本地重复零写，79、80 服务端重复一次拒绝。
  对照 15 的浮层、关闭回焦、字段位置和滚动状态。改 ID 后一次明确保存。保留现有其他字段失败、整套配置拒绝的可修正流程。
- **退出与权限。** 验证三种 Webhook 表单继续编辑、放弃、重开、保存结果未知后重开，以及键盘与浏览器返回。
  重开能区分新建默认值、编辑保存值和停用副本。新建、编辑卡的保存旅程零签名请求；清单签名测试与原 API 仍可独立验证。
  用真实会话退出触发存储六类提交的 401，验证直接进登录、原账号表单回点、退出后输入清理、
  行内确认需重选，以及 403、未知和换账号期间无重发。桌面深浅色、390×520、矮窗和键盘验证浮层、动作和回焦。

## Required Tests

### Developer — affected tests

- 仓库根目录运行 `python3 scripts/check_governance.py`、`git diff --check`。
- 在 `web/` 运行 `npm run typecheck` 和以下受影响单测，覆盖进度、回执、退场、身份与草稿。
  `npm run test -- run src/shared/ui/card-opening.test.ts src/shared/ui/form-exit.test.tsx src/shared/api/auth-store.test.ts src/features/storage/StorageManagementPage.test.tsx src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-form-result.test.ts src/features/operations/notification-submission.test.ts`。
- 在 `web/` 运行 `npm run build`，再运行两组受影响的原生用例。新增场景以 `[PATCH-20261214-2]` 标记。
  - `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts --grep 'PATCH-20261214-2|a rejected lifecycle write returns|real signed-out Save restores|a missing duplicate reply'`
  - `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep 'PATCH-20261214-2|associates a rejected timeout|a real 401 returns|a confirmed save states|failed readback keeps known success|the row sends one version-bound signed test'`
- 交实际操作结果、时点、请求次数和受影响检查，供 B 在同一候选上核验。

### B — acceptance and full regression

- 在精确候选上复走验收矩阵。于 `web/` 运行
  `npm run test:e2e -- tests/e2e/notifications.spec.ts tests/e2e/storage-management.spec.ts`、
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`、
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep 'Task65\.|PATCH-20261214-[12]'`。
  两个原生 Playwright 作业串行执行，分别保留产物。用实际 Python／SQLite 核对发布次数、主体、接收结果与投递状态。
- 执行 [T4 全量、安全与打包门禁](docs/development-workflow.md#shared-full-regression-commands)。补录受影响的时序、
  换版、查重、放弃及 401，索引标明替代场景和退役的 66、67。按同一候选登记证据和 PASS／FIX REQUIRED。

## 范围边界

仅覆盖本 Task 指定的 Web 操作和相应测试、证据。已有 API、发布权限、审计、精确版本、接收端和投递恢复规则继续适用。
独立验收后按实际结果同步现行操作旅程，保留 Slice 64、65、66 的原 Base、Head 和验收记录。
