# Task PATCH-20261202-2 — 自动化弹卡与任务列表稳定性

用户已授权激活本独立修复。Developer 按本 Task 实施并交 B 独立复核。

```text
Task ID: PATCH-20261202-2
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

T3：只改自动化任务列表与弹卡的 Web 呈现/返回交互，同时验证真实发布、读回和未知核对。若需改变
命令语义、权限、发布保证或请求互斥，先由 B 重评范围及测试级别。
规划前 `main` 工作区和暂存区干净；激活前仅有本 Task 草案，治理检查通过。
上一个独立修复的验收保留在 `b42edd6b:TASK.md`；不重开已验收 Task 或 Slice。
适用 V2-AUTO-001/002 及 [V2-AUTO-013–015](docs/v2-requirements.md#automation-forms-and-direct-run-once--current-slice49-pass--closed)、
V2-UX-004/013 和[当前旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)。

### 用户确认的范围调整（2026-12-03）

用户明确要求在本独立 Task 内直接移除「自动化 → 任务列表」的搜索、启用状态、来源库、排序整排及
「清除筛选」，不新建 Slice、不授予 A 权限。这是用户对 V2-AUTO-001 的 Web 任务列表控件要求的
明确调整，不改变 API 查询、任务定义、执行记录或其他页面。保留名称顺序、真实分页、表格数据列与原行操作。

- 此调整替代第三轮 B 记录中的筛选提示返修；历史复核和原 Base 不变，其他验收继续有效。
- 旧筛选／自选排序参数不参与清单读取；由不同查询生成的旧游标不传给 API。保留有效的无筛选游标，
  以及浏览位置、卡片入口、刷新和恢复。执行记录筛选照旧。
- 新建／复制仍只读回一次，不因列表以外的读回改写右上角提示。若清单实际有多页，仅在同一真实读回页上提示
  「本页未显示该任务，可翻页查看」；保留「编辑副本」和分页以外未决命令的核对入口。
- 更新直接受影响用例：整排控件消失、旧链接不隐藏真实行且不携带失效游标、创建单次读回、
  分页后不沿用上一页的提示、移除后的焦点、执行记录的原有筛选。

### 目标与现状

从「自动化 → 新建自动化任务／编辑／复制」填写并提交。等待时按钮文字、表单和阅读位置不变，
不显示进度文案或动画；正常成功时平滑关卡并沿用页面右上角提示。提交遇到确定失败、
并发冲突或结果待核对时，保留原卡和输入，在卡片页脚上方浮层弹消息，非正文内联提示。
呈现参考用户指定的《MediaFlow-存储保存反馈-离线设计稿.html》，不照搬存储业务逻辑。

用 Chromium 390×520、生产 Web 构建及独立真实 Python / SQLite 测试实例，分别暂停三条写请求：
新建插入「正在创建…」使名称框下移约 122px；编辑同时出现「发布结果待核对」及「保存暂不可用」，
名称框下移 291px、正文滚动区域缩到 16px；复制表单被「复制结果待核对」整块替换。
三条写请求各一次，放行后原成功提示和关闭均完成。截图和日志见本机
`.git/validation-evidence/patch-20261202-2-base/`。

### 实施与验收

1. 在三张卡区分**请求在途**和**结果待核对**的呈现。保留发送前的原命令持久化、提交拦截、
   权限及核对逻辑；不要将已保留的意图直接当成结果不明。编辑在途不能因待核对保护而提前显示
   「保存暂不可用」；真正的权限或读取失败仍须准确显示。
2. 在途保持同一表单、正文尺寸、滚动位置和页脚排版；主按钮保留原文字并暂不可重复触发，
   不加「创建中…／保存中…」、进度块或转圈。保留原离开保护；只有明确尝试离开且被拦截时，
   才提示原因。不禁止编辑卡提交后的继续输入，也不改变已提交的候选。
3. 正常成功的退场过程中不重新启用按钮、不插入卡内成功块、不切到空壳；原右上角提示、
   列表读回、上下文和返回焦点不变。编辑在途有新输入时仍留卡保留它。
4. 在真实入口按帧对比点击前、响应未返回及成功退场，验证按钮不换文字、不出现进度或待核对提示，
   正文节点、相对卡片的位置和滚动保持。覆盖快／慢响应、桌面／390×520、减少动态效果、键盘提交、
   三条写请求各一次；补验真正的未知、编辑继续输入和无效／拒绝／并发冲突分支。
5. 提交失败、冲突或结果待核对时，用同一张表单卡的消息浮层说明原因及下一步；不插入或替换正文，
   不新开弹卡，不挤动字段、正文滚动区或页脚。浮层可用键盘操作和关闭；关闭后仍是原表单、原输入和
   滚动位置。保留字段自身的校验提示。冲突提供重读入口；结果不明（含重开仍未决的命令）提供只读核对，
   关闭浮层不解除重复提交保护，也不丢失核对入口。

### 同一 Task 补充：弹卡样式与列表衔接

用户补充的六项问题归为两组：三张表单卡和两张确认卡协调呈现；操作前后任务列表稳定。
仍是同一自动化页的 Web 修复，沿用原 Base 和仍适用的返修要求。

| 项 | 当前行为 / 定位 | 实施与验收 |
|---|---|---|
| 1. 复制与编辑样式不一致 | 两者共用字段组件，但复制用 `mf-automation-create-body` 包字段，编辑用 `ScrollRegion`；内边距、滚动和取消按钮样式不同。 | 以编辑卡为基准统一字段对齐、内边距、单一正文滚动和固定页脚；取消键样式一致。保留复制专属标题和必要说明；副本仍预填、固定停用、不继承授权，复制不是普通编辑。 |
| 2. 状态列太挤 | 停用标签下有多行说明，挤压跟名称、资源库和操作并列的空间。 | 状态格只显示「启用」或「停用」，删去该格说明后重排列宽与对齐，优先给长名称、资源库、调度和操作留空间。窄屏在表格内横向滚动，不撑宽页面；保留其他列的信息和独立的失败／待核对入口。 |
| 3. 移除及运行一次卡过大 | 两卡沿用详情卡的固定高度；1440×900 下均为 620×792，摘要约 171px 高。 | 参考整理规则移除卡，正常状态按内容收高并收窄，不撑成表单卡；长名称、路径及引用／拒绝证据在正文内滚动，标题、操作可达。保留取消默认焦点、运行二次确认、上限/来源证据、移除引用与权限检查、未知核对。 |
| 4. 移除后点其他行回顶 | 在真实长列表下方移除后，仍在同一页，焦点落在搜索框；点击下方「运行一次」时，搜索失焦把未改变的搜索写成显式默认参数，页面从约 1312px 跳到 0，首次点击未开卡。 | 移除后优先将焦点恢复到附近存留的行操作，不因回焦滚动。仍有效页保留分页和浏览位置，邻行首次点击直接开正确卡；仅服务端确认该页失效才按现有规则回可读页，旧响应不覆盖已切换的视图。 |
| 5. 点保存／创建时卡片闪 | 基线三张卡有正文位移或替换；候选已分开在途与待核对，但新建和复制仍有上轮 B 复现的在途输入问题。 | 继续执行上节及 B 返修：按钮不换字、不转圈；原正文、滚动和退场稳定。新建／复制等待时不接受会丢掉的输入；编辑仍保留提交后输入。成功用页面右上角提示；失败、冲突或确实待核对时用表单卡片浮层消息。 |
| 6. 新建／复制成功后列表闪 | 真实浏览器记录到两入口各发起 2 次列表 GET，新行短暂加色和徽标后再撤掉；本次样本表格未卸载或整页回顶，不把所有闪动都归因于重挂载。 | 同一条件保留现有表格与滚动位置，合并重复的成功读回触发，服务端结果返回后按名称顺序就地更新，不临时清表或因成功标记改变行高列宽。普通成功只用右上角提示，不再以整行闪色和临时徽标反馈；当前页看不到新行不插入假行，按真实读回说明，复制保留精确的「编辑副本」入口。读取失败、401/403、分页失效仍准确提示。 |

B 基线取证：`.git/validation-evidence/patch-20261202-2-expanded/`（真实 Python／独立 SQLite／生产构建，未改用户测试站）。

### 验证计划

Developer：补充在途布局与问题浮层的回归，复用真实发布用例检验失败、回读、命令计数和焦点；
运行受影响用例和静态检查（从仓库根目录执行）：

```sh
npm --prefix web run test -- run src/features/operations/{AutomationCreateDialog,AutomationLifecyclePage,AutomationListCopy,AutomationListRemoval,AutomationListRunOnce,AutomationWorkspaceReadModel,AutomationSuccessToast}.test.tsx
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run format:check
npm --prefix web run build
npm --prefix web run test:e2e -- tests/e2e/automation-presentation.spec.ts
git diff --check
```

B：对准确候选复验门禁与在途/退场证据。用构建后的真实站点比较 1440px、390×520、两种主题及 reduced motion，
检查复制和编辑的字段与滚动、两张确认卡普通/长内容、长列表下方移除后连续操作（含默认 URL 与有效分页）、
快／慢读回的列表节点与滚动、新条目在本页／其他页。在新建、编辑和复制验证提交问题浮层的定位、关闭前后
的表单与页脚几何、草稿与滚动位置；验证冲突／失响应后只读核对及请求次数。原生专项：

```sh
npm --prefix web run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-{create-dialog,lifecycle,run-once}.python.spec.ts
```

不改后端、发布协议、权限、持久化、执行记录、其他页面或全局卡片样式；运行一次与移除只调整
自动化页卡片呈现和列表交接，不改提交/核对行为。不以延迟响应或关闭全局动画掩盖问题。

### Developer Handoff — READY FOR B REVIEW

```text
Status: READY FOR B REVIEW
Implementation: 85c59be6
Task Base: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
```

**改动。** `web/src/features/operations/AutomationCreateDialog.tsx`、
`AutomationEditDialog.tsx`、`AutomationCopyDialog.tsx` 区分「请求在途」与「结果待核对」：

- 提交前的原命令持久化保留不动，但只在响应对应结束后才把保留命令当成未知结果呈现。在途时卡片保持
  提交瞬间的同一表单、正文尺寸、滚动位置与页脚结构，主按钮保留原文字并 disabled，不插入进度块、
  不计时文案、无转圈。创建卡不再因提交插「正在创建…」（名称框曾下移约 122px）；编辑卡在途不再显示
  「发布结果待核对」或在途「保存暂不可用」（名称框曾下移 291px、正文滚动区缩到 16px）；复制卡在途
  不再被「复制结果待核对」整块替换。三卡的结果不明（0／5xx／malformed）仍只提供只读核对入口，不重发。
- 真正的权限/读取失败仍显示「保存暂不可用」：编辑卡把该横幅改为依据 Active 授权可读性（`authorityAvailable`），
  不再因保留命令而误报。
- 离开保护保持不变；只有真正尝试离开且被拦截时，创建卡才提示「已暂时阻止离开本页」。
- 正常成功退场不再插入卡内成功块，也不再重新启用主按钮：创建卡删除成功后的「已创建并启用。／
  创建成功，尚未启用。」卡内提示，持久真值仍交给列表右上角提示（`onCreated` 传入发布结果），
  清除未决命令仍然发生在成功响应里。编辑成功后键入的新输入仍留卡保留（原逻辑未改）。

**测试。** 新增/更新：

- Vitest：创作卡在途保持原文字与表单、无进度/待核对文案；编辑卡在途不出现两处误报横幅并保留后续输入；
  复制卡新增「在途保留表单」用例，覆盖在途单次 POST、结果未知后才出现只读核对入口。
- `web/tests/e2e/submission-presentation.ts`：真实入口帧采样。持有真实写请求的响应，比较提交前一帧与
  在途帧（同一字段节点、字段相对正文偏移、正文高度、正文滚动位置、页脚 top、主按钮文字与 disabled、
  无进度/待核对文案、注意力区无子节点），并用 rAF 逐帧记录成功退场（不插卡内成功块、按钮不重新启用、
  文字不变）。
- 真实 Python／SQLite + 生产构建：`automation-create-dialog.python.spec.ts` 的在途创建用例接上采样器；
  `automation-lifecycle.python.spec.ts` 在途编辑用例先滚动正文再采样，并新增真实在途 Copy 用例（单次
  POST、列表成功提示、无第二个副本）。

**实测。** 命令与结果见 `.git/validation-evidence/patch-20261202-2-dev/runs.md`；候选 diff 摘要
`candidate.diff`。

- 专项 Vitest 4 文件 47 例通过；直接相关自动化 4 文件 56 例通过。
- `typecheck`、`lint`、`format:check`、`build` 通过；`git diff --check` 干净；治理检查 PASS。
- `automation-presentation.spec.ts` 10 例通过。
- 真实 Python 自动化 `automation-{create-dialog,lifecycle}.python.spec.ts` 42 例通过。

**已知失败（先于本候选）。** `playwright.python.config.ts` 下的
`task-flow.python.spec.ts -g "a mixed file population"` 在 `publishRunOnceDefinition` 等
`创建成功，尚未启用` 标题时失败。用 stash 在本候选的 Task Base 上复现同样失败，故不是本候选引入；
本候选只删除了该标题所在的卡内成功块，B 复核时可按同一方式确认。

**未做。** 未改后端、发布协议、权限、持久化、运行一次、移除或其他卡片；未推送、未部署；未执行 B 的
T3 验收与真实站点复核。本交接不声明 PASS。

### B Review — FIX REQUIRED

```text
Reviewed: b42edd6ba11813e3c03c71e3949cbc728b0d25ee..0e9443e8d7dd2a129b7324d9ae8a6de02023bd74
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

