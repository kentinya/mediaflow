# Task 61.1 — 从空 Active 进入新版整理规则清单

Authority: [Slice 61](SLICE.md) RO-1、RO-2 的只读部分、RO-7、AC-01 和 AC-05 的界面部分。
按 A 提交 `724c0238` 的修订合同继续同一 Task，保留原 Base 和现有 B 复核结论。遵循
[开发流程](docs/development-workflow.md)。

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

## Acceptance

- [ ] 新实例从首次设置到空 Active，再从侧栏进入五标签。由元数据策略标签进入 Settings 初始化后，浏览器返回原标签
  并显示真实空态。没有 Active、读取失败和成功读取空清单各有明确文案和恢复。
- [ ] 非空 Active 识别同一 ID 一行，查看卡有准确类型身份、匹配、策略和目标；
  缺失或不唯一不造数据。复制、编辑、启停及删除识别配置暂不出现假入口。
- [ ] `..`、`"2026"`（含双引号）、`特别篇` 和 `show.A+1` 从实际清单打开精确对象，刷新及重新登录可恢复原对象，
  关闭回清单。未知对象、非法查询、读取失败和身份切换使用正确状态。查看、恢复和重新读取均零变更，已证实的旧卡片
  不会冒充当前 Active。四类策略既有编辑与发布可用。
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
- B：先用独立临时库复验 B61.1-03 与 Settings 退役旅程，再审查完整 Base..候选、桌面及窄屏、权限和零写入，
  执行适用的 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。

## Non-goals

新版规则持久化、运行时目标切换、四类表单定稿、回执切换、旧 Rules 写接口退役、部署和数据迁移留在原 Slice 边界。

## Developer 交接

Developer 针对 B61.1-02 的修复已提交为 `4cb104c7`。

- 根因两条。Web 识别读用 `[A-Za-z0-9]` 开头 ASCII 窄语法校验 Active 身份，`特别篇` 使整份
  聚合读被判 malformed，故 A、B 也没有查看入口；后端详情用 typed-policy 的 `_SAFE_IDENTIFIER`
  拒绝同一身份。另 WSGI 的 `PATH_INFO` 是 URL 字节的 latin-1 解码，未还原 UTF-8 时详情路由
  无法命中。
- 修复：发布侧 `ConfigurationObjectService.is_canonical_object_id` 成为唯一身份规则
  （非空白、≤64、不含 `/`、`\`、NUL），`_canonical_objects` 与识别只读共用；Web 新增
  `isRecognitionObjectId` 供识别清单、详情 GET、`view` 解析与续接白名单使用；typed 策略对象
  编辑路由仍用原 `isRulesObjectId`；`MediaFlowApi._request_path` 还原 UTF-8。`view` 的 JSON
  引号形式仍按传输细节解包。
- 验证：Python 规则工作区 115 项、`web/src/features/rules` 145 项、读契约／导航／外壳 261 项、
  生产构建下真实 Python/SQLite 浏览器规则旅程 6 项通过。真实浏览器覆盖 `特别篇` 的清单、
  详情、刷新、重新登录和只读零写入，`..` 的读回由 Python 和 Web 单测覆盖。类型、eslint、
  格式、构建、ruff、示例配置加载、`git diff --check`、治理通过；已看 390 px 清单截图。
- 证据：Git common dir 的 `validation-evidence/f6613f08/task61.1-developer-fix2/`。
- Slice 接续范围：统一识别配置写入、运行时目标切换、四类表单定稿、完整流程检查入口与
  回执、全新部署拒旧库。本检查点仍只读投影 Base 格式，不可单独发布。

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
