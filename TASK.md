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

用户已授权激活。Developer 按本 Task 实施，完成受影响测试后交 B 独立评审。
Task Base 不变；激活前 `main` 的 HEAD 为 `370b932972041adb2d874d19b0f02199a9efe4c2`，
当时工作区与暂存区干净，规划和激活提交仅变更了 `TASK.md`。

## Developer 返工交接 — READY FOR B REVIEW

- 从干净的 `main@dbefdbbd8f743904b2b114d597fd754d2df7515e` 返工；源码候选
  `85ffbd71fd97236bff59939adccba21f96d185b1`，原 Task Base 不变。
- 三张 Webhook 表单核对成功后撤下保存拒绝提示，右上显示「已核对当前配置」。保存可用时回焦保存，
  保留输入和滚动；新建和复制同名时保留字段提示、禁用保存并聚焦标识符。核对只读，重存由用户明确发起并使用原核对规则。
- 生产 Chromium／Python API／临时 SQLite 定向回归 16/16：正式双会话覆盖三表单换版后核对并重存、
  新建与复制同名、原定义或复制源变化、签名测试换版、401 续转、退场和开下一张卡。
  最终候选修正精确查 ID 的读错误类型后，重建并复跑双会话换版 5/5。核对零写，重存仅写一次且使用核对过的版本。
- Vitest 115/115；Python 通知 37/37、配置对象 70/70、Storage 兼容 5/5。最终类型检查、变更文件
  ESLint／Prettier、生产构建、治理及差异检查通过。初始导入和类型错误已修，原始日志保留。验证墙钟合计 82 秒（重叠不重复计）。
- 命令、日志、截图和构建摘要在 `.git/validation-evidence/85ffbd71fd97236bff59939adccba21f96d185b1/task65.2-developer/`。
  构建仍有包体积提示；全量 T4、独立视觉终验和打包待 B。

## B 上轮独立复核 — FIX REQUIRED

- 完整复核 `208df992d6a939cd8f9aa6da174130508de74b85..dde1728d`，`main` 开始干净；
  源码候选 `7478f22b9bf8c574083bf46f98a62c1dea79ebfd`，之后只改了交接文档。
  上轮决定见 `7381ec50:TASK.md`，本轮 Developer 交接见 `dde1728d:TASK.md`。
- **上轮的拒绝提示已修复。** 生产 Web／Python API／临时 SQLite 的定向测试 5/5：真实换版拒绝在滚动后的
  卡内可见，核对按钮和未保存输入保留；关闭提示回焦核对按钮。覆盖三种表单、两主题及减动效矮窗。
- **核对通过后看不到结果，键盘焦点也丢失（AC-01）。** 390×520，管理员从「通知」打开已有 Webhook，
  滚到「超时与重试」改最大尝试次数；另一正式会话新建另一条定义。原会话点「保存」被拒后，用 Enter 点
  「核对当前配置」。原定义未变，核对零写，保存重新可用；但「已核对当前配置」在当前视野之外，
  焦点落到页面而非卡内。固定稿在右上显示短提示，并把焦点交给「保存」，重试字段仍可见。
  手动再点保存实测只发一条请求，带核对过的版本及保留的输入，发布成功。
  `011c0ab4` 将核对成功写入滚动正文的草稿提示，未交接焦点；本轮修到拒绝提示，未修核对成功的后半程。
- 治理、完整差异空白检查、生产构建通过（仍有包体积提示）。5 条定向通过，完整用户旅程的稿面对照连续
  2 次失败在提示可见与焦点断言；浏览器合计 25 秒。命令、日志、对照截图及读写记录在
  `.git/validation-evidence/7478f22b9bf8c574083bf46f98a62c1dea79ebfd/b-task65.2-review/`。
  已证实阻塞，未跑全量 T4、剩余逐态视觉终验和打包门禁。

### 返工开发指导（同一 Task）

1. 把三种表单的保存换版恢复走完：核对成功后撤下拒绝提示，按固定稿在卡打开时给出可见的「已核对当前配置」
   短提示，不插到滚动表单顶部。保留滚动位置和输入；「保存」可用时焦点转给它，由用户再明确提交。
   若新建或复制的标识符仍冲突，保留字段提示与禁用状态，让焦点到可修正的标识符。保留核对失败或原定义已变时
   已有的反馈与下一步。不改发布、基线比较或签名测试。
2. 在现有真实会话测试中补足「编辑 → 滚到重试字段 → 另一会话发布无关定义 → 保存被拒 → 键盘核对 →
   短提示可见且焦点到保存 → 显式保存一次 → 清单显示结果」。验证核对零写、输入和滚动不变、下一次写入使用
   已核对版本；同样核对新建与复制的可重存路径和标识符冲突。保留当前已通过的拒绝可见、原定义变更后重开、
   保存退场和开下一卡验证。不新增过程工具。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 已通过两个页签、详情、分页与开卡；复制入口已接通，连开卡不遮挡。行内发送测试／启停／删除待交付。 |
| 2 新建／编辑／复制 | 三卡换版拒绝已可见；编辑核对成功后的提示和焦点未通过。原定义未变时零写核对、显式重存及发布已实测。 |
| 3 启停／删除与配置提交反馈 | 三卡保存等待、退场、短提示及拒绝已验证；换版核对的成功提示待修。行内启停／删除未交付。 |
| 4 两种签名测试 | 表单入口已移到底栏；两种测试的确认、结果分类、超时及恢复待交付。 |
| 5 查看投递与安全恢复 | 65.1 已通过只读详情；恢复确认、并发状态与丢回执处理待交付。 |
| 6 退出、登录与稿外状态 | 三卡正式登录续转、矮窗减动效和连开回焦已有通过记录；本轮通过拒绝提示关闭后的回焦，核对成功后的键盘焦点待修。 |

下一步：Developer 修复同一 Task，原 Base、High／T4 不变，不开下一 Task。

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
