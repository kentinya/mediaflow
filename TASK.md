# Task 62.1 — 两档 API 令牌签发与业务授权

用户已授权激活；由 A 代 B 规划首个 Task，实施候选仍由 B 独立复核。
范围依据已提交的 [Slice 62](SLICE.md)（`be4f4f2e`）
RO-1、RO-2、RO-4 及 AC-01、AC-02、AC-04 的对应部分为准。

```text
Task ID: 62.1
Task Type: SLICE
Parent Slice: 62
Status: READY FOR B REVIEW
Task Base: be4f4f2e560d522b244338fad6cbc959658ace3b
Difficulty: High
Test Level: T4
Planner / Reviewer: A FOR B (PLANNING ONLY) / B
```

## 目标

管理员保持原登录方式。在「系统设置 → API 令牌」为监控脚本签发默认的「只读」令牌，
为管理脚本显式选择「管理员」。复制明文一次后，脚本使用现有业务 API。管理员从原列表
核对真实档位、有效期和状态并单独吊销。签发或吊销被拒绝时显示原因和下一步；回包不明
时重读列表，不自动重发。无法找回明文就核对并吊销旧记录，再签发替代令牌。这个检查点
在独立分支验收，不单独发布。

## 开发步骤

1. 在 `domain/api_tokens.py` 和 `application/api_tokens.py` 收敛签发规则：
   `read_only`（默认）和 `admin` 是仅有的两档，拒绝 `read_and_analysis`、未知档位及
   请求指定权限明细。只读沿用 `READ`；管理员复用现有的业务权限集合，在自动化入口
   保留下面的限制。权限由后端在签发时确定，延续令牌独立 ID、权限存储、哈希和生命周期；
   不把令牌解析成签发账号，不改变账号角色字段或登录响应。
2. 打通真实 Bearer 的普通业务请求：沿用 `service_api.py` 及应用层动作权限，覆盖读、
   分析、规则发布、取消、文件执行和安全审计。不按 HTTP 方法放行，不改变显式确认、
   库范围、策略、Active 校验和任务 pin。令牌管理仍要求真实管理员会话；Bearer 不替代
   登录、会话或改密，业务路由上显式 Bearer 优先、失效不回退。审计用令牌 ID，签发和
   吊销用账号 ID，均不记录明文。对依赖运行时重新校验身份的「运行一次」和 checked
   Enabled 发布（含通用配置发布／导入等入口）继续拒绝令牌授予执行权限；验证不会
   写入可执行意图或受理任务，不能用签发账号作回退。不影响保留既有计划授权的无关发布。
3. 在 `ApiTokensPanel.tsx` 和 `api-tokens-api.ts` 对齐两档，名称、90 天默认值、
   一次展示、列表和吊销布局沿用。列表只显示真实档位，不显示内部权限明细；已有
   API 权限投影可保留，不新增逐项配置。管理员选项只简短说明本候选实际开放的能力，
   不在此检查点承诺令牌可触发自动化。沿用会话续接和未知结果读回，保留正常失败时的
   可纠正输入。
4. 复用 SQLite 现有版本与创建标记预检建立发布边界，不加迁移或重置。此前版本的运行库、
   仅配置库及其备份不能当新版本库使用；旧库拒绝发生在首次写入前。验证候选新库重启及
   离线备份恢复后，两档权限、有效／已吊销状态、审计和真实 Active 仍一致。通用配置包
   仍可往返，不携带账号、会话或令牌；不改变整理规则文档格式。

## 验收

- [ ] 空库首次建唯一管理员后，从真实桌面及 390px Web 签发两档。默认只读／90 天，管理员
  权限有简短说明，列表回读档位准确。非法输入不建记录；过期和吊销后不可使用。明确拒绝
  可修正；模拟已提交但丢回复，列表核对原记录，签发和吊销均无重复提交。明文仅见于
  成功签发响应，不出现在列表、浏览器持久存储、审计、日志和配置包。
- [ ] 使用同一临时实例的两枚真实令牌：只读能浏览库、查任务，分析提交、发布、取消、
  文件命令及安全审计读均拒绝，Active、任务和 Storage 无业务变更（允许凭证最后使用时间
  和审计更新）。管理员能成功提交分析（零媒体变更）、实际发布一条规则并从 Active
  读回、经现有明确确认执行一次范围内文件操作并读回耐久结果；缺确认、越界、旧 Active
  或缺覆盖／删除许可仍拒绝，不执行或重放。
- [ ] 两档 Bearer 都不能列出、签发或吊销令牌，也不能作为账号会话改密码。
  业务请求同时带有效 Cookie 时，显式无效／已吊销 Bearer 仍是 401，只读 Bearer
  也不能借 Cookie 取得管理员权限。期满或吊销一枚不影响另一个令牌和 Web 会话。
  令牌发起「运行一次」与新增或改变定时执行授权均不能产生执行意图或 Task；Web 原有
  授权路径不受影响。
