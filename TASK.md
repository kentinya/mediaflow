# Task PATCH-20261201-3 — 存储管理查看卡片与自动只读检查

用户确认离线设计稿并授权激活本独立修复。Developer 可按本 Task 开始实施，完成受影响的检查后交 B 独立复核。
[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)

```text
Task ID: PATCH-20261201-3
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: 8ff06665283d8133d5e83a420a78c2029a28d6c7
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

激活前 `main` 与 `origin/main` 同指上述 Base，工作区仅有本 Task 草案，暂存区干净，
工作区及 Git 可写，治理检查通过。上一独立任务验收见 `a671dfff:TASK.md`。
《MediaFlow-存储管理-离线设计稿》的固定副本保存在
`.git/validation-evidence/patch-20261201-3-approved-offline-design/`，SHA-256 为
`7f4a8bfe89e8b464964d0c923055453503cc50d649fcdbe2eb6ccbd1b0cfb3f6`。

### 目标与现状

从「存储管理 → 查看」打开原清单上的居中卡片，马上看到存储配置和库引用；系统接手既有只读检查。
当前「查看」只读取详情 GET。详情内的「连接/读取检查」和清单「更多」中的「运行只读检查」
各有一条手动入口，共用带 Active 版本校验的检查 POST。现有检查为单个存储执行有界根目录读取，
持久记录诊断证据。后端以 `manage_configuration` 控制检查，以 `read` 控制清单及详情。
[Web 入口](web/src/features/storage/StorageManagementPage.tsx) ·
[API 契约](mediaflow/interfaces/service_api.py#L16612) ·
[现行旅程](docs/product-experience.md#storage-management-and-root-recovery)

本 Task 调整既有检查在 Web 的触发点和详情呈现。适用 `REQ-STO-003–006`、`UX-001/002/004/007`
及 `V2-UX-001–004/007/008`，保留既有精确 Active、读取边界、权限、配置发布和媒体安全语义。

### 实施步骤

1. 在 `StorageManagementPage.tsx` 保留共享弹层、正文滚动和关闭回焦。按定稿呈现名称、提供商和 ID，
   将配置状态、根路径、适配器声明能力和适用的凭据就绪状态放在「基本信息」，将资源库、媒体库计数
   和逐项引用放在「引用情况」。保留已停用的引用、真实总数、截断提示、空态和提供商根目录语义。
   按定稿处理深浅色、窄屏及长内容。删除整个检查区块及手动控件，包括「更多」菜单中的检查项。
2. 使用每次「查看」意图对应的新鲜详情和服务端 `actions.check.available`。详情已确认该存储、
   启用状态和与原清单相符的 Active 后，向原检查 API 提交一次，只传精确 ID/版本所需字段。
   配置和引用可先阅读。普通列表读取、筛选、翻页、「更多」、重渲染、查询重读和主题切换均发送零次
   检查。没有检查权限、存储已停用、详情失败或选中项已失效时只展示适用的读取状态。
   「重新读取」在首次详情失败后可完成原查看意图，已发送的检查仍计入这次查看。
3. 在读取较慢或异常时使用定稿的短提示。区分连接/根目录/凭据问题、Active 变化、详情读取失败和
   检查结果未知，提供对应的检查挂载、路径或权限、修正凭据、清单读回后重新查看、重新读取详情等
   下一步。会话失效沿用共享认证恢复。正常检查完成时直接展示详情。以同对象、同 Active 的权威详情
   更新能力声明，能力未知时如实呈现。使用安全中文提示，保留后端证据与现有审计。
4. 检查在途和未知状态绑定账号、存储 ID 与 Active，在同一浏览器标签的合法会话中跨关闭/重开保留。
   关闭时尚未发出的检查随查看意图失效；在途请求可以收尾，迟到结果不得打开弹窗或污染其他存储、
   新版本或新会话。同项在途重开复用在途状态。遇到回执未知，重新查看先通过详情 GET 核对。
   仅用同存储、同 Active 且较请求前更新的有效证据说明当前结论，原请求的回执仍按实际送达判断。
   核对这次打开只做读取，旧记录、空记录或核对失败继续保留未知。服务端标记不可安全重试时也先
   核对状态。Active 变化时读回原筛选下的清单，待下一次查看使用新版本。
5. 同步 `docs/product-experience.md`、`docs/v2-requirements.md`、`docs/configuration.md` 和
   `docs/deployment.md` 中受影响的 Web 操作指引，保留稳定的要求 ID。

范围限于「查看」弹窗及「更多」的这一项。原清单、添加、编辑、复制、启停、移除、保存检查、
API 路由与契约、后端权限、Storage 适配器、数据库结构和其他页面保持现行行为。离线稿的场景
选择、主题切换控件和示例数据只用于评审。

### 验收条件

- [ ] 从真实清单查看 Local、SMB、OpenList、S3/R2 的代表性详情。核对字段、只读与停用状态、
  能力未知、凭据就绪、空/截断引用和长名称/路径。深浅色桌面、390px 及矮窗下正文可滚动，
  标题与关闭可达；键盘、Escape、关闭回焦和清单位置正常。「更多」按原顺序只提供复制、
  启用或停用、移除配置，并通过原权限和确认流程执行。
- [ ] 满足检查条件时，从每次查看最多发一个绑定所见 Active 的检查 POST。详情可先于检查结束显示。
  核对启用的只读存储仍可被有权用户检查，无检查权限和已停用的存储均发零次 POST，后端直接请求
  的拒绝边界保持有效。以测试文件、Active、任务清单和诊断记录证明只进行有界读取并记诊断证据，
  无写入探测、媒体修改、配置发布或任务启动。
- [ ] 覆盖检查慢、连接失败、根目录不可读、缺失凭据、详情读失败、Active 并发变化和响应丢失。
  用户看到实际阶段和可行下一步；成功静默。关闭、快速换行、同项重开、较晚返回和切换账号或
  Active 不串结果。模拟首次核对看到旧证据或空记录、原请求稍后落库、再次核对读回新证据，
  验证核对期间合计零额外 POST。确认日志/界面不泄露凭据值或原始异常。

### 测试与交接

#### Developer — affected tests

更新现有 Storage 组件、API 和浏览器用例，替换手动入口断言，以真实点击、网络
请求次数和结果确认上述行为。用受控响应验证关闭、换行、并发和未知核对。保留添加、编辑、
复制、启停、移除与合法 OpenList 根路径的回归。

- 根目录运行 `python3 scripts/check_governance.py`、`git diff --check` 和
  `.venv/bin/python -m unittest tests.test_v2_storage_operations tests.test_storage_page_local_save`。
- 在 `web/` 运行 `npm run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts`、
  `npm run typecheck`、`npm run build` 和
  `npm run test:e2e -- --config=playwright.config.ts tests/e2e/storage-management.spec.ts`。
  交接记录候选 SHA、实际结果和发现的限制。

#### B — acceptance and full regression

独立审查完整 Base..候选。在 `web/` 运行
`npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`，
用真实 Python API、临时 SQLite 和临时 Local 根验证查看、记录读回、一次检查、关闭回焦和
添加/编辑回归。复验窄屏两种主题，核对回执丢失与 Active 并发的请求顺序。
自动触发会调用存储提供商并写入同修订诊断证据，按
[T4 共享门禁](docs/development-workflow.md#shared-full-regression-commands)跑适用全量回归
及安全、打包门禁后给出独立决策。

Base 验证通过 Storage API 20 项和 Web Storage 98 项，覆盖的是现有行为。

## Developer 交接 · 查看卡片自动只读检查

源码候选 `89a6144439c47f6e99518d90d606d5751fcf9cf7`；B 以 Task Base
`8ff06665283d8133d5e83a420a78c2029a28d6c7` 至该候选复核，其间仅有 Task 激活提交
`5f58af96`。未推送、未发布、未自签 PASS。

- **实现。** 查看卡片按定稿分为「基本信息」「引用情况」：状态/根路径/适配器能力（中文标签、
  未知如实）/凭据引用就绪，逐项库引用含已停用、真实总数与截断提示，正文单滚动区、窄屏长内容
  可滚、标题与关闭固定。删除卡片内整个检查区块与手动控件，「更多」仅保留复制、启停、移除。
  新增 `storage-detail-check.ts`：每次查看读取新鲜详情，确认对象、启用状态、`actions.check.available`
  及所见 Active 后，向原检查 API 提交至多一次只传 `expectedRevisionId/expectedVersion` 的 POST；
  配置与引用先可读，成功静默，失败按连接/根目录/凭据/Active/未知给短提示与下一步。在途与未知
  状态按账号、存储 ID、Active 绑定并跨关闭/重开复用；未知或 `retrySafe=false` 先通过详情 GET
  核对同对象同 Active 且晚于请求基线的证据，旧/空/读不到均零额外 POST；Active 变化读回原筛选
  清单。普通列表读取、筛选、翻页、「更多」、重渲染、主题切换零检查。同步四份 CURRENT 文档。
- **实际验证。** 根目录 `python3 scripts/check_governance.py` PASS、`git diff --check` 通过、
  `.venv/bin/python -m unittest tests.test_v2_storage_operations tests.test_storage_page_local_save`
  45 项通过。`web/` 下 `npm run test -- run src/features/storage/StorageManagementPage.test.tsx
  src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts`
  106 项通过（11.1 秒）；`npm run typecheck`、改动文件 `npx eslint`、`npm run format:check`、
  `npm run build` 通过。构建产物浏览器回归 `npm run test:e2e -- --config=playwright.config.ts
  tests/e2e/storage-management.spec.ts` 36 项通过（31.9 秒，含丢失回执零额外 POST、Active
  冲突读回、只读/停用零 POST、390x520 深浅色长内容滚动与截图）；真实 Python 弹卡
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`
  9 项通过（15.5 秒）。本轮测试执行合计约 4 分钟，低于本轮约 75 分钟开发时间的 30%。
