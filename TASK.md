# Task PATCH-20261130-1 — 整理规则页体验修复

用户在真实测试站复看弹卡后指出五处与离线定稿的差异，并要求打回原 Task。B 撤回上次通过决定。历次修正、原始范围和完整交接见 `2fa352c8:TASK.md`，上次 T4 结果见 `2b1efd93:TASK.md`。
[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)

```text
Task ID: PATCH-20261130-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: 0726a860daa4e4c3a8c1f9983e198bc5b595ac54
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
Reviewed: 0726a860daa4e4c3a8c1f9983e198bc5b595ac54..aa2bf5c00885a2a7a30d13c8e205200201f7cdbe
Handoff: 32a0639787899b705c4e537c44a6401ff3f47990
Prior PASS: 2b1efd9340c4cf06ed13ab2f297cd50d78136c88
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: DEVELOPER FIX SAME TASK
```

## 当前修正 · 元数据单项测试按当前发布版本恢复

**B 决定为 FIX REQUIRED。** `aa2bf5c0..32a06397` 只有本文件差异。上轮两个阻塞已复验通过。在 390×520 与 390×300 下，分类自定义长题材可读、可保存，并可在行内准确读回。识别类型的完整流程检查在版本冲突和重读失败时各显示一组恢复提示，重读成功后保留草稿与输入，手动重跑使用新版。

