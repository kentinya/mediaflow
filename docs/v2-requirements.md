# MediaFlow V2 Stable Requirements

This document is the stable requirements layer for the V2 Operator Web. It
extends the frozen V1 requirements baseline without renumbering its `REQ-*` or `UX-*` entries.
Explicit user-approved V2 product amendments identify the baseline behavior they supersede for V2;
they preserve historical V1 meaning and all safety invariants. See `V2-AUTO-009` and the amendment
in [`requirements.md`](requirements.md). Slice-specific architecture and proof details
remain in [`SLICE.md`](../SLICE.md) and the architecture document; this file records only durable
product and authority boundaries.

## CURRENT — Form discard confirmation

For Automation create, edit and copy, Rules add, edit and copy, Storage add, edit and copy, library
configuration and file maintenance in Files and MediaLibrary, Webhook create, edit and copy, and
per-file corrections in manual organizing, a dirty form leaves the visible layer before the
independent confirmation appears. An unchanged form closes directly.

The compact confirmation displays the title and decision buttons, with a close control.
Continuing restores the same form, draft and editing context. Explicit discard clears only the
local unsubmitted draft and completes the original close or retained navigation once. The
confirmation actions issue zero business writes. Existing in-flight submission protection and
reconciliation of uncertain results still apply.

