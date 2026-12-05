# Slice 63 — 配置保存、启停与移除只做本地校验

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

操作员用现有入口保存、启用、停用或移除配置对象，服务端只做本地校验，然后原子生效。
远端不可用或没有连通性测试结果不阻断操作；保存和启用仍检查本次所需的部署凭据，停用和移除不要求
先补齐被停用或移除对象的凭据。只规划这一项。不新增测试入口，不改整理过程，也不授权实施、推送或部署。

规划从已接受的 `d4314c7f209fa3975b76d9d9783e0b3a231ab333` 创建独立分支及工作树，
工作区和 Git 可写、起始工作树干净、治理通过。不纳入 `main` 上的 Slice 61，也不纳入
`slice/62-api-token-permissions` 上的 Slice 62；不改变两者的状态、任务或集成顺序。
本分支验证只用临时数据。不自动合并；后续集成时核对受影响入口及各自已接受合同。

## 现状与目标要求

[普通配置旅程](docs/product-experience.md#configuration-lifecycle)和
[存储旅程](docs/product-experience.md#storage-management-and-root-recovery)均已提供一次保存、
实际生效反馈与回执核对。现行[配置架构](docs/architecture.md#configuration-authority-and-runtime-binding)
及[检查合同](docs/configuration.md#checked-activation)把结构校验与发布前的只读检查放在同一路径。
整理规则和存储／库的普通保存及适用的启停、移除会走共享证据门槛，可能因无关存储不可用而失败；
MetadataPolicy 保存已有部署凭据存在性校验，单项在线测试则另查 TMDB。

[V2-CONFIG-005](docs/v2-requirements.md#target--local-validation-for-routine-configuration-publication-slice-63)
只改变配置保存、启停和移除及其发布所需的检查；`REQ-CONFIG-003–010/012`、`REQ-API-002` 和
`V2-CONFIG-001–004` 中未被明确替代的原子发布、引用、授权、凭据和运行时要求保留。
验收前不把本目标写成 CURRENT。

## Required Outcomes and Surfaces

1. **现有入口，一次提交。** 覆盖整理规则、存储、资源库／媒体库的现有配置保存、启用、停用和移除入口
   （包括适用的新增／编辑／复制及 Files 快捷添加），以及普通设置保存和相应 API。不新增原来不支持的动作，
   不重写已有的本地路径。此处“发布”指这些配置命令触发的发布，不是完整 JSON／配置包导入或替换。
   保留字段、类型、唯一性、引用、启用与能力约束、路径安全、权限及精确 Active 基线的服务端校验。
   停用和移除仍分别按现有规则处理引用阻断；例如启用中的库引用阻止停用其存储，任何库引用都阻止移除其存储。
   可继续用整文档本地校验；不要求替换配置模型或增量校验器。
2. **保存和启用查凭据；停用、移除无需补凭据。** 保存时核对本次改动的已启用 Storage、
   本次新增或改绑并投入使用的 Storage 依赖所需部署环境变量是否非空；保留 MetadataPolicy 保存的已批准
   TMDB 凭据规则（`TMDB_ACCESS_TOKEN` 或 `TMDB_TOKEN`）。启用核对对象及本次启用所需的 Storage／Provider
   凭据。停用、移除不因被停用／移除的对象或无关依赖缺凭据而拒绝；停用的 Storage 副本仍可保存待配置。
   不发起远端鉴权、不探测 Storage，不需要根目录或目标预检、离线识别 Strategy Test 的发布证据。
   缺凭据只报告对象和可公开的环境变量名及修正动作；沿用原入口的拒绝反馈，不返回凭据值。
3. **原子生效不变。** 一次提交完整不可变新快照及脱敏审计，成功从真实 Active 读回；
   后续新准入使用新 Active，已受理工作继续使用原 pin。非法输入、缺本次所需凭据、越权、过期或提交失败
   保留旧 Active。丢回执只核对原请求，不重发。发布及检查不创建任务、触发计划、发送通知或写入媒体。

## 不改的范围

- 不新增测试按钮、页面、步骤或发布模式选择，不改变现有 TMDB 单项测试、存储「查看」只读检查、完整流程检查
  及其结果。普通表单改库目标只走上述本地门槛，不增设联网预检。
- 不改配置命令的确认、回读、回执与恢复交互，不变更通知的显式签名测试或自动化执行授权。
  首次初始化、完整 JSON／便携配置包验证与导入、损坏 Active 的完整替换、备份恢复不改；
  仍由对应入口按现有适用检查处理。
- 不改业务准入、整理／搬运、故障处理与恢复，不给已受理任务换快照；不改 RBAC、API 形状、持久化 schema
  或部署方式。不扩大读写路径、媒体操作能力或授权范围。

## Acceptance Criteria

- **AC-01：离线仍可保存和管理。** 用生产 Web、真实 API 和临时 SQLite，从 Rules、Storage、两类库和
  系统设置的现有入口保存，覆盖适用的启用、停用和移除及相应 API。所需凭据已设置时，注入 TMDB 和远端
  Storage 连接失败／超时，合法命令仍成功；计数证明零远端访问、零 Storage 探测、零策略／目标预检，
  不依赖先做测试。读回实际新快照；不启动工作、不动媒体。
- **AC-02：凭据缺失与范围。** 保存或启用所需凭据缺失或为空时明确拒绝，指出缺项并保留旧 Active；
  普通保存保留可修正输入；补齐后原入口可用。覆盖新绑定、TMDB 两个受支持变量、停用副本和无关凭据。
  用同一缺凭据对象验证允许的停用及移除成功；有阻断引用的仍明确拒绝并列出相关对象。
  错误、响应和审计不含凭据值。
- **AC-03：完整性与连续性。** 覆盖非法字段、失效引用、越权、并发换版、提交失败和回包丢失；
  不发生半发布、陈旧覆盖或重复提交。核对发布前已受理工作的原 pin、发布后新准入的实际快照。
- **AC-04：范围外行为不退化。** 现有单项测试和只读诊断仍可发现对应故障；初始化、完整导入和替换仍保留
  原检查，真实整理仍在原入口处理运行故障。不改变页面入口与操作顺序。

## Final validation

B 按 [T4 门禁](docs/development-workflow.md#shared-full-regression-commands)执行完整回归，
独立核对离线、缺凭据、权限、并发和运行时采用，保留准确 Base..Head 和实际证据。
远端故障使用可控替身或本地服务，不接触生产服务或用户媒体。

## Closure Packet and A Final Review

待授权激活、实施及 B 验收后填写。当前没有实施 Task 或验收结论。
