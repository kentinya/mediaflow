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
Planner / Reviewer: B (independent acceptance pending)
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

- 五标签从真实 Active 读取；识别一条一行，资料就绪后打开只读卡。查看、刷新、返回、
  403/404/临时失败和迟到响应只有读取；核对了 SQLite 无新修订或任务。系统设置和资源库引用
  入口指向新版清单，四类策略仍走现有发布命令。
- Python 规则工作区 112 项通过，示例配置可加载；Web 受影响回归 288 项、读契约回归
  54 项通过；生产构建的 Python/SQLite 浏览器检查 39 项、Web 假服务检查 23 项通过。
  已对照定稿核对桌面及 390 px 截图。类型、构建、变更文件格式和 lint、治理及差异检查通过。
- 本地证据：Git common dir 下 `validation-evidence/task61.1-developer/`。
  初跑有并行共享 Playwright 产物目录冲突，已隔离重跑；资源库引用旧测试的硬编码总数在
  父版本复现不符，现按实际预读结果核对准确总数，仍验证具体引用、双方入口及零写入。
- 本检查点只读投影 Base 格式，不可单独发布。统一存储与运行时、识别写入、完整流程检查
  的新入口、表单与回执，以及拒绝不兼容旧数据仍待接续 Task 与 Slice 验收。
