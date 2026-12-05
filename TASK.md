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

本轮修复 B61.1-02。候选未提交，工作树相对 `f6613f08` 修改 10 个文件。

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
  生产构建下真实 Python/SQLite 浏览器规则旅程 6 项通过。新增用例覆盖 `特别篇` 与 `..` 的
  清单、详情、刷新、重新登录、只读零写入，未知 ID 仍 404、无法发布的身份才 400。类型、eslint、
  格式、构建、ruff、示例配置加载、`git diff --check`、治理通过；已看 390 px 清单截图。
- 证据：Git common dir 的 `validation-evidence/f6613f08/task61.1-developer-fix2/`。
- 同一 Task 仍未交付：统一识别配置写入、运行时目标切换、四类表单定稿、完整流程检查入口与
  回执、全新部署拒旧库。本检查点仍只读投影 Base 格式，不可单独发布。

## B 复核

```text
Reviewed: a8ed2ae1d56d3e1b9b026247466c36dae105d51d..21dd78fe195e0b684c3c15f2f656eb32bea0585c
Decision: FIX REQUIRED
Task blocker: B61.1-02
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

**B61.1-02（P1）一条已发布的识别配置让整个清单无法查看。** 从「系统设置 → 配置工具 → 导入配置」
发布有效配置，将 `Special` 的 ID 和对应引用设为 `特别篇`。系统设置显示发布成功，正式清单接口从
同一 Active 返回 `A`、`B`、`特别篇`，进入「整理规则 → 识别配置」却只显示「暂时无法读取识别配置」。
点「重新读取」仍显示同样提示，A、B 也没有查看入口。同一份配置将该 ID 换成 `show.A+1`，
清单、查看和刷新均正常。

### 开发指导

1. 将识别清单、详情 GET 和 `view` 地址接到发布配置所接受的识别身份语义。后端按 Active 中的精确
   ID 查找，Web 使用同一 ID 构建、解析和恢复查看地址。现有策略编辑路由和整份配置发布沿用各自的校验。
2. 在现有真实 Python 规则旅程中从系统设置发布含 `特别篇` 的配置，再进入五标签清单。检查三行均可
   查看，打开 `特别篇` 后核对 ID、条件和引用，刷新、重新登录以及返回均落在原对象或原清单。
   保留 `show.A+1` 的精确读回、未知查询与不存在对象的错误行为，以及双会话只读更新覆盖。
   执行上方 Developer 受影响测试计划。

### 本轮结果

- 生产 Web 构建、Python 规则工作区 112 项和 5 项真实 Python/API/SQLite 浏览器规则旅程通过。B61.1-01 已复验，
  另一会话保存策略后，原卡片自动显示新名称，同一 ID 的读取失败后可点「重新读取」恢复。B61.1-02 已用正式设置发布和规则
  清单复现，T4 全量门禁留到修复候选。日志和截图在 Git common dir 的 `validation-evidence/21dd78fe/task61.1-b/`。
- Slice 61 结果复点。五标签、首次初始化和只读查看已接通，已发布对象的查看范围待本 Task 修复。
  统一识别配置写入、独立目标库和 Rules／Files／Automation 消费、四类策略表单定稿、操作反馈和原请求核对、
  全新部署的格式边界和新版配置与备份往返仍待接续。继续同一 Task。