**该候选的阻塞：新建和复制在等待期间仍接受表单修改，但成功关卡会丢弃这些修改。**
B 用 390×520 Chromium、生产 Web 和隔离的真实 Python/SQLite 实例持住写请求响应，复现了两种情况：
复制点击「保存」后还可用键盘改名，成功关卡时只保存最早提交的名称，后续输入消失；
新建点「创建任务」后还能启用开关，使主按钮变成「创建并启用」，实际却仍按原提交创建为停用。
两次都只有一个写请求，问题在 Web 卡片反馈和输入，不在发布链路。

1. 新建和复制在途及普通成功退场时，保持原表单、字段值、主按钮文字、位置和滚动，
   但不接受会被直接关卡丢弃的输入；同时阻止键盘和鼠标修改，不能只忽略状态更新。
   编辑卡继续允许输入并保留后续草稿。拒绝后恢复修改能力，未知结果仍只允许核对原命令。
2. 补真实页面回归：延迟复制响应时尝试改名、延迟新建响应时尝试切换启用；
   验证提交快照、按钮文字、表单布局与请求次数稳定，成功提示以真实读回为准。
   保留既有编辑继续输入、失败和未知路径的断言。

**B 验证：** 专项 Vitest 47 例、通用 Playwright 10 例、真实 Python 自动化 Playwright 42 例、
Web 类型／Lint／格式／生产构建及治理检查通过；额外的在途交互复现如上，仍阻塞验收。
B 的隔离复现、截图、命令和跑测日志：
`.git/validation-evidence/0e9443e8/b-review/`。不改 Slice、Roadmap 或 Progress。