- **剩余风险与分工。** Developer 未跑全仓 Web 套件、Python 全回归与 T4 打包/安全门禁，由 B
  按 T4 分配执行。真实后端的慢检查、回执丢失与 Active 并发顺序需 B 在 Python 验收中独立复核；
  截图位于 `web/test-results/`（已忽略，非持久证据），B 可复跑取得。未修改 API 路由、权限、
  Storage 适配器、数据库与添加/编辑/复制/启停/移除行为。

## B 复核 · FIX REQUIRED

```text
Reviewed: 8ff06665283d8133d5e83a420a78c2029a28d6c7..89a6144439c47f6e99518d90d606d5751fcf9cf7
Handoff: b073748abc6f25a187e253cc79053faaec493cc8
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

B 在该候选上重新构建 Web，并运行 `storage-dialog.python.spec.ts`，9 项通过。
独立浏览器复现使用同一构建、真实 Python API、临时 SQLite 与临时 Local 根。代理/服务端异常
由浏览器路由注入。6 个针对性场景复现下列验收缺口。原始记录、复现脚本和深浅色对照截图保存在
`.git/validation-evidence/89a6144439c47f6e99518d90d606d5751fcf9cf7/b-review-1/`。
当前候选退回修正，T4 全量及安全打包门禁在修正候选上完成。

### 本 Task 修正项

1. **P1 · 点击关闭即撤销尚未发送的检查。** 真实详情 GET 在弹卡退出动画开始后返回，
   仍发出 1 次检查 POST，预期为 0。让 `closeDetailCard` 在关闭动作发生时立即作废这次
   查看意图对新检查的准入，继续播放原退出动画。已发送的检查仍可收尾。用被延迟的真实 GET 在退出
   动画期间返回，验证零 POST、弹卡退出和焦点归还。
2. **P1 · 无法确认的响应和明确不可安全重试的结果都需要守住重发边界。** 真实 POST 成功落库后，
   代理将回执替换为 HTML 502，重开产生第 2 次 POST。同一修订的证据仍为
   `read_only_violation` 且 `retrySafe=false` 时，核对一次后再打开也会产生第 2 次 POST。
   在钩子中结合 HTTP 状态和可信错误码判断请求是否被明确拒绝，无法确定是否执行的 5xx
   按结果未知保留。只读核对时保留服务端禁止安全重试的约束，日期更新可说明当前证据，
   单独出现较新的不安全或仍未知证据不能解除重发限制。验收覆盖代理错误、原检查落库和
   同一不安全记录反复重开，核对期间零额外 POST。
3. **P1 · 会话恢复不能继承结束了的在途状态。** 检查返回 401 后，同一账号重新登录并点击
   原存储，页面一直显示「正在读取存储」，既无对应请求也无结果。让明确 401 拒绝结束旧请求，
   读取或恢复保留状态时验证其会话归属。仍未确认的旧在途请求只能按未知核对。覆盖同账号
   重新登录、换账号和旧请求迟到，重新查看时结果跟随实际请求。
4. **P1 · 检查后的详情读回发现新 Active 时立即处理。** 第一页的检查已在旧 Active 上完成，
   第二页发布新配置后才放回检查回执。第一页后续 GET 已读到新 Active，却忽略结果，原清单和
   弹卡仍无更新提示。该读回发现对象已变或 Active 不同后，标明已有资料的版本状态、提示关闭
   重看并刷新原筛选清单。下一次查看使用新版本，旧回执不能触发新版本的检查。用第二页真实
   保存发布、再送达旧回执的顺序验证。
5. **P1 · 按定稿恢复桌面双栏。** 在 1440 px 深浅色下，候选始终将「基本信息」「引用情况」
   上下堆叠，定稿在桌面左右并排、窄屏上下排列。把双栏和内容自适应高度限制在查看卡片，
   对照定稿的标题、根路径和引用层次。保留长内容单正文滚动，窄屏保持关闭可达。用桌面
   两种主题截图及 390 px 矮窗核对，添加/编辑和原清单布局沿用现有实现。

## Developer 交接 · 查看卡片修正轮

源码候选 `93e3c0d0e2f227c65d8cc2a7d4efc9e4b5d11837`;B 以 Task Base
`8ff06665283d8133d5e83a420a78c2029a28d6c7` 至该候选复核,其间为 Task 激活
`5f58af96`、上一候选 `89a61444`、B 的 FIX REQUIRED 记录 `b1be1a07` 与本轮实现
`93e3c0d0`。未推送、未发布、未自签 PASS。

- **实现(对应 B 修正项 1–5)。** 关闭动作即刻作废本查看意图对新检查的准入
  (`storage-detail-check.ts` 的 `withdraw`),退出动画期间到达的详情不再发 POST,已发检查
  照常收尾;检查拒绝结合 HTTP 状态与可信错误码判断,无法确定是否执行的 5xx/传输/格式错误
  保留为未知,未知与 `retrySafe=false` 记录只经本查看的详情 GET 只读核对,同 Active 更晚的
  安全证据才解除重发限制,较新的不安全或仍未知证据只更新说明,同一不安全记录反复重开
  零额外 POST;明确 401 结束旧请求(仅受地图身份栅栏约束,防止迟到结果污染后续尝试),
  跨会话读取或恢复的尝试重新归属会话,未确认的旧在途只能按未知核对,同账号重登与换账号
  各自独立;检查后的详情读回发现对象已变或 Active 不同时,保留已有资料、给出「存储配置
  已更新」提示并读回原筛选清单,旧回执不触发新版本的检查;查看卡片恢复定稿桌面双栏
  (784px、`1fr/1.13fr`,610px 以下单列),正文单滚动、窄屏关闭可达不变。
- **实际验证。** 根目录 `python3 scripts/check_governance.py` PASS、`git diff --check` 通过、
  `.venv/bin/python -m unittest tests.test_v2_storage_operations tests.test_storage_page_local_save`
  45 项通过。`web/` 下 `npm run test -- run src/features/storage/StorageManagementPage.test.tsx
  src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts
  src/shared/ui/rules-form-styles.test.ts` 128 项通过;`npm run typecheck`、`npm run format:check`、
  改动文件 `npx eslint`、`npm run build` 通过。构建产物
  `npm run test:e2e -- --config=playwright.config.ts tests/e2e/storage-management.spec.ts`
  38 项通过(两轮,约 33 秒;新增桌面双栏/窄屏堆叠与代理 502 回执两用例);
  真实 Python 弹卡 `npm run test:e2e -- --config=playwright.python.config.ts
  tests/e2e/storage-dialog.python.spec.ts` 9 项通过(15.6 秒)。本轮测试执行合计约 11 分钟,
  低于本轮约 75 分钟开发时间的 30%。
- **剩余风险与分工。** `storage-management.spec.ts` 的 PATCH-20261129-4 决策卡焦点断言
  (`focused`)在全量连跑时偶发失败:本候选全量 6 轮中 4 轮出现(每次视口变体不同,排除
  本轮新增用例后仍复现)、2 轮 38/38;未修改的 Base `b1be1a07` 全量 4 轮中 1 轮同样失败、
  3 轮通过;单跑该组用例两版均 3/3 通过。属既有偶发,与本 Task 改动无共用代码路径,
  B 可复跑裁定。未跑全仓 Web 套件、Python 全回归与 T4 打包/安全门禁,由 B 按 T4 分配;
  B 的六项复现脚本与桌面双栏截图需在本候选上重跑,真实后端慢检查、回执丢失与 Active
  并发顺序由 B 在 Python 验收中独立复核。未修改 API 路由、权限、Storage 适配器、数据库
  与添加/编辑/复制/启停/移除行为。

## B 复核 · 修正候选仍需修正

```text
Reviewed: 8ff06665283d8133d5e83a420a78c2029a28d6c7..93e3c0d0e2f227c65d8cc2a7d4efc9e4b5d11837
Handoff: a7db2d74
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

