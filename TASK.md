# NO ACTIVE IMPLEMENTATION TASK

B 独立复核 **PASS**：Task 61.1 — 从空 Active 进入新版整理规则清单。
完整范围 `a8ed2ae1d56d3e1b9b026247466c36dae105d51d..7b791eb34736efbfe7c3127cd5a9874b9408deb2`。
开发指导及交接保留于 `2e5ea8c5:TASK.md`；本次仅调整获授权的存储浏览器用例，不改产品代码。

## 交付与验收

- 首次设置并初始化空 Active 后，从侧栏进入五个整理规则标签。已有配置可从同一行打开只读详情，
  核对实际条件、策略和目标；慢读在同一张卡切换，失败或超时关闭后可从原行重试。
  系统设置不再展示规则对象或就绪区；仍可预览系统字段、下载完整配置包，重新导入后回规则清单核对。
- 「存储管理 → 本地媒体 → 更多 → 复制」的过期配置拒绝后，点击「重新读取」读回复制源，原输入保留，
  「保存副本」恢复可用；重读不发写请求。测试不再等待已移除的提示。
- T4：浏览器全量 **345 通过**；Web 单测 **1,941 通过**；Python **2,405 通过、7 跳过**。
  真实应用 Rules **30 通过**、Settings **18 通过**、Automation 移除专项 **2 通过**。
  类型、lint、格式、Python 静态检查、生产构建、Wheel 安装及 Docker 四服务安全验收通过。
  本次仅变更浏览器测试，构建摘要一致，复用未受影响的门禁结果。
- 本地证据在 Git common dir：`validation-evidence/2e5ea8c5/task61.1-b-storage/`（最终浏览器日志、候选和构建摘要）、
  `validation-evidence/f614f7e0/task61.1-b-automation/`（Python、Web、自动化专项和复用范围）、
  `validation-evidence/c46503bf/task61.1-b/`（真实 Rules、Settings 及视觉证据）、
  `validation-evidence/38999b90/task61.1-b/`（构建和 Wheel）、
  `validation-evidence/54b7a316/task61.1-b-authorized-test/`（Docker）。

## Slice 61 复点

RO-1 五标签、RO-7 的系统设置规则内容退役已交付。RO-2 仅交付聚合只读查看，RO-5 仅完成识别配置「查看」开卡；
RO-2 的统一写入、RO-3 识别选库和运行时消费、RO-4 四类策略表单、RO-5 其余操作开卡、RO-6 提交反馈和回执仍未交付。
全新部署拒绝旧数据及新版格式的配置包与备份往返仍待验收。61.1 通过的是修订前的手动首发与过渡格式配置包往返；
自动首发和本地发布按与 Slice 63 对齐后的合同验收，不改变 61.1 的复核结论。

## 62 合入复查

- Python 定向回归 161 项、Settings Web 单测 27 项通过；生产 Web／真实 Python 的空库首设、两档令牌、
  吊销后继续已受理自动化、Rules 读回和独立 Settings 共 11 项通过。联合运行时 Settings 窄屏用例读到了
  自动化用例已签发的令牌；单独用新实例通过。
- 配置含「每隔 1 小时」的自动化时，下载的包中为 `3600.0`，Web 重编码为 `3600`，原包被摘要校验拒绝。
  在合入前 `22610339` 和合入候选均从真实入口复现，Active 未被替换。放入 61.2 的新版包往返验收；
  对照证据在 Git 目录 `validation-evidence/slice62-integration/`。

**63 合入复查：** 260 项 Python、203 项 Web 单测、25 项定向浏览器用例通过。用生产入口核对
自动首发和五类空态；从系统配置预览核对完整 JSON 的陈旧拒绝、显式覆盖和回执；保留 62 的
令牌吊销后已受理工作继续。含间隔计划的配置包问题仍由 61.2 验收。

Next Action: Slice 62、63 实现已合入；待授权后确认 61.2 基线。当前无实施 Task。

## Task 61.2 草案 — 发布新版规则，按识别配置选库

