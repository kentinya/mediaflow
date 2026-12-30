# MediaFlow Requirements

本文档定义冻结的 V1 产品范围和稳定的 `REQ-*` / `UX-*` 需求。需求按功能组织，表格中的验收含义是各 ID 的规范解释。

- V1 需求和范围见本文件。
- V2 当前扩展和替代规则见 [V2 Requirements](v2-requirements.md)。V2 只覆盖明确列出的 V1 含义，其余 V1 约束继续有效。
- 完整用户旅程见 [Product Experience](product-experience.md)，当前架构见 [Architecture](architecture.md)。
- 当前开发范围见 [TASK.md](../TASK.md)。

## 范围词汇

- **REQUIRED** 表示 V1 产品或其工程实现必须满足。
- **OPTIONAL** 表示 V1 允许提供，但部署或媒体项不必启用。
- **OUT OF V1** 表示明确留给后续产品阶段。

“可配置”通常表示配置能力本身是 REQUIRED。例如用户可以关闭 Hash 模式，但可选择的重复检测策略仍是 REQUIRED。实现状态不改变需求范围。

## V2 边界

V1 基线保持冻结。经明确授权的 V2 变更只替代其列出的 V1 解释，不削弱其他产品、安全、权限、数据完整性和稳定 ID 要求。V2 的当前行为和原子性、权限、精确操作、不可变 pin 与未知效果不重放契约集中记录在 [V2 Requirements](v2-requirements.md)。当前页面旅程见 [Product Experience](product-experience.md)。

V2 已取代部分旧 V1 表面和生命周期，包括 Dashboard、FileIndex、独立 Scan/Preview、通用 CLI、旧 API 路径、配置草稿流程及部分任务恢复入口。对应的 V1 ID 仍保留其冻结基线含义，当前 V2 解释以 V2 Requirements 为准。不得从 V1 基线推导出已退役入口、兼容层或未获授权的迁移义务。

## V1 范围决策

- V1 使用 TMDB 作为当前 Provider，同时保留 `MetadataProvider` 抽象。其他生产 Provider 和 Provider 切换属于 V1.x 或后续范围，`REQ-META-011` 为 OUT OF V1。
- V1 采用部署环境管理的 API principal Bearer token 和既有 RBAC 边界。内置用户/会话数据库、OIDC 和反向代理身份集成属于后续范围。
- 已有签名 HTTPS Webhook Outbox 的管理和安全恢复属于 V1。邮件、聊天和媒体服务器刷新集成属于后续范围。
- V1 secret 边界采用环境变量引用和部署侧注入。完整 Secret Store 集成属于后续范围。

## 需求覆盖索引

| 功能 | 稳定 ID | V1 范围 |
|---|---|---|
| 通用和操作体验 | `REQ-GEN-*`, `UX-*` | 完整 Web 旅程、可解释反馈与恢复 |
| Storage | `REQ-STO-*` | Local、SMB、OpenList、S3/R2；允许扩展适配器 |
| 媒体库 | `REQ-LIB-*` | ResourceLibrary 和 MediaLibrary 配置 |
| 扫描和索引 | `REQ-SCAN-*` | 有界发现、过滤、稳定性检测和增量扫描 |
| 解析 | `REQ-PARSE-*` | 基于本地路径、文件名、目录、扩展名和 NFO，不检查媒体流 |
| 识别 | `REQ-REC-*` | RecognitionType 与下游策略解耦 |
| 元数据 | `REQ-META-*` | TMDB Provider；纠正属于 V1，切换不属于 V1 |
| 命名和分类 | `REQ-NAME-*`, `REQ-CLASS-*` | 可复用纯策略，安全生成目标路径 |
| 规划和整理 | `REQ-ORG-*`, `REQ-ATT-*` | 零变更规划、明确授权执行和现有 sidecar 整理 |
| Task、自动化和恢复 | `REQ-TASK-*`, `REQ-SCHED-*`, `REQ-RECOVERY-*` | 持久工作、逐项结果和受限计划执行 |
| 日志和结果 | `REQ-LOG-*`, `REQ-RESULT-*` | 持久、脱敏、可导出的逐项证据 |
| 配置 | `REQ-CONFIG-*` | 托管配置、校验、审计和运行时绑定 |
| 部署 | `REQ-DEPLOY-*` | Docker Compose 生产运行和持久状态 |
| Web、API 和安全 | `REQ-WEB-*`, `REQ-API-*`, `REQ-SAFE-*` | 共享应用行为、权限和安全边界 |
| 通知 | `REQ-NOTIFY-*` | 现有签名 Webhook 管理和安全恢复 |

## 通用产品需求


| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-GEN-001 | REQUIRED | MediaFlow shall support the end-to-end chain from Storage and library configuration through scan, parse, recognition, metadata, naming, classification, plan, preview, execution, result and log. | A user can complete the promised chain without replacing a required stage with an internal-only shortcut. |
| REQ-GEN-002 | REQUIRED | Storage, libraries, scanning, parsing, recognition, metadata, naming, classification, organization, tasks and logging remain decoupled domain boundaries. | Reusing or replacing one policy/provider does not merge identities or move another stage's responsibility. |
| REQ-GEN-003 | REQUIRED | Recognition identity, media identity, name, destination and transfer operation are independent decisions. | Each decision and its owning policy are independently visible and testable. |
| REQ-GEN-004 | REQUIRED | Failure must not create unknown data loss; safety takes precedence over convenience or automatic continuation. | Uncertain or destructive outcomes stop safely and expose known effects and a recovery action. |

## Operator experience requirements

