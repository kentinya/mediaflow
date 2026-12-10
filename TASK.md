# Task 65.6 — 签名测试反馈与投递读回回焦

依据已提交的 [Slice 65](SLICE.md) 第 1、4、5 项，修正 A65-01 和 A65-02，覆盖 AC-01、AC-03、AC-04。
Task 65.1–65.5 的 B 交接与 A 终审见 `93b246de:SLICE.md` 和 `7723d129:TASK.md`。

```text
Task ID: 65.6
Task Type: SLICE
Parent Slice: 65
Status: READY FOR B REVIEW
Task Base: 93b246dedecc221e194fe22cbc66374e80a577d7
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。激活前 `main` 的 HEAD 为 `a6a9033cb761b099640abf0b2383c2f6064ee163`，工作区与暂存区干净。
固定设计稿及 SHA-256 沿用 Slice 合同。Developer 完成受影响测试后，提交候选 SHA 与实际结果，交 B 独立复核。

规划始于 `main` 的 Task Base，工作区和暂存区干净。Slice Base 及设计稿沿用已提交合同。

### 用户目标与当前缺口

- **A65-01。** 管理员登录后从侧栏「通知」打开「新建 Webhook」或某条「编辑定义」，填写当前 HTTPS 地址和密钥引用，
  点击「发送签名测试」。接收端返回 HTTP 403 时，卡内已说明拒绝，右上角却提示「签名测试通过」。新建表单缺部署密钥、
  实际外发零次时也出现同样矛盾。管理员应当根据卡内原因处理接收端或部署密钥，保留输入并可单独选择保存。
  [签名测试 API](mediaflow/interfaces/service_api.py) 用 HTTP 200 返回明确的测试结果，两个表单却在解析成功后直接设置通过提示。
- **A65-02。** 管理员从「通知 → 投递记录」打开死信，选择「重新入队」并确认。读回原死信清单期间切到「待投递」，
  新清单已显示恢复后的条目。旧死信响应一到，焦点从「投递状态」跳到「查看投递」，按 Enter 打开了详情。
  [投递清单](web/src/features/operations/DeliveryListPage.tsx) 的读回状态已区分筛选和分页，完成后的回焦仍把原行号用在当前清单。

B 用正式管理员登录、匹配候选的生产资产、真实 Python API、临时 SQLite 和受控传输复现两项。
两条探测共 7 秒。日志与截图位于 Git common dir 的
`validation-evidence/93b246dedecc221e194fe22cbc66374e80a577d7/task65-6-b-planning/`。

### 开发指导

1. **用同一个测试结果更新表单和提示。** 在 [新建](web/src/features/operations/NotificationNewPage.tsx) 和
   [编辑](web/src/features/operations/NotificationEditorPage.tsx) 收到已解析的回复后，复用
   [测试反馈](web/src/features/operations/notification-test-result.ts) 的 `passed` 和分类说明。
   通过时显示卡内通过标记与固定稿右上角短提示。明确失败时留卡展示对应原因和下一步。沿用现有表单上下文，
   下一次显式测试、地址、密钥引用或所见基线变化时，旧结果按原规则失效。保存继续按本地校验决定。
2. **把恢复后的回焦归到原清单读回。** 在 [投递清单](web/src/features/operations/DeliveryListPage.tsx) 发起恢复读回时，
   用已有筛选和游标身份关联原行位置及回焦。原清单读回后用当前实际条目恢复焦点，保留现有相邻行或清单回焦、
   末页为空回同筛选首页的行为。用户主动换筛选或页码时结束旧回焦，之后即使返回旧筛选也由当前操作管理焦点。
   沿用两种恢复动作共同的返回路径。

### 验收

- 新建、编辑各验证接收端 HTTP 204、HTTP 403 和缺部署密钥。204 显示通过标记和右上角短提示。403 留卡说明接收端拒绝，
  接收端计数为一。缺密钥留卡说明部署处理，接收端计数为零。两种失败均无通过标记或通过短提示。
  在同一表单先成功再失败时，核对本次失败接替旧结果，输入保留，合法表单仍可显式保存。
  每次点测试一条命令，测试前后的 Active 和投递记录一致。清单「发送测试」及表单换版、结果未知沿现有旅程复测。
- 确认重新入队后暂留原清单的真实响应，切到「待投递」并等新清单显示。交回旧响应后核对筛选、页码、滚动和焦点，
  确认焦点仍在用户当前控件，Enter 不打开投递详情。用正常分页入口核对原页读回和用户换页后的焦点归属。
  原清单读取中分页按钮禁用。换页用例先切换到已有多页结果的筛选，再用「下一页」。另从续页发起恢复，
  核对留在原页时真实读回按对象和位置回到可用入口。两种恢复动作各验证同一投递的真实结果，读回失败或回执未知仍可只读核对。
- 使用隔离 SQLite 与受控接收端检查所选恢复命令、投递 ID、原接收方和兄弟投递。测试及清单读回只产生各自动作允许的效果。

### Developer — affected tests

- 在 `web/` 执行 `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-test-result.test.ts`，
  覆盖两张表单的结果和旧结果失效、投递筛选／分页回焦。
- 在现有 `tests/e2e/operations-inventory.python.spec.ts` 加入两条阻塞的浏览器回归，标题使用 `[Task65.6]`。
  在 `web/` 执行 `npm run build`，再执行
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep 'Task65\.6'`。
  复用现有服务夹具，通过侧栏、表单和投递控件操作。