B 重建 Web 并复跑。Storage Python 45 项、Web 128 项、真实 Python 浏览器 9 项通过。上轮的
关闭动作后零 POST、代理 502 后只读核对、同账号重新登录、并发改名后清单读回、桌面深浅色双栏
均通过。在同一构建上复现以下剩余验收缺口。日志、对照截图和独立复现脚本保存在
`.git/validation-evidence/93e3c0d0e2f227c65d8cc2a7d4efc9e4b5d11837/b-review-2/`。
T4 全量及安全打包门禁待修正候选通过以上复验后完成。

### 本 Task 剩余修正项

1. **P1 · 同一标签刷新后仍须遵守不安全结果的重发限制。** 首次 POST 得到 `retrySafe=false`，
   关闭再查看只读核对同一证据。这时内存仍阻止重发，但 `writeRetained` 以已失败为由删除了
   保留记录。刷新同一标签页后再查看，同账号、存储和版本共产生第 2 次 POST。保留仍受限的记录，
   查看准入也核对当前详情里同 Active 的不安全证据。补真实浏览器刷新用例，核对后刷新、
   重开均零额外 POST，直到读到安全的新证据或明确进入其他 Active。
2. **P1 · 把权威读回交给当前卡片，并处理已移除对象。** 用延迟检查复现关闭后重开，
   当前弹窗复用了唯一 POST，检查后的 GET 已可读到声明能力，弹窗仍显示「暂无适配器能力声明」。
   原查看的读回回调只更新原查看。将结果交给当前使用同账号、同存储和同 Active 的查看。
   另用第二个标签页真实移除一个无引用的临时存储，第一标签页的检查后 GET 返回 404，
   旧卡无提示、清单无重读，关闭后仍能点开旧行。把此处确切的未找到纳入原筛选清单刷新和
   关闭后重选的恢复。分别覆盖重新打开、并发改名和并发移除，保持跨账号和跨 Active 隔离。
