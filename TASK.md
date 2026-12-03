# Task PATCH-20261203-1 — 存储操作反馈与清单位置稳定

2026-12-03，用户在测试站发现启用、停用、移除仍会闪动，明确要求打回同一独立 Task。
用户随后在测试站发现「查看」也会闪动，暂停复核并授权一并修正。保留原 Task Base 和上一轮验收（`8ba02416:TASK.md`）；
原合同和 Developer 交接在 `8b54a062:TASK.md`。Slice 60 已关闭，不是本 Task 的父 Slice。

```text
Task ID: PATCH-20261203-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: c9944f2ec186bfc3e7d285802c4baf18422c7eec
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

返修规划前：`main @ 8ba0241687b93cc397a7269cb10697b4602377c0`，工作区与暂存区干净，治理检查通过。
依据 [Development Workflow](docs/development-workflow.md#31-independent-minor-bugs)、
[存储管理旅程](docs/product-experience.md#storage-management-and-root-recovery)、
[配置权威](docs/architecture.md#configuration-authority-and-runtime-binding)、
`UX-001/002/004/007/009`、`REQ-STO-004/005`、`V2-UX-007/008/015`。

## 目标

「移除结果待确认」以文末最新的系统自动核对与行内提示为准，替换此前的手动核对、卡内问题提示及清单入口。

从「存储管理 → 某行的更多 → 启用／停用／移除配置」进入确认卡，在原位读清对象、影响及库引用。
点击确认后不显示过程提示，卡片内容、按钮和列表都不因等待而闪动；确认成功后返回原清单，
保留现有右上角成功短提示。卡片内仅在遇到问题时弹中文说明和下一步。结果待确认时，点「核实当前状态」只读，不重发。

参考《MediaFlow-存储保存反馈-离线设计稿.html》的「保存结果 → 保存结果待确认」：
打开「编辑 本地媒体」，逐步点到「保存并激活」。请求在途不换文案、不挪位；未收到可确认回执后，
浮层覆盖在原卡上方，不挤原正文或页脚。固定参考：
`.git/validation-evidence/0ee7946c/b-storage-review/offline-reference.html`，SHA-256
`9e5370fdb48d2b36688b1ca04d3d92129cf34132384bf5143216256255d31164`。不改离线稿。

## Developer 实施指导

1. **稳定入口与确认卡。** 在 `StorageManagementPage.tsx` 的 `StorageMoreMenu`、
   `StorageLifecycleConfirmCard` 和 `loadLifecycleConfirmation` 调整呈现。首次读取沿用当前存储、
   库引用和 Active 校验，读到确认所需信息后再展示完整卡；读取失败时展示所选对象和可操作的问题层，
   不先闪一个「正在读取」卡壳。移除「提交中...」「处理中…」和确认流程的等待文案及转圈。
   确认、取消、关闭按钮保持原文、尺寸、位置和可读样式；在途及退场仍禁止重复写及原本不允许的关闭。
   在存储专用样式处理，不更动共享按钮、弹层或退场机制。
2. **问题覆盖原卡，不替换正文。** 参照保存浮层，在卡片上方居中呈现引用拦截、读失败、
   明确拒绝、并发变化及结果待确认。在窄屏也能阅读和操作；保留对象、影响、原有引用说明和长内容滚动。
   给出中文原因、已知结果和相关下一步；核对或重读按钮放浮层内，不插入页脚。
   `verifyLifecycle` 发起只读核对时不清空问题层、不改正文或按钮文案；读取失败仍说明结果未确认。
   引用阻塞仍不可确认；并发后以新状态供用户复核，若仍需操作，必须再次显式确认。
   已发写请求未确认时，保留现有待核对记录和清单入口，即便关闭卡片、原存储行已消失，也能核实原对象。
3. **保留右上角结果提示。** `finishLifecycle` 保留现有右上角成功短提示；只读核实后确认目标已达，
   保留现有「已核对」提示。提示不挤动布局或抢焦点，卡片照常退场，按实际读回更新同一页。
   与此流程关联的清单回读不显示「正在更新清单」等进度，
   但真的读不回来仍显示「清单未更新／重新读取」，保留同页、分页区和旧行权限限制，重试只读原游标。
   沿用列表焦点返回：启停回到该行，移除回到可用的邻行或页面入口，不主动把页面拉回顶部。
4. **同步契约与测试。** 更新 `docs/product-experience.md` 存储旅程和 `docs/v2-requirements.md`
   对卡片在途、回读及核对呈现的现行描述，保留成功短提示的规则和断言。沿用现有请求夹具和真实
   Python／SQLite 入口新增 `lifecycle feedback` 用例，核对三项的成功提示、Active 读回和无过程提示。

## 验收

- [ ] 从实际「更多」依次停用、启用、移除同一测试对象。等首次读和写回执时，无壳卡、进度提示或转圈。
  对比桌面与 390×520、浅色与深色、键盘及减少动态效果：完整卡出现后，到提交、问题浮层、核对和退场，
  正文与页脚不因等待重排；确认／取消／关闭和行内「更多」不换文案、不因忙碌变色或跳位。
  每次显式确认只发一次相应写请求。
- [ ] 启用、停用、移除各自在确认成功后只弹一次现有右上角成功短提示，无清单进度；读回后同一页
  显示真实的已启用、已停用或移除结果。慢读不提前改变行；若回读失败，成功提示正常退场，另显示
  「清单未更新／重新读取」，保持滚动和分页区；重读使用同一游标且不重发写请求、不重复弹成功提示。
- [ ] 已有库引用、明确拒绝、首次读取失败或并发换版时，只出现中文问题浮层，给可操作的恢复路径。
  继续保护被引用对象、权限和 Active 核对；查看长路径、长引用时不挡住必要操作。
- [ ] 通过原入口模拟发布后丢失回执：原卡不缩、页脚不加入核对按钮；点「核实当前状态」时原提示保留。
  核对失败或两次 Active 不同不报成功；只有精确对象核对满足现行判定才退场，并显示右上角「已核对」
  短提示。不把通用 404 当成已移除。
  从清单重新打开待核对记录，即使该行已消失，仍只读核对，不重复移除。
- [ ] 此前验收的添加／编辑／复制反馈、无类型筛选和数量区、慢读高亮及末页回读／失败／恢复不回归。

## 测试分工

### Developer — 本轮受影响检查

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx -t 'lifecycle feedback|centered card|unknown enable|blocks disable|truncated references|older Active|unknown lifecycle|lost removal|generic 404|removal verification|marks the row busy|reread'
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run format:check
npm --prefix web run build
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'lifecycle feedback|confirmation cards stay compact|real More menu|storage feedback'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'lifecycle feedback'
git diff --check
python3 scripts/check_governance.py
```