These IDs define cross-functional experience constraints. The affected end-to-end journeys are explained in Product Experience.

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| UX-001 | REQUIRED | Every operator-facing capability covers goal, entry, visible state, action, success, failure and recovery. | Domain, persistence, API or CLI alone cannot satisfy a Web-facing user requirement. |
| UX-002 | REQUIRED | Failure identifies the affected object/item and stage, durable state, known side effects, retry safety and the next recovery action. | Raw exceptions or a generic Retry control are insufficient. |
| UX-003 | REQUIRED | Batch items retain independent state, result and recovery; one item cannot hide or rewrite another. | Successful siblings are not replayed and every failed/partial item remains diagnosable. |
| UX-004 | REQUIRED | Active configuration is the immutable snapshot actually consumed by runtime. | Draft, validated and active state cannot be confused or silently diverge. |
| UX-005 | REQUIRED | Automated recognition, identity, naming, classification, destination, conflict and execution decisions expose bounded, secret-free explanations. | The user sees why a result occurred, not only the final value. |
| UX-006 | REQUIRED | Any possible media mutation has an equivalent Preview/DryRun capability and requires explicit execution authority that is separate from Preview. | Preview performs zero mutation and cannot itself grant authority. Manual work uses a one-shot decision; scheduled work may use a previously granted valid, explicit, scoped and revocable Automation Task Definition authority without another per-run Preview or Execute click. |
| UX-007 | REQUIRED | Web and API use the same application behavior, permissions, validation, state, audit and safety rules. | A CLI-only or independently reimplemented API journey does not complete a Web management requirement. |
| UX-008 | REQUIRED | Configuration lifecycle state, version/digest, validation evidence and activation identity are visible without exposing secrets. | The operator can distinguish editable, tested and runtime-consumed configuration. |
| UX-009 | REQUIRED | Activation is an explicit backend authority boundary, atomic and fail-closed; a page-local Save may bundle the lifecycle steps without exposing separate activation controls. Failure preserves the previous Active snapshot and a correctable candidate. | No partial activation or fallback to an untrusted competing authority is permitted, and ordinary page-local creation does not require internal lifecycle orchestration. |
| UX-010 | REQUIRED | Long-running work is pinned to the immutable configuration selected at its creation boundary. | Later activation cannot silently change queued or in-flight work. |

## Storage requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-STO-001 | REQUIRED | V1 supports Local, SMB, OpenList, Cloudflare R2 and S3-compatible Storage through one abstraction. | Each required adapter can be configured and used without business-code backend branches. |
| REQ-STO-002 | REQUIRED | All list, stat, read and mutation operations pass through Storage ports; business code does not call filesystem, SMB, OpenList or object APIs directly. | Adapter substitution does not change domain or application behavior. |
| REQ-STO-003 | REQUIRED | Storage declares supported rename, move, copy, delete, hard-link and soft-link capabilities, and planning checks them before execution. | Unsupported operations fail explicitly unless an explicit policy authorizes a fallback. |
| REQ-STO-004 | REQUIRED | Storage configuration supports identity, name, type, enable/read-only state, root, timeout and concurrency plus create, edit, delete, copy, enable, disable and safe connection/read/write tests. | The Web journey can manage and test a Storage without editing files or database rows. Storage has no notes field or notes search. |
| REQ-STO-005 | REQUIRED | Provider-specific settings and credentials are validated without disclosing secret values. | Invalid paths/endpoints/auth fail clearly; credentials remain encrypted or referenced from an approved secret source. |
| REQ-STO-006 | REQUIRED | Domain plans identify locations by Storage ID plus Storage-relative path; host mount paths never become a remote logical path. | The same plan remains portable across adapter implementations and cannot escape an adapter root. |
| REQ-STO-007 | REQUIRED | The Storage architecture permits additional adapters without changing business policy interfaces. | Additional provider implementations are not V1 deliverables, but the extension boundary is present. |

## Library, scanning and index requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-LIB-001 | REQUIRED | ResourceLibrary binds a Storage and source path with enable state, scan mode/depth, include/exclude rules, stability policy and default recognition rules. | Discovery scope is explicit and does not contain naming, classification or mutation behavior. |
| REQ-LIB-002 | REQUIRED | MediaLibrary binds a destination Storage and root path, with enable state and directory-creation policy. | Classification selects a configured destination; it does not invent a Storage or arbitrary root. |
| REQ-LIB-003 | REQUIRED | ResourceLibrary and MediaLibrary configuration is available through the final Web management journey and shares API validation/reference rules. | Users can configure both sides of the workflow without internal configuration knowledge. |
| REQ-LIB-004 | REQUIRED | Files provides a bounded ResourceLibrary creation journey whose final Save submits one complete candidate and lets the backend apply the current configuration validation and atomic activation flow. | A successful Save publishes a new immutable Active runtime; any validation, dependency, Storage-check, activation or runtime-load error rejects the Save and preserves the previous Active runtime. |
| REQ-LIB-005 | REQUIRED | Files and MediaLibrary provide focused page-local editing of an existing library's name, enable state, Storage binding and kind-specific relative root while keeping its stable ID immutable. | Edit is prefilled from an exact Active projection, preserves all fields outside the focused form, uses optimistic concurrency and the checked atomic-activation lifecycle, and never moves or deletes Storage contents; failure preserves the prior Active and correctable input. |
| REQ-SCAN-001 | REQUIRED | Scanning supports manual, full, incremental and scheduled modes and only discovers candidates. | A scan never organizes or mutates media and proceeds to recognition/planning as separate stages. |
| REQ-SCAN-002 | REQUIRED | Filters cover extension, directory, name, size, glob and regex; extensions and ignore patterns are configurable. | Temporary/download files and user exclusions are rejected predictably before processing. |
| REQ-SCAN-003 | REQUIRED | Stability checks exclude actively downloaded, copied or written files using configurable age, modification and stable-size rules. | An unstable file cannot enter organization until it satisfies policy. |
| REQ-SCAN-004 | REQUIRED | V1 scanned files have a durable index and stable identity with New, Modified, Unchanged and Missing reconciliation; the explicit current V2 FileIndex-retirement amendment replaces this catalog obligation. | V1 incremental meaning remains historical. Current V2 lists read live Storage without recording files; exact source/stability evidence is scoped to explicit work. Read failures are not quota stops. V2-AUTO-011 allows a fully checked automatic batch without traversing the rest of the source; Files manual organizing retains complete bounded discovery. |
| REQ-SCAN-005 | REQUIRED | Scan concurrency, cancellation and per-library isolation are bounded. | Cancelling or failing one scope preserves already durable observations and does not mutate media. |
| REQ-SCAN-006 | REQUIRED | Discovery/stability evidence and media-processing outcomes are orthogonal, and an exact work source can be distinguished from a different file later appearing at the same Storage/path. | COPY/Skip may leave the physical source; MOVE may remove it. Task/Result outcomes remain independent. Prior results never permanently suppress a new occurrence at the same path. Current V2 uses explicit work-scoped evidence and live sources, with safe new organization/recovery rather than global catalog disposition or FileIndex Reprocess. |

