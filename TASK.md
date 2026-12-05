# Task 61.1 — 从空 Active 进入新版整理规则清单

Authority: [Slice 61](SLICE.md) RO-1、RO-2 的只读部分、RO-5 的识别查看开卡、RO-7，
以及 AC-01、AC-03、AC-05 的对应部分。按 A 提交 `1c75f15a`、`042e7c4f` 的设计修订继续同一 Task，
保留原 Base 和既有 B 复核记录。遵循[开发流程](docs/development-workflow.md)。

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

## 本轮设计修订

`378d5dd3` 保留为上一版实现检查点。当前 `RecognitionConfigurationRead.tsx` 首次读取在等待期间始终
不开卡，失败显示页内重读提示，没有开卡超时。新版补齐只读「查看」的快读、慢读和超时恢复；本次范围
复点不替代对上一版候选的 B 独立复验。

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
3. 完成 B61.1-03。识别清单行、`view` 地址、认证续接和详情 GET 使用同一个精确 ID。让 `..` 作为数据抵达详情接口，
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
  验证桌面、390 px 与矮窗的关闭、ESC、焦点返回和减动效；保留同 ID 的 Active 重读行为。
- [ ] 「查看」在同视口、同主题、同状态下与稿 1:1：完整详情、加载、失败、超时的卡片尺寸、位置、
  字体、文案、图标和控件一致；遮罩、进退场、展开、内容淡入淡出的节奏和轨迹一致，无改用通用加载样式。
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
- Developer：在同主题、同视口记录设计稿与实际页面的状态截图和动画录屏或连续关键帧，核对快读进场、
  慢读展开与交接、失败/超时和关闭。覆盖桌面、390 px、矮窗、两种主题及减动效；交接给出对照证据位置。
- B：先用独立临时库复验 B61.1-03、查看开卡与 Settings 退役旅程，再审查完整 Base..候选、桌面及窄屏、权限和零写入，
  独立对照实际画面及过渡，再执行适用的 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。

## Non-goals

新版规则持久化、运行时目标切换、四类表单定稿、其余开卡和六类写操作的新反馈与回执、旧 Rules 写接口退役
不在本 Task；部署和数据迁移边界不变。

## Developer 交接

Developer 针对 B61.1-03 与 Settings 退役的候选已提交（本 Task 第三轮修复）。Base 仍为
`a8ed2ae1`，上一轮交接与 B 复核结论保留在 Git。

- **B61.1-03 根因。** 详情身份走路径段：浏览器在发出请求前就把 `..` 规范化成上级目录，
  请求落到 `/api/operations/rules/`，后端回 404。`"2026"` 是合法发布身份，路由把 `view`
  写成 JSON 引号形式后，旧的读取器只做 `slice(1,-1)`，与 `JSON.stringify` 的转义形式不符，
  于是拒掉地址、不发详情 GET、不开卡。
- **修复。** 详情读改为查询参数 `?id=<一次编码后的精确 ID>`，身份不再进入路径，`..` 作为
  数据抵达；路由不再接受任何路径段形式。`web/src/shared/navigation/exact-search-value.ts`
  成为唯一搜索值编解码：`view` 解析、续接白名单与页面导航共用它，`"2026"`、`123`、`..`、
  `特别篇`、`show.A+1` 都按自己写出的 token 读回。后端 `_recognition_configuration_query`
  只接受恰好一个非空 `id`，未知键、重复值、空白值返回 400，未知对象仍 404。
- **Settings 退役。** `ConfigurationPage.tsx` 删除 `RuleReadinessPanel`、缺失就绪替代区和
  Settings 内的规则链接；`settings-return.ts` 与认证续接白名单去掉 Rules 目标与
  `returnSection`（Storage 与两个文件页返回路径保留）。`RulesWorkspacePage.tsx` 的无 Active
  入口改为普通 `/configuration` 导航。配置工具页内预览只投影系统设置字段，完整包改由现有
  导出接口下载（新增 `json-download.ts`），下载失败沿用原提示，导入与身份诊断不变。