覆盖稳定在途、真实发布、明确失败、待核对、一次写入及既有分页回读；真实浏览器用临时 SQLite。
交 `READY FOR B REVIEW` 时记录候选 SHA、实际命令与结果、剩余问题。

### B — 完整复核与验收

独立审查完整 `Task Base..候选 Head`；从页面重走启停移除和确认后的清单回读，独立验证发布后
丢回执的只读核对，并重评上一轮全部已验收结果。执行上述静态门禁与：

```sh
npm --prefix web run test -- run src/features/storage src/entities/storage src/shared/api/storage-management-api.test.ts
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts
.venv/bin/python -m unittest discover -s tests -p test_storage_page_local_save.py
.venv/bin/python -m unittest discover -s tests -p test_v2_storage_operations.py
```

T3 覆盖实际写入、读回和恢复链路；本轮不改后端权限、引用阻塞、精确核对、写入语义或共享弹层。
不改添加／编辑／复制成功提示、普通翻页或清单 API；不重开 Slice，不改 Roadmap 或 Progress。

## B 复核结果

- **FIX REQUIRED**（`8ba0241687b93cc397a7269cb10697b4602377c0`）。登录进入存储管理，从
  「OpenList 媒体 → 更多」依次停用、启用、移除。390×520 实测中，三个确认按钮等回执时从
  原文换为「提交中...」，宽度 86 → 84 px，确认和取消都变色。移除发布后回执丢失，报错替换卡片
  正文并插入核对按钮，卡片高 323 → 282 px，点核对又换成读取正文，降到 208 px。
- 已对照离线稿的「保存并激活 → 保存结果待确认」，浮层出现前后原卡和页脚位置一致。
  日志和截图在 `.git/validation-evidence/8ba02416/b-more-feedback-base/`。
