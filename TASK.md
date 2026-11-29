# Task PATCH-20261129-4 — 表单取消时独立确认放弃修改

用户已授权激活本独立修复。Developer 按本 Task 实施并完成受影响检查，提交候选后交 B 独立复核。
[独立小修流程](docs/development-workflow.md#31-independent-minor-bugs)

```text
Task ID: PATCH-20261129-4
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: 111b79a408d9a516e3561590e00f259920cc9a7c
Difficulty: High
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

激活前 `main` 与 `origin/main` 同指上述 Base，工作区仅有本 Task 草案，暂存区干净，治理检查通过。
上一独立任务的验收记录见 `87b0091b:TASK.md`。

### 目标与现有行为

用户修改弹卡后请求关闭。原卡退出后弹出独立确认卡，背景保持在原清单或目录。默认聚焦「继续编辑」，
返回同一表单、步骤、草稿和编辑位置。「放弃并关闭」只丢弃本次未提交的输入，再次打开按正常入口读取原有已保存值。
无改动时直接关闭。使用现有表单和紧凑确认卡样式，以本地离线稿
`MediaFlow-表单取消确认-真实弹卡离线稿-v4.html` 的 53 个场景为评审参考。
该文件的 SHA-256 为 `0784018ff740701e046d98ca6adda5fde05e685a3d84d927c4d49327d2f9727f`，
下表定义实施入口及覆盖边界。

在隔离 Base 上用构建产物和项目本地测试 API 复现。改动后点击「取消」，新建自动化和添加识别类型
在原卡内出现提示，原卡仍可见。添加存储、添加资源库和媒体库新建文件夹则直接关闭，未提供保留草稿的选择。
代码核对发现四处独立的卡内提示或接线（自动化、规则、Webhook、逐文件修正），其他表单的合法关闭路径
直接交给退出动画或页面关闭回调。共用弹卡已有动效、背景锁定及键盘能力。
[共享弹卡](web/src/shared/ui/modal-card.tsx) · [自动化退出](web/src/features/operations/automation-card-shell.tsx) ·
[规则卡](web/src/features/rules/RulesObjectCard.tsx) · [Webhook 退出](web/src/features/operations/notification-card.tsx) ·
[逐文件修正](web/src/features/operations/ManualOrganizeDialog.tsx)

| 页面 | 入口和验证变体 | 实施接线位置 |
| --- | --- | --- |
| 自动化 | 新建、编辑。覆盖同一清单中的打开和已有的路由关闭入口 | [新建](web/src/features/operations/AutomationCreateDialog.tsx) · [编辑](web/src/features/operations/AutomationEditDialog.tsx) |
| 整理规则 | 识别类型、识别规则、类型策略、元数据策略、命名规则、分类规则、整理策略的添加、编辑、复制共 21 个入口。覆盖规则设置与测试区切换、同一条目的深链和原清单筛选 | [规则卡](web/src/features/rules/RulesObjectCard.tsx) |
| 存储管理 | 添加、编辑各步骤及「更多 → 复制」。连接字段涵盖本地、SMB、OpenList、AWS S3、Cloudflare R2、S3 兼容，复验从只读检查返回后继续同一草稿 | [向导](web/src/features/storage/StorageEditDrawer.tsx) · [复制](web/src/features/storage/StorageManagementPage.tsx) |
| 文件和媒体库 | 两页各自的添加库、编辑库和存储位置步骤。各自的新建文件夹、新建文本文件、重命名、文本编辑、复制到、移动到。包含菜单与可用的批量入口，以及创建文本成功后进入同一文本编辑器 | [文件](web/src/features/library/StorageFilesPage.tsx) · [媒体库](web/src/features/library/MediaLibraryFilesPage.tsx) · [文件表单](web/src/features/library/FileCommandDialogs.tsx) · [传输](web/src/features/library/TransferDialog.tsx) |
| 通知 | 新建、编辑 Webhook。覆盖变更字段与进行中的签名测试或保存反馈 | [Webhook 编辑](web/src/features/operations/NotificationEditorPage.tsx) |
| 整理弹卡 | 原文件的逐项修正草稿，含从文件进入和任务中心「继续整理」复用的同一张卡。保持文件身份及已保存的决定 | [整理弹卡](web/src/features/operations/ManualOrganizeDialog.tsx) · [任务中心入口](web/src/features/operations/OrganizeContinuationCard.tsx) |

依据 `REQ-WEB-003–005`、`REQ-NOTIFY-001`、`V2-FILES-003`、`V2-MEDIALIB-002/003`、
`V2-UX-007/008/011/013`、`V2-RULES-010/011`、`V2-OPS-018–020`。相关 Slice 是已验收的参照。
[需求](docs/requirements.md) · [V2 需求](docs/v2-requirements.md) ·
[产品旅程](docs/product-experience.md#common-file-maintenance) · [规则架构](docs/architecture.md#current--organizing-rules-dialogs-and-readability-slice54-pass--closed)

### 实施步骤

1. 复用现有弹卡、退出动效和焦点管理。实现由原表单拥有草稿的两段切换，原卡退出且从可见和可访问层移除后，
   由同一层控制显示独立确认卡。选择继续时反向切换。切换期间背景保持滚动锁定，重复操作只产生一次决定，
   支持 reduced-motion 和卸载清理。共用逻辑只接收退出意图和回调，表单的业务状态与路由仍由各入口掌管。
2. 在已有脏状态的四类入口替换卡内提示。对存储、库配置和文件维护表单，以权威初始值或当前已保存值
   对比用户可编辑内容。传输覆盖目标库、目标目录和冲突方案。等待回填、字段格式化、仅浏览步骤或区块、
   后台刷新等不算用户修改。用户把值改回基线时按无改动处理。按具体表单选择一句说明，准确说明放弃的是哪份草稿。
3. 将实际可用的「取消／关闭」、右上角关闭、Escape、已支持的遮罩关闭和已有的路由拦截接到同一退出决定。
   确认卡的关闭或 Escape 按「继续编辑」处理。拦截导航后，继续编辑撤销该次导航，放弃才放行原意图一次。
   恢复原对象、步骤、栏目、滚动、编辑焦点和适用的文本光标或选区。最终关闭把焦点交还原入口或已有的后备焦点。
4. 让在途提交和已有只读核对优先于草稿决定。提交失败且已知未写入时可保留并继续修改。
   发布或文件命令结果未知时，保留准确的原请求身份和原有核对入口。已受理传输的「取消任务」
   继续是单独的显式业务命令。整理草稿只丢弃未提交决定，已保存选择、任务 pin、已受理工作和结果继续原有流程。

### 验收

- [ ] 按入口表逐项验证。无改动、加载回填后未编辑、改回基线均直接关闭。有改动时两张卡依次交接，
  连续观察中间帧，验证原表单顶部没有提示、两张卡没有同时可见或同时接受键盘输入，也没有焦点短暂跳到背景。
- [ ] 「继续编辑」保留输入、非法但可修正的输入、草稿验证反馈和合法滚动位置。步进验收覆盖存储连接/高级设置、
  两种库的存储位置、Rules 分类内部规则、两页文件传输的目标与冲突选择、长文本选区以及整理的两个独立文件草稿。
  「放弃并关闭」之后从实际入口重开，核对原值且不同条目的草稿不会互相串用。
- [ ] 核对已有取消入口、键盘 Tab 和 Shift+Tab、Escape、已有遮罩关闭、路由 Back/Forward、深链及入口消失后的焦点。
  在确认时重复触发关闭/后退，只允许一个决定。继续编辑回到原地址，放弃放行被保留的合法导航一次。
  桌面、390px 窄屏和矮视口覆盖两种主题、长内容、正常动画与 reduced-motion。
- [ ] 捕获请求并核对状态。打开、继续、放弃不提交保存、文件命令、签名测试或任务取消。
  模拟在途请求、明确拒绝、失效的 Active 或源文件证据、回包未知及确认期间迟到的读取结果。
  核对旧保护、可修正输入、精确核对及无自动重发，复验既有成功保存、正常传输和整理交接。

### 测试与交接

**Developer** 在现有套件中增加分参数的入口检查和独立卡片交接测试，先固定基线差异，再执行新增与直接受影响检查。
从 `web/` 执行以下命令。对实际改动的测试、TSX、样式补跑对应文件的 ESLint 和 Prettier 检查。

```sh
npm run typecheck
npm run test -- run src/shared/ui/modal-card.test.tsx src/features/rules/RulesWorkspacePage.test.tsx src/features/storage/StorageManagementPage.test.tsx
npm run test -- run src/features/library/StorageFilesPage.test.tsx src/features/library/MediaLibraryFilesPage.test.tsx src/features/operations/AutomationCreateDialog.test.tsx src/features/operations/AutomationLifecyclePage.test.tsx src/features/operations/NotificationRouter.test.tsx src/features/operations/ManualOrganizeDialog.test.tsx
npm run build
npm run test:e2e -- tests/e2e/automation.spec.ts tests/e2e/rules-identity.spec.ts tests/e2e/storage-management.spec.ts tests/e2e/library-files.spec.ts tests/e2e/medialib-commands.spec.ts tests/e2e/medialib-transfers.spec.ts tests/e2e/notifications.spec.ts tests/e2e/manual-organize.spec.ts -g '放弃未保存'
```

上面的浏览器命令用 `放弃未保存` 举例筛选新增用例，交接时记录实际筛选表达式及命中用例，验证真实入口和请求计数。
交接前从仓库根执行
`python3 scripts/check_governance.py` 与 `git diff --check`，记录实际命令和结果、候选 SHA 及剩余风险，
随后交 B 独立复核。

**B** 对 Base 到候选 SHA 核对全部入口，独立复现原卡内提示与直接丢弃两类基线故障。
共享弹卡退出和键盘路径影响多个已有页面，因此 B 运行完整 Web 检查、Node 浏览器回归及以下原生链路，
并保存关键中间帧、桌面/窄屏截图和请求证据。原生链路使用生产前端构建、临时 SQLite 和测试存储，
以下命令在 `web/` 串行执行，避免共用端口和 trace 清理。
[测试分工和全量命令](docs/development-workflow.md#6-test-levels)

```sh
npm run typecheck && npm run lint && npm run format:check
npm run test -- run
npm run build
npm run test:e2e
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-create-dialog.python.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts tests/e2e/manual-organize-dialog.python.spec.ts --workers=1
npm run test:e2e -- --config=playwright.direct-files.python.config.ts tests/e2e/direct-files.python.spec.ts --workers=1
```

### 范围边界

本 Task 限于 Web 表单退出及其测试。系统设置页内编辑、任务中心内嵌修正、只读详情、删除确认、进行中工作
和结果核对继续使用各自的退出规则。沿用现有表单字段、路由、保存与核对契约、服务端权限、审计和持久化。
已有整页刷新/关闭标签页的原生保护继续由既有规则处理，独立确认卡用于应用内退出。

### 首轮 B 复核 · FIX REQUIRED · 2026-11-29

复核范围为 `111b79a408d9a516e3561590e00f259920cc9a7c..5eda223fdc85b7f398af19e77d80a567bf3f9b6f`。
以下修正归入本 Task。

1. **P1 两次交接期间的键盘焦点。** 用默认动画打开「添加识别类型」或媒体库「新建文件夹」，填入名称后点「取消」，
   在确认卡出现前按 Tab，焦点会进入背景的「跳到主要内容」。点击「继续编辑」后在原卡返回前按 Tab，
   在添加存储、新建文件夹和新建 Webhook 也复现。让同一次弹卡交接持续拥有背景隔离和键盘焦点，
   直到接收卡就绪或最终退出。在实际入口为两个方向补正常动画的逐帧和 Tab／Shift+Tab 检查。
   [交接状态](web/src/shared/ui/form-exit.tsx#L250) · [背景隔离](web/src/shared/ui/modal-card.tsx#L274)
2. **P1 最终关闭后的焦点恢复。** 添加存储、添加识别类型、媒体库新建文件夹、新建 Webhook 的无改动关闭都能回到打开按钮，
   改动后选择放弃，焦点却停在页面 `body`。在原入口或该页面既有的后备控件上完成一次焦点恢复，
   补仍在页面的原入口和入口已消失两种浏览器回归。
   [焦点恢复](web/src/shared/ui/modal-card.tsx#L290)
3. **P1 改回基线仍被当成草稿。** 添加识别类型和新建自动化任务中，在初始为空的名称输入内容再删空，
   点击「取消」仍会弹出确认。按已加载或已保存的可编辑值判定是否有改动。覆盖规则添加、编辑、复制和自动化新建、编辑，
   核对等值关闭和仍有实质改动时的交接。保留未确认发布和草稿恢复的现有保护。
   [规则编辑](web/src/features/rules/RulesObjectCard.tsx#L670) · [自动化编辑](web/src/features/operations/AutomationCreateDialog.tsx#L365)
4. **弹卡操作文案。** 新建自动化仍显示「继续填写／放弃修改」，新建 Webhook 用普通「关闭」进入确认后显示「放弃并离开」。
   普通应用内关闭按离线稿显示「继续编辑／放弃并关闭」，让需要放行的路由动作沿用准确的导航语义。
   同时核对自动化编辑和 Webhook 编辑的共用配置。
   [自动化确认](web/src/features/operations/AutomationCreateDialog.tsx#L983) · [Webhook 确认](web/src/features/operations/notification-card.tsx#L202)

候选已通过治理、差异空白、前端类型、Lint、格式和生产构建检查。完整 Web 单测退出码为 0，114 个文件、1784 个测试通过，
日志保留了 jsdom 相关输出。独立 Chromium 复现在生产构建和本地测试 API 上执行，
也确认了被检查入口的原卡退出、默认聚焦继续动作、恢复草稿与文本选区，以及放弃后重开读取原值。
记录位于本地 `.git/validation-evidence/5eda223f/b-review/`。完整 Node 浏览器回归和 Python 原生链路等候修正候选。

### 第二轮 B 复核 · FIX REQUIRED · 2026-11-29

复核候选为 `3a2316c12982e8f815c0b662ca009747a35d50e0`，沿用 Task Base。六个复测入口的两段交接
期间焦点留在弹卡，放弃后恢复入口焦点。继续编辑保留草稿与选区。规则和自动化的新建表单改回原值可直接关闭，
自动化与 Webhook 的普通关闭文案符合离线稿。

**P1 确认期间再次使用浏览器历史会改变第一次后退的目的地。** 从存储管理进入自动化列表，再打开新建自动化任务。
修改名称，按浏览器后退，等确认卡出现，再按一次后退。此时点击「放弃并离开」会跳到存储管理，第一次后退的目的地
是自动化列表。第二次改按前进时，放弃后表单关闭，但地址停在新建路由。单次后退后放弃及重复后退后继续编辑均正常。
重复后退跳错页也在 Task Base 复现。当前接线只保留第一次的放行回调，浏览器的历史位置仍随下一次操作变化。
[自动化路由接线](web/src/features/operations/automation-card-shell.tsx#L173)

在这一轮确认中保留第一次导航的精确目标及清单上下文，处理后续后退或前进并清理其等待结果。
「继续编辑」回到原表单路由与草稿，「放弃并离开」一次到达首次目的地。为自动化补浏览器回归，
核对复用相同接线方式的规则和 Webhook。断言地址、实际页面、草稿和无写入，覆盖后退两次、后退后前进及两种决定。

治理、差异空白、类型、Lint、格式及生产构建通过。发现阻塞后结束了完整 Web 单测和 Node 浏览器套件，
Node 已报告通过 175 项，共 304 项。三组 Python 原生链路等候修正候选。本轮复现脚本和日志位于本地
`.git/validation-evidence/3a2316c1/b-review/`。

### 第三轮 B 复核 · FIX REQUIRED · 2026-11-29

复核范围为 `111b79a408d9a516e3561590e00f259920cc9a7c..51d9762aa611b737e8df66dc3093d719f93002a8`。
第二轮导航阻塞已解除。自动化、规则与 Webhook 在有真实前进记录的历史中通过 12 个组合，验证首次目的地、原路由和草稿、
浏览器历史位置及零写入。另有 43 个入口场景通过独立 Chromium 检查，涵盖存储、规则、库配置和文件维护。

1. **P1 窄屏确认卡被拉满高度。** 在 390 × 844 视口打开「添加存储」，修改后取消，原卡退出，确认卡高 836px，
   标题和按钮分别落在屏幕两端。390 × 520 视口在深浅主题的存储、规则和自动化入口均复现，确认卡高 512px。
   让独立确认卡在现有移动端断点保持 V4 的居中和内容高度。视口确实容不下时限制正文滚动范围，确保两个动作可达。
   为两种主题、390px 窄屏和矮视口加浏览器几何断言，验证确认卡按内容收紧、动作位于卡内、原表单在交接后隐藏，
   并复验继续编辑后的输入、焦点和选区。
   [确认卡样式](web/src/shared/ui/styles.css#L9305) · [移动端通用尺寸](web/src/shared/ui/styles.css#L9527)
2. **同步已受影响的浏览器断言。** 存储键盘用例在已修改根路径后仍要求第一次 Escape 把焦点交还「添加存储」。
   按实际流程断言确认卡默认焦点、再按 Escape 恢复到原步骤和选区、明确放弃后才回到入口并且无写入。
   自动化的遮罩用例在「继续编辑」后仅检查了仍在 DOM 中的原字段值，随即在交接期间点击坐标。
   等确认卡退出、原字段可见并恢复焦点后再点遮罩。后退打开确认时验证原表单隐藏，继续后再验证草稿和地址。
   [存储键盘用例](web/tests/e2e/storage-management.spec.ts#L1300) · [自动化各关闭入口](web/tests/e2e/automation-create-dialog.python.spec.ts#L595)

候选通过治理、差异空白、前端类型、Lint、格式和生产构建。完整 Web 单测通过 114 个文件、1791 项，
构建报告既有体积提示。完整 Node 浏览器回归为 307 通过、1 失败，失败项是上述存储键盘用例。
自动化 Python 原生链路为 12 通过、2 失败。除遮罩用例外，创建成功用例把登录夹具请求计入了业务写入，
同一失败已在 Task Base 独立复现。保留原始失败证据，后续在登录完成后记录请求并保持恰好一次业务写入、
没有其他业务写入的校验。两项原生失败均在隔离副本中按上述条件调整测试并通过原生复测。

文件维护 Python 原生链路 30 项全部通过。存储和整理 Python 原生链路为 37 通过、2 失败，两个失败都出现在
整理的共享夹具批次。跨页取消用例的源文件在进入时缺失，运行详情用例的准备请求被已有整理占用拦住。
Task Base 串行运行两项占用夹具的前置用例后复现相同两项失败。同一候选在新启动的夹具中按原断言复测，
两项均通过。完整串行门禁日志保留失败结果。后续由 B 跟进夹具隔离及门禁复跑。

日志和截图位于本地 `.git/validation-evidence/51d9762a/b-review/`。`390x844-light-Storage-confirm.png` 与
`v4-mobile-light-confirm.png` 是同视口对照，`review-automation-backdrop.log` 和 `review-storage-escape.log`
保存了修正等待条件及完整键盘路径的独立复测。`review-height-diagnostic.log` 在浏览器中临时解除通用高度后得到
390 × 844 浅色与 390 × 520 深色均为 201px 的居中卡片。隔离副本内的原生和键盘用例复测分别见
`e2e-automation-diagnostic.log` 和 `e2e-storage-keyboard-diagnostic.log`。
