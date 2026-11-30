# Task PATCH-20261130-1 — 整理规则页体验修复

用户在真实测试站发现界面与定稿不符，明确要求打回原 Task。B 撤回先前的通过决定，将本 Task 恢复为 `FIX REQUIRED`。Developer 从当前代码继续修正，完成直接受影响的验证后交 B 复核。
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
Reviewed: 0726a860daa4e4c3a8c1f9983e198bc5b595ac54..c7261efe0c9a9f6ee2f024d67aab86dee09eb115
Prior PASS: 67447d3acd26186920b3f1adcadbd1270c3238d2
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

### 打回依据

对照离线定稿和 `67447d3a` 启动的真实 Python 测试站，在 1440×900、390×520、390×300 各核对 47 个页面状态。每种视口覆盖七个清单、七族的 21 张设置卡、15 个诊断视图和分类及完整检查的 4 个深入视图，共保留 914 对截图。三种卡片模式均存在版式差异。上一轮功能、尺寸与发布验证有据可查，逐屏对照发现的版式偏差阻止原 Task 通过。恢复前本地 `main` 位于 `67447d3a`，工作区、暂存区干净，治理预检通过。

- 定稿为 `.git/validation-evidence/0726a860/PATCH-20261130-1-approved-design/MediaFlow-整理规则-离线设计稿.html`。SHA-256 为 `ce3b620eaefb2db0de391029c4ec0a193aad0091d6012f04c4b338a45ac93d67`。
- 逐屏对照报告、截图和字段顺序位于本地 `.git/validation-evidence/c7261efe0c9a9f6ee2f024d67aab86dee09eb115/post-pass-visual-audit/逐屏核对.html`。SHA-256 为 `ac1b2b92f12f728acac90de9f1f381506f48ec435553b5f8e97ef69b6cf18086`。报告左侧为定稿，右侧为测试站。
- 原 Task 完整范围、八种分类模板和历轮交接见 `f6831528dfe7c5fb4544f586cc194864117eb732:TASK.md`。此前的 T4 验收记录见 `67447d3acd26186920b3f1adcadbd1270c3238d2:TASK.md`。

### 必修项

1. **概览与分类导航。** `FamilyNavigation` 仍遍历七个规则族，把「类型策略」渲染为第八个顶部入口，点击时又跳回概览。顶部应依定稿呈现「概览、识别类型、识别规则、元数据策略、命名规则、分类规则、整理策略」。概览采用「数量概况」及其下方的绑定清单，移除实站额外叠加的标题和通常态说明。继续提供真实 Active 数量、绑定搜索、筛选和增改复制。旧 `?section=typeBindings` 地址及相关表单和编辑深链仍归入合并概览，关闭或保存回到同一清单并恢复筛选、滚动和焦点。交付时同步 `V2-RULES-001` 和现行产品旅程中仍记为八个入口或保留旧卡片的措辞。
2. **七个清单。** 对齐定稿的列比例、标题和操作行间距、搜索与状态筛选位置、行高、状态标签及操作按钮样式。将 ID 的独立边框样式还原为定稿同一身份行里的紧凑次级文字。短值和长中英文值的「名称 / ID」保持关联且完整可复制，位于可正常横向滚动的表格内。摘要继续使用真实配置生成的简短中文，可按名称、ID 和摘要搜索。页面外壳、已有滚动指示与动效沿用项目现有组件。
3. **21 张表单卡片的共用排版。** 分别核对添加、编辑、复制的开头和滚动内容。还原定稿的标题与关闭控件、头尾高度、表单内边距、双栏分组、字段间距、输入和勾选控件样式。桌面定稿的外层卡片高度为 720 CSS 像素，实站为 792，应以定稿及真实内容的可读性验收。能够显示来源名称的复制卡片使用实际来源名称。字段按定稿组织，既有合法字段、隐藏值及默认行为继续可用。表单说明、权限错误和恢复动作随现有能力保留，沿用现有遮罩、开合、标题与页脚固定、滚动指示、放弃修改和键盘焦点规则。凡保留两个入口的卡片，切换前后两个按钮的宽高一致。
4. **分类内部编辑与目录卡。** 恢复定稿的子规则列表列顺序、贴着对应行展开的编辑区、八模板选择和较小的添加卡版式。对齐匹配条件按选项区分颜色、目录字段和「添加并继续／添加」操作位置。把目录选择还原为独立的小卡，可从库根浏览并确认有效子目录或输入合法的新相对目录。取消回到发起该操作的一层并保留尚未应用的输入。保留已验证的失败回库根、切库隔离请求、精确目录名和边界空格提示、越界拒绝以及外层最终保存。窄屏和短屏中子卡仍小于它覆盖的外层卡、可滚到末尾并操作固定页脚。
5. **设置与诊断按族逐一修正。** 下表要求同时覆盖各族的添加、编辑、复制。定稿示例数据和模拟响应选择器仅作示意，现有字段、真实选项、权限与诊断执行仍按后端合同提供。仅在定稿显示了实际领域不支持的示意字段时，交接注明映射或差异依据。