- 本次仅复现阻塞并调整 Task。修正留在本 Task，完整验收待 Developer 提交返修候选。

## Developer 返修交接

本阶段候选 `540d345dcc33f88adc7a190418255f6c57746ad5`；开工时
`main @ 74c59e38ece2d96ec90c0eb46471e3a417a0a4ab`，工作区干净，治理检查通过。

- 「更多 → 启用／停用／移除配置」读完直接打开确认卡。确认、核对和清单回读不显示过程提示；
  卡片及按钮保持原位。确认成功仍弹右上角短提示，并按 Active 读回原清单。
- 拒绝、引用拦截、读取失败及结果待确认使用中文浮层。浮层不替换正文或页脚；原核对入口与一次写入
  保护保留。新的待核对用例在真实 SQLite 发布移除后丢弃回执，第一次核对读失败，关闭后从清单重新
  核实；移除写请求仅一次。
- **受影响验证：** Task 的 Vitest 命令另含 `does not republish`，**35** 例通过；模拟 API Playwright
  的 `-g` 另含 `lifecycle card|blocking lifecycle references`，**13** 例通过；真实 Python／SQLite
  Playwright **1** 例通过。类型、Lint、格式、生产构建、治理及差异检查通过。
  日志在 `.git/validation-evidence/74c59e38/dev-lifecycle-feedback/` 的
  `*-final.log`。完整回归及判定留给 B；未切换 8787 测试站。

## 「查看」返修：读完再开卡，检查不挤正文

授权时 `main @ 540d345d`，工作区干净，治理检查通过。登录后从「存储管理 → Source → 查看」，
390×520 实测先出现 174 px 的读取小卡，再撑为 512 px 的详情；完成后台检查后进度条消失，
「基本信息」上跳 83 px。本机证据在 `.git/validation-evidence/540d345d/b-view-flash/browser.log`。

1. `StorageManagementPage.tsx` 的查看入口先读精确存储详情，成功直接开完整卡，失败开可恢复的
   问题卡。等待首次读取时按 Esc 或改选其他入口要取消原查看意图，迟到响应不弹旧卡、不发新检查。
2. `storage-detail-check.ts` 保留精确 Active、权限、启停条件、同一次在途尝试及未知回执的只读核对。
   不显示读取／核对／自动检查的过程文案或转圈，也不弹查看成功提示。实际故障用中文浮层覆盖，不挤
   「基本信息」和「引用情况」。首次读取失败点「重新读取」时保留问题提示，直到有新结果。
3. 验收从「查看」等首次读取和检查回读：不出现中间小卡；基本信息与引用区域位置不随进度变化。
   验证读取失败重读、检查失败、Exact Active／未知结果、取消和重新打开的已有行为；不改 API 或发布规则。
   更新现行旅程和 `V2-UX-007`。B 仍按上方完整计划复核，另独立重走这条查看旅程。