### Developer Handoff — READY FOR B REVIEW（返修轮）

```text
Status: READY FOR B REVIEW
Task Base: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
Parent candidate of the fixes: 0e9443e8d7dd2a129b7324d9ae8a6de02023bd74
```

**改动。** `web/src/features/operations/`：

- **在途输入。** `AutomationDefinitionFormFields` 增加 `locked`：新建与复制从提交到结果返回（含成功退场）
  真正禁用名称、资源库、范围、频率、上限、启用开关及目录浏览，键盘与鼠标都不能改，不靠忽略状态更新；
  确定拒绝/冲突后解除。编辑卡不锁，继续保留提交后输入。未知结果仍只允许核对原命令。
- **消息浮层。** 新增 `automation-form-message.tsx`：零高度锚点 + 绝对定位在正文与页脚之间的浮层，
  取代新建/编辑/复制的正文内联失败、冲突、待核对提示；不改正文尺寸、字段位置、滚动与页脚。
  可键盘操作与关闭；待核对关闭后保留「查看待处理提示」，重复提交保护与核对入口都不丢。
  字段自身校验提示保留在字段旁。编辑卡的真实权限/读取失败仍显示「保存暂不可用」。
- **成功退场。** 保持按钮原文、不重新启用、不插卡内成功块，只用右上角提示。
- **复制与编辑一致。** 复制卡改为与编辑卡同一正文滚动、内边距与固定页脚，取消键同款；副本仍预填、
  固定停用、不继承授权。
