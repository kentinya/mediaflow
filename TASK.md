# Task 64.1 — 存储清单、开卡与只读查看

授权：[已激活的 Slice 64](SLICE.md)；流程与测试分工：[Development Workflow](docs/development-workflow.md)。
按用户授权代 B 规划。用户已确认激活 Task 64.1；仅按本 Task 范围实施，随后交 B 独立评审。

```text
Task ID: 64.1
Task Type: SLICE
Parent Slice: 64
Status: FIX REQUIRED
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

### Developer — 直接受影响

- 根目录：`python3 scripts/check_governance.py`、`git diff --check`。
- `web/`：`npm run typecheck`；`npm run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts`。
  覆盖真实清单请求形状、开卡与诊断竞态；定时断言使用可控时钟，更新旧入口旁提示和合并超时文案的断言，保留安全断言。
  对实际改动文件用 `npx eslint <changed-web-files>`（适用 JS/TS）和 `npx prettier --check <changed-web-files>`。
- `web/` 先 `npm run build`，再跑
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'Task64.1|Task63.2|Task63.5|unfiltered inventory|opens complete Add|opens a complete detail|More is keyboard|shared visible exit|reduced motion|fresh stable card|slow copy' --output=test-results/64-1-developer`。
  新开卡和时序用例以 `[Task64.1]` 标识；从真实入口验清单、详情、四步卡、引用、迟到和 Slice 63 的现有边界。
  不跑全套 E2E 或发布矩阵。

### B — 验收与全量回归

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

## B Review Result

```text
Reviewed: 96ba008909813d088f523a503949b574f259d6f0..ccdc4513e85c2aef3a126bb4d19cd53e37ac590c
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

- **64.1-01 · P1 · 查看卡不按稿交接（AC-02/03）。** 管理员在 390×520 的清单点击「查看」；
  慢读后卡片高度从 194 px 一帧跳到 512 px，加载标记直接消失，正文直接出现。设计稿在原卡内逐帧展开和淡换。
  展开后产品卡还缺少基本信息里的存储名称和底部「关闭」，而设计稿在上下滚动引用时仍保留底部操作。
- **64.1-02 · P1 · 表单尚未出现就接管键盘（AC-02）。** 管理员按 Enter 打开「添加存储」，
  读取放慢时，在卡片出现前按 Tab 仍停在添加按钮，页面已锁滚动。紧凑卡出现后焦点还在清单按钮。
  应在卡片可见时才进入模态，关闭后回到本次入口。
- **64.1-03 · P1 · OpenList 的 `/` 没有显示为提供商根目录（AC-01）。** 用四步表单分别保存空根和 `/`，
  两次发布成功，编辑也分别回填原值；清单却只给空根显示「提供商根目录」。两种写法指的是同一服务根。

**Developer 修正顺序**

1. 让 `CardOpeningSurface` 在加载、正文、失败和超时之间保持同一个卡面，接入三类正式卡片的正文。
   按 `#preview` 实现卡片宽高过渡和加载标记／正文淡换，保留同一遮罩。查看按稿把名称、类型、ID 放进
   「基本信息」，底部保留「关闭」。沿用现有事实、引用、只读检查和滚动；按稿核对紧凑卡按钮和边距。
2. 让同一开卡状态决定何时挂可见层、锁滚动和移焦，不再单独给生命周期入口计揭示时间。
   Add/Edit/Copy 的静默期不抢 Tab；紧凑卡出现时让焦点进入卡内，关卡回这次的按钮或「更多」。
   用现有 Escape、关闭及离页路径撤销对应读取；退场期间保持所关闭的内容，不交接迟到正文。
3. 只在 OpenList 清单位置呈现中将空根和 `/` 都标为「提供商根目录」，保留表单原值、请求和其他类型的路径语义。
   更新旧测试对清单裸 `/` 的预期，并从真实 Add → Save → 清单 → Edit 验证两种值。
4. 跑上述 Developer 受影响命令；在现有 Storage 浏览器用例补慢读实际帧、静默期 Tab、进卡焦点和关闭重开，
   从可见加载算满 2 秒。用同内容、同视口对照紧凑卡、交接和完成态，不以弹层数量代替过渡验收。
   保留正式查看检查、引用阻断、少动效和 Slice 63 回归；不改最终提交反馈。

**B 本轮验证：** 构建通过；真实 Python/API/SQLite 浏览器定向 5/5（分页、View 及取消/超时、引用卡、
挂载未就绪仍可保存）。另从登录和侧栏完成键盘、同视口逐帧对照及 OpenList 双根往返。
候选证据在 Git common dir 的 `validation-evidence/ccdc4513e85c2aef3a126bb4d19cd53e37ac590c/64-1-b/`。
已复现阻塞，全量 T4 留待修正候选。

**Slice 64 重评：** 清单及卡片 1:1、开卡节奏、查看完整旅程仍待本 Task 验收；查看与发布仍分离，
普通查看／取消/超时未发现回归，丢回执与身份切换待复核。六类提交的新反馈和原请求核对尚未交付；
本轮不启动下一 Task。