Developer 跑现有 Web 静态门禁与以下受影响用例（摘要在交接）：

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx -t 'detail|check|view'
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'detail|view|check|View'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'detail|view|View'
```

### Developer 查看返修交接

- 详情首次读完才开卡，取消或改选不触发原查看的自动检查。后台检查、重新核对和读回不显示过程提示；
  失败浮层不改变详情正文位置，初次读取失败时重读保留原问题。
- **受影响验证：** Vitest **23** 例、模拟 API Playwright **21** 个不同用例、真实 Python／SQLite
  Playwright **5** 例通过。模拟专项另跑 `-g 'read check failure|lifecycle feedback'` 验证浮层不挤
  详情及启停移除未回归；真实门禁另含 `lifecycle feedback`。类型、Lint、格式、构建、治理及差异通过。
  日志在 `.git/validation-evidence/540d345d/dev-view-feedback/`。完整验收暂停，8787 未切换。

## 「编辑保存／保存副本」返修：遮罩退完再提示变化行

开工时 `main @ b5081f48`，工作区与暂存区干净，治理检查通过。真实浏览器从
「存储管理 → 编辑 → 保存并激活」和「存储管理 → 更多 → 复制 → 保存副本」各提交一次。
滚动和表格位置未动，但遮罩还未完全淡出就被移除，变化行同时变亮；复制等待回执时，背景的
「添加存储」也变成禁用色。复现证据在 `.git/validation-evidence/b5081f48/b-save-background/`。

1. `StorageEditCard` 的编辑／复制成功退场等实际卡片和遮罩动画结束才卸载；减少动态效果时直接收卡。
   不改共享弹层、普通关闭、放弃修改或添加存储的退场。
2. `StorageManagementPage.tsx` 仍并行读回 Active，右上角成功短提示按回执出现，不等退场或清单；
   只有退出完成且原账号、原页的精确发布版本已读到对应行，才高亮该行一次。迟到或失败的回读仍按现行
   规则处理。表单覆盖期间，背景管理按钮不因编辑或复制在途而变色，背景仍不可操作。
3. 验收从编辑和复制的实际入口走完四步：请求在途背景不变色，遮罩完全淡出，变化行不抢在退场时亮起，
   右上角仍有成功提示，每次保存只写一次。覆盖快读、慢读、失败后原页只读恢复及减少动态效果。
   同步现行旅程和 `V2-UX-007`；B 仍按本 Task 完整计划复核，另独立重走这两条旅程。

Developer 在生产构建上暂缓真实遮罩退场动画，验证清单已读回且超过原 160 ms 定时后，遮罩仍在、
变化行尚未高亮；恢复动画后收卡，行只高亮一次。减少动态效果、慢读和清单失败后原页重新读取
各走现有入口验证。中间页读回测试的夹具改为返回已发布的新名称和 Active，核对恢复的是表格行。

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx -t 'highlight|reread|successful close|copy'
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'storage feedback|copy failure|real More menu|lost copy'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'views, adds and edits|immediately under reduced motion'
```

**Developer 交接：** Vitest **19** 例、模拟 API Playwright **10** 例、真实 Python／SQLite
Playwright **2** 例通过；新增的 **3** 个退场用例另跑通过。类型、Lint、格式、生产构建、治理和差异检查
通过。日志在 `.git/validation-evidence/b5081f48/dev-save-background/`。8787 未切换，B 复核未恢复。

## 「移除配置」返修：确认卡完整退场

开工时 `main @ 2f454096`，工作区干净，治理检查通过。用真实 Python／SQLite 临时站新增
一条无引用的本地存储，再走「更多 → 移除配置 → 确认移除」。成功提示照常出现、写入只有一次，
但卡片和遮罩的 CSS 退场动画都被原 160 ms 定时器提前取消。复现见
`.git/validation-evidence/2f454096/removal-exit/baseline-natural.log`。

- Developer：让移除以及使用同一成功出口的启用、停用、只读核对复用存储表单的退场完成信号；
  不改取消、共享弹层、回读、权限或物理文件。右上角提示仍按确认结果弹出，不加过程提示。
- 验收：从真实确认移除入口验证遮罩和卡片都淡完，回读同页、被移除行消失、回焦邻行、
  右上角仍有短提示，且只发送一次移除请求。让启停、结果未知的只读核对、减少动态效果及
  上一轮的编辑／复制退场一起回归。