3. **P1 · 宽高样式只作用于查看卡片，并按内容收起。** 查看卡桌面双栏已符合定稿。
   1440×900 下短内容卡片在两种主题仍固定 792 px 高，正文底部大片空白。全局
   `.mf-modal-card-detail` 改宽，真实复制卡在同视口由 Base 的 680 px 变为 784 px。
   恢复共享宽度，给查看卡单独设置桌面宽度、内容自适应高度与视口上限，保留标题、关闭、
   窄屏和长正文滚动。回验查看短/长内容以及复制卡的 Base 外观。

## Developer 交接 · 查看卡片修正轮2

源码候选 `a7e257c6c55d02a5585bff1ebb232b8820798c3d`;B 以 Task Base
`8ff06665283d8133d5e83a420a78c2029a28d6c7` 至该候选复核,其间为 Task 激活
`5f58af96`、上一候选 `89a61444`、B 的 FIX REQUIRED 记录 `b1be1a07`、修正轮候选
`93e3c0d0`、交接 `a7db2d74` 与本轮剩余修正项记录 `59b92540`。未推送、未发布、未自签 PASS。

- **实现(对应 B 剩余修正项1–3)。** 修正项1:`writeRetained` 不再删除仍受重发限制的
  结论(failed/unknown 且 `retryBlocked`),刷新后按原结论、原基线还原;查看准入新增守卫,
  当前详情中同存储、同 Active、未过期且 `retrySafe=false` 的证据只被采纳为本查看的结论并
  持续限制重发,直到读到同 Active 的安全新证据或明确进入其他 Active。修正项2:检查后的权威
  读回交给当前使用同账号、同存储、同 Active 的查看,关闭后重开的卡片直接收到已证实的适配器
  能力;读回得到精确404时在打开的卡片给出「存储已不在当前配置中」并刷新原筛选清单,关闭后
  旧行不再可选;跨账号、跨 Active、已无打开查看时不投递,既有的会话与地图栅栏保持。修正项3:
  共享 `.mf-modal-card-detail` 恢复 Base `min(680px,100%)`,查看卡以
  `.mf-storage-detail-card` 单独桌面宽 `min(784px,100%)`、`height:auto` 与视口上限
  `calc(100dvh - 48px)`(720/420px 断点对齐共享层内边距),标题、关闭固定,正文单滚动,
  窄屏关闭可达;复制卡等其他 detail 卡回到 Base 680。触发点、权限、提示文案与四份 CURRENT
  文档的操作指引本轮未变,修正轮1的同步继续有效。
