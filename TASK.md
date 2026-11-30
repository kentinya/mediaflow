# Task PATCH-20261130-1 — 整理规则页体验修复

用户确认按独立修复处理并明确要求激活。Developer 可按本 Task 开始实施，完成受影响的检查后提交候选交 B 独立复核。
[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)

```text
Task ID: PATCH-20261130-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: 0726a860daa4e4c3a8c1f9983e198bc5b595ac54
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

### 启用范围与基线

按工作流第 3 节核定为已验收整理规则工作台的有界体验修复。用户确认的方案替换 `V2-RULES-001/006/009/011/012` 中关于概览和绑定的位置、手动刷新、单项测试入口、元数据诊断拆分及完整检查入口的呈现约定。绑定仍按原权限进行四策略管理，完整检查仍可显式运行在真实 Active。分类模板负责预填既有字段，选路径复用已授权的目录读取，Provider 诊断沿用已选 Provider、请求约束和既有权限。保留 `V2-RULES-008` 所需的可操作依赖反馈和恢复，在对应失败、空态及表单位置呈现。

本 Task 以此范围及下列验收表核对候选。交付验收时同步现行旅程和条款中被替换的呈现措辞。Slice 54 的验收历史及当前 Slice 60、Roadmap 和 Progress 保留。
[开发流程](docs/development-workflow.md#3-state-machines) · [V2 整理规则验收条款](docs/v2-requirements.md#current--organizing-rules-dialogs-and-readability-slice54-pass--closed)

启用前 `main` 与 `origin/main` 同指 Task Base，工作区仅有本 Task 规划稿，暂存区干净，治理预检通过。`PLANNED` 表示正式启用并等待 Developer 开始，实际实施时进入 `IN PROGRESS`。上一独立任务验收与后续修正保留于 Git。
[上一独立任务验收](https://github.com/kentinya/mediaflow/blob/067082de80436795937ceaf7970855ad5fcbd5b9/TASK.md) · [表单确认旅程](docs/product-experience.md#current--form-discard-confirmation)

### 目标与复现基线

管理员从「整理规则」查看生效策略、进入相应表单、快速维护分类条件，再执行所需诊断并保存。现有清单把名称和 ID 分行，列宽随内容变化，摘要有英文技术值。设置和测试切换时按钮尺寸不一致。命名输入用普通文本显示变量。分类编辑区统一渲染于列表下方，并列显示 `mediaType` 和 `mediaTypes`，相对路径依赖手填。元数据原有测试将离线检查和显式在线查询放在同一个流程，完整策略检查单独位于概览。
[规则工作台](web/src/features/rules/RulesWorkspacePage.tsx) · [规则表单卡](web/src/features/rules/RulesObjectCard.tsx) · [规则表单](web/src/features/rules/RulesObjectForm.tsx) · [摘要与发布服务](mediaflow/application/configuration_objects.py) · [诊断服务](mediaflow/application/rules_object_analysis.py)

界面以 Task Base 的实际页面为基线。页内列表和添加、编辑、复制卡片采用定稿内容，所有原有受支持的字段、默认行为和隐藏值都须可往返。滚动条、遮罩、开合动画、窄屏、键盘焦点和放弃修改确认复用现有组件。定稿样例仅用于验收界面和交互，数据验收使用真实配置或隔离测试夹具。
[整理规则使用旅程](docs/product-experience.md#current--organizing-rules-dialogs-and-readability-slice54-pass--closed) · [滚动区域](web/src/shared/ui/scroll-area.tsx) · [弹窗卡片](web/src/shared/ui/modal-card.tsx) · [表单离开确认](web/src/shared/ui/form-exit.tsx)

定稿固定副本位于本地 `.git/validation-evidence/0726a860/PATCH-20261130-1-approved-design/MediaFlow-整理规则-离线设计稿.html`。
SHA-256 `ce3b620eaefb2db0de391029c4ec0a193aad0091d6012f04c4b338a45ac93d67`。

### 实施范围与顺序

1. **概览、七个清单与自动更新。** 概览上方显示真实策略数量及启用概况，下方承接类型策略（策略绑定）的完整清单、搜索、状态筛选及添加、编辑、复制。原入口和编辑深链仍到达对应列表或卡片。移除原概览中独立的流程关系、缺口引导及完整检查区，保留配置不可用、权限不足和空列表所需反馈。七个清单统一列对齐，同行显示「名称 / ID」，长值可读、可复制，摘要使用简短中文且可搜索。删除日常刷新按钮。进入、发布成功、页面可见期间出现新 Active 时自动读取，由现有读取与发布权威提供版本。背景读取保持表单、筛选和滚动位置，丢弃晚到的旧响应。读取失败时标明旧数据和恢复入口，旧数据不得显示为当前 Active。保存状态未知时沿用核实发布结果的入口，避免自动重提。
2. **卡片与诊断。** 覆盖绑定、识别类型、识别规则、元数据、命名、分类、整理策略七个族的添加、编辑、复制。保留双入口的卡片使用相同的「设置／单项测试」尺寸约束，选中态和内容高度均不改变按钮宽高。绑定、整理策略仅保留设置。识别类型原单项测试位置改为唯一的 Web「完整策略检查」入口，针对已发布的精确 Active 运行真实识别竞争、策略绑定和规划，注明未保存的表单内容未参与，在线元数据调用须由用户另行触发。识别规则、命名和分类保留既有本对象测试。
3. **元数据诊断。** 将原单项测试换为「测试连通性」和「查询指定媒体」。前者对当前候选配置对应的 Provider 发出一次新的有界连通性探测，分辨缺配置、鉴权、超时与限流。后者输入标题和可选年份，按该策略的查询类型、语言、区域及匹配规则查询，分别反馈找到、无结果、需确认的候选和技术失败。两种诊断独立触发、独立显示结果，相关设置变化时标记结果过期，晚到响应不得覆盖另一项或新打开的卡片。复用 Provider 接口、已有请求约束和凭据脱敏，保留现有 API/CLI、DryRun 和自动化预检调用者。
4. **命名模板。** 电影和剧集的六个模板输入内高亮受支持的占位字段，按字段组区分颜色，普通字面内容保留原输入样式。带格式的占位符（例如 `{season:02}`）完整高亮。维持可读对比度以及文本编辑、选区、复制粘贴、中文输入法、多行和长模板行为。保存、预览和已存内容使用原始模板值及现有渲染语义。
5. **分类规则内部编辑。** 点击某条规则的编辑按钮，表单紧跟该行展开。添加规则打开小于外层卡片的子弹窗，提供空白规则、下表八种模板和「添加并继续」。本次添加或编辑先更新外层草稿，确认外层保存后发布。媒体类型只显示一个电影／剧集多选项，兼容 `mediaType`、`mediaTypes` 及两者共存时 `mediaType` 优先的现有匹配语义。类型、地区、语言勾选及适用的类型标签可多选，用颜色和文字区分，保留既有自定义值、自由关键词及数值条件。排序、优先级、命中、停继和回退语义延续。
6. **分类目标路径。** 在已选媒体库内复用现有只读目录浏览，支持选择库根或现有子目录，也允许填写通过既有校验的新相对目录。切换媒体库时隔离目录请求并重新校验路径，拒绝越界路径、无权库和无效目录。应用发布负责精确版本校验。选择目录、取消或保存规则期间均不创建目录或执行媒体文件操作。

相关约束为 `UX-001/002/004`、`REQ-META-003–010`、`REQ-NAME-001–005`、`REQ-CLASS-001–005`、`V2-RULES-001/006/008–012`。
[产品需求](docs/requirements.md) · [V2 需求](docs/v2-requirements.md) · [架构合同](docs/architecture.md) · [只读目录服务](mediaflow/application/storage_browser.py)

### 分类规则模板

模板按下表顺序呈现。条件、名称、优先级和路径可改，连续使用同一模板能产生不同规则 ID。定稿中的电影库、剧集库和归档库分别对应下表建议。自动预选需有可用的真实目标，沿用用户已选目标或唯一可确定的匹配，其他情况明确提示选择。

| 模板 | 媒体类型 | 预填匹配条件 | 优先级 | 建议媒体库 | 相对路径 |
| --- | --- | --- | ---: | --- | --- |
| 动画电影 | 电影 | 类型 Animation | 110 | 电影库 | 动画电影 |
| 国产剧 | 剧集 | 地区 CN | 100 | 剧集库 | 国产剧 |
| 国漫 | 剧集 | 地区 CN，类型 Animation | 120 | 剧集库 | 国漫 |
| 华语电影 | 电影 | 地区 CN、HK、TW | 90 | 电影库 | 华语电影 |
| 纪录片 | 电影、剧集 | 类型 Documentary | 130 | 归档库 | 纪录片 |
| 欧美剧 | 剧集 | 地区 US、GB、FR | 70 | 剧集库 | 欧美剧 |
| 日韩剧 | 剧集 | 地区 JP、KR | 90 | 剧集库 | 日韩剧 |
| 外语电影 | 电影 | 语言 en、ja、ko、fr | 50 | 电影库 | 外语电影 |

### 验收页面与通过条件

| 页面或入口 | 可观察的通过条件 |
| --- | --- |
| 整理规则 → 概览，七族清单 | 实际 Active 数量与绑定清单一致。七个清单表头和行在短、长、中英文值下对齐。「名称 / ID」同行，中文摘要可搜索。正常页没有刷新按钮和旧概览区。成功发布后、另一会话发布后以及页面重新可见时，自动更新至真实 Active，筛选、滚动和编辑草稿保留。加载、空、不可用、无权和暂时读失败分别可辨，失败后能安全恢复。 |
| 七族清单 → 添加、编辑、复制（21 个入口） | 逐一打开，检查设置字段、旧数据及旧编辑深链。所有保留的双入口共享同一宽高规格，实测记录点击设置和点击测试前后尺寸。卡片用现有滚动指示、动画、关闭和放弃确认，桌面 1440×900、窄屏 390×520、短屏 390×300 均可到达底部控件。用深浅主题、键盘及减弱动画分别核对。 |
| 命名规则 → 设置／单项测试 | 六个模板区分别可见变量高亮，普通文本和格式修饰符正确显示，修改并保存后原始字符串准确读回。用电影、单集、多集及长模板跑现有预览并对比结果。 |
| 分类规则 → 设置 → 添加规则、行内编辑、目标目录 | 编辑第一、中间和最后一条时就地展开。子卡片清楚小于外层，可连续添加全部八种模板。兼容旧字段与自定义值，多选可撤回。选择库根、子目录或合法手输路径，切库或取消后原状态正确，越界、无权和读失败明确可恢复。关闭带草稿的子卡片或外层卡片时，焦点、草稿和确认行为与当前交互一致。 |
| 分类规则 → 单项测试 → 保存 → 同一清单读回 | 在剧集分类草稿同时添加国产剧与国漫，国产动画命中国漫、国产非动画剧命中国产剧。电影和剧集的纪录片均匹配。外层保存前 Active 无新增规则，保存成功后列表与重新打开的表单反映同一已发布版本。并发版本冲突保留草稿、指出生效版本，保存未知时可核实且不会重复提交。 |
| 元数据策略 → 测试连通性／查询指定媒体 | 打开或切换卡片时无 Provider 请求。用隔离 Provider 验证连通成功、鉴权失败、超时及 429。用已知电影和剧集验证有结果、无结果和歧义，查询按当前策略执行。交叉关闭、编辑和切换两项测试时，结果仍归属其原候选或标记过期。 |
| 识别类型 → 完整策略检查，其他测试入口 | 原识别类型单项测试位置可执行精确 Active 检查。真实竞争选中类型 C，复用 A 命名和分类仍输出类型 C。过期结果可辨，未保存候选无法混入，测试及预览全程零 Storage 写入。绑定、整理策略中无原测试入口，识别规则、命名、分类各自测试可用。 |

### 测试与交接

采用 T4，覆盖并发发布后的精确 Active 读回、Storage 目录访问权限及显式 Provider 测试边界。

**Developer — 新增／修改与直接受影响测试。** 根目录运行下列 Python 测试。Provider 测试用 mock 或本地服务，Storage 测试用临时目录。断言目录选择和诊断零写入、C 复用 A 时保留 C、旧分类配置可往返、冲突和未知发布结果安全，测试结果精确归属请求。

```sh
.venv/bin/python -m unittest tests.test_v2_rules_workspace tests.test_v2_rules_workspace_commands tests.test_v2_rules_workspace_previews tests.test_v2_rules_object_analysis tests.test_classification_destination_contract tests.test_configuration_classification tests.test_naming tests.test_storage_browser tests.test_metadata
```

在 `web/` 运行下列现有用例及其中新增的定向回归。复用现有真实应用 harness，增加 `web/tests/e2e/rules-workspace.python.spec.ts`，将其排除于假的 API 浏览器套件。开发阶段运行新加或直接受影响的真实应用场景。浏览器聚焦清单、卡片、自动更新、路径选择、诊断与保存读回。变更文件运行适用的格式、Lint、类型检查。根目录运行 `git diff --check` 和 `python3 scripts/check_governance.py`。交接提交 SHA、实测结果和未决问题。

```sh
npm run test -- run src/features/rules/ src/entities/rules/ src/shared/api/rules-workspace-api.test.ts src/shared/ui/rules-form-styles.test.ts
npm run build
npm run test:e2e -- tests/e2e/rules-readiness.spec.ts tests/e2e/rules-identity.spec.ts
```

**B — 独立验收与完整回归。** 复核 `Task Base..候选 SHA`，运行 T4 的适用完整回归与安全、构建及生产制品校验。用独立 Python 进程、临时 SQLite 和本地 Storage/Provider 夹具驱动生产 Web 构建，复现另一会话发布时的自动更新、精确 Active、分类草稿保存读回、只读目录权限和两项元数据诊断。在 `web/` 构建后单独运行下列真实应用测试。逐项检查验收表、21 个卡片入口、按钮测量及三种视口，保存候选绑定的日志、截图与结果。按独立修复流程记录 `PASS` 或 `FIX REQUIRED`，包括实际测试结果和关闭指针。

```sh
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/rules-workspace.python.spec.ts
```

[T4 共享完整验收](docs/development-workflow.md#shared-full-regression-commands)


### 边界

保留既有 RBAC、发布原子性、配置快照绑定、策略计算语义和输出路径构成。诊断、目录浏览和自动更新不创建任务、不授予执行权限、不写入媒体。此 Task 限于整理规则及其直接复用的读取、权限和诊断接口。系统设置、自动化、媒资整理执行器、现有外部调用契约及闭合 Slice 历史均在范围外。

### B 复核 · FIX REQUIRED

```text
Reviewed: 0726a860daa4e4c3a8c1f9983e198bc5b595ac54..646ea043ee4ed7452cc0f9393d9c2e8a30ab5579
Handoff: f796f64141e0afa098e2562df5616effa8e16926
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

