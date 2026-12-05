# Task 61.1 — 从空 Active 进入新版整理规则清单

Authority: [Slice 61](SLICE.md) RO-1, RO-2 的只读部分及 AC-01。遵循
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

### 开发指导

1. 让列表点击、`view` 地址和详情 GET 传递同一个精确 ID。`view` 使用与页面导航一致的编解码保留字面引号，
   详情 GET 将 `..` 作为数据传给接口。服务端仍从同一 Active 按原 ID 精确查找，保留只读权限和未知对象 404。
2. 延伸 `rules-workspace.python.spec.ts` 的系统设置发布旅程。发布 `..` 和带字面引号的 ID `"2026"` 后，
   分别点「查看」核对 ID、策略与目标，刷新后仍打开同一对象，关闭后返回清单。保留 `特别篇` 重新登录、
   `show.A+1` 精确读回、双会话只读更新及失败恢复覆盖，执行上方 Developer 受影响测试计划。

### 本轮结果

- 生产 Web 构建、Python 规则工作区 115 项和 6 项真实 Python/API/SQLite 浏览器规则旅程通过。
  B61.1-01 的双会话自动重读和 B61.1-02 的中文 ID 查看、刷新及重新登录均已复验。B61.1-03 通过同一个
  系统设置发布入口复现，T4 全量门禁留到修复候选。日志和截图在 Git common dir 的
  `validation-evidence/4cb104c7/task61.1-b/`。
- Slice 61 结果复点。五标签、首次初始化和只读查看已接通，详情地址待本 Task 修复。
  统一识别配置写入、独立目标库和 Rules／Files／Automation 消费、四类策略表单定稿、操作反馈和原请求核对、
  全新部署的格式边界和新版配置与备份往返仍待接续。继续同一 Task。