| 规则族 | 设置与诊断修复 |
| --- | --- |
| 类型策略 | ID 和名称并排。说明位置按定稿，字段以真实支持为准。类型与四策略引用用定稿的分组和并排布局，状态独立呈现。只保留设置。 |
| 识别类型 | ID 和名称并排，说明占满一行，状态单独呈现。把原测试页签直接呈现为定稿的「完整流程检查」，进入后显示检查输入与运行按钮。进入时可只读取得权限和版本，完整检查及在线 Provider 调用保持明确触发。校验始终使用精确已发布 Active。 |
| 识别规则 | 按基本信息、匹配条件、识别输出、状态排列。条件编辑保留嵌套与合法操作，输出类型、优先级和得分归入相应分组。单项诊断按定稿布置核心路径输入，并保留真实测试所需的来源上下文。 |
| 元数据策略 | 按定稿安排服务与查询类型、语言与地区、候选接受与匹配、请求限制、状态的分组和双列关系，恢复超时与重试在请求限制中的位置。连通与指定媒体查询呈现为定稿的两张卡，保留独立结果、实际查询年份、一次有界探测和过期提示。 |
| 命名规则 | 「模板应用」单独成组，电影和剧集模板按定稿排列并保留原始值与变量高亮。诊断按定稿优先呈现媒体类型、标题、年份和季集样本，其他支持的预览字段仍可访问。 |
| 分类规则 | 恢复基本信息、分类规则列表、状态的顺序，分类预览的常用样本布局按定稿。已存条件别名、优先级、规则顺序和目标路径完整往返。内部添加、编辑和目录卡按上项逐屏对齐。 |
| 整理策略 | 操作与冲突独立分组，附件处理及重复检测与清理按定稿布局。合法高级选项、回滚与危险清理的提示保持可访问。只保留设置。 |

[规则工作台](web/src/features/rules/RulesWorkspacePage.tsx) · [七族表单](web/src/features/rules/RulesObjectForm.tsx) · [外层表单卡](web/src/features/rules/RulesObjectCard.tsx) · [现行规则要求](docs/v2-requirements.md#current--organizing-rules-dialogs-and-readability-slice54-pass--closed) · [现行整理规则旅程](docs/product-experience.md#current--organizing-rules-dialogs-and-readability-slice54-pass--closed)

### 逐屏验收

- 对实际构建的 Web、真实 Python API 和隔离 SQLite，从整理规则正常入口打开七个清单、21 张设置卡、15 个诊断视图，以及模板子卡、目录卡、行内编辑和进入完整检查后的 4 个视图。三种视口各 47 个页面状态。对照同一份固定离线稿，逐一核对入口、标题、控件位置、分组顺序、列宽、样式、首末屏和重要滚动位置。留存每个状态的并排截图和核对结果。定稿与真实测试允许使用不同的样例值和条数。
- 各正常、空清单、不可用和只读分支的顶部都没有独立「类型策略」入口。在概览内验证绑定管理及旧入口、编辑深链、筛选回归。全程检查名称与 ID 可读、中文摘要可搜索，窄屏最后一列和最后一个表单操作仍可达。
- 复核短屏、深浅主题、键盘焦点、减弱动效及原有滚动指示。核对分类添加与取消、目录根恢复和精确目录读回、命名原值读回、元数据显式诊断、精确 Active 完整流程、发布失败与未知结果恢复。保留原 Task 的发布、并发、权限、安全、无媒体写入和类型 C 复用 A 策略仍为 C 的约束。
- 逐屏结果和直接受影响的行为测试同时作为候选证据。按钮尺寸相同和功能用例通过可证明对应行为，版式仍须独立对照。

### 测试与交接

**Developer — 新增／修改与直接受影响测试。** 状态进入 `IN PROGRESS` 后复现上列差异，核对当前候选的三种视口。按实际更改更新旧导航断言与逐屏所依赖的原生场景，保留业务与恢复断言。在 `web/` 执行下列检查，提交候选 SHA、命令结果和逐屏对照。根目录执行 `python3 scripts/check_governance.py`、`git diff --check` 及本轮变更直接影响的 Python 测试。

```sh
npm run test -- run src/features/rules/ src/entities/rules/ src/shared/ui/AppShell.test.tsx src/shared/ui/rules-form-styles.test.ts src/shared/api/rules-workspace-api.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run test:e2e -- tests/e2e/rules-readiness.spec.ts tests/e2e/rules-identity.spec.ts
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/rules-workspace.python.spec.ts
```

**B — 独立验收与完整回归。** 在新候选上按上表独立逐屏核对并完成 T4 完整回归、真实浏览器和适用制品与安全门禁。交接和验收只绑定实测候选。独立修复完成后按工作流恢复无活跃 Task。
[T4 共享完整验收](docs/development-workflow.md#shared-full-regression-commands)

### 边界

修正范围限于原 Task 的整理规则导航、七个清单和相关表单与诊断呈现。业务字段与规则语义、RBAC、保存原子性、精确 Active、历史固定快照及只读目录权限沿用现有实现。保留已验收的 Slice 54、Slice 60、Roadmap 和 Progress 记录。