- **实际验证。** 根目录 `python3 scripts/check_governance.py` PASS、`git diff --check` 通过、
  `.venv/bin/python -m unittest tests.test_v2_storage_operations tests.test_storage_page_local_save`
  45 项通过。`web/` 下 `npm run test -- run src/features/storage/StorageManagementPage.test.tsx
  src/shared/api/storage-management-api.test.ts src/entities/storage/storage-management.test.ts
  src/shared/ui/rules-form-styles.test.ts` 132 项通过(含修正项1–2的4个新用例与1处保留断言);
  `npm run typecheck`、改动文件 `npx eslint`、`npm run format:check`、`npm run build` 通过。
  构建产物 `npm run test:e2e -- --config=playwright.config.ts
  tests/e2e/storage-management.spec.ts` 43 项通过(41.4 秒,含5个新用例:真实 `page.reload()`
  刷新后重开零额外 POST 并由其他 Active 解除、重开卡片收到读回能力、双标签真实移除后的
  404 提示与清单读回、桌面784/复制680几何、1440×560 视口上限与正文滚动);真实 Python 弹卡
  `npm run test:e2e -- --config=playwright.python.config.ts
  tests/e2e/storage-dialog.python.spec.ts` 9 项通过(16.1 秒)。另用 B 留在
  `b-review-2/` 的复现脚本在本候选上复跑真实 Python API + 真实 Chrome:
  `recheck.cjs` 六场景全过(不安全证据 `replayed:false`、刷新后 `replayedAfterReload:false`
  且 `checks:1`)、`follow-up.cjs` 的重开交接 `stillUnknown:false`、并发移除
  `warned:true, stillListed:false`、`copy-compare.cjs` 定格测量复制卡 680;记录保存在
  `.git/validation-evidence/a7e257c6c55d02a5585bff1ebb232b8820798c3d/developer-round2/`。
  本轮测试与构建门禁执行合计约 9 分钟,低于本轮约 65 分钟开发时间的30%。