## Parser requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-PARSE-001 | REQUIRED | Parsing uses only filename, extension, parent paths/directories, NFO and existing local organization information. | Parser performs no Provider call, classification or mutation. |
| REQ-PARSE-002 | REQUIRED | Parser extracts title/year, season/episode sets and filename/path technical, language, version and release tags. | Extracted technical tags are evidence from names/paths, not verified media-stream properties. |
| REQ-PARSE-003 | REQUIRED | Common single- and multi-episode forms, including Latin and Chinese forms listed by the canonical specification, are supported. | Equivalent forms produce normalized season and episode values. |
| REQ-PARSE-004 | REQUIRED | NFO is accepted as bounded, safe local input and cannot inject unsafe XML behavior or bypass identity evidence. | NFO parsing is read-only, bounded and reconciled with other local evidence. |

## Recognition requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-REC-001 | REQUIRED | RecognitionRule evaluates configured filename/path/directory/extension/keyword/regex/exclusion conditions and returns only a RecognitionType. | Recognition neither resolves metadata nor names, classifies, plans or mutates media. |
| REQ-REC-002 | REQUIRED | AND, OR and NOT conditions plus deterministic priority, stop/continue and ambiguity evidence are supported. | Competing matches have an explained deterministic or review-required outcome. |
| REQ-REC-003 | REQUIRED | Users can define enabled custom RecognitionTypes. | Types are stable identities referenced by rules and policies. |
| REQ-REC-004 | REQUIRED | RecognitionTypePolicy independently maps a type to Metadata, Naming, Classification and Organize policies. Reusing downstream policies never changes the RecognitionType. | Type C remains C while using A naming/classification/organize policies. |
| REQ-REC-005 | REQUIRED | Unrecognized or ambiguous items provide Web-visible evidence and explicit choose, reevaluate, rule-edit/test or ignore recovery. | No hidden default type is applied and downstream execution waits for an explicit valid decision. |

## Metadata requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-META-001 | REQUIRED | Metadata is accessed through a Provider abstraction; TMDB is the first required V1 production Provider and business code does not depend on TMDB DTOs or HTTP APIs. | Provider responses are converted into internal candidates and identities; a second production Provider is not required solely to prove the abstraction. |
| REQ-META-002 | REQUIRED | The provider boundary supports movie/TV search and detail, season, episode, external-ID lookup and image metadata concepts. | Movie and TV queries remain distinct and future providers can implement the same contract. |
| REQ-META-003 | REQUIRED | Provider configuration supports credential reference, language, region, proxy, timeouts, concurrency, retry and cache settings. | Runtime behavior follows validated configuration without exposing credential values. |
| REQ-META-004 | REQUIRED | MetadataPolicy references the configured V1 TMDB Provider and defines query type, locale, matching thresholds, search behavior and cache controls. | RecognitionTypePolicy selects Metadata behavior indirectly through MetadataPolicy; no hidden Provider default or implicit fallback overrides the configured reference. |
| REQ-META-005 | REQUIRED | Search results are scored using bounded title, alias, original title, year, type, episode and context evidence; the first result is never silently accepted. | Thresholds distinguish automatic acceptance, human confirmation and failure. |
| REQ-META-006 | REQUIRED | Existing TMDB, IMDb, TVDB or supported external IDs are tried through the provider lookup boundary. | Direct-ID evidence is validated and normalized rather than injected as arbitrary identity. |
| REQ-META-007 | REQUIRED | A normalized MediaIdentity contains provider identity, media type, titles, dates, episodic data, locale/classification metadata, artwork references, RecognitionType and confidence evidence. | Provider-specific DTOs do not leak into naming, classification or result models. |
| REQ-META-008 | REQUIRED | Metadata failure correction supports query/year changes, Movie/TV choice, candidate selection, direct TMDB Provider ID, retry and ignore through Web/API. | The corrected identity is explained, RecognitionType is preserved and continuation returns through Preview before execution; an unavailable TMDB reference fails closed. |
| REQ-META-009 | REQUIRED | Search, detail, season, episode, external-ID and image metadata responses support configurable caching, refresh and clear operations. | Repeated scans do not require unnecessary Provider calls and stale cache can be explicitly refreshed. |
| REQ-META-010 | REQUIRED | Provider calls enforce bounded concurrency, throttling, timeout, retry/backoff, proxy and HTTP 429/temporary 5xx handling. | Permanent/configuration failures do not loop indefinitely and secrets never appear in errors or logs. |
| REQ-META-011 | OUT OF V1 | V1.x may support selecting and switching the Provider referenced by MetadataPolicy through managed Draft, Validate/Test and Activate lifecycle. | When delivered, new work will use the newly Active reference; already pinned Jobs/Tasks must retain their Provider and policy snapshot, and an unavailable selected Provider must fail safely instead of triggering an unauthorized implicit switch. |

## Naming requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-NAME-001 | REQUIRED | NamingPolicy is a reusable pure calculation from resolved identity and parser evidence to directory name and filename. | Naming performs no Storage access, classification or mutation. |
| REQ-NAME-002 | REQUIRED | Naming configuration includes stable identity/name, movie and episodic templates, sanitization, missing-variable behavior and enable state. | Invalid or referenced policy edits fail through managed configuration validation. |
| REQ-NAME-003 | REQUIRED | Canonical title, date, episode, provider and filename-tag variables are available to templates. | Template expansion is deterministic and missing values follow explicit policy. |
| REQ-NAME-004 | REQUIRED | Movie, TV season, single-episode and multi-episode names can be represented. | Preview shows the exact rendered directory segments and filename. |
| REQ-NAME-005 | REQUIRED | Missing fields and unsafe characters/spacing/Unicode/path length are handled by explicit bounded rules. | Unsafe output cannot silently become a target path; failure or manual recovery is actionable. |

