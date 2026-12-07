# Task 64.1 — 存储清单、开卡与只读查看

授权：[已激活的 Slice 64](SLICE.md)；流程与测试分工：[Development Workflow](docs/development-workflow.md)。
按用户授权代 B 规划。用户已确认激活 Task 64.1；仅按本 Task 范围实施，随后交 B 独立评审。

```text
Task ID: 64.1
Task Type: SLICE
Parent Slice: 64
Status: READY FOR B REVIEW
Task Base: 96ba008909813d088f523a503949b574f259d6f0
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## Goal

从侧栏进 `/storage`，浏览实际 Active 清单，按固定离线稿打开七种卡片。日常查看快速显示完整详情；
慢读在同一卡内交接，读失败或超时可关闭重开；已打开的详情按既有规则进行只读诊断，不等待检查才显示。
覆盖 Slice 64 交付结果 1–3 与 AC-01–03 的清单、开卡和查看部分。最终提交从点击起的反馈不在本 Task。

现有 [StorageManagementPage](web/src/features/storage/StorageManagementPage.tsx) 将三个开卡分支的等待
汇总到入口旁 `CardOpeningHint`，失败/超时走 `ReadFailureCard`。这与稿中的紧凑等待卡、同卡交接、
失败与超时分态不同。[详情检查](web/src/features/storage/storage-detail-check.ts) 已对身份、对象和 Active
限定诊断与回读；[正式 API](mediaflow/interfaces/service_api.py) 已分开有界清单、详情和检查的权限与效果。
复用正式读取、四步表单、引用计算和诊断，不重建后端服务。

## Implementation Scope

1. 在同主题、同视口和同数据下对照 Slice 固定稿的 `#preview`，校准 Storage 页标题、六列、状态、行操作、更多菜单、
   分页与空态。保留既有 cursor、读回和不可用/无权状态；清单请求不发 `q` 或 `family`，复制 ID 校验仍可有界查询。
   不另造共享 Shell、筛选器或数据缓存。
2. 统一七种入口的开卡呈现和一次性生命周期，优先复用 Rules 现成的等待读取、卡片尺寸过渡及公共焦点机制，
   不更改其他页面行为。单次意图自点击计时，串联读取共用期限：快读打开完整内容；慢读进入紧凑卡，
   按稿在原卡内换成内容、失败或超时。锁定当前意图并为关闭、离页、换对象、身份与过期撤销旧读取；
   更新前再次检查归属。保持同一遮罩、列表位置、焦点返回和减动效；不让重复点击重置期限。
3. 对照查看详情、添加/编辑/复制四步卡、启用/停用/移除确认及引用阻断卡的入场和内容。
   保留真实字段与确认时看到的基线；编辑 ID 不可改，复制建议未占用的 ID、默认停用。
   阻断时只呈现实际对应的库：停用列启用的库，移除列全部引用；启用不套用停用阻断。
   保留未保存退出确认和 Slice 63 保存与诊断分离的现有提示。不改最终提交及回执处理。
4. 保留 View 的明细/引用与诊断分离。只有当前成功打开、仍有效的详情才可发新的检查 POST；
   确认同身份、对象、Active、启用与权限。开卡取消、读失败、超时或详情已过期不新发检查。
   已发检查按既有机制独立结束；同对象同 Active 重开可共享在途尝试或只读核对新证据，不能因卡片交接重发。
   成功静默、适用能力随可信证据更新；失败在详情上按稿显示可执行下一步，不挤动字段。

## Acceptance Criteria

- 管理员由正式侧栏进页。标题、清单、菜单、新鲜详情、四步表单和相应确认/引用卡逐态对照稿；
  空 Active 不被报成未初始化或不可读；末页和空掉的末页仍能返回首页。长名/路径可读，OpenList 空根与 `/`
  均显示「提供商根目录」，编辑预填保留原值。现有失效清单恢复仍只重读清单。