- 在 `web/` 执行 `npm run typecheck`，对变更的 Web 文件执行 `npx eslint <变更文件>` 与 `npx prettier --check <变更文件>`。在仓库根目录执行
  `python3 scripts/check_governance.py` 和 `git diff --check`。提交候选 SHA、实际结果和未通过项，交 B 复核。

### B — acceptance and full regression

- 从 Task Base 审查候选完整区间，先用真实浏览器复核两个阻塞和相反结果。以全新的隔离数据库分组运行现有通知原生旅程。
  在 `web/` 用 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep '<组>'`，
  分别以 `Task65\.6`、`Task65\.4`、`Task65\.5` 和 `a filtered delivery page|a paged delivery list` 作为组。
  按第 1、4、5 项验收核对原生键盘、同条件回焦、切换读回、签名测试反馈和真实请求次数。按固定稿查看两主题的成功和失败状态。
- 按 [测试分工](docs/development-workflow.md#6-test-levels) 和 [共享全量门禁](docs/development-workflow.md#shared-full-regression-commands)
  对候选运行 T4，包括 Python、Web、生产构建、原生旅程、打包及适用安全门禁。复评 Slice 的全部六项与 AC-01 至 AC-04，
  记录候选、真实结果及证据。全项满足后提交 A 终审。
- Developer 和 B 每轮测试墙钟时间均须少于该轮总耗时的 50%。先跑能直接判断两项结果的用例，独立门禁可并行。
  当轮放不下的验收保留待完成，门禁齐备后给出 PASS。

### 范围

实现限于两个表单的签名反馈、投递恢复读回与回焦，以及直接回归用例。
现有 API、配置发布、Worker、数据库和共享 Shell 的合同沿用 Slice 65。

### Slice 结果复评

基于前五个 Task 的 B 交接、A 终审及本轮已验证的缺口。修正候选交来后再复评六项。

| Slice 结果 | 当前交付结论 |
| --- | --- |
| 1 清单、详情与开卡 | 已交付入口、深链、分页和开卡。A65-02 已复现切换筛选后抢焦点，换页纳入回归。 |
| 2 新建、编辑与复制 | 既有验收覆盖三张表单的显式保存、校验和 Active 读回。 |
| 3 启停、删除与配置提交反馈 | 既有验收覆盖行内确认和六类配置提交。 |
| 4 两种签名测试 | 已交付清单和表单测试。A65-01 阻塞表单失败反馈。 |
| 5 查看投递与安全恢复 | 已交付两种精确恢复、并发核对及未知结果读回。A65-02 阻塞恢复后的清单操作。 |
| 6 退出、重新登录与稿外状态 | 既有验收覆盖独立退出、正式登录续转、权限和动效。 |

## Developer 交接 — READY FOR B REVIEW

- 源码候选 `bf7f8590`，本轮区间 `93b246dedecc221e194fe22cbc66374e80a577d7..bf7f8590`。
  包含激活 `17f960c1` 与实现 `bf7f8590`；未改写历史、未推送。
- **A65-01。** 两张表单在收到已解析的测试结果后统一用 `webhookTestFeedback(...).passed` 决定右上角提示：
  只有通过才显示固定短提示，明确失败（接收端 403、缺部署密钥等）只保留卡内原因和下一步，并清掉旧通过提示。
  表单结果、输入保留、旧结果失效和本地保存条件沿用现有上下文。
- **A65-02。** 恢复读回的回焦请求绑定原清单的筛选／游标身份和一次导航代次；用户换筛选或页码即取消旧代次，
  迟到回执不再设置回焦。停留在原清单时优先按投递对象找当前行，找不到才按原位置取相邻可用入口；
  末页为空的既有回首页行为未变。原清单读取中分页按钮仍按 `isFetching` 禁用。

### 实际结果（Developer）

- Vitest：`npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-test-result.test.ts`
  → **2 文件、80/80 通过**，墙钟约 52 秒。
- 真实 Python／SQLite／Chromium：`npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep 'Task65\.6'`
  → **2/2 通过**，墙钟约 6 秒。新建与编辑各核对 204、403、缺部署密钥：通过结果只出现一次通过标记和短提示；
  403 与缺密钥留卡、输入保留、无通过标记或短提示；接收端请求计数分别为 2 和 0；Active 与投递总数不变；
  六次显式测试命令，无配置发布、投递或媒体写入。切换筛选后迟到的死信清单响应不再抢焦点，Enter 不打开详情。
- 首次 e2e 运行在测试自身关闭新建卡时未等待「放弃未保存的修改？」出现，导致超时；改为显式等待确认卡后
  复跑 2/2 通过。该失败不是产品断言失败。
- `npm run typecheck`、变更文件 `eslint` 与 `prettier --check`、`npm run build`、`scripts/check_governance.py`、
  `git diff --check`：通过。

### 未执行／剩余风险

- 未执行 T4 全量 Python／Web 回归、原生通知分组、打包与安全门禁；由 B 在候选上验收。
- 分页、续页恢复和原清单读取中的分页禁用由 B 按 Task 验收复核；Developer 本轮新增的直接回归覆盖筛选切换，
  实现同时绑定游标身份并在换页时取消旧回焦。
- 本轮测试墙钟约 3 分钟，低于本轮总耗时 30%。

## B 独立复核 — FIX REQUIRED

```text
Reviewed: 93b246dedecc221e194fe22cbc66374e80a577d7..cb8f3e9495870428375f9ebc13a46967ad43a279
Implementation Head: bf7f8590a9aefa60cae81e7e305343ebd782c66c
Decision: FIX REQUIRED
Task blockers: A65-02 · 末页恢复后自动回首页时焦点丢失（P1）
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