## Classification and MediaLibrary requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-CLASS-001 | REQUIRED | ClassificationPolicy is a reusable pure decision from RecognitionType, MediaIdentity, parser evidence and source context to MediaLibrary plus relative path. | Classification performs no naming, Storage call or mutation. |
| REQ-CLASS-002 | REQUIRED | Conditions cover the canonical type, title/year, genre/country/language, technical tags, Provider, ResourceLibrary and original source fields. | Match evidence identifies the conditions that selected or rejected a rule. |
| REQ-CLASS-003 | REQUIRED | A classification result identifies a configured MediaLibrary and safe relative subpath. | Missing/disabled destinations fail or enter explicit recovery rather than inventing a target. |
| REQ-CLASS-004 | REQUIRED | Rule priority, stop/continue behavior and explicit default, stop or manual fallback are configurable. | Unclassified outcomes are visible and never silently routed. |
| REQ-CLASS-005 | REQUIRED | Reusing a ClassificationPolicy preserves the original RecognitionType. | Type C may select A's destination rules while its result identity remains C. |

## Planning, Preview and organization requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-ORG-001 | REQUIRED | Final target is composed from MediaLibrary root, classification relative path, naming directory and filename. | Each contribution is attributable and the composed Storage-relative path is safe. |
| REQ-ORG-002 | REQUIRED | OrganizePolicy selects Move, Copy, HardLink or SoftLink plus conflict, duplicate, attachment, cleanup, failure and explicit fallback policies. | Operation semantics cannot be changed by an adapter or hidden default. |
| REQ-ORG-003 | REQUIRED | Planner creates an immutable OrganizePlan, validates path, destination, capabilities and conflicts, and performs no mutation. | An unsafe, unresolved or unsupported plan is rejected before execution with an actionable reason. |
| REQ-ORG-004 | REQUIRED | DryRun executes the complete decision/planning chain and shows source, parser, rule/type, metadata, policies, target, conflicts and warnings with zero mutation. | Analysis and execution use the same production policy/planning semantics. V2-OPS-013 retains this capability in organizing DryRun/summaries and shared checks while retiring the standalone Preview product. |
| REQ-ORG-005 | REQUIRED | Automatic organization proceeds only after successful identity, naming, classification and target validation with no unresolved human conflict. | Any unmet precondition routes the item to an explicit review/recovery state. |
| REQ-ORG-006 | REQUIRED | Duplicate detection considers target existence and may use provider/media/episode/size/hash evidence under a configurable no/fast/full hash policy. | Hash strength and uncertainty are visible; uncertainty never authorizes overwrite or delete. |
| REQ-ORG-007 | REQUIRED | Target conflicts support Skip, Overwrite, Rename and Manual outcomes. | Skip preserves source, Rename is deterministic, Manual waits, and Overwrite requires explicit configuration and confirmation. |
| REQ-ORG-008 | REQUIRED | Only OrganizerExecutor may perform Storage mutation and it executes only an explicitly authorized valid plan. | All analysis stages and DryRun remain zero-mutation; execution effects are recorded. |
| REQ-ORG-009 | REQUIRED | Unsupported HardLink/SoftLink or transfer behavior fails unless a user-configured fallback explicitly permits another operation. | No silent fallback to Copy or Move is possible. |
| REQ-ORG-010 | REQUIRED | Optional source-directory cleanup is bounded, never removes unknown files and is disabled by default. | Cleanup occurs only after verified eligible organization and cannot escape the source library boundary. |
| REQ-ORG-011 | REQUIRED | Zero-mutation organizing analysis records inspectable findings/plans without mandatory execution-blocker backlog; formal Conflict/Review/Recovery state belongs to explicit execution attempts. V2-OPS-013 supersedes the standalone Preview product form. | Same-page analysis/summaries and CLI organizing DryRun grant no execution authority and create no formal execution waiting/recovery backlog. Exact plans and evidence remain durable where needed; no old Preview history/migration compatibility is required by the prelaunch amendment. |
| REQ-ORG-012 | REQUIRED | Organize item outcomes remain durable and independent; V1 FileIndex synchronization is superseded in current V2 by the explicit complete-retirement amendment. | Persist Task/Result/step/effect and audit evidence without any FileIndex synchronization or repair. Failed persistence/display never authorizes replay of a completed or uncertain Storage mutation. |

## Attachment requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-ATT-001 | REQUIRED | Organization discovers and plans related subtitles, NFO, poster, fanart, images, trailers and matching sidecars with the primary media. | Sidecars remain associated with the primary plan and share its conflict/safety decisions. |
| REQ-ATT-002 | REQUIRED | Subtitle language, script, Forced, SDH and other existing suffixes are preserved where possible. | Renaming retains meaningful subtitle identity and does not silently collide. |
| REQ-ATT-003 | REQUIRED | Main media is distinguished from sample, trailer, extra, featurette and behind-the-scenes content using configurable evidence. | Additional content is not mistaken for the primary item without explanation. |

## Task and recovery requirements

