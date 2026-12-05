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
