# Slice 62 — 单一管理员与两档 API 令牌

```text
Slice ID: 62
Name: Single Web Administrator and Two API Token Scopes
Owner: A — Slice Owner / Architect / Final Reviewer
Status: ACTIVE
Base SHA: d4314c7f209fa3975b76d9d9783e0b3a231ab333
Implementation Head: NOT SET
Working Branch: slice/62-api-token-permissions
Development Authorization: USER AUTHORIZED 2026-12-05 — ISOLATED PARALLEL DEVELOPMENT
Risk: High
Target Test Level: T4
Next Action: B PLANS FIRST TASK
```

## 用户目标与授权

Web 保留实例唯一的管理员。脚本在「系统设置 → API 令牌」只选「只读」或「管理员」，
不再选「只读与整理分析」或配置单项权限。监控脚本保持最小权限；获得明确授权的脚本
可通过现有业务 API 做管理操作，包括自动化。

用户明确授权从已接受的基线另开分支与独立工作树并行开发。Slice 61 在 `main`
继续，不冻结、不替换其 Task 或合同。新工作树从上述 Base 开始，干净、可写，治理通过。
本分支只用隔离的临时数据和测试产物；不读取或修改主线工作树的运行数据。主线集成在
Slice 61 验收之后按用户授权串行进行。并行授权不含推送、部署或跨版本数据迁移。

[目标要求 V2-AUTH-010/011](docs/v2-requirements.md#target--two-api-token-scopes-slice-62)
扩展 [V2-AUTH-003–005/007–009](docs/v2-requirements.md#current--single-web-administrator-and-scoped-api-tokens-slice57-pass--closed)
和 [V2-AUTO-010/011](docs/v2-requirements.md#slice46-authorized-amendments--current)；
`REQ-API-002`、`REQ-SAFE-003–009` 及动作级授权、显式效果意图继续适用。
现行[账号旅程](docs/product-experience.md#current--single-web-administrator-and-scoped-api-tokens-slice57-pass--closed)
和[自动化旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)
除下述权限行为外不改。Base 已有唯一管理员，现有脚本令牌只提供 `READ` 或
`READ` + `SUBMIT_DRY_RUN`；自动化的实时权限复查只识别部署账号。

## Required Outcomes and Surfaces

1. **一个账号，两档令牌。** 首次设置、登录、改密、退出及主机找回沿用现有 Web 旅程。
   在「系统设置 → API 令牌」选择「只读」(`read_only`，默认) 或「管理员」(`admin`)。
   选管理员时简短说明能改配置、执行文件操作和授权自动化。列表按实际档位显示，不罗列
   内部权限；名称、有效期（默认 90 天）、明文仅在签发时显示、状态及单独吊销保持。
   明确失败可修正；签发或吊销未获确认先重读列表，不自动重发。拿不到明文则先确认并
   吊销原令牌再签发替代令牌。
2. **共享业务能力，不共享凭证管理。** 只读沿用 `READ`，不能提交 DryRun、修改配置、
   调用安全审计查询、改变任务或媒体；按业务动作检查，不按 HTTP 方法推断权限。
   管理员令牌可使用现有管理类业务 API，和 Web 走同一校验、发布、精确确认、执行和
   恢复路径。它不是 Web 会话，不能列出、签发或吊销令牌，不能替代账号凭证或主机授权。
   不删除内部权限检查，也不增加跳过确认的脚本专用接口。业务 API 明确提供的 Bearer
   即为认证凭证；失效返回 401，不回退到 Cookie；档位不足返回 403。
3. **自动化确认、执行与撤销闭环。** 管理员令牌可发起现有「运行一次」及 checked Enabled
   发布。API、Scheduler 和 Worker 在现有准入与执行检查处识别真实令牌身份、有效期、吊销
   及签发账号状态；只读或失效令牌不能授予执行权限。禁用计划仍可显式运行一次，不推进
   定时计划。令牌授权的计划在该令牌过期或吊销后不再受理到期工作；依赖该令牌的自动化
   工作在下次执行权限检查处不再发起后续文件操作，不承诺中断已开始的 Storage 调用。
   自动化现有列表／执行记录应区分「已启用」和「因授权失效不能运行」，从原计划明确
   重新授权（可使用现有停用后重新启用链路），不静默把授权转给签发账号或替代令牌。
   Web 管理员及其他有效令牌授权的独立计划照常运行。保留已受理工作的原快照、已完成及
   不确定效果；复读、重启、轮换和重新授权不重放原效果。审计区分账号和实际令牌，
   记录授权、撤销和业务结果，不含明文。
4. **新部署与同版本继续使用。** 只支持新建库、该版本生成的库和合法备份；同版本
   重启、离线备份恢复及通用配置包往返保留。旧版本库不转换、重置或就地试写；提示用新
   数据目录。旧 `read_and_analysis` 不再接受签发，不作为管理员别名；任何旧令牌都不得
   自动提权。便携配置包不包含账号、会话或令牌。

## Acceptance Criteria

- **AC-01：账号与签发。** 从临时空库用主机设置码创建唯一管理员并登录，到 API 令牌页
  签发两档；核对默认、权限说明、一次性明文、真实列表及吊销。覆盖无效输入、旧 scope、
  过期／吊销、重启、签发／吊销丢回包，以及桌面和窄屏；不重复写入或回显凭证。
- **AC-02：业务权限矩阵。** 真实 Bearer 验证只读浏览／查任务，拒绝分析提交、规则发布、
  执行、取消及安全审计读。管理员能实际提交分析、经原有校验发布配置、经原有确认
  执行允许的文件操作并读回持久结果；缺确认、越范围、陈旧发布或缺策略许可仍被拒绝，
  Active、任务和 Storage 无非法效果。验证两档均不能管理令牌或获得账号会话权限，
  显式无效 Bearer 不回退，审计按令牌标识脱敏。
- **AC-03：自动化真实消费。** 用独立 Scheduler、Worker 和临时媒体验证管理员令牌
  发布、定时受理和「运行一次」端到端。分别制造到期前与执行期间的过期／吊销，
  验证停止、可见原因、合法重新授权、不重放已完成或不确定效果；Web 授权计划、
  其他有效令牌及原 pin 不被改变。重启后结论一致。
- **AC-04：边界与集成。** 新版本备份恢复后验证已签发令牌、状态、权限、计划、
  Active 及审计仍真实；拒绝不支持的库且原文件不变。集成候选重验只读令牌不能改规则、
  管理员令牌可在新版规则工作区合同下发布、已受理任务仍消费原 pin。不得引入旧规则兼容。

B 在精确候选上跑 [T4 适用门禁](docs/development-workflow.md#shared-full-regression-commands)
与上述真实 Web／API／SQLite／Scheduler／Worker 旅程，提交 Base..Head 证据。并行分支的结果
不替代集成候选的适用回归；A 终审前不关闭。

## 非目标

不增加账号、改造登录、清理内部权限枚举／数据库角色字段、删减动作级校验或创建
新的授权管理页面。不改变规则模型、整理路径、配置发布原子性、任务状态、文件确认或
自动化范围语义。不建设旧部署迁移，不把当前 Slice 61 的实现纳入本 Slice。