- **状态列。** 只留「启用/停用」，删去格内长说明；窄屏仍在表格内横向滚动。
- **移除/运行一次卡。** `ModalCardShell` 暴露 `bodyClassName`；两卡按内容收高收窄，长内容在正文内滚动；
  取消默认焦点、运行二次确认、上限/来源证据、引用与权限检查、未知核对都保留。
- **列表读回。** 成功路径合并为一次读回（invalidate 不触发隐藏读取 + 显式 refetch）；普通成功不再加行底色
  和临时徽标；筛选/分页看不到新行时不插假行，由真实读回在提示中说明；复制成功推进 Active，下一张复制卡
  重新读取候选与授权后组合 fence。
- **移除交接。** 未改动筛选值失焦不再导航；移除后焦点回到渲染出的相邻行操作，不落搜索框；仍有效页保留
  筛选、排序、分页与滚动，旧响应不覆盖已切换视图。

**测试。**

- 专项 Vitest 7 文件 96 例通过；`src/features/operations` 全量 524 例通过。
- `typecheck`、`lint`、`format:check`、`build`、`git diff --check`、治理检查通过。
- `automation-presentation.spec.ts` 10 例、`automation.spec.ts` 10 例通过。
- 真实 Python/SQLite + 生产构建：`automation-{create-dialog,lifecycle,run-once}.python.spec.ts` 50 例通过。
- 真实站点探针（独立实例、真实入口，仅持响应或固定失败响应）：复制/编辑几何一致；在途正文与字段偏移不变、
  名称与上限禁用、迟到输入不生效、按钮仍为「保存」、无浮层、恰好 1 次列表读回且新行无徽标；
  390×520 拒绝对话浮层在视口内、位于页脚之上、未改正文高度，关闭后同一滚动节点与输入、页脚位置不变；
  移除 520×360、运行一次 520×428 且取消默认聚焦；长列表移除后 URL 与滚动不变、焦点在相邻行、首次点击直接开对卡。
- 证据：`.git/validation-evidence/patch-20261202-2-dev-round2/`。

**修正的既有断言。** `automation-presentation.spec.ts` 原先依赖「点标题时未改动搜索框失焦写入 `tab=definitions`」，
与「未改动筛选失焦不导航」冲突，已改为断言 URL 不变；状态列长说明与「刚刚创建」徽标断言改为断言其不再出现。

**未做。** 未改后端、发布协议、权限、持久化、执行记录；未推送、未部署；未执行 B 的 T3 验收与真实站点复核。
本交接不声明 PASS。

### B Review — FIX REQUIRED（返修候选）