收卡后等清单解除不可交互状态再回焦，不再用定时器猜测焦点可用时点。真浏览器用例验证
卡片和遮罩的自然退场均完成、焦点落到邻行、实写一次。

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx -t 'lifecycle feedback|unknown lifecycle|lost removal|removal verification|publishes one disabled typed copy|reread'
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'lifecycle feedback|real More menu|save exit before highlighting'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'lifecycle feedback|immediately under reduced motion'
```

**Developer 交接：** Vitest **14** 例、模拟 API Playwright **6** 例、真实 Python／SQLite
Playwright **3** 例通过；类型、Lint、格式、生产构建、治理和差异检查通过。日志在
`.git/validation-evidence/2f454096/removal-exit/`。8787 仍为 `2f454096`，B 复核未恢复。

## 「移除配置」返修：引用只开一张卡，清单不在遮罩下跳行

开工时 `main @ 412b8ac7`，工作区干净，治理检查通过。真实临时站从 Source 点「移除配置」，
同一弹层同时显示移除确认和引用浮层，未发写请求。另在 1440×900 与 390×520 移除无引用配置，
遮罩均已淡到 0 才撤，但清单回读时后续行仍在遮罩退场开头上跳 51 px。见
`.git/validation-evidence/412b8ac7/remove-followup/probe.log` 和逐帧记录。

1. 前置读取确认引用拦截时，移除只开一张引用卡，显示库名、启停及解除引用的下一步，不出现
   确认按钮或第二层。确有启用库时标题「仍有启用的库引用」；只有停用库时用「仍有库引用」，
   仍须解除全部引用；引用清单不完整不能放行。已发写请求后的失败与只读核对方式不变。
2. 确认移除成功仍立刻弹右上角短提示并并行读回同页 Active；遮罩退完前保留原清单位置。
   退出并读回后，被移除行退出清单，后续行平滑上移一次；减少动态效果时直接更新。
   不加过程提示、等待定时器或写入，不改启停业务与共享弹层。
3. 从 Source 有引用和临时新增无引用两条入口验收：单卡、准确引用、零写入；成功路径遮罩期间原行不跳、
   完成后同页移除一次并回焦，原右上角提示保留。补测仅停用引用、窄屏长引用及失败后只读核对。

**Developer 交接：** 生产构建和真实 Python／SQLite 下，1440×900 及 390×520 均测到原行
留到遮罩淡完，后续行再分帧上移，列宽与滚动不变。引用只显示一张卡，未发送移除请求。
结果见 `probe-fixed.log` 和 `fixed-frames-*.json`。

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx -t 'blocks|unknown lifecycle|lost removal|removal verification|reread|older Active'
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'lifecycle feedback|real More menu|blocking lifecycle references|save exit before highlighting'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'lifecycle feedback|immediately under reduced motion'
```

Vitest **17** 例、模拟 API Playwright **8** 例、真实 Python／SQLite Playwright **4** 例通过。
类型、Lint、格式、生产构建、治理与差异检查通过。8787 仍为 `412b8ac7`，B 复核未恢复。

## 「停用」返修：与移除一致的单张引用卡

开工时 `main @ 6965f9bb`，工作区干净，治理检查通过。从「存储管理 → 更多 → 停用」
复用已有精确引用读取：有启用库时只打开「仍有启用的库引用」卡，直接列出库及处理方式，
无停用确认按钮或第二层，未读全不放行；只有停用库引用时仍可停用，不放宽移除规则。
停用确认成功时并行回读原清单，遮罩淡完再显示读回的「已停用」，右上角成功提示照常。
不增加过程提示，不改启用、写权限、并发或待核对。验收走实际 Source 和临时无启用引用存储
的入口，覆盖零写阻塞、一次成功停用、迟到读回、移除单卡和窄屏长引用。

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx -t 'blocks disable|blocks removal|lifecycle feedback|unknown lifecycle|truncated references'
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'lifecycle feedback|real More menu|blocking lifecycle references'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'lifecycle feedback'
```

**Developer 交接：** Vitest **6** 例、模拟 API Playwright **6** 例、真实 Python／SQLite
Playwright **3** 例通过，验证已读回的停用状态不抢在遮罩退场前显示，真实 Source 的引用卡没有写请求。
类型、Lint、格式、构建、治理和差异检查通过。日志在
`.git/validation-evidence/6965f9bb/disable-followup/`。8787 仍为 `6965f9bb`，B 复核未恢复。

## B 独立复核 — FIX REQUIRED

复核完整 `c9944f2ec186bfc3e7d285802c4baf18422c7eec..65147540d9310eb7063708fd1b4cb00e8f03e919`。
开工时 `main` 工作区及暂存区干净，治理检查通过。保留同一 Task 和 Base。

1. **移除回执丢失时，原卡没动，背景清单仍跳。** 390×520 真实 Python／临时 SQLite：
   从「Source → 更多 → 复制」保存副本并核对，启用、停用副本后，再走「更多 → 移除配置 → 确认移除」。
   实际移除已发布但回执丢失，卡片只弹一层中文提示，卡片尺寸和确认按钮都未移位；
   背景却立即插入「有待核对的存储操作」，同时回读撤掉原行，表格顶部从 172 px 跳到 394 px。
   关闭卡片后仍可从清单点「核对移除结果 → 核实当前状态」，最终提示已核对，移除只写了一次。
2. **窄屏长路径的确认卡验收未通过。** 390 px 浅色与 320 px 深色用例都从有引用的「本地媒体」
   点「移除配置」，仍等待移除确认卡。现在只出现「仍有启用的库引用」，这是正确行为；两例没有走到
   长路径换行、正文滚动和按钮可达的检查，不能当作覆盖完成。

**Developer 返修指导**

1. 在 `StorageManagementPage.tsx` 复用存储生命周期的清单呈现控制：回执待确认时照常记录待核对项、
   并行只读回查原页，但原卡仍在（含遮罩退场）时不插入本次待核对横幅、不切换背景表格。
   卡退出后才在清单揭示同页真实读回和该核对入口；即使原行已消失也能点进去核对。
   复测上面的真实入口，检查提示出现到遮罩淡完前清单与按钮位置不变、退场后能继续只读核对、
   整程只写一次。启停移除成功及核对确认成功的右上角短提示保留；有引用时仍只开一张引用卡。
2. 将 `storage-management.spec.ts` 的长路径用例改为从现有**无引用**对象进入
   「更多 → 移除配置」，给该对象的详情响应加长路径；保留两种视口及原换行、溢出、滚动、
   按钮可达断言。另保留现有引用卡用例，不改产品引用规则来让旧用例通过。

把真实回执丢失的清单位置断言加到现有移除用例。Developer 跑 Web 静态门禁和：

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx -t 'lifecycle feedback|lost removal|unknown lifecycle'
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'lifecycle feedback|lifecycle card wraps|blocking lifecycle references'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'lifecycle feedback'
```