[Operator journey](product-experience.md#current--form-discard-confirmation)

## CURRENT — Fixed service and host maintenance entries (Slice 58 PASS / CLOSED)

Daily work uses the Web at `/`, the existing scoped `/api/*`, or Automation. The general
`mediaflow` command, importable CLI modules, command forwarding, and CLI-exclusive admission,
execution and continuation are retired across source, artifacts, scripts and guidance.
This updates the CLI consumers in `V2-RETIRE-002/009`, `V2-FILES-005` and `V2-TASK-005/014`;
earlier CLI delivery and retirement proofs describe their accepted checkpoints.

- Under `V2-DEPLOY-001/002`, the fixed API, Worker, Scheduler and Notification Worker roles start
  independently from the minimal bootstrap, through formal Compose or the installed package.
  Process health, readiness for setup and readiness for work have distinct results.
- Under `V2-AUTH-004/008`, hosts issue first-setup and password-reset codes through the dedicated
  maintenance entry. The Web consumes each code once. HTTP provides consumption and status.
- Under `V2-RETIRE-005`, fresh and current stores remain supported. Startup and write operations reject
  configuration schema 11 before modifying the database. Verification distinguishes SQLite
  integrity from current-version applicability. Offline SQLite restore requires an explicit empty
  destination and an exclusive lease. It preserves the source, original database, published
  snapshot identities, Task pins, recorded effects and audit. The API must be able to consume the
  restored Active before background services are enabled.

[Deployment](deployment.md) · [Offline restore](release.md#offline-restore-procedure)

## CURRENT — Unified Web entry and appearance (Slice 60 PASS / CLOSED)

`V2-UX-004/012` apply to Entry and the nine sidebar destinations in both cinema dark and translucent
light. Sign-in, first administrator setup, password reset and session continuation follow
`V2-AUTH-003–005/007–009` and `V2-ROUTE-001/004`. Their visible states and recovery use concise
operator-facing instructions. Ordinary actions return to their resting state after activation
while preserving visible keyboard focus and meaningful selected, busy and disabled states.

Authenticated System Settings offers two themes, four presets and one retained local JPG, PNG or
WebP. Appearance takes effect immediately and is scoped to the browser profile and origin.
Refresh, browser reopening and sign-out reuse successfully stored preferences. Reset restores the defaults
and removes the retained picture. Show honest feedback for rejected input, unavailable persistence
and image recovery. An older read or decode cannot replace a newer background choice.

The nine first screens share heading, explanation and action placement. Specified panels and
forms share scroll geometry and overlay indicators across viewport sizes. Vertical indicators
appear during movement and fade at rest. For actual horizontal overflow a thin indicator stays
visible until the first effective horizontal movement, then uses the same fade behavior. Tracks
are transparent. Copy and Move scroll their own bodies and preserve the underlying list position.
Runtime settings show published values and confirmed use separately under `V2-TASK-011` and
`V2-AUTO-008`.

[Operator journey](product-experience.md#web-entry-and-local-appearance)

## CURRENT — Single Web administrator and scoped API tokens (Slice57 PASS / CLOSED)

2026-11-22 验收的 `V2-AUTH-004/005/007–009` 取代 V2 的 `V2-AUTH-001/002`，并更新
`V2-ROUTE-001/002/004` 的认证和恢复语义、`V2-RETIRE-004/005/010` 的启动身份和部署数据范围。
新实例使用最小 bootstrap，同版本重启保留合法数据、审计和固定快照。V1 历史基线、
`V2-AUTH-003` 与现行后端安全要求继续适用。[验收账本](progress.md#prior-accepted-closure--slice57)

| ID | 目标 | 完成条件 |
|---|---|---|
| V2-AUTH-004 | 通过主机授权初始化唯一管理员和找回访问。 | 空库可启动。短期一次性码用于初始化或重置，原子消耗。并发初始化只创建一个管理员。 |
| V2-AUTH-005 | 管理员用账号密码登录、保持登录、回跳和退出。 | 刷新和新标签延续有效会话。过期后恢复允许的页面。认证提交未获确认时读回当前设置和会话，业务写入先核对原请求。 |
| V2-AUTH-006 | Web 管理多个本地账号及其角色。 | 延期。 |
| V2-AUTH-007 | 对外脚本按需使用分权限、有期限、可单独吊销的令牌。 | 管理员从系统设置签发。明文只显示一次。脚本在令牌权限内调用现有业务 API，审计标识具体令牌。 |
| V2-AUTH-008 | 从空库部署，退役配置中的身份和部署环境中的 API 令牌。 | 首次设置以主机生成的一次性码创建管理员。启动配置和新配置输入拒绝 `api.principals`、`api.tokenEnv`。旧令牌环境变量不提供认证。启动前拒绝不支持的数据库并保留原文件。 |
| V2-AUTH-009 | 同版本重启后继续访问和处理本版本的工作。 | 业务配置、任务、结果与审计保持可读。定时执行使用管理员发布的授权、当前计划和原业务快照。停用计划后，Scheduler 停止受理，Worker 在执行检查处停止后续效果，页面说明原因。 |

## CURRENT — Two API token scopes (Slice 62 PASS / CLOSED)

`V2-AUTH-003–005/007–009` and `REQ-SAFE-005/006/008` continue to govern the single Web
administrator, per-action authorization and execution boundaries. This replaces the former
analysis scope. [Combined acceptance and separate Slice 62 decision](https://github.com/kentinya/mediaflow/blob/e553aae7c5723bd7e6182bc11dabee28db66330b/SLICE.md#a-final-review--slice-62--pass--closed).

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-AUTH-010 | Offer only read-only and administrator API tokens. | Read-only is the default and grants existing ordinary reads only. Administrator tokens share checked business API behavior with the Web administrator but have no credential-management or host authority. Only the Web administrator issues and revokes tokens. No automatic promotion of the retired analysis scope. |
| V2-AUTH-011 | Check live token authority at admission; preserve the exact work already authorized. | Token expiry, revocation or permission changes affect later requests, not durably admitted work (including Run once) or valid published schedules. A separately required confirmation or continuation still checks current authority. Keep the actual actor in audit, exact scope, original pins and durable results. Existing cancellation and schedule disable/removal still apply. |

## CURRENT — Canonical Web and API routes (Slice56 PASS / CLOSED)

Slice56 amended the public V2 paths in `V2-RETIRE-001/006` and `V2-MIG-001/002`. A accepted
the cutover on 2026-11-19. See [A Final Review](https://github.com/kentinya/mediaflow/blob/ce502d161dde1268fa26a8665db14cbb932f2e57/SLICE.md#a-final-review--pass--closed).

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-ROUTE-001 | Web uses the root namespace. | `/` resolves first setup, sign-in or the signed-in default Explore page. Supported pages retain parameterized deep links, refresh and contextual return through the Web session. |
| V2-ROUTE-002 | Current HTTP API uses `/api/*`. | Canonical paths share the business authorization and audit boundary for Web sessions and scoped script credentials. Machine API errors remain JSON, and `/health` retains its liveness contract. |
| V2-ROUTE-003 | Public paths switch together. | The old Web and API prefixes retire with ordinary unknown-route behavior. Runtime links, bundled assets, tests, deployment checks and operator guidance use the canonical paths. |
| V2-ROUTE-004 | Valid work survives the path change. | Slice56 verified configuration, Task and request identities, results, pins and history across the path change. Within the Slice57 deployment boundary, users can return after sign-in and reconcile the original submission before continuing. |

## CURRENT — Direct configuration publication

PATCH-20261120-5 replaces the V2 configuration draft lifecycle. Settings displays the published
values and synchronizes on entry, return, reconnect and publication while preserving edits in
progress. The operator applies the current form or reviewed import. The backend binds the change
to the exact Active baseline, validates locally under `V2-CONFIG-005` and publishes the snapshot
and audit atomically. If the response is lost, the client checks the original request rather than
replaying the write, and distinguishes its result from the current Active.

This amends the configuration parts of `V2-RETIRE-004/005` and applies to `V2-SETUP-001/002` and
`V2-CONFIG-002/003`. Published revisions remain available with their original audit and Task pins.
Slice 58 retired the schema 11 switch. Keep a previous-version store for use with its creating
version and initialize this version with a new empty data directory. Retired draft endpoints,
links and package formats are rejected. [Configuration guide](configuration.md)

## CURRENT — Local validation for all configuration saves and publications (Slice 63 PASS / CLOSED)

**V2-CONFIG-005:** Every existing Web/API configuration save and publication uses local
server-side validation and atomic publication, including object lifecycle commands,
full JSON, configuration package import, corrupt Active replacement, and Webhook publication.
Configuration saves, publication and write responses do not look up deployment credentials,
whether tokens, Storage usernames/passwords and access keys, or Webhook signing secrets. Existing
environment references remain subject to field/format validation; literal secrets are rejected.
Request authentication and operation permissions are unchanged. Separate status reads can still
report deployment readiness; an enabled Automation definition and its equivalent full JSON
publish under the same local rules even if its configured external credentials are unset.
Publication never initiates a dependency probe, contacts a Provider or sends a Webhook, and does not
require successful diagnostic evidence. Explicit diagnostics, media execution and notification
delivery remain unchanged. Storage confirmation explains that Save does not check credentials or
the connection; the existing View action still checks them. When a MediaLibrary points to a new root,
the same page reads that root. If it is unavailable, use the existing browse recovery without
submitting Save again. Keep backend permissions, validation of references and safe paths,
applicability and package integrity, exact baseline fencing, immutable Active, redacted audit,
work pins and exact request reconciliation where already supported. Complete JSON import replaces
the whole document, not a merge. A stale submission retains the input and reads the actual Active;
the operator may explicitly confirm whole replacement against that observed version from the
same control. A further publication invalidates that version.
See the [Slice 63 acceptance](progress.md#latest-accepted-closure--slice-63).

For a supported deployment that has never published configuration, production API startup
automatically publishes the existing empty-business defaults once, with a system audit.
Administrator setup is unchanged; Settings reads that Active without a manual initialization
action or an empty-configuration notice. The Active identity remains available in diagnostics.
Full JSON import updates Active. Restarts reuse existing Active, and a
missing or corrupt previously published Active requires explicit replacement. A failed first
publication leaves no partial Active; fix the reported startup failure and restart.

## CURRENT — Complete V1 and migration residue retirement (Slice55 PASS / CLOSED)

[Slice55](https://github.com/kentinya/mediaflow/blob/f1a0b10e29ec6fdbdad67fd97345065113f45626/SLICE.md#a-final-review--pass--closed) 于 2026-11-19 经独立 A 终审关闭。
下列 CURRENT 要求取代 V1 共存、旧客户端兼容和纯迁移承接义务。既有稳定 V2 数据、正式契约、
历史验收和冻结 V1 定义保留原有意义。

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-RETIRE-001 | 当前产品仅提供原生 V2，完整删除 V1 UI 与迁移承接。 | 删除 /ui 资源、/review 迁移页、旧 Library/Task/Job 页面、自动化旧创建入口／settings 跳转及专属模型；普通 not-found/auth，无别名、重定向、退休说明页、隐藏开关或备用 UI。当前规则 Edit、自动化 lifecycle 和 Task hosted-card 等正式深链保持。替代 V2-MIG-002 及受影响旧地址承接义务。 |
| V2-RETIRE-002 | 仅当前业务入口可受理工作。 | 删除旧 automation.schedules、远程执行票据 CLI/API/header/config、独立 grant 的读写／审计 API 及专属持久化和旧全局审核／恢复传输表面；无专用退休处理。当前 Web/API、Task 内四类决策、精确计划确认和当前 Enabled/Run once 意图完整，保留真实权限／作用域／效果核对。 |
| V2-RETIRE-003 | 所有整理及其合法续作只由当前同 Task 内核拥有。 | 删除非内核 organizing discovery/execution 领取、旧恢复子 Task／批次／scope 链的受理、运行、查询兼容与专属结构；当前同 Task 的版本化 item／attempt／请求／结果关系保持。普通文件操作保留现有职责；不新增第二引擎或恢复系统。 |
| V2-RETIRE-004 | 当前正式 V2 配置／领域契约保持，纯 V1／废弃迁移格式退出。 | 保留最小管理 bootstrap 和 managed Active，清除完整 JSON runtime、legacy-admin 及纯迁移字段／事件／模式／包别名。Slice55 曾保留的 `api.principals` 由 `V2-AUTH-008` 退役。其他正式字段、有效配置及合法 pins 的读写、目标路径和业务语义保持。不按名称或年代判定废弃。当前 JSON 导入／导出、表单设置、空配置初始化和共享分析完整。 |
| V2-RETIRE-005 | 完整初始化当前结构，现有稳定 V2 数据继续使用。 | Base 已接受的正常 V2 库、已发布修订／Active、配置／业务对象、合法任务／请求／结果／审计保持可用，IDs／关系、原 digest／pins、状态／目标语义／效果保留；不要求重新初始化／重配／重发工作。新库无旧机制专属结构；必要最小结构调整保留有效数据、失败原子，清除仅服务废弃版本的升级／接管代码。原本不支持／畸形库修改前拒绝且原文件不变，无自动清库／重建。只接受空库和当前适用库。停机、非覆盖恢复保留原配置和合法固定任务。 |
| V2-RETIRE-006 | 保持稳定 V2 的正式配置键与权限名称。 | automation.maximumActiveJobs、CANCEL_JOB/cancel_job 及现有正式接口／配置契约保持；取消改名与新增替代键／权限。本 Slice 清理纯兼容路径，不以沿用历史命名判废弃。三项设置的原范围、原子额度、实际采用／override、RBAC、取消安全保持；`V2-ROUTE-003` 只把当时的 `/api/v1` 与 `/ui-v2` 公开路径拼写改为 `/api/*` 与根，配置键和权限名不变。 |
| V2-RETIRE-007 | 五态 flow 和安全取消完全脱离暂停及历史 aggregate 兼容。 | 删除 Pause/resume 的控制／状态／队列／字段／恢复实现及历史 paused/partial_success flow 解析；保留 pending/running/completed/failed/cancelled、human/stability waiting、独立文件 partial／未知效果／缺 Result，不重放成功或不确定步骤。收紧 V2-TASK-007 的退休完成标准。 |
| V2-RETIRE-008 | 清除纯迁移协议／session 适配，保持当前 V2 有效数据及未知结果核对。 | 删除仅服务废弃形态的响应／统计／action／Storage／事件／旧 session 适配和无生产者表面；不以来自 Base 或缺少后来新字段作废现有稳定 V2 的正式响应、输入或未知提交上下文。保留准确原请求核对、防重复提交、输入与身份隔离，纯迁移形态不变成新命令。 |
| V2-RETIRE-009 | 退休结果覆盖源码和全部交付／消费者。 | 删除专属模块、别名／旧 console runner、模型、测试正向支持、迁移脚本、fixture、清单／CI／部署样例依赖；wheel、源码外安装和候选镜像无旧机制。当前功能／安全断言重新接到当前链路；历史文档和 Git 接受身份保留，不搬代码进 archive 或 no-op 隐藏。Slice 58 将同一退役验收扩展到通用 CLI 及其专属消费者。 |
| V2-RETIRE-010 | V2 完整旅程、现有有效数据及原安全不变量通过真实验证。 | 覆盖新空实例配置、两种库、规则、手工整理、due/Run once、同 Task 四类恢复、文件维护和通知；还须以 Base 真实代码建立的稳定 V2 数据由候选继续使用，验证配置／权限不改名、合法任务／pins／历史／未知提交和必要结构调整失败原子。覆盖并发、权限、满额、独立效果及非重放；正常配置／权限下证明旧入口注销。T4 与原生／包／Docker 门禁遵循工作流。 |

授权范围修订 V2-MIG-001 的旧客户端兼容、V2-AUTO-001 的旧设置链接，以及其他纯
V1／废弃迁移用途；当前正式配置键、权限／接口契约、V2-RULES-005 等已接受功能中现有
有效配置和合法原 pins 的语义、V2-TASK-004–006 的稳定 V2 数据继续使用与历史完整义务
保持。必要当前读取和最小结构调整属于保留职责，不新增通用旧版本接管。
REQ-CONFIG/SCHED/WEB、REQ-SAFE-008 的被替代实现和旧语义见
[Requirements 的现行修订](requirements.md#v2-requirements-boundary)。
共享业务服务／Storage／Provider、当前元数据身份、逐项效果、审核／取消安全不被退出。
完整退役清单、支持范围和最终验收见 Slice55。

## Current program boundary

[Release](release.md) owns release lines; [Roadmap](roadmap.md) priorities/status; [Progress](progress.md)
accepted closures and deferrals. [SLICE.md](../SLICE.md) and [TASK.md](../TASK.md) own current work.
CURRENT journeys/contracts live in Product Experience/Architecture. Obsolete design images are
retained only in Git, not as current design or acceptance baselines. Accepted43–45 foundations remain;
the accepted Slice46 amendments below define
changed CURRENT behavior. The accepted Task Center filter correction is reflected in
`V2-OPS-001/003`; the accepted Rules presentation correction is reflected in `V2-RULES-001`
and current page/journey documents. Accepted Automation presentation and execution-record
outcome corrections are reflected in `V2-AUTO-001/006/007` and the current journey/architecture.
Prior Slice acceptance remains unchanged; standalone review records are reachable through
[TASK.md](../TASK.md) and Git.

Slice47 is PASS / CLOSED after independent A Final Review on 2026-11-03. The Task-only
requirements below are CURRENT, superseding the affected Job-based foundation wording. Prior
acceptance facts remain in Git and Progress; no old-task/cross-version upgrade or V1 support is added.

## CURRENT — Slice52 experience refinement (Slice52 PASS / CLOSED)

[Slice52](https://github.com/kentinya/mediaflow/blob/19a458eb6c1a6afb8693d2757755487a58213a4f/SLICE.md#closure-packet-and-a-final-review) 于 2026-11-08 经独立 A 终审
**PASS / CLOSED**，真实 Base `9aa6054e0a2f624b9fb5c0e0fa8d70b232a6cfa8` 至实现
`f5409da41191c6e4bbf238bb7def601229fc59dc`。下表为 CURRENT，旧 Slice 接受身份保持。
`V2-EXPLORE-015` 定义 `004/006` 的有界浏览与返回要求；
`V2-AUTO-016` 取消旧 Web 定义详情／后继草稿编辑入口的保留义务。
九个主页面的完整切换与读取接入均已交付，两种库刷新提示包含在内。
其余查询、权限、执行和历史边界保持。

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-EXPLORE-012 | 探索主内容不显示单独的页面标题，探索区域以可访问名称标识。 | 侧栏以「探索」标识入口，主内容从搜索和筛选开始。可用键盘搜索、在空结果时清除筛选条件或修改关键词、重试读取、加载更多或较早作品、退出详情。各操作的键盘焦点可见。 |
| V2-EXPLORE-013 | 探索整页协调美观，搜索与相邻控件对齐。 | 以相同视口的改前／改后完整页面及实际浏览检查层级、密度、比例、留白和字体／色彩一致性；不能只修错位或证明不溢出。搜索、筛选和网格与文件、媒体库、规则、自动化、任务中心采用一致的内容边界；搜索输入与按钮实际对齐，不显示只读文件搜索占位，账户操作保留。筛选紧凑，题材和原始语言标签随宽度换行，窄屏两列海报，校验／长文案可读。 |
| V2-EXPLORE-014 | 详情首屏可读，完整内容可滚动。 | 适配桌面、390px及矮视口；长名称／简介、有无图片、电影／剧集和加载／失败均可用。作品横幅只作卡片装饰背景，不占正文行；名称、关闭、评分／类型及简介开头在未滚动时可见，其余基本信息与外链可经卡内滚动抵达。滚轮／触摸／键盘能读到末尾，背景不滚；明暗／高反差图片、缺图／迟到不得降低文字可读性或移动正文起点。关闭／Escape／后退恢复条件、浏览位置、滚动、焦点及滚动条占位。 |
| V2-EXPLORE-015 | 浏览更多结果时页面长度保持可控。 | 复用单次至多 20 项的分页 API，在同一网格向下续载并按需向上回读。文档和渲染窗口有界，回收远处条目时保留眼前位置，先前和后续结果仍可访问。条件变化回新结果集起点，退出搜索／详情恢复位置；迟到响应不串上下文，失败保留成功范围并仅重读失败批次，真实末尾与服务上限可辨，缓存有界且鉴权隔离。 |
| V2-UX-014 | 全部九个主页面切换舒缓，没有突兀闪烁和非预期抖动。 | 覆盖切页过渡、实际读取及内容接入的完整过程，不能只改Shell或只验两种库。时长／透明度／缓动为调校参数，不指定毫秒数；消除明显闪白、干扰阅读的明暗突变、布局突兀推挤／非预期来回位移、错属旧页残留及重复淡入造成的突兀变化。正常目标页布局／高度差异、稳定占位及平顺替换允许，不能仅凭发生过几何变化或出现过占位判失败。快切、前后退及认证续转归属正确；同页不重播，交互／读取不等动画；不得为动画人为延迟或串行本可并行的请求，正常数据依赖、鉴权顺序及有限限流退避保持，reduced-motion静态可用。 |
| V2-UX-015 | 全部主页面读取反馈与内容接入平顺。 | 按各页实际读取状态处理；快速响应／缓存避免加载提示或骨架突兀闪出又消失，确有等待时稳定反馈并平顺接入，必要请求／失败恢复保持。不以出现过加载反馈本身判失败。两种库切页进入不再短暂闪出“正在刷新当前目录”；后台重读、手动刷新及操作后更新不因瞬时插入／移除刷新行而突兀闪灭或挤动列表，仅移到固定位置后仍突兀闪现不算修复。真实空／失败／权限／无Active可辨，不串库／路径／页面；只作必要呈现修正，不重设计其他业务或强制统一骨架。 |
| V2-AUTO-016 | 旧“打开”Web功能及其专属链路退出。 | 删除列表“打开”，名称为普通文本；旧 definition／editor 页面、路由、导航身份、入口和专属客户端依赖退出，旧地址普通未找到，无别名／重定向。历史页面返回合法列表／记录。保留现有新建／编辑卡及深链、保存／启停、复制／运行一次、执行记录／Task、未知请求核对和共享管理 API，不删除历史或扩展后端退役范围。 |

完整现行旅程见 [Product Experience CURRENT](product-experience.md#current--slice52-experience-refinement-slice52-pass--closed)，
技术边界见 [Architecture CURRENT](architecture.md#current--slice52-experience-refinement-slice52-pass--closed)。
首个 Task 由用户授权 A 代 B 规划，例外仅限规划；后续实施分别获授权，B 独立验收与
A 独立终审已完成。实际结果、非阻塞失败、复用和证据限制见 Contract／B Closure Packet。

## CURRENT — V2 Explore homepage (Slice51 PASS / CLOSED)

[Slice51](https://github.com/kentinya/mediaflow/blob/c0a02875e53f249f1ac7d22b9b667c6a453c87b9/SLICE.md) 于 2026-11-07 经独立 A Final Review **PASS / CLOSED**，原 Base
`214b69b1e64b24fc22068c2e1760cd1b0c6ac787` 至已审实现 `30c99f1bdcd9be2cb51ac82f78bc4b07eaea3113`；
更新后的 B Closure Packet 为 `e26b399c682e7c09f4e675b6ebe412f5adcf770a:TASK.md`。下列 `V2-EXPLORE-001–011` 全部为 CURRENT。
探索替换 V2 的 `REQ-WEB-002` 首页职责，明确探索请求可读取外部元数据／图片；其他页面的
无 Provider 副作用及全部媒体执行安全保持。用户明确授权 Dashboard Web／API／CLI 和专属
实现完整退出、无兼容，仅取消 `V2-TASK-005/014` 等在该垂直的 Dashboard 消费者义务。
共享统计／状态入口、耐久历史、冻结 V1 含义和旧 Slice 接受身份不变。

现行筛选呈现、来源入口及详情位置包含 2026-11-08 独立修正
[PATCH-20261108-1 的 B 验收](https://github.com/kentinya/mediaflow/blob/6220e369b4f8b7830a8a67ae9c8a6a3fd6e81134/TASK.md)；
页面标题删除、内容边界对齐及详情首屏阅读由同日
[PATCH-20261108-2 的 B 验收](https://github.com/kentinya/mediaflow/blob/2ed492b10a87e2d4a7de7279bb35fa740ba85d43/TASK.md)
确认，反映于 `V2-EXPLORE-012–014`。两次修正沿用既有 ID、查询及权限边界；
原 Slice51/52 Base、已审实现和关闭身份保持。

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-EXPLORE-001 | 探索成为 V2 默认首页，旧 Dashboard Web 直接退出。 | 侧栏“探索”、默认认证续转和页头一致使用 `/explore`，其他合法深链保持。旧 `/dashboard` 普通未找到，无旧页、重定向、别名、退役说明或兼容解析。移除旧页专属前端依赖／请求，保留仍被其他页使用的共享组件；API／CLI 和专属后端全退出见 V2-EXPLORE-011。 |
| V2-EXPLORE-002 | 提供 TMDB 电影／剧集的真实有界探索。 | 默认热门电影，两类型身份／查询分离；中文展示并诚实回退，标明来源。复用现有部署 Provider 配置／就绪条件，不专门建设或验收无业务 Active／无库独立启动；自然可用不刻意禁用，配置不可用时明确原因和恢复。 |
| V2-EXPLORE-003 | 有准确的筛选和排序语义。 | 类型、排序、题材、原始语言采用单选标签。原始语言标签取参考顺序与当前可用目录的交集，可换行，点同一项取消。最低评分滑条为 0–10 整数档，0 表示不限，拖动松手或键盘调整后生效。Web 以紧凑滑条和读数呈现评分。题材与作品类型匹配，语言不冒充产地。热度、评分、上映／首播日期排序作用于后端查询。API 保留年份、人数和显式评分的原语义，评分排序省略人数时默认最低人数 100，非法参数安全拒绝。 |
| V2-EXPLORE-004 | 搜索、续载及结果归属完整。 | 显式提交名称进入独立搜索态，展示真实支持条件；不携带不受支持的探索过滤／排序或用单页假装全量筛选。退出恢复原探索。按 V2-EXPLORE-015 在有界网格内追加或回读并按作品身份去重，结束状态明确，失败保留成功范围；条件变化进入新结果集，旧响应不能污染新类型／查询。 |
| V2-EXPLORE-005 | 海报网格可读、美观并可访问。 | 统一 2:3 海报，片名／年份始终可读，TMDB 评分与识别置信度分离，无评分不伪造 0。缺图占位，中文缺失诚实回退，长标题可完整获取；桌面自适应、390px 两列。新就绪海报在原槽位淡入，已显示过的海报直接呈现，键盘／reduced-motion 可用。 |
| V2-EXPLORE-006 | 作品详情与返回形成完整旅程。 | 同一 Provider＋作品类型＋ID 在当前页面打开协调稳定的居中详情卡，含可用图片、名称／原名、年份、评分／人数、类型、简介和基本信息；末尾为紧凑 TMDB 图标＋“在 TMDB 查看”的准确作品外链。非顶部打开、加载／失败／重读及关闭／Escape／后退／前进期间背景保持原位，返回保留条件、成功范围和合法焦点；不要求独立详情链接或刷新／重认证恢复该作品，其他既有页面的合法深链续转保持。 |
| V2-EXPLORE-007 | 各读取环节的适用失败可独立恢复。 | 仅覆盖所选读取链路实际可能的失败，不做环节与错误全组合。元数据 API 区分当前身份 401／403、Provider 配置／凭据失效、超时／429／5xx／畸形返回和真实空／缺失；上游凭据错误不清除有效 MediaFlow 身份。公开海报覆盖缺图／网络／CSP 加载失败，认证图片接口仅在采用时验证鉴权。重读失败范围、保留成功区域，无假空态或无限重试。 |
| V2-EXPLORE-008 | 外部元数据读取保持 Provider 分层和有界资源。 | 业务使用 Provider 抽象及内部浏览模型，复用部署凭据、HTTP 请求控制和缓存；不依赖 TMDB DTO，不把搜索词交 Parser，不改变整理策略／匹配分数。仅明确探索请求可调用 Provider；缓存／并发／分页／时间均有界，不新增账户、隐式 fallback 或持久媒体索引。 |
| V2-EXPLORE-009 | 图片来源可信、安全显示且缺图可恢复。 | 不锁定同源图片接口、代理或缓存，按实际依赖选最小实现；可受限加载 Provider 公开海报。精确限制可信来源和 CSP，密钥不进入浏览器／URL／cookie／持久存储。若新增服务端代理则验证来源、路径、重定向、私网拒绝、类型／大小／时间和现有权限；若使用缓存／对象 URL 则验证其边界与释放，不为未采用技术增加建设或验收要求。 |
| V2-EXPLORE-010 | 探索与媒体执行、拥有状态保持独立。 | 列表／搜索／详情／图片不读写媒体 Storage、不建 Task、不发布配置或授予执行权；不声称已入库／已订阅，不触发扫描／识别／整理／下载／播放／通知。其他任务、文件、自动化、设置及非重放语义保持。必要 TMDB 署名集中于侧栏“关于与鸣谢”静态卡，本地批准 Logo、完整声明及首页链接可达；不在探索底部或详情重复整块声明，卡片开关无 API／Provider 请求并保留原页位置与焦点。 |
| V2-EXPLORE-011 | Dashboard API／CLI 和专属实现完全退出，无兼容。 | 删除 `/api/dashboard`、`mediaflow dashboard` 的注册／分派／参数／help／渲染、专属模型／服务／repository 聚合及 runtime 注入。正常配置和合法身份下以通用未知路由 404、CLI help 注销／解析层未知命令和代码引用清理共同证明退出，不以非 200／非零退出或全仓字符串消失代替。无别名、410／说明页、空成功、替代接口或兼容；旧请求不额外触发 Provider／媒体／任务／配置业务，公共解析／鉴权／审计／日志／初始化允许。清理全部旧消费者，包括 V1 窄耦合和探针；共享统计／组件与持久历史保留，不清库或新增迁移。 |

完整旅程见 [Product Experience CURRENT](product-experience.md#current--v2-explore-homepage-slice51-pass--closed)，
技术契约见 [Architecture CURRENT](architecture.md#current--v2-explore-homepage-slice51-pass--closed)。
新源、推荐榜单、订阅／收藏、资源站搜索／下载／播放、演员／相似作品、完整季集浏览及
本地拥有状态都不在首期。Dashboard API／CLI 及专属后端退出已经用户明确授权，不再保留；
V1 只清理 Dashboard 消费者，不新增 V1 探索或其他 V1 修复／重设计。
详情独立深链／刷新重连恢复及无 Active 独立启动不作本次交付要求。图片实现由 B 按实际
依赖选择；T3 集成验证与实际出现 T4 风险时的重评遵循 Contract 和工作流，安全不变量保持。
非必需能力不作反向失败断言：自然支持详情刷新恢复或无 Active 运行时不专门禁用，
也不新增其建设／支持承诺。T4 根据实际安全影响判定，不以图片代理模块的有无单独判级。

## CURRENT — V2 dialog, readability and navigation experience (Slice50 PASS / CLOSED)

用户原八项 `V2-UX-005–012` 与后续自动化新建/编辑稳定性补充 `V2-UX-013` 均已交付。
[Slice50](https://github.com/kentinya/mediaflow/blob/214b69b1e64b24fc22068c2e1760cd1b0c6ac787/SLICE.md) 于 2026-11-07 通过独立 A Final Review **PASS / CLOSED**：原 Base
`6cd881f0311c9e53bfc6b0ab754bfbe9acefbfd0`，已审实现 `6b0927328a7bf0873faffce9cb38007fd4607764`；
B 最终包 `60798c3e50fdc62a6d46b6ee439e2406751ecfd3:TASK.md`。下表全部为 CURRENT；现有自动化卡片是共同视觉/
交互基准，各领域保留自己的模型与命令。旧参考图和旧 Slice 原始验收保持历史事实。

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-UX-005 | 用户第 1 项：任务中心点击任务名称，以弹出卡片打开任务详情。 | 原列表作为背景且不挤窄；遮罩、卡片层级和进出效果与自动化新建协调，详情按内容设计。既有任务深链、刷新/认证续转、返回及列表条件/页/滚动/焦点保留；打开/关闭不执行工作。 |
| V2-UX-006 | 用户第 2 项：任务详情人类可读、美观。 | 默认清楚呈现任务、流程状态、阶段/等待、进度、独立文件/附件结果和需处理项；来源/目标与现有动作易找。概览按流程状态→处理进度→文件结果分层，实际异常就近说明；可用取消在任务操作行，无可用操作时不显示空控制区。文件证据直接解释固定历史记录中的处理结果、来源/目标、识别/作品匹配、命名、分类及执行经过；技术标识/诊断可折叠，计划、日志/审计、导出和四类处理仍可达。长内容、窄屏、键盘、加载/错误可用；流程完成不冒充文件成功，不增通用技术失败恢复。 |
| V2-UX-007 | 存储查看、添加和编辑使用居中卡片，分开诊断与发布。 | 保留提供商字段与引用。查看先显示详情，仅按权限及精确 Active 自动只读检查；配置保存本地校验并原子发布。开卡、提交反馈和恢复见 [Slice 64](#current--storage-management-workspace-slice-64-pass--closed)。 |
| V2-UX-008 | 存储清单向下滚动加载，行内「更多」提供复制、启停和移除配置。 | 菜单锚定当前行，键盘和窄屏可操作。确认、引用保护及结果反馈见 [Slice 64](#current--storage-management-workspace-slice-64-pass--closed)。移除配置不删除媒体。 |
| V2-UX-009 | 用户第 5 项：删除文件/媒体库页的页内左侧目录树。 | 两页均移除目录树及占位，文件区利用释放宽度；全局导航侧栏保留。现有文件夹、面包屑、上一级/根目录、精确路径、刷新、视图和分页完成浏览，共享顶栏仅保留账户入口；不新增替代树或顶栏关键词入口，错误指引不引用已移除入口。 |
| V2-UX-010 | 用户第 6 项：改善文件/媒体库页编辑媒体库、删除媒体库的呈现。 | 两页库配置编辑/移除菜单及相应确认协调、清楚、美观，普通/危险操作可辨，覆盖编辑/删除媒体库。现有入口、权限、引用阻塞、取消/确认保留；移除配置保留物理文件，不变成条目 Delete 或强制修改引用。 |
| V2-UX-011 | 用户第 7 项：添加/编辑资源库、媒体库均为弹出卡片。 | 四个入口使用与自动化/存储协调的居中卡片，保留全部既有字段、准确回填、不可变编辑 ID、隐藏配置、checked Active Save、合法目录返回及禁用恢复。成功/无效输入/冲突/失败/未知状态真实，输入/核对保留；不创建/迁移/删除物理内容。 |
| V2-UX-012 | 用户第 8 项：各页面切换自然、美观，文件/媒体库未加载时以一致加载动画改善体验。 | 页面切换仅指现有 V2 左侧侧栏入口对应的主页面之间，覆盖全部现有侧栏主页面，按主页面身份判断；其他业务内容不重设计。同一主页面内的标签、详情子路由（含其深链）、切库/目录、开关弹卡及刷新/轮询不重播该整页动画，原有导航/返回/认证续转和合法局部动效保留，所选弹卡按各自要求协调进出。主页面切换无突兀挤压/闪白/旧页残留。两种库的库信息和目录读取按实际等待区域分阶段反馈、内容平顺接入；快速响应/有效缓存可直接显示内容，不强制占位播放或串行请求。未返回不能当空态，真实空/失败/权限/无 Active 可辨。保留同条件刷新内容，快速切库/路径不串响应，尊重 reduced-motion，不人为延时或重放命令。 |
| V2-UX-013 | 用户补充：自动化页新建与编辑弹卡打开稳定、不抖动。 | 两个入口均保留背景列表的滚动、宽度和合法上下文；叠层路由不默认回顶，滚动锁定保留实际滚动条占位并准确释放。权限/定义读取与完整表单使用协调的稳定卡片布局，不从矮空壳突然撑大重居中；不跳过真实读取、放宽提交权限或人为延时。覆盖打开中间帧、关闭/重开、页顶/已滚动、占位滚动条/无占位、慢权限/慢定义、失败/拒绝/缺失、桌面/窄屏和 reduced-motion；保留深链、认证续转、回焦、未保存/在途保护、精确保存和未知核对。仅停稳截图或标题 y 不能证明通过。 |

存储卡片和「更多」的现行合同见 [Slice 64](#current--storage-management-workspace-slice-64-pass--closed)；
原 Slice 50 与独立修正的验收保留在 Git。

后续[独立可读性/导航修正](https://github.com/kentinya/mediaflow/blob/db54158dbb5ee9df3b67c26f38999ba87ea6281a/TASK.md)已由 B 验收，细化上述任务正文、文件证据及加载接入呈现；自动化页头常驻刷新已移除，
局部读取失败恢复、必要读取和操作后更新保留。稳定 ID、原 Slice 接受事实继续适用。

这组 CURRENT 要求替换原任务侧详情、Storage 右抽屉及 Files/MediaLibrary 目录树/添加编辑抽屉的
所选呈现约束；旧参考图/旧 Slice 原始验收保持历史事实。沿用 `V2-UX-001–004`、当前
五态 Task/文件结果分离、四类恢复、配置/执行权限和非重放，不新增引擎/状态/恢复或设置。
自动化新建/编辑补充仅修正共享卡片的布局稳定性，视觉基准与已有业务字段/命令保持。
完整 [CURRENT 旅程](product-experience.md#current--v2-dialog-readability-and-navigation-experience-slice50-pass--closed)
与 [CURRENT 架构](architecture.md#current--v2-dialog-readability-and-navigation-experience-slice50-pass--closed)
共同解释现行行为；更早的 CURRENT 业务/安全契约在不冲突的部分继续适用。

## CURRENT — Storage Management Workspace (Slice 64 PASS / CLOSED)

Slice 64 细化 `V2-UX-007/008`，以固定离线稿的正式预览为视觉与交互基准；实际权限、数据、结果和恢复
由后端决定。保留本地校验、原子发布、精确 Active、现有 API 请求兼容性、审计和已受理工作的 pin。

- 清单按原始 ID 升序用游标逐批读取当前 Active，接近底部追加并保留已读行，末批停止。页面不显示翻页控件。
  不提供搜索、类型筛选或提供商计数。健康空 Active 显示「没有存储」与添加入口；不可用或不可解析的 Active
  显示配置不可用及配置排查入口。主清单明确读取失败时保留页头，只在列表区显示
  「暂时无法读取存储清单。」和「重新读取」；重读只发清单请求，等待期间保持失败态和按钮占位，
  成功恢复列表或空态。认证和权限拒绝仍走共享边界。
  六类存储保留四步表单，编辑 ID 不变，复制可改建议 ID 并保存为停用。
  OpenList 空根及 `/` 都按 `V2-STO-001` 原值往返。
- 七个入口的读取共用从触发起 8 秒的上限。前 0.5 秒静默，快读直接打开完整卡；慢读的「加载中」至少可见
  0.5 秒，再在同一卡切换。读取失败显示「加载失败」，超时显示「加载超时」；关闭后从原入口重开，迟到不换卡。
  查看先显示详情与引用，符合条件才只读检查；丢回执或不可安全重试时，重开仅核对同对象、同 Active 的更新证据。
- 六类配置提交最多发一次写请求。前 0.5 秒静默，慢时只由主按钮显示进度，已显示进度至少可见 0.5 秒。
  确证已发布时立即读回当前 Active。主按钮已显示进度时，满最短可见时间再退场。收卡后提示一次保存结果。
  退场期间保留原清单。收卡完成且读回成功后显示已核实的 Active。读回失败按
  [四页共用的恢复流程](#current--unified-four-workspace-card-readback-and-list-feedback-patch-20261215-1)处理。
  已挂起的读取不设独立超时，按在途等待。换版重建只在批次成功后推进，失败时保留旧表并
  为该阶段提供「重新加载」；全部批次验证同一 Active 后才整体替换。只有实际续载失败才显示该批的「重新加载」。
  确证未发布时说明原因和下一步。
  添加/编辑/复制通常保留输入；已明确拒绝且对象或复制源已移除时收卡并刷新当前页。复制源换版后由明确重读
  回填最新源设置，保留副本名称和 ID。版本冲突不静默提交。已知写入失败指引部署侧检查后在原卡再次保存。
  启停/移除最终确认前读不到当前配置则不提交；已拒绝时收卡并说明恢复。停用仅阻断启用的库，移除阻断全部库。
- 缺回执时，Web 仅在提交等待窗内只读核对原请求；当前同值和对象缺失不是证据。最终点击起 8 秒仍无确证则
  收卡，只提示「操作超时，请以实际页面为准」；刷新、重开不续查旧请求，不恢复旧草稿，不重放。过期会话与权限拒绝分流。

[操作旅程](product-experience.md#storage-management-and-root-recovery) ·
[发布与回执合同](architecture.md#storage-abstraction) · [验收](progress.md#latest-accepted-closure--slice-64)

## CURRENT — Notification Workspace (Slice 65 PASS / CLOSED)

Slice 65 细化 `REQ-NOTIFY-001/002` 的 V2 通知旅程，沿用 `V2-CONFIG-005` 的本地校验、
`V2-RUNTIME-002` 的接收方身份和 `V2-AUTH-005/010/011` 的认证与授权。固定离线稿的正式预览
是两主题的视觉与交互基准。既有 API 请求、审计及已受理工作的 pin 继续适用。
卡片地址和操作反馈见[四页共用要求](#current--unified-four-workspace-card-readback-and-list-feedback-patch-20261215-1)。

- Webhook 和投递记录两页签保留真实清单和详情。投递清单显示全部状态并用游标向下追加；旧链接的 `status` 忽略并以替换历史条目清理，慢读或续载失败保留已读行。
  Webhook 行内提供查看、编辑、测试、复制、启停和删除。需要读取的弹卡在前 0.5 秒静默，慢读显示「加载中」至少 0.5 秒后就地切换。
  加载、失败和 8 秒超时共用 194 px 高的紧凑卡和同一视口上限。失败或超时后可从原入口重开。
- 六类配置提交以明确意图锁定所见版本、动作和对象。编辑标识符固定，复制可编辑并固定停用。明确成功后提示结果并读回当前 Active。
  可修正的发布拒绝保留输入，整套校验拒绝在卡内说明原因。换版先核对，已变对象需重开。最终点击后 0.5 秒才显示主按钮进度，
  已显示的进度至少可见 0.5 秒后按结果交接。
  缺回执只在 8 秒窗内核对原请求，超时提示以实际页面为准。刷新和重开只读当前清单。缺少请求核对信息时不提交。
- 清单行签名测试绑定所见的已发布定义和版本。一次明确操作最多发送一个有界签名请求。
  结果区分未发送、接收结果和未获接收确认。回执未知时先核对接收端再决定是否重测。
  测试独立于发布与 Outbox。既有 API 签名测试合同继续适用。
- 人工恢复仅提供可恢复的死信重新入队和过期租约恢复。明确确认仅改变该投递，保持原 ID 和接收方身份。
  竞争后核对当前投递。回执未知保留未知，读回时重建统一清单已浏览范围，按原投递 ID 更新状态、位置和焦点，原行确实不在重建范围时才回焦邻近可用行，随后继续续载。
  清单读回独立报告慢读和读取失败，整体重试只发读请求。离开投递页或换账号时隔离旧读回。
  待投递状态保持对此前接收效果的不确定说明。Worker 只为仍持有的原租约写回结果。

[操作旅程](product-experience.md#notification-definitions-and-deliveries) ·
[通知架构](architecture.md#notifications-and-operational-logging) · [验收](progress.md#latest-accepted-closure--slice-65)

## CURRENT — Storage and Notification Command Feedback (PATCH-20261214-2)

[双页修复验收记录](https://github.com/kentinya/mediaflow/blob/56d2b10547027051d8552d746b439ce11f9b2a4d/TASK.md)
保留 `PATCH-20261214-2` 的结论。共用行为以[四页反馈要求](#current--unified-four-workspace-card-readback-and-list-feedback-patch-20261215-1)为准。
各页的操作和恢复见[存储管理旅程](product-experience.md#storage-management-and-root-recovery)和[通知旅程](product-experience.md#notification-definitions-and-deliveries)。

- 两页已有的成功后自动收卡操作，共享提交的进度已显示时从首次显示起至少保留 0.5 秒，
  再播放退场动画，动画结束后关闭卡片；快操作未显示进度时直接开始退场，不从回执起另等。清单可立即只读核对，
  卡内反馈维持到退场结束，随后由清单区展示读回结果。已显示进度的明确业务失败也按首次显示起的 0.5 秒最短可见时间交接，再按原入口显示失败或退场；
  快失败直接交接，未知结果沿用 8 秒确认窗。
- 存储管理提交明确 401 直接走正式登录。原管理员可恢复未放弃的表单，核对后明确保存；
  行内命令回清单重新选择。
- 两页表单核对保持背景稳定。卡内核对通过后提示「已核对当前配置」，可保存时回焦保存按钮，下一次保存由用户发起。
  存储普通保存失败浮层按通知页先聚焦浮层关闭按钮，关闭后回到对应错误字段或可用的「保存」。
  重复标识符采用统一卡内浮层，关闭提示后回到标识符，存储定位到第 1 步。两页有未保存输入时，主动关卡沿用放弃确认，
  继续编辑保留输入，明确放弃后清理输入并关卡。表单空闲时站内后退直接丢弃草稿并返回；刷新或关闭标签页直接结束本次表单会话。
  重开新建使用默认值，编辑读取已保存值，复制读取当前源设置及副本默认值。
  明确 401 的同账号表单接续在当前页面会话内处理。
  Web 新建和编辑卡退役签名测试，清单行签名测试和现有 API 继续适用。
- 存储管理收卡后的读回等待对齐通知页；保存已确认后，读到同版或更新的生效配置就按对象 ID 定位，
  保存结果仍以原操作证据为准。通知退场动画与成功短提示的位置对齐存储管理。
- 保存成功短提示仍在显示时，存储按通知页在打开下一张查看或表单卡时收起上一条提示。
- 两页保存后的清单位置按通知页。新建置顶、复制紧跟可见源项、编辑留在原位，按真实读回呈现。行高亮按存储管理
  淡出 560 ms。同一动作直接成功和从原回执核对确证成功均使用普通成功提示，当前清单单独呈现此后的配置变化。
- 通知删除后按存储管理在收卡和有效读回后播放 180 ms 补位，回焦下一项、上一项或空清单上的新建入口。减动效直接补位。
- 存储添加、编辑、复制沿用四步表单，最后一步的主按钮按通知页统一为「保存」。各页清单入口沿用现有布局。
- 存储表单按通知页在字段失焦后显示本地校验提示，保存锁定期间保留当前键盘焦点。两页完整表单打开后初始焦点在右上角关闭按钮。
- 通知编辑按存储管理允许原值保存。有权限且配置合法、基线可用时，用户点「保存」走现有校验发布和反馈。
- 通知表单遇到版本冲突或新配置明确无法生效时，按存储管理在表单上方的浮层提供「重新读取」，保留输入，核对当前配置后再明确保存。
  等待时保持「重新读取」文案，用户可再次发起只读核对，当前卡采用最新一轮结果。
  通知查看、新建、编辑、复制的加载中、加载失败及加载超时紧凑卡同时提供右上角和底部关闭入口，查看小卡初始聚焦右上角关闭按钮。
- 通知「查看定义」和「查看投递」卡移除整个「诊断信息」折叠区及其手动重读入口。开卡读取当前定义或投递并展示主要字段，
  投递详情继续提供可用的恢复动作，清单行继续展示诊断信息。
- 存储管理加载中、加载失败及加载超时小卡按通知页统一为 194 px 高，矮窗按可用视口收缩。
- 两页从清单打开查看、编辑或复制卡时，若对象或复制源已移除，失败小卡说明缺失原因，同时开始重读各自清单。失败小卡显示和退出期间保留旧列表，
  收卡完成后才呈现重读结果。
- 存储首次清单慢读按通知页使用文字等待提示，快读直接呈现清单。
- 通知复制源换版后，在原卡回填最新设置并保留副本标识符。Webhook 定义清单按存储管理的方式有界续载，
  批次限定同一生效配置，尾批失败可只读重试。通知开复制卡按存储管理在与复制源同版的当前配置核对建议 ID，
  覆盖已读清单外的占用，预填可编辑的可用 ID；保存时后端校验唯一性。
- 两页在启用、停用、移除／删除开卡时只读核对当前配置和操作资格，启停确认卡初始聚焦右上角关闭按钮。最终确认按通知原路径，
  用卡内核对过的版本直接提交，后端在写入时核对版本和权限。提交等待期间拦截浏览器站内后退，结果交接后恢复返回。
- 普通整表重读失败时，通知按存储管理在清单区显示失败和「重新读取」，重试成功后恢复当前清单。续载失败仍在尾部重试失败批次。
- 已知成功后的清单读取失败时，每个已确认的结果安排一次静默只读。手动重试每次点击只读取一次。
  行内配置操作超时未知时，收卡后保留清单，
  由用户明确刷新或重开。Webhook 的查看、新建、编辑、复制均在清单网址开关，保留同账号认证恢复。
- 通知配置命令的请求身份只由当前页面的提交状态持有，会话存储不可写时仍可提交。原请求的确证继续受 8 秒窗约束。


## CURRENT — Unified four-workspace card, readback and list feedback (PATCH-20261215-1)

独立修复 `PATCH-20261215-1` 已通过 B 验收。适用范围为整理规则、存储管理、通知和自动化。
[验收记录](https://github.com/kentinya/mediaflow/blob/21984d10e644bfc39be205e40165dddebef08ca5/TASK.md)
保留暂缓的键盘焦点问题。Slice 64、65、66 的原验收结论不变。
[操作旅程](product-experience.md#清单加载保存和重试) · [共享机制](architecture.md#shared-workspace-feedback)

### 列表读取与操作反馈

| 场景 | 显示和交接 |
| --- | --- |
| 首次进入、整页刷新或从系统设置返回时没有有效清单 | 保留导航、页头和适用页签，切页不淡化整块正文。只在清单区等待，满 200 ms 才显示提示，最短可见 400 ms，含 180 ms 淡入。内容到达立即可用，提示在实测高度内独立淡出。任务中心的主清单和问题清单也复用此首屏规则。 |
| 已有同账号、同条件的有效清单 | 后台重读期间保留内容、位置和操作。快读不继承上一轮提示。其他页面沿用原时序。 |
| 查看、新建、编辑、复制、配置确认、运行一次确认和目录选择 | 500 ms 内读完直接打开。仍在等时显示「加载中」至少 500 ms，在原卡切换。失败显示「加载失败」，8 秒超时显示「加载超时」。小卡底部提供「关闭」。出现前按 Esc 取消，出现后按 Esc 退场。 |
| 最终提交 | 点击立即锁定并发送一次。500 ms 后仍在等才显示主按钮进度。进度从首次显示起至少可见 500 ms，成功和明确拒绝均按该时长交接。请求与必要读取立即执行。 |
| 配置提交已确认成功 | 立即读回当前清单。退场时保留原清单，收卡后提示一次结果。读回未完成时拦截旧清单操作，收卡满 200 ms 仍在等才显示「正在读回清单」。 |
| 确证成功后首次读回失败 | 显示「清单读取失败」和「重新读取」。1 秒后静默补读一次。手动重读立即接替，先前响应失效。再失败只提供手动重试。所有重读只读清单。 |

首读或普通整表重读明确失败时保留页头和适用页签，清单区提供「重新读取」。无法确认资格时禁用添加。
执行记录在同条件重读失败时保留有效行、展开项及只读恢复入口。续载失败保留已读行，在尾部重试失败批次。

### 清单地址、输入与提交

- 清单内打开、切换和关闭卡片保留清单地址。规则的 `view` 和通知的 `card=view` 不再打开详情。
  通知下的旧详情路径 `webhooks/$id` 和 `deliveries/$id` 显示普通未找到。
  规则编辑 `/rules/edit/…`、自动化新建与编辑 `/operations/automation/lifecycle` 及其编辑子路径、
  通知下的 `webhooks/new`、`editor/…` 和 `copy/…` 仍可直达。打开后以当前清单地址替换历史条目。
  投递详情和恢复确认留在投递清单，关闭后回到原位置。
- 字段失焦显示必填或格式提示，修改后清除该字段错误。仅有这类错误时「保存」或「下一步」仍可点击。
  点击后重新校验，未通过则留卡定位字段，不发写请求。
  可编辑 ID 由后端判断是否重复。拒绝后保留可修正输入，每次明确保存最多发一次写请求。
  主动关闭有改动的表单遵循[放弃确认](#current--form-discard-confirmation)。空闲时后退或刷新丢弃输入。
- 开卡读取收到明确的 MediaFlow 401 时提示「登录已过期」并立即进入正式登录页，登录后回清单。已有输入的表单核对收到 401 时保留输入，
  提供「重新登录」。策略和自动化草稿只用于当前页面会话的同账号登录接续。整页刷新不恢复草稿，换账号清除旧输入与结果。
- 规则、策略和存储最终确认时直接提交已核对的版本，省去额外的配置 GET。后端复核权限、版本和引用。
  规则保存、启停和移除使用对应的
  `recognition-configurations/submission` 或 `objects/submission` 核对原请求。配置写入从最终点击起共用 8 秒窗口。
  同值、对象缺失、其他请求的回执或查无记录均不足以确证。超时只提示「操作超时，请以实际页面为准」。
  已发出的写入仍可能完成，刷新只读当前状态。签名测试、投递恢复和运行一次按各自的效果证据判断。

### 滚动续载与定位

- 四页配置清单按原始 ID 升序排列。正常读回后，新建置顶、复制紧跟可见源项、编辑原位。
  刷新清除临时位置。副本未经刷新再编辑仍保留原位置。读回确认源已移除后按刷新顺序排列，未加载到源项不能证明已移除。
  按 ID 定位、就近滚入视区并回焦。首次匹配保存结果的行高亮 560 ms，另一会话已改动、移除或重建时显示当前事实，
  避免误亮。读回失败后恢复、刷新与续载不重播高亮。移除后下方实际移动的行用 180 ms 补位，减动效直接完成。
- 同账号从系统设置返回原历史条目和页签，规则、自动化任务列表和投递记录先显示已读范围，立即从头重读至原批次，
  保留最新阅读位置。新访问、整页刷新、重新登录和换账号隔离旧读取。
- 规则五个页签由游标续载。`limit` 为 1–100，默认 100。下一批只取严格大于 `after` 的原始 ID，保留中文、标点和边界空格。
  非法组合返回 400。识别清单返回当批 `items`、`active`、`canManage` 和续载信息。策略分页指定 `family`，
  保留全局统计、就绪信息和权限。编辑及复制投影携带同版表单依据。换版从首批重建已读范围，保存后按精确 ID 补齐
  范围外的同版行，续载去重。
- Webhook 按原始 ID 续载。投递记录显示所有状态，旧链接的 `status` 通过替换历史条目清除。
  Web 首批只读一次 `/api/notifications?limit=20`，后续按游标追加。独立 API 调用方仍可按状态查询。
- 自动化任务列表按 `sort=id&limit=20` 读取。执行记录保留筛选、授权范围内的总数和原排序，首批 20 条。
  向下滚动按 `next_cursor` 追加并按 `recordId` 去重，保留展开详情、焦点和位置。末批停读，页面不显示翻页控件。
  切换或清空筛选、切回页签、刷新、重新登录和设置返回均从无游标首批读取，隔离迟到响应。
  游标失效时按当前条件重建已浏览范围。Web 回跳忽略旧 `cursor/dir`，API 保留双向游标与错配拒绝。

## Automation forms and direct Run once — CURRENT (Slice49 PASS / CLOSED)

[Slice49](https://github.com/kentinya/mediaflow/blob/6cd881f0311c9e53bfc6b0ab754bfbe9acefbfd0/SLICE.md) passed independent A Final Review on 2026-11-05, from original Base
`02fb77dd713bad4dd51c29b6cfc5556ddd6d5b4e` through implementation
`9d6b78147d90b950ed2333f9747facc77bf0391a`. Correct confined sources, direct list Run once,
shared creation/editing and optional enabled creation are CURRENT. The implementation uses one
atomic checked creation publication. `V2-AUTO-013` changes the V2 disabled-only **create** result of `V2-AUTO-002/010`
and the accepted creation-card journey; copy still starts disabled without inherited authority.
`V2-AUTO-014/015` refine the existing `V2-AUTO-001/002/004/011` experience without new execution
authority. Frozen V1 and all prior acceptance facts remain unchanged.

[Slice 66](progress.md#latest-accepted-closure--slice-66) established the two tabs and five card entries.
The [shared feedback requirements](#current--unified-four-workspace-card-readback-and-list-feedback-patch-20261215-1)
govern current timing, list order and scrolling.
Execution authority and completed/uncertain non-replay rules are unchanged.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-AUTO-013 | Creation offers explicit optional enablement, and later enable/disable remains available. | The Chinese enable control defaults off; omitted create input remains disabled and invalid truthy values cannot enable. One form submission completes the selected result in normal success, using either atomic publication or safe composition of existing checked create/enable commands. Current configuration management/activation and scheduled execution permissions, exact scoped intent, audit and publication limited to the submitted definition remain. After creation, the edit card supports explicit enable/disable regardless of the initial choice. Each rejected command preserves its prior Active; if composed steps create the definition but enablement fails/becomes unknown, show that real state, retain its ID and original intent, and reconcile the actual submitted step before further commands. No duplicate creation, blind unknown replay, silent downgrade or false full success. Copy stays disabled; publication itself admits no Task/Run once, and Scheduler follows the saved schedule. |
| V2-AUTO-014 | Ordinary creation, saved-definition editing and an editable Copy card share the Chinese form interaction in the list context. | Share fields, validation, a bounded directory picker, interval units, daily/weekly time choices, advanced Cron/timezone, limits, keyboard focus and narrow-screen layout. Frequency changes keep the selector in place and transition the fields without loading UI. Show only the first backend-calculated time on one line; it appears without resizing the form and stays in place when enablement changes. Respect reduced motion. Editing preserves identity and exact saved values, including arbitrary legal Cron and fractional intervals; diagnostics are not ordinary operator chores. Copy opens prefilled from the read-only copy candidate, allows ordinary field edits, keeps the new identity immutable and remains disabled, and publishes only from one Save. Each edited Copy submission retains a request identity with its frozen candidate; reconciliation binds that request, principal, source, Active baseline and copy ID, reports the candidate name from committed evidence, and reads current saved state separately. An empty snapshot or copy ID alone is never proof of non-publication. Remove edit Run once buttons; the editor retains enable/disable after creation. Correctable refusal keeps the input; a removed target or source closes the card without publishing and reads back the list. Confirmed Save closes before a matching current row highlights. A conflict requires an explicit read of the current configuration and an explicit new Save if the target or source is unchanged; otherwise reopen. Removal retains its separate list confirmation and reference-safe authority. |
| V2-AUTO-015 | The definition list opens one Run once confirmation and admits only from the explicit confirmation, with correct confined scope and transient feedback. | `运行一次` binds the exact observed saved definition/principal/request/pin and shows task name, ResourceLibrary, source scope and min(configured limit, 100); Cancel is the initial focus and no request is sent before `确认运行`. Backend analysis/planning/checks remain unchanged. A changed definition is reread for review, never silently replaced in the submitted command. Accepted feedback is a non-focus-stealing `已受理` toast without a Task link. Definite refusal uses one short reason after closing; the presentation distinguishes queue-full and removed-task refusals from version conflict. The editor has no Run once entry. Disabled definitions remain runnable with manual execution permission without enabling/advancing the schedule. Trusted source composition/consumption agree for whole-library/subdirectory and empty/nonempty nested roots. Unsafe scope/pin mismatch, or directory read failure preventing full enumeration/incomplete/overflow scope cannot become healthy empty or first-N execution. Individual file read/processing failures keep independent outcomes under V2-TASK-012–014. Retain stability, bounds, source ownership, authority, request deduplication, principal-scoped lookup within the submit window, native four-type recovery and completed/uncertain non-replay. Admission is not file success. |

New, Edit, Copy, Remove and Run once, plus the in-form directory picker, reuse shared
opening feedback: reveal `加载中` after 0.5 seconds if pending, keep it visible at least 0.5
seconds, and hand over in place. Definite failure shows `加载失败`; a read still pending at
eight seconds shows `加载超时`. Close and reopen from the original entry without losing the list or
picker's form context. Duplicate clicks do not restart the deadline; abandoned reads do not return.

All five submissions send and lock immediately. Slow submissions show primary-button progress
after 0.5 seconds for at least 0.5 seconds once shown, without delaying the command or required reads.
Read only the exact original request's evidence within eight seconds. Never infer publication or
admission from missing evidence or from the list alone. If unresolved at the deadline, close and
show only `操作超时，请以实际页面为准`. Ignore late responses in the UI; refresh reads only current
state, without looking up or replaying the old command. Distinguish historical publication from
current readback. Expired sessions and denied permissions follow separate recovery paths.

The definition list appends bounded batches on scroll and keeps the 10,000-definition cap.
A new definition temporarily appears at the top. A copy follows its visible source. Editing
preserves position. Refresh restores ascending ID order. Execution records keep their filters and total and
append bounded batches on scroll using the API `next_cursor`, deduplicating by `recordId` without
page controls; expansion, focus and position survive appends, failed tail retries only that batch,
an invalid cursor rebuilds from the first batch and old `cursor/dir` Web parameters are ignored.
The API keeps bidirectional cursors and rejects mismatched scope/direction. Row expansion reads
flow and file results without admitting or recovering work. Read failure is not an empty
inventory or evidence of any write outcome.

The accepted [standalone UI correction](https://github.com/kentinya/mediaflow/blob/8a37d1a17526347116df528dcba0467f0fdfe766/TASK.md)
introduced adjacent Copy and Edit and the compact enable switch. The CURRENT Web journeys below
supersede its earlier copy edit link, manual receipt checks and definition paging, without changing
exact-source Copy, publication authority or the original acceptance record.

The [CURRENT journey](product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)
and [CURRENT architecture](architecture.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)
define the accepted behavior. Five-state flow, independent file outcomes and the due-plus-Run-once
rate under `V2-TASK-012–014` / `V2-AUTO-012` remain unchanged. Original acceptance facts and the
Contract's deferrals remain; this is development acceptance, not a release or deployment.

## Task flow status and Automation success rate — CURRENT (Slice48 PASS / CLOSED)

The user selected this amendment on 2026-11-03 and authorized the remaining Task48.2 on 2026-11-04.
[Slice48](https://github.com/kentinya/mediaflow/blob/02fb77dd713bad4dd51c29b6cfc5556ddd6d5b4e/SLICE.md) passed independent A Final Review on 2026-11-04, from original Base
`ba84272721961c970f1eb85d616a0d129523ab92` through implementation
`a80015e2f7d46e3ad1b8f7b14c453d1030e62104`, including the A48-01 correction.
These CURRENT requirements amend the V2 aggregate realization of
`REQ-TASK-002/003`, affected completed/recovered wording in `V2-OPS-016`, and the rate portion of
`V2-AUTO-005`. They also amend `V2-AUTO-006` so execution-record Task results/status filters use
the same Task flow state as Task Center, with file results independent. Original times, attempts,
file/effect history and all unchanged safety remain.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-TASK-012 | Task has five current flow states: pending, running, completed, failed and cancelled. | Flow state is independent of stage, waiting reason, queue eligibility, file/attachment/operation result and read availability. Partial-success and paused are not current Task states; Pause remains retired. Required human/machine work stays unfinished, with visible waiting. Missing/unreadable Task-state truth is unavailable, not a fabricated sixth status or a guessed valid state; missing file results remain independent. Shared Task consumers, including ordinary-file aggregates on both library kinds, use this vocabulary without replacing their per-operation results or queues. |
| V2-TASK-013 | Only failure of the Task flow itself makes the Task failed; ended file-processing technical failures count as completed. | Normal closure and ended file technical attempts yield completed regardless of failure/partial/skip/ignore/individual cancellation, unknown effects or missing formal file Results. Actual file results, effect verification and remote-stop proof are not completion gates. Keep known steps/failures and missing-result truth; do not invent success. Required human steps, genuine remaining machine work and a locally executing call remain unfinished; a stale marker from the ended failed attempt alone does not keep Task running. Incomplete scope/root discovery, broken required context/relations or fatal Task orchestration still fail the Task, never inferred merely from a file failure or absent Result. Persist Task closure under existing fences; absence of a file Result alone cannot retain an ended Task's ordinary queue slot, while live-effect protection and uncertain non-replay remain. Task-status publication failure preserves last durable truth. Explicit safe cancellation remains distinct. |
| V2-TASK-014 | All affected consumers distinguish flow completion, file outcomes and real recovery. | Task Center's eight views/counts/detail, Files local ordinary-operation status, API, logs, exports and existing Task-status consumers expose consistent flow state and independent processed/success/partial/failure counts. Completed means the flow ended, never all files succeeded or an uncertain effect was verified. Four-type waiting/decision/analysis/summary/explicit continuation remains in the same Task; completion alone neither clears a business problem nor proves recovery success. Legal explicit continuation may re-enter the current Task without replacing original outcomes/pins or creating generic technical/attachment retry. Latest formal file failure/partial still drives automatic history exclusion and new-manual warnings even when Task is completed. |
| V2-AUTO-012 | Automation success rate and execution-record Task results use Task flow outcomes. | The authorized cohort includes Scheduler due AND the Automation definition's Run once; Files manual organizing and ordinary file operations are excluded from numerator and denominator. Rate is completed/(completed+failed); cancelled and pending/running Tasks are excluded from numerator and denominator, and no completed/failed Tasks or unavailable evidence yields no percentage, including all-cancelled cohorts. Cancelled Tasks remain in records/admitted/all-ended counts, outside active counts; rate explanations/validation must distinguish the all-ended count from the rate denominator. Each original Task counts once through legal same-Task continuation. Remove successful-primary/all-file/attachment/effect-certainty/Result-presence predicates and frozen file-derived stage substitution. Task completed under V2-TASK-013 counts as success, including file technical failure with unknown effects or no formal Result. Records/status filters/counts use the same current Task flow state as Task Center within their own authorized population; API paging keeps its bidirectional cursor contract and the Web list appends on scroll under the same authoritative filters; ten failed files can coexist with completed flow. Preserve original times/attempts/file effects, compact read-only records, truthful file/no-work/exclusion evidence, local-month/timezone and unavailable states. Missing file results are not missing Task truth. This amends V2-AUTO-006 result/filter meaning without new recovery controls or history rewriting. |

Fresh initialization/new work/same-version restart must preserve the new flow and independent
results. Old-task/status conversion, cross-version upgrade/rollback, data clearing and history
relabelling are not selected. The [CURRENT journey](product-experience.md#current--task-flow-status-and-automation-success-rate-slice48-pass--closed)
and [CURRENT architecture](architecture.md#current--task-flow-status-and-automation-success-rate-slice48-pass--closed)
define completion/failure boundaries; the committed Slice owns scope and proof.

## Unified Task scheduling and organizing — CURRENT (Slice47 PASS / CLOSED)

**2026-10-31 user amendment:** Organizing AND ordinary-file operations (including Copy/Move)
retire Pause and resume-from-pause across Web/API/CLI and live dedicated dispatch. This supersedes
REQ-TASK-004 / V2-OPS-007 and affected CURRENT/TARGET pause requirements. Cancellation remains
cooperative and preserves completed/uncertain effects. Four-type organizing decision/analysis/
summary/explicit continuation, human/stability waiting and fences remain. The user confirms no
currently paused organizing Tasks: do not build a pause migration, restoration or compatibility
executor. Existing history stays readable without deletion, false relabelling or automatic replay.
The retirement is accepted under Slice47 AC-19 / V2-TASK-007.

The user authorized removal of the independent Job system on 2026-10-30 and granted A scope
authority. [Slice47](https://github.com/kentinya/mediaflow/blob/ba84272721961c970f1eb85d616a0d129523ab92/SLICE.md) records implementation boundaries, persistence and final acceptance.
One organizing work is one Task, its TaskItems and corresponding Results. Automation Definitions
remain reusable configuration; occurrence records remain idempotency/history evidence, not work
queues. These requirements replace the V2 Job-object realization of `REQ-TASK-008`, Job-emitting
`REQ-SCHED-003`, Job-specific queue/readiness/settings terminology and Job/Task joining in affected
`V2-OPS-002–005/007/008/014/016/017` and `V2-AUTO-004–008/010/011`. Existing authority, UX and
data-preservation obligations remain. Old tasks/Job conversion and cross-version upgrades are excluded;
fresh initialization, new-work history and same-version reopen/restart remain required. This does not
exclude failed/partial history generated by supported work or immutable configuration readability.
V1 is unsupported; its frozen definition and prior accepted implementation facts remain historical.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-TASK-001 | One organizing Task owns admission, scheduling, processing and the complete work identity. | Manual, due and Run once each admit one pinned Task before business readiness. Task owns bounded queue eligibility, claim/heartbeat/staleness, cooperative controls and fenced publication. Per-source TaskItems retain their own stage/checkpoint/results; no independent Job or renamed competing queue/lifecycle remains. Human-waiting work is not repeatedly claimed or counted as new execution parallelism. |
| V2-TASK-002 | All organizing triggers use the same application engine and policy pipeline. | Inputs carry source intent, trigger, limits, immutable pin and applicable authority. Manual exact summary/selected confirmation, checked Enabled scheduled intent and explicit one-run intent retain their existing meanings. Scheduler atomically admits Task plus occurrence/due evidence without choosing policies or mutating Storage. Preserve configured filtering, attachments, bounds, real stability and Run once's existing ceiling; no independent grant or second initial Automation confirmation returns. |
| V2-TASK-003 | Recovery and continuation reuse the existing four business flows in the same organizing work. | Recognition, Metadata, Classification and Conflict keep existing decisions/checkpoints, source validation, analysis, exact summary and explicit continuation. Keep the Task identity and exact per-file source/version/pin lineage; internal TaskItem IDs may be reused or versioned with explicit durable links, preserved IDs/history, truthful counts and supported links. Only proven-safe remaining work runs through existing permitted boundaries. A dispatched mutation without durable outcome proof remains uncertain; timeout/lease expiry/restart or a missing Result never proves no effects. Preserve attempt/result identities and history inside supported same-version work. Save/analysis grants no effects; no successful/uncertain replay, consumed-authority renewal, fifth type, second recovery system or every-crash seamless-continuation promise. |
| V2-TASK-004 | Job removal preserves new-work data and execution evidence across same-version reopen/restart. | Fresh initialization → submit new work → same-version reopen/restart preserves Task/item/attempt relations, pre-start/active/waiting/terminal states, continuations, pins, requests, occurrences, authorization consumption, audit/logs and primary/attachment effects. Use exact durable links; no guessed merge, lost evidence, fabricated success or implicit replay. Initialization/reopen failures preserve existing durable state and do not present an incomplete database as ready; existing schema/claim fences remain. No old-task/Job conversion, cross-version upgrade/rollback or mixed-version writer interoperability is required. The exclusion permits no user-data clearing or retired-product restoration. |
| V2-TASK-005 | Operator and administrative capabilities consume Tasks without redundant Job surfaces. | Task Center keeps its eight organizing views/four-type union and consistent server paging/counts; Files keeps exact readback/confirmation and local ordinary work. Automation definitions and records/metrics, System Settings runtime fields, logs/export and readiness remain complete. Original execution outcomes/times stay distinct from later handling. Remove Job collections/submission/control/stale-requeue APIs/CLI/frontend; current Web and API capabilities use existing safe Task equivalents. Retained links resolve read-only to proved same-version Task/history or bounded unavailable/denied evidence, never execution; no old-Job mapping layer is required. |
| V2-TASK-006 | The refactor completely removes the live Job model/schema/queue while preserving execution safety. | Fresh/same-version reopened runtime, source, installed package and container contain no redundant Job table/index/FK/domain/repository/dispatch or parallel writer. Immutable configuration remains readable without digest/pin rewriting or a Job executor. RBAC, explicit effect intent, immutable pins, source ownership/confinement, claim/lease/fences, zero-mutation analysis, C→A identity and OrganizerExecutor-only mutation remain; test real native journeys, fresh initialization and same-version restart, not only renamed models. Old-task and cross-version upgrade gates are excluded. |
| V2-TASK-007 | Retire Pause and resume-from-pause for organizing and ordinary-file operations under the user scope change. | No Web/API/CLI action or dedicated live dispatch remains; old commands are refused without effects. Keep safe cancellation, four-type organizing continuation and readable history. No dedicated paused-organizing migration/restoration system is required. |
| V2-TASK-011 | Three shared runtime settings live in System Settings; retire the unused stale-age parameter. | Use the existing System Settings page as the ordinary editor; remove Automation's settings tab/form and safely redirect its old links. Retain existing keys for shared organizing capacity 1–10000, shared Worker idle polling (including ordinary asynchronous file work), and Scheduler polling for due Automation definitions only. All organizing entrances and same-Task machine-work re-entry share atomic capacity/authority checks; ordinary copy/move/delete retain their existing admission rules. Three-field checked Save preserves unrelated settings, explicit overrides, exact publication/adoption evidence and execution pins. Remove staleJobAgeSeconds from editable/effective/default contracts; existing immutable documents may retain it and remain readable with it ignored, without digest/pin rewriting. Field edits to the retired parameter fail with zero publication. Preserve current heartbeat, per-runner claim expiry/renewal and Provider/Storage call timeouts; add no no-progress observer, whole-Task timeout or automatic uncertain replay. Keep one engine/scheduling authority, source fences and backend-proven provenance; no new page/store/queue/parallelism. |

**2026-11-03 settings amendment:** the user selects System Settings for the remaining three
fields and deletes the stale-age parameter while retaining current judgments. `V2-TASK-011`
replaces the prior Automation-only boundary and intermediate four-field/no-progress-observer
plan, and amends `V2-AUTO-001/007/008` below. This is accepted CURRENT behavior; historical43 acceptance remains unchanged.

Each applicable scheduling bound counts a Task with pending machine work or an active
Worker stage once, including discovery/analysis/execution and machine-timed stability waiting.
Wholly human-waiting work with no queued/claimed machine work uses zero slots;
a cancellation request alone does not release a slot while work/a call remains active. Re-entry is
capacity-checked atomically. A queue-full refusal preserves an existing Task's waiting state,
choices/summary/results, consumes no authority and registers no automatic continuation; an explicit
later retry rechecks normal authority/freshness. A full due tick does not create an occurrence or
advance due state. Decision Save needs no slot; exact admitted duplicates reconcile without another
slot. One system allowance covers manual, due/Run once and same-Task machine-work re-entry;
ordinary asynchronous file work keeps its separate existing admission rules. Source ownership and uncertainty protections
survive slot release. Capacity is not Worker/thread parallelism. Job-named settings in historical
published snapshots must remain reproducible; adopt Task terminology/semantics through compatible parsing or explicit checked
successors, never by changing an old revision/digest. No unrelated ordinary-file queue, notification
delivery or supervision redesign is selected. Full outcomes/evidence are in the committed Contract.

## Source-dependent failed-history admission — CURRENT (Slice47)

Accepted user-authorized CURRENT behavior. `V2-TASK-008–010` supersede only the
affected history-refusal and standalone CLI retry realization in `V2-TASK-002/003/005/006`,
`V2-OPS-016/017`, `V2-AUTO-004`, `REQ-TASK-004`, `REQ-RECOVERY-006/008/009` and related
non-replay wording. Same-Task automatic/uncertain replay remains prohibited; this permits a new
explicitly warned manual organizing request without rewriting its predecessor's results or authority.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-TASK-008 | Definition-driven new organizing excludes versions whose latest formal organizing outcome is failed/partial. | Due and Run once find that latest applicable outcome from complete matching history by canonical Storage/path and comparable version, not enclosing Task outcome or a recent arbitrary page. Exclude failed/partial, including zero-effect failure; a later manual success removes this failure-based exclusion without deleting old records. Independent free sources still run. Durable reasons/counts preserve truthful no-work/skipped outcomes and complete traversal limits. Browsing, tests, analysis-only and exclusion records do not supersede formal outcomes; real replacement is new content. Other terminal states are not added to this exclusion. |
| V2-TASK-009 | New manual organizing admits failed/partial sources with a clear Web history warning and ordinary exact confirmation. | Files direct/folder/mixed selection includes partial/unknown effects without a permanent history-only veto. Show the applicable result and available effects/source/target before existing selected confirmation; no verification page or routine checkbox. Items still queued/processing without a terminal outcome retain normal mutual exclusion; an item already failed/partial is not reclassified active merely by parent Task running or an old unknown marker. User checks Storage and starts new work under current configuration and normal conflict/destructive rules. Necessary lock/claim/fence/current-state updates are allowed while recorded outcomes, Results, pins, steps, unknown evidence and original run times remain factual. No remote-completion proof/detector or attachment recovery is required. The general CLI is retired under Slice 58. Retained entrances keep their existing authority and readback. |
| V2-TASK-010 | Remove the independent tasks retry-failed CLI entrance; use new organizing and existing four-type continuation. | Parser/help/dispatch/exclusive helper code and installed consumers no longer expose retry-failed or aliases. Old input fails normally before work/Provider/Storage/authority consumption. Keep scoped zero-mutation analysis, ordinary organize, shared ignore/audit, four-type decision→analysis→summary→confirmation and immutable original Results/pins/Automation records. No hidden fallback, second recovery system or automatic replay is introduced. |

Explicit user boundaries carried forward: no old-task/cross-version upgrade scope and no supported
V1 product. Fresh/new-work and same-version reopen/restart safety remain. [Slice47](https://github.com/kentinya/mediaflow/blob/ba84272721961c970f1eb85d616a0d129523ab92/SLICE.md)
RO-6/AC-20–25 own the proof boundaries; prior accepted implementation facts remain in Git.

## Slice46 authorized amendments — CURRENT

The following stable amendments select readable actions, organizing-only Task Center, earlier Files
manual admission, local ordinary-work feedback and enable-to-execute/real Run once. [Slice46](https://github.com/kentinya/mediaflow/blob/5144ab1fc2344b06194969cc2c496835729664c0/SLICE.md)
owns full scope/acceptance and retained stability behavior; Product Experience owns complete journeys.
A reviewed the full immutable Base..Implementation Head and closed Slice46 on 2026-10-29. Prior
independent-grant, all-folder-suffix and no-wait planning variants remain superseded; they are not
current behavior.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-UX-004 | Shared V2 actions are readable and usable across both themes, including Entry. | Primary, secondary, danger, link, icon and dialog actions preserve readable normal, hover, focus, busy and disabled states and keyboard names and focus. Enabled text meets AA contrast. Entry fields meet the same readability requirement. Existing authentication, action semantics and duplicate-submit guards apply. |
| V2-OPS-014 | Task Center's eight views, counts, filters and selected detail concern admitted organizing work and its legitimate organizing continuations only. | Backend scopes the complete authorized population before grouping/counting/paging, preserving admission/pre-start organizing failures and one stable Task per work. Ordinary-file/notification/unrelated work and analysis-only preparation do not enter center lists/counts/recovery or legacy-list/deep-link loopholes. Remove global Worker/resident-status, discovery and manual-operation blocks and their exclusive landing reads; retain factual failure/readiness evidence and the four-type recovery selected by V2-OPS-016. |
| V2-OPS-015 | New file-selection-based manual organizing starts only from ResourceLibrary Files. | Remove center creation CTAs and independent source-selection flow. Explicit Files submission admits organizing work before business readiness under V2-OPS-017, with discovery/analysis, exact summary and separate selected execution confirmation inside the task. Exact task/preparation/unknown-request readback remains accessible after close/reload/reconnect from the Files submission and eligible Task Center continuation. Under V2-OPS-019's current presentation, ended Task details show results/evidence without a preparation section or history/restart buttons. Eligible continuation uses the selected Task's in-place organizer above its preserved Task Center list/detail; the retired standalone receiving page and generic creation addresses return ordinary not-found. MediaLibrary is not a source; definition-bound Automation execution intent follows V2-AUTO-010/011 without a new generic file picker. |
| V2-OPS-016 | Task Center Attention and pending-task statistics cover only current Recognition, Metadata, Classification and Conflict problems; Failure Recovery is removed. | Keep All/Running/Attention/Ended and four type lists. Pending task total is the distinct union of the four types and their required human decision/analysis/confirmation steps; queued/running alone is not attention. Genuine resolution clears the exact problem; new business blockers change type, while solely technical failures leave attention. Under V2-TASK-012–014, recovered-completion display requires both durably completed Task flow and exact linked recovery proving every necessary file effect; a failed flow remains failed regardless of file success. Preserve original failed-attempt history. Other terminal failures appear only in All/Ended and factual detail/results/logs/export, with real status/reason/effects but no separate failure statistics or generic recovery guidance/actions, including old deep links. Provider/network faults are not Metadata decisions. Mixed tasks count only current four-type problems, without false success, history rewriting or completed/uncertain replay. Administrative API recovery and native Automation readiness/authorization remain outside this presentation change. |
| V2-OPS-017 | Explicit Files manual organizing admits a durable task before business-rule resolution, retaining folder media-type filtering and same-source unfinished-work/explicit-extension checks. | Single/multiple/folder/mixed selections do not require matching all rules, metadata/target/conflict readiness or an executable summary before admission. Direct files are not vetoed merely for an unlisted suffix. Folder/mixed-folder discovery retains configured primary-media extensions (default video) and existing attachment settings; default pictures/subtitles/NFO do not become independent primaries/Attention items, including when artwork is off. Unassociated files stay at source; other-same-stem settings and explicit extension customization remain, with no ad-content detector/deletion. Other automatic include/exclude/rule readiness cannot add manual vetoes. Backend verified source ownership is atomic across manual/Automation/continuation work, including queued/unresolved four-type recovery; filename or terminal history alone cannot prove a duplicate. Report duplicates/exclusions per item and preserve eligible siblings. Recognition/Metadata/Classification/Conflict problems arise inside the admitted task and complete their native recovery/counts under V2-OPS-016. Keep bounded/constrained sources, immutable pins, real stability before execution, full pipeline, exact in-task summary and explicit selected execution/destructive authority, capabilities/fences and completed/uncertain non-replay. Browsing/DryRun/analysis-only requests are not converted into manual organizing submissions and gain no execution authority. No forced default identity/target; Automation intent/Run once follows V2-AUTO-010/011 and retains its saved source filtering. |
| V2-AUTO-010 | Checked Enabled publication supplies scoped scheduled execution intent; independent unattended grants and mandatory grant pre-analysis are removed. | All supported enable/publication entry points validate execution/configuration permissions and audit the exact saved definition/source/scope/limits for enable/enabled-successor intent. Normal due execution needs no separate grant or per-run click; enabling starts no immediate run. Creation defaults disabled with explicit optional enablement under V2-AUTO-013; copy remains disabled. Disabled/removed definitions and live permission loss stop future admission and unperformed scheduled effects at safe boundaries; no rollback. Existing enabled definitions use these semantics without old grants or re-enabling; old grants/revocations cannot override Enabled. Retain pins, immutable admitted context, optimistic concurrency, plan/capability/source/effect checks, idempotency and independent outcomes. Explicit overwrite/Delete/cleanup intent remains required. Reads/analysis/unrelated publication never fabricate execute intent or replay history. |
| V2-AUTO-011 | Run once directly executes the saved Automation organizing definition once, admitting a task before business-rule readiness. | The explicit command binds current saved definition/principal/scope/pin and supplies one-run execution intent, without prior analysis/grant or a second initial summary/execute gate. Reuse the scheduled source scope/filtering, full pipeline and bounded complete enumeration; retain Run once's effective primary limit of min(definition itemLimit, 100) and existing traversal/evidence budgets. Ready items execute and four business blockers use native Task Center recovery/Attention/counts. Single-source ownership is atomic across manual/Run once/due/recovery work; unknown submissions reconcile exact identities. Disabled definitions can run once with execution permission without enabling or advancing the schedule. Empty/no-work, per-file instability failures, incomplete bounds and actual failures remain truthful; no first-N execution, forced identity/target, successful/uncertain replay or silent destructive escalation. Files manual summary/confirmation and four-type decision/analysis/explicit-continuation safety remain. One real run counts once; old analysis-only preparations are not auto-executed. |
| V2-FILES-007 | Ordinary-file progress, results and supported recovery belong to the originating ResourceLibrary/MediaLibrary file page. | Create/rename/edit/Copy/Move/Delete do not send normal progress/recovery to Task Center. 当前页面操作状态 sits immediately left of the corresponding 添加资源库 / 添加媒体库 button with the same style and opens a centered modal for bounded ordinary progress/results/existing permitted controls. Entries retain originating library/source context and never mix library kinds; empty/loading/read-error and accessible dismissal remain usable. The same entry reopens multiple relevant operations and durable per-item results after close/reload/reconnect/service restart, including supported pre-existing work; closing cancels/replays nothing. Preserve exact kind/principal/source/pin, unknown-admission reconciliation, existing safe controls and completed/uncertain non-replay; hiding work never removes Tasks/results/audit, adds retry/undo authority or requires a new global center. |

`V2-OPS-014–017` narrow the prior all-command discoverability of `V2-OPS-002`, the population of
`V2-OPS-001/003/009/012`, Task Center creation in `V2-OPS-006/010`, and the nine-view/general-failure
recovery and next-action realization of `V2-OPS-005/008/009/012`. The four selected business types
retain native recovery, exact plans and explicit authority; `V2-OPS-007/008/011–013` execution safety
and retirement boundaries remain. `V2-OPS-017` specifically supersedes Files manual task admission
only after ready-plan confirmation in `V2-OPS-006/010` and the CURRENT manual journey; task creation
now precedes business resolution, while exact planning/confirmation still precedes media mutation.
It also supersedes other automatic include/exclude/match filtering as deliberate manual entry vetoes;
configured folder media-type filtering, explicit extension exclusions, source safety/stability and
bounded traversal remain. A merely unlisted suffix remains admissible for direct-file intent, not
blanket folder enumeration. Definition-bound
Automation keeps saved source filtering; its intent/admission sequence is replaced by V2-AUTO-010/011.
For V2-OPS-017, admit outer folder work before traversal, then atomically check/reserve each
discovered source with its own item admission; full scope/bounds validation still precedes effects.
Do not restore pre-task full traversal or span Storage I/O with a database transaction. Under
V2-OPS-014/016, normal manual WaitingConfirm without four-type recovery lineage remains unfinished
in Running/All with exact summary/confirmation readback after refresh/restart, outside Attention and
pending-task counts. Necessary human confirmation within four-type recovery retains its lineage.
For other Task Center failures, this explicit user amendment replaces generic repair guidance with
factual read-only history, without removing durable evidence or administrative recovery capabilities.

When Files preparation crosses the 100-primary limit, the Task ends as failed under V2-TASK-013.
Its truncated findings remain history and cannot authorize any subset. Once the Task settles,
the same source can enter a new smaller request. Supported waiting records with durable evidence
of this stop before planning or execution admission also settle automatically, preserving their
original identity and history. See the [Files recovery journey](product-experience.md#manual-organize).

`V2-FILES-007` changes ordinary recovery ownership without weakening
`V2-FILES-002/003`, `REQ-TASK-009/010`, RBAC, immutable pins, fences or durable results.

`V2-AUTO-010/011` supersede the separate grant/pre-analysis requirements and analysis-then-confirm
Run once in `V2-AUTO-002–004`, `V2-OPS-010/013`, and the V2 realization of `UX-006`,
`REQ-SCHED-006/007` and `REQ-SAFE-008`. Scoped explicit intent is now checked enable/enabled-successor
publication or the Run once command; independent revocation becomes scheduled disable/removal.
Exact backend plans and execution checks still precede mutation; four-type recovery retains explicit
safe continuation, and Files manual summary/confirmation remains. `V2-AUTO-005/006` counts/read-only
records apply to real executions with the four-type-only attention amendment. This does not authorize
a second execution engine, broad file authority, destructive defaults or historical work replay.

## Stable V2 requirements

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-UX-001 | User experience is the primary product-design and acceptance criterion for V2 Operator Web journeys. | Normal operator journeys are Web-completable with task-oriented actions: no CLI fallback for an ordinary Web journey, no raw internal-token copy/paste as the final UX, no unnecessary implementation identifiers, and no repeated interaction without new human intent. |
| V2-UX-002 | Safety, authority and data-integrity controls must be delivered with the lowest practical operator friction. | Scope validation, capability checks, limits, authorization binding, short-lived/scoped execution authority where required and backend permission enforcement are automatically composed by the product wherever technically safe. Extra interaction occurs only at meaningful authority, ambiguity, uncertain-effect or irreversible/destructive boundaries. |
| V2-UX-003 | Implementation mechanisms must not define the operator journey. | Bearer tokens, execution tokens, revision IDs, locks, claims, checkpoints, grants or fencing mechanisms do not by themselves justify mandatory user exposure. They remain backend-authoritative and may be surfaced when useful for diagnosis/support, without weakening `V2-AUTH-*`, `V2-SAFE-*` or other authority requirements. |
| V2-WEB-001 | V2 Operator Web is a first-class product surface for the operator journeys selected by the active V2 program. | Required operator outcomes are delivered through a discoverable Web surface, not only through internal APIs or CLI commands. |
| V2-SETUP-001 | Production API startup publishes the default Active once on a supported store that has never published. | Concurrent startup cannot duplicate the first publication or system audit. Native V2 Settings reads and manages the actual Active after authentication without a manual initialization action or a resumable Draft. Return, refresh and reconnect refetch actual authority; broken prior Active requires authorized recovery, not first setup. |
| V2-SETUP-002 | First initialization accepts a valid empty business baseline without mandatory media-business forms or generated policies. | Production startup uses the existing empty business defaults and atomic runtime binding without media mounts or deployment credentials. Active identity and general readiness remain available in Settings diagnostics; empty business inventories are shown on their own pages. First publication starts no media work or notification. Business pages retain exact-Active publication; tests remain independent diagnostics with their existing permissions. |
| V2-CONFIG-001 | Empty business families are valid configuration while populated objects retain structural and declared-dependency validation. | No Storage, libraries, recognition configurations, Metadata/Naming/Classification/Organize policies, Automation or Webhooks is required merely to activate. Malformed/dangling populated objects still fail; no development/default business objects fill gaps. Storage/strategy/destination observations are separate diagnostics, not publication prerequisites. |
| V2-CONFIG-002 | Settings shows labelled JSON for published system settings and exports complete portable managed configuration without secret values or deployment authority. | Default to the exact runtime-consumed Active. In Settings, report unavailable or corrupt Active separately; the JSON projection omits rule objects, which remain in the complete package. Retain safe environment references, redact unsafe URL credentials, and keep the database locator, Web accounts, sessions and issued tokens out of portable business configuration. Bind validated imports to the receiving deployment. Persistent revisions are published snapshots only. |
| V2-CONFIG-003 | Advanced Settings edits only backend-supported configuration absent from other management pages through normal direct publication. | Backend allowlists/schema reject arbitrary JSON fields, unknown/unconsumed settings and deployment database/identity changes. RBAC, audit, exact Active baseline, validation and atomic publication apply; deployment/restart-only values cannot be mislabelled as currently consumed. |
| V2-CONFIG-004 | Business readiness is command/scope-specific and separate from configuration validity or Active existence. | Incremental objects can publish while unrelated families remain empty. Missing/disabled/unavailable/unauthorized prerequisites have bounded reasons and recovery; missing media policies do not disable valid direct file operations. Admission/execution revalidate and preserve prior Active/input on failed publication. |
| V2-RULES-001 | V2 provides one discoverable organizing-rules workspace for the complete RecognitionType policy graph. | An administrator can manage Overview, type bindings, Recognition Types, Recognition Rules, Metadata Policies, Naming Policies, Classification Policies and Organize Policies through a native V2 journey. Each family opens as a complete full-width inventory with no form selected; explicit Add/Copy/Edit opens its centered card over that inventory, including the existing refresh-safe Edit address. The workspace owns its content title/description, without a routine manual refresh or a topbar search. Overview presents the real Active counts/enabled summary under one `数量概况` heading, without a duplicate overview title or explanation, followed by the complete type-binding list with its name/ID/summary search, state filter and Add/Copy/Edit; the pre-existing type-binding address and entry open that same merged overview, and no eighth top-level type-binding card exists. The seven lists align under fixed reference columns and keep name/ID together in one complete, copyable identity cell with searchable short Chinese summaries. Entry, a successful publication and an Active change observed while the page is visible reread the same exact Active without losing the current form draft, filters or scroll; a failed background reread labels the prior snapshot as not current and offers a bounded recovery. Keep the seven top-level category cards (Overview plus six families), seven inventory layouts and Settings diagnostics; exact Active, permissions and publication semantics are unchanged. Supplied references govern structure/style only; their example data is never runtime or acceptance authority. |
| V2-RULES-002 | Rule-workspace `保存` is one page-level command that automatically validates and activates the exact successor candidate. | Read/navigation creates no Draft. Explicit Save composes the focused candidate from the exact Active snapshot, validates the whole document locally, then atomically publishes Active. There is no ordinary separate Save-Draft/Validate/Activate step; stale/failed/unknown Save preserves or verifies durable state without automatic resubmission. |
| V2-RULES-003 | RecognitionType and RecognitionRule editing exposes the production condition and resolution semantics. | Typed nested AND/OR/NOT conditions, compatible field/operator/value controls, priority, score, stop-on-match, ambiguity and bounded evidence match the backend engine. Unsafe regex and invalid values fail; list order does not invent a first-match algorithm. |
| V2-RULES-004 | RecognitionTypePolicy binds one enabled RecognitionType to Metadata, Naming, Classification and Organize policies without changing recognition identity. | Duplicate enabled bindings and missing/disabled references fail. Downstream policy reuse remains legal and explainable; RecognitionType C remains C when it uses another type's naming, classification or organize policies. |
| V2-RULES-005 | Metadata, Naming, Classification and Organize policies have purpose-built typed Web editors over the shared managed configuration authority. | Forms expose current domain fields and compatibility without inventing Provider switching, fallback or execution authority. MetadataPolicy uses only query type (Movie/TV/Auto/None); legacy policy mediaType is ignored and omitted on Save. Candidate/result movie/TV types remain identity data; Auto permits both. Movie/TV templates remain distinct; classification selects MediaLibrary plus safe relative path; high-risk organize effects are explicit. |
| V2-RULES-006 | Rule and policy tests/previews are exact-revision, bounded, explainable and zero Storage mutation. | Recognition Strategy Test, Metadata diagnostics, Naming Preview, Classification Preview and Organize authority/whole-chain explanation identify the tested non-Active candidate, become stale after relevant edits, expose secret-free evidence and create no executable work or execution authority. Metadata offers independent connectivity and named-media query diagnostics: connectivity issues one fresh bounded single-page request with no automatic retry and distinguishes configuration, authentication, timeout and rate limiting; query submits a title plus optional year, applies the effective year to both Provider lookup and candidate scoring through the policy's query type/language/region/matching rules, and separates found, no result, candidates needing confirmation and technical failure. Each result is shown in its own area, remains bound to the submitted title/year/policy, is invalidated by a relevant settings or sample edit, and cannot be overwritten by a late reply for the other diagnostic. Provider access occurs only through an explicit applicable test. |
| V2-RULES-007 | Object lifecycle, references and automatic Save/activation remain backend authoritative and consistent across Web/API/runtime consumers. | Create/copy/edit/enable-disable/reference-safe delete and page-level Save use audit, RBAC, optimistic concurrency, local whole-document validation and atomic activation shared services. Files Organize, Automation and API consume the same published semantics; the frontend never resolves or caches policy as authority. |
| V2-RULES-008 | Empty, partial, invalid and failed rule graphs provide actionable recovery. | Empty Active offers dependency guidance without generated defaults. Disabled/missing references, invalid conditions/templates/paths, stale Save candidates, denied permission, malformed responses and publication failures state what is durable, whether Active changed and the safe next action. Provider and credential failures are reported by diagnostics or work, not Save. |
| V2-RULES-009 | Each Rules editor exposes only its applicable current-object checks; the complete published-Active check has one separate explicit entry. | Recognition Rules, Naming and Classification retain their object-local tests; Binding and Organize policies are settings-only. RecognitionType's former single-test position is the sole Web complete-strategy check entry: it runs real recognition competition, policy binding and planning against the published exact Active, states that unsaved form content is not included, and requires an explicit separate online Metadata action. A RecognitionRule test evaluates actual conditions and output type without resolving downstream policies, explains match/non-match with bounded condition evidence and never forces recognition. Local results, downstream readiness and full-flow outcomes remain distinct; synthetic identities are labelled and offline local tests call no Provider or Storage. Candidate/sample/context evidence stays exact and stale-aware; local passes cannot replace whole-graph publication, complete planning or execution authority. Existing complete Test Policy/DryRun remains available through native Web and shared backend behavior. Delivered within the accepted Slice 44 boundary. |
| V2-RUNTIME-001 | MediaFlow Worker starts and registers without Active and consumes later eligible work without restart. | Keep FileTransfer consumption resident; no valid authorized published context means no processing/mutation. Preserve supported command readiness, exact admitted pins, claims/leases/fences and per-item uncertainty recovery. Current Active governs new admission and does not replace older valid pins. |
| V2-RUNTIME-002 | Scheduler and Notification Worker remain resident through absent/empty/unavailable configuration and adopt current valid configuration without restart. | No eligible schedule means no Task admission; unavailable Active never uses cached schedules. No usable Webhook means no send or targetless claim; preserve target identity and delivery recovery without silent retargeting. Configuration read failures explain waiting while preserving process and durable state. |
| V2-STO-001 | Every provider-valid Storage root round-trips through typed Save, inventory, detail and Edit. | OpenList's empty root and `/` both represent its service root; render a clear provider-root label without dropping the row or rejecting the whole inventory. Existing saved empty-root entries remain readable. Other provider and Local confinement rules stay intact; failed list rendering never implies Save rollback or triggers automatic resubmission. |
| V2-AUTH-001 | Historical V2 baseline for configuration-owned Bearer principals. | Superseded by `V2-AUTH-004/005/007–009`. The backend remains responsible for business permissions. |
| V2-AUTH-002 | Historical V2 baseline for browser credentials held in memory. | Superseded by `V2-AUTH-005/007`. The server sets the HttpOnly session cookie. Script token plaintext is shown only at issuance and stays out of browser persistent storage. |
| V2-AUTH-003 | Python remains the authoritative backend for domain behavior, execution authority and storage mutation. | Frontend code does not duplicate or move domain decisions, execution permission or Storage mutation out of the Python application; `OrganizerExecutor` remains the sole Storage mutator. |
| V2-MIG-001 | Shared Python behavior remains authoritative for V2. | `V2-ROUTE-002/003` set the public namespace to `/api/*` and retire `/api/v1/*`. `V2-RETIRE-001/002/006` retain shared validation, permissions, state transitions and safety gates. |
| V2-MIG-002 | Historical coexistence requirement, superseded by V2-RETIRE-001. | Slice55 accepted `/ui-v2/` as the sole Web root at that checkpoint. `V2-ROUTE-001/003` supersede that public spelling with `/`. Former routes use ordinary unknown-route or authentication behavior. |
| V2-SAFE-001 | Read-only V2 UI actions remain zero-side-effect. | A read, refresh or status view does not create Tasks, invoke a Provider or mutate Storage unless a later explicitly approved journey says otherwise. |
| V2-SHELL-001 | V2 uses one shared light operator shell across all V2 routes. | The shared left rail and account-only top bar follow the written Files/Shell composition on desktop and narrow screens. Files and the other workspaces use the same navigation, authentication and deep-link behavior. Page-level search and filters belong to the workspace or dialog that uses them. |
| V2-FILES-001 | Files is a live-Storage ResourceLibrary browser and a complete common file-management surface. | An authorized operator can Create Folder/Text File, Rename, Copy, Move, Delete, Edit an allowlisted bounded text file, Upload and Download eligible files/directories, with bounded multi-selection where meaningful, without entering the media-organize policy pipeline. |
| V2-FILES-002 | Direct file management is low friction but backend authoritative. | A direct command needs no Organize Preview, recognition/metadata/naming/classification stages or raw execution token; it still enforces RBAC, explicit destructive/overwrite intent, Active ResourceLibrary confinement, Storage capability, stale/conflict checks, audit and `OrganizerExecutor`-only mutation. |
| V2-FILES-003 | Direct file operations preserve truthful state and bounded recovery. | Known success refreshes from live Storage; invalid path/name/content, unsupported capability, conflict, stale source, root/unbounded directory scope, transfer/verification failure, denied permission or uncertain effect remains item-specific and is never silently overwritten/deleted or automatically replayed. Copy/Move source media byte totals are informational rather than admission limits; boundedness is enforced through selection, entry/depth/path and bounded control-plane evidence. |
| V2-FILES-004 | ResourceLibrary configuration can be edited from its selected Files card without exposing managed-lifecycle mechanics. | ID stays immutable; name, enabled state, Storage and source root are prefilled and saved through exact-Active optimistic concurrency, field-preserving merge, complete validation and checked atomic activation. Storage contents are never migrated by the edit, and failures retain the prior Active and correctable input. |
| V2-DEPLOY-001 | Production remains operable without a Node runtime server. | Node may build the frontend, while the existing Python/MediaFlow application serves the built static assets and API. |
| V2-DEPLOY-002 | Fresh Compose uses the management bootstrap and durable data, with separate process, infrastructure and work readiness. The first administrator uses a host-issued setup code. | No mandatory media mount; configured Local Storage still requires explicit mounts/permissions. Waiting for first configuration is normal resident state, not false Scheduler/notification readiness. DB/schema/heartbeat and Active/pin/secret failures are distinct, fail closed and retain safe recovery; health checks have no media/provider/delivery side effects. |
| V2-MIG-003 | Historical retirement acceptance requirement. | Slice55 completes the authorized retirement against V2-RETIRE-001/009/010, including current journeys and accessibility evidence. |

## MediaLibrary requirements — delivered baseline and editing

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-MEDIALIB-001 | MediaLibrary file management browses the real contents of an Active destination library through its configured Storage and root. | Physical membership is live Storage truth, independent of FileIndex, metadata or prior organization. Exact relative paths, bounded navigation/paging and truthful refresh/recovery are required; the shared topbar keeps no keyword field, and page entry starts no processing. |
| V2-MEDIALIB-002 | MediaLibrary offers bounded common file maintenance without the media Organize journey. | Create Folder/Text, single Rename, Copy, Move, Delete and allowlisted text Edit share backend RBAC, kind-specific library confinement, capability/stale/conflict checks, explicit destructive intent, OrganizerExecutor mutation and durable per-item recovery. Equal IDs or reused evidence cannot exchange MediaLibrary and ResourceLibrary authority. |
| V2-MEDIALIB-003 | Adding/editing/removing MediaLibrary configuration is a complete Web/API journey using actual managed runtime authority. | Page-local create/edit Save validates and atomically activates a successor; edit keeps ID immutable, preserves unexposed fields and rejects stale writers. Failures preserve Active and correctable input. Disabled libraries have a Web re-enable path; Storage/root edits and reference-protected removal never move or delete physical files. |
| V2-MEDIALIB-004 | Files and MediaLibrary have distinct navigation identities while sharing suitable presentation and file-operation mechanisms. | Route changes preserve Files capabilities, Organize return context, authentication and other journeys. MediaLibrary follows its reference with type icons and without card statistics/placeholders, thumbnails or Organize actions; row sizes and bounded selection/operation summaries remain available. |

## Operations and Tasks requirements — delivered baseline (Slice 42 PASS / CLOSED)

These requirements extend the existing Operations foundation and are delivered within Slice 42's
accepted boundary. CURRENT behavior and explicit deferrals are documented in Architecture and
Product Experience. Task-linked recovery is delivered; cross-Task recovery lists were deferred by
that baseline and are delivered by the accepted Slice45 amendment below.
The stable IDs remain. V2-OPS-014–017 now supersede the affected all-command population, entry,
admission ordering and general-failure recovery. The rows below consolidate those accepted
amendments; prior wording and acceptance remain in Git.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-OPS-001 | One native V2 task center presents a reference-aligned inventory, summary, filters and selected-run detail/records. | Default entry has no open detail; selection/deep link opens it. The shared topbar carries only the account control; all eight views expose a compact creation-date group and clear, without a repeated current-view heading/description below the tabs. Native start/end dates have independent accessible names. Routine statistics explanations, the local-timezone label and timezone-help control/content are absent; actual population/deduplication and local-day filtering/display semantics remain unchanged. The filter/table boundaries align and controls wrap readably when space is limited. Manual refresh has Chinese busy feedback; background polling stays quiet and normal same-query refresh preserves visible content/context. Shared shell, narrow/keyboard use, bounded return context and existing Task links work without hard-coded reference data. |
| V2-OPS-002 | Unified runs preserve Task/item/Result distinctions and count one explicitly linked organizing run once. | Apply V2-OPS-014 before querying the complete population. Organizing queued/pre-start failures remain visible in their admitted Task; original occurrences/attempts and same-Task continuation retain durable history. Queue completion cannot overwrite Task outcome; ordinary work remains discoverable on its own library page under V2-FILES-007. |
| V2-OPS-003 | Search, status/kind/time filters, counts and paging are bounded and authoritative on the server. | Each of the eight views exposes only the local creation-date range and clear: without a selected range it reads that view’s complete authorized population; a selected range restricts it. Management API consumers retain their existing filters. Display/filter timezones agree and the end date includes the whole day. Cards and filtered totals use one authorized population and consistent read basis; cursors bind to query/authorization context. Attention is a labelled overlapping facet. No frontend page-only totals, fabricated pages or unavailable-as-zero. |
| V2-OPS-004 | Names/scopes and progress reflect durable historical evidence rather than current configuration or approximate UI inference. | Preserve admission/pinned context or label missing legacy evidence. Known item counts reconcile; unknown totals stay indeterminate; scan errors/attachment steps are separate; Preview, waiting, ignored and uncertain outcomes are not organize success. |
| V2-OPS-005 | Task detail connects per-item explanations, durable operation/results, relevant audit/logs and secret-free JSON export. | Source/target, recognition/policies, completed steps, failure/effect certainty and next action remain independently inspectable. Logs supplement results; records and exports are task-scoped and clearly bounded. The duplicate Organize execution Web page and its result-view button are removed; existing Task detail/evidence owns results, with exact Task handoff from former execution-page links. Backend execution/history/reconciliation remains; old Web execution URLs use ordinary not-found/auth handling without compatibility routes. |
| V2-OPS-006 | Manual organization starts from live ResourceLibrary Files and reaches exact planning, explicit selected execution and durable results. | V2-OPS-015/017 admit the task before business readiness; preserve exact Files scope/return context, no MediaLibrary organizing or index authority, and no stale/unknown automatic resubmission. |
| V2-OPS-007 | Cancellation and four-type continuation are backend-authoritative, cooperative and Web-completable. | Under V2-TASK-003/007, Pause/resume-from-pause is retired. Cancellation does not undo effects or interrupt in-flight calls. Four-type decision/analysis/summary/explicit confirmation re-enters the same Task with exact remaining safe scope, pins/fences, current capacity and authority; no CLI fallback, consumed-token reissue, withdrawn-intent/current-permission bypass or successful/uncertain replay. |
| V2-OPS-008 | Task-linked decisions and single/bounded failed-analysis recovery complete in native V2 with per-item safety. | Recognition, Metadata, Classification and conflict decisions use existing gates; saving decisions does not execute. Exact analysis/Preview and separate execution intent link back to the original item. Mixed selections preserve accepted/refused outcomes; uncertain mutation stays investigation-only and retired retry APIs stay retired. |

## Operations and Tasks redesign — CURRENT (Slice 45 PASS / CLOSED)

The user-approved 2026-10-15 amendment extends the accepted baseline and passed Slice45 final review.
The current eight-view/four-type journey and written presentation contract are in
[task-center-page-spec.md](task-center-page-spec.md). V2-OPS-014–017 supersede the affected
nine-view/general-failure/creation/admission wording of the original accepted foundation;
the stable rows below now state the combined current meaning.
It supersedes the mandatory separate Preview-page realization of `V2-OPS-006/008` and the former
standalone Scan-entry obligation; exact zero-mutation plans, explicit execution authority and all
`V2-AUTH-*` / `V2-SAFE-*` requirements remain unchanged. The user-approved 2026-10-18 first-deployment
amendment treats Scan as never shipped, including definition-bound scan-only/scan-and-plan modes; no
retirement recognition, old-mode/V1 parity, migration or dedicated historical compatibility layer remains.
Ordinary not-found/argument/unsupported-type validation replaces special retirement errors. Supported-
work history, restart/recovery safety and frozen accepted facts remain intact. The FileIndex amendment below adds
complete retirement and CLI/Web live-list parity to the same Slice45. The subsequent user-approved
`V2-OPS-013` amendment also retires the standalone Preview product using the same first-deployment
absence standard. Shared zero-mutation analysis/immutable plans remain; earlier preservation of
diagnostic/scheduled Preview products and retired command-family discoverability is superseded.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-OPS-009 | Task Center provides eight sibling organizing list pages and native recovery by the four business types. | All/running/attention/ended and Recognition/Metadata/Classification/conflict share one horizontal navigation row. V2-OPS-014/016 define population and attention. Group one Task per type with affected-file counts; tasks may overlap types. Query/count/page over the authorized full population; reads/navigation have no work/Provider/Storage effects. |
| V2-OPS-010 | Files manual work and four-type recovery show an exact same-interface plan summary before explicit selected execution. | Task admission follows V2-OPS-017; mutation requires complete bounded discovery, real stability, production planning/attachments, source/target/operation/completeness, per-item reasons and destructive impacts. Confirmation atomically binds exact plan/source/pin/subset and permitted effects. Unselected/unready items remain independent; material incomplete bounds cannot execute a first-N prefix. Unknown submissions reconcile without replay. V2-AUTO-010/011 define Automation initial intent; no separate Preview product is offered. |
| V2-OPS-011 | Scan products are absent on first deployment; shared capabilities needed by supported work remain. | Remove standalone Web/API/CLI routes, aliases, registration/help, work-type/readiness/action entries, scheduling/execution/retry/continuation, exclusive models/services/repositories/schema and dead code. Remove definition-bound scan-only/scan-and-plan values/aliases/defaults and exclusive branches as the narrow Slice45 exception to the then-frozen Slice43. No retirement page/410/guidance/special guard, compatible executor, conversion, old-work settlement/takeover/migration, V1 parity or dedicated history/cancel/export remains. Old URLs/commands use ordinary not-found/argument errors under normal authentication; shared supported-type validation rejects before discovery/admission/authority. Never convert Scan into organization or grant implicit mutation authority by removing a default. Keep genuinely shared discovery/filtering/real elapsed stability/planning, zero-mutation analysis/Rules tests and all supported-work Results/pins/audit/permissions/restart/recovery/non-replay. Standalone diagnostic/scheduled Preview preservation is superseded by V2-OPS-013. No media/runtime/user-data clearing or Git-history rewrite is authorized. V2-FILES-005/006 remain a separate unit in the same Slice; other Slice43 workspace/Run once/metrics/settings work was outside45 acceptance and subsequently accepted in43, with the intent amendments in46. |
| V2-OPS-012 | Four business recovery lists lead to task/type-scoped processing with analysis, same-page summary and explicit continuation. | Recognition, Metadata candidate/correction, Classification and conflict use current legal choices/checkpoints. Save/analysis grants no effects; confirmation binds the exact eligible subset. V2-OPS-016 keeps required human lineage until real outcomes, preserves independent attempts/siblings, and leaves technical/uncertain history read-only. No separate Preview/operator-managed DryRun task, cross-Task bulk mutation or successful/uncertain replay. |
| V2-OPS-013 | The standalone Preview product is absent on first deployment; organizing owns shared zero-mutation analysis and exact plans. | Remove standalone Web/V1/API/CLI/alias/help, Task/command/scheduled/definition-bound dispatch/retry/continuation, exclusive models/repositories/schema/composition and dead code. Old inputs use ordinary authenticated not-found/argument/shared unsupported-type validation before discovery/Provider/admission/authority; no retirement page/410/guidance/special guard, hidden executor, automatic conversion to Organize, old-work settlement/takeover/migration/history/cancel/export or V1-parity layer. Same-page creation/recovery summaries, Rules/configuration checks and Automation internal planning/permission checks reuse existing analysis/plan/Task/Worker capabilities with exact source/configuration/plan/version evidence. Separate analysis-only records findings/unready items without formal execution backlog or single/unattended authority; admitted Files/Run once tasks retain their real business findings under V2-OPS-017/V2-AUTO-011. Execution still requires exact authorized plans, pins/fences, revalidation and completed/uncertain non-replay. Preserve supported-work data/reopen/results/audit; do not clear media/runtime databases; this retirement requirement does not itself authorize unrelated Automation redesign; accepted Automation requirements define that boundary. |

For V2-OPS-012 as narrowed by V2-OPS-016, the four-type recovery journey must expose the failed
stage, source/target, completed steps,
effect certainty and permitted action per file/attachment. Repair dependencies or save a legal
decision, explicitly re-analyze the allowed scope, handle any new blocker, then review the in-context
summary and confirm the eligible selected subset. Admission/running is not resolution; membership
follows current durable problems, recovery attempts retain independent history, and a repeated
failure explains its new cause and next step. Dependency repair never silently repins old work to
new Active; unavailable pinned context refuses continuation with guidance. Unknown confirmation
responses reconcile the exact durable request; uncertain effects have evidence/investigation only,
and separate analysis-only findings are not fabricated execution failures. An explicitly admitted
Files/Run once Task owns its real analysis-stage business problems under V2-OPS-017/V2-AUTO-011.

## FileIndex retirement and shared live lists — CURRENT (Slice45 PASS / CLOSED)

The user-approved 2026-10-18 amendment adds complete FileIndex retirement to current Slice45.
It supersedes V1 global indexing, FileIndex catalog/detail/statistics, automatic result sync and
optional indexed Files feedback; it preserves supported Task/Result/pin/audit/permission/source
safety and actual internal stability. [The retirement design](file-index-retirement-spec.md)
defines the accepted live-list journey and the current Web/API entrances. Closure facts live in Progress and the Slice.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-FILES-005 | ResourceLibrary Files, MediaLibrary browsing and their library APIs share library-scoped live Storage listing without recording a file catalog. | Resolve the same Active library kind/ID/root and bounded relative directory/cursor through shared application behavior. Preserve exact names, supported entry types, path confinement, kind-separated cursors, bounded/unknown totals and actionable errors. List/refresh/paging creates no file/observation records, Tasks/Results, execution authority, Provider/Hash calls or media mutations; it never falls back to an index. Explicit subsequent work retains its required durable records. |
| V2-FILES-006 | FileIndex fully exits the product and all runtime consumers under the prelaunch boundary. | Remove indexed CLI/API/UI/reprocess/statistics, global file-directory/occurrence/disposition persistence, repositories/stand-ins, dedicated schema, initialization, sync/repair paths and dead code. Fresh supported deployments and supported API, Worker, discovery, organizing, recovery and Automation work without FileIndex; do not hide or rename it or substitute a no-op/global cache. Exact work-scoped source/plan/pin/stability/results, locks and completed/uncertain non-replay stay authoritative. No old FileIndex production migration, dual write, historical FileID/API or takeover compatibility is required; do not clear existing runtime data/media. Necessary shared dependency removal did not itself accept Automation business features; their delivery is recorded separately in Progress. |

## Automation workspace requirements — CURRENT (Slice 43 PASS / CLOSED)

Slice43 is PASS / CLOSED after A's review of original Base
`853973dbbf8289fa2ad40657033e94e870a690e4` through implementation
`97316131946bdecc483b684f6e6f6ecb98c5594d`; its Contract/review remain at
`e9f1a8dc607cfc6d5ea02141b058da8ce849cd70:SLICE.md`, with closure facts in [Progress](progress.md).
The hold Contract `ed974e0df8b263f631bfe48b524da461013d8780:SLICE.md` and branch
`frozen/slice-43-2026-10-15` remain historical, unchanged. This factual delivery update preserves
the stable IDs and the Contract's explicit deferrals and evidence limits. Accepted V2-AUTO-010/011
now replace the independent grant and initial analysis/confirmation ordering of V2-AUTO-002–004;
V2-OPS-016 limits Task Center recovery to four business types. Stable rows below incorporate
these accepted meanings; old43 grant/initial-confirmation prose remains historical in Git.

Scan/Preview/FileIndex removal is already accepted under45. Historical old-mode parity/inventory/
migration clauses are superseded by `V2-OPS-011` first-deployment absence. `V2-OPS-013` replaces the
independent Preview product form with shared exact organizing analysis/plan summaries, preserving
scoped authorization, checks, supported pins/results/audit and non-replay. Reactivation does not
restore retired entry points, schemas, executors or dedicated compatibility/history machinery.

The accepted `V2-TASK-011` amendment updates `V2-AUTO-001/007/008` below: three shared runtime
settings live in System Settings and the unused stale-age parameter is removed. `V2-AUTO-012`
updates flow/rate/record results; `V2-AUTO-013–015` update creation/editing/direct list Run once.
The stable rows incorporate these amendments; historical43 delivery/closure is unchanged.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-AUTO-001 | One native Automation workspace provides definition inventory and execution records in the shared shell; runtime settings move to System Settings under the accepted Slice47 amendment. | One Chinese content title and two tabs retain consistent controls, content boundaries and focus styling. Old settings links reach System Settings. Preserve authoritative metrics, unavailable/empty/denied/error guidance and responsive/keyboard/deep-link reachability. The Web task list reads the authorized population in raw ID ascending order (`sort=id&limit=20`) and appends bounded batches on scroll, without a count footer, visible pagination, filters, sort control or intermediate loading notice. New definitions appear at the top temporarily, copies directly after their visible source, edits stay in place; refresh clears the temporary position. A confirmed save outside the loaded range supplements the same-version row by exact ID and continuation deduplicates by ID; version change or stale cursor rebuilds from the first batch. At the 10,000-definition cap, the Web disallows New and Copy and the backend refuses new focused publications. Old task-list links ignore retired controls. The definition API keeps its previous orderings; API execution-record filters and bidirectional cursor paging remain, while the Web execution-record list uses scroll append over that read API. V2-AUTO-016 retires the old definition/editor Web journey; names are plain text and current create/edit cards remain. Neither correction rewrites historical43 delivery. |
| V2-AUTO-002 | Definition lifecycle uses typed forms and one focused checked Save to publish the intended automatic-organization successor. | There is no mode selector or conversion action. Create/copy/edit/enable/disable/reference-safe remove retain local whole-document validation, RBAC, audit and optimistic concurrency with publication limited to the submitted definition. Web Copy opens an editable prefilled card and its compatible Copy command binds the actual submitted candidate, source and observed Active; the new identity is fresh, disabled and authority-free, and the source is unchanged. Legacy authority-only Copy calls remain compatible. Removal starts from its own list confirmation and binds each submitted DELETE to a request identity in the checked audit; reconciliation of an unknown outcome matches that identity when present, so a rejected same-object/same-baseline request or a legacy pending record without identity cannot claim another submitted removal. Legacy DELETE calls remain compatible. Published, enabled, authorized and running states remain distinct; removal preserves history. |
| V2-AUTO-003 | Native V2 combines exact zero-mutation planning with explicit scoped scheduled execution intent. | V2-AUTO-010 supplies intent through checked Enabled/enabled-successor publication and withdraws it through disable/removal; no independent grant or mandatory pre-analysis. Analysis never grants permission. Due execution retains pinned scope, full per-item plans and current permission/capability/conflict/effect checks before mutation. |
| V2-AUTO-004 | Run once directly organizes one published definition’s bounded saved scope without changing its schedule. | Under V2-AUTO-011, one explicit command supplies current-principal one-run intent and admits the Task before readiness, with no file picker, prior grant/analysis or post-admission second gate. The Web list uses the V2-AUTO-015 confirmation before issuing that command. Complete enumeration within min(itemLimit,100), real stability and backend plans/checks precede effects; incomplete/overflow never executes first N. Empty alone is no-work. Four business blockers use explicit safe recovery; source ownership, exact request reconciliation, independent outcomes and successful/uncertain non-replay remain. Disabled definitions can run once without enabling. Old scan/plan definitions and analysis-only records acquire no execution authority. |
| V2-AUTO-005 | Cross-definition history and metrics use durable run links and truthful current or historical outcomes. | Task/execution count once; admission/pre-start failures remain visible, preparation/grant-preflight analysis, discovery alone and rejected admissions are not execution runs. Supported historical runs retain their admitted context/outcome and count once; retired Scan/Preview gain no dedicated history/migration/compatibility obligation under V2-OPS-011/013, and surviving records are never relabelled as organization. Under V2-AUTO-012, rate is completed/(completed+failed) for original due/definition Run once Tasks; cancelled and unfinished Tasks are excluded. Files manual and ordinary operations do not participate. File outcomes never gate Task-flow success; actual organizing success remains independent. Server-calculated windows/timezone/denominators, labelled no-work outcomes and missing-data states are truthful; historical context survives definition edits/removal. |
| V2-AUTO-006 | Automation execution records show the current Task flow result, original actual times, independent file outcomes, concise Chinese failure reason and next step. | Under V2-AUTO-012, records and Task Center use the same durable five-state Task flow. Server status filters/counts/paging agree before page limits; file/recovery proof never overrides failed flow or acknowledged cancellation. Completed flow can have failed/partial/skipped/ignored files, unknown effects or missing Results, with independent truthful file counts/causes/effects. Pending/running human waiting remains unfinished; unavailable Task evidence stays unavailable. Legal continuation can change current flow result/statistics without another run or rewriting original times/attempts/file effects. Records have exactly 定义、结果、开始、结束、条目; the definition cell owns one native expand/collapse button and row click follows it. Details contain at most 执行结果和时间 / 失败原因 (failed only) / 下一步. Missing times are —; unreadable/truncated reasons and uncertain effects are explicit. No recovery tutorial, Task Center/definition navigation or recovery/execution controls. Reads are zero-write; refresh/filter/scroll continuation preserve exact scope; the API rejects mismatched cursors and directions while an invalid Web continuation cursor rebuilds the loaded range from the first batch under the same filters. No second store/queue/engine or successful/uncertain replay. |
| V2-AUTO-007 | Under the accepted Slice47 amendment, System Settings uses a compact three-field form with shared managed authority and truthful meanings. | Capacity bounds queued/claimed executable organizing Tasks across all entrances, not parallelism or ordinary-file task count. Worker poll covers its shared idle work checks; Scheduler poll checks Automation due definitions only. Remove the stale-age parameter without adding observation/timeout behavior. Checked Save preserves unrelated settings, uses backend bounds and distinguishes publication/adoption. Existing immutable documents stay readable with unchanged digest/pins. Concise meanings remain; no engine tutorial or new configuration store. |
| V2-AUTO-008 | Settings consumption is proved by the actual eligible runtime consumers. | Under V2-TASK-011, resident Worker/Scheduler adopt their respective shared-work/due-only polling changes at safe boundaries without routine restart, including idle/long-wait transitions. Fresh per-instance values/version distinguish published/adopted/pending/override/unavailable; API binding alone is insufficient. Shared capacity is proven at real organizing admission/re-entry. The retired stale-age field is not an effective/adopted setting. Existing heartbeat/lease/call-timeout judgments, fences and admitted pipeline pins remain authoritative. |
| V2-AUTO-009 | Automation supports automatic organization only; the other two modes are entirely removed. | Remove scan-only/scan-and-plan mode values/aliases/defaults, selectors and exclusive publication/scheduling/admission/execution/continuation branches across Web/API/CLI. The 2026-10-18 first-deployment amendment selects this removal in Slice45 under V2-OPS-011, with ordinary unsupported-value validation and no legacy-mode inventory/conversion/history/parity/retirement layer or compatible executor. Never reinterpret removed modes as organization or make default removal grant authority. Preserve supported-work intent/pins/results/audit and completed/uncertain non-replay, shared internal analysis, organizing DryRun and Rules/configuration checks under V2-OPS-013; no standalone Preview product remains. Automation workspace delivery was accepted separately in43 and amended in46, rather than by45 retirement acceptance; prior V1 acceptance stays historical. |

## Authority and evolution

The complete canonical V1 definition and stable IDs in [requirements.md](requirements.md) remain
the product baseline. V2 uses
operator goals and the UX requirements above to shape interaction while preserving every existing
correctness, security, authority and data-integrity invariant. Each active Slice contract may refine
its V2 surface and architecture within these boundaries, and a
future Slice may add stable requirements through an explicit A-owned documentation change. Task files
must not silently expand this V2 layer.

React, TypeScript, Vite, TanStack Router, TanStack Query, testing tools and the feature-first source
tree are adopted Slice 30 architecture decisions. They are intentionally not encoded as permanent
product requirements here. Python authority, authentication and the current V2 serving boundary are.

## UI-V2 Files Contract — 2026-09-14

The accepted baseline is consolidated in [Product Experience](product-experience.md#real-storage-files),
[Architecture](architecture.md#ui-v2-files-and-manual-organize-authority-update--2026-09-13) and
[the Files specification](file-page-visual-spec.md). ResourceLibrary/live Storage owns physical
entries, exact relative paths and server-derived SourceIdentity; browser FileID/fingerprints or
FileIndex membership never confer listing/organizing/execution authority. Same-kind bounded ordinary
commands keep capabilities, current evidence, explicit Delete/Replace/Save, independent outcomes and
OrganizerExecutor-only mutation; cross-Storage Move verifies before source removal. No direct browser
Upload/Download or arbitrary binary/media editing. Page-local library Save composes checked atomic
Active publication; failure preserves prior Active.

The current Files page displays no recognition/organize-status feedback. Original optional feedback,
result synchronization and index-compatibility allowances are superseded for the selected target by
`V2-FILES-005/006`, without claiming all runtime dependencies have exited. Until that outcome passes,
known sync failure remains independent and never permits replay. Exact accepted historical text is
retained at `865ebdce47b0b323064fd8e05fbfaa54546e6269:docs/v2-requirements.md`.

## UI-V2 Files Visual Contract — 2026-09-14

The current written [Files specification](file-page-visual-spec.md) owns shared light-shell/Files
composition, copy, layout and visual acceptance; [MediaLibrary specification](media-library-page-visual-spec.md)
owns its separate page. The obsolete image remains only in Git and is no longer a design or
acceptance baseline. Shared chrome does not create another authority or imply unrelated business-page redesign.

<a name="current--manual-organize-dialog-slice53-pass--closed"></a>

## Manual organize foundations — V2-OPS-018/019 (Slice53 PASS / CLOSED)

Accepted 2026-11-10 under [Slice53](https://github.com/kentinya/mediaflow/blob/8bc3ef905a76b96ef8ec327154b92e9b9972ea05/SLICE.md#closure-packet-and-a-final-review), including the corrected original-request
reconciliation after sibling reanalysis. The user explicitly authorized the B reviewer to perform
the final A review; that role exception and evidence limits remain in the Contract.
These requirements refine `V2-OPS-010/012/017` presentation and post-confirmation navigation;
early durable admission and execution authority remain unchanged.

The independently accepted [organizer correction](https://github.com/kentinya/mediaflow/blob/56a84e9e171400e77595678e6b77700bfe3cc9ee/TASK.md#patch-20261112-1--b-pass)
keeps one per-item `保存并重新分析` action across Files and Task Center recovery. A saved decision
whose analysis was refused uses that same action for analysis only; accepted work waits, and an
unknown response is reconciled before another submission. The independent safe-analysis button
and its dedicated explanation are removed. The dialog prioritizes the current decision/state and
adopted plan, with ordinary correction on demand and readable desktop/narrow/short layouts.
This refines `V2-OPS-018` and the shared recovery presentation without reopening Slice53 or
changing the exact confirmation, scheduling or execution-authority contracts.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-OPS-018 | ResourceLibrary Files manual single/batch/folder organizing uses a readable centered modal, one primary plus attachments per page, with per-item correction and one final subset confirmation. | Preserve Files background and existing library/Automation card conventions. Show real preparation, readable identity/source/target/operation/issues, and expandable exact diagnostics. Previous/Next only browse and preserve item drafts. Explicit Save and re-analyze saves the legal decision then generates the new exact plan, without execution. For 10 ambiguous files, make 10 candidate selections and 10 save/reanalysis actions, review all 10 and confirm once with 确认整理 10 项. Unready/readonly/admitted items remain independent; only the selected eligible exact subset may execute under existing overwrite/cleanup authority. Desktop/390px/short viewport, keyboard/focus/scroll/close, failures and exact-context reopen remain usable. |
| V2-OPS-019 | Proven manual execution admission closes the organizer and opens the exact returned Task using existing Task Center detail UI. | Show 正在提交… and prevent duplicate confirmation. Lost responses retain the original summary/subset/version/effect identity for every reconciliation even after a sibling reanalysis publishes a new summary; known admission takes the same exact-task handoff. Unavailable Task association/read preserves exact known context and reread, never guesses the newest Task or resubmits. Admission is not file success. Task Center retains its detail/progress/results/recovery; the Slice 59 amendment uses shared Task detail over the originating Files directory or Task Center list; the top-level 继续整理 also requires ordinary batch confirmation, not a four-type recovery plan. Eligible continue links reopen the exact organizer above the preserved `/operations` background using the exact `run` plus the closed `dialog=organize` marker. The preparation is resolved only from that Task's backend association. The Slice 59 amendment retires the ended-preparation original-plan view. An old Task Center continuation address for ended work opens the same Task detail with the marker removed. The Files preparation address offers the linked Task result when the preparation has ended. The retired standalone receiving route and its old addresses have no page, route, redirect, alias or authentication continuation; they are ordinary not-found. Shared organizer status text retains readable horizontal padding. Preserve pins, independent outcomes and completed/uncertain non-replay. |

Slice 53 did not redesign Task Center. The accepted Slice 59 amendment below changes Web presentation and read projections without adding a new Task engine, schema, permission or Provider.
The [current Slice 59 journey](product-experience.md#current--files-organize-overview-and-task-center-slice59-pass--closed)
supplies the operator sequence and supersedes the older screen flow. Earlier accepted safety and deferral contracts remain authoritative.

PATCH-20261113-3 replaced the standalone `/operations/organize/new` receiving surface with the
in-place Task Center host described in V2-OPS-019. It reuses the same organizer, API, admission and
reconciliation engine; it adds no backend state, schema, permission or execution authority. The
exact canonical address is refresh/re-authentication safe and the closed marker never carries a
preparation or library identity.

PATCH-20261120-3 established read-only reconciliation for the exact original confirmation across
Files, Task Center continuation and per-item recovery, including same-account reconnect. Task detail
keeps the check separate from progress and file results. Slice 59's batch review retains the
automatic first check, then requires a deliberate reread if the read fails or finds no record.
Only a still-eligible original batch may be explicitly confirmed again, under the existing atomic
admission check. [Original B acceptance](https://github.com/kentinya/mediaflow/blob/455ad4f70c645b1a2e65f4af61378101a25435d8/TASK.md#patch-20261120-3--b-验收-pass).

## CURRENT — Slice 59 Files manual organize and Task Center (PASS / CLOSED)

[Slice 59](https://github.com/kentinya/mediaflow/blob/7917412b7d2549280b50e22c40fb0fb0d1ca5a5c/SLICE.md) updates the organizer launched from ResourceLibrary Files, the Task Center
inventory and the selected Task detail. It supersedes the Slice 53 presentation and handoff host, not its exact confirmation or safety boundaries.
Use the approved offline reference for visible hierarchy, layouts, action placement and interactions.
Typography and spacing may adapt to the viewport and real content. Retain the product topbar,
page and dialog titles, precise entry points and list context. Existing precise admission, same-Task
continuation, permissions, Task flow, Storage effects and original-request reconciliation apply.
V2-OPS-022 refines the navigation and list presentation of V2-OPS-009/012/014/016 while retaining
all eight authorized query views.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-OPS-020 | The Files manual organizer follows the approved offline design from preparation through same-dialog review and submission. | Use the shared preparation presentation for actual checking and plan generation, with an immediate current-step view for single-step reads and restarts. The exact preparation read drives stage changes, counts, scope, waiting and failure actions. Stable polling preserves the current view and reduced motion presents state changes immediately. An eligible Task Center reopen uses this presentation while preparation is in progress. Match the approved overview, individual review, decision feedback, overview return, batch review and submission feedback. The overview identifies independently actionable, ready and recorded files. A confirmed reanalysis outcome returns the current item to the overview with its new state. Unresolved inputs, waits and refusals stay actionable in context, and late reads preserve other drafts, navigation and the exact original submission. Keep explicit effect permission and exact Task handoff. |
| V2-OPS-021 | The Task Center detail body presents task flow and independent file/attachment outcomes with existing evidence and recovery. | Order current stage, progress and applicable actions ahead of results and expandable diagnostics. Preserve the separate outcomes and read availability under V2-TASK-012–014, the exact original preparation entry of V2-OPS-019, and native four-type evidence, same-page summary and explicit continuation under V2-OPS-012/016. The ended inventory and detail share formal file-result counts and distinguish missing or uncertain evidence. Preserve the list context, titles, detail tabs, deep links, history and read-only terminal boundaries. |
| V2-OPS-022 | Task Center presents four problem categories as filters within a shared problem-file list under Attention. | First-level views are All, Running, Attention and Ended. Attention defaults to all problems and offers Recognition, Metadata, Classification and Conflict in place. Show the matching problem-file count, exact file identity, concise reason and stage, grouped by original task with its own detail link. Activating a file directly opens its inline evidence and recovery in that task. Closing returns to the same type, date range, page, position and focus, with a usable fallback when the row has resolved. Keep all existing valid links, date range and bounded server-owned paging and counts. Task and file counts stay distinct. An aggregate file total counts each task/file once, and type counts reflect actual membership. Display read failures and legal recovery actions from current evidence. Layout and interaction follow the approved offline preview. |

## CURRENT — Organizing rules dialogs and readability (Slice54 PASS / CLOSED)

[Slice54](https://github.com/kentinya/mediaflow/blob/05b51268f60f8cc932f6c71d9cfa1efac1227b3e/SLICE.md#a-final-review--pass--closed) passed independent A Final Review on 2026-11-11, from fixed Base
`e43a40674eb14aa12615a440a348fe675cd50c4e` through implementation
`aef044e51dc91655372bf5fe39c6116da976c3b4`. The requirements below record the accepted
foundation. [V2-RULES-013](#current--unified-rules-workspace-slice-61-pass--closed) supersedes
the affected inventories, destination ownership, complete-flow and command feedback.
V2-RULES-010–012 replaced
the former Add/Copy drawer, standalone full-page Edit and editor complete-chain preview
presentation in V2-RULES-001/006/009. Prior Slice41/44/50/53 acceptance identities,
safety and deferrals remain unchanged.

| ID | Requirement | Acceptance meaning |
|---|---|---|
| V2-RULES-010 | Seven Rules families use coordinated centered Add/Copy/Edit dialogs over their inventory. | Cover toolbar/empty-state Add and row Copy/Edit for bindings, types, recognition rules, Metadata, Naming, Classification and Organize. Follow existing Automation/library card visuals and motion; stable header/footer, bounded body scroll and loading/failure/ready geometry, background scroll/width, keyboard/focus and reduced-motion. Existing edit URLs, legal special IDs, refresh, Back/Forward and reauthentication open the same exact object's dialog, with a matching-family background/default close return on direct entry. Preserve filters, drafts, immutable edit IDs and exact read authority; no standalone full-page editor remains. One Save publishes the exact checked successor, updates the list and returns; known failures retain input/old Active, unknown publication remains reconcilable and cannot auto-resubmit on close/reopen. All leave paths protect in-flight work and require explicit discard of unsaved changes. |
| V2-RULES-011 | Rules settings and object-local tests are readable, purpose-built and visually consistent inside those dialogs. | All seven families retain supported fields/hidden values and meaningful grouping. Make condition/output and type/four-policy relationships clear; separate Metadata matching from request limits and the two diagnostics; highlight supported naming placeholders in place with group colours while preserving native editing, IME, selection, multiline and raw values; make Classification internal list/current-rule/target editing usable with one media-type multi-select, colour-distinguished multi-value conditions, inline editing next to the rule with explicit cancel/apply, and a smaller Add-rule sub-dialog whose editable candidate starts blank or from the eight templates and offers Add/Add and continue; that sub-dialog stays visibly inside the outer card on narrow/short viewports with its fixed footer and measured body scroll; treat the MediaLibrary root as the directory-browse start, allow a missing/invalid current path to continue from that root without changing the unconfirmed draft, confirm only an exact existing in-library relative directory returned by the API when browsing (a validated new relative directory remains available through manual entry), visibly distinguish boundary whitespace and never trim the confirmed path; group Organize effects, attachments, duplicate limits and risky cleanup with clear labels/units. Settings and tests have distinct usable areas without one undifferentiated long form; the 设置/单项测试 tabs keep one fixed size across selection and content. Style test inputs, nested actions and results consistently. Default results lead with conclusion, actual output, failure/correction and next action; technical IDs/revisions/raw JSON remain in diagnostics. Relevant edits invalidate evidence, late replies do not cross objects or diagnostics, explicit live Metadata and synthetic identities stay truthful. Desktop/390px/short viewport and complex/long/error content must be visually inspected. |
| V2-RULES-012 | RecognitionType's single-test position is the sole Web complete-strategy testing entry in the Rules workspace. | Keep its explicit exact-Active complete-graph check, real competition/resolution/planning, synthetic identity labels and separate live Metadata intent. Overview no longer has a separate relationship/gap/complete-check block; it carries real counts and the type-binding inventory. Remove the legacy complete-chain preview region and controls from every Add/Copy/Edit surface. Editors retain only current-object/necessary-dependency tests; local success never proves whole-flow readiness/publication/execution authority. The entry explains it checks published Active, not the unsaved candidate. Save independently validates the complete successor locally; shared backend tests, APIs, configuration checks, organizing DryRun and Automation preflight are preserved. |

Under `V2-RULES-011`, type-binding cards use a compact layout, new recognition rules start with an
editable AND group, and the six families with an enable state share a compact switch.
[Form acceptance](https://github.com/kentinya/mediaflow/blob/578a423932f0428807dbc887bb8568553839a64b/TASK.md)

The same six inventories use a centered card for row Disable. Explicit confirmation publishes
through `V2-RULES-007`. Cancel restores list context, and rejected or unknown publication follows
the recovery in `V2-RULES-008`, including read-only verification when the same card is reopened
from its row on the current list.
[Disable acceptance](https://github.com/kentinya/mediaflow/blob/a671dfff5cb0df0b79e143b2d11310d173f80a73/TASK.md)

The [current journey](product-experience.md#recognition-and-rules) and
[current architecture](architecture.md#current--unified-recognition-configuration-slice-61-pass--closed)
carry forward unaffected Slice54 behavior. Slice54 selected no new Provider, Storage operation, schema, permission/publication protocol,
rule domain, execution engine or recovery model is selected. Other pages and the accepted Slice53
journey keep their behavior. Backend/API retirement, broad inventory/Overview redesign and
production release remain deferred.

## CURRENT — Unified Rules Workspace (Slice 61 PASS / CLOSED)

**V2-RULES-013:** For a fresh installation, the approved five-tab Rules journey replaces the seven
inventories and separate recognition authoring in V2-RULES-001/003/004/010. The destination and
complete-flow rules below supersede the earlier destination ownership and check entry/scope in
V2-RULES-005/009–012. One recognition
configuration owns the stable recognition identity, match groups, four policy references and target
MediaLibrary. Classification rules author only safe relative paths; planning joins the selected library,
classification path and naming output. Preserve recognition competition and identity under policy reuse.
The approved card experience delays progress until 0.5 seconds, keeps it visible for at least 0.5 seconds
once shown, and distinguishes an 8-second read timeout from an unconfirmed write. Match the approved
reference for displayed states and animation, with the Slice's updated refresh behavior taking
precedence. Keep reference preflight and check the exact receipt for Add, Edit, Copy, Enable,
Disable and Remove where available. The [shared feedback requirements](#current--unified-four-workspace-card-readback-and-list-feedback-patch-20261215-1)
apply to all six write actions. At the 8-second timeout, close the card and show only
`操作超时，请以实际页面为准`. Reload reads the current inventory without checking or replaying the
old command, issuing a late result notice, or falling back to a cross-reload inventory cache.
Operators can reopen and explicitly submit again without first reloading. Preserve atomic
publication, typed fields, authorization and immutable pins within a new
deployment. Apply local validation at publication under `V2-CONFIG-005`. The Rules complete-flow
check verifies rule decisions, configured destination references and target path composition without
accessing Storage; a passing result does not establish reachability. Separate Storage diagnostics
and checks at work admission and execution remain unchanged. Prior database and rule-shape
migration are excluded. System Settings removes rule-specific navigation, readiness
and object displays, including rules in on-page configuration previews. The shared sidebar opens
Rules directly. A fresh database gets an empty-business Active at production API startup after
applicability and lease checks, replacing manual initialization. Account setup, general diagnostics,
complete configuration-package transfer and explicit authorized recovery remain available.
See the [accepted contract](https://github.com/kentinya/mediaflow/blob/e553aae7c5723bd7e6182bc11dabee28db66330b/SLICE.md#a-final-review--pass--closed) and
[operator journey](product-experience.md#recognition-and-rules).
