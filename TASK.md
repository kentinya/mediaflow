# Task 65.2 — Webhook 新建、编辑与可编辑复制

依据：[Slice 65](SLICE.md) Outcome 2、Outcome 1 的「复制」行内入口、Outcome 3 的三个表单提交反馈、
Outcome 6 的表单退出与登录续转；验收 AC-01/02 的相应部分。[开发流程](docs/development-workflow.md)规定测试分工。
Task 65.1 已 PASS，验收与 Slice 六项复盘见 `208df992d6a939cd8f9aa6da174130508de74b85:TASK.md`。

```text
Task ID: 65.2
Task Type: SLICE
Parent Slice: 65
Status: FIX REQUIRED
Task Base: 208df992d6a939cd8f9aa6da174130508de74b85
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。Developer 按本 Task 实施，完成受影响测试后交 B 独立评审。
Task Base 不变；激活前 `main` 的 HEAD 为 `370b932972041adb2d874d19b0f02199a9efe4c2`，
当时工作区与暂存区干净，规划和激活提交仅变更了 `TASK.md`。

## B 独立复核 — FIX REQUIRED

- 完整范围：`208df992d6a939cd8f9aa6da174130508de74b85..011c0ab4f40566c496ff25fa66c5200f34c4230e`。
  复核开始时 `main` 工作区、暂存区干净。上轮决定见 `8e077f29:TASK.md`，本轮开发交接见 `011c0ab4:TASK.md`。
- 已复验修好：生产资产浏览器新建超时后，放行迟到的成功回包仍留在清单，只发一次写入；兼容 Storage
  生命周期 5/5、Python 通知 36/36、生产资产构建及治理和差异检查通过（构建仍有包体积提示）。
- 真实浏览器／Python API／SQLite 仍有四个阻塞：
  1. 打开编辑、修改接收地址；另一个管理员 API 会话删除同一已读定义；原卡保存返回普通版本冲突并留卡。
     最新 Active 未被覆盖，但页面要求核对一个已被移除的对象。
  2. 新建卡填好后，服务端撤销该浏览器的登录会话；保存确实返回 401，但没有进入登录页，仍可看到原表单。
  3. 新建写入成功而紧接的清单读取断网时，成功提示和「重试读取」仍在，但上次成功读取的清单消失，未标记为旧读。
  4. 用现有发布 API 建满 100 条，从清单复制第一条；保存成功，详情 API 能读到新的停用副本，但清单没有对应行或查看入口。
- 定向运行约 24 秒；候选已有产品阻塞，未运行全量 T4、打包或稿面终验。首轮上限夹具完整导入返回 400，
  该次不计产品失败；改用现有逐对象发布准备真实清单后验证了第 4 项。原生日志与 trace：
  `.git/validation-evidence/011c0ab4f40566c496ff25fa66c5200f34c4230e/b-task65.2-review/`。

### 返工开发指导（同一 Task）

1. **在真正的保存路径区分已移除。** 在 `ConfigurationObjectService` 锁内用当前 Active 区分：
   编辑目标／复制源仍在则按精确版本判冲突，已在开卡后被移除则明确拒绝为「本次未保存」。不能用换版后的
   Active 自动提交。原请求回执保留可返回同一恢复分支的结果；窗内核实到这次明确拒绝，也要收卡和刷新。
   核对未移除的复制源时比较原定义的启用状态和其他字段，不能按副本固定停用的值比较。用既有删除或完整配置
   发布入口重现「先开卡、再移除、最后提交」；不要拿一个从未存在的 ID 代替这条旅程。
2. **明确 401 进入正式登录。** 三张表单保留当前输入后调用现有拒绝认证入口，不只设置登录提示。
   同一管理员登录回原卡，保留输入、核对当前配置后才能显式保存；不续旧回执、不重发。403 保持登录。
3. **保存结果和清单读回各自真实。** 清单读失败保留成功提示和最后一份成功清单，标记为旧读，只给重读。
   成功读到有界清单但缺刚保存的目标时，用现有详情接口只读这一个目标；从当前 Active 读到后再放置、定位和高亮。
   新建置顶、复制接在源后；目标已被后来发布移除时不用表单内容或历史写回包补行。按固定稿呈现右上角短提示。
4. **完成已约定的发布分派。** 保留已恢复的非 Webhook 原分派，重复 ID 的 Webhook 专用拒绝也只用于 Webhook。
   可编辑复制与旧式复制走现有候选运行绑定准备及精确发布入口；可编辑复制当前直接调用对象服务，绕过了该入口。
   继续保证副本固定停用、源不变。已知写入失败按真实服务端结果给部署恢复动作，不用「请修正表单」代替。

复用正式登录、真实 API／SQLite 和现有 Playwright 夹具。补齐前述四条用户旅程，保留已通过的迟到回包
及 Storage 回归；另验证复制源只改启用状态、以及移除拒绝回包丢失后窗内核对。不要新增测试工具。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 已通过两页签、详情、分页与开卡；可编辑复制入口已接通。行内发送测试／启停／删除待交付。 |
| 2 新建／编辑／复制 | 三卡正常成功已接回清单，超时迟到回包已修复；并发移除、读回失败及有界清单定位仍阻塞。 |
| 3 启停／删除与配置提交反馈 | 三种表单走统一计时，表单错误恢复仍待验；行内启停／删除未交付。 |
| 4 两种签名测试 | 原有入口保留；按稿确认、结果分类、超时与恢复待交付。 |
| 5 查看投递与安全恢复 | 65.1 已通过只读详情；按稿确认、并发状态与丢回执处理待交付。 |
| 6 退出、登录与稿外状态 | 65.1 已通过读卡回焦与减动效；表单 401 登录续转仍阻塞，其他命令随各自交付。 |

下一步：Developer 继续修复 Task 65.2，保留 Task Base、High／T4，不开下一 Task。

## Goal

管理员从侧栏「通知」新建、编辑或复制 Webhook，在卡内核对并修改设置，再明确保存。保存成功后回清单，
看到真正生效的定义；校验或换版时知道如何修正；回执未到时不会自动保存第二次。

[新建](web/src/features/operations/NotificationNewPage.tsx)和[编辑](web/src/features/operations/NotificationEditorPage.tsx)已经能直接发布，
但仍用旧表单和跨刷新核对流程；[查看定义](web/src/features/operations/NotificationDetailPage.tsx)的复制一点击就写入，
没有预填表单。延用既有对象发布、权限、退出保护和 65.1 开卡行为。

## Implementation Scope / 开发指导

1. **接表单。** 从固定稿 `#preview` 对齐新建、编辑与复制。复用通知的现有表单校验、路由下的开卡和退出确认；
   继续支持既有新建和编辑深链。按稿组织标识符、密钥环境变量名、HTTPS 地址、启用、四个订阅事件和折叠「超时与重试」。
   在定义行接「复制」并让旧复制入口改走同一表单，不保留直接写入的浏览器旁路。读精确源后预填，给可改、合法的副本 ID；
   副本固定停用、无签名测试，打开和放弃都不写。编辑 ID 不可改；新建和编辑保留现有独立签名测试，测试不是保存条件。