```text
Reviewed: b42edd6ba11813e3c03c71e3949cbc728b0d25ee..71b3602e4cb6ee2688eeecc1b5404b108b8bd7e3
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

B 用 71b3602e 的生产构建及独立真实 Python/SQLite 实例复现以下三个阻塞：

1. **新建仍在提交时改变页脚。** 暂停正常创建回执，新建卡把原说明换成「创建命令正在等待结果」；
   390×520 能看到换字，320×520 时页脚还增高 18px、正文缩短 18px。等待与成功退场均应保留
   提交前说明及几何；真正拦截离开时才弹原因。把页脚文本和布局纳入帧采样，不只检查主按钮和浮层。
2. **关闭编辑冲突浮层后无法恢复。** 打开编辑并输入草稿，另一会话发布配置，再保存旧候选。关闭冲突
   浮层后草稿仍在、保存仍禁用，但「核对当前值并采用」消失且没有重新打开入口。保留可键盘重开的
   入口，使操作者不必关卡丢草稿就能重读并明确选择；关闭或重读不应重新发送保存命令。
3. **新建结果被筛选挡住时缺少解释。** 在名称筛选下创建不匹配的任务，回到相同 URL，仅有一次成功
   清单 GET，条目未被误插入，但右上角只报「已创建…」，没有说明当前筛选下看不到。让读回后的反馈
   跨新建卡退场和列表路由返回生效；保留单次读回，按成功回读的当前清单说明，不用失败或旧筛选结果推断。

B 专项 Vitest 96 例、Web Playwright 10 例、真实 Python 自动化 Playwright 50 例、类型／Lint／格式／生产
构建、治理及 diff 检查通过。另确认：在途输入已锁住，复制与编辑字段内边距、页脚一致，复制单次读回；
拒绝浮层关闭不挤正文；两个确认卡缩小且取消默认聚焦；长列表移除后滚动 896→896，首次点击相邻操作可开卡。
慢读回样本中，新建关卡时表格节点由路由替换，但旧内容连续可见，读回后才出现新行，未观察到清表。
命令、截图及原始结果见 `.git/validation-evidence/71b3602e/b-review/`。

### Developer Handoff — READY FOR B REVIEW（第三轮返修）

```text
Status: READY FOR B REVIEW
Implementation: 08149c5c
Task Base: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
Parent candidate of the fixes: 71b3602e4cb6ee2688eeecc1b5404b108b8bd7e3
```

**改动。** `web/src/features/operations/`：

- **新建在途页脚。** 新建卡在途与成功退场都不再改写页脚说明：删除「创建命令正在等待结果；收到结果后会显示实际状态。」
  的替换分支，等待期间保留提交前的说明与页脚文本/尺寸；只有真正被拦截离开时才由消息浮层说明原因。
- **编辑冲突可恢复。** 冲突消息关闭后保留「查看待处理提示」重开入口（`reopenable` 覆盖 stale 候选），
  键盘可重开并继续「核对当前值并采用」或放弃；草稿与保存禁用状态保持，重读不重发保存命令。
- **筛选读回说明跨关卡生效。** 读回不再挂在正在退场的新建卡渲染树上：确认成功后读回决策记入页面级待处理
  （定义 ID、toast 序号、原文案、起始时间），由返回后的列表路由用该次读回自己的结果落定提示——行在真实
  清单中则不追加说明，行不在则追加「当前筛选或分页下不显示该任务；可调整筛选查看。」。仍只有一次清单读回，
  读回失败或不可读不作任何推断。

**测试。**

- 新增 `AutomationRouter.test.tsx`「creates under a non-matching filter and explains the filtered
  read-back」：真实路由 + 新建入口 + 筛选 URL，断言提示含筛选说明、无伪造行、1 次 POST、1 次清单读回、
  URL 保留 `q`。
- `AutomationLifecyclePage.test.tsx` 冲突用例补充关闭/键盘重开断言。
- `web/tests/e2e/submission-presentation.ts`：在途与退场采样加入页脚说明与页脚布局高度；退场逐帧断言说明不变、
  高度恒定（`offsetHeight`，避免 160ms 退场缩放被误读为改尺寸）。
- 真实 Python/SQLite + 生产构建：`automation-create-dialog.python.spec.ts` 在途创建断言页脚说明仍在、
  无等待文案，并新增「explains a create that the submitted filter does not show」（提示含筛选说明、无该行、
  单次读回、URL 保留筛选）；`automation-lifecycle.python.spec.ts` 冲突用例加入关闭→键盘重开→采用。

**实测。** 证据 `.git/validation-evidence/patch-20261202-2-dev-round3/`（`runs.md`）。

- 专项 Vitest 7 文件 96 例、`src/features/operations` 34 文件 525 例通过。
- `typecheck`、`lint`、`format:check`、`build` 通过；`git diff --check` 干净；治理检查 PASS。
- `automation-presentation.spec.ts` 10 例通过；真实 Python 自动化 `automation-{create-dialog,lifecycle}.python.spec.ts`
  43 例通过。
- 真实站点探针（独立实例，仅持真实响应）：390×520 与 320×520 新建在途页脚说明、页脚高 95、正文高 319 前后一致，
  主按钮仍为「创建任务」且禁用；筛选下创建提示含筛选说明、清单读回 1→2（初始+读回）；编辑冲突关闭后
  「查看待处理提示」可按键盘重开、草稿保留、保存仍禁用。

**已知不稳定（先于本候选）。** 首次合并跑测中 `automation-create-dialog.python.spec.ts` 的
「keeps the close choice reachable from every close entry」有一次焦点断言失败（继续编辑后未回到名称框），
单独 `--repeat-each=2` 与随后的整份 spec、43 例合并运行均通过；失败位于焦点回位而非本轮页脚/浮层逻辑。

**未做。** 未改后端、发布协议、权限、持久化、执行记录；未推送、未部署；未执行 B 的 T3 验收与真实站点复核。
本交接不声明 PASS。

### B Review — FIX REQUIRED（第三轮返修）

```text
Reviewed: b42edd6ba11813e3c03c71e3949cbc728b0d25ee..70e9fc694412b187f86bd967a3a1a87ab6ec7467
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