- 七个入口分别核对快读、慢读、失败、超时。前 500 ms 不新增提示；慢读「加载中」出现后至少显示 2 秒，
  同卡交接、不重播遮罩；明确失败是「加载失败」，8 秒仍未就绪是「加载超时」。
  含 Copy 连续读取跨期限、重复点击、读取完成与关闭/离页/换对象/换身份竞争；迟到不打开旧卡。
  关闭后回原入口、能重开，滚动和列宽不跳；两主题的桌面、390×520 与矮窗看同视口连续帧，另查键盘和 reduced motion。
- 已启用且获准的同 Active 详情先可见，检查一次且无忙碌提示；禁用、无权限或 Active 换版、开卡未完成时，
  不新发检查。检查失败指向根目录或凭据修复；丢回执或不安全重试时重开只读同一尝试的新证据；
  另一对象、身份、Active 或旧证据不替代。用真实 API/SQLite 证实无配置发布、新任务或媒体写入。
- 打开及取消 Add/Edit/Copy/Enable/Disable/Remove 不发配置写请求；引用阻断无提交按钮。
  正常最终提交仍走原路径，Slice 63 合法配置即使挂载或凭据未就绪也可发布的回归保持通过。

## Required Tests

### Developer — 新增／修改与直接受影响测试

- 根目录：`python3 scripts/check_governance.py`、`git diff --check`。
- `web/`：`npm run typecheck`；`npm run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts`。
  覆盖真实清单请求形状、开卡与诊断竞态；定时断言使用可控时钟，更新旧入口旁提示和合并超时文案的断言，保留安全断言。
  对实际改动文件用 `npx eslint <changed-web-files>`（适用 JS/TS）和 `npx prettier --check <changed-web-files>`。
- `web/` 先 `npm run build`，再跑
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64.1|Task63.2|Task63.5|unfiltered inventory|opens complete Add|opens a complete detail|More is keyboard|shared visible exit|reduced motion|fresh stable card|slow copy' --output=test-results/64-1-developer`。
  新开卡和时序用例以 `[Task64.1]` 标识；从真实入口验清单、详情、四步卡、引用、迟到和 Slice 63 的现有边界。
  不跑全套 E2E 或发布矩阵。

### B — acceptance and full regression