- **剩余风险与分工。** 复现脚本按固定文件名输出,复跑刷新了 `b-review-2/` 下的候选与设计
  对照截图(`candidate-*`、`approved-*`、`close-before-detail.png`、
  `published-while-receipt-pending.png`、`unrelated-copy.png`),B 的 `.log` 与脚本未改动;
  `follow-up.cjs` 的 copyGeometry 未禁入场动画,中途取样测得666(=680×0.979),与 B 上轮
  768(=784×0.979)同源,以定格测量为准。Developer 未跑全仓 Web 套件、Python 全回归与 T4
  打包/安全门禁,由 B 按 T4 分配;真实后端的慢检查、回执丢失与 Active 并发顺序由 B 在
  Python 验收中独立复核。未修改 API 路由、权限、Storage 适配器、数据库与添加、编辑、复制、
  启停、移除行为。

## B 复核 · 产品验收通过，回归断言待同步

```text
Reviewed: 8ff06665283d8133d5e83a420a78c2029a28d6c7..a7e257c6c55d02a5585bff1ebb232b8820798c3d
Handoff: 9f004a89
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

B 独立回验了退出动画期间零 POST、502 后只读核对、不安全结果在同一标签刷新后零重发、
401 后重登、在途重开读回能力，以及双标签并发改名和移除。桌面深浅色双栏、短内容高度、
390×520 正文滚动与关闭回焦通过，复制卡宽度为 Base 的 680 px。Local、SMB、OpenList
和 R2 用隔离夹具验证字段及适用的检查准入。

- Web 静态检查和生产构建通过。Vitest 1863 项、真实 Python 浏览器 9 项通过。
  Web Playwright 全量 327 项中 326 项通过，1 项为下述断言。
- Python 全量 2395 项中 2386 项通过，按环境跳过 7 项。1 项失败源于 B 规划稿的
  测试职责标题格式，已改为模板标题，复跑通过。另一项为并行负载下的文件传输心跳断言，
  相关 Python 代码和用例与 Base 一致，候选上隔离复跑通过。两项原始失败均已保留。
- wheel 源码外安装、Docker 发布安全与四服务重启故障验证通过。Docker 初跑的 macOS 默认
  临时目录无法挂载，改用 Colima 可访问的临时目录后通过。

证据在 `.git/validation-evidence/a7e257c6c55d02a5585bff1ebb232b8820798c3d/b-review/`。

**剩余修正 · 跨页面浏览器回归。** `web/tests/e2e/page-transition.spec.ts` 中
「same-page card open and close never replays the main-page entry」最后仍要求所有
非 GET/HEAD 请求为零，实测只有两次预期的
`POST /api/operations/storage-management/storage/local-media/check`。
保留自动化和存储的页面进场动画断言。每次打开存储卡等待该次检查确认返回，再关闭；
断言两次查看各产生一次该检查，且没有其他命令。B 在独立副本改用此断言，使用同一候选
构建复跑该用例通过，见 `transition-proof.log` 与 `page-transition-proof.patch`。
提交测试修正后，B 核对范围并复验跨页面浏览器回归。

## Developer 交接 · 跨页面浏览器回归修正

源码候选 `e383bf6df526a1c7a0edc17409c1499cfddf0ef3`；B 以 Task Base
`8ff06665283d8133d5e83a420a78c2029a28d6c7` 至该候选复核，其间在前序产品候选
`a7e257c6c55d02a5585bff1ebb232b8820798c3d`、交接 `9f004a89` 与 B 复核记录
`d675e519` 之后仅新增本轮测试断言修正 `e383bf6d`。未推送、未发布、未自签 PASS。

- **实现。** 更新 `web/tests/e2e/page-transition.spec.ts` 中「same-page card open and
  close never replays the main-page entry」：保留自动化与存储页面的进场动画断言，
  每次打开「本地媒体」存储查看卡片时等待 `POST
  /api/operations/storage-management/storage/local-media/check` 确认返回（`ok()`）后再关闭，
  并断言两次查看合计仅发出这两次检查请求，未提交其他写命令。未修改 `web/src/`、
  后端代码、API 契约、权限、数据库或 `config/alist.json`。
- **实际验证。** 根目录 `python3 scripts/check_governance.py` PASS、`git diff --check` 通过。
  `web/` 下 `npm run format:check`、`npx eslint tests/e2e/page-transition.spec.ts`、
  `npm run typecheck` 通过；`npm run test:e2e -- --config=playwright.config.ts
  tests/e2e/page-transition.spec.ts` 12 项全数通过（48.9 秒，使用现有 `web/dist` 构建产物）。
  本轮检查与测试执行合计约 1.2 分钟，占本轮约 8 分钟开发时间的 15%，低于 30%。
- **剩余风险与分工。** 本轮仅在测试层面同步既有跨页回归断言；全量 Web Playwright
  复验与本候选的最终范围核对及 T4 验收决策仍由 B 负责。