在「整理规则 → 元数据策略 → 编辑 → 单项测试」查询 `One`、年份 `2001`，查询成功。另一会话编辑同一策略，把语言从 `zh-CN` 改为 `en-US` 并保存。第一会话的后台清单已读到新策略，原查询结果仍显示为有效。按提示再次查询，连续两次收到版本冲突，连通性测试同样被拒绝。关闭并重新打开同一策略后，查询名称和年份为空，重新输入以后查询才成功。旧结果和当前可测试状态由此脱节，提示的「请重新查询」无法恢复。适用 `V2-RULES-006/011`。[单项测试的现行旅程](docs/product-experience.md#current--organizing-rules-dialogs-and-readability-slice54-pass--closed)

### 开发指导与验收

1. 在 `RulesObjectCard.tsx` 向 `MetadataDiagnostics.tsx` 提供清单已观察到的 Active。让两项诊断的证据关联各自提交时的候选、样本与精确版本。清单读到新版后把旧结果标为过期；后台直接拒绝旧版本时，也进入同一个卡内恢复状态。新版被观察到后才收到的旧结果只作为过期证据显示。
2. 当本卡的诊断基线过期，在「单项测试」内提示已发布配置变化，并提供「重新读取当前 Active」。沿用现有表单权威读取，保留表单草稿、媒体名称、年份及两项各自的历史结果。重读失败时保留入口并说明可再次读取。读取成功后由用户点击所需诊断，用新版的修订 ID、版本和摘要提交当前候选。重读只读取配置。保存仍使用表单原有的基线配对及冲突恢复。
3. 用现有真实 Python/SQLite 浏览器用例扩展两会话旅程。先执行两项诊断，第二会话修改同一策略语言后保存，核对原结果过期。用完整流程现有的两会话方式覆盖后台清单暂时读不到新版时服务端先返回冲突，随后在卡内重读失败并恢复。检查草稿和查询样本保留，重读期间没有诊断请求，重读后的两个入口各经一次明确点击提交最新版本，结果各归原处。使用本地测试 Provider。

Developer 跑新增真实入口用例和直接影响的规则测试。在 `web/` 执行以下命令，根目录执行 `python3 scripts/check_governance.py` 和 `git diff --check`。

```sh
npm run test -- run src/features/rules/RulesObjectTestPanel.test.tsx src/features/rules/RulesEditPage.test.tsx src/features/rules/RulesWorkspacePage.test.tsx
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/rules-workspace.python.spec.ts
```

B 在本候选独立运行真实 Python Rules Playwright，16 项通过。Web 静态检查、生产构建、Python 静态检查和治理检查通过。三种视口各采集了 47 个状态的对照图，共 584 对。复现新阻塞后停止全量 Python 和 Web Playwright。T4 在修正候选完成，保留原 Task 的定稿、发布、权限和零媒体写入验收。

本地证据位于 `.git/validation-evidence/aa2bf5c00885a2a7a30d13c8e205200201f7cdbe/B-review/`，可查看 `metadata-active-change.log`、`metadata-old-query-result.png` 与 `metadata-query-conflict.png`。

## 用户追加 · 设置卡标题、启用开关和移除确认

从「整理规则」的清单打开添加、编辑或复制，应能直接看见可操作字段。清单行的「移除」在原清单上方打开一张确认卡，先说明该对象能否移除，再由用户决定。与上面的元数据诊断修正一并交付。适用 `V2-RULES-007/008/010/011`。

### 开发指导

1. 在 `RulesObjectForm.tsx` 按下表移除外层设置卡的可见小标题及其占用的空隙，让三个入口共用同一呈现。用间距维持字段分组，让字段名、输入选项、校验反馈和高风险提示清晰可见。分类的两条要求对应表中同一行。

   | 规则族 | 移除的可见小标题 |
   | --- | --- |
   | 分类规则 | 基本信息、分类规则列表、状态 |
   | 识别类型 | 基本信息、状态 |
   | 识别规则 | 基本信息、状态、匹配条件、识别输出 |
   | 元数据策略 | 基本信息、状态、元数据服务与查询类型、语言与地区、候选接受与匹配、请求限制 |
   | 命名规则 | 基本信息、状态、模板应用、电影模板、剧集模板、变量与缺失处理 |
   | 整理策略 | 基本信息、操作与冲突、重复检测与清理 |

2. 将分类规则、识别类型、识别规则、元数据策略和命名规则的启用复选框换成「添加资源库」的滑动开关样式，参考 `StorageFilesPage.tsx` 中 `mf-files-toggle`。开关配合可见的启用／停用状态，键盘可切换。开关更新草稿，由「保存」提交。按表单权威的 `supportsEnabled` 和各模式的初始值呈现开关。整理策略按表中标题验收，表单权威将该族定义为操作配置。
3. 在 `RulesWorkspacePage.tsx` 将七个清单已有的行级「移除」确认从表格内移到统一的居中弹窗卡片，覆盖概览中的类型策略。复用现有 `ModalCardShell` 和弹层交互，参考资源库移除卡的标题、正文和危险操作页脚。卡片显示对象名称和 ID，打开时读取实际引用影响。读取中、读取失败或有引用时，明确说明状态与可用动作，确认移除只在成功读到可移除证据后提供。已确认提交使用现有 `removeRuleObject` 及服务端校验。若提交被拒绝，在卡内说明原因和下一步。若响应不确定，先读取当前清单核对结果。成功后显示发布结果、回到原筛选与滚动位置。取消把焦点还给发起按钮，成功后将焦点移到清单可用控件。清单上的启用／停用命令沿用原入口。

### 验收与测试

- Developer 从实际清单逐一打开六族的添加、编辑、复制，核对指定标题消失、字段和保存可用。以「编辑识别规则 → 停用 → 保存 → 重新编辑」核对开关读回，再在复制卡切换后取消，确认来源状态保持原样。核对分类子规则的分组和整理策略的附件及危险清理提示。
- 从七个清单的「移除」核对统一卡片。用有引用的识别类型验证拦截，用无引用的规则验证取消和一次确认发布，核对打开、取消、重读均未发送移除命令。沿用 `RulesWorkspacePage.test.tsx` 的读失败场景，补查卡内重读及关闭回位。真实浏览器核对桌面和两种窄屏的可见状态、键盘和页脚可达性。
- Developer 使用本 Task「验收与交接」的受影响命令。B 在同一候选独立对照这份标题清单和资源库开关，核对七个移除入口的呈现并复现取消、引用阻止、读取失败、成功发布和只读权限。原 T4 全量验收覆盖发布冲突、未知结果核对和零媒体写入。

## 复现与目标

B 对照同一份离线定稿，在 1440×900 和 390×520 复现五处差异。真实测试站 `http://127.0.0.1:4190/rules` 运行源码候选 `a257052c` 的生产构建。恢复前 `main` 位于 `2b1efd93`，工作区和暂存区干净，治理检查通过。

- 定稿为 `.git/validation-evidence/0726a860/PATCH-20261130-1-approved-design/MediaFlow-整理规则-离线设计稿.html`，SHA-256 为 `ce3b620eaefb2db0de391029c4ec0a193aad0091d6012f04c4b338a45ac93d67`。
- 本地 `.git/validation-evidence/a257052c98287988ed809d59d28558ed43d5d648/visual-followup/弹卡视觉对照.html` 含 9 对截图，左侧定稿，右侧真实测试站。SHA-256 为 `74cdca3e4141602d1a32f4a8fe0ede8c3d3c2544fc96835480ae1a0e605e80f5`。同目录保存测量记录 `inspect.log`。
- 从规则清单进入添加、编辑或复制，能直接辨识设置分组、诊断入口和主操作。输入错误、权限变化、读取失败与发布异常仍有就地提示及恢复动作。关闭后返回原清单位置与调用按钮。
- 适用要求为 `V2-RULES-001/006/009/010/011/012` 与 [现行产品旅程](docs/product-experience.md#current--organizing-rules-dialogs-and-readability-slice54-pass--closed)。真实字段和选项由现有后端合同提供。

## 本轮必修项

1. **精简弹卡文案。** 按七族的添加、编辑、复制和既有诊断视图核对首屏及滚动内容。优先去掉常态下由标题、字段名或相邻提示已经表达的信息，例如名称下的同义解释、每个模板下重复的变量指引、诊断页反复说明不会自动提交。字符限制用字段约束并在输入达到限制或者触发校验时给出反馈。模板说明集中一次。保留有用的操作前提示，以及权限、已发布与未保存、危险设置、失败和恢复信息。验收应同时检查常态密度和触发异常时的可读性。
2. **恢复设置与诊断页签的视觉层级。** 对照定稿恢复页签栏紧贴表头、统一内边距和底部分隔线，以及未选中按钮的淡边框。实测桌面页签比定稿下移约 15 CSS 像素，未选中项边框透明。各保留双入口的卡片两按钮宽高一致，状态只通过背景、边框和文字样式区分；切换时尺寸、位置、滚动与草稿保持稳定。包含识别类型的「设置／完整流程检查」和其他适用族的「设置／单项测试」。
3. **让命名变量在输入框内实际可见。** 通用文本框样式把输入层绘成白字和接近不透明的背景，遮住已存在的彩色镜像。限定命名编辑器的样式，用定稿的蓝、紫、绿区分普通命名变量、季集变量和技术标签。对齐输入与镜像的等宽字体、行高、内边距、换行和滚动，长值编辑时也须对齐。分别查看电影和剧集模板，空闲、聚焦和输入后都能看到颜色。浏览器验收核对可见颜色和叠层，不能只检查 DOM 里的 `mark` 或 `data-tone`。保护原始模板值、选区、复制粘贴、IME 多行输入和保存读回。
4. **重排完整流程检查的留白和按钮。** 桌面实站从页签底边到第一个输入框为 189 CSS 像素，定稿为 115。统一标题、说明和双栏输入到定稿的紧凑检查区，合并重复说明并消除浏览器默认段落外边距叠加。正常状态突出使用项目主按钮的「运行完整流程检查」，成功结果可明确重跑。读取失败、权限或 Active 变化时按状态呈现可用的读取恢复入口，避免正常状态常驻两个同级原生灰按钮。继续覆盖长来源库名称、390×300 可滚至末端、一次 503 后在卡内重读、草稿及输入保持、精确已发布 Active、结果过期，以及在线 Provider 由用户明确确认后触发。
5. **还原分类子规则的选择区。** 复现路径为「分类规则 → 添加分类规则 → 添加规则 → 动画电影 → 匹配条件」。实站选项同时显示复选框、中文和内部值，窄屏还会堆叠成竖排。按定稿用短中文的紧凑彩色选项呈现媒体类型、题材、国家／地区、语言，选中时提供清晰的勾选与填色反馈，普通选项不重复显示内部值。保持可访问的多选语义、键盘操作和清楚的焦点。恢复「创建方式、基本信息、匹配条件、目标位置」的分组和定稿排列；年份、关键词和自定义值保持可编辑。八个模板、空白规则、添加并继续、添加、取消、行内编辑和目录确认都需真实走通。验证模板预选、自定义及旧值往返、小卡与外层的大小关系和短屏固定页脚。

## 验收与交接

- **Developer — 新增／修改与直接受影响测试。** 修复后以真实 Python 和隔离 SQLite 运行浏览器验收。对照同一定稿提供 1440×900、390×520、390×300 的正常与长内容截图，并核对深浅主题。截图覆盖设置首屏、命名变量、完整流程正常与恢复、分类模板和匹配条件。提交实际候选 SHA、影响测试结果及有依据的定稿差异。
- **B — 独立验收与完整回归。** 对照同一份定稿，各视口核对 47 个页面状态，包含七个清单、21 张设置卡、15 个诊断视图和分类及完整流程的 4 个深入视图。重点复验可见颜色、文案、边线、留白、分组和主操作。结合像素测量及真实交互，复查窄屏、短屏、深浅主题、低动效、键盘回位与原滚动。功能通过、等宽和无溢出只覆盖各自对应的验收项。
- T4 保持原验收级别。B 在新候选上运行 [共享全量门禁](docs/development-workflow.md#shared-full-regression-commands)，并复核精确 Active、发布冲突、未知提交核对、只读权限、零媒体写入，以及 C 复用 A 的下游策略后仍为 C。

Developer 在 `web/` 执行以下受影响检查。先构建，再执行浏览器套件。

```sh
npm run test -- run src/features/rules/ src/entities/rules/ src/shared/ui/rules-form-styles.test.ts src/shared/api/rules-workspace-api.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run test:e2e -- tests/e2e/rules-readiness.spec.ts tests/e2e/rules-identity.spec.ts
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/rules-workspace.python.spec.ts
```

根目录执行 `python3 scripts/check_governance.py` 和 `git diff --check`。若调整诊断恢复入口，补跑 `.venv/bin/python -m unittest tests.test_v2_rules_workspace tests.test_v2_rules_object_analysis`，验证精确 Active、权限、离线零 Provider 调用和真实诊断合同。

## 边界

本轮修正涵盖整理规则弹卡的文案、布局、样式、诊断恢复及七个清单已有的行级移除确认。按用户追加要求验收指定标题、开关与移除卡片，其余呈现以原定稿为对照。交付按本 Task 的权限、精确 Active、原子发布、历史快照和只读目录要求验收，滚动指示、动效和键盘操作复用项目组件。

### Developer 交接 · 弹卡视觉与文案返修

源码候选 `c88360ad958659e4a968d7ddf4d7fcda3c3e3d1b`；B 以 Task Base `0726a860` 至该候选复核。未推送、未发布、未自签 PASS。

- **文案与页签。** 移除名称、模板及诊断区的重复常态说明；字符上限只在达到上限或校验失败后显示。变量说明集中保留，权限、危险操作、失败和恢复信息未删。设置／诊断页签恢复贴紧表头的位置、底部分隔线及未选中淡边框，切换保持原尺寸、滚动和草稿。
- **命名变量。** 输入层恢复透明文字和背景，镜像与 textarea 使用相同等宽字体、行高、内边距及滚动。普通变量、季集变量、技术标签分别使用蓝、紫、绿；电影和剧集模板在桌面及 390px 下均核对计算样式。真实测试覆盖多行、选区、滚动同步、原值保存和重新打开读回。
- **完整流程。** 标题与说明合并为紧凑检查区，常态仅显示主按钮「运行完整流程检查」，成功后提供明确重跑。清单观察到的精确 Active 传入检查区，只有 Active 变化才显示刷新入口；首次 503 仍在卡内重读并保留草稿。实测首输入框桌面 y=344、390px y=270，与定稿坐标一致；离线题材、结果过期和在线 Provider 显式确认语义未改。
- **分类子规则。** 恢复「创建方式、基本信息、匹配条件、目标位置」分组。普通选项只显示短中文，使用紧凑彩色勾选样式并隐藏原生复选框外观；无障碍名称固定，键盘焦点、空格选中和取消已验证。所有实测选项高 28px，两种窄屏正文 `clientWidth=scrollWidth=334`，无横向溢出。八模板、添加并继续、行内编辑、目录确认及外层保存沿用原真实入口。
- **最终验证。** `web/` 聚焦 Vitest 9 文件 166 项通过；`typecheck`、`lint`、`format:check`、`build` 通过。`rules-readiness` + `rules-identity` 21 项通过；真实 Python/SQLite `rules-workspace.python` 14 项通过。直接受影响 Python `test_v2_rules_workspace` + `test_v2_rules_object_analysis` 112 项通过，输出仍有既有临时目录 `ResourceWarning`。根目录治理检查 PASS，`git diff --check` 无输出。
- **定向证据。** `.git/validation-evidence/c88360ad/developer-visual/` 保存最终构建 `index-wNEGpcCd.js` / `index-DsxENIXb.css` 的 54 张截图、几何记录、脚本及 `validation-summary.md`。覆盖三种视口、深浅主题、设置首屏、命名变量、完整流程正常/结果/失败/恢复、分类模板和匹配条件。`geometry.json` SHA-256 为 `f39b5de72c535c0e5ba0ec76cca035526b363c613dd1c8a279dbeb6e75820f54`。
- **剩余风险与分工。** 47 状态 × 3 视口完整并排逐屏核对及 T4 全量回归未由 Developer 执行，交 B；本轮为真实入口的定向证据，不替代 B 验收。生产构建保留既有 chunk-size 提示，无未解决的测试失败。

### B 复核 · 定稿配色、长选项与冲突恢复仍需修复

B 用 `c88360ad958659e4a968d7ddf4d7fcda3c3e3d1b` 的生产构建连接真实 Python 与隔离 SQLite。交接 `a7810de8` 与源码候选仅有 `TASK.md` 差异。1440×900、390×520、390×300 各对照定稿核对 47 个状态，共保留 581 对截图。常态的重复文案已减少，页签回到贴近表头的位置且恢复未选中淡边框。命名变量在输入框内真实可见。完整流程首个输入框在桌面 y=344、390×520 y=270，与定稿一致，常态只显示主题主按钮。分类的常用选项已显示中文、颜色和选中态。

1. **命名变量的颜色分组仍与定稿不同。** 在命名规则的单集文件名模板同时输入普通、季集和技术变量。`{episode_title}` 实站为蓝色，定稿为季集紫色。`{provider}`、`{provider_id}`、`{release_group}` 和 `{ext}` 实站为蓝色，定稿为技术绿色。尤其默认电影／剧集模板中的 `{ext}` 可以直接并排辨认。按定稿调整既有可用变量的分组，保护 `{title}`、`{year}` 的蓝色及现有原值、镜像和输入行为。补测实际可见颜色，在深浅两种主题分别核对默认模板和混合样本。
2. **分类匹配项仍有版式差异，长值会越列。** 定稿的第一组两栏为媒体类型与题材，随后为国家／地区与语言。实站的媒体类型独占第一行，题材与国家／地区在后面并列。在「添加规则 → 动画电影 → 题材」输入 `Science Fiction Adventure`，390×520 与 390×300 的 145px 题材栏内，实际选项宽约 242px 并侵入国家／地区栏。输入 `Post-apocalyptic Science Fiction Adventure with Animation` 后正文可见宽 334px、滚动宽 455px。后者可真实保存并在行内编辑读回。按定稿组合匹配字段，使短选项保持紧凑，长自定义值及已存长值约束在自己的列内，文本和移除按钮都可读、可用。补测两种窄屏的添加子卡与行内编辑，覆盖多选、自定义、键盘操作、取消和读回。
3. **完整流程收到服务端版本冲突时没有卡内恢复入口。** 两个真实浏览器会话。第一会话打开「完整流程检查」保留输入，随后让其规则清单后台读返回 503。第二会话保存真实 Active 新版本。第一会话显式运行时后台正确返回 `409 configuration_version_conflict`，卡片显示原始错误及英文重读指引，只有运行按钮。当前刷新入口只看清单是否已观察到新版本，遗漏服务端已明确拒绝旧基线的状态。把这类冲突也转成同一卡内的中文读取指引与恢复按钮，明确标记原检查不可继续。重读须保留输入和草稿，成功后才能由用户再次运行。补测清单连续读取失败、恢复入口留在卡内、使用最新精确 Active 的单次显式重跑，以及现有首次 503 恢复。

规则相关 Vitest 166 项、真实 Python Rules E2E 14 项和直接受影响 Python 112 项通过。生产构建、Web 静态检查、Python 质量与治理检查通过。上述阻塞已复现，T4 全量门禁在修正候选上执行。

证据目录为 `.git/validation-evidence/c88360ad958659e4a968d7ddf4d7fcda3c3e3d1b/B-review/`，含 `逐屏核对.html`、配色截图、长值宽度和两会话冲突日志。逐屏报告 SHA-256 为 `1a1f0a38dddad9947723c682caee8e010498d79c534916eb990bcd34fb20392a`。

### Developer 交接 · 定稿配色、长选项与冲突恢复

源码候选 `6f86e2d69a9c84be49178f5c1ec5dd37fff1f68e`；B 以 Task Base `0726a860daa4e4c3a8c1f9983e198bc5b595ac54` 至该候选复核。未推送、未发布、未自签 PASS。

- **命名变量。** 按定稿恢复三组：`title/original_title/year` 蓝色，`season/episode/episodes/episode_range/episode_title` 紫色，`provider/provider_id`、技术标签、`release_group/ext` 绿色。单元测试覆盖全部现有变量分组；真实浏览器核对默认电影／剧集模板、混合样本、输入层和镜像的计算颜色及等宽叠层，原值、多行、选区、IME、保存读回语义未改。
- **分类长选项。** 匹配区改为媒体类型＋题材、国家／地区＋语言的双栏排列。长自定义值和已存值只在自身栏内换行，文本及至少 24×24 CSS px 的移除按钮可用。真实入口在 390×520、390×300 覆盖按钮及 Enter 添加、保存、行内读回、移除后取消；正文宽度和滚动宽度均为 334，长值不再侵入相邻栏。
- **完整流程 409 恢复。** 服务端拒绝旧 Active 基线后独立保留重读状态，不再依赖清单是否观察到新版本。卡内显示中文指引和「重新读取当前 Active」，原运行按钮禁用；重读成功后才允许再次显式运行。真实两会话用例让第一会话清单连续 503、第二会话发布新 Active，实际收到 409 后保留 ID、名称、路径和题材完成重读，再以最新精确 Active 单次重跑成功；首次 503 恢复用例继续通过。
- **实际验证。** 规则相关 Vitest 9 文件 167 项通过；`typecheck`、`lint`、`format:check`、`build` 通过。`rules-readiness` + `rules-identity` 21 项通过；真实 Python/SQLite `rules-workspace.python` 最终 16 项通过。首轮该文件 15 项通过、1 项因短题材定位器同时匹配长值而失败，改精确文本定位后单用例及完整文件重跑通过。直接受影响 Python 112 项通过，仍有既有临时目录 `ResourceWarning`。根目录治理检查 PASS，`git diff --check` 无输出。
- **定向证据。** `.git/validation-evidence/6f86e2d69a9c84be49178f5c1ec5dd37fff1f68e/developer-visual/` 保存最终构建 `index-DNLL7D6_.js` / `index-DXp6GxOJ.css` 的 60 张截图、几何记录、脚本和 `validation-summary.md`，覆盖三种视口、深浅主题、设置首屏、命名变量、完整流程正常／结果／503 失败与恢复、分类模板及长题材。`geometry.json` SHA-256 为 `67c99a4329fffea74f3681847582d9b4634ec83e8aec2c01fc8b434643732334`。长自定义值因完整换行而增高，未沿用短选项固定高度；截图中的恢复为 503，409 由真实两会话交互断言验证。
- **剩余风险与分工。** 47 状态 × 3 视口完整并排逐屏核对及 T4 全量回归未由 Developer 执行，交 B；本轮定向证据不替代 B 验收。生产构建保留既有 chunk-size 提示，无未解决的测试失败。


### B 复核 · 分类长值排版与恢复提示仍需修正

B 复核 `0726a860daa4e4c3a8c1f9983e198bc5b595ac54..6f86e2d69a9c84be49178f5c1ec5dd37fff1f68e`。交接 `b62ecef33e21e66a3aef83ef9ec38f6205a8e694` 与候选只差 `TASK.md`。用生产构建、真实 Python 和隔离 SQLite，按 1440×900、390×520、390×300 各检查 47 个状态。三种视口共保留 584 对实站与离线定稿截图。概览合并、弹卡页签尺寸、命名模板深浅主题的三组颜色已核对。分类长值能够精确保存并在行内回读。用真实两会话证明在清单持续 503 时，完整流程收到 409，卡内第一次手动重读收到 503，下一次重读成功后才允许按最新 Active 显式运行一次。草稿与样本保留。

1. **分类长值留在原列，但名称仍被过度压缩。** 在「添加分类规则 → 添加规则 → 动画电影 → 题材」输入 `Science Fiction Adventure` 或 `Post-apocalyptic Science Fiction Adventure with Animation`。两个 390px 视口下题材列为 145px，自定义名称的实际宽度约 50px。勾选标记、「自定义」字样与移除按钮在每一行占用相同空间，25 字符的样例把 Adventure 拆成两段，57 字符样例被拆成九行。中文长值一行也只容纳四字。让名称充分使用本列宽度，可将自定义标记及移除操作放到独立行或调整它们的位置。验收覆盖两种窄屏的添加及行内编辑，能自然阅读常见英文词组和中文长值，极长无空格输入仍能安全换行。保留可访问的移除按钮、表单宽度及精确读回。
2. **完整流程冲突和重读失败重复显示同一说明。** 真实两会话在 390×520 返回 409 后，按钮下同时显示「服务端已拒绝旧 Active 基线，原检查不可继续。重新读取后才能再次运行」和「当前 Active 已变化，原完整流程检查不可继续」，其后再次说明重新读取。手动重读得到 503 时，第一段仍重复显示，挤开当前错误和恢复说明。合并为卡内一组当前状态和简短操作说明，紧邻重读按钮。保持首次读取失败、版本冲突、重读失败各自准确的文案，保留输入和草稿、禁用旧基线运行，读取成功后仅显式重跑。核对 409、503、恢复三步的真实画面和请求。

已完成 Python 全量 2395 项（7 跳过）、Web Vitest 1819 项、Web Playwright 316 项、真实 Python Rules Playwright 16 项，以及生产构建、静态检查、Wheel 安装和 Docker 发布安全验收。

证据位于 `.git/validation-evidence/6f86e2d69a9c84be49178f5c1ec5dd37fff1f68e/B-review/`。逐屏报告 `逐屏核对.html` SHA-256 为 `bdeb4b7e5b1254af1658f5d788339cc167068415d70c9b79dfa09d651c4afac8`，该目录同时保留 `B-long-classification-text-width.log`、`B-active-flow-recovery.log` 与截图。候选的真实浏览器预览为 `http://127.0.0.1:4192/rules`，使用构建 `index-DNLL7D6_.js` 与 `index-DXp6GxOJ.css`。

### Developer 交接 · 分类长值排版与完整流程恢复提示

源码候选 `aa2bf5c00885a2a7a30d13c8e205200201f7cdbe`；B 以 Task Base `0726a860daa4e4c3a8c1f9983e198bc5b595ac54` 至该候选复核。未推送、未发布、未自签 PASS。

- **分类长值。** 自定义名称独占选项首行，使用整列宽度换行；「自定义」与至少 24×24 CSS px 的移除按钮移到名称下方的独立行，短选项仍保持紧凑。真实入口在 390×520、390×300 的 145px 题材列实测名称宽 112px，长样例高 32／64px，选项宽 145px，弹层正文 `clientWidth=scrollWidth=334`；1440px 下名称 269px。添加、保存、行内编辑读回、移除后取消继续走原入口。
- **完整流程恢复。** 409、重读 503 与清单观察到的 Active 变化分别显示且只显示一组当前状态和紧邻重读按钮的简短说明；旧基线的「服务端已拒绝」段落、原始代码和英文重读指引不再重复出现。真实两会话在 390×520 让第一会话清单连续 503、第二会话发布新 Active：409 后运行禁用且草稿保留，手动重读 503 后仍禁用，再次重读成功后才允许显式运行；重跑只使用最新 revision/version/digest。
- **实际验证。** 定向 Vitest 9 文件 167 项通过；`typecheck`、`lint`、`format:check`、`build` 通过。`rules-readiness` + `rules-identity` 21 项通过；真实 Python/SQLite `rules-workspace.python` 16 项通过；直接受影响 Python 112 项通过，仍有既有临时目录 `ResourceWarning`。根目录治理检查 PASS，`git diff --check` 无输出。首轮新增的 390px 行内编辑断言把宽列单行误判为必须两行，改为只约束名称宽度和可读边界后完整 Python Rules 文件重跑通过。
- **定向证据。** `.git/validation-evidence/aa2bf5c00885a2a7a30d13c8e205200201f7cdbe/developer-visual/` 保存构建 `index-BCArlWUg.js` / `index-G4W2rrEe.css` 的 32 张截图、`geometry.json`、`flow-conflict.log`、脚本和 `validation-summary.md`，覆盖三种视口、深浅主题、命名变量、完整流程正常、分类模板与长值，以及 409／503／恢复／重跑。`geometry.json` SHA-256 为 `119c83b2c0d53b01285401ce95390bd63280f76199c414861b48473ae52f92cf`，`flow-conflict.log` SHA-256 为 `a1551e567feabd0b70196ad842e64e1557ab792c58cb54a6b672cdfb24aa2d20`。
- **剩余风险与分工。** 47 状态 × 3 视口完整并排逐屏核对及 T4 全量回归未由 Developer 执行，交 B；定向证据不替代 B 验收。生产构建保留既有 chunk-size 提示，无未解决的测试失败。
