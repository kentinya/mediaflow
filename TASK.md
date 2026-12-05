# Task 61.1 — 从空 Active 进入新版整理规则清单

Authority: [Slice 61](SLICE.md) RO-1、RO-2 的只读部分、RO-5 的识别查看开卡、RO-7，
以及 AC-01、AC-03、AC-05 的对应部分。按 A 合同修订 `f60fc63e` 继续同一 Task，
保留原 Base 和 B 复核结论。遵循[开发流程](docs/development-workflow.md)。

```text
Task ID: 61.1
Task Type: SLICE
Parent Slice: 61
Status: FIX REQUIRED
Task Base: a8ed2ae1d56d3e1b9b026247466c36dae105d51d
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## Goal

从全新实例首次设置并初始化空 Active 后，操作员进入五标签整理规则页。
页面从真实 Active 显示配置和策略；可从一行识别配置进入只读表单，刷新／返回不串对象。
首次初始化仍在系统设置完成，操作员随后从共享侧栏进入整理规则。系统设置内容区只呈现系统设置及通用
配置工具。缺失 Active、读取失败和空 Active 各有明确状态与下一步。

## 新版设计基准

对照 [Slice 固定稿](SLICE.md#用户目标与授权) `bed63a69…be771`。本次换版只改 RO-6／AC-04 的提交反馈，
「查看」的样式、开卡时序和恢复不变。B61.1-04 至 -06 已复验；本轮只修 B61.1-07。
六类写操作的统一 8 秒收卡提示、首次刷新只核对一次、不恢复本次表单或草稿，留接续 Task。

## 唯一入口与显示范围

- 整理规则专用导航、对象、规则族就绪、计数和缺口从 `/configuration` 主内容区退出。共享侧栏仍提供
  「整理规则」，Settings 保留整实例初始化、通用设置及其诊断。
- 系统设置页内 JSON 预览只显示系统配置字段。完整脱敏配置包通过现有导出动作下载，保留全部规则数据，
  通用导入继续核对并发布完整配置。本 Task 验证现行过渡格式的包往返，新版格式及备份恢复在接续 Task 验证。

## 开发指导

1. 在 `ConfigurationPage.tsx` 移除 `RuleReadinessPanel`、缺失就绪数据的替代区和 Settings 中返回规则的专用链接。
   在 `settings-return.ts` 与认证续接的地址白名单移除 Rules 专用参数，保留存储和两个文件页面的返回路径。
   在 `RulesWorkspacePage.tsx` 保留无 Active 时前往系统设置初始化的入口，按普通系统设置路径导航。初始化后侧栏可
   打开默认识别标签，浏览器返回原规则地址时重读同一标签。
2. 在现有配置工具里复用系统设置字段投影生成页内 JSON 预览。沿现有配置包导出接口下载完整包，移除系统设置中
   展开完整包正文的展示。下载失败沿现有提示恢复。通用导入、配置身份与命令就绪诊断继续使用现有服务。
3. 保留 B61.1-03 的修复。识别清单行、`view` 地址、认证续接和详情 GET 使用同一个精确 ID。让 `..` 作为数据抵达详情接口，
   让真实 ID 中的字面引号通过同一套导航编解码往返。后端从同一次精确 Active 读对象的身份、匹配组、四项策略引用与
   目标，并沿用只读权限、未知对象 404 和不可用状态。保留双会话自动重读、旧内容标识与失败恢复。
4. 以现有 `operations_inventory_harness.py` 和正式配置发布 API 在临时 SQLite 准备非空 Active，替换特殊 ID 浏览器用例中
   对 Settings 页面发布的依赖。从真实整理规则清单点击「查看」，验证地址、详情、刷新、重新登录和返回。另跑真实首次
   初始化与 Settings 包往返，复用现有 Playwright 配置。
5. 仅调整识别配置「查看」的首次开卡。清单单击及合法深链共用同一路径：从发起本次查看起，前 0.5 秒不
   显示过程，读取就绪直接打开完整卡；慢读在原清单上打开紧凑「加载中」卡，出现后至少保留 2 秒，再在
   同一遮罩和卡壳过渡到真实详情。普通读取失败显示「加载失败」，8 秒仍未读完显示「加载超时」；关闭回
   原清单，重开才发起新读。复用现有卡壳、焦点管理和减动效，保留 401 认证续接、403 拒绝和 404 对象
   不存在的准确状态与返回路径。按精确对象、账号和本次开卡隔离迟到响应；同一入口重复点击不延长期限。
   已打开卡片观察到新 Active 时，继续同 ID 自动重读并标明旧内容，不重新播放开卡过程。
6. 按固定设计稿 1:1 实现「查看」的可见状态。紧凑卡的宽高上限为 424 × 194 px，并按稿受视口约束；
   卡内居中显示 36 px 转圈（850 ms 一圈、匀速）或红色叉号及对应短文案，标题、关闭控件、遮罩和布局按稿。
   进入完整详情时，同卡宽高用 280 ms 过渡；加载态缩到 94% 淡出、详情从下方 5 px 淡入，交接用 240 ms。两者均用稿中的
   `cubic-bezier(.24,.65,.35,1)`。按稿保留正常进场、失败/超时切换与关闭退场，不以现有组件默认动效替代。
   减动效按稿去掉旋转、尺寸和内容过渡，仍保留可读状态。

### 本轮修复指导

1. **B61.1-07：按稿展开只读条件组。** 在 `RecognitionConfigurationRead.tsx` 和
   `recognition-configuration.css` 对照固定稿的「查看 → 条件组」。把项目符号摘要换成稿中的
   只读条件表单：按层级给出条件类型和组合方式，叶子显示字段、运算符、值及区分大小写。
   复用现有条件字段与运算符标签，直接使用当前详情 GET 的条件树和组属性。
2. 按稿在组内默认展开「匹配设置」，显示只读优先级、得分以及「命中后停止」「参与匹配」两个
   不可编辑的勾选状态。组收起时保留摘要；保留内滚动、键盘组开合和关闭后回到原行。此次只改
   查看卡正文，不改详情接口、策略编辑、开卡时序或 Active 重读。
3. 在现有真实 Rules Playwright 用例加入「新版识别配置：条件组按稿只读展开」。从清单打开
   `season-probe`，展开条件组，核对真实值、两个勾选状态及不可编辑，收起后关闭回原行，全程零写入。
   在同视口、同主题对照展开后的字段及「匹配设置」画面，覆盖桌面与 390 px；用 Tests 中的 Rules 和
   配置包往返筛选命令跑直接受影响的浏览器用例，条件值从新表单字段核对。

## Acceptance

- [ ] 新实例从首次设置到空 Active，再从侧栏进入五标签。由元数据策略标签进入 Settings 初始化后，浏览器返回原标签
  并显示真实空态。没有 Active、读取失败和成功读取空清单各有明确文案和恢复。
- [ ] 非空 Active 识别同一 ID 一行，查看卡有准确类型身份、匹配、策略和目标；
  缺失或不唯一不造数据。复制、编辑、启停及删除识别配置暂不出现假入口。
- [ ] `..`、`"2026"`（含双引号）、`特别篇` 和 `show.A+1` 从实际清单打开精确对象，刷新及重新登录可恢复原对象，
  关闭回清单。未知对象、非法查询、读取失败和身份切换使用正确状态。查看、恢复和重新读取均零变更，已证实的旧卡片
  不会冒充当前 Active。四类策略既有编辑与发布可用。
- [ ] 「查看」快读只出现完整卡；慢读 0.5 秒后出紧凑卡、加载态至少持续 2 秒、同卡过渡且背景不跳。
  读取失败或 8 秒超时可关闭并从原入口重开；关闭、超时、切换对象或身份后迟到响应不得开旧卡或串内容。
  在关闭退场期间也保持关闭时的画面。验证桌面、390 px 与矮窗的关闭、ESC、焦点返回和减动效。
  同 ID 的 Active 重读保留；另一会话发布后原对象不存在时，归还滚动与键盘操作，可用 Tab 到达「返回清单」并继续。
- [ ] 「查看」在同视口、同主题、同状态下与稿 1:1：完整详情、加载、失败、超时的卡片尺寸、位置、
  字体、文案、图标和控件一致；遮罩、进退场、展开、内容淡入淡出的节奏和轨迹一致，无改用通用加载样式。
  展开「条件组」后可核对稿中的只读条件表单和「匹配设置」，再收起或关闭返回原行。
- [ ] 桌面和 390 px 下，空或非空 Active 的 Settings 主内容区均无整理规则链接、对象、就绪、数量或缺口。通用诊断和
  配置身份可读，页内 JSON 只显示系统配置。完整配置包可下载、再次导入，并从 `/rules` 核对识别 ID、条件及引用。

## Tests

- Developer：`.venv/bin/python -m unittest discover -s tests -p 'test_v2_rules_workspace*.py'` 核对 Rules 读契约和权限。
  在 `web/` 运行 `npm run test -- run src/features/rules src/features/configuration src/shared/navigation/settings-return.test.ts src/shared/navigation/destination-model.test.ts`、
  `npm run typecheck`、`npm run build` 和变更文件的格式检查，核对两页、返回地址和配置工具。
- Developer：在 `web/` 运行
  `npm run test:e2e -- --config=playwright.python.config.ts rules-workspace.python.spec.ts -g '新版识别配置|新版规则清单'`，
  以及 `npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts -g '规则入口退役|配置包往返|desktop Settings applies the log retention'`。
  复用现有用例框架，新增用例标题使用对应筛选词。核对 `git diff --check`。本轮测试时间少于本轮总投入的一半。
- Developer：用可控时钟覆盖 0.5／2／8 秒边界，用真实浏览器延迟或阻断同一详情 GET 检查完整卡、
  同卡交接、失败、超时、关闭后重开、迟到丢弃及零写请求。调整原「慢读不开空卡」用例，继续覆盖跨对象
  迟到和 404 返回清单，而不是要求慢读始终不开卡。
- Developer：在同主题、同视口记录新版固定稿与实际页面的状态截图和动画录屏或连续关键帧，核对快读进场、
  慢读展开与交接、失败/超时和关闭。覆盖桌面、390 px、矮窗、两种主题及减动效；交接给出对照证据位置。
- B：先用独立临时库复验 B61.1-03、查看开卡与 Settings 退役旅程，再审查完整 Base..候选、桌面及窄屏、权限和零写入，
  独立对照实际画面及过渡，再执行适用的 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。

## Non-goals

新版规则持久化、运行时目标切换、四类表单定稿、其余开卡和六类写操作的新反馈与回执、旧 Rules 写接口退役
不在本 Task；部署和数据迁移边界不变。

## Developer 交接

Developer 针对三个 B 阻断项的修复候选（本 Task 第五轮）。Base 仍为 `a8ed2ae1`，
前四轮交接与 B 复核结论保留在 Git。

- **本轮范围。** 只修 B61.1-04／-05／-06：查看卡的尺寸与样式对齐、关闭即结束本次开卡、
  重读发现对象不在当前配置时退出卡片交互状态。详情身份、Settings 退役与后端契约未改。
- **B61.1-04。** 统一卡的窄屏宽度改用设计稿的 382 px（4px 窄层内边距，不叠加 16px 页内缩），
  页头 12/14/10、页脚 8/14（最小 55）、正文列 0/14/10；桌面正文列按 `--config-gutter` 取 0/26/15。
  转圈改用稿中 `#8065eb`，失败叉号改为 `#df464f`。同卡交接时淡出的加载层固定在正文顶部
  75 px 带内（`inset-block: 0 auto; max-height: 75px`），不再随卡变高滑入正文。这些规则只作用于
  `.mf-rules-form-card.mf-unified-card`，其他 Rules 表单的选择器与度量不变。