- **浏览器夹具。** `operations_inventory_harness.py` 新增正式发布路径的
  `seed-published-recognition-identities` / `restore-published-baseline`，用真实
  import→validate→activate 写入 `..`、`"2026"`、`特别篇`、`show.A+1` 四条 Active 身份；
  特殊 ID 浏览器用例不再经 Settings 发布。
- **验证（实际执行）。** Python 规则工作区 116 项通过。Web 领域测试 232 项通过
  （`src/features/rules`、`src/features/configuration`、`settings-return`、
  `destination-model`）。真实 Python/SQLite 浏览器规则旅程 6 项通过
  （`-g '新版识别配置|新版规则清单'`）：四条特殊身份各自从真实清单点「查看」，核对 ID、名称、
  策略与目标，刷新后恢复同一对象，关闭回清单，再以 `"2026"` 深链重新登录恢复；全程无写请求。
  Settings 3 项通过（`-g '规则入口退役|配置包往返|desktop Settings applies the log retention'`）：
  桌面和 390 px 均无规则链接、对象、就绪、计数或缺口；配置包下载后再次导入并从 `/rules`
  读回同一 ID、条件与引用。类型、eslint、格式、构建、ruff、示例配置加载、`compileall`、
  `git diff --check`、治理通过；已看 390 px 特殊身份清单截图。
- **证据。** Git common dir 的 `validation-evidence/5a6b59a6/task61.1-developer-fix3/`。
- **剩余风险。** 特殊 ID 浏览器用例调用测试专用发布夹具，夹具与用例如属同一临时 SQLite，
  顺序由 `workers: 1` 保证，用例结束时恢复基线 Active。断言只读计数按同一 detail 地址过滤，
  不把清单读计入。桌面 1440 px 规则入口退役由 Settings 用例覆盖，规则清单截图只有 390 px。
- **Slice 接续范围。** 统一识别配置写入、运行时目标切换、四类表单定稿、完整流程检查入口与
  回执、全新部署拒旧库、新版格式与备份往返留待接续 Task。本检查点仍只读投影 Base 格式，
  不可单独发布。

## B 复核

```text
Reviewed: a8ed2ae1d56d3e1b9b026247466c36dae105d51d..4cb104c76df9511e161778f98d8b46448d5d163f
Decision: FIX REQUIRED
Task blocker: B61.1-03
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

**B61.1-03（P1）已发布的识别 ID 在查看地址中被改写。** 从「系统设置 → 配置工具 → 导入配置」
发布 Developer 本轮列为支持的 ID `..`，进入「整理规则 → 识别配置」。清单显示 `Special · ..`，
点该行「查看」后，浏览器把详情 URL 最后一段的 `..` 当成返回上级目录，实际 GET 收到 404。
点「返回清单」后同一行仍在。经同一设置入口发布带字面双引号的 ID `"2026"`，点「查看」会改变地址，
页面解析失败，未发出详情 GET，也未打开卡片。两条配置均已成功发布。

### `4cb104c7` 的复核结果

- 生产 Web 构建、Python 规则工作区 115 项和 6 项真实 Python/API/SQLite 浏览器规则旅程通过。
  B61.1-01 的双会话自动重读和 B61.1-02 的中文 ID 查看、刷新及重新登录均已复验。B61.1-03 通过同一个
  系统设置发布入口复现，T4 全量门禁留到修复候选。日志和截图在 Git common dir 的
  `validation-evidence/4cb104c7/task61.1-b/`。
- Slice 61 结果复点。五标签、首次初始化和只读查看已接通，详情地址待本 Task 修复。
  统一识别配置写入、独立目标库和 Rules／Files／Automation 消费、四类策略表单定稿、操作反馈和原请求核对、
  全新部署的格式边界和新版配置与备份往返仍待接续。继续同一 Task。

## 已合入的独立验收记录

自动化与存储反馈候选已合入；分支上的 B 验收记录见
[`1b8dbaa8:TASK.md`](https://github.com/kentinya/mediaflow/blob/1b8dbaa8e33c41d69ee1bc7a64ecdc08a8f8f2bc/TASK.md)。
该验收不改变 Task 61.1 的状态。