**阻塞：切换筛选时，另一份清单抢先决定本次创建的反馈。** B 用生产构建和隔离的真实 Python/SQLite 实例
复现两次：在「全部」下创建停用任务，暂缓该次成功清单 GET 的响应；关卡后切到「已启用」，让它先读完；
再切回「全部」并放行原响应。任务行已显示，右上角仍提示「当前筛选或分页下不显示该任务」。两次清单
均为真实 200，只有一次 POST；原清单含新行，「已启用」清单不含。

1. 将可见性提示绑定到该命令触发的实际读回、清单身份和对应成功提示。另一筛选、分页或标签的响应不能
   消费它；视图已切换时不沿用旧视图的说明，失败读回不推断。保留基础成功提示、同一清单的单次读回及复制的
   「编辑副本」入口。
2. 补回归：延迟提交后的原筛选 GET，切换筛选让另一 GET 先完成，再切回并释放原 GET；核对新行可见、
   无误导提示、POST 一次，仍保留稳定筛选下确实看不到新行的提示。

上一轮三项均复验通过：320×520 与 390×520 新建等待期间页脚及正文不变，编辑冲突浮层关闭后可用键盘重开，
不变更筛选时不可见的新建结果有说明且只读回一次。慢读回时未观察到清表；复制在途单次读回、拒绝浮层不挤正文、
两张确认卡收紧及长列表下方移除后邻行首次操作也复验通过。操作域 Vitest 525 例、通用 Playwright 20 例、
真实 Python Playwright 51 例、类型／Lint／格式／生产构建、治理和 diff 检查通过。命令、日志与截图见
`.git/validation-evidence/70e9fc69/b-review/`。


### Developer Handoff — 移除任务列表筛选（2026-12-03）

```text
Implementation Head: 9f29232a7db1fee550906d754677b3c2b1691cd3
Status: READY FOR B REVIEW
```

自动化任务列表已移除筛选整排，保留按名称排序、真分页及行操作。旧链接不再限制列表或携带不兼容游标。
新建、编辑保存、复制成功更新真实列表；分页提示只跟随实际读回页，不会由另一页的响应改写。保留编辑副本、
待核对入口和移除后焦点；执行记录和后端契约未改。

受影响 Vitest 70 例、通用 Playwright 20 例、真实 Python／SQLite Playwright 60 例通过；类型、Lint、格式、
生产构建、治理及 diff 检查通过。命令及日志：`.git/validation-evidence/patch-20261202-2-no-filters/runs.md`。
原 Task Base 和历史复核保留；Slice、Roadmap、Progress 未变。未执行 B 验收，未推送或部署。

### B Review — FIX REQUIRED（2026-12-03）

