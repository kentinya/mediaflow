# Task 65.2 — Webhook 新建、编辑与可编辑复制

依据：[Slice 65](SLICE.md) Outcome 2、Outcome 1 的「复制」行内入口、Outcome 3 的三个表单提交反馈、
Outcome 6 的表单退出与登录续转；验收 AC-01/02 的相应部分。[开发流程](docs/development-workflow.md)规定测试分工。
Task 65.1 已 PASS，验收与 Slice 六项复盘见 `208df992d6a939cd8f9aa6da174130508de74b85:TASK.md`。

```text
Task ID: 65.2
Task Type: SLICE
Parent Slice: 65
Status: READY FOR B REVIEW
Task Base: 208df992d6a939cd8f9aa6da174130508de74b85
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

用户已授权激活。Developer 在同一 Task 内返工，完成受影响测试后交 B 独立复核。
Task Base 不变；激活前 `main` 的 HEAD 为 `370b932972041adb2d874d19b0f02199a9efe4c2`，
当时工作区与暂存区干净，规划和激活提交仅变更了 `TASK.md`。

## Developer 三卡显式保存交接 — READY FOR B REVIEW

- 从干净的 `main@1b59a1b90618ed075ba3b208ab3c5e04b88dcd9f` 开始，源码候选
  `9d2b215675f0c34492cfea3329f758c801a5d08d`。新建、编辑与复制一致：字段内按 Enter
  保留输入与焦点，只激活「保存」才发布。签名测试、共享弹卡、API 及发布计时未改。
- 按 B 指定筛选运行生产 Chromium／真实 Python API／临时 SQLite **7/7**。两主题窄窗的三卡
  在地址框按 Enter 零写且 Active 不变；Tab 到保存后键盘显式提交各一次，等待时双向 Tab 不移焦，
  退场读回新地址、源不变及停用副本；真实拒绝后仍可在原卡键盘修正。另跑通知鼠标保存和签名测试
  定向浏览器回归 **2/2**。生产构建、类型、改动文件 ESLint／Prettier、治理和差异检查通过。
- 日志、截图、构建摘要和计时：
  `.git/validation-evidence/9d2b215675f0c34492cfea3329f758c801a5d08d/task65.2-developer/`。
  完整 T4 回归、固定稿终验和 Docker 门禁交 B；Task Base、High／T4 不变。

## Developer 复制显式保存返工交接 — READY FOR B REVIEW

- 从干净的 `main@66a6b77f43387b0f4ac80370df985cc7d8607cc5` 开始，源码候选
  `6dbab31bf2bbed95f2470266d5f615caebece9d7`。复制只由「保存」按钮触发原提交；
  在接收地址内按 Enter 留卡、保留输入与焦点，不发写请求。未改新建、编辑、共享弹卡或 API。
- 按 B 指定筛选运行生产 Chromium／真实 Python API／临时 SQLite **4/4**：输入框 Enter 零写且
  Active 不变，Tab 到保存后 Enter 只写一次，读回停用副本且源不变；两主题窄窗验证等待焦点和读回，
  真实字段拒绝后键盘修正、Space 显式保存。Vitest 鼠标保存与取消零写 **2/2**（只选这两条）。
  生产构建、类型、改动文件 ESLint／Prettier、治理和差异检查通过。
- 日志、截图、构建摘要和计时：
  `.git/validation-evidence/6dbab31bf2bbed95f2470266d5f615caebece9d7/task65.2-developer/`。
  完整 T4 回归、固定稿终验和 Docker 门禁交 B；Task Base、High／T4 不变。

## B 独立复核 — FIX REQUIRED

- 完整评审区间 `208df992d6a939cd8f9aa6da174130508de74b85..d5ba5c135c00ae4ee627a555397cb5e314bee936`；
  起始 `main` 干净，源码候选 `6dbab31bf2bbed95f2470266d5f615caebece9d7`，之后只有交接文档。
  上轮结果见 `66a6b77f:TASK.md`。
- **复制已修好。** 正式登录，从侧栏「通知」打开复制卡并修改 HTTPS 地址。输入框内按 Enter 留在原处，未发写请求；
  明确按「保存」后只创建停用副本。真实复制回归也验证了 Active 未变到显式保存、源不变及副本读回。
  三张卡从主按钮提交后的等待焦点与正常退场回焦仍通过固定稿对照。
- **AC-01／AC-02：新建和编辑仍会在地址输入框内按 Enter 时发布。** 从同一个通知清单新建定义，
  填好必填项，光标留在合法 HTTPS 地址中按 Enter，未按「保存」便发出 POST，收卡并读回新定义。
  再从该行打开「编辑定义」，换一个合法地址重复操作，未按「保存」便发出 PUT，收卡并读回已换址的定义。
  两次都返回 200；固定稿两次都留卡保留输入，等用户明确按「保存」。产品等待时焦点还会从被锁定的地址框掉到页面，
  再按 Tab 会进入仍不能展开的「超时与重试」。这两张卡沿用了浏览器的隐式提交入口。
- 治理、完整区间差异检查、Python 与 Web 静态检查、生产构建及 wheel 冒烟通过。
  证实阻塞后中止剩余门禁：真实浏览器 27 条通过、1 条中止、15 条未运行；默认浏览器 89 条通过、
  1 条中止、257 条未运行。全量 Python、Vitest 和 Docker 安全冒烟中止；Docker 重启冒烟未运行。
  本轮 Docker 已越过上轮挂载问题。
- 证据：`.git/validation-evidence/6dbab31bf2bbed95f2470266d5f615caebece9d7/b-task65.2-review/` 下
  `paired-keyboard.json`、`copy-input-key.json`、`all-form-entry.json`、截图和门禁日志。

### 返工开发指导（同一 Task）

1. 新建和编辑与已修好的复制一致：由「保存」按钮触发现有提交函数；鼠标点击或按钮聚焦时按 Enter／Space 都可保存；
   在字段里按 Enter 留在当前输入处，不触发提交。不改独立的「发送签名测试」、有效输入判断、提交锁、回执、读回或共享弹卡。
2. 扩充 `operations-inventory.python.spec.ts` 的三卡窄窗旅程：登录后从通知清单开卡，合法地址字段内按 Enter，
   检查留卡、输入、焦点、零写及 Active 未变；接着键盘到「保存」，检查一次发布、等待时双向 Tab 不移焦、退场读回。
   编辑核对新地址确实替换旧地址；复制继续验证源不变、副本停用。保留字段拒绝后的键盘修正与已有 0.5／2／8 秒校验。
   Developer 用下方真实浏览器命令，以 `-g 'three Webhook forms share.*narrow|copies a Webhook through the editable form|associates a rejected timeout'`
   选择受影响旅程；全量门禁由 B 执行。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 两页签、详情、分页和开卡已通过；可编辑复制入口已验证；行内测试新交互、启停、删除待交付。 |
| 2 新建／编辑／复制 | 复制显式保存已修好；新建和编辑字段内按 Enter 仍会发布。校验、换版与读回已有通过记录。 |
| 3 启停／删除与配置提交反馈 | 三卡明确按保存时的等待焦点、反馈及一次写入已复验；行内启停／删除待交付。 |
| 4 两种签名测试 | 新建／编辑保留独立测试；两种测试的确认、分类和恢复重做待交付。 |
| 5 查看投递与安全恢复 | 65.1 只读详情已通过；恢复确认、并发状态和丢回执处理待交付。 |
| 6 退出、登录与稿外状态 | 真实 401 续转、退出、字段修正和减动效已有通过记录；明确保存后的焦点正常，新建和编辑仍有键盘误提交。 |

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