管理员从「通知 → 投递记录」打开死信筛选，点「下一页」，将第二页唯一一条死信重新入队。
原页读回为 0 条，页面自动回到同筛选首页并显示 20 条。基线将焦点放在首页第一条「查看投递」，候选把焦点留在页面正文。
两个版本都只提交一次重新入队，原投递都变为「待投递」。

### 本轮开发指导

1. 保留用户主动换筛选或页码时取消旧回焦的规则。末页读空而自动回首页时，把同一次恢复的回焦延续到该筛选的首页，
   首页读回后按现有规则聚焦可用入口。复用投递清单已有的读回和回焦逻辑。
2. 在现有 `[Task65.6]` 原生回归中补一条末页用例。用现有夹具准备 21 条死信，通过「下一页」打开最后一条并确认重新入队。
   核对一次恢复请求、原投递转待投递、死信列表回首页及「查看投递」获焦。复跑原有两条阻塞用例与此次变更直接影响的测试。

### 实际验证

- 生产构建通过。正式管理员登录后，新建和编辑收到 HTTP 403 均只显示失败。新建缺部署密钥时显示未发送，编辑收到 HTTP 204 时显示通过。
  切换到「待投递」后，旧死信清单响应到达，焦点仍在筛选控件。末页用例用同一旅程分别验证基线和候选，确认候选回归。
- 日志、截图和资产摘要见 Git common dir 下
  `validation-evidence/bf7f8590a9aefa60cae81e7e305343ebd782c66c/task65-6-b/`，
  末页对照见 `empty-page-base.log`、`empty-page-candidate.log`。
  浏览器探测和构建合计约 13 秒。T4 全量验收待修正候选。

## Developer 修正 — READY FOR B REVIEW（末页回焦）

- 源码候选 `548b0558`，本轮区间 `93b246dedecc221e194fe22cbc66374e80a577d7..548b0558`。
  未改写历史、未推送。
- 末页读回为空时，回焦请求改为延续到同筛选首页：记录本次自动回首页的清单身份，保留原恢复的投递对象，
  首页读回后按已有对象／位置规则聚焦第一条可用「查看投递」。用户主动换筛选或页码仍取消旧回焦。
- 在 `[Task65.6]` 原生回归新增末页用例：先通过真实恢复命令清空既有死信，再经现有夹具生成 21 条死信；
  从「下一页」打开唯一末行并重新入队，核对一次恢复请求、原投递转待投递、回首页 20 条及首条「查看投递」获焦。
- 同时修正本 Task 投递对账：改用真实分页读取全部投递，不再依赖超出 API 上限的 `limit=200`。

### 实际结果（Developer）

- Vitest：`npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-test-result.test.ts`
  → **2 文件、80/80 通过**，墙钟约 51 秒。
- 生产构建后 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep 'Task65\.6'`
  → **3/3 通过**，墙钟约 6 秒；末页用例 **989ms** 通过。
- 直接受影响的原生回归：`Task65\.5` **5/5 通过**（约 24 秒），
  `a filtered delivery page|a paged delivery list` **2/2 通过**（约 4 秒）。
- 首次末页用例因测试夹具分页读取参数超限失败；修正为真实分页读取后通过。源码修改后首次运行使用了旧 `dist`，
  重建生产资产后 3/3 通过。
- `npm run typecheck`、变更文件 `eslint` 与 `prettier --check`、`npm run build`、`scripts/check_governance.py`、
  `git diff --check`：通过。

### 未执行／剩余风险

- T4 全量回归、原生通知分组、打包与安全门禁仍由 B 在候选上验收。
- 本轮新增末页原生回归覆盖 B 指出的 P1；分页、续页恢复及原清单读取中的分页禁用由 B 一并复核。
- 本轮测试墙钟约 2 分钟，低于本轮总耗时 30%。
