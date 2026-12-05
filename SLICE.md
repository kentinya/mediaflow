# Slice 63 — 普通配置保存与发布只做本地校验

```text
Slice ID: 63
Name: Local Validation for Routine Configuration Publication
Owner: A — Slice Owner / Architect / Final Reviewer
Status: PLANNED
Base SHA: d4314c7f209fa3975b76d9d9783e0b3a231ab333
Implementation Head: NOT SET
Working Branch: slice/63-local-config-publication
Development Authorization: PLANNING ONLY — USER AUTHORIZED 2026-12-06
Risk: High
Target Test Level: T4
Next Action: AWAITS USER AUTHORIZATION TO ACTIVATE
```

## 用户目标与授权

操作员用现有表单保存单项配置，服务端只做本地有效性与凭据存在性检查，然后原子生效。
远端暂时不可用、没有连通性测试结果，都不是普通保存失败的理由；本次配置所需的部署凭据未设置，仍明确拒绝。
只规划这一项。不新增测试入口，不改整理过程，也不授权实施、推送或部署。

规划从已接受的 `d4314c7f209fa3975b76d9d9783e0b3a231ab333` 创建独立分支及工作树，
工作区和 Git 可写、起始工作树干净、治理通过。不纳入 `main` 上的 Slice 61，也不纳入
`slice/62-api-token-permissions` 上的 Slice 62；不改变两者的状态、任务或集成顺序。
本分支验证只用临时数据。不自动合并；后续集成时核对受影响入口及各自已接受合同。

## 现状与目标要求

[普通配置旅程](docs/product-experience.md#configuration-lifecycle)和
[存储旅程](docs/product-experience.md#storage-management-and-root-recovery)均已提供一次保存、
实际生效反馈与回执核对。现行[配置架构](docs/architecture.md#configuration-authority-and-runtime-binding)
及[检查合同](docs/configuration.md#checked-activation)把结构校验与发布前的只读检查放在同一路径。
整理规则和存储／库的普通保存会走共享证据门槛，可能因与本次修改无关的存储不可用而失败；
MetadataPolicy 保存已有部署凭据存在性校验，单项在线测试则另查 TMDB。

[V2-CONFIG-005](docs/v2-requirements.md#target--local-validation-for-routine-configuration-publication-slice-63)
只改变普通保存及其发布所需的检查；`REQ-CONFIG-003–010/012`、`REQ-API-002` 和
`V2-CONFIG-001–004` 中未被明确替代的原子发布、引用、授权、凭据和运行时要求保留。
验收前不把本目标写成 CURRENT。

## Required Outcomes and Surfaces

1. **现有入口，一次保存。** 覆盖整理规则、存储新增／编辑／复制、资源库／媒体库的普通新增和编辑
   （含 Files 快捷添加），以及现有普通设置保存及相应 API。现有已走本地路径的入口不重写；
   此处“发布”指这些普通保存触发的发布，不是完整 JSON／配置包导入或替换。
   保留同一服务端逻辑校验字段、类型、唯一性、引用、启用与能力约束、路径安全、权限及精确 Active 基线。
   可继续用整文档本地校验；不要求替换配置模型或增量校验器。
2. **缺凭据拦保存，连通性不拦。** 对本次改动的、需要凭据的已启用 Storage，以及本次新增或改绑并投入使用的
   Storage 依赖，核对适配器已经要求的部署环境变量是否非空；保留现有 MetadataPolicy 保存时的已批准 TMDB
   凭据规则（`TMDB_ACCESS_TOKEN` 或 `TMDB_TOKEN`）。不因某个无关存储或 Provider 缺凭据而拒绝命名、
   日志等无关修改；停用的 Storage 副本仍可保存待配置。不发送凭据、不验证它是否能通过远端鉴权，
   不启动适配器探测，也不需要 Storage 根目录或目标预检、离线识别 Strategy Test 的发布证据。
   缺凭据只报告对象和可公开的环境变量名及修正动作；沿用原入口的拒绝与输入保留，不返回凭据值。
3. **原子生效不变。** 一次提交完整不可变新快照及脱敏审计，成功从真实 Active 读回；
   后续新准入使用新 Active，已受理工作继续使用原 pin。非法输入、缺本次所需凭据、越权、过期或提交失败
   保留旧 Active。丢回执只核对原请求，不重发。发布及检查不创建任务、触发计划、发送通知或写入媒体。

## 不改的范围

- 不新增测试按钮、页面、步骤或发布模式选择，不改变现有 TMDB 单项测试、存储「查看」只读检查、完整流程检查
  及其结果。普通表单改库目标只走上述本地门槛，不增设联网预检。
- 不改变独立启用／停用／移除操作的既有合同、通知的显式签名测试或自动化执行授权。
  首次初始化、完整 JSON／便携配置包验证与导入、损坏 Active 的完整替换、备份恢复不改；
  仍由对应入口按现有适用检查处理。
- 不改业务准入、整理／搬运、故障处理与恢复，不给已受理任务换快照；不改 RBAC、API 形状、持久化 schema
  或部署方式。不扩大读写路径、媒体操作能力或授权范围。

## Acceptance Criteria

- **AC-01：离线仍能保存。** 用生产 Web、真实 API 和临时 SQLite，从 Rules、Storage、两类库和系统设置的
  现有入口保存，另走相应 API。所需凭据已设置时，注入连接失败／超时的 TMDB 和远端 Storage，
  普通保存仍成功；计数证明未调用远端、Storage 探测或策略／目标预检，不依赖已做过的测试。
  保存后读回实际新快照；不启动工作、不动媒体。
- **AC-02：凭据缺失与范围。** 改动需要凭据的已启用连接或保存需要 TMDB 凭据的策略，环境变量缺失或为空时
  明确拒绝，指出缺项、保留旧 Active 和可修正输入；补齐后通过同一入口保存。覆盖新绑定的凭据缺失、
  TMDB 两个受支持变量的替代关系、无关凭据缺失不阻断，以及停用 Storage 副本。错误、响应和审计不含凭据值。
- **AC-03：完整性与连续性。** 覆盖非法字段、失效引用、越权、并发换版、提交失败和回包丢失；
  不发生半发布、陈旧覆盖或重复提交。核对发布前已受理工作的原 pin、发布后新准入的实际快照。
- **AC-04：范围外行为不退化。** 现有单项测试和只读诊断仍可发现对应故障；专门的启停移除、
  初始化、完整导入和替换仍保留原检查，真实整理仍在原入口处理运行故障。不改变页面入口与操作顺序。

## Final validation

B 按 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)执行完整回归，
独立核对离线、缺凭据、权限、并发和运行时采用，保留准确 Base..Head 和实际证据。
远端故障使用可控替身或本地服务，不接触生产服务或用户媒体。

## Closure Packet and A Final Review

待授权激活、实施及 B 验收后填写。当前没有实施 Task 或验收结论。