- **B61.1-05。** 关闭（「关闭」按钮、右上角 ×、ESC 共用同一个 `close`）先把本次开卡结果定格为
  当前画面，再结束开卡并开始退场；退场期间到达的回执只能播放已定格的画面，不会切入详情、
  失败或超时。退场结束回原清单与焦点，重开从真实 GET 开始。
- **B61.1-06。** 404／403 的判定移到模态层生命周期之前：卡片消失当帧即释放滚动锁、背景
  inert 与 Tab 捕获；「返回清单」挂载即取得焦点，页面 Tab 顺序恢复常态。
- **验证（实际执行）。** Python Rules 116 项通过。Web 领域测试 564 项通过
  （`src/features/rules`、`src/features/configuration`、`src/shared`，含本轮新增的两个单测）。
  真实 Python/SQLite 浏览器 `rules-workspace.python.spec.ts` 28 项全部通过，其中本轮新增
  「三个关闭入口都不接纳退场期间到达的真实详情」（真实 GET 在退场中回执）与
  「另一会话发布不含原对象的 Active 后可用键盘返回并查看其余对象」（真实双会话 + 键盘）。
  390 px 尺寸与交接帧已改为按稿的精确值断言（382×484、关闭控件 336/31、正文 0/14/10），
  交接用逐帧采样断言加载层始终 `offsetTop 0`、高 75。Settings 3 项通过
  （`-g '规则入口退役|配置包往返|desktop Settings applies the log retention'`）。
  类型、eslint、格式、构建、ruff、`git diff --check`、治理通过。
