# Task PATCH-20261203-1 — 存储保存反馈与清单位置稳定

2026-12-03，用户已授权激活本独立修复。Developer 按本 Task 实施并交 B 独立复核。
用户随后明确要求移除存储管理页的按类型筛选，替代原筛选滚动修正；仅调整 Web 浏览入口。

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

规划前 `main` 工作区及暂存区干净；激活前仅有本 Task 草案，工作区与 Git 可写，治理检查通过。
上一个独立修复的验收保留在 `c9944f2e:TASK.md`；不重开已验收 Task 或 Slice。参考
[存储管理旅程](docs/product-experience.md#storage-management-and-root-recovery)、
[配置权威](docs/architecture.md#configuration-authority-and-runtime-binding)、
`UX-001/002/004/007/009`、`REQ-STO-004/005`、`V2-UX-004/007/008/015`。
交互参考《MediaFlow-存储保存反馈-离线设计稿.html》删去数量汇总后的版本，SHA-256
`9e5370fdb48d2b36688b1ca04d3d92129cf34132384bf5143216256255d31164`；
固定副本为本机 `.git/validation-evidence/0ee7946c/b-storage-review/offline-reference.html`，
Base 复现保留在 `.git/validation-evidence/c9944f2e/storage-feedback-base/`。离线稿仅作交互参考。

### 目标与 Base 缺口

从「存储管理」的添加、编辑、「更多 → 复制」完成四步表单；提交时表单稳定，失败可在原卡修正或核对，
确认成功时返回原清单。标题下直接浏览全部存储，不再显示按类型筛选或类型数量汇总。

- `StorageEditDrawer.tsx` 在途将三个主按钮都换成「保存中...」，导致宽度变化；失败和待核对块插入
  滚动正文。在 Base Chromium 和本地模拟 API 中，失败后确认摘要下移 65–83 px。
- `StorageManagementPage.tsx` 把后端检查的分类码和英文建议拼进提示；新增启用项无成功提醒，
  新增停用项的「已保存」横幅把清单下推 152 px。复制已保留的提交意图在写请求尚未结束时
  就会显示为「待核对」。同一清单回读失败会换掉整个列表。
- 类型卡片会切换查询并回到该类型的第一页；等待横幅和「全部类型」入口挤动正文，
  结果变短后浏览器会压缩可滚范围。按用户决定移除此 Web 筛选入口，不再修补切筛选滚动。

### 实施范围与步骤

1. **卡片在途。** 主按钮保持原文、尺寸和可读状态，沿用禁止重复提交与离开保护，不加进度文案或转圈；
   确认成功退场期间不重新放开提交。保存前保留现有校验、提交意图及核对信息，只把**当前**复制的
   未决入口推迟到确实待核对，其他未决事项照常可达。
2. **中文浮层。** 在同一张卡上方居中覆盖，不占正文布局，沿用成功短提示的视觉风格。
   按稳定错误码与允许的分类映射中文原因和下一步，保留受影响对象的安全名称；未知分类给中文兜底，
   不显示后端自由文本或内部码。确定拒绝说明未保存、必要时引导修正或重读；配置冲突和回执未知
   区分呈现，继续用现有只读核对入口，已有复制源复核选项保留。字段本地校验仍就地显示，
   不把可修正字段错误转成通用通知。关闭普通提示不丢输入；待核对入口不自行消失或因关闭提示解锁。
3. **成功与清单回读。** 添加、编辑、复制各显示一次右上角绿色短提示，约 4 秒；添加停用项同提示
   说明状态，不插入常驻横幅。既有成功退场、焦点回归、分页上下文、表格横向位置保留。
   只从正确页、账号和已读回配置更新条目，不乐观插入数据，不整表重播动画；可见的新增／变化行
   在正确结果实际入表时轻微高亮一次。快读不闪提示；慢读在稳定位置说明更新中或当前仍在看上次结果。
   写入已确认但回读临时不可用时，保留同账号同页上次清单、明确标记未更新，仅重读该页。
   旧清单不作为可执行动作或核对成功的依据；401/403、真实空、无 Active 分支仍走原权威状态，
   不以旧清单覆盖。
4. **移除 Web 类型筛选和数量汇总。** 删除页头下方整条数量汇总，不留占位；移除「全部类型」、
   页面类型筛选状态及相关查询参数、等待／空态文案，不加替代筛选。保留表格类型列和添加／编辑／复制
   表单的存储类型字段。有界分页中有下一页时可「继续显示更多」，离开第一页后可「返回第一页」；
   读回保留页与浏览位置，不新增强制回顶，尊重用户主动滚动，迟到响应不串页。清单 API 的
   `family`／`q`、游标和返回契约不变。同步修正 Requirements、V2 Requirements 和 Product Experience
   的现行描述，不修改历史 Slice、Roadmap 或 Progress。

### 验收

- **三个真实入口：** 桌面与 390×520、深浅主题、减少动态效果、键盘，在点前／在途／回包或退场时
  取帧：确认正文、相对卡片位置、正文滚动和页脚不因状态重排。每次显式有效提交只发一个原请求。
- **失败和恢复：** 覆盖输入无效、重复 ID、只读检查（含非当前存储的依赖失败）、权限拒绝、并发冲突、
  未知回执、核对读取失败。确认拒绝时原配置和输入保持；未知回执不称作失败或已发布，核对只读，
  复制关卡重开及原来源行消失后仍有入口。核对不使用旧清单，不放开原保护。
- **成功和清单：** 覆盖启用和停用新增、编辑、停用副本；四秒提示独立于清单读回。慢读超过提示
  结束时，原行仍留在原位，正确新行入表时仍轻微高亮一次。快速、慢读、读回失败后重读均不重发写入；
  不因长名称挤动已有列，不因结果不在当前页就强制跳转或假造可见行。
  无活跃配置、会话失效或权限变化时不得把旧数据显示为当前状态。
- **无筛选与分页：** 桌面和 390×520 均无类型数量汇总、「全部类型」或筛选空态；
  首次进页、翻页、保存后回读均不发送 `family`。用超首屏上限的混合类型清单走完所有页，确认末页对象
  仍可查看和管理；从末页关闭详情后点「返回第一页」回到首批条目。覆盖迟到响应、配置确实为空、
  末页对象移除后仍能返回第一页，以及已滚动的当前页回读时的纵横位置。
  Web 浏览只读，API 原有类型筛选与分页测试保留。

### 验证计划

**Developer：** 修改 `StorageManagementPage.test.tsx` 和既有浏览器用例，覆盖卡片反馈、读回和命令次数；
Web 浏览用例验无类型汇总、请求不带 `family`、末页可返回；保留原 API 筛选和其他行为覆盖。
从仓库根目录执行：

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run format:check
npm --prefix web run build
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'storage feedback|unfiltered storage inventory|legal over-limit inventory'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'storage feedback'
git diff --check
```

新用例标题使用命令所列标记。模拟链路控制快慢响应、读失败与迟到响应；原生用例核对实际发布、旧输入、
读回及原命令次数。Developer 交付受影响结果，不运行全库回归。

**B：** 在准确候选上独立审查 Base..Head，复验上述静态门禁及实景，运行完整存储模块回归；
用原生构建和独立 Python／SQLite 核对真实 Save、受控失响应、无筛选分页和只读恢复。
不碰生产媒体或远程存储。测试、命令计数、前／中／后帧与减少动态效果结果保留在候选证据目录。

```sh
python3 scripts/check_governance.py
npm --prefix web run test -- run src/features/storage src/entities/storage src/shared/api/storage-management-api.test.ts
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts
.venv/bin/python -m unittest discover -s tests -p test_storage_page_local_save.py
.venv/bin/python -m unittest discover -s tests -p test_v2_storage_operations.py
```

### 不在范围内

不改 API、校验、发布、Storage 文件效果、权限、并发围栏、持久化、原核对判定或自动重发规则。
「查看」的只读检查与「更多」启用、停用、移除的命令和卡片不重设计；仅验证不被清单改动破坏。
不改其他页面或全局滚动规则，不打包演示数据／计时器，不重开已验收 Slice，不推送或部署。
如需改变写入互斥、未知结果解锁、权限或 Active 语义，停止扩展并交 B 重新定级。

## Developer 交接

实现检查点：`b23ef238`（产品与文档）、`c8edf263`（本交接）。

- **卡片在途。** 添加、编辑、复制的保存按钮在途保持原文、宽度和可读外观，只保留原有禁用与
  重复提交保护；`aria-busy` 仍在卡片上。确认成功退场期间不重新放开提交。
- **中文浮层。** 失败、待核对与复制源变化改为 `.mf-storage-save-layer`，绝对定位覆盖在表单区
  上方，不进入滚动正文，也不占布局；确认摘要、步骤与页脚位置不变。拒绝按稳定错误码与允许的
  `failureCategory` 映射中文原因／下一步，未知分类用中文兜底，不显示内部码或后端自由文本。
  关闭普通提示只移除该文本，不清输入、不解除待核对保护；核对入口仍可再次打开。
- **成功与回读。** 添加、编辑、复制各一次右上角约四秒提示；添加停用项在同一条提示说明状态，
  已删除常驻「已保存」横幅。清单缓存键包含账号，跨账号不沿用旧页。成功只从发布后的 Active 回读，
  不乐观插入；仅当回读的 Active 正是该写入的后继时，对应行轻微高亮一次（2.4 秒后收起）。
  回读 400ms 内完成不出现等待行，慢读在原地说明更新，读回临时不可用（`unavailable`／`malformed`）
  时保留同账号同页清单，明确标记未更新、仅重读该页并禁用该旧页的行操作；401/403、真实空、
  无 Active 仍走原权威分支。已确认写入在任何分支都不重发。
- **复制待核对。** 提交在途不再提前出现「有待核对的复制操作」，仅在确实未确认时出现；入口不依赖
  来源行仍在清单。
- **移除 Web 类型筛选。** 类型汇总改为不可点击、不可聚焦的数量列表，删除「全部类型」、页面
  类型筛选状态、等待／空态文案和相关查询参数；首次进页、翻页、保存后回读都不发送 `family`
  或 `q`。表格类型列与添加／编辑／复制类型字段保留，原分页继续浏览全部存储。清单 API 未改。
- **文档。** 同步修正 Requirements 当前描述、Product Experience 存储旅程和 V2-UX-007 的现行细化，
  未修改历史 Slice、Roadmap 与 Progress。

**实测。** `web` 存储与 API 专项 Vitest **175** 例通过（`StorageManagementPage.test.tsx` 99 例）；
`npm --prefix web run typecheck / lint / format:check / build` 通过；`python3 scripts/check_governance.py`
通过；`git diff --check` 通过。构建后假 API Playwright `storage-management.spec.ts` **53** 例通过，
真实 Python／SQLite `storage-dialog.python.spec.ts` **9** 例通过。同一场景中另用生产构建采样
添加／编辑／复制在浅色与深色下的前／在途／失败帧：按钮原文与宽度、正文顶高、确认摘要、页脚和标题
位置都未变化，每次一个写请求（`.git/validation-evidence/patch-20261203-1-dev/feedback-geometry.json`）。

**剩余风险。** `PATCH-20261129-4 放弃未保存` 场景偶发焦点断言超时（`focused: false`）：
Base `c9944f2e` 干净工作树用 `--repeat-each=3` 跑 9 次复现 3 次（dark 390×520 两次、
light 390×844 一次），本候选全量运行中也出现同类偶发；未改其断言或放宽超时。
全量回归、真实环境实景复核与最终判定由 B 执行。

## B 独立复核 — FIX REQUIRED

- 已审查 `c9944f2ec186bfc3e7d285802c4baf18422c7eec..0ee7946c338fc1f7454e83711b05d2e59160e8c3`。
  `main` 复核前工作区与暂存区干净；Slice 60 已关闭，本 Task 无父 Slice。
- **末页不能返回。** 桌面和 390×520 从「继续显示更多」到 105 个存储的末页，
  查看「OpenList 后续页」再关闭详情后，清单只显示 5 行，没有「返回第一页」。
  分页说明用「是否还有下一页」同时决定是否显示返回入口；旧的类型选择入口移除后无法页内返回。
- **慢读后没有变化行提示。** 编辑 NAS 名称并保存一次，等成功短提示结束后放行清单读取；
  新名称正确入表，但没有应有的行高亮。当前高亮计时从写入成功开始，晚到的清单还没显示就已过期。
- **实测：** 生产构建、治理、完整 diff 检查通过；已有浏览器专项 5 例和 Python 清单 5 例通过。
  两个阻塞从页面既有入口复现；日志和末页截图在本机
  `.git/validation-evidence/0ee7946c/b-storage-review/`。完整验收留待修正后的候选。

### 本轮 Developer 指导

1. 在 `StorageManagementPage.tsx` 删掉 `ProviderSummary` 和专用样式，按离线稿收起整块区域，
   保留清单回读状态位置、表格类型列和表单字段。同步调整三份要求／旅程文档中对汇总的当前描述；
   不改清单 API 的 `families`、筛选、游标或响应。
2. `InventoryScopeNote` 用当前游标决定是否显示「返回第一页」，用 `hasMore/nextAfter` 决定是否显示
   「继续显示更多」。在末页（包括删除最后一个末页对象后的空页）点「返回第一页」时清游标回首批；
   只有整个配置没有存储时才显示添加引导。改掉单测中要求末页没有「返回第一页」的断言，
   在现有超上限浏览器用例中从末页查看、关闭、返回，并确认首批条目重新出现。
3. 将变化行的短暂标记从「写入成功」移至「原账号、原页、已读回对应发布版本且行已入表」时消费一次。
   成功提示仍按写回执独立显示。扩展现有保存反馈浏览器用例，拦住保存后的真实清单请求直至提示退场，
   放行后核对新行高亮一次、清单位置稳定且原写请求只有一次。失败后点「重新读取」只发读请求；
   保留减少动态效果分支，不重做其他反馈或核对流程。

修正留在本 Task；Developer 只跑上述受影响门禁，B 复核新候选并完成原验收。

## Developer 返修交接

修正检查点：`68a29200`。基于 Base `c9944f2e`、上一实现 `0ee7946c` 与 B 复核 `b2ef9364`。

- **移除类型汇总。** `StorageManagementPage.tsx` 删除 `ProviderSummary`、`FAMILY_LABELS`、
  `FAMILY_ICONS` 与未被使用的 `STORAGE_FAMILIES` 导入，表格上方不留占位；
  `styles.css` 删除 `.mf-storage-cards/.mf-storage-card*` 四条规则。保留清单回读状态位置、表格
  类型列与添加／编辑／复制类型字段；清单 API 的 `families`、`family`／`q`、游标与响应未改。
- **分页两个方向独立判断。** `InventoryScopeNote` 用 `hasMore/nextAfter` 决定「继续显示更多」，
  用当前 `afterCursor` 决定「返回第一页」；两者都没有且不截断时整块不渲染。无截断文案的纯翻页行
  用 `.mf-storage-paging`（无 warning 底色、无 `role=status`），截断说明仍用原 `.mf-storage-scope-note`。
  末页（含删除最后一个末页对象后的空页）点「返回第一页」清游标回首批；「没有存储」只在
  `data.total === 0` 时出现。
- **高亮移到回读结果。** `markUpdatedRow` 只记 `savedRowRevision`（含 `storageId`），不再在写回执时
  置 `updatedRow`。渲染期在「原账号、原页、`inventory.active.revisionId` 等于该发布版本且行已入表」
  成立时消费一次标记（`spentRowMark` 防止重读重放），2.4 秒计时从该次结果开始；成功提示仍按写回执
  4 秒独立显示。

**实测**（修正候选，生产构建 + 假 API／真实 Python 与 SQLite）：

- `npm --prefix web run test -- run src/features/storage src/shared/api/storage-management-api.test.ts`
  **125** 例通过（`StorageManagementPage.test.tsx` 102 例，含新增「末页空页返回首页」「只有整份配置
  无存储才显示添加引导」「慢读晚到仍高亮一次」）。同组连跑 8 次全部通过。
- `npm --prefix web run typecheck / lint / format:check / build`、`python3 scripts/check_governance.py`、
  `git diff --check` 通过。
- `npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts` **55** 例通过，含改写后的
  「legal over-limit inventory …」（末页查看→关闭→返回首页→首批条目复现）与「storage feedback
  highlights the published row after a held list reread」（拦住保存后的真实清单请求直至提示退场，
  放行后核对高亮一次与单次 PUT）、「storage feedback retries only the list read after a failed reread」
  （核对固定位置标记、行操作禁用，重试只发读请求）。
- `npm --prefix web run test:e2e -- --config=playwright.python.config.ts
  tests/e2e/storage-dialog.python.spec.ts` **10** 例通过，含新增「unfiltered inventory keeps the last
  page returnable and starts no family read」。
- `.venv/bin/python -m unittest discover -s tests -p test_storage_page_local_save.py` 28 例、
  `-p test_v2_storage_operations.py` 20 例通过。
- 反向核对：把高亮改回「写回执即置位」后，新浏览器用例与新增单测均失败，确认它们覆盖原缺陷。
- 生产构建帧证据在 `.git/validation-evidence/patch-20261203-1-fix/`（`evidence.json`、
  `narrow-evidence.json` 与 1280／390×520 截图）。

**剩余风险。** Base 已记录的 `PATCH-20261129-4 放弃未保存` 偶发焦点断言超时未在本轮修改，
本次全量浏览器运行 55 例未见复现。全量回归与最终判定由 B 执行。

## B 返修复核 — FIX REQUIRED

- 已复核完整范围 `c9944f2ec186bfc3e7d285802c4baf18422c7eec..872a3a1972e1076a0a0cdd7c5c00625e2c093161`；
  `main` 工作区与暂存区在复核前干净。类型汇总已经移除，末页可返回，成功提示退场后到达的正确数据仍高亮一次。
- **阻塞：分页后保存，回读失败时原清单仍跳动。** 390×520 从存储管理翻到末页，编辑「本地存储 101」并保存。
  写入已成功，读回请求尚未完成时旧行留在原位。临时读失败后，「返回第一页」随分页区消失；
  表格上沿从 385 px 跳到 321 px。点「重新读取」后分页区又出现，表格下移 64 px。
  两次读取使用同一游标，写入只有一次；问题在于失败时卸载了分页布局，不在保存或查询。
- **实测：** Vitest 178 例、模拟 API 浏览器 55 例、真实 Python／SQLite 浏览器 10 例、
  Python 保存 28 例和存储操作 20 例通过；构建、类型、Lint、格式、治理及完整 diff 检查通过。
  原生窄屏减少动态效果下，从「更多 → 复制」真实发布后丢失响应，点「核实当前状态」读到停用副本，
  未重发写入。日志和窄屏前／失败／恢复截图位于本机
  `.git/validation-evidence/872a3a19/b-review/`。

### Developer 指导：失败时保留分页布局

1. `StorageManagementPage.tsx` 已读回的同一页进入回读失败或重试时，保留该页现有分页区和占用空间，
   在固定回读位置显示「清单未更新／重新读取」。继续禁用旧行操作；停用依赖旧响应的下一页操作，
   不通过隐藏分页区改变表格位置。恢复时仅用该页新响应更新清单和分页状态。
2. 扩展既有 `storage feedback retries only the list read after a failed reread` 浏览器用例：
   在 390×520 的有界清单末页编辑并保存，读回失败后点「重新读取」。对比等待、失败、恢复三阶段的
   表格位置和纵横滚动位置；确认读请求两次均带原游标，写请求只有一次，正确新行出现且恢复后可返回第一页。
   使用现有超上限夹具和回读失败拦截；保留同页失败标记、行操作禁用和重读断言。
3. Developer 运行改动后的相关单测、浏览器用例及 Web 静态门禁；B 在新候选复核这条旅程和适用的原验收。
   不改确认、权限、API 或写入行为。

## Developer 返修交接（分页布局稳定）

修正检查点见本提交。基于 Base `c9944f2e`、上一实现 `68a29200` 与 B 复核 `6754c96e`。

- **失败时保留分页区。** `StorageManagementPage.tsx` 的分页区不再因 `retainedPageFailure` 卸载：
  等待、失败、恢复三个阶段都保留该页原有布局与占位，表格位置不因状态变化。`InventoryScopeNote`
  接受 `stale`，只停用依赖旧响应的「继续显示更多」（带「清单未更新，请先重新读取再继续」标题）；
  「返回第一页」按当前游标保持可用，恢复后按该页新响应重建清单和分页状态。既有失败标记、重新读取、
  旧行禁用与「同账号同页」缓存行为未改。
- **单测。** `StorageManagementPage.test.tsx` 新增「leaves a middle page's paging block unmoved when
  its reread fails」：中间页保存后读回失败，断言分页块仍是同一节点、「继续显示更多」被禁用、
  「返回第一页」可用、行操作禁用；「重新读取」只用原游标 `local-3` 重读该页，恢复后两方向可用、
  仍可翻到末页并返回首批，PUT 只有一次。反向核对：把分页区改回失败时卸载，该用例在分页块断言处失败。
- **浏览器用例。** 改写既有「storage feedback retries only the list read after a failed reread」，
  改为 B 报告的真实入口：`?overLimit=1` 超上限夹具、390×520，从首页点「继续显示更多」到含
  `本地存储 101` 的末页，先滚动页面与表格，再编辑保存；拦住并失败同一次清单回读。等待、失败、恢复
  三阶段的表格页面位置与横向滚动位置都与保存前一致（`tableTop` 385／失败 321 的旧缺陷已不再出现），
  两次回读都带 `after=local-099`，写请求只有一次，恢复后新行高亮一次并可「返回第一页」。
  反向核对：把分页区改回失败时卸载并重建构建，该用例在失败阶段断言处复现 385→321。
- **文档。** 同步 `docs/product-experience.md` 的 List readback 与 `docs/v2-requirements.md`
  的现行细化，说明分页区在回读失败与重试期间保留，以及两个方向各自的可达条件。

**实测**（本候选，生产构建 + 假 API／真实 Python 与 SQLite）：

- `npm --prefix web run test -- run src/features/storage src/entities/storage
  src/shared/api/storage-management-api.test.ts` **179** 例通过。
- `npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts` **55** 例通过；
  其中「storage feedback retries only the list read after a failed reread」在原用例位置上改写并新增
  末页几何断言。
- `npm --prefix web run test:e2e -- --config=playwright.python.config.ts
  tests/e2e/storage-dialog.python.spec.ts` **10** 例通过。
- `.venv/bin/python -m unittest discover -s tests -p test_storage_page_local_save.py` 28 例通过。
- `npm --prefix web run typecheck / lint / format:check / build`、`python3 scripts/check_governance.py`、
  `git diff --check` 通过。

**剩余风险。** Base 已记录的 `PATCH-20261129-4 放弃未保存` 偶发焦点断言超时不在本轮修改；
本轮全量浏览器运行 55 例未见复现。未改确认、权限、API、写入或并发语义。全量回归与最终判定由 B 执行。
