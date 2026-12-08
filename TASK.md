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

## Developer 等待态返工交接 — READY FOR B REVIEW

- 从干净的 `main@8f9a07e198513fa3a4c6546a49017757a442462b` 开始，源码候选
  `5c3edaa0cdc4fb1c487275bccbda1d9ec8c3cb55`；Task Base、High／T4 不变。
- 新建、编辑、复制保存中保留紫底白字和已有键盘焦点，沿用提交锁、0.5／2／8 秒节奏和 Active 读回。
  无效输入仍禁用保存；发布协议、权限和回执未改。两条旧浏览器用例改查现有字段、折叠设置、
  底栏签名测试、实际滚动和键盘取消回焦，保留两页签、两主题和零写断言。
- `npm run build`、Web 类型、改动文件 ESLint／Prettier、治理与差异检查通过。
  真实 Python／SQLite 生产浏览器定向 **12/12**：两主题 390×520 的三卡静默及转圈帧、
  连续按键仍各只提交一次、退场读回，并覆盖减动效、无效输入、拒绝修正、对象移除和 8 秒超时。
  `npm run test:e2e -- tests/e2e/notifications.spec.ts` **11/11**。首轮发现滚动提示尚未收起及
  Vitest 仍要求原生禁用；更新对应断言后整份通知浏览器回归和该 Vitest 用例复验通过。
- 截图、命令、日志、构建摘要和计时见
  `.git/validation-evidence/5c3edaa0cdc4fb1c487275bccbda1d9ec8c3cb55/task65.2-developer/`。
  受 30% 时间上限，本轮真实浏览器仅跑直接受影响用例，未重跑全部 Task／关联用例；
  独立视觉、完整 T4 回归与打包门禁交 B。

## Developer 格式返工交接 — READY FOR B REVIEW

- 本轮从干净的 `main@7c9100744dcda78b25c6560ee358c0df1bc97670` 开始，源码候选为
  `58631d56f47a5a46f0502719f0b1e8fde7080ec6`。只用 Ruff 0.16.10 格式化 B 指出的两个 Python 文件；
  与起点相比，两文件 AST 一致，未改动校验、回执、错误文案、表单或测试。Task Base、High／T4 不变。
- 治理预检、`.venv/bin/ruff format --check .`（363 文件）、`.venv/bin/ruff check .` 和
  `git diff --check` 均通过；`.venv/bin/python -m unittest discover -s tests -p test_v2_notification_operations.py`
  通过 37/37。受影响检查合计 1.333 秒，占截至检查结束耗时的 3.68%。
- 证据见 `.git/validation-evidence/58631d56f47a5a46f0502719f0b1e8fde7080ec6/task65.2-developer/`。
  本轮未重跑浏览器；全量 T4 回归、固定稿终验和 Docker 运行安全门禁交 B 在新候选上复核。

## B 独立复核 — FIX REQUIRED

- 完整评审区间 `208df992d6a939cd8f9aa6da174130508de74b85..6393f465db64306c2af83d230f40d97ace751835`；
  起始 `main` 干净，源码候选 `58631d56f47a5a46f0502719f0b1e8fde7080ec6`，其后只改交接文档。
  上轮决定和本地无效输入回归见 `7c910074:TASK.md`。
- **上轮格式阻塞已解决。** 全库 Ruff 格式（363 个文件）和 lint、治理、差异、Web 类型／lint／格式、生产构建、
  wheel 安装、Docker 运行安全和重启冒烟通过。生产 Chromium／Python API／临时 SQLite 的 Task 与关联回归 **43/43**。
- **AC-01：三张表单等待保存时失去主操作样式和键盘焦点。** 管理员从侧栏「通知」新建定义，随后编辑、复制；
  在 390×520 两主题下，分别把焦点移到「保存」并按 Enter，让真实保存回执晚约 1.2 秒到达。
  六次都只写一次并收卡读回，但保存按钮立即变成普通禁用灰色、焦点离开，之后「正在保存」仍是灰色。
  固定稿从点击到退场一直保持紫底白字并保留键盘焦点，前半秒只保留「保存」，之后显示转圈与「正在保存」；
  等待中同样不能再次提交。产品将提交中与普通不可保存都用原生 `disabled` 表达，套用了同一套禁用样式。
- **默认浏览器回归有两个本 Task 的过时断言。** 在 1440 和 390 宽从「通知」切到投递记录、切回后打开新建，
  两条用例仍查找旧「基本设置／签名测试」标题，在走到滚动和关闭零写验证之前就失败。固定稿已将签名测试放在底栏，
  不应把旧标题加回产品。这是测试未更新，不是新增产品故障。
- 证据：`.git/validation-evidence/58631d56f47a5a46f0502719f0b1e8fde7080ec6/b-task65.2-final/`。
  `paired-wait.json`、两主题三卡对照截图、`reference-index.json`、`real-browser.log`、`fake-browser.log`、
  `gates.txt`。确认阻塞后中止剩余全量回归：默认浏览器 219 条通过、2 条失败、1 条被中止、125 条未运行；
  Python 与 Vitest 无全量结论。Python 中止前有未归因失败标记；单独运行同一 Worker 启动旅程在候选和 Base 均通过。

### 返工开发指导（同一 Task）

1. **把等待和不可保存分开。** 三张通知表单提交后，主按钮像固定稿一样保留主操作配色和已在按钮上的键盘焦点；
   前 0.5 秒保留「保存」，后续转圈仍留至少 2 秒。沿用现有提交锁：请求结算前不能再保存、发签名测试、改输入或退出。无效输入仍按上轮要求禁用保存。只改通知表单等待态，不改发布协议、权限、回执或其他页面。
2. **验收整段等待。** 复用真实登录、生产资产和 SQLite 回归：从通知清单键盘提交新建、编辑、复制；
   两主题窄窗对照固定稿的静默和转圈帧、按钮可读性、焦点、一次写入、退场并读回。保留现有 0.5／2／8 秒、
   失败修正和减动效断言。实际按钮可用性按行为验证，不要求必须是 HTML `disabled`。
3. **更新两条旧浏览器用例。** 在 `web/tests/e2e/notifications.spec.ts` 按现有表单检查可见字段、
   折叠的「超时与重试」、底栏「发送签名测试」、滚动时可达的取消动作和回焦，保留两页签、
   两主题和零写断言。需要验证滚动时，先展开真实的高级设置；不要补回稿外标题或删掉原旅程。
   Developer 运行下方现有的真实浏览器命令及 `npm run test:e2e -- tests/e2e/notifications.spec.ts`；全量门禁仍由 B 完成。

### Slice 65 六项复盘

| Outcome | 当前结果 |
|---|---|
| 1 清单、详情与开卡 | 65.1 两页签、详情、分页和开卡已通过；复制入口已接通；行内测试新交互、启停、删除待交付。 |
| 2 新建／编辑／复制 | 三卡校验、发布、换版和真实读回已复验；等待主操作样式和焦点阻塞 AC-01。 |
| 3 启停／删除与配置提交反馈 | 三卡写入、退场、短提示、回执、零写拒绝和回滚已有通过记录；等待态未按稿，行内启停／删除待交付。 |
| 4 两种签名测试 | 新建／编辑的独立测试仍可用；两种测试的确认、分类、超时和恢复重做待交付。 |
| 5 查看投递与安全恢复 | 65.1 只读详情已通过；恢复确认、并发状态和丢回执处理待交付。 |
| 6 退出、登录与稿外状态 | 真实 401 续转、退出、窄窗字段修正和减动效已复验；等待时键盘焦点阻塞。 |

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