当前 V2 已移除整理和普通文件操作的 Pause / resume-from-pause，以及独立的 `tasks retry-failed` 入口。取消、Task 内受支持的恢复、持久历史和未知效果不重放继续适用。V2 已将 Job 执行模型并入统一 Task，同时保留逐项结果、边界内 admission、来源所有权和恢复安全。当前行为见 [V2 Task requirements](v2-operations-requirements.md#tasks-and-manual-organizing)。

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-TASK-001 | REQUIRED | Scan, recognition, metadata refresh and organization are represented as durable Tasks or composed child work. | Long work is observable and not hidden inside an HTTP request or UI page. |
| REQ-TASK-002 | REQUIRED | Task state covers pending, pipeline stages, waiting confirmation, organizing and completed/partial/failed/cancelled outcomes. | State transitions identify the current stage and do not call partial work successful. |
| REQ-TASK-003 | REQUIRED | Task information includes scope, times, totals, success/failure/skip counts and progress. | Summary totals reconcile with item states and durable results. |
| REQ-TASK-004 | REQUIRED | Start, pause, resume, cancel, retry, failed-item retry, detail and history deletion are supported. | History deletion never changes media; resume/retry cannot silently gain execution authority. |
| REQ-TASK-005 | REQUIRED | Global, Storage and Provider concurrency are bounded and the same Storage-relative source has one effective operation lock. | Concurrent workers cannot perform conflicting operations on one source. |
| REQ-TASK-006 | REQUIRED | Each item stores its plan and per-operation pending/running/success/failed/skipped state. | Recovery can distinguish completed, failed and not-started effects. |
| REQ-TASK-007 | REQUIRED | Queue admission and work ownership are atomic and bounded; stale ownership cannot overwrite a newer worker's result. | Capacity or worker races do not duplicate work, consume authority incorrectly or corrupt durable state. |
| REQ-TASK-008 | REQUIRED | A long-lived Automation Task Definition, each Scheduler-emitted Automation Job, the actual Task/TaskItems and their Results are distinct but traceable objects. | The definition stores reusable intent, a Job represents one occurrence, existing Task/TaskItem semantics track actual work, and Result/Log records per-item outcome without creating a parallel execution model. |
| REQ-TASK-009 | REQUIRED | Queued work exposes bounded processing-Worker liveness/readiness evidence independently from API process health, and the API never supervises or silently starts Worker subprocesses. | A long-Pending Job explains whether a Worker is currently available; production process supervision remains a deployment responsibility. |
| REQ-TASK-010 | REQUIRED | Admitted ResourceLibrary/MediaLibrary transfers execute by durable command/kind and immutable revision ID/digest independently of Worker startup Active; slow requests retain leases/fences and restart never replays completed or uncertain effects. | A Worker started before first activation executes later OpenList Move without restart; new B work uses B while admitted/in-flight A work stays A. Invalid pinned context or required secrets prevents new Storage mutation; missing current Active alone does not invalidate an intact admitted pin. |
| REQ-RECOVERY-001 | REQUIRED | Errors use stable categories for Storage, file, parse, recognition, metadata, naming, classification, transfer, timeout and unknown failures. | UI/API can render recovery without parsing exception text. |
| REQ-RECOVERY-002 | REQUIRED | Error evidence contains code/message, Task and item context, source/Storage, stage, time, retryability and bounded debug detail. | Evidence is actionable and secret-free. |
| REQ-RECOVERY-003 | REQUIRED | Temporary network/provider/storage errors may use bounded retry with configurable maximum, delay and backoff; permanent configuration errors do not retry indefinitely. | Automatic retry never replays uncertain media mutation. |
| REQ-RECOVERY-004 | REQUIRED | Unrecognized media supports reevaluation, explicit type selection, rule creation/testing and ignore. | Decisions are durable, audited and continue only through the normal pipeline. |
| REQ-RECOVERY-005 | REQUIRED | Metadata failure supports correction through the configured V1 TMDB Provider, direct ID/candidate selection, retry and ignore. | Correction preserves user input/evidence, keeps the configured Provider boundary and does not inject arbitrary identity. |
| REQ-RECOVERY-006 | REQUIRED | Per-item checkpoints record the last durable stage, completed/verified/uncertain effects, blocking decision, retry safety and permitted actions. | Successful siblings are not replayed and uncertain execution is investigated instead of automatically repeated. |
| REQ-RECOVERY-007 | REQUIRED | Manual organization lets a user select permitted type/identity/policies, regenerate Preview, resolve conflicts and explicitly authorize the exact reviewed plan. | Arbitrary unsafe target paths or hidden execution are rejected. |
| REQ-RECOVERY-008 | REQUIRED | Bounded batch operations include rescan, recognition, type assignment, metadata, DryRun, organization, retry and ignore while preserving item independence. | One batch action cannot overwrite another item's decision or conceal its recovery. |
| REQ-RECOVERY-009 | REQUIRED | A saved Conflict/Review decision is non-executing and leads through re-analysis plus explicit continuation authorization back to the blocked Organize item. | Destructive decisions do not execute on save, successful siblings remain terminal, and uncertain mutation is never replayed automatically. |

## Scheduler and automation requirements

`V2-TASK-002/004` replace V2 Job emission in `REQ-SCHED-003` with atomic pinned Task admission and
occurrence evidence. They do not change Scheduler's timing-only responsibility or pipeline authority.

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-SCHED-001 | REQUIRED | ResourceLibrary Automation supports automatic organization as its sole mode. | No scan-only/scan-and-plan selection, aliases, conversion or compatible Automation execution path remains. Automatic execution satisfies identity, safety, conflict and authority gates. Shared discovery/analysis/planning remains; V2-OPS-011/013 retire standalone Scan/Preview products and preserve separate scoped authority. |
| REQ-SCHED-002 | REQUIRED | Schedules support periodic/Cron automatic organization, cache cleanup and log cleanup with configured timezone semantics; standalone scan scheduling is not part of this mode. | The user manages applicable schedules through the same configuration and Web/API authority; cache and log cleanup are outside the current Automation workspace. |
| REQ-SCHED-003 | REQUIRED | Scheduler only decides when a configured Automation Task Definition is due and durably emits an idempotent Automation Job; it never chooses media policies or invokes Storage mutation. | Restart/concurrency cannot duplicate an occurrence, and Scheduler cannot bypass the normal policy, Preview or execution-authority chain. |
| REQ-SCHED-004 | REQUIRED | An Automation Task Definition identifies the ResourceLibrary/source scope and optional sub-scope, schedule/timezone, enabled state, managed configuration authority, execution mode/authority and bounded run limits. | The user can define what source is eligible and when it runs without embedding a per-file Provider, final destination or transfer operation. |
| REQ-SCHED-005 | REQUIRED | Every scheduled media item follows Scan, Parse, Recognition, RecognitionType, RecognitionTypePolicy, MetadataPolicy, NamingPolicy, ClassificationPolicy, OrganizePolicy, Plan/Preview, Execute and Result/Log. | Different RecognitionTypes in one occurrence may select different Providers, naming/classification policies, MediaLibraries and operations; ClassificationPolicy owns destination and OrganizePolicy owns operation. |
| REQ-SCHED-006 | REQUIRED | V1 scheduled automatic organization supports an explicit, persistent, revocable and scope-bounded unattended execution grant on the Automation Task Definition. | While the grant remains valid and all safety gates pass, a due occurrence executes without another manual Execute click; manual/remote real execution retains its separate one-shot ticket semantics. |
| REQ-SCHED-007 | REQUIRED | Scheduled execution fails closed before mutation when its pinned configuration/references, Storage capabilities, current permissions, unattended grant, source scope or any recognition/planning/conflict safety condition is invalid. | Revocation blocks not-yet-performed mutation, out-of-scope work never executes, and each blocked item retains actionable TaskItem/Result/Log evidence. |

## Logging and result requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-LOG-001 | REQUIRED | Logging supports TRACE, DEBUG, INFO, WARN and ERROR with INFO default and useful DEBUG diagnostics. | Operators can diagnose each pipeline stage without enabling unsafe data disclosure. |
| REQ-LOG-002 | REQUIRED | Per-item logs explain discovery, rule/type, metadata, naming, classification, target, operation, retry and outcome. | Logs supplement durable item/result state rather than serving as its only source. |
| REQ-LOG-003 | REQUIRED | Passwords, tokens, API keys, access keys, authorization headers, cookies and equivalent secrets are redacted. | No normal/debug/audit/error path emits a recoverable secret. |
| REQ-RESULT-001 | REQUIRED | Every organization Task persists item results in the database and supports JSON export; CSV export is OPTIONAL. | Result history survives process exit and can be exported without reading media. |

## Notification requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-NOTIFY-001 | REQUIRED | V1 Web/API manages the existing signed HTTPS Webhook subscription: create, edit, enable, disable, secret environment-variable reference, event selection and bounded read-only connection/test semantics. | The operator can make the existing Outbox useful without editing JSON or database rows; tests never expose or persist the secret value. |
| REQ-NOTIFY-002 | REQUIRED | V1 Web/API exposes delivery status and safe recovery for retryable, expired-lease and dead-letter deliveries without changing completed media work. | Delivery failure remains independently visible, retry/requeue is explicit, at-least-once semantics are documented and payloads/secrets remain hidden. |
| REQ-RESULT-002 | REQUIRED | Result items include source, RecognitionType, Provider identity, policy identities, target, status and error plus enough identity/effect evidence for recovery. | A user can determine what was decided and what happened for each item. |
| REQ-RESULT-003 | REQUIRED | Result, TaskItem, plan, operations, reviews/conflicts and logs remain linkable by stable identifiers. | Web/API can traverse history without manual database joins. |

## Configuration requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-CONFIG-001 | REQUIRED | Managed configuration covers Storage, ResourceLibrary, MediaLibrary, Metadata Provider/Policy, Recognition Rule/Type/TypePolicy, Naming, Classification, Organize, Schedule and system settings. | Every canonical family participates in one validated dependency graph. |
| REQ-CONFIG-002 | REQUIRED | Configuration objects support create, edit, copy, enable, disable, delete and applicable safe test actions through Web/API. | Object management does not require direct JSON or database editing. |
| REQ-CONFIG-003 | REQUIRED | References/dependents are visible and referenced deletion is blocked by default. | The user sees impact and must repoint/remove references explicitly. |
| REQ-CONFIG-004 | REQUIRED | Configuration supports versioned import/export, backup and recovery; secrets are excluded or separately protected. | Imported data is validated and cannot become Active merely by existing. |
| REQ-CONFIG-005 | REQUIRED | Managed lifecycle is Draft to exact-version validation/test to explicit atomic activation to immutable runtime snapshot; a focused page-local Save may execute these backend steps as one user action. | Editing never mutates Active; page-local Save success publishes only a fully validated Active snapshot, while failure keeps the prior Active and does not present the candidate as saved. |
| REQ-CONFIG-006 | REQUIRED | Configuration edits use optimistic concurrency and produce bounded, secret-free Before/After audit. | Stale writers cannot silently overwrite a newer Draft. |
| REQ-CONFIG-007 | REQUIRED | Validation and safe-test evidence binds to the exact revision and becomes stale after any edit. | Activation cannot reuse evidence from different content. |
| REQ-CONFIG-008 | REQUIRED | Runtime, API, workers, Jobs, Tasks and scheduled work resolve the same immutable Active or pinned snapshot identity and fail closed if unavailable or invalid. | New activation affects only work created afterward; queued/in-flight work retains its pinned Provider and policy semantics, while revocable execution authority remains a separate live safety gate. |
| REQ-CONFIG-009 | REQUIRED | Validation and policy tests are zero-mutation; connectivity/read/write tests use the least authority necessary and clearly state their effects. | A test cannot silently scan, organize or grant execution authority. |
| REQ-CONFIG-010 | REQUIRED | Credentials are stored encrypted or resolved through an approved external secret source and never returned in normal configuration payloads. | Copy, diff, export, audit and error paths remain secret-free. |
| REQ-CONFIG-011 | REQUIRED | System settings cover database/work/cache/log/export locations, default locale/timezone/log level and retention, concurrency and retry policy. | Values are validated, permission-aware and consumed from the same configuration authority. |
| REQ-CONFIG-012 | REQUIRED | The primary Web configuration journey uses discoverable typed forms/cards; applying a form validates, runs applicable checks and atomically publishes the checked successor without exposing a resumable draft. Whole-document JSON remains an Advanced/import/export/support surface with explicit check and publish. | Active remains immutable, ordinary object management does not feel JSON-only, and no entry can publish an invalid or partially published runtime or leave a recoverable configuration draft. |

## Deployment and self-hosting requirements

These requirements are engineering derivations from the final self-hosted product goal. They define
the release contract, not a new media-processing engine.

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-DEPLOY-001 | REQUIRED | V1 ships one immutable MediaFlow image and a Docker Compose topology with independent API, Worker, Scheduler and Notification Worker services. | `docker compose up -d` starts the product while preserving process failure isolation and the existing application boundaries. |
| REQ-DEPLOY-002 | REQUIRED | Production HTTP serving uses a production WSGI server behind an explicit TLS/reverse-proxy or LAN boundary; the development `wsgiref.simple_server` listener is not the production server. | Worker/process model, request limits, graceful shutdown, host binding, proxy trust and direct-Internet support are documented and tested. |
| REQ-DEPLOY-003 | REQUIRED | `/data` is the single local persistent MediaFlow volume for SQLite, operation history, durable logs, managed configuration/evidence, Automation state, Task/Result state, notification state, audit and migration markers. | `mediaflow.sqlite3` stays on a persistent local filesystem volume; SQLite on SMB/NFS/OpenList/S3/R2 is unsupported without dedicated proof. |
| REQ-DEPLOY-004 | REQUIRED | Media Storage is a separate explicit bind-mount/configuration boundary. Local `rootPath` means a container-visible absolute path, and the product documents read-only/read-write mounts, UID/GID, ownership and permission recovery. | Unmounted host paths, host `/`, Docker socket and arbitrary host filesystem access are rejected or unsupported; Storage root confinement remains enforced. |
| REQ-DEPLOY-005 | REQUIRED | Liveness, readiness and business/runtime health are distinct bounded signals; health checks do not scan Storage, call Providers, create work, send notifications or mutate media. | API/bootstrap readiness can be healthy while no Active runtime exists; process failures and business blockers remain distinguishable. |
| REQ-DEPLOY-006 | REQUIRED | Restart and upgrade preserve durable state and fail closed around stale ownership, uncertain mutation and migration failure. | Compose restart creates no duplicate occurrence or mutation, never silently replays uncertain work, and schema migration has a verified preflight/recovery path. |
| REQ-DEPLOY-007 | REQUIRED | Deployment secrets are injected by the environment/deployment and never enter the image, managed configuration, SQLite evidence, logs, API, Web or exported configuration. | Secret rotation is documented as a controlled deployment/process lifecycle; full Secret Store integration is not required for V1. |
| REQ-DEPLOY-008 | REQUIRED | Expose separate liveness, registration/heartbeat/DB/schema readiness and command/pin work readiness; container health verifies actual Worker readiness, and transfer Web/API promptly explains waiting and safe recovery. | Healthy never alone means a transfer can run. No/stale Worker, unsupported command, schema or pinned-context mismatch has a bounded reason, durable state and next action; reads create no work/provider calls. Docker proves startup before activation without Worker restart. |

## Web, API and security requirements

| ID | Scope | Requirement | Acceptance Meaning |
| --- | --- | --- | --- |
| REQ-WEB-001 | REQUIRED | Web UI is the primary V1 management surface for setup, configuration, daily work, review, recovery and explicit execution. | Required journeys are discoverable and complete without CLI-only knowledge. |
| REQ-WEB-002 | REQUIRED | Dashboard shows bounded Storage/library, file, waiting/review, Task, success/failure and recent-error summaries. | Counts link to the underlying actionable scope and do not expose secrets. V2 uses Explore as the homepage and retires Dashboard Web/API/CLI without compatibility; V1 retains this frozen baseline definition. |
| REQ-WEB-003 | REQUIRED | Files provide bounded live library-scoped entries and applicable actions; processing explanations/results remain on supported Task/Result surfaces. The current V2 amendment retires FileIndex catalog/detail and display feedback. | Both library pages and their current API share live Storage reads without recording a file catalog. Users inspect processing outcomes through native task journeys; live membership never depends on recognition, metadata or historical results. |
| REQ-WEB-004 | REQUIRED | Web manages Storage, libraries, the V1 TMDB Provider reference/policy, RecognitionTypes/policies, Automation Task Definitions/schedules, Tasks, manual identity correction and zero-mutation analysis through organizing/Rules/configuration checks; V2-OPS-013 removes standalone Preview management. | Each management surface uses the same validation, permission, audit and safety contract as API; arbitrary Provider switching is not a V1 capability. |
| REQ-WEB-005 | REQUIRED | Task, review, conflict and recovery actions use explicit confirmation and never execute merely by viewing a page. | Read paths are side-effect free and write actions show resulting durable state. |
| REQ-WEB-006 | REQUIRED | System/configuration status is bounded, permission-aware and secret-free, and distinguishes unavailable data from false success. | Status views do not contact media services or expose paths/options beyond the user's authority. |
| REQ-WEB-007 | REQUIRED | **Files** browses bounded real directories/files from configured Storage and may show a bounded FileIndex business-status projection, while **FileIndex** presents MediaFlow discovery, processing disposition, history and available actions. | Users do not mistake the scan index for a file manager: Storage remains the physical listing/source authority, FileIndex feedback is display-only on Files, and both surfaces use Storage-relative identities without arbitrary host access. |
| REQ-API-001 | REQUIRED | Core Storage, libraries, metadata, recognition, policies, files/media, Tasks, logs and settings capabilities have versioned API surfaces in the V1 baseline. | Web, CLI and automation can invoke shared application use cases. The current V2 API uses `/api/*` under [V2-ROUTE-002/003](v2-platform-requirements.md#identity-routes-and-deployment). |
| REQ-API-002 | REQUIRED | API validation, concurrency, permissions, state transitions, errors, audit and safety are identical to Web behavior. | No alternate endpoint bypasses configuration, conflict or execution gates. |
| REQ-API-003 | REQUIRED | Collections and evidence are bounded and deterministically ordered; errors have stable safe categories. | Large histories cannot create unbounded responses or secret-bearing raw exceptions. |
| REQ-SAFE-001 | REQUIRED | Scanner, Parser, Recognition, Metadata, Naming, Classification and Planner are zero-mutation stages. | Any mutation call from these stages is a safety defect. |
| REQ-SAFE-002 | REQUIRED | DryRun and policy/configuration preview perform zero media mutation. | DryRun follows the full calculation chain but never invokes execution. |
| REQ-SAFE-003 | REQUIRED | OrganizerExecutor is the only application boundary allowed to call mutating Storage operations. | Mutation authority is explicit, narrow and auditable. |
| REQ-SAFE-004 | REQUIRED | Overwrite, delete, source removal and directory cleanup require explicit policy and user/system authority; defaults deny them. | No silent overwrite/delete or authority escalation is possible. |
| REQ-SAFE-005 | REQUIRED | Authentication and least-privilege authorization protect management, audit and execution surfaces. | Read, edit, cancel and execute permissions remain separable; a viewer cannot mutate state. |
| REQ-SAFE-006 | REQUIRED | Security audit records important configuration, manual decision, overwrite/delete and cancellation actions with actor, before/after, time and result. | Audit is durable, bounded and secret-free. |
| REQ-SAFE-007 | REQUIRED | Automated tests and isolated acceptance use fakes/local services or explicit dedicated test roots and never production media or credentials. | Verification cannot mutate an unapproved user library or leak private configuration. |
| REQ-SAFE-008 | REQUIRED | Persistent scheduled execution authority is bound to one Automation Task Definition and its permitted source/run scope, is independently revocable and does not imply Overwrite, Delete, cleanup or broader file authority. | OrganizerExecutor validates current authority and the pinned valid plan before every not-yet-performed mutation; invalid or excessive authority fails closed and is audited. |
| REQ-SAFE-009 | REQUIRED | Current V2 retires the former FileIndex display/synchronization exceptions under the explicit amendment; source/plan/execution authority remains library/live-Storage and exact work evidence. | Browsing records no catalog; explicit work keeps confined exact sources, immutable pins and durable outcomes without an index or renamed stand-in. Result/display failure never replays media mutation. |


## Explicit post-V1 product scope

These entries preserve the canonical second-stage boundary. Existing technical experiments or reusable
infrastructure do not promote them into V1 acceptance requirements.

| ID | Scope | Requirement | Canonical Source | Acceptance Meaning |
|---|---|---|---|---|
| FUTURE-STO-001 | OUT OF V1 | Additional Storage providers such as WebDAV, SFTP, FTP, OSS and COS. | §存储管理; §第二阶段 | Storage extension architecture remains required, but these adapters are not V1 closure criteria. |
| FUTURE-META-001 | OUT OF V1 | Additional public/custom Metadata Providers beyond TMDB as product integrations. | §元数据服务; §第二阶段 | Provider abstraction is V1; additional integrations are later product scope. |
| FUTURE-META-002 | OUT OF V1 | Metadata Provider selection and switching through managed policy lifecycle. | §Provider 选择与切换; A planning decision 2026-09-02 | Existing V1 Jobs/Tasks remain snapshot-pinned; a future switch must fail closed when the selected Provider is unavailable and must never silently fall back. |
| FUTURE-MEDIA-001 | OUT OF V1 | Multi-version media, quality-priority policy and automatic media upgrades. | §第二阶段 | These capabilities cannot be inferred from duplicate or naming support. |
| FUTURE-ASSET-001 | OUT OF V1 | Poster/background download and NFO generation. | §第二阶段 | Organizing existing sidecars remains V1; creating/downloading new assets does not. |
| FUTURE-NOTIFY-001 | OUT OF V1 | Specialized notification channels such as email/chat providers and media-server refresh notifications. | §第二阶段; A planning decision 2026-09-02 | The existing signed HTTPS Webhook management and delivery recovery are V1; specialized channels remain later product scope. |
| FUTURE-ROLLBACK-001 | OUT OF V1 | Complete historical/crash recovery Rollback. | §第二阶段 | V1 still requires known-effect reporting and safe per-item recovery; it does not promise universal rollback. |
| FUTURE-SEC-001 | OUT OF V1 | A complete user/identity administration system and advanced audit features. | §第二阶段 | V1 still requires authenticated least-privilege access; a full identity product is later scope. |
| FUTURE-UI-001 | OUT OF V1 | Advanced statistics beyond the required Dashboard and bounded operational views. | §第二阶段 | Core status, results and recovery views remain V1 requirements. |


## 核心验收场景

| Scenario | Stable requirements | Acceptance Meaning |
|---|---|---|
| Movie uses Movie policies | `REQ-REC-004`, `REQ-META-*`, `REQ-NAME-*`, `REQ-CLASS-*`, `REQ-ORG-*` | A movie is identified, named, classified, previewed and safely organized into the configured movie library. |
| TV uses TV policies | `REQ-PARSE-003`, `REQ-META-*`, `REQ-NAME-004`, `REQ-CLASS-*`, `REQ-ORG-*` | Season/episode identity produces the configured TV directory and episode name without losing episodic evidence. |
| Type C reuses A policies | `REQ-REC-004`, `REQ-CLASS-005`, `REQ-ORG-001` | RecognitionType remains C while A Naming/Classification policies determine the reusable output behavior. |
| Scheduled automatic organization | `REQ-SCHED-*`, `REQ-TASK-*`, `UX-006`, `REQ-SAFE-*` | A managed Automation Task Definition emits snapshot-pinned bounded work; a valid explicit scoped unattended grant permits due execution without another click, while every item still satisfies the normal policy, Preview, conflict and fail-closed mutation gates. |
| Failure inside a batch | `UX-002`, `UX-003`, `REQ-RECOVERY-*`, `REQ-RESULT-*` | Successful items remain complete while the affected item retains known effects and an explicit safe recovery path. |

## 需求验收规则

需求只有在所有适用表面都满足其用户结果和验收含义时才算满足。内部实现、单项测试或当前 Task 的延期不能削弱需求。单个 Task 的证据形式也不会成为永久需求，除非它用于保持上述稳定语义。