2. **接发布。** 在 `service_api.py` 的 Webhook 新建／编辑和现有 `/objects/webhooks/{source}/copy` 扩展表单提交，
   保留旧 API 请求和响应。沿用 `ConfigurationObjectService.publish_object` 的锁、精确 Active 检查与原子发布。
   可编辑复制在同一次发布检查源存在、目标唯一和本地字段，服务端强制停用，只写副本，不改单独的源或兄弟定义。
   在同一发布基线下区分重复 ID、字段无效、换版和对象／源已移除；已知本地写入失败给部署恢复动作，不把一般网络失败判为未提交。
3. **接原请求反馈。** 在发写请求前保存绑定操作者、动作、目标、复制源及基线的核对信息；失败则留卡、保留输入、零写。
   复用 `notification-publication.ts` 的身份管理及现有服务端审计回执；参考 [Storage 的提交计时](web/src/features/storage/storage-form-feedback.ts)。
   从最终点击起锁定输入和提交意图；前 0.5 秒无进度，慢时仅主按钮转圈且至少 2 秒；8 秒内只认原请求明确的成功或失败，
   不能以当前值相同、记录缺失或后来发布替代。成功、失败的核对要绑定原动作、对象及操作者，不把其他表单的回执当作自己的。
   无确证到 8 秒收卡，只提示「操作超时，请以实际页面为准」；停止旧回执读取，不取消已发写请求。
   刷新和重开只读当前状态，不补旧提示、不重放。明确 401 使用正式登录续转，同一管理员回表单核对后显式操作；
   403 保持登录，呈现无权状态。登录续转不延长原请求核对窗口。