依据：[Slice 61](SLICE.md) RO-2/RO-3/RO-7、AC-01/AC-02/AC-05 的配置格式、发布与运行时部分；
保留 Task 61.1 的五标签、识别查看与系统设置退役结果。对照 2026-12-06 离线稿核对现有分类保存入口；
六类明确拒绝的卡内提示／收卡提示仍由后续 Web Task 实现，不在本 Task 增加入口。
本草案复用已合入的 Slice 62 实现（`a92b7ba9`，复核见 `d4ec4231:TASK.md`）和
Slice 63 自动首发及本地发布（关闭记录 `5fbdb7fe:SLICE.md`）。B 在获授权启动 61.2 后确认实际 Base。
本草案不授权实施。62 的组合验收留在 61 末尾，不并入 61.2。

```text
Task ID: 61.2
Task Type: SLICE
Parent Slice: 61
Status: DRAFT — PLANNING ONLY
Planning Reference: 47c9cab852abbf4256e981bbdf31665c7c26b797
Task Base: NOT SET
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

### 目标与旅程

让新版配置包发布的同一份数据直接驱动规则详情、完整流程检查、Files 整理分析和 Automation，
不再从三种旧对象拼出识别配置，也不再由分类子规则选库。
`recognition_configuration_projection.py` 目前从类型、规则、绑定拼出详情，再从分类内部规则
推断库；`strategy_user_configuration.py` 和 `MediaLibraryResolver` 的运行时输入仍是旧结构。

新实例启动时自动生成空业务 Active。管理员创建账号并登录，从侧栏进「整理规则」看到五类空态，
再到「系统设置 → 配置工具」把新版完整配置包导入已有 Active。回「整理规则」分别查看 A 和 C：
两者使用同一命名、分类策略，但各有目标库。在「分类规则」改共享相对目录，不必先做连通测试即可保存，
再从资源库 Files 分析对应文件，看到相同目录布局、不同库根；自动化「运行一次」从同一 Active 取目标。
若导入引用了已停用的目标库或填写了无效路径，发布指出应修的对象，原 Active 不变；
修正后从原入口重新提交。若只是部署凭据未设置或库暂时离线，合法配置可以先保存，之后用显式检查定位问题。
配置发布和 Files 分析都不写媒体，也不启动整理。

### 开发指导

1. **切换唯一配置格式。** 用一个 `recognitionConfigurations` 集合保存稳定 ID、名称、描述、
   启用状态、有序匹配组、四个策略引用和目标媒体库 ID。让共享首发流程调用的
   `configuration_snapshot.py::build_first_setup_starter_document` 产出空的 `recognitionConfigurations`，
   与示例、整图校验、包导入导出和运行时使用同一新版格式；不新增首发入口或恢复手动初始化。
   检查 `configuration_input.py`、`configuration_objects.py`、
   `configuration_integrity.py` 和两个 runtime/strategy loader。允许停用条目缺少未填写的依赖，
   保留已填引用；启用条目必须满足策略和目标库约束。匹配组沿用现有条件树、优先级、得分、
   停止及歧义语义；空组列表不产生匹配，停用条目不参赛。组 ID 只用于标识组与记录命中证据。
   不保留旧文档转换、空旧集合例外或双写。整份发布、配置包和授权替换复用 63 的本地门槛：
   权限、精确 Active、整图/路径/引用、凭据引用字段及包完整性。保存、替换、启用和写入回执
   不查询部署凭据，不索要连通、目标预检或诊断证据。通过后一次原子发布。
   配置工具导入刚下载的包时，保留原 JSON 的数值表示，不因解析后再序列化改变摘要；
   继续由后端验证原包完整性。
2. **让规划组合目标。** 分类领域模型、分类编辑与单项测试只消费安全相对目录；分类不查询
   Storage。沿 `policies.py`、`strategy_test.py`、`library_pipeline.py`、`organizer.py`
   把已选识别 ID 的目标送进现有规划；实际规划和显式诊断的目的地预检用这条配置的库根，
   不把预检接回发布。同步 `configuration_objects.py` 的目的地诊断、`manual_organize_preview.py`
   以及实际消费这条计划的 Files、Worker、Automation。配置内的分类恢复选择只改变相对目录，
   复用原任务 pin；证据里的媒体库来自识别配置，缺库或停用不换库。保留显式执行和逐项结果链。
3. **切换 Rules 的既有入口。** 现有识别清单和详情直接读同一份新版 Active；保留精确 ID、刷新、
   重认证、只读开卡和真实引用影响。策略引用和媒体库停用／移除保护从聚合读取。分类表单、内部规则
   卡和单项测试改为仅保存／显示相对目录，删除选库和旧目标转换；保留已有条件、诊断和保存入口，
   分类保存复用 63 的规则单项本地发布门槛。沿用后端明确区分分类路径校验失败和 Active 版本冲突的结果；
   改分类相对目录不承担识别配置的目标库校验，后者在整份新版配置发布时处理。
   复用 `service_api.py` 的规则读写入口：识别清单及详情要求 `READ`，分类保存仍要求
   `MANAGE_CONFIGURATION` 和 `ACTIVATE_CONFIGURATION`，沿用精确 Active 与实际请求身份的审计。
   Web 用现有会话，脚本用现有 Bearer 认证，不加脚本专用发布路由，不重写认证和任务准入。
   移除已存在的旧三对象专属 Web/API 读写入口及直接消费者，不动通用发布、配置包、其他配置族或
   共享检查。让已有 `POST /api/operations/rules/complete-flow` 消费新版图；
   识别写卡及其完整流程检查标签在后续 Web Task 接入，
   本 Task 不挂临时按钮或旧编辑表单。
4. **用已有新部署边界切断旧格式。** 在共享 SQLite applicability 和现有文档／包版本校验处
   区分新旧格式；利用现有启动、主机签发、容器探针和离线 verify/restore 路径。生产 API 启动时持有维护
   租约并通过数据库适用性检查，再调用 63 的首发；旧库先拒绝，不得自动发布。曾发布的库 Active 缺失或损坏
   仍走显式完整替换。旧文档或包在发布写入前拒绝。新版包保留规则及引用但不带部署权威；新版 SQLite
   备份可还原到新文件，原库和新版内部已受理任务的 pin 保持不变。验收前不把 Slice 61 改记为 CURRENT。

### 验收

- [ ] 新库用生产 API 启动，无账号、挂载或业务凭据也会自动发布一版只有系统默认值的 Active，
  并发启动、重启和登录不增发，首发审计记系统；无手动初始化。往已有 Active 导入新版配置后，从识别清单
  打开查看卡，刷新和重认证仍读回同一 ID 的真实条件、策略、目标库。分类从其既有入口编辑并保存相对目录，
  单项测试不选库、不探测 Storage。
  系统设置不出现规则明细；含间隔计划的新版配置包原样下载、重新导入，规则、引用与计划一致。
- [ ] A 和 C 共用命名、分类策略，各选不同媒体库；用真实 Rules 完整流程 API、Files 分析和
  Automation「运行一次」核对相同的识别身份、目标库及相对路径组成，C 仍是 C。改 C 的库后，
  新准入用新库，改动前已受理的工作重启后仍按原 pin。分类恢复和已完成／效果未确认的项不换库或重放。
- [ ] 空匹配、停用且未配齐的条目、匹配组优先级／得分／停止／歧义、越界路径、失效策略及目标库、
  引用阻断均有准确结论。用现有配置包导入和分类保存验证：凭据未注入、远端不可达或未做诊断时仍可发布合法配置，
  提交不查询凭据、不探测；无效引用、越权或双会话换版导致的过期提交不改变 Active，修正后能重新提交。
  在「分类规则 → 编辑」改相对目录，另一会话先保存一条命名规则，本卡提交按版本冲突拒绝并保留输入；
  核对当前配置后再保存，读回分类相对目录和另一会话发布的命名规则。
  显式完整流程检查仍报告远端故障。发布、完整流程检查、规则查看和 Files 分析零媒体写入；发布不创建工作。
- [ ] 以 Base 实际创建的库和导出的配置包、文档、备份为旧输入，从已有入口验证拒绝。
  旧库文件及已有内容不变，不生成替代库；旧包／文档导入不改变 Active。新版在临时目录下
  备份、核验、非覆盖恢复并重启，能读回 Active、同一任务的 pin 和结果。用 Base 注册的入口确认旧规则入口已退役。

### 测试与交接

**Developer — 受影响测试。** 从仓库根目录使用
`.venv/bin/python -m unittest discover -s tests -p '<文件名或模式>'` 运行本次修改和直接受影响的用例：

- `test_runtime_strategy_configuration.py`、`test_recognition.py`、`test_classification_destination_contract.py`：
  新版加载、排序与竞争、纯分类及双库路径；`test_configuration_destination_precheck.py` 验证
  显式诊断仍使用正确的库根，`test_configuration_destination_activation.py` 验证发布不请求目的地检查。
- `test_configuration_status.py` 复用 `run_api_entry` 验证新版自动首发及旧库先于首发拒绝；
  `test_v2_rules_workspace_commands.py` 验证分类保存只做本地校验、发布后读回、动作权限及引用阻断。
- `test_v2_rules_workspace.py`、`test_configuration_package_exchange.py`、`test_sqlite_restore.py`：
  新版读回、引用、包往返及旧格式拒绝；`test_manual_organize_preview.py`、`test_v2_automation_run_once.py`
  中新增／修改及直接受影响的原生链路用例（用 `-k` 指定），核对实际规划、原 pin 和执行权限。
- 在 `web/tests/e2e/rules-workspace.python.spec.ts` 复用「新版规则清单」的生产启动、管理员创建和侧栏入口，
  验证新版文档自动首发后的五类空态。在 `web/` 跑
  `npm run test -- run src/features/rules src/shared/api/rules-workspace-api.test.ts`、
  `npm run typecheck`、`npm run build`；复用现有浏览器配置跑本次改动的分类编辑、识别查看、
  配置包往返用例：`npm run test:e2e -- --config=playwright.python.config.ts rules-workspace.python.spec.ts -g '新版识别配置|新版规则清单|classification|add-rule sub-dialog'`，
  `npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts -g '配置包往返'`。
  Python 变更文件跑 Ruff，交接前跑 `git diff --check`。交接精确候选 SHA 和实际结果。

**B — 独立验收。** 审查完整 Task Base..候选。先从生产启动验证新库自动首发、旧库不被写入，
从配置包和分类保存验证可离线发布且零探测，再核对共享分类分别落到两库、发布前后原 pin 与新准入的区别。
跑生产 Web／真实 Python／临时 SQLite：复用
`playwright.python.config.ts` 的 Rules、`manual-organize-dialog.python.spec.ts`，
以及 `playwright.python.automation.config.ts` 的 `configuration-settings.python.spec.ts`、
`automation-run-once.python.spec.ts`；涉及改 Active 的套件分别起干净实例。复用
`python -m mediaflow.host_operations` 的 `backup`／`verify`／`restore` 核对真实 Base 与候选产物。
按[共用 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)完成全回归、
Wheel 与 Docker 四服务验证后，给出 PASS 或 FIX REQUIRED。Developer 和 B 每轮测试耗时均少于
该轮总耗时的 50%；未跑完的门禁留待后续复核，不计为通过。

**不在本 Task：** 识别配置的添加、编辑、复制、启用、停用、移除专用入口，六类提交反馈与精确回执、
其余开卡和四类策略视觉定稿；不承担 62 的提前合入或末尾组合验收，不重做 63 的共享首发、本地发布，
不做旧库迁移、队列／执行器改造或实际部署。

## Slice 61 末尾 — 完成 Slice 62 的组合验收

等 61 的规则功能完成，B 在同一组合候选上验收 61 AC-06／62 AC-04，不重开 62.1 或 62.2。
复用 `tests/test_api_token_business_authority.py` 和 `tests/test_api_token_automation_authority.py`：
把旧 `recognitionRules` 写入场景改用现有新版分类保存入口，从规则 Web 核对发布结果。
从「系统设置 → API 令牌」吊销后，验证新的规则修改和人工续接按当前权限处理，已受理的
Files／「运行一次」保留原任务和快照，已启用的定时计划仍有真实执行结果。再用同版本
重启、备份恢复与配置包往返核对 AC-06。在同一候选上完成 B 的 T4 门禁，记录 61、62 对应的
Base..Head 和实际结果，一并交 A 终审。若发现实际集成缺口，再按工作流建对应的修正 Task。