交接提交与候选之间只改 `TASK.md`。B 从候选源码构建生产 Web，通过临时 SQLite 的真实 Python 应用验证。
`npm run build` 和 Task 指定的真实浏览器用例 5 项通过。另在 1440×900、390×520、390×300 分别打开七族添加、编辑、复制共 21 个入口。
所有 15 个双入口卡片的设置和测试在切换前、切换后、切回均为 112×36 CSS 像素，另 6 个卡片仅显示设置。
补测发现以下验收阻塞。T4 完整回归、生产制品校验和未覆盖的验收旅程由 B 在修正候选上执行。

1. **合并概览并保留绑定卡片的返回位置。** 生产构建仍有独立「类型策略」页面。从概览点「添加类型策略」，背景立即跳到 `?section=typeBindings&dialog=create`，策略数量区消失，关闭后停在独立清单。令旧绑定入口指向合并页。添加、编辑、复制及原编辑深链都以同一个概览为背景，关闭或保存后回到原绑定清单，保留筛选、滚动和焦点。补测三个入口和旧地址。
2. **落实清单行的「名称 / ID」。** 三种视口下七族样例均只有分开的名称和 ID 元素，行内缺少 `/`，分类与窄屏命名样例仍整段换行。把分隔符放进实际行内容，并在横向滚动区域中给常见长值保留同行空间。补测所有七族的实际行文本和长值布局，保留完整值可读、可复制。
3. **按定稿补齐分类子卡和路径交互。** 在相同视口选「国漫」，候选子卡没有任何表单输入，定稿子卡有 15 个输入控件，可直接调整规则、匹配条件和目标目录后再添加。恢复子卡内编辑及连续添加、行内编辑的取消和应用。子卡复用现有滚动指示与开合动效。选「纪录片」时电影和剧集两个已选项的前景、背景色完全相同，需按选项区分。真实浏览中「选择库根」清空路径并关闭选择器，随后保存被前端校验拒绝且未发发布请求。按现行非空相对路径校验及定稿，把库根明确作为浏览起点，仅确认有效的库内相对目录，保留取消和旧目标。回归模板可修改、同组多选颜色、实际目录选择、保存读回及零媒体写入。
4. **让两项元数据诊断遵守实际输入和请求预算。** API 补测分别提交同一标题的 1999 与 2024，两次调用的 Provider 均收到 `year=None`。查询诊断须把有效年份传入 Provider 与候选评分，结果绑定提交时的标题、年份和策略，编辑采样后应标为过期。连通性探测使用 TMDB 适配器和隔离传输，`maxProviderRequests=1`、`maxSearchPages=3`、`retryCount=0` 时实际请求第 1、2、3 页，结果仍称一次。探测应只发一次有界的全新请求，按真实行为记录证据并区分限流、超时和鉴权。用两组年份及多页响应补足真实传输回归。