- **证据。** Git common dir 的 `validation-evidence/9d9a4398/task61.1-developer-fix/`：
  `screens/` 1440、390、矮窗 × 深浅色 × 加载/详情（含底部 03/04），`frames/` 完整详情、关闭、
  加载、交接 start/mid/settled、失败与超时，`geometry.json` 与 `handoff-trajectory.json`
  记录稿与实际的逐项数值与逐帧轨迹。
- **剩余风险。** 稿与实际的对照只覆盖 1440／390／矮窗三个视口与两种主题，未做像素级 diff；
  矮窗按 `100dvh` 上限收窄。双会话用例依赖测试专用 managed 发布夹具与 `workers: 1` 的顺序，
  结尾恢复基线 Active。设计稿本机以 file 方式对照，未纳入仓库。
- **Slice 接续范围。** 统一识别配置写入、运行时目标切换、四类表单定稿、完整流程检查入口与
  回执、全新部署拒旧库、新版格式与备份往返留待接续 Task。本检查点仍只读投影 Base 格式，
  不可单独发布。

## B 复核

```text
Reviewed: a8ed2ae1d56d3e1b9b026247466c36dae105d51d..49b20ae8627e9c647b45d17b899fad5f7bcac885
Decision: FIX REQUIRED
Task blockers: B61.1-07
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

- **B61.1-07（P1）** 在 390 px 浅色页面，从「识别配置」查看 `season-probe` 并展开「条件组 1」。
  固定稿将条件分成只读字段，下方有「匹配设置」，可直接核对优先级 122、得分 100，并看到「命中后停止」
  和「参与匹配」均已勾选。实际页面将条件和设置压成文字摘要，没有显示「参与匹配」的勾选状态。
  关闭可正常返回清单。

生产 Web 构建通过；Python Rules 116 项、真实 Python/API/SQLite Rules 4 项及 Settings 3 项通过。
B61.1-04 至 -06 已复验：卡宽和交接轨迹对齐，三个关闭入口不显示迟到详情，另一会话移除对象后键盘能返回
清单继续查看。T4 全量门禁留到修复候选。截图和日志在 Git common dir 的
`validation-evidence/49b20ae8/task61.1-b/`（`expanded-condition-*.png` 和 `expanded-condition.log`）。

Slice 复点：RO-1 五标签真实清单与 RO-7 系统设置退役已接通；RO-2、RO-5 已接通只读链路，展开条件组待按稿修复，
识别配置原子写入和其他开卡尚未交付。RO-3 识别选库与运行时消费、RO-4 四类策略表单定稿、RO-6 六类提交反馈
与原请求核对，以及拒绝旧输入、新版配置包和备份往返均待后续。继续 Task 61.1，不另开 Task。

## 已合入的独立验收记录

自动化与存储反馈候选已合入；分支上的 B 验收记录见
[`1b8dbaa8:TASK.md`](https://github.com/kentinya/mediaflow/blob/1b8dbaa8e33c41d69ee1bc7a64ecdc08a8f8f2bc/TASK.md)。
该验收不改变 Task 61.1 的状态。
