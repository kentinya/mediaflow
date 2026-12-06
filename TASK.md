# Task 61.2 — 发布新版规则，按识别配置选库

用户于 2026-12-06 授权激活。本轮 B 复核见下方验收结果和修正指导。
依据 [Slice 61](SLICE.md) RO-2／RO-3／RO-7、AC-01／AC-02／AC-05 的配置格式、发布与运行时部分，
对照 2026-12-06 离线稿核对现有分类保存入口。

```text
Task ID: 61.2
Task Type: SLICE
Parent Slice: 61
Status: READY FOR B REVIEW
Task Base: 27bb3062d774b5cba75171bbc5f8d32215e1b992
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## 基线与已交付结果

- 从干净的 `main` 激活。Base 包含 Slice 62 的令牌授权、Slice 63 的自动首发和本地发布，合同已指向最新版离线稿；
  合入复查与 Slice 61 复点见 `27bb3062:TASK.md`。
- 61.1 的 B PASS（`d561b49f:TASK.md`）不变：保留五标签、识别配置只读查看和系统设置规则内容退役。
- 本 Task 修复已有包往返问题：从「系统设置 → 配置工具」下载含「每隔 1 小时」计划的配置包，再原样导入，
  Web 把 `3600.0` 重编码为 `3600`，导致摘要校验拒绝，Active 不变。合入前后的复现记录见上述基线。

## 目标与旅程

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

## 开发指导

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
   把已选识别 ID 的目标送进现有规划。Rules 完整流程检查只核对规则、目标库引用和路径推导，不探测 Storage；
   独立的目的地诊断仍用这条配置的库根。同步 `configuration_objects.py` 的目的地诊断、`manual_organize_preview.py`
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

## 验收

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
  完整流程检查在目标 Storage 离线时仍能核对合法规则和推导路径，结论不代表目标可达；查连通性用独立 Storage 诊断。
  发布、完整流程检查、规则查看和 Files 分析零媒体写入；发布不创建工作。
- [ ] 以 Base 实际创建的库和导出的配置包、文档、备份为旧输入，从已有入口验证拒绝。
  旧库文件及已有内容不变，不生成替代库；旧包／文档导入不改变 Active。新版在临时目录下
  备份、核验、非覆盖恢复并重启，能读回 Active、同一任务的 pin 和结果。用 Base 注册的入口确认旧规则入口已退役。

## 测试与交接

**Developer — 新增／修改与直接受影响测试。** 从仓库根目录使用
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

**B — 独立验收与完整回归。** 审查完整 Task Base..候选。先从生产启动验证新库自动首发、旧库不被写入，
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

## Developer 交接

- 新版 Active 的识别配置直接驱动 Rules 读取和整理规划。分类策略只保存相对路径。新配置包保留原始数值表示，导入仍由后端验证摘要。
- 受影响的 Python 回归共 750 项通过，Web 单元测试 259 项通过。真实 Chromium 跑通 11 项，包括生产首发、识别详情、分类双会话换版恢复、配置包往返、Files 分类恢复及 Automation 运行一次。TypeScript、Web 构建、Ruff、治理与空白检查通过。
- 真实 Automation 准入和 Worker 结果确认 C 共享 A 的命名、分类策略时维持 C。发布改库前受理的任务写入原库，之后受理的任务写入新库。当前主机备份、核验和恢复读回原任务快照及两次结果。
- 从 Task Base 启动生产 API 并创建旧库、文档、包和备份，候选用原入口拒绝旧输入。旧库和备份的 SHA-256 与修改时间一致。候选从恢复库重启后读到同一 Active 和识别配置 C。
- 复现脚本及运行日志在本地 Git 目录 `.git/validation-evidence/task61.2-developer/`。全回归、Wheel、Docker 四服务和独立验收由 B 在此候选上执行。

## Developer 修正交接

- 同优先级下，各配置按本地组序提供下一个启用组，跨配置按组 ID、配置 ID 仲裁；优先级、停止、得分和歧义规则不变。
- 从现有完整 JSON 发布入口导入示例，再仅交换 B/C 顺序发布新版。两版从完整流程 API 检查同一路径，均命中 C 的 `special-library`，目标仍在 `movies`。
- 本轮 109 项受影响测试通过，覆盖识别、运行时加载、Rules 完整流程、Files 分析和 Automation 运行一次。Ruff、治理和空白检查通过。修正前复现、命令和源码身份见本地 `.git/validation-evidence/task61.2-developer-cross-configuration-order/`。
- B 在新候选上复验跨配置竞争并执行 T4；本轮未跑全量回归、Wheel 或 Docker 四服务。

## Developer 回归修正交接

- Automation 设置用当前 schema 的 Active 验证三项保存和既有数据保留；配置对象断言不再要求退役对象。用 Task Base 的生产入口生成的旧库、文档、配置包和备份再次验证拒绝。
- 开发测试策略显式保留完整相对目录。Files 的冲突检查、分析摘要、落盘、任务证据使用同一目标，C 仍为 C。真实 API 重新生成的 Web 夹具只有两个分类相对路径值变化；另完成指定文件的 Prettier 格式修正。
- 362 项受影响的 Python 回归、38 项 Web 单测通过；变更文件 Ruff、Prettier、治理和空白检查通过。命令、源码身份和日志在本地 `.git/validation-evidence/task61.2-developer-regression-fix/`。
- B 在修正候选上跑全量 Python、Vitest、默认 E2E、Wheel、Docker 四服务及发布安全门禁。

## Developer 回归入口修正交接

- 命名策略编辑入口覆盖点号 ID、编码及非法路径边界；三类已退役的识别编辑入口单独验证 404。
- 从现有配置包导出入口取得当前 Active 的合法配置包，改 Webhook URL 并重算摘要后提交；验证 `422 literal_secret_rejected` 与 `webhook_url_credential`，响应不回显凭据，Active 和修订数不变。
- 三个受影响套件共 42 项通过；Ruff、治理及空白检查通过。修正前复现、验证命令和源码身份见本地 `.git/validation-evidence/task61.2-developer-current-entries/`。本轮只改回归测试，T4 由 B 完成。

## Developer 命名规则空态回归交接

- 从登录后的「整理规则 → 命名规则」验证当前说明、空清单及没有全局依赖提示。只改现有浏览器用例，产品代码不变。
- 默认 Chromium 中 `rules-readiness.spec.ts` 的 12 项全部通过；Web 构建、Prettier、治理及空白检查通过。日志、构建摘要和源码身份在本地 `.git/validation-evidence/task61.2-developer-naming-empty-state/`。剩余 T4 由 B 执行。

## B 复核 — FIX REQUIRED

- 审查范围：`27bb3062d774b5cba75171bbc5f8d32215e1b992..b3160a86377439033136d781340b306a2739a689`。
  执行时 HEAD 为 `13168bfd`，候选之后仅更新 Task 复核记录。用户批准本次独立 T4 窗口，不受测试耗时比例限制。
- **按识别配置预演中断。** 管理员脚本读取当前命名或分类策略 A，用识别配置 C 发起既有绑定预演，
  两条 API 均返回 500，拿不到预演结果。Active、持久修订和媒体未改变。用当前命名策略候选调用既有
  策略预演返回 200，原先报错的测试还在从退役的识别类型编辑读取候选。
- **回归仍断在旧表示。** 文件页删除被引用的资源库、媒体库页移除被引用的媒体库时，现行结果指向
  识别配置，不再指向旧匹配组或分类策略。真实浏览器验证了资源库的识别配置／自动化跳转和返回，
  也验证了有名称的 Storage 上媒体库引用链接打开正确的识别配置。配置工具真实下载并重新导入通过，
  单测仍要求旧规则字段和浏览器重新排版后的 JSON。测试分工标题由 B 在本记录中改回模板用语。

### Developer 修正指导

1. 在 `rules_workspace_commands.py::_bound_policy_id` 用现有新版识别配置解析，从本次预演的精确
   候选取得 C 引用的策略，不恢复旧对象或旧解析入口。更新 `test_v2_rules_workspace_previews.py` 的三个
   旧用例：从当前策略对象读取合法候选，跑已注册的策略／命名／分类预演。验证 C 使用 A 但仍是 C，
   未保存的候选只用于本次预演，来源库不变；绑定预演拒绝路径样本和不匹配的识别类型。预演不改变
   Active、不留下候选修订、不写媒体。保留 Rules 完整流程不探测 Storage 的边界。
2. 同步 `fake-server.mjs` 的库引用夹具与新版识别清单：引用实际存在的配置 ID，不再引用旧
   `movie-library` 或 `movies-policy`。修正 `library-files.spec.ts`、`medialib-config.spec.ts` 的三个
   失败场景和 `operations-inventory.python.spec.ts` 的混合引用场景。保留删除不可提交、打开正确的
   识别配置、可查自动化引用和 Back 回同一库的检查；媒体库用弹窗已有的精确引用链接核对目标。
3. 更新 `ConfigurationPage.test.tsx` 的下载场景：夹具用新版配置和原始 JSON 文本，验证下载字节不被改写
   （包含 `3600.0`），配置工具页面不展开规则对象。保留真实配置包往返用例。
4. Developer 跑 `.venv/bin/python -m unittest -v tests.test_v2_rules_workspace_previews`；
   在 `web/` 跑 `npm run test -- run src/features/configuration/ConfigurationPage.test.tsx` 和 `npm run build`。
   用默认 Playwright 配置跑上述三个库引用用例，用 `playwright.python.config.ts` 跑真实混合引用，
   用 `playwright.python.automation.config.ts` 跑真实配置包往返；交接实际结果和候选 SHA。全量由 B 执行。

### 本轮证据

- Python 2,364 项：5 项未过、7 项跳过。三项是旧预演用例，一项是已修正的分工标题；
  Files Copy 的 Worker 心跳隔离用例在全量中失败，候选和精确 Base 单跑均通过。跳过的是未配置的
  专用真实 SMB／OpenList／S3 和 Storage 耐久环境。
- Vitest 1,921 通过、1 失败（下载断言）。默认 Chromium 341 通过、4 失败（三项库引用和一项
  新增 Storage 卡的返回焦点）。焦点用例候选和精确 Base 单跑均通过；两项全量失败记录保留，B 在下一候选
  复核这两个不稳定用例，不交给 Developer 改断言。
- 生产构建、静态检查、新版 Wheel 源码外安装、Docker 四服务、重启故障和发布安全通过。原生 Rules、
  Files、Automation、设置专项 14 项通过，另有一项资源库旧引用断言失败。Base 实物拒绝、同版
  备份恢复和「运行一次」的旧任务留旧库、新任务用新库均通过。Rules 完整流程用同一 Active 在
  目标目录移除前后得出相同的 C、库和路径，零 Storage 读写。
- 使用示例的无名称 Storage 时，媒体库移除预览在精确 Base 和候选都不显示；给该 Storage 命名后，
  新版引用正常打开指定配置。该已有问题不纳入本次修正。
- 日志：`.git/validation-evidence/b3160a86377439033136d781340b306a2739a689/task61.2-b-t4/`；
  Wheel 及 Rules 默认浏览器 12 项证据在同一 SHA 下的 `task61.2-b-review/`。

**Slice 61 复点：** AC-01/05 的新版首发、五标签、设置退役和包往返已有证据；AC-02 的跨配置竞争、
仅规则完整流程、分类保存和运行时选库已复验，绑定预演仍待修正。AC-03 的其余开卡、策略卡和视觉动效，
AC-04 的六类操作反馈与核对，AC-06 的组合验收尚未完成。不启动后续 Task 或 A 终审。

## Developer 绑定预演与引用回归修正交接

- 绑定预演从本次候选解析新版识别配置。C 使用 A 的命名和分类策略，结果仍为 C；
  未保存的候选只影响本次结果，来源库、Active、持久修订和 Storage 不变。
  两条绑定预演仍拒绝路径样本及与所选配置不一致的识别身份。
- 从资源库和媒体库现有移除弹窗验证引用阻断。识别引用读回配置 A，媒体库使用弹窗里的精确链接；
  混合引用仍可查看自动化定义，浏览器返回保留库。配置工具下载与真实导出逐字节一致，保留
  `3600.0`，页面不展开规则对象；实际下载、导入及规则读回通过。
- Python 54 项、Vitest 29 项、Chromium 5 项（默认 3 项、真实 Python 2 项）通过。
  Web 构建、TypeScript、变更文件 Ruff／Prettier、治理和空白检查通过。
  命令、日志、源码差异和构建摘要位于本地 `.git/validation-evidence/task61.2-developer-bound-previews/`。
- B 复核本候选并执行全量 T4，保留对 Files Copy 心跳隔离和 Storage 卡返回焦点的复查。
  无名称 Storage 的既有媒体库移除预览问题不在本次修正范围。

## B 复核 — 本轮修正通过，待 T4

- 审查 `27bb3062d774b5cba75171bbc5f8d32215e1b992..8ff7838d0656327f859dfafdfcb32648715defcb`。
  管理员从现有 API 读取策略 A，以识别配置 C 分别预演命名和分类：两项都用 A、保留 C；重新读取原策略
  后按原值计算，Active、持久修订和 Storage 未改变。旧的路径样本和不一致身份仍被拒绝。
  完整流程检查仍只验证规则、库引用和路径推导，本次未改该入口或实际工作准入。
- 从「文件 → 删除资源库」查看识别和自动化引用并返回原库；从「媒体库 → 移除媒体库」点击引用，
  直接打开配置 A 并读回目标库，删除按钮不可提交。从「系统设置 → 配置工具」下载完整包再原样导入，
  新版规则仍可读回。
- B 本轮独立复跑：Python 72 项、Vitest 29 项、默认 Chromium 4 项、真实 Python/Chromium 2 项均通过；
  Web 生产构建与运行用产物一致，治理、空白和变更文件 Ruff 通过。
  日志在 `.git/validation-evidence/8ff7838d0656327f859dfafdfcb32648715defcb/task61.2-b-review/`。
- 上轮全量使用旧候选；本候选尚未跑全量、Wheel 和 Docker 门禁。保持 `READY FOR B REVIEW`，
  不交回 Developer。B 在独立 T4 窗口复跑并复查上轮的 Worker 心跳和 Storage 卡焦点。

## Slice 61 末尾 — 完成 Slice 62 的组合验收

等 61 的规则功能完成，B 在同一组合候选上验收 61 AC-06／62 AC-04，不重开 62.1 或 62.2。
复用 `tests/test_api_token_business_authority.py` 和 `tests/test_api_token_automation_authority.py`：
把旧 `recognitionRules` 写入场景改用现有新版分类保存入口，从规则 Web 核对发布结果。
从「系统设置 → API 令牌」吊销后，验证新的规则修改和人工续接按当前权限处理，已受理的
Files／「运行一次」保留原任务和快照，已启用的定时计划仍有真实执行结果。再用同版本
重启、备份恢复与配置包往返核对 AC-06。在同一候选上完成 B 的 T4 门禁，记录 61、62 对应的
Base..Head 和实际结果，一并交 A 终审。若发现实际集成缺口，再按工作流建对应的修正 Task。