**本轮验证：** Web 类型、Lint、格式、生产构建、治理及完整差异检查通过；Vitest **182** 例、
真实 Python／SQLite 浏览器 **13** 例、Python 保存／操作 **28 + 20** 例通过；模拟 API 浏览器
**59 通过、2 失败**（上面的长路径用例）。添加／编辑／复制反馈、类型区移除、慢读与失败重读、
查看及启停成功均有通过覆盖；独立真实站确认停用和移除的引用分支各只开一张卡、零写入。
日志在 `.git/validation-evidence/65147540/b-acceptance/`。本轮未改测试站或测试站数据。

### Developer 返修交接

用户授权由当前助手直接实施。开工于 `main @ 23e71c5a`，工作区与暂存区干净，治理检查通过。
回执未知仍并行读回原页，但背景保持原行和位置，直到卡片和遮罩完整退出。退场后即使原行消失，
清单仍可进入只读核对；原移除请求不重发。正常成功的右上角提示及单张引用卡保留。
长路径用例改走无引用的「OpenList 媒体 → 更多 → 移除配置」，保留原断言。

按上方 Developer 命令验证：Vitest **3** 例，另跑 `unknown enable|removal verification|generic 404`
**3** 例通过；模拟 API 浏览器 **7** 例、真实 Python／SQLite 浏览器 **3** 例通过。真实回执丢失用例
验证读回成功后清单仍在原位，暂停遮罩退场时也不跳；恢复退场后可从清单核对，移除写入仅一次。
类型、Lint、格式、生产构建、治理和差异检查通过。日志在
`.git/validation-evidence/23e71c5a/dev-lost-removal/`。未部署测试站，完整验收留给 B。

## 「移除结果待确认」返修：系统自动核对，只在原行提示

开工核对：`main @ 96eac488`，工作区及暂存区干净，治理检查通过。用户明确不要手动核对。
在独立测试站使用「移除回执测试 A → 更多 → 移除配置 → 确认移除」：移除已发布但回执丢失；
当前原卡要求点「核实当前状态」，关卡后还要从清单点「核对移除结果」。这两步改由系统接管；
用户确认只有系统查不清才提示，且只在该存储行原「状态」单元格的状态标签旁显示「移除待确认」，不加新列。
范围只含移除回执未知；正常移除、库引用拦截、启停和表单保存反馈不改。

### Developer 指导与验收

1. 在 `StorageManagementPage.tsx` 收到未知移除回执时登记原目标，立即自动运行已有精确只读核对：
   读取当前 Active、按原存储 ID 读取、再次读取同一 Active。继续区分明确的对象不存在与通用 404；
   不把原行从清单消失或 Active 单独变化当作成功。移除请求只发一次。
