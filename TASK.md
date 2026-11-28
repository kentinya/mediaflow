# Task 60.2 — 系统设置中的本地外观

Next Action: B REVIEWS THE CORRECTED TASK 60.2 CANDIDATE

用户已授权实施 Task 60.2。Developer 已按 B 的修正指导返工并提交修订候选，状态转为 `READY FOR B REVIEW`。

```text
Task ID: 60.2
Task Type: SLICE
Parent Slice: 60
Status: READY FOR B REVIEW
Task Base: cac2186b60e966197576d4fcca00d264f44ba2f9
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: AUTHORIZED BY USER FOR TASK 60.2
```

## Goal

完成 [Slice 60](SLICE.md) 的 RO-2、AC-02／03 及认证入口和系统设置所需的共享主题呈现。
管理员在「系统设置 → 外观设置」选择主题、背景或本机图片，立即看到效果。同一浏览器刷新、
重新打开、退出和登录时沿用外观。即使实例尚未初始化配置，管理员也能调整外观。

[ConfigurationPage](web/src/features/configuration/ConfigurationPage.tsx) 目前在配置状态成功读取之后才显示
分区。`panel` 已经承载四个分区，回跳由 [destination-model](web/src/shared/navigation/destination-model.ts)
限制。`AppShell` 位于 [SessionScope](web/src/routes/router.tsx) 之外，认证背景目前只在入口样式中设置。
复用这些入口和边界。`main` 在 Task Base 上干净，治理检查通过。Task 60.1 的 PASS 及验证证据在
`cac2186b60e966197576d4fcca00d264f44ba2f9:TASK.md`。

## Implementation Scope 与开发指导

1. **把外观加入现有系统设置。** 在 `ConfigurationPage` 把标题、返回链接和分区导航与业务配置的
   读取结果分开。通过已确认的 Web 会话显示「外观设置」，将配置状态读取及其权限反馈留给
   现有业务分区。复用当前的分区切换和保持输入方式，保留待初始化时的默认分区和现有返回上下文。
   沿用 `panel`，把固定的 `appearance` 值加入允许续转的列表。401 沿用既有会话恢复路径。
2. **使用一份浏览器本地外观。** 以 AppShell 所在的稳定层承载外观，认证卡、系统设置和公共外框
   消费同一主题、背景和遮罩。选择「影院深色／通透浅色」或「雪山星空／极光蓝湾／暮色海岸／无图纯色」
   即时应用。默认影院深色和雪山星空。参考定稿统一这些表面的色彩、选中态和主操作。内置背景沿用
   同源生产资源，保留素材来源与许可。恢复本地图片期间用当前主题的底色，登录和页面操作可立即进行。
3. **完成本机图片和保存反馈。** 复用同一选项区的文件选择，支持不超过 15 MiB 的 JPG、PNG、WebP。
   在浏览器确认实际格式、可解码性与有界尺寸，只留存一张受大小约束的本地图片。选内置背景后仍可
   再选保留的图。取消或拒绝文件时保留当前选择，并说明换图或缩图的下一步。恢复默认时同时恢复两项
   默认值和移除本功能保存的图片。偏好或图片读取失败时显示可读回退，并提供重选或恢复默认。
   保存失败时说明本次即时效果及刷新后的可能变化。保存、移除的确认以实际持久化结果为准。
4. **让晚到结果服从最新操作。** 将保存和恢复集中在共享外观状态。分别跟踪主题与背景的用户选择。
   慢读回、上一张图的解码、切到内置图和恢复默认交错时，最终呈现与留存都以用户最后有效操作为准。
   图片留在浏览器，使用现有 CSP 支持的本地呈现方式。主题与背景操作沿用当前路由实例和会话，
   业务请求、配置发布和认证协议保持现有语义。

## Acceptance Criteria

- [ ] **从真实设置入口完成选择。** 未登录打开分区地址先进入登录，登录后只回到合法的外观分区。
  管理员在全新实例、配置状态读失败及 Active 异常时仍能使用外观，原配置分区继续说明其状态。
  有效配置的表单切到外观再回来，原输入和返回上下文仍在。
- [ ] **同一浏览器立即应用和复用。** 主题与背景可独立改变，四种内置选项及合规本机图片均可见，
  切走后能再选保留的本机图。刷新、重开、退出及登录后呈现一致。另一浏览器上下文见默认。
  恢复默认后重开，默认主题、默认背景及删除的本机图片状态一致。
- [ ] **失败可恢复。** 验证取消、错误格式、SVG、超过 15 MiB、损坏和尺寸超限。失败保留原外观并可
  重选。遇存储读取、写入或移除失败及图片不可读时，按实际结果显示回退、仅本次应用或移除未完成，
  并可再次选择或恢复。晚到的读取或解码不会改回用户已切换或重置的外观。