本地证据在 `.git/validation-evidence/646ea043ee4ed7452cc0f9393d9c2e8a30ab5579/B-review/`。
`real-rules.log`、`card-size-matrix.log`、`native-overview-and-design.log`、`browser-repro.log`、`metadata-year-proof.log`、`metadata-probe-proof.log` 和同目录截图记录了执行结果。

### Developer 交接 · 修正轮

源码提交 `6d60f071`、`7036bcee`（Task Base `0726a860daa4e4c3a8c1f9983e198bc5b595ac54`）；B 以 Task Base..候选 HEAD 复核。未推送、未发布、未自签 PASS。

- **概览与绑定返回。** `section=typeBindings` 及旧绑定卡片/深链统一呈现合并概览：真实数量、启用概况与绑定清单为同一背景；添加、复制、编辑卡片不再跳到独立清单。关闭/保存回到原清单，保留筛选、滚动与精确入口焦点；补测添加背景、旧地址和编辑深链。概览数量链接中绑定项也回到同一合并页。
- **清单行身份。** 「名称 / ID」分隔符进入实际行内容；固定列宽调整为 1080px 表格、首列 36%，姓名/分隔符/ID 不换行，ID 可横向滚动读取，长值仍完整可复制。真实 Python 构建在 1440×900、390×520、390×300 对七类清单实测首行名称与 ID 顶部相差小于 2px。
- **分类候选卡片。** 添加规则子弹窗复用完整规则编辑器（>=15 个输入），空白或八模板直接预填后可改规则、条件与目标目录；添加/添加并继续更新外层草稿，连续添加会生成不同 ID。行内编辑新增取消/应用；有未添加修改时关闭子卡先确认放弃，继续编辑保留输入。电影/剧集选中项使用不同前景/背景色（真实浏览器实测颜色不同）。目录浏览以库根为起点，根目录不提供最终确认，只确认库内相对目录；取消保留旧目标，切库隔离旧请求并复核路径，全程零媒体写入。
- **元数据诊断。** 查询诊断把提交年份传入 Provider 查询、候选评分与结果身份，返回 `submittedQuery`（标题/年份）；样本变化使该结果过期。连通性探测固定单页、单请求、不重试，并返回 `probeLimits`；真实 TMDB 适配器 + 隔离传输覆盖鉴权、限流、超时及 1999/2024 年份与多页响应。前端仍只在显式按钮触发，两个结果独立、晚到响应不覆盖。
- **验证（实际运行）。** 根目录 `.venv/bin/python -m unittest tests.test_v2_rules_workspace tests.test_v2_rules_workspace_commands tests.test_v2_rules_workspace_previews tests.test_v2_rules_object_analysis tests.test_classification_destination_contract tests.test_configuration_classification tests.test_naming tests.test_storage_browser tests.test_metadata` — 310 项通过。`web/` 的 `npm run test -- run src/features/rules/ src/entities/rules/ src/shared/api/rules-workspace-api.test.ts src/shared/ui/rules-form-styles.test.ts` — 9 个文件 153 项通过；`npm run typecheck`、`npm run lint -- --quiet`、`npm run format:check`、`npm run build` 通过。`npm run test:e2e -- tests/e2e/rules-readiness.spec.ts tests/e2e/rules-identity.spec.ts` — 20 项通过；`npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/rules-workspace.python.spec.ts` — 6 项真实 Python/生产构建场景通过（概览合并背景、三视口行身份、完整策略入口、元数据无自动 Provider、命名高亮、分类候选/连续添加/行内取消应用/根目录起点/目录浏览）。`ruff check`、`ruff format --check`（改动 Python 文件）、`python3 scripts/check_governance.py`、`git diff --check` 通过。
- **测试调整与新增。** 保留任务既有覆盖，更新因当前入口变化而失效的导航、分类 Add 后行内展开、根目录确认及「完成」文案断言；新增合并概览背景/焦点、旧绑定地址与编辑深链、行文本分隔符、候选编辑与取消/应用、候选放弃确认、电影/剧集色差、根目录起点、年份绑定与样本过期、真实 TMDB 单页探测和失败分类测试。未通过删断言、重试或弱化超时处理失败。
- **文档。** 同步 `V2-RULES-001/006/011` 与现行整理规则旅程：旧绑定入口指向合并概览、名称/ID 同行、候选卡片可编辑与取消/应用、库根仅浏览起点、查询年份进入 Provider/评分且样本变化过期、连通性仅一次单页请求。
- **未决/风险。** 真实 Python 场景未直接点击 Provider 诊断（环境无外部凭据）；年份、单页与鉴权/超时/限流由隔离 TMDB 传输及应用/API 测试覆盖，B 可在独立临时夹具上复验。三视口、21 个卡片入口、深浅主题及完整 T4 回归仍由 B 在候选上执行。既有未渲染旧分支未在本轮四项阻塞内扩展处理。