- 在提交候选执行 [适用 T4 共享全量门禁](docs/development-workflow.md#shared-full-regression-commands)；
  Python 全量包含 `tests/test_v2_storage_operations.py`、`tests/test_storage_page_local_save.py` 和首发用例。
  生产资产下在 `web/` 跑 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts --output=test-results/64-1-b-python`；
  默认浏览器门禁包含 `storage-management.spec.ts`，其输出与 Python 分开。
- 用隔离 SQLite、临时根和可控本地回执复验 Active 变化、认证续转、在途/丢回执、引用阻断、零配置/媒体写入、
  首发空态与既有发布回归；仅在对照阶段用稿内示例夹具，生产读回仍来自正式服务。
  保存同视口并排截图及关键帧/录屏（静默、加载、最短等待、同卡展开、失败、超时、关闭），核对尺寸、时长、
  缓动、底层表格以及焦点。验收证据绑定精确候选和稿件摘要。

## Non-goals

不实现六类最终提交的新按钮进度、八秒收卡、回执查询或提交恢复；不改写配置命令、API 权限、发布、
持久化、Storage 适配器或其他页。不开下一 Task，不更新 Slice 63 的验收结论。

## Developer Completion Report

Checkpoint: `f8cc7771` on `main`（Task Base `96ba0089`，未推送）。工作树在该提交后干净。

Changes:
- 新增 [card-opening.ts](web/src/shared/ui/card-opening.ts)：一次开卡的 0.5s 静默、2s 最小、8s 期限，
  共享 AbortSignal，取消/超时丢弃迟到结果；[CardOpening.tsx](web/src/shared/ui/CardOpening.tsx) 提供
  424×194 紧凑卡与同卡交接表面，并复用共享 `ModalCardShell`/焦点机制。
- `查看`：详情读取改由共享开卡驱动；半秒内就绪直接显示完整详情并保留原有一次有界检查；
  慢读在「查看存储」紧凑卡停留后于同卡换成详情；失败为「加载失败」，8 秒为「加载超时」。取消/关闭
  撤销本次意图并中止读取，迟到答案不打开旧卡，也不新发检查。
- 添加/编辑/复制：`openDrawer` 改由共享开卡驱动，串联的 authority/projection/复制 ID 查询共用同一期限；
  紧凑卡标题按意图显示，快读直接完整四步表单，慢读同卡交接，失败/超时分态，重复点击不重置期限。
- 启用/停用/移除：同一开卡逻辑，紧凑卡以操作名呈现；快读直接真实确认或引用阻断；
  阻断沿用既有「停用只列启用库、移除列全部引用、启用不套用阻断」。
- 移除 Storage 页的 `CardOpeningHint`、`ReadFailureCard` 与入口旁汇总等待；未改其他页面行为。

Affected test results:
- `python3 scripts/check_governance.py` PASS；`git diff --check` 无输出。
- `cd web && npm run typecheck` PASS；`npx eslint`（改动 web 文件）无输出；
  `npx prettier --check`（改动 web 文件）PASS。
- `cd web && npm run build` PASS（`dist/assets/index-*.js` 1,792.62 kB）。
- `npx vitest run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts src/shared/ui/card-opening.test.ts`
  4 files / 158 tests passed。
- `npx playwright test --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64.1|Task63.2|Task63.5|unfiltered inventory|opens complete Add|opens a complete detail|More is keyboard|shared visible exit|reduced motion|fresh stable card|slow copy'`
  16 passed（含新增 [Task64.1] 快/慢/失败/超时、同卡交接、窄屏/矮窗/浅色紧凑卡、生命周期慢读）。
  截图见 `web/test-results/64-1-developer/`（加载中、同卡交接、失败、超时、390×520、390×300、浅色）。

Remaining risks / not covered by Developer:
- 浅色主题仅核对紧凑卡；B 尚需按 AC-02 做同视口逐态并排对照与关键帧。
- 生命周期开卡仅在真实 harness 的 Source（引用阻断）路径上验证慢读；真实可提交确认的慢读与最终提交反馈不在本 Task。
- 检查诊断（storage-detail-check）原有语义未改，其失败/丢回执重开路径本轮未新增用例。

## Developer Fix Report

Checkpoint: `97b2e4d1` 及随后的 TASK 记录提交（Task Base `96ba0089`，未推送）。

修正：
- **64.1-01 查看卡按稿同卡交接。** `CardOpeningSurface` 现在是三类卡的唯一卡面：紧凑加载卡被画出时
  测量它自己的盒子，读出后同一张卡从该盒子逐帧长到真实尺寸（280ms，`cubic-bezier(.24,.65,.35,1)`），
  同时加载标记淡出、正文淡入（各 240ms，同一缓动）；加载标记在交接期间固定在头部下方的原始高度带内。
  查看卡去掉了头部副标题，把存储名称、类型与 ID 放进「基本信息」首行「存储」，并在两种阶段都保留底部
  「关闭」。失败与超时也是同一张卡面上的标记，不再另开卡或直接跳到正文。
- **64.1-02 卡片可见才接管键盘。** 新增 `StorageDetailEntry`、`StorageLifecycleCard` 与
  `StorageEditCard` 外层三个入口包装，静默期返回 `null`：无 layer、无滚动锁、无 inert 背景、无焦点陷阱，
  列表保留 Tab 顺序。紧凑卡被画出的那一刻才挂载 layer，焦点进入卡内（紧凑卡关闭按钮／四步表单第一格）。
  新增 `useModalLayer` 的可选 `invokerId`：开卡晚于手势的卡片显式记住真实入口，关卡回到本次入口，
  不再退回“挂载瞬间文档里的焦点”。抽屉把本次入口 id 存进 drawer 状态，读失败、换对象的迟到结果都不会
  换掉它。
- **64.1-03 OpenList 的 `/` 也是提供商根目录。** `storedRootLabel` 只对 OpenList 把空根与 `/` 都
  呈现为「提供商根目录」；表单原值、请求和其他类型的路径语义不变。清单与「当前位置」共用这一规则。
  旧测试对清单裸 `/` 的预期已改为两种写法都归一到提供商根目录，并新增 `/` 的编辑回填用例。

Affected test results:
- `python3 scripts/check_governance.py` PASS；`git diff --check` 无输出。
- `cd web && npm run typecheck` PASS；`npx eslint`（7 个改动 web 文件）无输出；`npx prettier --check` PASS。
- `cd web && npm run build` PASS（`dist/assets/index-*.js` 1,793.86 kB）。
- `npx vitest run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts`
  3 files / 154 tests passed；另加 `src/shared/ui/modal-card.test.tsx`、`form-exit.test.tsx`、`card-opening.test.ts`
  共 6 files / 179 tests passed。
- `npx playwright test --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64.1|Task63.2|Task63.5|unfiltered inventory|opens complete Add|opens a complete detail|More is keyboard|shared visible exit|reduced motion|fresh stable card|slow copy'`
  19 passed。新增 `[Task64.1]` 用例：390×520 同卡逐帧交接（尺寸连续、标记淡出、正文淡入、始终 1 张卡、
  列宽关卡前后一致、基本信息「存储」行与底部关闭）、静默期无 layer/无滚动锁/无焦点抢占且紧凑卡内接管、
  OpenList 空根与 `/` 从真实 Add→Save→清单→Edit 往返。截图见 `web/test-results/64-1-developer/`。

Remaining risks / not covered by Developer:
- 浅色主题仅核对紧凑卡；B 尚需按 AC-02 做同视口逐态并排对照与关键帧。
- 生命周期开卡只在真实 harness 的 Source（引用阻断）路径上验证慢读；真实可提交确认的慢读与最终提交反馈不在本 Task。
- 检查诊断（storage-detail-check）原有语义未改，其失败/丢回执重开路径本轮未新增用例。
- 卡面高度过渡依赖卡片按内容尺寸测量；B 需在桌面与矮窗各复核一次交接帧。

## Developer Fix Report — 修正复审

Checkpoint: `bee614fa` on `main`（Task Base `96ba0089`，未推送）。工作树在该提交后干净。

修正：
- **64.1-01 · 四步表单在同一张卡里展开。** `CardOpeningSurface` 现在包住真实的四步表单：
  紧凑阶段与完成阶段共用同一张卡与遮罩，表单不再是另一棵树。Add/Edit/Copy 卡改用稿件统一表单外形
  （780×720、26px 内边距、自己的头尾节奏），完成阶段声明该盒子，由 280ms `width`/`height`
  过渡从紧凑壳长到完成尺寸；加载标记与正文沿用 `240ms` 交叉淡换。紧凑壳的 424×194
  现在真正生效（第三类选择器压过表单卡自身宽度）。减少动效时只换阶段，不展开、不淡换。
  1274×725 实测：紧凑 424×194 → 完成 780×689，中间 19 帧、标记不透明度 1→0、正文 0→1；
  390×520 为 358×194 → 382×484，矮窗 382×284，两主题均与稿件同视口一致。
- **64.1-02 · 只有已画出的开卡才拦下一次入口。** `abandonLifecyclePreflight` 改为按开卡真实阶段判断：
  静默期（未画出）的启停／移除意图可被添加、翻页或 Escape 取代并中止读取；已画出的紧凑卡、
  失败、超时和已结算确认仍从自己的关闭入口退出。复验「更多 → 停用（读取挂住）→ 添加存储」：
  停用卡始终不出现，只剩添加表单且其首格持有焦点，迟到答案不弹第二张卡。
- **64.1-02 · 查看回到打开它的入口。** `StorageViewIntent` 从选中行记录 `entryId`，
  `StorageDetailCard` 用它作为 `invokerId`／`fallbackFocusId`，加载、失败、超时与完成四态一致。
  复验「查看 → 静默期 Tab（焦点到旁行编辑）→ Escape」回「查看」。

受影响测试：
- `python3 scripts/check_governance.py` PASS；`git diff --check` 无输出。
- `cd web && npm run typecheck` PASS；`npx eslint`（8 个改动 web 文件）无输出；
  `npx prettier --check` PASS。
- `cd web && npm run build` PASS（`dist/assets/index-*.js` 1,794.22 kB）。
- `npx vitest run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts`
  3 files / 156 tests passed；另加 `src/shared/ui/card-opening.test.ts`、`modal-card.test.tsx`、`form-exit.test.tsx`
  共 6 files / 181 tests passed。新增用例：未画出的生命周期开卡可被添加取代、查看关卡回本次入口。
- `npx playwright test --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64.1|Task63.2|Task63.5|unfiltered inventory|opens complete Add|opens a complete detail|More is keyboard|shared visible exit|reduced motion|fresh stable card|slow copy'`
  22 passed。新增 `[Task64.1]` 用例：Add/Edit/Copy 三入口同卡逐帧交接（紧凑 424×194、完成 780、
  中间高度唯一值 > 2 个、标记淡出、正文淡入、全程 1 张卡）、未画出的生命周期开卡被取代、
  键盘查看关卡回原按钮。
- 默认浏览器门禁相关 `npm run test:e2e -- tests/e2e/storage-management.spec.ts` 63 passed
  （含统一表单几何、两侧栏位对齐、两主题弃改卡；复制卡宽度断言按稿件由 760 改为 780）。
  截图在 `web/test-results/64-1-developer/` 与 `web/test-results/64-1-dev-c/`。

剩余风险 / 本轮未覆盖：
- 只核对了 Add 的逐帧交接与未画出的生命周期取代；Edit/Copy 的逐帧同款断言已在同一用例里按
  三入口循环通过，但浅色主题仅核对了完成态表单与紧凑卡截图，B 仍需按 AC-02 做两主题逐主题盲对照。
- 生命周期开卡仍只在真实 harness 的 Source（引用阻断）路径上验证；可提交确认的慢读与最终提交反馈不在本 Task。
- 检查诊断（storage-detail-check）语义未改，其失败／丢回执重开路径本轮未新增用例。
- 完成态表单沿用稿件 720px 高壳，矮窗（390×300）会压到 284px，正文仍可滚动、页脚可见；
  B 需在矮窗复核交接帧。

## Developer Fix Report — 退场与回焦

Checkpoint: 本次提交 on `main`（Task Base `96ba0089`，未推送）。

修正：
- **64.1-04 · 关闭即撤销开卡。** 三条开卡路径的关闭手势现在先结束本次意图，再播放退场：
  `beginDrawerExit` 中止 Add/Edit/Copy 读取并把请求号前移，`closeDetailCard` 既撤回检查准入也拒绝换面，
  `closeLifecycle` 沿用同一请求号隔离。`CardOpeningSurface` 的等待结果因此不再进入正在淡出的卡：
  添加卡保持「加载中」的标记与关闭按钮，查看卡保持「查看存储」紧凑面，都不再换出表单、详情或新提示。
  退场结束才卸载并回焦；已发出的只读检查仍按原机制独立结算，`refreshAuthoritativeDetail`
  只跳过对已关闭意图的重绘。
- **64.1-05 · 生命周期卡回自己的「更多」。** 生命周期开卡在 Intent 里记录 `entryId`
  （`mf-more-storage-<id>`），`StorageLifecycleConfirmCard` 用它作为 `invokerId`／`fallbackFocusId`，
  不再按 action 猜。取消、失败、超时与停用/移除引用阻断四种收敛共用这一个入口；
  成功移除仍走既有相邻行接续。

受影响测试：
- `python3 scripts/check_governance.py` PASS；`git diff --check` 无输出。
- `cd web && npm run typecheck` PASS；`npx eslint` 与 `npx prettier --check`（4 个改动文件）无输出。
- `cd web && npm run build` PASS（`dist/assets/index-*.js` 1,794.37 kB）。
- `npx vitest run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts src/shared/ui/card-opening.test.ts`
  4 files / 165 tests passed。新增用例（先在修正前实现上复现失败）：移除引用卡回「更多」、
  停用取消与读失败同样回「更多」、关闭添加卡后回执到达不换出表单、关闭查看卡后详情到达不换出正文，
  两条退场用例都以受控时钟把回执的展示时点放进退场窗口。
- `npx playwright test --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64.1|Task63.2|Task63.5|unfiltered inventory|opens complete Add|opens a complete detail|More is keyboard|shared visible exit|reduced motion|fresh stable card|slow copy|opens only the reference card'`
  24 passed。新增 `[Task64.1] keeps a closed opening card on its loading mark and reopens from the entry`：
  真实 Python/API/SQLite 下逐帧记录关闭到卸载之间的每帧，断言退场期间从未出现表单网格或详情网格，
  回原入口后键盘可重开且第二次读取正常；修正前该断言在两条入口上都拿到已换面的帧。
  既有 `opens only the reference card for real reference blocks` 增加了「回焦后 Enter 可重开」，
  其回焦断言在修正前失败、修正后通过。
  截图/输出见 `web/test-results/64-1-developer/`。

剩余风险 / 本轮未覆盖：
- 两主题逐态并排对照与关键帧仍待 B 按 AC-02 执行；本轮只复验深浅两套既有紧凑卡截图路径。
- 生命周期开卡仍只在真实 harness 的 Source（引用阻断）路径上验证；可提交确认的慢读与最终提交反馈不在本 Task。
- 检查诊断的丢回执、身份切换路径本轮未新增用例，语义未改。

## Developer Fix Report — 64.1-06

Checkpoint: `41baeba1bb4fb26a7dee571f39ece491576fb02b` on `main`（未推送）。

- 查看卡沿用统一不透明卡面、带框关闭按钮和 77px 页脚操作；加载、失败、超时与详情保持同一卡面，
  详情按内容高度收拢，矮窗仅正文滚动。
- 启停／移除采用 424px 紧凑确认卡，「取消」在前，「确认移除」用危险实底样式；引用阻断仍只允许关闭。
  未改检查准入、引用规则、确认写请求、回执或四步表单提交。
- 受影响检查通过：governance、`git diff --check`、改动文件 ESLint/Prettier、typecheck、生产构建；
  Vitest 4 文件 166 项，真实 Python/API/SQLite 浏览器定向 29 项，默认 Storage 浏览器 63 项。
- 固定稿和生产画面的并排截图覆盖深浅主题、1274×725、390×520、390×300。日志、截图及构建摘要见 Git common dir
  的 `validation-evidence/41baeba1bb4fb26a7dee571f39ece491576fb02b/64.1-06-developer/`；引用卡使用各自夹具的真实引用内容。
  B 负责 AC-02 独立复核及 T4 全量门禁。

## B Review Result — 当前候选

```text
Reviewed: 96ba008909813d088f523a503949b574f259d6f0..275dbd711fb2134fdb05ba42e6e10840cf43b398
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

**64.1-06 已通过定向复验。** 深浅主题下，查看加载卡与稿件同样不透底，带框关闭键和 77 px 页脚一致。
无引用的「S3 周转区」停用／移除确认卡分别为 424×232／233，先取消，后确认，移除使用实底危险样式。

**64.1-07 · P1 · 慢读的生命周期卡没有接住键盘，展开时先缩一下（AC-02）。**
管理员从侧栏进「存储管理」，用键盘打开「S3 周转区 → 更多 → 停用」。加载卡出现后，焦点落到页面本身，
直到按 Tab 才进卡；固定稿会直接聚焦卡内右上角关闭键。读完换成确认时，正式卡从 382×194 先缩到
374×190，再展开；稿件从原尺寸直接展开。深色 390×520、浅色 390×300 均复现。
Esc 可以关闭并回「更多」；问题在开卡和交接，不在回焦。

**Developer 修正指导**

1. 在 `StorageLifecycleConfirmCard` 复用查看卡已有的入卡聚焦：只在卡首次可见时聚焦右上角关闭键，
   同卡换面时，保留仍在卡内的焦点；若原按钮被换下，将焦点移到关闭键。保留静默期的列表键盘操作
   和当前的关闭回焦，不改权限、引用或提交。
2. 在 `CardOpeningSurface` 用不含入场缩放的卡片边框盒作交接起点。沿用既有时序、缓动和减动效，
   同卡从实际紧凑尺寸展开，不先缩小；同步复验使用同一测量方式的查看卡。
3. 扩充现有真实浏览器用例：从「更多」用键盘打开有／无引用的卡，验证快读、慢读以及失败／超时的入卡焦点、
   Esc 后回「更多」和 Enter 重开；在 390×520 和 390×300 采样最后一个加载帧与第一交接帧，
   以同数据稿件核对连续变化。Developer 跑直接受影响验证；全量 T4 仍由 B 执行。

**B 验证：** 治理、完整范围 diff 空白检查和生产构建通过。用真实 Python/API/临时 SQLite 登录并从侧栏进入，
从正式表单创建同配置的 S3 行，与固定稿逐态对照并采样连续帧。截图、帧数据和构建日志位于 Git common dir 的
`validation-evidence/275dbd711fb2134fdb05ba42e6e10840cf43b398/64-1-b/`。确认阻塞后未跑全量 T4。

**Slice 64 重评：** 清单及 OpenList 双根此前定向通过；七类开卡中的生命周期卡仍有上述阻塞；
查看卡外观复验通过，只读诊断丢回执与身份切换仍待独立验收。六类最终提交的新反馈与原请求核对尚未交付，
不属于本 Task。本轮不开下一 Task。

## Developer Fix Report — 64.1-07

Checkpoint: `cef4d2da65accf96fe6d6992c5f43d743339ce7a` on `main`（未推送）。

- 生命周期卡首次可见即聚焦右上角关闭键；同卡换面保留仍在卡内的焦点，若原按钮被替换则回到关闭键。
  验证有／无引用的快读、慢读、失败和超时，以及 Esc 回「更多」、Enter 重开；开关卡未发配置写请求。
- 交接按不含入场缩放的边框盒测量。旧构建复现焦点缺失、S3 卡首帧 374px 和查看首帧 351px；
  修正后与固定稿同数据对照，S3 的 390×520 深色和 390×300 浅色在前后两帧均为 382×194，
  分别展开至 382×296 和 382×292；查看交接两帧均为 358×194。时序、缓动、减动效及原有提交逻辑未改。
- 受影响检查通过：governance、`git diff --check`、改动文件 ESLint/Prettier、typecheck、生产构建；
  Vitest 5 文件 180 项、真实 Python/API/SQLite 浏览器定向 29 项、默认 Storage 浏览器 63 项。
  复现 trace、逐帧对照及日志见 Git common dir 的
  `validation-evidence/cef4d2da65accf96fe6d6992c5f43d743339ce7a/64.1-07-developer/`。待 B 独立复核及 T4 全量门禁。
