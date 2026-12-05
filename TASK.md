# Task 61.1 — 从空 Active 进入新版整理规则清单

Authority: [Slice 61](SLICE.md) RO-1, RO-2 的只读部分及 AC-01。遵循
[开发流程](docs/development-workflow.md)。

```text
Task ID: 61.1
Task Type: SLICE
Parent Slice: 61
Status: READY FOR B REVIEW
Task Base: a8ed2ae1d56d3e1b9b026247466c36dae105d51d
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## Goal

从全新实例首次设置并初始化空 Active 后，操作员进入五标签整理规则页。
页面从真实 Active 显示配置和策略；可从一行识别配置进入只读表单，刷新／返回不串对象。
草案、不可用 Active 和空 Active 不互相冒充。

## Steps

1. 定义聚合读契约：一个识别 ID、名称与状态、匹配组、四项引用和目标媒体库。
   服务端从同一次精确 Active 读取列表和详情，权限不低于现有 Rules 读入口，返回必要字段，
   不透出凭据或产生配置写入。Task 内集成测试可以用 Base 的 Active 形状喂只读投影，
   只作为 Slice 中间步骤；不得将不唯一的绑定或目标库假装成可用新配置。新的持久化写入、
   运行时目标切换、版本适用性拒旧库及删除该过渡路径放在接续 Task，不能以此 checkpoint 发布。
2. 接入正式客户端及五分类清单，保留最终稿要求的短说明；识别配置一行，查看使用只读表单；
   不提供占位新增或后台多步写入。四类策略既有动作暂不更换生产命令。删除新版页面的
   搜索／状态筛选；页面失败有单一明确的恢复。新读对象的路由只接受合法 ID，
   待读时不挂空卡，不接受迟到的前一对象读回。
3. 用真实 HTTP/SQLite 和生产构建覆盖没有 Active、显式初始化空 Active、已有 Active
   夹具、查看／返回、找不到／404、读取失败和权限。对照定稿核验桌面和 390 px。

## Acceptance

- [ ] 新实例从首次设置到空 Active 再进入五标签；短说明、真实空态及失败可区分。
- [ ] 非空 Active 识别同一 ID 一行，查看卡有准确类型身份、匹配、策略和目标；
  缺失或不唯一不造数据。复制、编辑、启停及删除识别配置暂不出现假入口。
- [ ] 查看、刷新、返回、读取失败及身份切换零变更；合法特殊 ID 可用，拒绝未知查询，
  不回填另一个对象或身份，不泄露凭据、不启动媒体工作。
- [ ] 策略现有读写和系统设置不因新的读取接口改变；没有演示数据或演示路由。

## Tests

- Developer：`.venv/bin/python -m unittest discover -s tests -p 'test_v2_rules_workspace*.py'`；
  `cd web && npm run test -- run src/features/rules`、`npm run typecheck`、`npm run build`，
  `npm run test:e2e -- --config=playwright.python.config.ts rules-workspace.python.spec.ts -g '新版识别配置|新版规则清单'`；
  新增测试用相应标题，以临时 SQLite 验证。运行变更文件格式检查及 `git diff --check`。
- B：复核 Base..候选及真实空建、界面、权限／故障、零写入；执行适用的
  [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)，不由 Developer 自评通过。

## Non-goals

不在本 Task 完成新版写入、运行时目标重构、四类表单重制、回执切换、旧接口退役、部署或数据迁移。

## Developer 交接

本轮修复 B61.1-01。候选不含提交，工作树相对 `7646ff80` 修改 5 个文件
（`RecognitionConfigurationRead.tsx/.test.tsx`、`RulesWorkspacePage.tsx`、
`recognition-configuration.css`、`rules-workspace.python.spec.ts`）。

- 查看卡已接到清单的 Active 观测。详情读回自带的 Active 序号低于清单观测值时，沿同一
  详情 GET 重读该 ID；未就绪前在原卡标为上一版并在就绪后原地更新，卡片、地址和焦点不变。
  重读失败保留已证实内容、标为上一版并走「重新读取」；404/403 走既有读失败入口，401 走
  既有权限恢复。查看侧全程只发 GET。
- 验证：Python 规则工作区 112 项、`web/src/features/rules` 143 项、读契约与外壳 29 项、
  生产构建下真实 Python/SQLite 浏览器规则旅程 5 项通过（含新增双会话旅程：另一会话保存
  元数据策略后原会话卡片自动显示同一策略 ID 的新名称；重读 503 时标注上一版，点「重新读取」
  恢复；查看侧无 POST）。类型、eslint、格式、构建、`git diff --check`、治理通过。
  已看 390 px 上一版标注截图，卡片内容与按钮无横向溢出。
- 证据：Git common dir 的 `validation-evidence/7646ff80/task61.1-developer-fix/`。
- 仍待接续 Task 与 Slice 验收：统一识别配置写入、运行时目标切换、四类表单定稿、完整流程
  检查入口与回执、拒绝不兼容旧库。本检查点仍只读投影 Base 格式，不可单独发布。

## B 复核

```text
Reviewed: a8ed2ae1d56d3e1b9b026247466c36dae105d51d..1920bc3b5f1ff54547bfeea663f70d1e09e47f6e
Decision: FIX REQUIRED
Task blocker: B61.1-01
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

**B61.1-01（P1）查看卡仍显示上一版配置。** 在整理规则打开 `Special · C`，另一会话
通过「元数据策略 → 编辑 → 保存」改名。原会话的识别清单已读到 Active 序号 3，
查看卡仍显示序号 2 的策略名，直到刷新原地址才读到新名称。

### 开发指导

1. 在 `RulesWorkspacePage` 把现有的 Active 观测接到 `RecognitionConfigurationView`。
   清单读到更新版本时，沿当前详情 GET 重新读取同一 ID。用返回的 Active 序号核对详情，
   保持卡片位置和焦点。新详情就绪后在原卡更新；读取期间或失败时，旧内容须明确标为上一版，
   失败沿现有「重新读取」恢复。权限变化和对象已移除沿现有读失败入口处理。
2. 在 `rules-workspace.python.spec.ts` 延伸真实双会话旅程。第一会话点「查看」，第二会话
   编辑并保存被引用的元数据策略。第一会话保持原地址和卡片，自动显示相同策略 ID 的新名称。
   覆盖重读失败后点「重新读取」恢复，并核对查看侧只发 GET。运行原 Developer 测试计划中的
   Rules 原生选跑、直接受影响的 Web 测试和变更文件检查。

### 本轮结果

- 生产 Web 构建、Python 规则工作区 112 项、真实浏览器规则旅程 4 项通过。真实
  Python/API/SQLite 双会话确认一笔策略发布成功，查看会话读到新清单后未发起详情读取；
  手动刷新读到新名称。T4 全量门禁留到修复候选。证据在 Git common dir 的
  `validation-evidence/1920bc3b/task61.1-b/`。
- Slice 61 结果复点。五标签和只读查看已接通，当前版一致性待本 Task 修复。统一识别配置写入、
  识别独立选库及 Rules／Files／Automation 消费、四类表单定稿、操作反馈和回执、全新部署的
  格式边界及配置与备份往返，仍有未交付的验收项。
