# Task PATCH-20261201-4 — 存储管理复制、启用、停用与移除弹卡

用户授权激活本独立修复，随后明确「启用」也改为弹卡；本 Task 改按离线稿 V5 复核。
Developer 按本 Task 修正，完成受影响验证后交 B 独立复核。
[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)；不重开 Slice 39、50、60。

```text
Task ID: PATCH-20261201-4
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

激活前 `main` 与 `origin/main` 同指上述 Base，工作区仅有本 Task 草案，暂存区干净，治理检查通过。
上一独立修复的验收保留在 [PATCH-20261201-3](https://github.com/kentinya/mediaflow/blob/3874cf5193cf5c979e9887a97c5cbb209594b7de/TASK.md)。
设计参考：本机 `.git/validation-evidence/patch-20261201-4-offline-design-v5/MediaFlow-存储管理-复制启停移除-离线设计稿-V5.html`；
SHA-256 `234ac9a060dfda7f5cd29f5662a71c2d30e809b557a0a6488d6a960d1d36ed44`。HTML 不是产品资产。

### 目标与当前缺口

在 `/storage` 的「更多」菜单内，复制、启用、停用、移除都在原列表上完成：复制走添加存储的四步表单；
启用、停用和移除用居中确认卡；确认成功后只在右上角短暂提示。失败、竞态或回执未知就在对应卡片处理。

Base 的 [StorageManagementPage](web/src/features/storage/StorageManagementPage.tsx) 用单独两字段卡复制，
启停随菜单提交，移除使用 `window.confirm`；错误主要落在页级横幅，未知启停误走移除核对。
Base 的 [复制命令](mediaflow/application/configuration_objects.py) 只替换源配置的 ID 和名称，
会沿用源启用状态。常驻成功提示是旧离线稿的表现，不作为现网缺陷；本 Task 不替换添加/编辑已有的结果提示。

依据：[REQ-STO-004/005](docs/requirements.md#storage-requirements)、REQ-WEB-001/004–006、REQ-API-002、
[V2-UX-007/008](docs/v2-requirements.md#current--v2-dialog-readability-and-navigation-experience-slice50-pass--closed)、
V2-STO-001、V2-AUTH-003；[存储管理旅程](docs/product-experience.md#storage-management-and-root-recovery)
与 [checked Active 边界](docs/architecture.md#configuration-authority-and-runtime-binding)。

### 实施步骤

1. **复制入口与表单。** 从所选行读取已有 `GET /api/storages/{id}/edit` 的脱敏投影，校对精确 Active。
   以复制模式复用 `StorageEditCard`（基本信息 → 连接配置 → 高级设置 → 确认）、字段校验、退出保护及响应式排版。
   预填源设置、`名称（副本）` 与可改的新 ID（有界检查 `-copy`、`-copy-2` 等，不以当前分页为唯一依据；
   后端最终判定冲突）。复制表单锁定为停用，保存后可从副本行的「更多 → 启用」确认启用。保持原始 OpenList 根路径值；
   类型切换重置旧类型的 Provider 参数，不携带凭据值或库引用。
2. **一次 checked Save。** 在现有 `POST /api/storages/{id}/copy` 增补严格允许的表单候选，
   旧 ID/名称请求及响应保持兼容。新模式由服务端固定副本为停用，校验源、目标及精确 Active
   （修订 ID、序号、摘要），同类型保留源未露出的受支持选项并应用显式修改或清除，
   换类型只用新类型合法选项。复用现有 `save_storage`、适用检查、原子发布、运行时绑定与脱敏审计；
   不另造发布通道。无权限、重复 ID、非法字段或检查失败时不发布，输入保留并定位修正。
3. **启用、停用和移除确认。** 复用现有居中卡片和启停/移除 API，显示目标名称、ID 与影响。
   启用只恢复配置的可用状态，不套用停用的引用门槛，不自动扫描、整理或改动文件；
   仍由后端校验权限、配置及适用检查。停用保留配置且阻止启用库的引用，移除只移配置且阻止任何库引用
   （包括已停用的库）。卡内交代拒绝原因、当前状态和下一步：启用校验失败按原因修正配置；
   停用可改绑或停用对应库，移除必须解除引用。取消、Escape、遮罩关闭不提交。
4. **并发与核对。** 按账号、动作和目标隔离在途/未知提交；防连点、旧响应串卡与关闭重开误发。
   Active 过期先重读，复制显示当前源差异并允许采用当前设置或保留输入，再明确保存；
   源不存在或权限不足不提交。启停/移除重读对应对象和适用引用；仍需操作时才重新确认。
   回执未知时先按精确目标 ID 和同一当前 Active 读回：复制核对候选与目标，启停核对各自的目标状态，
   移除核对对象缺失；不能用有限页没找到、读回失败或一次较早的相同状态推断原请求结论。
   若只能确认当前状态，就只报告当前状态；尚不能排除原请求在途则保留核对入口，不重发。
5. **成功反馈与返回。** 确认操作成功后退出到列表并刷新当前筛选/页；使用 V5 右上角绿色勾消息，
   约 4 秒自动消失，不占列表布局，不抢焦点。同页新消息替换旧消息并重新计时。
   列表刷新失败单独给出读回入口，不撤销或重新提交已成功操作；回焦到原行，移除后回焦到合理的邻近控件。
   最终验收后按实际结果更新当前旅程/要求，不改 Slice、Roadmap 或 Progress。

### 验收标准

- [ ] 复制和添加的四步字段及布局一致。预填身份、连接、根路径、只读与高级设置，回退保留输入，
  新副本保存为停用；覆盖 Local、OpenList 空根与 `/`、SMB/R2 等 Provider 特有字段、类型切换和 ID 冲突。
  仅最后保存发布一份副本；源配置、库引用、媒体文件、已有 Tasks 与 pins 不变。
- [ ] 启用/停用/移除对正确的行展示影响，只有确认才发送一个写请求。验证已停用配置和新副本可从行菜单启用，
  启用不受停用引用门槛阻止，校验失败时仍停用；启用引用阻止停用、停用引用仍阻止移除、拒绝后可读回。
  服务端权限和引用判定不放松，已通过的「查看」自动只读检查不变。
- [ ] 双会话换版、来源删除、依赖检查失败、读回失败、丢回执及原请求晚完成都可区分；
  草稿保留，失败不报成功，不从旧清单误判，不自动重发或重复发布。
- [ ] 四种已确认成功均为右上角短消息；启停刷新后状态和菜单项一致。桌面及 390/320 px 无溢出、无列表跳动。
  深/浅色、键盘回焦、忙碌和减弱动效可用；无常驻成功横幅，错误和未知反馈不自动消失。

### 验证分工

**Developer — 新增／修改与直接受影响测试**

- 仓库根目录：`.venv/bin/python -m unittest discover -s tests -p 'test_storage_page_local_save.py'`；
  `.venv/bin/python -m unittest discover -s tests -p 'test_v2_storage_operations.py'`。
  覆盖旧/新复制请求、精确 Active、停用副本、启用校验及拒绝后的原状态、权限、引用和零物理变更。
- `cd web`：`npm run test -- run src/features/storage/StorageManagementPage.test.tsx src/entities/storage/storage-form.test.ts src/shared/api/storage-management-api.test.ts`；
  `npm run typecheck`；`npm run test:e2e -- tests/e2e/storage-management.spec.ts`。
  覆盖实际入口、四步输入、确认次数、四种操作的关闭重开与回执核对、失败/晚回执和 Toast 超时；
  新测试加入相应现有套件。
- `python3 scripts/check_governance.py`、`git diff --check` 与变更文件的格式/静态检查。

**B — 独立验收与完整回归**

- 在候选生产 Web 资产和临时 SQLite/媒体根上，从真实菜单验收复制、启用、停用、移除及邻接的查看/添加/编辑；
  `cd web && npm run build && npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`。
  真实成功与失败查 Active/审计/零文件写入；并行会话和丢回执用受控请求复验，桌面与窄屏留图。
- T4：按 [共享全量门禁](docs/development-workflow.md#shared-full-regression-commands) 对精确候选运行
  适用的 Python/Web/原生/打包和安全验收；记录实际结果。不访问用户媒体、真实远程 Storage 或生产数据库。

### 不做

不重做列表、查看、添加或编辑旅程，不改启用 API 语义、自动化和整理规则页、共享通知系统或 OpenList 适配器；
不新增 API 路由、数据库字段、运行时配置格式或物理文件操作。

## Developer 交接

源码候选：`ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..bc7f6a3331ec27a5556dc88b26a2fa520bc819a7`。
实现 Head 为 `bc7f6a3331ec27a5556dc88b26a2fa520bc819a7`；未推送、未发布、未自签 PASS。

- **实现。** 复制从 `More` 菜单复用四步 `StorageEditCard`，带入当前源配置并生成可修改的新 ID 和
  `名称（副本）`；副本由后端固定停用。`POST /api/storages/{id}/copy` 继续兼容旧
  `newStorageId/name` 请求，并接受严格字段的单次 checked 候选；同类型保留未展示的受支持源选项，
  切换类型使用新类型选项。停用/移除改为居中确认卡，打开时读取对象、引用及精确 Active，确认后才发送
  原 API 请求；旧 Active、来源变化、引用拒绝、未知回执和按目标 ID 的核对均留在对应卡内。三种已确认
  成功使用右上角 4 秒短提示，不回放成功请求。
- **实际验证。** 根目录 `python3 scripts/check_governance.py` PASS、`git diff --check` 通过；
  `.venv/bin/python -m unittest discover -s tests -p 'test_storage_page_local_save.py'` 26 项通过；
  `.venv/bin/python -m unittest discover -s tests -p 'test_v2_storage_operations.py'` 20 项通过。
  `web/` 下指定 Vitest 3 个文件 124 项通过，`npm run typecheck`、指定文件 ESLint/Prettier、
  `npm run build` 通过；`npm run test:e2e -- tests/e2e/storage-management.spec.ts` 44 项通过
  (43.5 秒)。构建产物为 `dist/assets/index-BKiPDtQU.css` 与
  `dist/assets/index-CqumF1ao.js`。本轮验证执行约 3.5 分钟，低于本轮约 28 分钟开发时间的 30%。
- **剩余风险与分工。** Web E2E 使用仓库本地 fake API，真实 Python/SQLite/Worker、生产 Web 截图与
  全量 T4 回归、打包和安全门禁仍需 B 独立验收。生产构建保留既有的大 chunk 警告；没有已知功能失败。

## B 独立复核 — FIX REQUIRED

复核 `ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..bc7f6a3331ec27a5556dc88b26a2fa520bc819a7`，
交接 `3636e2152bf9b2f2fb9daaf460e770c47d88a807`。原复核按 V4；按用户后续确认的 V5，
「启用弹卡超出范围」不再成立，改按下述启用语义复验。Base 与 T4 不变。

1. **P1 — 保留未知意图和只读核对。** 按账号、动作和精确目标保存在途／未知提交及其原始 Active；
   关卡重开只能恢复核对，不能再提交。复制还需保留已提交的目标 ID 与候选；异步结果只更新原账号和意图。
   核对必须绑定同一精确 Active；读回失败（包括不能证明对象缺失的通用 404）不得报已移除，
   也不能仅因较早的状态或无关版本变化而放开重发。补覆盖四种操作的关闭重开、原请求晚完成、
   核对途中关闭或切换目标、无关 Active 换版和通用 404。
2. **P1 — 给出未占用的复制 ID。** 按精确 ID 有界检查 `-copy`、`-copy-2` 等，不限于当前清单页；
   建议仍可修改，后端继续拒绝保存时的竞态冲突。覆盖默认 ID 已保存和被其他分页／筛选隐藏的情况。
3. **P1 — 恢复旧 Copy API 语义并校验新候选。** 旧 `newStorageId/name` 请求沿用源启用状态，
   仅新表单候选固定停用。先验证完整候选再读取响应目标 ID；缺字段或非法字段返回可修正的输入错误，不能误报 404，
   也不发布任何后继。补旧/新请求和无发布断言。
4. **按 V5 验收启用。** 保留居中确认卡和原启用 API，不把启用混入停用的引用判断或结果核对。
   补从停用行及新副本进入、取消零提交、确认成功、校验失败和回执未知的覆盖。

**B 实测。** 治理检查、`git diff --check ff8a1ddf..3636e215` 与生产构建通过（保留既有 chunk 提示）。
`web/` 的 `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`
通过 9 项既有查看、添加和编辑场景；mock 浏览器用例（复制恢复、三种成功提示）通过 2 项。
在同一生产构建上用受控 mock 响应复现：复制、停用、移除回执未知后各可重发同一请求；
无关换版加通用 404 错报「已不在」，按 ID 读回仍为 200；成功复制后重开仍建议 `nas-media-copy`；
点击启用先弹新确认卡。隔离 Python API 对照：Base 旧请求的副本启用，候选的副本停用；
新请求缺 `storageId` 返回 404 `not_found`，Active 未变化。
本机证据位于 `.git/validation-evidence/bc7f6a3331ec27a5556dc88b26a2fa520bc819a7/b-review/`。
剩余全量、真实生命周期验收与打包/安全门禁由 B 对修正候选执行。

## Developer 返修交接 — 2026-12-02

源码候选：`ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..649461d0d745ec37cf179a921df14f06cf7b7eea`。
实现 Head 为 `649461d0d745ec37cf179a921df14f06cf7b7eea`；未推送、未发布、未自签 PASS。

- **未知意图与核对。** 复制、启用、停用和移除按账号、动作、精确目标和原 Active 保存未确认意图；
  关闭重开后只恢复原候选与核对入口，不重发。复制保留目标 ID、候选及源表单。异步回执按原账号、
  关卡与意图更新。核对用前后两次 Active 读取夹住按 ID 的详情读取，要求同一 Active 且与提交基线
  不同；普通 404、读回失败、无关换版或较早状态不确认移除/复制成功。
- **复制 ID 与 API。** 按完整 Active 清单分页精确检查 `-copy`、`-copy-2` 等，不使用当前筛选页；
  检查失败时不提供未验证 ID。旧 `newStorageId/name` 复制恢复源启用状态；严格表单候选固定停用。
  新候选先进入 checked 命令校验，再读取响应目标 ID；缺字段或非法字段返回可修正的 400，
  旧 Active 和物理 Storage 不变。启用继续使用居中确认卡和原启用 API。
- **实际验证。** `python3 scripts/check_governance.py` PASS、`git diff --check` 通过、
  Python compileall 通过；Ruff 对三个变更 Python 文件格式/静态检查通过。
  `.venv/bin/python -m unittest discover -s tests -p 'test_storage_page_local_save.py'` 27 项通过；
  `.venv/bin/python -m unittest discover -s tests -p 'test_v2_storage_operations.py'` 20 项通过。
  `web/` 下指定 Vitest 3 个文件 127 项通过；TypeScript typecheck、变更文件 ESLint/Prettier、
  `npm run build` 通过。生产产物为 `dist/assets/index-BKiPDtQU.css` 与
  `dist/assets/index-CyD-61KI.js`；保留既有大 chunk 警告。
  `npm run test:e2e -- tests/e2e/storage-management.spec.ts` 最终 44/44 通过（43.7 秒）。
  同一套件首次完整运行时 dark/390x520 焦点断言 43/44，该单例立即复跑通过，最终源码完整复跑全部通过。
- **验证用时。** 返工复现与最终测试命令累计约 3 分钟，低于本轮开发时间的 30%。
- **剩余风险与分工。** 既有 Web E2E 使用仓库 fake API；真实 Python/SQLite/Worker 生命周期、生产
  Web 截图、全量 T4、打包与安全门禁由 B 对最终候选独立验收。没有已知功能失败。

## B 返修复核 — FIX REQUIRED

候选 `ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..649461d0d745ec37cf179a921df14f06cf7b7eea`，
交接 `639ed9b6`。保持原 Base、V5 和 T4。本轮剩余阻断：

1. **P1 — 已生效的移除回执丢失后无法核对。** 真实 Python API 已返回 DELETE 200，Active 序号增加一次，
   按 ID 的编辑投影返回 `404 storage_not_found`，但卡片始终把详情读取的 404 视为不明；关闭后清单读到
   新 Active 并移除该行，核对入口也消失。使用已有按 ID 读回区分明确的对象不存在与通用 404/权限/读回失败，
   将明确缺失与稳定的精确 Active 对账；只报告当前已无该配置，不推断原请求的结果。
   在未核对前给出不依赖原行存在的只读入口。补真实 DELETE 成功但丢回执、关闭后行消失仍可核对、
   通用 404 及两次 Active 读回不一致；全程不再发 DELETE。
2. **P1 — 非法表单候选仍可发布副本。** 缺 `storageId` 已正确返回 400，旧请求状态也已兼容；
   但空 `name`、字符串 `enabled`、同类型复制的未知选项空值各返回 200 并推进 Active。
   在配置投影、固定停用和合并/清除选项之前校验新候选的原始字段与 Provider 选项键。
   仅允许合法可清除选项的 `null`；合法布尔输入仍固定保存为停用；旧请求不变。
   补三例 400、Active 不变和目标不存在。
3. **P1 — 启用仍误套停用引用门槛，卡内读回也不完整。** 受控读取返回截断引用且已显示的库均停用时，
   启用卡禁用「确认启用」并声称仍有启用引用；初次投影短暂 503 时文案要求重读，却无入口。
   明确区分启停目标，启用不以引用截断或停用条件阻止确认；为可恢复的预读失败提供有效的卡内重读，
   读取成功并获操作确认后才提交。补启用引用截断、首次读取失败后重读与取消零提交覆盖。

**B 实测。** 治理检查与候选差异空白检查、`npm run build` 通过（保留 chunk 提示）。两套受影响
Python unittest 27+20 通过，指定 Vitest 127 通过，`storage-dialog.python.spec.ts` 9 项通过。
在生产资产＋真实 Python/临时 SQLite 中验证正常复制（停用且下次建议 `-copy-2`）、启用、停用、移除和
右上角提示；各操作只写一次，启用取消不写。受控浏览器中，四种未知回执关闭重开后均未再发写请求，
无关换版加通用 404 不再误报已移除；真实移除回执丢失仍无法核对。API 独立复验确认上述非法发布。
原始日志、复现脚本和截图在本机
`.git/validation-evidence/649461d0d745ec37cf179a921df14f06cf7b7eea/b-review/`。
有已证实阻断，本轮未跑全量 T4 和打包/安全门禁；仍由 B 对下一修正候选执行。

## Developer 返修交接 — FIX REQUIRED 第 2 轮

源码候选：`ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..c5de866b951886acea1f6488371f936794162e1d`。
实现 Head 为 `c5de866b951886acea1f6488371f936794162e1d`；未推送、未发布、未自签 PASS。

- **移除核对。** 未知移除按原目标 ID 读取编辑投影，以 `storage_not_found` 区分通用 404；
  前后两次 Active 相同且相对提交基线已变化时，只报告“当前配置中已无该存储”。
  未核对意图在对应行消失后仍从页面级只读入口进入，确认按钮保持禁用，全程不重发 DELETE。
- **启用核对。** 启用不再应用停用引用门槛，引用截断不影响确认启用；初始 Active/对象投影读取失败时，
  卡内提供“重新读取”，只有读取成功后才可明确确认。取消不发送写请求。
- **复制校验。** 严格表单候选先校验原始 ID、名称、类型、根路径、布尔字段及 Provider 选项键；
  未知空选项、空名称和字符串布尔值均在投影、固定停用及合并前返回 400。旧
  `newStorageId/name` 请求保持原语义，合法新候选仍发布为停用。
- **实际验证。** 根目录治理 PASS、`git diff --check`、compileall 通过；Ruff 对两个变更 Python 文件
  格式/静态检查通过。`test_storage_page_local_save.py` 28 项、`test_v2_storage_operations.py`
  20 项通过。`web/` 指定 Vitest 3 个文件 130 项通过；TypeScript typecheck、变更文件
  ESLint/Prettier 通过。`npm run build` 通过，生产产物为 `index-BKiPDtQU.css` 与
  `index-zYPrdqw7.js`，保留既有 chunk 警告。`storage-management.spec.ts` 44/44 通过（43.5 秒）。
  首次定向 Vitest 的 2 项失败来自测试夹具/关闭动画等待，修正后全量指定集合通过。
- **验证用时。** 本轮全部测试、静态检查与构建约 3 分钟，低于本轮开发时间的 30%。
- **剩余风险与分工。** fake API 浏览器回归已覆盖真实菜单入口；真实 Python/SQLite/Worker 生命周期、
  生产 Web 截图、全量 T4、打包与安全门禁仍由 B 对上述候选独立验收。没有已知功能失败。

## B 第三候选复核 — FIX REQUIRED

候选 `ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..c5de866b951886acea1f6488371f936794162e1d`，
交接 `cf4849d3`。上轮三个阻断已复验通过；Base、离线 V5 和 T4 不变。剩余阻断：

1. **P1 — 并发后目标已启用，重读仍允许重复发布。** 会话 A 打开启用卡，会话 B 先启用同一存储
   （200，Active 2→3）。A 确认收到过期拒绝（409），点击「读取当前状态核对」后卡片已显示「已启用」，
   但仍允许「确认启用」，再点返回 200 并把 Active 从 3 推到 4。对齐精确 Active 后，以当前投影判断
   原意图是否仍需执行：已是目标状态就报告当前状态，不再提交；仍需变更才重新确认。
   补双会话启用与停用覆盖，断言重读后无第二个后继。
2. **P1 — 复制回执丢失后的核对会误判，也可能失去入口。** 复制 OpenList 时清空原来为 13 秒的
   请求超时，真实复制返回 200 但回执丢失；按 ID 读回副本停用、超时为正确的默认值 60 秒，
   核对却把提交中的 `null` 和规范化后的 `60` 按原字面比较，报候选不匹配。关闭后若另一个操作移除
   复制源，副本仍在，但没有核对入口。按实际保存语义对比编辑投影与原提交意图（覆盖显式清除、默认值、
   保留项和真实差异），并提供不依赖源行存在的只读入口；继续按原目标 ID 和同一精确 Active 核对，
   不推断原请求成功、不自动重发。补真实丢回执、源被移除时仍可核对和同 ID 内容确有差异的覆盖。
3. **P1 — 窄屏确认卡截断当前位置。** 真实 Local 路径在 390/320 px 视口的启用卡内超出内容区并被
   裁切；文档级无横向滚动并不能发现该问题。让启停/移除卡中的长位置值在卡内完整换行，
   用 390/320 px 下的长路径和正文可读性回归确认。

**B 实测。** 治理、候选差异空白检查、Python 静态检查、样例加载与 Web 生产构建通过（保留既有
chunk 提示）；真实 Python 的相邻查看/添加/编辑浏览器测试 9 项通过。独立 API 验证新复制拒绝非法字段且
不发布后继，旧请求兼容、新候选固定停用。真实 Python/SQLite＋生产 Web 验证四种正常成功各写一次、
启用取消不写、实际移除成功但丢回执时原行消失仍可核对；受控浏览器验证四种未知回执关闭重开均不重发、
通用 404 不误报移除、启用首读 503 可重读、截断引用不拦启用。上述三个阻断均有独立脚本、日志或截图；
本机证据位于 `.git/validation-evidence/c5de866b951886acea1f6488371f936794162e1d/b-review/`。
本轮启动的 Python/Web 全量测试只留原始日志，不作为本候选验收通过的依据。因已证实阻断，未运行打包和
Docker 安全门禁；由 B 对修正候选继续完成 T4。

## Developer 返修交接 — FIX REQUIRED 第 3 轮

源码候选：`ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..5c966b784eadd63585c6ff530b591f756903c85e`。
实现 Head 为 `5c966b784eadd63585c6ff530b591f756903c85e`；未推送、未发布、未自签 PASS。

- **并发后的状态意图。** 启停确认卡以重新读取的同一 Active 对象状态判断意图是否已满足；并发操作已达到
  目标状态时只显示当前状态，确认按钮固定禁用，不再发布后继。启用、停用均覆盖“另一会话先完成”的重读路径。
- **复制回执核对。** 未知复制保留源投影、目标 ID、候选与提交时 Active；源行消失后，页面级
  `核对复制结果` 入口仍可打开原意图。核对按实际保存语义处理显式清除后的 Provider 默认值、同类型保留项、
  未展示选项、固定停用和真实内容差异；只在目标 ID、候选与同一当前 Active 一致时报告核对结果。
- **窄屏卡内位置。** 启停/移除卡中的当前位置允许在卡内任意换行；390/320 px 真实 More 菜单入口检查正文
  位于卡内、无自身横向溢出并实际形成多行。
- **实际验证。** 根目录治理 PASS、`git diff --check` 通过。`test_storage_page_local_save.py` 28 项、
  `test_v2_storage_operations.py` 20 项通过。`web/` 指定 Vitest 3 文件 134 项通过；TypeScript typecheck、
  变更文件 ESLint/Prettier 通过。`npm run build` 通过，生产产物为
  `dist/assets/index-DDB4pUlQ.css` 与 `dist/assets/index-D2o7WA0X.js`，保留既有大 chunk 警告。
  `storage-management.spec.ts` 最终 46/46 通过（44.5 秒）。首轮完整 E2E 的既有 44 项通过，新增窄屏
  2 项因测试误把 `line-height: normal` 解析为数值而失败；修正断言后两项复跑及完整 46 项均通过。
- **验证用时。** 测试、静态检查与构建累计约 2 分 20 秒，低于本轮约 11 分钟开发时间的 30%。
- **剩余风险与分工。** Web E2E 使用仓库 fake API；真实 Python/SQLite/Worker 生命周期、真实 Provider
  默认值/清除后的复制对账、截图、全量 T4、打包与安全门禁由 B 对上述候选独立验收。没有已知功能失败。