```text
Reviewed: b42edd6ba11813e3c03c71e3949cbc728b0d25ee..8e32189827db03e3bd096fc23530ca24c3904831
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

1. **新建提示待核对时，页脚上移、正文缩短。** 在 320×520 的「任务列表 → 新建自动化任务」填好表单，
   滚到处理上限并创建。真实发布已完成，但浏览器没收到回执。显示浮层的同时，正文从 319 px 缩到
   301 px，页脚上移 18 px，挡住原来可见的表单区域。原因是原页脚说明被换成了更长的待核对说明。
   仍能通过只读「核对本次创建」找到原发布；全程只有一次创建请求。
2. **复制确认保存后，卡片直接消失。** 从「任务列表 → 某行 → 复制」打开卡片，点「取消」有正常退场；
   重新打开点「保存」，发布成功后直接卸载卡片，没有走同一退场。仍只有一次复制请求，列表有正确的
   「编辑副本」。成功关闭绕过退场的路径已存在于 Base，本 Task 要求统一，候选尚未完成。

**开发指导**

1. 在 `AutomationCreateDialog` 把待核对说明放在现有 `AutomationFormMessage`，保持页脚说明及正文尺寸
   不变。保留可见的只读核对按钮，关闭浮层不丢核对入口，输入和滚动位置留在原处。编辑也用同样的方式
   检查未知提示，继续保留编辑卡允许的提交后输入。
2. 在 `AutomationCopyDialog` 的确认成功路径复用已有 `useAutomationCardExit`；退场期间保留表单和
   「保存」禁用状态。成功交接仍带准确的副本 ID，只读回清单一次，保留「编辑副本」和返回位置。
3. 在现有两个真实 Python Playwright 场景补断言：新建失响应从在途到待核对、关闭浮层都不改变正文高度、
   滚动和页脚位置，核对不重发；复制沿用现有采样，验证默认动效下有成功退场帧、按钮未重新启用，
   reduced motion 下正常返回。运行这两个场景及受影响的表单和复制组件用例，不扩测试工具。

**已复验：** 生产构建、任务列表相关 Vitest 60 例、真实 Python／SQLite 列表旅程 5 例通过。任务列表筛选
已移除，旧链接不限制清单，末页移除后返回可读页，迟到的移除读回不把人拉回列表，执行记录仍可筛选及翻页。
上面两条真实表单探测未通过；按工作流停止完整门禁，修正后由 B 复验。日志、截图和 trace 位于
`.git/validation-evidence/8e321898/b-review/`。Slice 60、Roadmap 和 Progress 保持原状态。

### Developer Handoff — READY FOR B REVIEW（第四轮返修）

```text
Status: READY FOR B REVIEW
Implementation: 029c02be911bfa4ce736996db0944c243df2cc15
Task Base: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
Parent candidate of the fixes: 8e32189827db03e3bd096fc23530ca24c3904831
```

**改动。** `web/src/features/operations/`：

- **新建页脚。** 在途与结果待核对时，页脚说明保持提交前的原文（「创建后未启用，可在列表中启用或运行一次。」
  或「将创建并启用…」），删掉「请先核对上次创建结果；系统不会自动重发创建命令。」对页脚的替换。
  待核对说明只由 `AutomationFormMessage` 浮层承载，只读「核对本次创建」在浮层内可见，关闭浮层后保留
  「查看待处理提示」；「取消」仍是提交前文案（不是「关闭」），正文高度、正文滚动位置与页脚几何不变。
- **编辑卡未知提示。** 从未知结果到待核对只在浮层里呈现，页脚仍显示原说明，不因该状态改写文字，
  编辑卡提交后的输入继续保留（既有实现未改）。
- **复制成功退场。** 确认保存改为 `beginExit(() => onCopied(...))`，与「取消」走同一个
  `useAutomationCardExit`：退场期间保留原表单与 disabled「保存」，退场结束后才交接清单一次，
  副本 ID 仍来自真实响应。

**测试。**

- Vitest：新增「keeps the submitted footer note when a create outcome is still unconfirmed」与
  「writes the confirmed copy back after the shared card exit, not by unmounting the card」。
- 真实 Python/SQLite + 生产构建，`automation-create-dialog.python.spec.ts` 的失响应用例改为 320×520，
  先滚到「处理上限」再提交；断言从在途到待核对、关闭浮层后正文高度、正文滚动位置、页脚 top/高一致，
  页脚说明仍在、无替换文案，核对入口与关闭后重开入口可见，仍只一次创建请求。关闭浮层用真实指针点击，
  避免 Playwright `.click()` 的自动 scrollIntoView 掩盖真实位移。
- `automation-lifecycle.python.spec.ts` 在途 Copy 用例放行后接 `startExitSampler`，用
  `expectQuietSuccessExit` 校验成功退场帧；新增 reduced motion 下的复制成功返回用例（单次请求、
  「编辑副本」可见）。

**实测。** 命令与结果见 `.git/validation-evidence/patch-20261202-2-dev-round4/runs.md`。

- 自动化专项 Vitest 8 文件 111 例通过；`typecheck`、`lint`、`format:check`、`build`、`git diff --check`
  干净；治理检查 PASS。
- `automation-presentation.spec.ts` 10 例、`automation.spec.ts` 10 例通过。
- 真实 Python 自动化两个 spec 合并跑 43 passed / 1 failed；单独跑 `automation-create-dialog.python.spec.ts`
  15 例全通过。

**已知不稳定（先于本候选）。** 合并跑时 `automation-create-dialog.python.spec.ts` 的
「keeps the close choice reachable from every close entry」有一次焦点断言失败（继续编辑后未回到名称框），
与上一轮交接记录的不稳定一致；单独 `--repeat-each=2` 与整份 spec 均通过，失败点在焦点回位，
不在本轮页脚/浮层/复制退场逻辑。

**未做。** 未改后端、发布协议、权限、持久化、执行记录、其他卡片；未推送、未部署；未执行 B 的 T3 验收。
本交接不声明 PASS。

### B Review — FIX REQUIRED（第四轮返修）

```text
Reviewed: b42edd6ba11813e3c03c71e3949cbc728b0d25ee..c5a55aa382f8ead324b724e2c0ddde7d985dca79
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

**通过复验：** 320×520 下，新建未收到回执时正文与页脚不再移动；复制成功走共享退场，减少动态效果时
也能正常返回正确副本。新建关闭确认的焦点用例本次通过。生产构建和上述 4 个真实 Python／SQLite 用例通过。