- [ ] 旧库和旧备份的拒绝保留源文件与目标原状，并指向新数据目录。同版本库重开与
  非覆盖恢复都能用原令牌访问各自许可的数据；已吊销令牌不恢复。配置包往返不重新
  签发凭证；普通配置发布后原有工作的 pin 不变。

### Developer — affected tests

按[测试分工](docs/development-workflow.md#6-test-levels)执行：

- 仓库根：`.venv/bin/python -m unittest tests.test_web_account_auth tests.test_api_security tests.test_api_token_business_authority`。
  新增最后一组，以既有真实应用夹具、临时 SQLite／Local 媒体和实际签发的 Bearer 验证
  业务权限矩阵及确认、越界、陈旧拒绝；不能用「没有返回 403」代替允许操作的成功证据。
- 仓库根：`.venv/bin/python -m unittest tests.test_container_deployment tests.test_sqlite_backup tests.test_sqlite_restore tests.test_configuration_package_exchange`。
  覆盖 Base 标记的真实旧版夹具拒绝、当前版本令牌同库重开及从备份恢复、包与凭证隔离。
- `web/`：`npm run test -- run src/features/configuration/ConfigurationPage.test.tsx src/shared/api/auth-api.test.ts`；
  `npm run typecheck`、`npm run build`；
  `npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts -g 'token|issuance|log retention' --output=test-results/slice62-task1-settings`。
  复用真实 Settings 用例覆盖两档、窄屏、丢签发／吊销回复及认证后返回；补齐缺失断言。
  浏览器服务、数据目录和产物只属于本工作树；固定端口被占用时错峰运行，不复用他人的服务。
- 跑变更 Python／Web 文件的格式和静态检查、`python3 scripts/check_governance.py`、`git diff --check`。

### B — acceptance and full regression

独立从空库签发，复验双档 Bearer 的业务效果、原请求读回、跨身份拒绝与备份恢复。
用实际进程和生产构建核对 Web 账号旅程、桌面和窄屏令牌卡及丢响应后的原记录。
用 Base 候选生成的旧库验证读预检拒绝、源文件摘要未变；候选运行
[T4 全量门禁](docs/development-workflow.md#shared-full-regression-commands)，记录精确候选、
检查结果和无秘密的证据。由 B 独立复核。

## 非目标

令牌发布 checked Enabled 后的 Scheduler／Worker 活校验、令牌运行一次的完整链路、
过期／吊销后的自动化停止、可见状态和显式重新授权，以及 Slice 61 集成验收均留在父 Slice。
不改规则模型、自动化页面布局、账号体系或主线工作树。

## B 复核 — FIX REQUIRED

```text
Reviewed: be4f4f2e560d522b244338fad6cbc959658ace3b..6e3f5d174eb8656069102838bbaf7f49c5cc93c3
Decision: FIX REQUIRED
Slice Required Outcomes / Surfaces all satisfied: NO
Next: SAME TASK FIX LOOP
```

### 阻塞项与开发指导

1. **连续签发时，新表单默认成了管理员。** 在 API 令牌页签发管理员令牌并点击「我已保存」，
   接着只填名称给监控脚本签发，第二枚仍是管理员，实际能读取安全审计。确认签发成功后，
   在原表单把下一次签发恢复为「只读／90 天」；本次被拒绝时保留输入，回包不明仍先读列表。
   浏览器验收：先改用管理员和自定义有效期签发，再在同页只填新名称签发。核对第二枚是只读、
   有效期 90 天，能读任务、不能读安全审计。管理员仍可按原方式主动选择，无需新增确认。
2. **名称被拒绝后，页面没有指出该改哪一项。** 从脚本清单粘贴名称，若其中带制表符，
   后端不创建令牌；页面却只提示检查名称、权限和有效期。在 `ApiTokensPanel.tsx` 输入时
   校验名称和有效期，错误出现时立即在对应字段旁说明怎么改，保留用户输入。例如名称包含
   制表符时提示「令牌名称不能包含制表符，请重新输入」。名称未填或任一字段无效时，
   「签发令牌」按钮置灰、不可点击，按 Enter 也不提交；初次打开空表单不显示错误。
   修正后提示消失，字段都有效时按钮恢复可用。保留后端校验，不显示后端异常原文。
   复用空库首设用例：断言未填写名称时按钮禁用，粘贴带制表符的名称、填写超出范围的
   有效期时分别出现对应提示、没有签发请求；修正两项后点击签发，列表只新增一枚。

本轮 Developer 在 `web/` 运行：

- `npm run test:e2e -- web-account-auth.python.spec.ts -g 'empty instance completes first-administrator' --output=test-results/slice62-task1-fix-account`：
  覆盖两项返工；先 `npm run build`，再以更新后的生产构建运行。
- `npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts -g 'token|issuance' --output=test-results/slice62-task1-fix-settings`：
  复验窄屏、丢回包读回和同会话吊销。另跑 `npm run typecheck`、变更文件的格式检查和 `git diff --check`。
  B 对修正候选负责完整 T4 门禁。

### 已核对的交付

- 独立 Python 定向用例 35 项、真实浏览器 Settings 5 项及首次设置 1 项通过。
  两档的业务权限、明确确认后文件结果、令牌不能管理凭证、失效 Bearer 不回退和丢回包读回已核对。
- 使用 Slice Base 生成的运行库（含旧分析令牌）、仅配置库和两类离线备份：四服务及恢复均拒绝，
  源摘要不变，恢复未建目标库。同版本重开、恢复和配置包隔离的定向用例通过。安装 wheel 与 Docker
  四服务发布检查通过；Docker 首次因本机临时目录未共享失败，换共享目录后通过。
- 两项浏览器阻塞已独立复现；本候选的 Python／Web 全量运行已停止，未作通过结论。
  日志与无明文截图位于本工作树 Git 目录的 `validation-evidence/6e3f5d17/task62-1-b/`。
- RO-1 的两档 Web 签发须先修复上面两项。RO-2 的普通业务权限边界已核对。
  RO-3 的令牌自动化执行、失效停止和重新授权尚未交付。RO-4 已核对隔离候选的数据边界，
  Slice 61 集成候选仍待验证。当前不创建新 Task，不提交 A 终审。

## B 修正候选复核 — 两项通过，全量门禁待完成

复核范围：`be4f4f2e560d522b244338fad6cbc959658ace3b..646324799d5ca93a544cc6d766eb22bdc7448656`。
从空库创建管理员后实测：名称和有效期填错时字段旁立即提示，置灰的签发按钮和 Enter 均不提交；
改正后签发一枚管理员令牌。下一次只填监控脚本名称，签发的是「只读／90 天」，
能读任务、不能读安全审计。桌面和 390px 均核对。

真实浏览器定向 7 项、静态检查、生产构建、安装 Wheel 和 Docker 发布检查通过；
旧库拒绝沿用后端输入未变的前轮证据。全量 Playwright 执行至 220/346 项后退出（143）。
全量 Vitest 中 OpenList 复制丢回包、原存储消失后核对副本的用例失败，单独运行通过；
Python 和 Vitest 的全量结果以日志为准。证据位于本工作树 Git 目录
`validation-evidence/64632479/task62-1-b/`。Task 保持 READY FOR B REVIEW，
B 继续完成全量验证；不追加产品返工或开启下一 Task。

## B 全量复核 — FIX REQUIRED

复核范围：`be4f4f2e560d522b244338fad6cbc959658ace3b..646324799d5ca93a544cc6d766eb22bdc7448656`；
`95778ccc` 仅记录复核，不改变运行输入。前两项 Web 返工已通过。

**阻塞：三项配置恢复与原快照用例没有发出真实 Web 会话请求。** 例如管理员登录后打开配置、
替换无法使用的配置，再由 Worker 处理先前受理的任务。用例本应以登录 Cookie 完成这一旅程，
但共享夹具还发送了空的 Authorization，候选按显式凭证规则返回 401，三个用例分别在首次
读取或发布时停住，未验到恢复和原快照。B 实测三项在 Task Base 通过、在候选失败；
在候选只临时删除夹具自动添加的空请求头，三项全部通过，仓库代码未改。

**开发指导：** 只改 `tests/test_configuration_snapshot.py` 的共享 `request`。
会话请求只带 Cookie 和原有同源来源；Bearer 请求仍带 Authorization；
无凭证不自动补空头，调用者显式提供的测试请求头保持原样。保留三个用例现有的发布、恢复、
Worker 效果和原快照断言。不要改产品认证：显式无效 Bearer 仍不能回退到 Cookie。

Developer 运行 `.venv/bin/python -m unittest tests.test_configuration_snapshot tests.test_web_account_auth tests.test_api_token_business_authority`，
并检查变更文件和 `git diff --check`。B 对新候选完成 T4。

本轮 Python 全量 2,407 项，失败 3、跳过 7；Vitest 1,932 项通过，OpenList 副本核对 1 项
全量失败、单独通过，由 B 继续核对；浏览器续跑 81 项通过，确认 Python 阻塞后停跑。
日志仍在 `validation-evidence/64632479/task62-1-b/`。下一步留在 62.1，不新建 Task。
