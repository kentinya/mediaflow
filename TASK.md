# PATCH-20261129-1 · 探索页筛选与向下续载

```text
Task ID: PATCH-20261129-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: cf8631c5e701591c39107a8e54ce61d059500b7b
Difficulty: High
Test Level: T3
Planner / Reviewer: B
```

规划基线为 `main`。本次修订前只有 `TASK.md` 的规划草案未提交，暂存区干净、工作区和 Git 可写。
用户已确认离线稿 v2 并授权激活、实施。范围为探索页筛选精简、向下续载、动画和卡片布局。
Slice 51、52、60
作为既有验收参考。适用 `V2-EXPLORE-003–007/013/015`、`V2-UX-015`，参见
[V2 Requirements](docs/v2-requirements.md#current--slice52-experience-refinement-slice52-pass--closed)、
[Product Experience](docs/product-experience.md#current--v2-explore-homepage-slice51-pass--closed)及
[Architecture](docs/architecture.md#current--v2-explore-homepage-slice51-pass--closed)。

用户确认的范围决定按工作流 §3 在独立 Task 内修订 `V2-EXPLORE-003` 的 Web 控件验收。
搜索、筛选准确性、有界浏览和恢复继续为必需结果。后端 `year`、`minVotes`、`minRating` 和排序默认值继续
遵循现有 API 契约。本决定不构成 B 验收或 Slice 终审。
[独立小修工作流](docs/development-workflow.md#31-independent-minor-bugs)

交互参考《MediaFlow-探索页-离线设计稿-v2.html》（本机下载目录，SHA-256
`c4dd96e444cb77c3ae0e9c4f3fc27f27a5f4768ed7e5a06dee3a9ac70b155f96`）。评分、语言、续载和海报动画参考
MoviePilot Frontend `8ee86f71845d6ac0ab61f4474d4cc7206682e00f`。正式验收用该版本与 MediaFlow 候选同视口对照。
[TMDB 筛选](https://github.com/jxxghp/MoviePilot-Frontend/blob/8ee86f71845d6ac0ab61f4474d4cc7206682e00f/src/views/discover/TheMovieDbView.vue) ·
[筛选样式](https://github.com/jxxghp/MoviePilot-Frontend/blob/8ee86f71845d6ac0ab61f4474d4cc7206682e00f/src/styles/common.scss) ·
[探索列表](https://github.com/jxxghp/MoviePilot-Frontend/blob/8ee86f71845d6ac0ab61f4474d4cc7206682e00f/src/views/discover/MediaCardListView.vue) ·
[渐进网格](https://github.com/jxxghp/MoviePilot-Frontend/blob/8ee86f71845d6ac0ab61f4474d4cc7206682e00f/src/components/misc/ProgressiveCardGrid.vue) ·
[海报卡片](https://github.com/jxxghp/MoviePilot-Frontend/blob/8ee86f71845d6ac0ab61f4474d4cc7206682e00f/src/components/cards/MediaCard.vue) ·
[Vuetify 3.7.3 淡入样式](https://cdn.jsdelivr.net/npm/vuetify@3.7.3/dist/vuetify.css)

### 目标与现有缺口

从侧栏「探索」进入，能快速选语言、直接浏览海报，向下滚动时接着看到更多作品。
旧卡片留在原位，新海报按 MoviePilot 的方式逐张出现。慢读、失败和真实末尾各有可辨状态，
用户可原位重读失败批次，关闭作品详情或退出搜索时回到原浏览位置。

1. `ExplorePage` 用横向 `ScrollRegion` 承载全部原始语言，靠横滑才能找到后面的选项。
2. `ExplorePage` 将滑条、人数、应用按钮和待应用提示分开放置。「操作」行又展开下方年份面板。
   后端 `applied` 渲染成重复摘要，占用额外空间。
3. 普通分页会替换全部海报，`ExplorePage` 在下一帧调用 `scrollIntoView` 并移交焦点。
   原视口和新首行之间的跳动打断连续阅读。
4. `styles.css` 使用按视口切换的 2／4／6／8 列。每页最多 20 张，1440px 的六列实排
   6＋6＋6＋2，1600px 起的八列实排 8＋8＋4。

### 实施步骤

1. 原始语言采用 MoviePilot 的圆胶囊单选及顺序。中文、英语、日语、韩语、法语、德语、西班牙语、
   意大利语、俄语、葡萄牙语、阿拉伯语、印地语、泰语取与当前有效目录的交集。再次点选已选语言即取消。
   桌面及窄屏都自然换行，保留目录读取失败和重读入口。
2. 评分行只留紧凑滑条，左侧星标读数显示「全部」或「≥ N」。按 MoviePilot 的 0–10、步长 1，
   0 表示不限。拖动即时更新读数，松手或键盘调整时生效并读取新条件起始结果。删除评分人数输入、
   「应用筛选」「待应用」「操作」行、「更多筛选」及下方年份面板，同时删除「已应用」摘要及对应占位。
   空结果内保留清除条件入口，搜索继续显示实际支持的查询条件。评分排序沿用后端默认最低人数 100，
   评分滑条只发送作品最低评分，Web 省略 `year` 和 `minVotes`。核对 API 的 `applied` 和真实结果。
3. 取消浏览和搜索结果的上一页、下一页、页码和换页定位。复用现有按页读取 API，结果末端进入
   视口下方约 600px 时自动串行读取下一批。首批未填满屏幕且确有更多结果时继续补齐。
   成功后按 Provider＋作品类型＋ID 去重并追加到同一网格。同一上下文只有一个续载／回读请求在途。
   快读不闪等待行，慢读和失败反馈位于列表尾部，失败后自动加载暂停，重试只读原批次。
   全重复批次或数据异常时暂停自动续载，区分数据异常、真实末尾与服务浏览上限。
   全重复批次之后仍有结果时允许手动继续。给键盘和自动触发不可用的环境提供可聚焦的续载入口。
4. 复现 MoviePilot 的海报接入过程。新卡片先稳定占位，图片就绪后，同一槽位由骨架过渡为海报。
   海报由透明到可见，时长约 300ms，缓动为 `cubic-bezier(0.4, 0, 0.2, 1)`。
   已显示的海报滚回视口时直接呈现，减少动态效果时静态接入。缺图和加载失败沿用可读占位。
5. 采用有界滚动窗口。保留视口附近及当前焦点所需的行，只挂载有限数量的卡片。查询缓存保持现有
   16 页总上限，活动网格及其滚动占位也须有明确上限。回收远处行时以当前可见作品及其偏移为锚，
   向上可按需恢复较早内容，向下继续读取合法结果。每次切换类型、筛选、搜索关键词或会话时隔离旧上下文。
   打开详情期间保留背景位置及触发卡片，退出搜索恢复原浏览范围和位置，缓存淘汰后可按原上下文回读。
6. 按网格可用宽度组织连续卡片，390px 两列、1440px 和 1600px 五列，中间宽度可用四列，超宽布局可用
   十列。新批次填接上一批的未满行，各批次之间连续排列。保持 2:3 海报、卡片可读性和内容对齐。
   真实末尾、过滤后少量结果及首批骨架遵守同一列布局。
7. 更新受影响的旧断言并补齐回归。B 验收后按实际交付核对 V2 Requirements、Product Experience
   和 Architecture 中的 CURRENT 呈现叙述，沿用稳定 ID 和原 Slice 验收记录。

### 验收

- [ ] **AC-1 · 原始语言。** 桌面和 390px 上可通过换行直接点完所有可用标签，语言行无横向滚动条。
  核对选中样式、键盘、点同项取消、切换类型时校验目录、目录失败后重读及退出搜索恢复筛选。
  请求传真实语言代码并作用于整个结果集，取消时省略参数。题材行沿用既有行为。
- [ ] **AC-2 · 评分与筛选精简。** 评分行只有滑条和读数，验证按键、鼠标拖动、触摸和 0 恢复不限。
  同一次拖动提交一次有效变更，查询请求只携带有效的最低评分，并保留评分排序默认人数语义。
  浏览、搜索及读取状态均没有「已应用」、独立「操作」行、评分人数编辑、应用按钮、年份面板及空占位。
  验证空结果可清除条件，直接调用现有 API 时合法的显式 0、小数、年份及人数维持原语义，非法值仍被拒绝。
- [ ] **AC-3 · 续载与动画。** 浏览及搜索都靠向下滚动追加，页面没有页码及上一页／下一页。
  对照 MoviePilot，确认只有新就绪的海报约 300ms 淡入，卡片骨架占位稳定，已显示海报回滚时直接出现。
  延迟读取与失败期间原卡片、焦点及视口稳定，快速响应不闪加载提示。验证原位单次重试、重复触发不重复
  请求、少量填屏、末尾与服务上限、无进展批次后的手动续载、键盘入口及减少动态效果。切条件或会话期间迟到响应不混入
  旧结果，也不抢焦点。详情关闭、Esc、浏览器后退和退出搜索能够恢复原位置。
- [ ] **AC-4 · 连续铺满与容量。** 同一视口比较前后截图。1440px 和 1600px 的首批 20 张排为
  5＋5＋5＋5，390px 两列。用首批未满行测试后续卡片补位，只在实际结果尾端留下自然空位。
  校验列数切换点、两种主题、短尾批次、重复身份及空结果。连续向下越过缓存和渲染窗口上限后，
  文档高度、挂载卡片和缓存保持各自上限，向上恢复较早作品仍能稳定读到，并能继续到达合法后续范围。

### 影响范围与不纳入项

产品变更限于 `/explore` 的 Web 筛选、续载和海报布局。复用现有逐页 API、原页长、查询身份、
缓存边界、后端鉴权、Provider、图片来源与 CSP。沿用 `V2-EXPLORE-015` 关于文档长度、
挂载条目有界且前后结果可达的验收含义。读取链路保持零媒体操作、零任务准入。
本 Task 的生产输入以现有仓库页面和 API 为准。离线稿用有限样例展示连续浏览，生产候选另按 AC-4 验证滚动窗口。
其它页面只涉及复用旧摘要断言的测试定位。独立 Task 沿用原 Slice、Roadmap、Progress 的验收记录。

### 测试计划

**Developer · 受影响测试**

- 在 `web/` 执行
  `npm run test -- run src/features/explore/ExplorePage.test.tsx src/entities/explore/explore.test.ts src/shared/api/explore-api.test.ts`。
  验证语言标签选择与取消、滑条提交、剩余控件、API 兼容、请求串行与去重、滚动窗口、
  延迟／失败／重读及搜索和详情返回。
- 在 `web/` 执行 `npm run build`，再执行
  `npm run test:e2e -- --config=playwright.python.explore.config.ts tests/e2e/explore.python.spec.ts --grep 'PATCH-20261129-1|failed filter catalog'`。
  用 `PATCH-20261129-1` 标识新增或实质调整的场景，含宽网格、慢读、失败、超窗口、缓存淘汰后返回和动画。
- 在 `web/` 执行
  `npm run test:e2e -- tests/e2e/deep-link.spec.ts tests/e2e/page-transition.spec.ts --grep 'sign in from root opens the Explore homepage|Explore result context'`，
  以及 `npm run typecheck`。在仓库根目录执行 `git diff --check`。

**B · 独立验收**

- 审查完整 Task Base..候选和构建输入。在 `web/` 执行 `npm run typecheck`、
  `npm run lint`、`npm run format:check`、上述 Explore Web 测试及 `npm run build`。
- 执行 `npm run test:e2e -- --config=playwright.python.explore.config.ts tests/e2e/explore.python.spec.ts`
  及上述两个直接受影响的深链／页面切换场景。使用临时 SQLite、假 TMDB 传输和本地海报 fixture，
  独立核对慢读与失败恢复、真实结果数和服务边界、超窗口前后浏览、查询归属和零业务副作用。
- 同尺寸对比 Base、候选和离线稿的筛选区与卡片布局。用延迟图片、缓存回滚及同视口录像对比
  MoviePilot 和候选的海报接入，从延迟、触发层、缓动及滚动稳定性判断一致性。实际操作桌面／390px、
  深色／浅色、键盘及 reduced-motion。按 T3 执行受影响的真实浏览旅程。

### Developer 交接 · 2026-11-29

- 探索页采用离线稿的语言胶囊、单评分滑条和连续网格。搜索与浏览各保留最近四批，列表最多挂载 80 张
  卡片，继续使用 16 页查询缓存。失败批次可原位重试，详情和搜索返回使用可见作品定位。
- `web/` 执行上述三文件 Vitest，74 项通过。类型检查、变更文件 ESLint 和 Prettier 检查均通过。
  `npm run build` 通过，Vite 仍报告大包体告警。
- Python Explore 浏览器命令扩展筛选为
  `'PATCH-20261129-1|failed filter catalog|390px: two|search with its own|zero-page|Task60.4|a non-top detail|Explore content|provider credential rejection|retired dashboard'`，
  15 项通过。Node 深链与页面切换的两个受影响场景均通过。真实 Python 路径使用临时 SQLite、假 TMDB 和本地海报。
- 治理检查、Harness 文件 Ruff 检查和 `git diff --check` 通过。本机截图在
  `.git/validation-evidence/PATCH-20261129-1/developer/`。
- B 独立验收继续按上述计划执行，包含 MoviePilot 与候选的同视口动态对照及 CURRENT 叙述核对。

### B 独立复核 · 2026-11-29

```text
Reviewed: cf8631c5e701591c39107a8e54ce61d059500b7b..9e8858d0c86b287df9e735800e5b0d54f321d97a
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

完整检查了该范围内的 Web 实现、样式、浏览器回归和测试数据。构建成功，仍有大包体告警。
Python/SQLite 浏览器原套件中，正常筛选与续载、跨窗口前后浏览、慢读和原批次重试共 3 项通过。
从真实登录、搜索和滚动入口额外复现以下阻塞。修正后按原 T3 计划完成复核，包括完整 Explore
浏览器套件及同视口动态对照。本机日志和截图位于 `.git/validation-evidence/9e8858d0/standalone-b/`。

- **B-01 · P1 · AC-3/4。** 登录后搜索「续载长列表」，连续向下浏览到第五批。在第六批慢读时，向上滚动到
  当前窗口的顶部找先前的作品。第六批返回 HTTP 200，屏幕仍停在第二至第五批。继续向上及用 Tab 聚焦
  「加载较早作品」后按 Enter，都找不回第一批。只有先回尾部让第六批加入，再向上滚动，才能继续回看。
  浏览窗口为保留眼前作品暂缓接入第六批，但这份已返回的数据仍占住了续载入口。见 `direction.log` 和
  `earlier-blocked.png`。

### Developer 返修指导

1. 在 `ExplorePage`、`use-explore-window` 和 `ExplorePosterGrid` 中把网络请求完成与批次接入视口分开。
   视口仍在被回收的行时，把已成功的目标批次留在现有查询缓存，解除已完成的读取对另一方向的占用。
   以上滚或「加载较早作品」选择当前窗口前一批，保住眼前作品的位置。随后下滚时按当前尾端选择相邻批次，
   匹配已读的批次时使用现有缓存。验收时从窗口第二至第五批，在第六批慢读中转向回看，确认能直接找回第一批，
   再向下能继续至第六批。滚动和键盘均可继续，视口和焦点稳定，同时维持单请求、4 批显示和 16 页缓存。
2. 在现有 `explore.python.spec.ts` 中补上述用户路径，复用「续载长列表」和 `slow_page_2`。
   新场景标题带 `PATCH-20261129-1`。在 `web/` 先执行 `npm run build`，再执行
   `npm run test:e2e -- --config=playwright.python.explore.config.ts tests/e2e/explore.python.spec.ts --grep 'PATCH-20261129-1'`。
   接着执行 `npm run test -- run src/features/explore/ExplorePage.test.tsx` 和 `npm run typecheck`，在仓库根目录执行
   `git diff --check`。提交本 Task 的修正和实际结果，转回 `READY FOR B REVIEW`。

### Developer 返修交接 · 2026-11-29

```text
Fix checkpoint: Task candidate on main (parent 5139caff)
Root cause: ExplorePage never separated a completed edge read from its
viewport adoption. While page 6 waited in the cache for recycled rows,
awaitingAdoption kept `hold` and the edge guard closed, and the
requestedEdge guard keyed the last request by the unchanged target page.
```

- `ExplorePage` 现在按当前窗口首尾选择相邻批次。已完成但未接入的批次保留在既有分页缓存中，
  不再占用另一方向的续载入口；同一页只由在途、失败态或待接入态去重。`hold` 只表示详情弹层，
  自动滚动、键盘入口与按钮入口在待接入期间继续可用。未接入批次同时进入现有 16 页 LRU，
  4 批显示窗口与单请求约束不变。
- 新增 `PATCH-20261129-1 releases a completed later batch so the earlier edge still reads`。
  从 `续载长列表` 第 2–5 批窗口慢读第 6 批，在返回前移到窗口内仍可见的行，核对第 6 批已 HTTP 200
  但仍未接入；键盘聚焦「加载较早作品」并回车后从缓存找回第 1 批，原作品视口偏移与焦点稳定；
  再向下按尾端恢复第 5、6 批，网络请求保持 `[1,2,3,4,5,6]`。
- 返修前红测：同一新场景对 `9e8858d0` 预构建产物运行，在第 6 批返回后
  「加载较早作品」仍为 `aria-disabled="true"`，场景失败；修正候选通过。
- `web/`：`npm run build` 通过（仍有 Vite 大包体告警）；
  `npm run test:e2e -- --config=playwright.python.explore.config.ts tests/e2e/explore.python.spec.ts --grep 'PATCH-20261129-1'`
  为 7 项通过。本机 4187 端口被既有预览服务占用，实际用同一脚本/场景在 4188 的全新临时
  SQLite、假 TMDB 传输和本地海报上执行；仓库内配置与场景未改端口。B 在干净环境按原命令复核。
- `web/`：三文件 Vitest 74 项通过；`npm run typecheck`、变更文件 ESLint/Prettier、
  深链与页面切换两个受影响场景 2 项通过。仓库根 `git diff --check`、治理检查通过。
- 剩余风险：本 Task 只按受影响范围验证，未执行完整 Explore 浏览器套件或全量 Web 回归；
  由 B 独立验收。批次待接入期间仍受现有 5 分钟 gcTime 约束，超时后按原页重读，属既有缓存淘汰语义。

### B 独立复核 · 2026-11-29 · 第 2 轮

```text
Reviewed: cf8631c5e701591c39107a8e54ce61d059500b7b..7cb205f38f3b53976a6f973682c56954705177e5
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

- **B-01 已修复。** 登录后搜索「续载长列表」，第五批看完、第六批慢读时转向上滚，第一批自动接回。
  再上滚即可看到首批，随后向下能找回第六批。键盘复测也通过，原作品位置和焦点稳定，六批各请求一次。
- **B-02 · 完整 Explore 回归门禁。** 搜索「午夜法庭」遇到上游 500，数据源恢复后点击「Refresh」，
  页面显示原关键词和六张结果海报。仓库里的浏览器测试仍查找本 Task 已移除的「已应用」摘要，
  首次简化筛选的提交 `9e8858d0` 漏改了这条断言。独立复测用当前关键词和实际作品卡片验证恢复，单项通过。
- Web 构建、类型、Lint、格式、74 项 Vitest 和 2 项深链／切换场景通过。真实 Python Explore 浏览器全套
  23 项通过、1 项失败，失败项为 B-02。原日志、trace 和两次独立复测位于
  `.git/validation-evidence/7cb205f3/b-review/`。同视口视觉对照待 B 收尾。

### Developer 返修指导 · B-02

1. 在 `web/tests/e2e/explore.python.spec.ts` 的 `an upstream 500 on search stays bounded and explicit retry recovers`
   场景保留现有 500、无媒体或任务效果提示和刷新操作。更新这条测试的恢复断言，确认搜索状态包含
   `当前关键词「午夜法庭」`，并且「午夜法庭 (2007)」作品按钮可见。
2. 在 `web/` 执行 `npm run build`，再执行
   `npm run test:e2e -- --config=playwright.python.explore.config.ts tests/e2e/explore.python.spec.ts --grep 'an upstream 500 on search'`。
   执行变更文件格式检查和根目录 `git diff --check`，提交修正与实际结果，转回 `READY FOR B REVIEW`。
   完整浏览器回归与收尾验收由 B 执行。

### Developer 返修交接 · B-02

- `an upstream 500 on search stays bounded and explicit retry recovers` 保留原有 500 失败状态、
  「没有产生任何媒体或任务效果」和显式 Refresh；恢复断言改为检查搜索状态含
  `当前关键词「午夜法庭」`，并确认「午夜法庭 (2007)」作品按钮可见。未改生产代码。
- `web/`：`npm run build` 通过（仍有 Vite 大包体告警）；
  `npm run test:e2e -- --config=playwright.python.explore.config.ts tests/e2e/explore.python.spec.ts --grep 'an upstream 500 on search'`
  1 项通过（2.5s）。变更文件 Prettier 检查与仓库根 `git diff --check` 通过。
- 本机 4187 原有临时预览进程已停止，上述浏览器命令使用配置内的全新 Python harness、临时
  SQLite、假 TMDB 传输和本地海报执行。完整 Explore 浏览器回归与收尾验收由 B 执行。