4. **接结果。** 字段或重复 ID 错误留输入、展开出错设置。换版留卡，用「核对当前配置」只读；
   对象或复制源未变时使用实际核对过的基线等待显式再保存，已变则提示关卡从清单重开。
   保存时被服务端明确拒绝为编辑目标或复制源已移除，收卡提示「本次未保存」并刷新；开卡读不到仍是读取失败。
   成功收卡、短提示并读真实 Active 清单；新建置顶，复制接在源后，定位高亮实际读回的定义。
   清单仍有现有条数上限；必要时用既有定义详情精确读目标，不能用表单内容拼出成功行或无界补抓。
   读回失败保留已知发布结论并标旧清单，只提供重读；实际 Active 又变化时以最新读数为准。

## Acceptance Criteria

- 从正式登录后的通知清单完成三种表单。两主题、桌面、390×520、矮窗对照稿内开卡、保存节奏、退场、短提示和清单更新；
  支持键盘、回焦、减动效和脏表单独立退出确认。复制可先改地址、事件与 ID 后保存；取消零写，成功只新增停用副本。
- 三种保存都走现有本地原子发布；没测或测试失败也可合法保存。只读令牌无写权；核对 Active、审计、原 Task pins，
  保存不查部署密钥、不外发、不建投递或媒体 Task。失败不显示为生效。
- 用两个正式会话验证重复 ID、无关发布换版、目标或源被改／移除和旧在途请求不能覆盖新 Active。
  明确失败、401/403、核对信息保存失败与未知超时各有上述实际恢复动作。
- 按请求计数验证提交只发一次；在 8 秒内分别核对丢回执后已发布、明确未发布、无证据；
  超时后刷新／重开无旧核对、提示或写入。成功后的清单读回失败仍保留成功结论，重读不写。

## Required Tests

### Developer — 受影响测试

- 根目录：`python3 scripts/check_governance.py`、`git diff --check`；
  `.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`、
  `.venv/bin/python -m unittest discover -s tests -p test_configuration_objects.py`、
  `.venv/bin/python -m unittest discover -s tests -p test_guided_storage_lifecycle.py`。
  覆盖编辑复制、Storage 旧 API 兼容、精确基线、权限、原请求审计及本地发布失败。
- `web/`：`npm run typecheck`；
  `npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-opening.test.ts src/entities/operations/notification.test.ts src/shared/api/api-client.test.ts`；
  对改动 Web 文件运行 ESLint 与 Prettier 检查。覆盖三表单输入、续转、核对窗口及零重发。
- `web/`：`npm run build`，真实用例标 `[Task65.2]` 后用
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'Task65\.2|Task63\.3|Task63\.5' --output=test-results/65-2-developer`。
  复用现有正式登录、SQLite 配置与受控读写响应；原跨刷新核对用例按新 8 秒合同改接，保留对原请求和零重发的断言。

### B — 独立验收

- 复查真实 API／SQLite 的三条发布及跨会话旅程，使用上面的生产资产浏览器命令，输出到候选证据目录；
  对照固定稿两主题三视口、关键连续帧，独立对账原请求、Active、审计和零外发／媒体写入。
- 按[共享门禁](docs/development-workflow.md#shared-full-regression-commands)执行适用的 T4 全量回归、
  权限／持久化／并发、生产资产和打包验证；只由 B 跑全量。

## Non-goals

不实现行内启停／删除、清单与表单签名测试的交互重做、投递恢复重做。不换发布协议，不改权限、数据库结构、Worker 或共享 Shell。