### B 复核 · 修正轮仍需修复

```text
Reviewed: 0726a860daa4e4c3a8c1f9983e198bc5b595ac54..7036bcee98539cc6e782db2e17d21ee1b4bdee7a
Handoff: 5c9bf27194591b5462802dfc0412866d21cf931f
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

真实应用复验通过合并概览及绑定卡片返回、七族带分隔符的同行身份、模板可编辑和电影／剧集选中色区别。三个视口各打开 21 个入口，所有保留双入口均为 112×36 CSS 像素。另一会话发布后，打开的表单保留筛选和输入，旧基线提交返回 409，未覆盖新 Active。确认国产动画、国产剧、两种媒体的纪录片命中，已有目录 `Live/Gamma-Directory` 保存后按原值读回，期间零媒体写入。实点两项元数据诊断，隔离 Provider 的连通结果为单次访问，已知电影带年份命中，改输入后旧结果过期，未知电影返回无匹配。完整流程使用已发布的 Active，类型 C 复用 A 的命名和分类策略后仍为 C，未包含表单草稿。

以下内容留在同一 Task 修复。

1. **目录浏览无法从不存在的模板路径回到库根。** 在「动画电影」模板保留预填路径，点击「浏览目录」发起 `动画电影` 的读取，真实 API 返回 404。当前面板只提供关闭和重新读取，后者再次读取同一路径。真实库根可访问且包含 `Live`，目前需要关闭浏览器并手动清空草稿路径才能看到它。让路径不存在或无效时可直接从库根继续浏览，保留尚未确认的原路径及取消行为。原生回归从预填值进入，使用实际子目录保存读回。
2. **目录确认会把选中的精确路径改成同名目录。** 临时媒体库同时存在 `B padded folder` 与末尾带空格的 `B padded folder `。真实 GET 200 保留了后者的精确路径，点击「选择当前目录」却把草稿写成前者。选择器须保留 API 返回的合法路径组件字面值，并让同名可视项的边界空格可辨。补测两目录并存时选择、预览、保存和读回的一致性，保留越界拒绝。
3. **短屏子卡和外卡一样大。** 390×300 实测两卡均为 382×292，390×520 两卡均高 512。让子卡在窄屏和短屏保持可见的外层边界，维持现有滚动指示及固定底部按钮。用正常动效和减弱动效验证滚到最后一个条件及确认按钮仍可操作。
4. **同步 AppShell 的旧概览回归。** 全量 Vitest 的 `AppShell.test.tsx` 仍等待「规则关系概览」并要求页面无搜索框。依据本 Task 验证合并概览只含一个绑定清单本地搜索，保留顶栏没有搜索框的约束。修正后复验相应用例。

候选结果为 Python 2,391 项中 1 项失败、7 项跳过。失败是 `TASK.md` 的测试责任标题与已有文档检查约定不符，B 已在本记录中修正标题，重跑 `tests.test_release_security` 的 8 项通过。Vitest 为 1,804 项通过、1 项失败。Web E2E 315 项、真实 Rules E2E 6 项、Python/Web 静态检查、生产构建、wheel 源码外安装和 Docker 安全检查通过。Docker 初次受本机临时目录挂载影响，改用同一镜像和共享的临时目录通过。修复候选由 B 按 T4 重新验收。

日志、候选镜像和 wheel 摘要、三视口截图及本轮补测脚本位于本地 `.git/validation-evidence/7036bcee98539cc6e782db2e17d21ee1b4bdee7a/B-review/`。

### Developer 交接 · 第二轮修复

源码提交 `e5921ccc`、资料澄清 `c7261efe`（Task Base `0726a860daa4e4c3a8c1f9983e198bc5b595ac54`）；B 以 Task Base..候选 HEAD 复核。未推送、未发布、未自签 PASS。

- **目录根恢复。** 目录读取失败现在保留失败请求的精确路径；对 `not_found`、`not_directory`、`invalid_path` 提供「从库根开始浏览」，读取真实库根时不清空、不替换外层草稿，取消仍保留原路径。失败提示明确当前草稿路径保持不变。真实 Python 场景从「动画电影」模板预填值进入，实际 404 后从库根进入 `Live` 并保存，重新打开同一已发布策略读回 `Live`。
- **精确路径与边界空格。** 选择器确认改为直接使用 API 返回的路径组件，不再逐段 `trim`；同名 `B padded folder` 与 `B padded folder ` 同时存在时，行内以 `␣` 和「首尾空格，按原值选择」区分，确认、目标预览、发布与重新打开均保留尾部空格。Python 领域规范化和 rules 命令发布/读回新增同名边界空格覆盖。
- **短屏子卡。** 720px 及以下、420px 及以下断点将子卡外层内缩提升到 16px、最大高度收至 `calc(100dvh - 32px)`，头部/底部固定，保留原有 measured scroll 指示；真实 Python 在 390×520、390×300 及减弱动效下实测子卡宽高均小于外卡，滚到表单底部后「添加」仍可操作。
- **AppShell 回归。** 旧用例改为等待合并后的「规则概览」，断言 main 内只有唯一绑定清单本地搜索「搜索识别类型名称」，顶栏仍无搜索框；复验通过。
- **验证（实际运行）。** 根目录 9 个 Task 指定 Python 模块：314 项通过。`web/` 规则相关 Vitest 9 个文件 155 项通过；`npm run typecheck`、`npm run lint -- --quiet`、`npm run format:check`、`npm run build` 通过。`npm run test:e2e -- tests/e2e/rules-readiness.spec.ts tests/e2e/rules-identity.spec.ts`：20 项通过。`npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/rules-workspace.python.spec.ts`：7 项真实 Python/生产构建场景通过（新增短屏子卡和预填不存在路径→库根→保存读回；原 5 项保留）。`ruff check`、`ruff format --check`（本轮 Python 文件）、`python3 scripts/check_governance.py`、`git diff --check`、`tests.test_release_security` 8 项通过。
- **测试调整与新增。** 新增缺失模板路径根恢复、边界空格同名目录选择/预览/发布、发布后重新打开精确读回、短屏/减弱动效子卡边界，以及 AppShell 合并概览唯一本地搜索回归。未删除既有断言、未增加重试或弱化超时。
- **文档。** 同步 `V2-RULES-011` 和现行整理规则旅程：子卡窄/短屏边界与固定底部、缺失路径从库根继续且保留草稿、确认路径按 API 字面值（含边界空格）保存。
- **未决/风险。** 真实 Python 夹具没有同名边界空格目录，该场景由 Web 单测和 rules 命令发布/读回覆盖；B 的临时夹具可复验真实浏览与保存。21 个卡片入口、深浅主题、完整 T4 回归、生产制品和打包校验仍由 B 在候选上执行。Provider 诊断沿用上一轮已验收实现，本轮未改。