**仍不满足原验收：**

1. **编辑进入待核对时，表单仍跳动。** 在 390×520 的「任务列表 → 编辑」改名，滚到处理上限后保存。
   发布已完成、回执丢失时，浮层出现，但页脚同时换成更短的待核对说明。正文由 282 px 变为 300 px，
   页脚下移 18 px；「核对本次发布」成功后又回原位。只有一次保存，没有重发。
2. **关闭后重开待核对的新建卡，仍能输入会被丢掉的内容。** 新建未收到回执时关闭卡片，从列表再次
   打开「新建自动化任务」。显示的是原提交，但名称框可改。改名再点「核对本次创建」，卡片关闭，
   列表只显示原提交的名称。核对原命令本身正确，但重开后不应接受不会保留的新输入。

**开发指导**

1. `AutomationEditDialog` 沿用提交前的页脚说明，待核对及其结果通过原浮层展示。只读核对和编辑卡
   提交后输入的保留方式不变。在现有真实编辑失响应用例覆盖 390×520 下的正文、滚动与页脚位置，
   对比等待回执、结果待核对和核对完成三个状态。
2. `AutomationCreateDialog` 在恢复待核对命令时，把原提交表单保持为只读，沿用新建／复制已有的字段锁；
   读回成功到退场结束也保持锁定。现有失响应场景补上关闭并从列表重开，验证名称和启用选择不可修改、
   核对仍可达、确认结果只对应原来的单次提交。确定拒绝后的正常修改不变。

复现来自正式页面入口和真实发布，仅丢弃回执。两项未通过，完整门禁待返修后运行。命令、截图和 trace：
`.git/validation-evidence/c5a55aa3/b-review/`。不改 Slice、Roadmap 或 Progress。

### Developer Handoff — READY FOR B REVIEW（第五轮返修）

```text
Status: READY FOR B REVIEW
Implementation: e12bd4c3
Task Base: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
Parent candidate of the fixes: c5a55aa382f8ead324b724e2c0ddde7d985dca79
```

**改动。** `web/src/features/operations/`：

- **编辑页脚。** `AutomationEditDialog` 删除 `pendingAfterSubmit` 的页脚替换分支。等待回执、结果待核对与
  核对完成后，页脚都保持提交前原文「保存发布后返回自动化列表；运行一次请在任务列表对已保存的定义发起。」；
  待核对及其结果只由 `AutomationFormMessage` 浮层承载。只读「核对本次发布」、关闭后「查看待处理提示」重开、
  编辑卡提交后输入的保留方式均未改。
- **重开的待核对新建卡。** `AutomationCreateDialog` 在恢复保留命令（`createFormFromPublication`）时加
  `setSubmissionLocked(true)`，沿用新建／复制已有字段锁：名称、资源库、范围、频率、上限、启用开关与目录浏览
  都不可修改，主操作只有「核对本次创建」。读回成功到退场结束保持锁定；确定拒绝时既有逻辑解锁，正常修改不变。

**测试。**

- 真实入口 `automation-lifecycle.python.spec.ts`「a submitting save blocks accidental departure; an unknown
  outcome stays reconcilable」改为 390×520。先等真实时间预览读回，把正文滚到末尾后依次比较提交前、
  结果待核对、关闭后从列表重开、核对完成四种状态的正文高度、正文滚动位置、页脚 top／高／说明。
  核对完成后仍只 1 次 PUT，落库名称为「结果待核对名称」。
- 真实入口 `automation-create-dialog.python.spec.ts`「retains a lost create response and reconciles after
  reload without resubmitting」补关闭 → 从列表重开：名称仍是「丢响应任务」，名称、资源库、启用开关均
  disabled，核对入口可见；核对后仍只 1 次 POST。
- 新增 Vitest「keeps a restored pending create read-only so later input is not discarded」：提交失响应 →
  关闭 → 重新挂载，断言恢复的命令只读且核对是唯一动作。
- 反证：把编辑页脚替换分支放回候选，真实编辑用例报 body 282→300、页脚 113→95、说明被替换；
  去掉恢复分支的字段锁，真实新建用例与新 Vitest 均失败。

**实测。** 证据 `.git/validation-evidence/patch-20261202-2-dev-round5/`（`runs.md`、`candidate.diff`）。

- `src/features/operations` 34 文件 528 例通过；专项 4 文件 63 例通过。
- `typecheck`、`lint`、`format:check`、`build`、`git diff --check` 通过；治理检查 PASS。
- `automation-presentation.spec.ts` 10 例通过。
- 真实 Python／SQLite + 生产构建：`automation-{lifecycle,create-dialog}.python.spec.ts` 合并 44 例通过。

**未做。** 未改后端、发布协议、权限、持久化、执行记录、复制卡与其他卡片；未推送、未部署；
未执行 B 的 T3 验收与真实站点复核。Slice、Roadmap、Progress 未变。本交接不声明 PASS。
