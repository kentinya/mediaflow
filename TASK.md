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

- 从干净的 `main@4817bf226e2b9a48588c7e016a904adfc1c31acb` 返工；源码候选
  `62bd1ac38ada9b950ccbc6c7e0451cc2b6b1a6c3`，原 Task Base 不变。
- 新建、编辑、复制的保存遇到 401 后，同账号正式登录返回原卡，沿用卡内保存核对反馈。
  键盘核对成功显示右上短提示，保存可用时聚焦保存；同名时聚焦标识符并保留字段错误；
  复制源已变时保留输入和禁用状态，说明需关闭后重开。核对只读，重存由用户再次明确发起。
- 生产 Chromium／Python API／临时 SQLite 首批定向回归 16/18。新建、编辑核对按钮撤下后，
  底栏少一行、正文视口变高，原末端偏移超出新上限。最终断言同时检查正文高度不变、偏移仅受新上限约束，
  且重试字段仍在视野内；同一构建重跑 5 条真实 401 旅程，5/5。换版重存、同名修正、退场及连开卡保留回归。
- Vitest 115/115；Python 通知 37/37、配置对象 70/70、Storage 兼容 5/5。
  治理、差异、Web 类型、变更文件 ESLint／Prettier、生产构建通过。两批验证墙钟合计 57 秒。
- 命令、日志、截图和构建摘要见 `.git/validation-evidence/62bd1ac38ada9b950ccbc6c7e0451cc2b6b1a6c3/task65.2-developer/`。
  构建仍有包体积提示；全量 T4、独立视觉终验和打包待 B。

## B 上轮独立复核 — FIX REQUIRED

- 完整复核 `208df992d6a939cd8f9aa6da174130508de74b85..8c35fa70`；`main` 开始干净。
  源码候选 `85ffbd71fd97236bff59939adccba21f96d185b1`，之后只改了交接文档。
  上轮决定见 `dbefdbbd:TASK.md`，本轮 Developer 交接见 `8c35fa70:TASK.md`。
- **换版后的核对成功已通过。** 生产 Web／Python API／临时 SQLite 的双会话及源变化 6/6；
  三表单收到换版拒绝后，核对成功的短提示、保存回焦、同名修正、零写核对及显式重存均通过。
  两主题三视口保存矩阵 6/6；比对固定稿的窄窗核对成功和表单截图。
- **正式重新登录后的同一个核对动作没有接上（AC-01/02，Outcome 6）。** 390×520，
  管理员在「通知」编辑重试次数，保存遇到真实 401；用同一账号正式登录，回到编辑卡，滚到重试字段核对保留输入，
  按 Enter 执行「核对当前配置」。核对已成功且零写；结果仍在滚动区外，焦点落到页面。再按 Tab 跳到
  「关闭通知卡片」，不是继续保存；手动选「保存」才发一次写请求并成功。复现确认 `ad880c4f` 的可见提示和焦点
  只接到了出现换版拒绝的分支，登录返回后的同一个核对动作仍使用旧横幅。
- B 的 Python 通知 37/37、配置对象 70/70、Storage 兼容 5/5；治理、完整差异空白检查、生产构建、
  全仓 Web 类型／lint／格式、Python Ruff／编译／依赖检查通过（构建仍有包体积提示）。
  真实浏览器 12 条通过、正式登录续转额外 1 条失败。三批验证墙钟合计 69 秒（并行不重复计）。
  命令、截图和回包、焦点证据：`.git/validation-evidence/85ffbd71fd97236bff59939adccba21f96d185b1/b-task65.2-review/`。
  已证实阻塞，未执行全量 T4、剩余逐态视觉终验和打包门禁。

### 返工开发指导（同一 Task）

1. 让同一管理员在正式登录续转后，明确执行「核对当前配置」时走三表单现有的保存核对反馈。成功显示可见的
   「已核对当前配置」，保留输入和滚动；保存合法时焦点交给「保存」，标识符冲突时交给该字段。核对未通过
   就留在卡内显示真实原因和下一步。用现有反馈组件，不改登录入口、核对或写入规则，不触发重发。
2. 扩展三表单现有的真实 401 浏览器用例：填写并滚到重试字段 → 保存遇到 401 → 同账号正式登录 → 在原卡核对
   保留输入 → 按 Enter 核对当前配置 → 看见结果、焦点到下一操作 → 显式保存一次。核对期间只读；断言提示
   在当前视野内，而非仅在 DOM 中。保留已通过的换版重存、同名修正和连开卡回归，不新增过程工具。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 两个页签、详情、分页与开卡已通过，复制入口已接通；行内发送测试／启停／删除待交付。 |
| 2 新建／编辑／复制 | 三卡换版后的可见拒绝、核对成功与显式重存通过；正式登录返回后的核对反馈待修。 |
| 3 启停／删除与配置提交反馈 | 本轮三卡两主题三视口保存、等待、退场和开下一张卡通过；行内启停／删除待交付。 |
| 4 两种签名测试 | 表单入口已移到底栏；两种测试的确认、结果分类、超时及恢复待交付。 |
| 5 查看投递与安全恢复 | 65.1 只读详情已通过；恢复确认、并发状态和丢回执处理待交付。 |
| 6 退出、登录与稿外状态 | 实测真实 401 正式登录、保留输入、显式重存和不重发；核对成功后的可见反馈与键盘接续仍阻塞。 |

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
