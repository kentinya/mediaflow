# Task PATCH-20261201-4 — 存储管理反馈与确认弹卡返修

用户要求打回同一独立 Task：补编辑成功通知，缩小移除、停用、启用确认卡。
按 [Development Workflow](docs/development-workflow.md#7-task-execution-and-review) 返修；
不重开 Slice 39、50、60。

```text
Task ID: PATCH-20261201-4
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER RETURNED SAME TASK FOR CORRECTION
```

返修前 `main` 位于 `68b5a36fb05b94d11334b9e7111e07ac000479bc`，工作区与暂存区干净，
工作区和 Git 可写，治理检查通过。原范围、实现与验收记录保留在
[交接](https://github.com/kentinya/mediaflow/blob/72bd3890/TASK.md)和
[前次验收](https://github.com/kentinya/mediaflow/blob/68b5a36f/TASK.md)，原 Task Base 不变。
沿用离线 V5 的确认语义与反馈样式；本轮以紧凑确认卡为准，不改四步表单。

## 目标与缺口

在 `/storage` 编辑现有存储，确认保存成功后回原列表，并像复制、启停、移除一样显示短暂右上角提示；
打开「更多 → 启用／停用／移除配置」，看到紧凑的居中确认卡，不是详情页尺寸。
B 用真实 Python/临时 SQLite 与生产 Web 资产复现：编辑启用项无成功通知，编辑停用项出现常驻
「已保存」横幅；三张确认卡在 1440×900 均为 680×792 px。

依据：[REQ-STO-004/005](docs/requirements.md#storage-requirements)、REQ-WEB-004–006、REQ-API-002、
[V2-UX-007/008](docs/v2-requirements.md#current--v2-dialog-readability-and-navigation-experience-slice50-pass--closed)、
V2-STO-001、[存储管理旅程](docs/product-experience.md#storage-management-and-root-recovery)和
[checked Active](docs/architecture.md#configuration-authority-and-runtime-binding)。

## 实施步骤

1. 在 [StorageManagementPage](web/src/features/storage/StorageManagementPage.tsx) 将已确认成功的 Edit
   接入现有 `showStorageToast`，例如「已保存存储『名称』。」；停用项可在同一短提示内注明「仍为停用」，
   不生成编辑专用常驻横幅。保留 checked Save、原筛选／页、列表刷新和回焦；添加与复制不改。
   校验拒绝、冲突或回执未知继续留在原恢复路径，不误报成功；保存已确认后若列表刷新失败，只重读列表。
2. 给 `StorageLifecycleConfirmCard` 使用仅作用于存储启停／移除的紧凑样式，
   参考既有放弃表单确认卡的宽度（桌面最大约 520 px），正文正常时按内容收高。
   移动端覆盖共享详情卡的竖向拉伸；长路径、名称和 ID 可换行，正文超高时只滚动正文，
   标题、关闭与底部操作保持可达。保留对象身份、位置、当前状态、库引用和操作影响；
   拒绝、加载、未知、只读核对及其按钮不得因紧凑而隐藏。不要改共享弹卡默认尺寸。
3. 补对应回归；通过后按实际结果同步当前产品旅程及 V2 要求，不改 Slice、Roadmap、Progress。
4. **已复验通过。** 编辑保存已确认但列表 GET 失败时，右上角提示与只读刷新入口必须同时可见。
   将存储页提示与 inventory 成功分支解耦，继续限定在同一已认证的页面上下文内；不创建第二个提示或计时器，
   不改变保存与刷新命令。给现有“编辑成功后刷新失败”回归补断言：即时 503 下提示仍可见并按原时限消失，
   点击刷新只发 GET，PUT 始终只有一次。编辑失败／未知仍不提示成功。
5. **最新返修仅修正文换行。** 停用／移除被引用阻止时，长库名与 ID 要在确认卡正文换行；正文只需纵向滚动。
   将换行规则限定在存储确认卡正文（含阻塞引用列表和错误文本），不要裁切或省略，也不改共享弹卡和引用判定。
   在 390／320 px 矮窗补真实入口回归：带无空格长名称的引用完整换行，正文没有横向滚动，确认仍禁用、取消可达。
   保持已通过的编辑提示和三卡正常尺寸。

## 验收标准

- [x] 从真实编辑入口保存启用项与停用项，各只发送一次写请求、读回正确行及状态。
  成功只出现一次右上角绿色勾短提示，约 4 秒自动消失，不抢焦点、不撑开清单、不要求点「知道了」。
  保存失败／未知无成功提示，保留原纠错和核对；保存已确认后读表失败不截断提示，提示与只读刷新入口同时可见，
  刷新不重复提交。
- [ ] 桌面三卡从稳定内容看不再是 680×792 px 的大卡：短内容不留大块空白，
  居中且接近现有紧凑确认样式。390／320 px 与矮窗不横溢、不铺成全高的大空卡；
  深浅色及键盘下，长路径与标识完整可读，长引用／错误可滚动，确认、取消和核对可达。
  查看及添加／编辑／复制表单尺寸不变。
- [ ] 三卡只在明确确认后提交；取消、Escape、遮罩不写。引用阻塞、权限、精确 Active、未知回执只读核对、
  不重放及原行／邻近控件回焦保持；没有媒体文件改动或新的后台工作。

## 验证分工

### Developer — 新增／修改与直接受影响测试

- `cd web && npm run build && npm run test:e2e -- tests/e2e/storage-management.spec.ts`：补引用阻塞时正文不横溢的
  浏览器断言，复验真实入口提示与卡片尺寸、滚动和回焦。
- `cd web && npm run test -- run src/features/storage/StorageManagementPage.test.tsx`：
  复验该页确认、拒绝和编辑提示路径。
- `cd web && npm run typecheck`；变更文件 ESLint／Prettier；仓库根目录
  `python3 scripts/check_governance.py` 与 `git diff --check`。

### B — acceptance and full regression

- `cd web && npm run build && npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts`：
  用真实 Python/SQLite 从行入口保存启用／停用项并查 Active 与审计，核对单次写请求和 Toast；
  三卡桌面、390／320 px 与矮窗留图，检查长引用／路径、拒绝／核对、回焦与相邻表单。
- T4 不变：按 [共享全量门禁](docs/development-workflow.md#shared-full-regression-commands) 对候选执行
  适用的 Web/Python、真实浏览器、打包与安全验收；覆盖原 Task 的关键发布、并发及不重放约束。

## 不做

不改后端 API、配置／引用判定、发布／审计、添加／复制或查看流程、其他页面、共享弹卡和共享通知规则；
不访问真实远程存储或用户媒体。

## B Review Result

```text
Reviewed: ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..c31b6f4334a9e5c2a204aad54280942cdbf44275
Decision: FIX REQUIRED
Task blockers: 320 px 窄屏下，停用／移除被长库名引用阻止时正文横溢；见实施步骤 5。
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

交接 `9a3cf01f`。真实 Python/SQLite 验证了编辑 PUT 200、列表 GET 503 时提示与刷新入口同时可见，
提示约四秒消失，刷新只读且不再 PUT；正常编辑两种状态、回焦及三张桌面 520×301 px 确认卡也通过。
真实库编辑 API 接受 68 字符无空格名称；320×420 下进入停用和移除卡，正文可见宽度 310 px，内容宽 576 px，
必须横滚才能读完整引用。真实存储浏览器 9 项、双会话／丢回执／审计与零媒体改动复验、静态、生产构建、
wheel 及 Docker 安全 smoke 通过；最终完整 T4 留到修正候选。
本机日志与截图：`.git/validation-evidence/c31b6f4334a9e5c2a204aad54280942cdbf44275/b-review/`。

## Developer 返修交接

源码候选：`ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..cd02a120647fcb34d610a0df03fe8c49c77241e0`。
实现 Head 为 `cd02a120647fcb34d610a0df03fe8c49c77241e0`；未推送、未发布、未自签 PASS。

- **编辑反馈。** 已确认成功的 Edit 只发送一次 PUT，关闭原表单并显示右上角约四秒的绿色勾短提示；
  停用项注明“当前仍为停用”。不再生成编辑专用“已保存／知道了”常驻横幅，Add 的既有提示路径不变。
- **确认卡。** 启用、停用、移除共用独立的 520 px 内容高度样式，正文单独滚动；共享详情卡及添加、
  编辑、复制表单尺寸未改。长路径、对象名称和 ID 可换行，错误、核对及底部操作保持可达。
- **当前文档。** [V2 Requirements](docs/v2-requirements.md#current--v2-dialog-readability-and-navigation-experience-slice50-pass--closed)
  与[存储管理旅程](docs/product-experience.md#storage-management-and-root-recovery)已同步实现的编辑反馈与紧凑确认卡行为。
- **实际验证。** `StorageManagementPage.test.tsx` 最终 85/85 通过（23.5 秒）；定向
  `storage-management.spec.ts` 4/4 通过（5.1 秒），覆盖三卡 1440×900 尺寸、390/320 px 长路径换行及
  正文滚动、真实编辑入口短提示。首轮 E2E 为 2/4，通过项已证明新行为，失败项因测试夹具路径超过前端
  1024 字符边界而被规范拒绝；缩至合法超长路径后复跑 2/2、最终整套 4/4 通过。
- **静态与产物。** TypeScript typecheck、完整 Prettier、变更文件 ESLint、生产 Web 构建、治理检查及
  `git diff --check` 通过；构建仅保留既有大 chunk 提示。
- **验证用时。** 最终测试执行约 101.8 秒；连同静态检查和构建约 174.9 秒，本轮截至交接约 11 分钟，
  低于 30%。
- **B 继续验收。** 真实 Python/SQLite 下启用/停用 Edit、Active／审计、单次写请求与视觉截图，以及 T4
  全量 Web/Python、打包和安全门禁尚未由 Developer 执行。没有已知功能失败。

## Developer 本轮返修交接

源码范围：`ff8a1ddfbff7b7e1f867c59fa679702bf5470bc7..e32c068356c1027df1beada737a73a6c1beff5a9`。
源码 Head 为 `e32c068356c1027df1beada737a73a6c1beff5a9`；未推送、未发布、未自签 PASS。

- **修复。** 存储启停／移除确认卡的正文只保留纵向滚动，正文内的阻塞引用、长名称、ID 和错误文本
  使用强制换行。规则仅命中 `mf-storage-lifecycle-confirm-card`，共享弹卡、引用判定、按钮状态和命令不变。
- **复现。** 在真实 `/storage` 行菜单补 390×420 与 320×420 回归，使用 155 字符无空格库名及 58／60 字符
  无空格 ID。旧实现正文可见宽 381／311 px、内容宽 1251 px；修复后停用、移除两卡的引用完整显示，
  正文无横向溢出且产生纵向滚动，确认按钮禁用，取消可达并关闭卡片。
- **新增／修改回归。** `StorageManagementPage.test.tsx` 85/85 通过（26.45 秒）。修复前定向
  `storage-management.spec.ts` 2/2 均因正文 1251 px 横溢失败；修复后定向 2/2 通过（4.1 秒）。
  实现后完整 `storage-management.spec.ts` 初次 49/49 通过（49.5 秒）；加入最终纵向滚动断言后，
  最终完整复跑 48/49（59.9 秒），新增断言及本轮路径通过，失败项为既有
  `PATCH-20261129-4 ... light 390x844` 的“继续编辑”后输入焦点间歇未恢复。该用例隔离复跑 1/1 通过
  （3.2 秒），本轮未改其实现。
- **静态与产物。** TypeScript typecheck、变更文件 ESLint／Prettier、生产 Web 构建、治理检查及
  `git diff --check` 通过；构建仅保留既有大 chunk 警告。
- **验证用时。** 测试命令累计约 180.2 秒；从 11:09 基线文档提交至 11:27:58 源码检查点共 18 分 54 秒，
  低于本轮 30% 限额。
- **B 继续验收。** 真实 Python/SQLite 的 390／320 px 停用／移除阻塞、Active／审计、零写入、完整 T4
  Web/Python、打包和安全门禁尚未由 Developer 执行。B 需在完整存储 E2E 中复核上述焦点间歇项；
  无已知目标缺陷。