- [ ] **真实页面保持可用。** 桌面及 390 px、矮窗键盘操作、主要文字和控件状态均可辨认。控件变更
  时保持已编辑业务表单与当前页面上下文。生产构建提供同源内置背景，实际浏览器记录证明外观操作
  没有触发业务请求、上传、外部访问或 CSP 违规。当前浏览器退出后仍可见该本机背景的说明清楚。

## Required Tests

按[开发流程](docs/development-workflow.md#6-test-levels)分工。使用临时 SQLite、独立浏览器上下文及合成图片。

**Developer — 受影响检查**

- 在根目录运行 `python3 scripts/check_governance.py`、`git diff --check`。若为固定构建图片补
  MIME，运行 `.venv/bin/python -m unittest discover -s tests -p 'test_v2_ui.py'` 及改动文件 Ruff 检查，
  保留现有静态资源边界、安全头和普通 API 路由。
- 在 `web/` 运行 `npm run typecheck` 和
  `npm run test -- run src/features/appearance src/features/configuration/ConfigurationPage.test.tsx src/shared/ui/AppShell.test.tsx src/shared/navigation/destination-model.test.ts`。
  覆盖主题／背景独立选择、允许续转、配置输入保持和图像／存储失败及晚到结果。对改动文件运行
  ESLint 与 Prettier 检查。
- `npm run build` 后在现有生产浏览器规格中增加 `[Task60.2]` 场景，运行
  `npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/configuration-settings.python.spec.ts --grep 'Task60[.]2'`。
  覆盖真实系统设置入口、换肤、文件选择、持久化、退出和业务配置读取失败时的操作。

**B — 独立验收**

- 重复适用受影响检查，在 `web/` 运行 `npm run lint`、`npm run format:check`、`npm run build` 和
  `npm run test:e2e -- tests/e2e/configuration-settings.spec.ts tests/e2e/deep-link.spec.ts tests/e2e/web-account-auth.python.spec.ts tests/e2e/page-transition.spec.ts`。
  分别以 `playwright.python.config.ts` 运行 `configuration-settings.python.spec.ts` 和
  `action-readability.python.spec.ts` 的真实配置与共享控件回归。
- 从临时空实例建号，实际打开外观分区，换主题和本地图，验证退出、重开及恢复默认。复验配置失败、
  未保存输入和已失效会话恢复，查看生产响应、网络请求和真实浏览器存储。保留桌面、390 px、
  矮窗及定稿对照。Task 验收后重评 Slice 全部结果。

## Developer Handoff

候选提交 `c99fed3221d33afde03dd2324ba95f27eceee01b`，范围
`cac2186b60e966197576d4fcca00d264f44ba2f9..c99fed3221d33afde03dd2324ba95f27eceee01b`。
这是首轮候选 `168cf3191d36272eef073e410531ec847d735fb7` 之后的修订候选；Developer 未自签
PASS，未推送。

- 本次修正：
  - `appearance-model.ts` 与写入规则对齐：内置背景或无图纯色可以同时保留一张合规本机图片，只有
    `local` 场景要求有图。模型测试将「内置背景 + 保留图」作为有效组合；store 测试覆盖启动时读回
    该组合并重新选回本机图。生产 `[Task60.2]` 场景覆盖：通透浅色 + 本机 PNG → 极光蓝湾 →
    刷新后主题、内置背景与保留图片仍在 → 选回本机图 → 再次刷新及退出后仍可见。
  - `ConfigurationPage.tsx` 把既有未保存／在途确认框移出业务分区的隐藏容器，放到系统设置的公共
    层；导航阻塞、继续编辑与放弃离开动作保持原语义。新增生产 `[Task60.2]` 场景：修改日志保留
    天数 → 切到外观设置 → 侧栏点击 Explore → 提示可见；继续编辑后输入仍在；再次从外观尝试离开并
    放弃后到达 Explore，确认没有配置写入且 Active 版本与值未变。
- 首轮实现保持：新增 `web/src/features/appearance/`（模型、图像准备、共享 store、AppearanceProvider、
  场景墙、外观分区）；在 `AppProviders` 稳定层承载一份外观，入口、系统设置与公共外框共用同一主题、
  背景和遮罩。`ConfigurationPage` 把标题、返回链接与分区导航移出配置状态读取边界，`appearance`
  进入 `panel` 续转白名单；未确认会话（含 401）仍由现有认证边界接管。内置背景为同源生产资产，
  素材来源与许可见 `web/public/appearance/NOTICE.md`。本地图片经 `createImageBitmap` 解码、
  像素/尺寸/大小约束后以 canvas 绘制；CSP 未改动。
- 受影响检查（本轮实际执行并通过）：
  - 根目录：`python3 scripts/check_governance.py` → PASS；`git diff --check` → 无输出。
  - `web/`：`npm run typecheck` 通过；`npm run test -- run src/features/appearance
    src/features/configuration/ConfigurationPage.test.tsx src/shared/ui/AppShell.test.tsx
    src/shared/navigation/destination-model.test.ts` → 7 files / 106 tests passed。
  - `npm run build` 通过，构建产物仍包含四份同源背景素材与许可说明。
  - `npm run test:e2e -- --config=playwright.python.config.ts
    tests/e2e/configuration-settings.python.spec.ts --grep 'Task60[.]2'` → 4 passed（真实
    Python/SQLite 实例：入口会话、设置分区、换肤、本机图片、内置背景加保留图刷新、退出、未保存
    离开确认、配置读取失败、390 px 与矮窗）。
  - 改动文件 ESLint 与 Prettier 检查通过。本轮未修改 Python 或静态资源边界，未重复首轮已通过的
    `test_v2_ui.py` 与 `Task60[.]1` 入口回归。
- 证据：Playwright 本地截图见未提交的 `web/test-results/task60.2-*.png`（深色／浅色桌面、
  390 px、矮窗、入口默认／浅色／本地背景、配置读取失败）。B 的上一轮截图和日志仍位于
  `.git/validation-evidence/b09cba4d2ce3073d69839a863cf15e3d627fb726/b-review/`。
- 剩余风险：按 Non-goals，九个主页面内容区与弹层仍保持既有浅色表面；主题在共享外框、入口与
  系统设置内统一，范围内少量既有硬编码色只做了可读性覆盖，完整换肤仍属 Slice 60 后续 Task。

## Non-goals

本 Task 验收外观设置、认证入口及共享外框。九个后台主页面内容区、弹层和业务状态的完整换肤与
全站视觉验收留在 Slice 60 后续范围。浏览器外观独立于业务配置、账户数据和 Active。

## B Review Result

```text
Reviewed: cac2186b60e966197576d4fcca00d264f44ba2f9..b09cba4d2ce3073d69839a863cf15e3d627fb726
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

- 在生产入口使用临时 SQLite 建号。未初始化配置时可用外观设置。选择「通透浅色」和本机 PNG，
  再切到「极光蓝湾」。刷新前，浅色、蓝湾及保留图片都已经写入。刷新后变成「影院深色／雪山
  星空」，本地背景选项消失，保存记录也被清除。候选保存的合法组合被其自己的读取规则拒绝。
- 在同一实例初始化空配置，改动「常规设置 → 日志保留天数」，先核对从常规设置去探索会弹出
  「有未保存修改」。取消后切到外观设置，再从侧栏点探索。地址止在外观设置，离开提示已挂载
  但隐藏，鼠标无法继续或取消。按 Escape 再回常规设置，输入仍在，全程未提交业务写入。
- 独立生产构建成功，受影响 Vitest 7 个文件、104 项通过。治理和空白检查通过。两个阻塞均在
  生产入口已复现，其余 T3 验收留给修订候选。截图和日志位于本机
  `.git/validation-evidence/b09cba4d2ce3073d69839a863cf15e3d627fb726/b-review/`。

## 本次修正的开发指导

1. **让当前背景和保留图片一起读回。** 在 `appearance-model.ts` 对齐记录的读写规则。内置背景或
   无图纯色可以同时保留一张合规本机图片。当前选择为本地背景时仍要求有图。修改现有模型测试，
   把内置背景加保留图作为有效组合。沿现有原生测试从外观设置选择浅色和本机图片，切内置背景，
   在内置背景仍选中时刷新。核对所选主题、内置背景、保留图片都还在，可直接选回原图。
2. **在外观分区也能处理离开确认。** 在 `ConfigurationPage.tsx` 将现有未保存／在途确认框放到
   系统设置的可见公共层，保留当前导航规则和原有继续编辑、放弃离开动作。验收同一条旅程。
   改日志保留天数后切外观并点探索，能看到提示。取消后回常规设置看到原输入。再次从外观点探索，
   选择放弃后到探索，核对未发生配置写入。

**Developer 交接前验证。** 在既有 `configuration-settings.python.spec.ts` 的 `[Task60.2]` 场景加入
上述操作。运行根目录治理及 `git diff --check`。在 `web/` 运行 `npm run typecheck`、
`npm run test -- run src/features/appearance src/features/configuration/ConfigurationPage.test.tsx`、
`npm run build`，再运行
`npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/configuration-settings.python.spec.ts --grep 'Task60[.]2'`，
并检查改动文件的 ESLint 和 Prettier。B 在修订候选复验两条旅程及原 T3 验收。

**Slice 60 结果重评。** RO-1 的原生认证已验收，退出沿用外观依赖 RO-2 通过。RO-2 的外观分区和即时
切换可用，刷新留存和离开设置的路径待修正。RO-3 已接入共享主题外框，九个后台页面内容、弹层及
反馈的完整主题验收仍在后续范围。继续 Task 60.2 返工。