2. 丢失回执本身不显示「待确认」。首次核对在原卡保持正文、按钮和背景位置，无进度文案、转圈或
   手动核对入口。当系统确认当前已无该配置，沿用右上角「已核对」短提示，卡片和遮罩淡完后再更新同页清单。
   若读取失败、Active 不一致或目标仍在而无法确认，原卡同样正常退场；不弹问题卡、横幅或提示气泡。
   在 `InventoryTable` 的原「状态」单元格保留「已启用／已停用」，只给同账号、同存储 ID 的原行在状态旁
   加非交互的「移除待确认」。没有原行时不补假行、不换位置提示、不报成功；系统仍保留待核对记录。
3. 用户关卡不取消系统核对，也不丢待核对记录。仍不能确认时，恢复网络或正常重新读取清单后由系统
   再核对，不要求用户重新打开专门的卡，不轮询、不重发写入。核对成功时清除该标记、更新同页清单并提示
   一次；未核对的目标若仍在，不能用同一个入口重发该次移除。同步产品旅程和 `V2-UX-008`。
4. 在现有 Python／SQLite 浏览器入口覆盖发布后丢回执：系统核对成功直接提示，期间不曾显示「移除待确认」；
   首次核对失败，正常恢复读取时自动核对。模拟浏览器用原入口同时覆盖原行仍在和原行已不在：
   仅原行状态旁有标记、列头和相邻行不变，没有原行就不显示；核对不取决于行是否存在。用原断言守住
   背景清单、单次 DELETE 和右上角提示。保留通用 404、Active 变化不能报成功、引用单卡和正常退场回归。

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx -t 'lost removal|removal verification|generic 404|unknown lifecycle|blocks disable and removal'
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'lifecycle feedback|removal verification'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'lifecycle feedback'
```

Developer 另跑原 Web 静态门禁；B 仍复核同一 Base..候选 Head，不重开 Slice。

### Developer 自动核对交接

用户授权直接实施。开工于 `main @ 80867a6d`，工作区和暂存区干净，治理检查通过。
移除回执丢失后自动按原 ID 和同一 Active 只读核对；确认不存在则右上角提示一次。
无法确认只在原行状态旁标记「移除待确认」。关卡不取消核对，重连或成功重读清单会再核对；
没有原行不插入占位，移除只写一次。正常成功提示、引用单卡和其他保存流程不变。

按本节命令验证：Vitest **5** 例、模拟浏览器 **4** 例、真实 Python／SQLite 浏览器 **4** 例通过。
覆盖发布后丢回执自动确认、关卡后原行消失仍可重连核对、窄屏原状态格标记、清单重读触发核对、
通用 404 和 Active 不一致不报成功。类型、Lint、格式、生产构建、治理和差异检查通过。
日志：`.git/validation-evidence/80867a6d/dev-auto-removal/`。未更新测试站，待 B 独立复核。

### 移除回执未知：确认卡最多等待核对 2 秒

用户确认，上限从收到未知移除回执起算。沿用原 Task；开工于 `main @ 841ddbe3`，工作区和暂存区干净，
治理检查通过。当前卡片一直等三次只读请求返回，慢读需要人工关闭。

- Developer：在 `storage-removal-check.ts` 分开卡片等待与后台核对。两秒内有结果就正常退场；
  届时还在读就开始退场并回读同页，保留当前后台核对。遮罩退完后，只在仍可见的原行状态旁标记
  「移除待确认」；没有原行则不显示。迟到的精确核对成功只提示一次，不重开或重复退出卡片。
  后台本次只读检查若超时，等原有重连或清单成功重读再核对。不重发 DELETE，不改其他操作。
- 验收：从「更多 → 移除配置 → 确认移除」真实发布后丢回执，并挂住首次精确读取。
  无任何额外点击，卡片两秒后退场，原行随清单读回消失，不出现假行或成功提示；放开读取后仅右上角
  提示一次。覆盖只读超时后重连再核对，保留快读、原行标记和手动关卡的已有用例。
  执行本节现有 Developer 命令及 Web 静态门禁。

### Developer 两秒退场交接

移除回执未知后，确认卡最多等两秒就开始退场。原只读检查继续，确认后仅右上角提示一次；
本次读取超时后，重连或清单成功重读会再次核对，不重发移除。
按上节三条命令验证：Vitest **5** 例、模拟浏览器 **4** 例、真实 Python／SQLite 浏览器 **5** 例通过。
Web 类型、Lint、格式、生产构建、治理及差异检查通过。日志：
`.git/validation-evidence/841ddbe3/dev-removal-wait/`。未更新测试站，待 B 独立复核。
