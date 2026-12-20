# Architecture

This document owns component/dependency boundaries and distinguishes accepted CURRENT baselines
from TARGET design. [Progress](progress.md) owns closure facts; committed [SLICE.md](../SLICE.md)
owns scope. Accepted CURRENT contracts include Slice52 Explore/paging/read handoff/Open retirement,
Slice51 Explore/Dashboard retirement,
Slice50 presentation/loading/stability, Slice49
Automation forms/direct Run once, Slice48 independent Task flow/file outcomes, Slice47 Task-owned
scheduling/settings, and the retained Automation/Task Center/live-list foundations and retirements.
The sections below state the current component contracts; original acceptance identities, evidence
and unchanged deferrals remain in Progress and immutable Git checkpoints.
Detailed former delivery notes remain at `865ebdce47b0b323064fd8e05fbfaa54546e6269:docs/architecture.md`.

## CURRENT — Form discard confirmation

The form owns its draft and command state. The shared exit handoff keeps the form mounted to
retain input and removes it from the visible and accessible layers before the confirmation
takes focus. The confirmation uses the shared modal shell with a heading, close control and
footer actions. Continuing restores the form, focus, text selection and scroll where applicable.
For protected navigation, the first destination stays held until the user discards or continues.
Business submission guards and request reconciliation stay with the owning form.

[Shared handoff](../web/src/shared/ui/form-exit.tsx) · [Operator journey](product-experience.md#current--form-discard-confirmation)

## CURRENT — Service startup and SQLite recovery (Slice 58 PASS / CLOSED)

`resident_entry` assembles the four fixed roles, using the same application authority for Web,
API and residents. The image entrypoint performs preflight and dispatches only those roles and
the bounded `host_operations` entry. The latter issues account codes and backs up, verifies or
restores SQLite. HTTP consumes account codes and cannot issue them. The general CLI and its
exclusive Task branches have exited. [Deployment](deployment.md)

Restore holds the destination's exclusive lease while verifying the backup. It records the new
locator on the staged copy, revalidates it and publishes to the empty destination without
overwriting the source or original. The deployment locator history is SQLite-internal metadata.
Published Active and pinned snapshot consumers verify the original document and digest, accept a
locator from that store's restore history, and use the bootstrap's current database for I/O.
New checked publication binds to that current locator. A successor composed from the restored
Active carries the current locator while historic snapshots and pins retain their original bytes.
[Offline restore](release.md#offline-restore-procedure)

## CURRENT — Single Web administrator and scoped API tokens (Slice57 PASS / CLOSED)

SQLite 保存唯一管理员、会话和 API 令牌状态。HTTP 将会话解析为管理员身份，将 Bearer
令牌解析为可审计的独立令牌身份，两类身份进入同一套业务权限检查。显式 Authorization 决定
业务 API 的凭证验证结果。当前令牌档位为 `read_only` 或 `admin`，见下节。
令牌管理保留给管理员 Web 会话。服务端设置 HttpOnly、SameSite Cookie，经 HTTPS 时带 Secure，
对 Cookie 写入执行同源检查。认证提交未获确认时，Web 通过只读状态接口核对当前设置和会话。

最小部署 bootstrap 提供数据库路径等启动信息，管理员由空库初始化，认证状态独立于
业务配置。启动配置和新配置输入拒绝已退役的认证字段。Scheduler 和 Worker 核对管理员
发布的授权及当前生效计划。已受理任务保留原快照和已有结果。停用生效后后续执行检查停止
相应工作，脚本令牌的生命周期由 HTTP 入口独立校验。启动预检只读核对数据库版本和创建标记，
仅接受空库及本版本创建的库。

[Slice 57 验收账本](progress.md#prior-accepted-closure--slice57)

## CURRENT — Two API token scopes (Slice 62 PASS / CLOSED)

`read_only` and `admin` select backend permission sets at issuance. Only a Web administrator
session manages credentials; an administrator Bearer remains a distinct token principal. The
backend checks current token authority at admission and durably binds the actual actor and the exact
authorized work to the original request and pin. For already admitted work, including Run once, the
Worker checks that evidence and existing effect fences, not the token's later expiry, revocation or
permissions. A preparation does not authorize later effects; separate confirmation and continuation
remain new checked commands.

Checked Enabled publication verifies the live token and commits scoped scheduled intent with Active.
Scheduler and Worker check that intent, the live definition and applicable administrator authority
without depending on the publishing token's later state or permissions. Cancellation and schedule
disable/removal keep their existing effects. Audit retains the actual actor without storing secrets.

SQLite serializes token validation with Active publication or Task admission on the committing
connection. The activation audit binds the publishing token and issuing administrator separately to
the same scope digest. Run once binds the original token/request/Task in the existing admission
bindings; ordinary Files commands retain their token/request in the pinned transfer evidence,
and manual organizing retains the actor in its consumed exact execution authorization.

Unchanged schedules keep their original authorization across unrelated publication. Isolated
Slice 62 used runtime schema and store origin 61; the accepted integrated candidate uses 62.
Configuration schema stays 12. Applicability checks precede writes; older stores and backups
are not converted. [Combined acceptance](https://github.com/kentinya/mediaflow/blob/e553aae7c5723bd7e6182bc11dabee28db66330b/SLICE.md#a-final-review--slice-62--pass--closed).

## Shared workspace feedback

Rules, Storage, Notifications and Automation share [one Web feedback policy](v2-requirements.md#current--unified-four-workspace-card-readback-and-list-feedback-patch-20261215-1).
Task Center also shares the initial list presentation. On a browser reload, a default workspace waits to display
its body until the first list settles; the shared 200 ms line appears at the content edge during slow reads.
A non-default tab keeps its header and list frame visible and uses the same line at the list edge.
Both presentations use the destination's existing first read.
Sidebar arrivals keep full opacity. Desktop slides 16 px over 280 ms. On narrow layouts the 12 px
slide starts in the arrival commit and uses compositor translation over 180 ms. The mobile menu
immediately highlights the requested destination with its settled colors and keeps the current
route's accessibility state until arrival.
An open overlay or reduced-motion preference skips the slide. Each feature owns its query,
authorization and result semantics. A cold list has a one-row static slot; ready content replaces
it at the same start without a second entrance. Valid cached content is shown directly.
The [shared UI modules](../web/src/shared/ui/) keep presentation timing separate from request dispatch
and business state.

| Module | Responsibility |
| --- | --- |
| [Workspace read region](../web/src/shared/ui/workspace-read-region.tsx) | Reuse the [shared 200 ms reveal](../web/src/shared/ui/read-reveal.ts) to show a single sweeping bar within the existing slot, static in reduced motion. The slot does not resize when the bar appears. Populated content is usable immediately while the already visible bar fades in place without taking space or input; empty/error states and reduced motion remove it immediately. Compact lists can reuse their border, and Task Center keeps its existing table/card slot. Background reads keep valid content available. |
| [Workspace tab wait](../web/src/shared/ui/workspace-tab-wait.tsx) | Keep the pending tab background stable and reveal a non-blocking progress line over the current list after the shared 200 ms threshold. The selected tab and list stay together until the destination read settles. [Tab switch guarding](../web/src/shared/ui/use-workspace-tab-switch.ts) keeps a late read from navigating away from a newer choice, account or history entry. The owning workspace supplies the query and its recovery. |
| [Workspace entry reads](../web/src/routes/workspace-entry-reads.ts) | Map supported sidebar destinations to their existing first-batch queries. System Settings prepares configuration status and, for healthy Active, the default runtime form. The shell controls presentation; [prepared entry validation](../web/src/shared/navigation/prepared-entry.ts) jointly checks route and authority generation for sidebar and Notification tab handoffs. Only the identity crosses the route boundary; each destination retains its own query, pagination and recovery. |
| [Card opening](../web/src/shared/ui/card-opening.ts) | Show a pending card after 500 ms, keep it visible for at least 500 ms once shown, and bound the read at eight seconds. |
| [Submission](../web/src/shared/ui/command-submission.ts) | Lock and send immediately. The primary button uses a 500 ms delay and a 500 ms visible minimum. The first confirmed outcome can start the necessary read before the visual handoff. |
| [Inventory readback](../web/src/shared/ui/inventory-readback.ts) | Join card exit and the current read result. Block actions on the retained list until handoff. Reveal a pending read 200 ms after exit. On failure schedule one read-only retry after one second. Manual retry supersedes the scheduled or in-flight attempt. |
| [Row feedback](../web/src/shared/ui/inventory-row-feedback.ts) | Locate by stable ID. A matching first readback can highlight the saved row for 560 ms. Removal moves affected rows into place over 180 ms. Reduced motion completes placement directly. |

Rules, Storage, Notifications, Automation and Task Center share the [list-end observer](../web/src/shared/ui/use-near-list-end.ts).
It takes a scroll root, look-ahead distance and readiness condition and signals the owning list. It does not
fetch, merge, retry or restore scroll position. The four existing workspaces retain their look-ahead distances
and fallback behavior. Task Center uses the document root for inventory/Attention and the detail-card scroll
root for files and operation records. Its four reads append existing server-cursor batches, with exact
row identity and authorized error handling owned by the Task Center. Appending does not change the URL.

When the operator returns from Settings, Rules, Automation tasks and deliveries can reuse the
loaded range for the same account, history entry and tab. Each rereads it immediately and preserves the latest
reading position. New visits, reloads and account changes isolate in-flight reads. Policy and Automation
form input survives a same-account sign-in within the page session. Reloading discards the draft.
The [accepted scope](https://github.com/kentinya/mediaflow/blob/21984d10e644bfc39be205e40165dddebef08ca5/TASK.md)
records the deferred Rules focus cases.

## CURRENT — Unified recognition configuration (Slice 61 PASS / CLOSED)

Managed document and configuration package schema 2 store each recognition identity, its ordered
match groups, policy references and MediaLibrary in `recognitionConfigurations`. Recognition
evaluates higher priorities first. At each priority, the next enabled group from each configuration
competes by group ID, then configuration ID; each configuration keeps its own group order.
Classification returns a safe relative path. Planning joins the recognition configuration's library root,
classification path and naming output. The Rules complete-flow check uses the same rule decisions
and path composition against the exact Active, without constructing Storage adapters or probing
the destination. Separate Storage diagnostics and work admission or execution keep their checks.
Recognition editor reads bind the candidate, options and reference impact to one Active. The
Rules command uses the same local validation, runtime binding and atomic publish path as the
policy commands. The configuration audit ledger carries the actor-scoped submission identity
and canonical command digest. One audit identity fences both publication and terminal refusal:
the publication audit commits with the successor; reconciliation reads that audit identity,
not a comparison with today's Active. The list is read separately from current Active.
Rules tabs share the inventory observer for one visit. The [shared list behavior](#shared-workspace-feedback)
isolates later visits. Recognition and policy inventories page by raw ID with `limit` from 1 to 100
and an exclusive `after` cursor. Policy pages require `family`. Invalid parameter combinations return
400. Each page and its permissions come from one Active. A version change rebuilds the loaded range
from the first batch. Create and Copy can supplement an out-of-range row by exact ID from the same
version. Continuation deduplicates by ID. Policy edit and copy projections include their form basis.
Receipt reads do not resolve the current runtime binding. The Web checks the exact receipt for
saves, enable/disable and removal while waiting, and final confirmation submits the checked version
without another configuration GET. After a timeout, the Web stops receipt reads; reloading reads
only the current inventory, with the existing read-failure view and no cross-reload list fallback.
A new explicit command need not wait for a reload or an old receipt. It uses a fresh editor projection
and the existing Active publication fence.
After a version refusal or reauthentication the recognition form reads a new editor projection.
An unchanged subject can use the checked baseline. A changed edit target requires reopening.
A changed copy source supplies fresh settings while the operator keeps the proposed copy name and ID.

The four policy families share this submission lifecycle through their existing object write
routes. A supplied submission ID selects the exact receipt contract; calls without one retain
their prior command contract. The policy receipt binds the actor, family, action, source/target,
candidate and Active baseline; policy and recognition receipt identities use separate namespaces.
Policy Copy checks its source in the pinned revision. Disable impact covers enabled recognition
configurations; removal impact covers all references. Neither policy publication nor receipt reads
probe Provider, Storage or deployment credentials.

Runtime schema and store origin 62 mark this fresh-deployment format. The existing applicability
check rejects previous stores and backups before opening them for writes. Tasks retain their original
managed revision and destination within the new format.

## CURRENT — Root Web and unversioned API (Slice56 PASS / CLOSED)

The Python WSGI service owns the distinct `/health`, `/api/*` and root Web/static boundaries.
API dispatch, permission checks, error handling and audit classification interpret the same
canonical route: the segments after `/api` name the resource family directly, and new audit
records carry the canonical template. `/api/v1` and `/api/v2` are ordinary unknown JSON routes
that never authenticate, resolve Active configuration or reach a business service. Vite and the
client router use the same `/` root as Python static serving, with SPA fallback reserved for Web
navigation: built asset addresses stay artifact files, and only a dotted path outside the
allowlisted rules-edit route fails closed as an unknown asset. Retired Web prefixes render the
ordinary client not-found view at the same address. Action and recovery projections use the
current paths, while the checkpoint version keeps its historical hash input so a summary or
request pinned at Base stays confirmable; historical audit keeps its recorded route, and existing
Tasks, requests and snapshots keep their identities. Task Center obtains each exact prior manual
Organize confirmation from durable acceptance records scoped to the submitting principal. It
uses the existing admission-outcome read. Same-Task recovery continues through the existing
explicit item actions. See [Slice 56 A Final Review](https://github.com/kentinya/mediaflow/blob/ce502d161dde1268fa26a8665db14cbb932f2e57/SLICE.md#a-final-review--pass--closed).

## CURRENT — Complete V1 and migration residue retirement (Slice55 PASS / CLOSED)

[Slice55](https://github.com/kentinya/mediaflow/blob/f1a0b10e29ec6fdbdad67fd97345065113f45626/SLICE.md#a-final-review--pass--closed) 于 2026-11-19 经独立 A 终审关闭。
`V2-RETIRE-001–010` 定义当前原生 V2 架构，取代先前的 V1 共存与废弃迁移承接约定。

```text
minimal deployment bootstrap (database locator only)
  -> durable Web accounts/sessions + current complete configuration/runtime schema + managed Active
  -> native V2 + one current /api contract
  -> Task admission / claim / discovery-analysis / exact authority / execution
  -> same-Task decisions, attempts, independent Results/effects and audit
```

- **Web/transport：** 删除 V1静态模块／分派与旧 V2 migration／resolver／redirect，旧输入
  使用通用未知路由／参数错误；不保留专用退休409/410。当前 SPA／安全头及正式深链保持，
  当时的 `/ui-v2` 与 `/api/v1` 经 Slice56 切到正式的 `/` 和 `/api/*`。
  逐端点删除 V1-only／alias／旧投影，当前消费者接唯一当前契约。
  不建设 API v2、新服务器或兼容后端。仅旧传输退出，共享审核／规划／执行／配置服务继续使用。
- **Authority/engine：** 删除 legacy schedules、远程执行票据与独立 grant 的表面、模型、
  专用持久化和注入；Enabled 发布者权限／审计证据与 Run once 意图仍是当前权威。
  整理及合法续作只在同一 Task 内核调度，不装配 non-kernel discovery/execution 领取／
  旧恢复子 Task 链。内部 discovery、intent、summary、一次性授权、execution/effect 记录
  继续是当前工作证据，不成为另一队列。普通文件／通知职责保持原边界。
- **Configuration：** 最小管理 bootstrap 仅定位数据与部署身份，无完整 JSON 业务权威、
  legacy-admin、默认业务策略或旧字段转换。当前 in-memory check/publish、typed focused
  Save 与配置／结果交换继续。纯 V1／废弃迁移形式退出，当前正式 V2 字段及
  有效配置／pins 的读取和原业务语义保持，不能按实现年代删除。分类新写入以
  MediaLibrary＋path 表达，现有正常 V2 规则／pin 的目标路径不改写。当前容量键
  automation.maximumActiveJobs 和取消权限 CANCEL_JOB/cancel_job 保留，不作无关改名／
  替代键；容量／取消／实际采用规则不变。纯迁移事件映射退出，当前事件契约保持。
- **Persistence：** 新库直接完整创建当前必需结构，清除仅服务废弃版本的ALTER／重建／
  回填／接管和升级工具。Base 已接受的稳定 V2 库、已发布修订／Active、配置／业务对象、合法
  Task／请求／结果／审计继续使用，保留 IDs／关系、digest／pins、状态／目标语义／效果。
  必要最小结构调整保留有效数据并失败原子，不因重设 schema 身份拒绝现有正常 V2 库，
  不要求重新初始化／重配／重发工作。原本不支持或畸形／混合库在修改或执行前拒绝且
  原文件不变。新库无旧机制专属结构；现有 V2 结构清理以有效业务记录完整为前提，无
  自动清库／替换或历史删除。当前 reopen／备份／明确非覆盖restore 保持。
- **State/client：** 删除 paused/partial_success Task flow、Pause/resume 队列／字段／控制及
  纯废弃输入reader；文件级 partial、效果 unknown、未完成工作／human或stability waiting
  独立保留。删除旧session／响应适配、无生产者UI／导出别名，当前session与未知提交核对
  仍安全。未知来源证据、可选fingerprint和恶意持久值的保守拒绝／脱敏属于当前安全职责。
- **Artifacts：** 源／wheel／镜像／新库／示例／CI／harness／当前说明一致，不用动态导入、
  环境开关、no-op、新archive或改名保留旧兼容。不建设 V1／废弃形态接管，不改历史发布线；
  退役测试同时证明入口注销、纯废弃输入零效果、Base 稳定 V2 数据继续使用及完整旅程。

权限、完整原子发布、C复用A策略仍为C、Storage confinement/capabilities、immutable pin、
并发fence、独立primary/attachment结果、已完成／不确定非重放及OrganizerExecutor唯一
媒体mutator保持。完整范围、失败／恢复、Required Outcomes与T4门禁由Slice55定义。

## CURRENT — Slice52 experience refinement (Slice52 PASS / CLOSED)

[Slice52](https://github.com/kentinya/mediaflow/blob/19a458eb6c1a6afb8693d2757755487a58213a4f/SLICE.md#closure-packet-and-a-final-review) 于 2026-11-08 通过独立 A 终审
**PASS / CLOSED**，原 Base `9aa6054e0a2f624b9fb5c0e0fa8d70b232a6cfa8` 至实现
`f5409da41191c6e4bbf238bb7def601229fc59dc`。`V2-EXPLORE-012–015`、`V2-UX-014/015` 和
`V2-AUTO-016` 为 CURRENT，细化下方探索／共享呈现／自动化入口，历史接受身份保持。

**Explore presentation and reads:** keep React → authenticated same-origin Explore API →
ExploreService → provider-neutral port → TMDB transport and the existing trusted image/CSP bounds.
Reuse the existing page-addressable browse/search endpoints (up to 20 works, pages 1–500).
The current Web grid appends later batches and restores earlier batches on demand. A four-batch
rendered window bounds document length, and the list cache retains at most 16 pages across contexts
within the existing context/idle bounds. Preserve exact conditions/type/keyword/page query identity,
distinguish the pending target from visible results, reject late cross-context responses and retain successful
same-context results after a failed read. Cache pages/contexts remain bounded and principal-isolated.
No new endpoint, persistent catalog or provider behavior is required. Search exit/detail return
retain the browsing anchor without requiring all visited results to remain rendered.
Keep one accessible Explore workspace region without a visible page heading; align its search,
filter board and poster grid to the same compact content start as Files/Rules/Automation/Task Center,
and remove its read-only Files search placeholder.
Validate the whole page's visual hierarchy, density, proportions, spacing and typography/colour
consistency through same-viewport before/after views and actual browsing, beyond individual alignment.
The Explore modal body opts into bounded internal vertical scrolling while retaining shared
background lock/gutter/focus and accessible dismissal; detail content must reach its end at desktop,
390px and short viewport heights. The real backdrop is one non-interactive card background layer.
Header text uses a stable dark scrim and the body has an opaque light surface; the facts/overview
start on the first screen at desktop, 390px and short viewports, and missing/late art preserves the
reading start.

**All main-page transitions and content handoff:** Router/AuthBoundary/Query retain lifecycle and
authority ownership. Cover all nine existing sidebar destinations from transition through actual
pending states to ready content, including necessary page-local presentation changes; the scope is
not confined to Shell opacity or the two library pages. Eliminate abrupt whole-page flashes,
distracting loading-text/skeleton flicker, unintended layout jumps and brightness changes caused by
stacked fades. Normal differences in destination layout/content height, stable placeholders and
their smooth replacement are valid; neither any geometry change nor the mere presence of a placeholder
is a failure criterion. Do not remount business content for animation. Duration and
easing are tuning choices, not fixed numeric requirements; validate complete intermediate frames
and actual interaction under quick/cached/slow reads and reduced motion. Do not delay requests for
animation or serialize otherwise independent requests for it; preserve legitimate data dependencies,
authentication ordering and bounded rate-limit backoff. User interaction must not wait for animation.
Use stable feedback where reads actually remain pending, preserve errors and
necessary requests, and do not require one universal skeleton or redesign other page business flows.
The two library pages additionally retain separate library/directory pending states and same-query
refresh content. Entering a page must not abruptly flash the directory-refresh message, and temporary
refresh-row insertion/removal must not cause distracting flicker or unintended list jumps. Stable
loading feedback and smooth content replacement remain valid; moving an abruptly flashing message
to a fixed location alone is insufficient. Preserve failures, correct path identity and authority reads.

**Automation Open retirement:** remove the old definition/editor Web pages, Router registrations,
destination metadata, list/name entries and exclusive client dependencies; fix occurrence/history
backlinks to supported list/records. Old routes use ordinary not-found without aliases/redirects.
Keep lifecycle create/edit cards and valid deep links, focused publication, list Copy/Run once,
unknown-command reconciliation, records and exact Task links. General revision/successor APIs and
other shared backend consumers remain; this is not whole-backend Automation API retirement.
Do not delete persisted configuration, definitions, Tasks, Results, records or audit history.

Implementation: pending feedback is revealed after a real read persists for 400ms; requests,
errors and ready content are never delayed. The Shell slides the nine sidebar destinations at
full opacity. Existing local content reveals never dim the entire page. Both library pages reserve
a refresh-status slot. In a direct Settings entry the engine-read region interpolates read-stage height
changes over 300ms; sidebar entry prepares the default form before the shared slide. Settings tabs keep
the current pane during a cold read and reuse the shared wait line. Returning to the runtime form
leaves it at full opacity. Reduced motion settles statically. These are
presentation choices, not numerical product acceptance requirements.

No schema, execution engine, permission model, Storage mutation or new recovery state changed.
Shared modal/Shell changes require directly affected regression; any actual change to Active,
permissions, mutation, concurrency or core safety requires Test Level reassessment under the workflow.

## CURRENT — V2 Explore homepage (Slice51 PASS / CLOSED)

[Slice51](https://github.com/kentinya/mediaflow/blob/c0a02875e53f249f1ac7d22b9b667c6a453c87b9/SLICE.md) passed independent A Final Review on 2026-11-07, original Base
`214b69b1e64b24fc22068c2e1760cd1b0c6ac787` through implementation `30c99f1bdcd9be2cb51ac82f78bc4b07eaea3113`.
`V2-EXPLORE-001–011` are CURRENT. Dashboard Web/API/CLI and their dedicated implementation and
consumers are retired without compatibility. No media pipeline, execution authority or schema changed.

**Read boundary:** React → same-origin Python READ API → `ExploreService` → provider-neutral
`ExploreProvider` port → production `TMDBProvider`/`TMDBClient` transport. The optional browsing port
is separate from organizing's `MetadataProvider`; domain/application/API/Web use internal query,
bounded page, options and detail models rather than TMDB DTOs. Work identity is provider + movie/tv +
provider ID. TMDB rating/vote count is independent of matching confidence; no parser/recognition or
local-ownership assertion is involved.

**Deployment/API:** reuse deployment-owned TMDB credentials and the lazy provider bootstrap. Only
an explicit Explore read resolves the provider. API surfaces are `GET /api/explore/browse`,
`/search`, `/options` and `/{movie|tv}/{id}`; every read authenticates and requires READ before
provider/cache access. Missing deployment configuration identifies environment injection/restart/reload
recovery without exposing values. No dedicated no-Active/no-library startup mode was added.
Queries use Chinese-first provider text with honest original/missing fallback. Browse/search are
separate: filters map to real genre/original-language/first-release-year/rating/vote-count parameters,
and search sends only supported type/keyword/page values. Rating sort defaults to a 100-vote
floor when the caller omits the count. Unknown/duplicate/invalid parameters fail before provider
work. Pages are 1–500, up to 20 works per page,
keywords 1–200 Unicode code points. Safe errors separate API identity from provider credentials,
missing work, rate limit, timeout, unavailability and malformed responses. Upstream 401/403 carry
provider-specific codes, so a valid MediaFlow identity is retained.

**Bounds/cache:** reuse existing concurrency, timeouts, finite retry/backoff and 429 handling.
Explore opts into a streamed 2 MiB metadata-response bound; organizing keeps its original transport
behavior. Explore has a separate 256-entry capacity-bound TTL cache (list/search 300s, detail/options
3600s), keyed by source instance/locale/operation/type/query/page and applied values. It never bypasses
API authentication. Client reads have a five-minute idle TTL and a bounded 16-context LRU, with exact
query identities and independent detail reads. Browse and search read one adjacent batch at a time.
The grid deduplicates full work identities across its four displayed batches and preserves a visible
work and its offset as distant rows are recycled. A completed read can wait in the 16-page cache
while the reader continues toward the other edge. A failed batch retains the displayed range and
offers a retry of that batch. Condition/type/keyword changes isolate old responses.
A successful upstream zero-page response is normalized only when both total results and items
are empty: internally one displayable empty window,
zero results, no fabricated work or next page. Inconsistent/negative/wrong-type totals still fail.

**Images:** safe provider paths are single bounded segments, never arbitrary URLs, traversal,
query/fragment or encoded separators. Web derives fixed `https://image.tmdb.org/t/p/` URLs with
allowlisted sizes. Only V2 `img-src` adds that exact HTTPS host to `'self'`; other CSP directives and
V1 security headers remain. Public images receive no API/Provider token. There is no server image
proxy, image cache or object URL lifecycle. Missing/broken images render placeholders and preserve
text/detail access. TMDB source and attribution are visible.

**Accepted Explore presentation corrections:** independent B reviews record
[PATCH-20261108-1](https://github.com/kentinya/mediaflow/blob/6220e369b4f8b7830a8a67ae9c8a6a3fd6e81134/TASK.md)
for filters, attribution and detail return, and
[PATCH-20261108-2](https://github.com/kentinya/mediaflow/blob/2ed492b10a87e2d4a7de7279bb35fa740ba85d43/TASK.md)
for the workspace boundary and detail reading. Original Slice51/52 acceptance identities remain.
`ExplorePage` renders one labelled workspace region with type, sort, genre and language chip rows.
Genre and language chips use the shared wrapping layout. Language chips use the available catalog in
reference order. The compact rating slider commits integer minimum ratings and clears the minimum at
zero. Search, filters and grid share the compact content edges used by Files, MediaLibrary, Rules,
Automation and Task Center.
`ExplorePosterGrid` fades in a newly ready poster in its original slot over 300 ms. A previously
displayed poster and reduced-motion mode use direct presentation. `ExploreDetailCard` renders the real
w780 backdrop as a decorative card layer behind a stable navy header and opaque light body;
poster, rating/genres and the overview start are visible without scrolling at desktop, 390px and
short viewports, while the bounded body reaches every remaining fact and the single exact-work
TMDB logo/link action. The old Explore attribution component and list banner are removed.
`AppShell` mounts the static `features/about` card from its sidebar entry, using shared ModalCard
focus/scroll/exit behavior. About owns the approved same-origin logo reference, full notice and
TMDB home link; Shell does not depend on Explore. Opening/closing About adds no route, API request
or Provider read, and preserves the page position and focus.

**Routes/presentation:** `/explore` is the default connected homepage and sidebar identity;
other supported intended routes keep their authentication continuation. A Chinese filter/search
page renders a 2:3 grid (two columns at 390px), bounded manual paging and an exact-work centered
`ModalCard`. Close/Escape/browser Back preserve list conditions/current page/scroll/invoker focus and do
not replay a Shell transition. The bounded `detail` parameter supports in-page navigation.
Detail navigation explicitly uses `resetScroll: false` when opening a work or replacing a detail
entry on close. Browser Back/Forward keep the existing Router history behavior; the list stays
at its non-zero position throughout loading, failure, recovery and dismissal. Global page-navigation
scroll behavior and the shared scroll lock are unchanged. Independent detail deep links and
refresh/re-authentication session restoration are not promised. Loading,
empty, first-page/pagination/detail/image failure and recovery stay separate. 401/disconnect clears
authority-related query state; 403 does not masquerade as empty data.

**Dashboard retirement:** route/command registration, dedicated parameters/help/rendering,
`domain/dashboard.py`, `application/dashboard.py`, SQLite aggregation/helpers and runtime service/
library-count injection are removed. Old Web addresses use ordinary not-found; authenticated old
API requests use generic 404. Slice51 verified the old command's parser refusal before Slice 58
retired the general CLI. No redirect, alias, 410,
retirement page, empty-success response or renamed aggregation remains. Shared CountGrid/CSS,
Task Center/Automation/notifications/system reads and durable records are retained. V1 only loses
the Dashboard view/default request; no V1 Explore or broader repair was introduced. Shared startup,
identity/static/packaging/security probes now use supported Provider-free reads and preserve their
original purpose. Public authentication/audit/initialization remain; old requests perform no extra
Dashboard/Provider/media/task/configuration work. No schema/data/history cleanup was added.

**Effects/evidence:** Explore does not access media Storage, create Tasks/Results/grants/Drafts/Active,
start services or invoke processing/notifications. RBAC/redaction, confinement, immutable pins,
five-state flow/independent file results, C→A identity and completed/uncertain non-replay remain.
T3 validation uses production Web/Python/adapter over a local upstream and local fixture images,
covering desktop/390px reads, recovery, authority, exact return and zero business effects. Full release
matrix, real TMDB, production deployment, old-task migration and cross-version upgrade are not claimed;
exact runs, reuse, prior failures and limitations live in the Contract and B Closure Packet.

## CURRENT — V2 dialog, readability and navigation experience (Slice50 PASS / CLOSED)

[Slice50](https://github.com/kentinya/mediaflow/blob/214b69b1e64b24fc22068c2e1760cd1b0c6ac787/SLICE.md) passed independent A Final Review **PASS / CLOSED** on 2026-11-07,
original Base `6cd881f0311c9e53bfc6b0ab754bfbe9acefbfd0` through implementation `6b0927328a7bf0873faffce9cb38007fd4607764`.
All original eight `V2-UX-005–012` and added Automation stability `V2-UX-013` contracts below are
CURRENT. Changes are confined to Web presentation, its state/read compatibility and documentation;
no backend capability, schema, task lifecycle, recovery engine or configuration authority was added.

**Presentation reuse:** use the existing Automation create/edit card as the visual/interaction
baseline: backdrop, centered card, header/body/footer hierarchy, entry/exit, focus, narrow layout
and reduced-motion. Extract/reuse feature-independent presentation only as needed; Automation
fields, saved-definition identity, command sessions and authorization stay with Automation.
Task detail has its own readable content/size; Storage and library forms keep their own models,
Provider fields, validation and checked publication. No broad design-system rewrite is required.

**Automation card stability:** treat list-to-create/edit and their close paths as overlay navigation
that preserves background scroll and content, using the existing Router's local scroll-reset control
or equivalent; avoid unnecessary background remounts and never reset then visibly restore the page.
Keep shared scroll locking with stable page width and restore the original viewport when the overlay
closes. The [shared Web presentation](#api-and-operator-web) defines the current scroll indicators.
Use a responsive bounded card layout for both authority/definition loading and form content so
the centered card does not jump from a short shell to a tall form. Keep header/close/primary actions
stable and long content internally scrollable; do not defer real failures behind endless animation.
Focus must not add background scrolling. Deep links, same-definition readback, current authority,
exact-value/Active pairing, unsaved/in-flight guards and unknown-publication reconciliation stay with
their existing owners. Do not skip reads, reuse stale authority for submission, or replay commands
to make loading appear faster. Share this corrected presentation with the selected cards as needed;
do not rewrite the global router, fields or command models for the fix.

**Task detail:** existing authorized Task overview/item/result/plan/log/audit/export and recovery
reads/commands remain the source of truth. The same selected task and supported deep links render
the card over the list, retaining bounded list/detail URL/return state. Technical evidence may be
grouped/collapsed but stays reachable; priority summaries must preserve flow/file separation,
actual failure/unknown effects and four-type decision/analysis/summary/explicit continuation.
Closing is presentation only, not cancellation or a fresh command; unconfirmed command identity
and reconciliation must survive the existing allowed leave/reopen paths.
The accepted [standalone presentation correction](https://github.com/kentinya/mediaflow/blob/db54158dbb5ee9df3b67c26f38999ba87ea6281a/TASK.md) orders the overview as flow → progress → independent file results and renders available cancellation
in the Task action row. File processing summaries read the exact item's captured plan/analysis,
including identity, naming and classification; raw tokens and read-only recovery diagnostics are
collapsible. Storage and library bodies settle in when their placeholders are replaced, using local
presentation only; Router/Query retain ownership of reads and mounted route lifecycles.

**Storage and libraries:** replace the selected drawer containers with centered cards and improve
their action menus/confirmation presentation while using existing exact Active projections,
provider-specific form models and focused checked commands. Preserve unexposed fields, immutable
edit IDs, RBAC, references, optimistic concurrency, input/error state and unknown-publication
reconciliation. The Storage workspace's current presentation and receipts are specified in
[Storage abstraction](#storage-abstraction). Library configuration removal is distinct from
physical entry Delete. No UI presentation step creates/migrates/deletes a directory, grants
authority or replays work.

**Files navigation and loading:** remove both page-local directory-tree render/state dependencies
that are no longer consumed, while preserving exact library-kind/path identity, breadcrumbs,
folder/parent/root navigation, selection, list/grid, refresh and bounded paging. Do not
remove state still required by ordinary commands or organizing return paths. Shared Shell global
navigation remains. Apply the shared page transition only between the main pages reached through
existing V2 sidebar entries, based on destination-page identity rather than link origin or every URL
change. Tabs, detail subroutes (including their deep links), library/path changes and card open/close
within the same main page do not replay that page transition; retain existing navigation/return/
authentication compatibility and legitimate local motion. Handle selected cards through their own
overlay transitions. Coordinate the existing Router/Query lifecycle with separate library-list/
directory loading states; undefined data is not an empty list. Show placeholders only where data is
actually pending; fast responses/valid cache may show content directly, without forced playback or
serial requests for animation. Preserve same-query refresh content and authoritative errors, reject stale
cross-library/path responses, respect reduced-motion, and do not remount/replay business commands
for animation. The shared main-content surface remains mounted across page identities; only
its opacity entry changes, keeping AuthBoundary/Outlet lifecycle and URL state owned by the Router.
Library Save verification retains the submitted candidate across allowed card close/reopen, reads
the exact current Active projection and requires explicit intent before any further fenced Save.

Under Slice52, all nine sidebar pages also coordinate their actual read feedback and content
handoff; their business functions remain unchanged. Python API/application/runtime/persistence
retain authority. Current Web sessions and script tokens follow Slice57. The 401/403 and
account-scoped query boundaries continue to apply. Reads/animation are zero media mutation, and
the existing safety/pin/fence/non-replay contracts remain. The accepted CURRENT architecture below
and earlier Base/Head/closure facts remain valid; these CURRENT presentation contracts supersede
only the selected old side-detail/drawer/tree geometry.

## CURRENT — Automation forms and direct Run once (Slice49 PASS / CLOSED)

[Slice49](https://github.com/kentinya/mediaflow/blob/6cd881f0311c9e53bfc6b0ab754bfbe9acefbfd0/SLICE.md) passed independent A Final Review on 2026-11-05, original Base
`02fb77dd713bad4dd51c29b6cfc5556ddd6d5b4e` through implementation
`9d6b78147d90b950ed2333f9747facc77bf0391a`. These `V2-AUTO-013–015` contracts are CURRENT,
replacing the earlier disabled-only focused create result and navigation-only list Run once.
Original accepted Slice boundaries and unchanged execution safety remain.

The user-authorized 2026-12-02 V7 correction keeps the existing Create/Edit/Copy/Remove/Run-once
commands and execution authority. The Web Copy card sends an optional typed `object` beside the
same source/observed-Active envelope; omission retains the legacy authority-only Copy request. The
backend requires a fresh ID, disabled state, current source reference and unchanged permissions.
An edited Copy also sends the random request identity retained with that frozen candidate. Copy
reconciliation matches that exact request, principal, source, observed Active and copy ID; a copy
ID without request identity is ambiguous and stays unknown. The read returns the committed
candidate's name from durable evidence and the current saved state separately. An empty snapshot
never proves non-submission while the original request may still commit.
`GET .../removal-intent` extends the existing durable command-evidence chain for read-only
reconciliation by the same principal, source and observed Active revision. Each submitted removal
also carries a random request identity into its checked DELETE audit; reconciliation matches that
identity when supplied. An explicit refusal of that same identified removal is recorded in the same
audit chain, so a dropped refusal reply returns this request's `rejection` instead of remaining
unknown. Missing records, another request's command or a later definition state never prove refusal.
A legacy pending record without a request identity never claims a newer identified submission, and
another tab's command with the same principal/source/Active fence is not this request's result. A
proved removal is ordinary success only while the exact ID is still absent;
a re-created or unreadable current state remains a short notification describing the historical
removal, current state and next action. It does not alter the removal transaction. Run-once
confirmation and inline record expansion are Web presentation; the admitted request, Task identity,
pins and non-replay behavior are unchanged.

**Shared form and entries:** New, Edit and Copy share field validation, a compact directory picker
using the existing bounded ResourceLibrary Files read, and the schedule controls. The Web form
renders the first upcoming time from the existing preview response. Changing only enablement does
not invalidate or refetch the preview; changes to the preview candidate still use the backend
calculation and discard out-of-date responses. Frequency transitions change presentation only.
Keep distinct create/edit IDs, exact candidates,
observed Active versions and command identities. The existing creation and saved-definition edit
routes, ordinary links and direct-entry/login continuations lead to that experience over a bounded
list return context. Reuse the shared form and backend validators. The inventory reads published
definitions, and removed definitions remain available as read-only history where supported.
Copy and removal retain their existing permission checks.

**Optional enablement and later enable/disable:** one ordinary form submission carries the explicit
create-time enable choice; the default remains disabled. Reuse existing focused publication and
shared permission/validation/audit/intent authority. The implemented create command carries a strict
optional top-level boolean `enabled`; omission stays disabled, while true enables the normalized
candidate in one atomic publication. An enabled candidate alone cannot bypass explicit command choice.
Each publication validates the whole candidate, changes only the submitted definition, and commits
the new Active and its audit atomically. Enabled publication requires the same
real principal's `GRANT_UNATTENDED_EXECUTION` and exact saved effective scope as current enabled edit.
No implicit enablement from omitted input or invalid truthy values is permitted. Copy stays disabled.

Bind original user choice, submitted action/candidate and observed base for the current
principal-scoped submission. Reconcile unknown outcomes against command/activation audit,
and read the current Active separately: `current`, `modified`, `absent` or `unreadable`. Historical
publication never substitutes for current saved state or automatically republishes an enabled value.
There is no composed-step intermediate result in this atomic implementation. Normal later
enable/disable remains available in the edit card, independent of its initial state. Definition values
and their publication fence come from the same fresh edit projection. Independently newer form
authority cannot repin older cached values. Peer
changes require explicit reread; later input is preserved. Publishing performs no Task admission/Storage effects; the
resident Scheduler independently follows the schedule using existing pins and live authority checks.

**List Copy and form controls:** the accepted [standalone UI correction](https://github.com/kentinya/mediaflow/blob/8a37d1a17526347116df528dcba0467f0fdfe766/TASK.md)
opens the shared editable Copy card from the inventory beside Edit. The copy-candidate and
form-authority reads must identify the same Active revision/version/sequence; only that authority's
digest is submitted with the actual edited candidate. Version checking is read-only: an unchanged
target or source may use the checked baseline for a new explicit Save; a changed object requires
reopening. The optional candidate is disabled and has a fresh identity; the legacy body
with only the source/Active envelope still clones the saved source as before. Backend command
availability, source validation, publication and concurrency checks remain authoritative.

**Bounded feedback and receipts.** The [shared feedback policy](#shared-workspace-feedback)
applies to all five commands. Send and lock each command immediately.
The shared submission mechanism reveals progress only in the primary button after 0.5 seconds,
with at least 0.5 seconds visible once shown from its first paint; fast results without visible
progress hand over immediately and no receipt wait extends the minimum. This presentation never gates the command or required
reads. Bind action, principal, target, observed version and frozen candidate as applicable.
Within eight seconds, look up only evidence for the original request; never resend it. If still
unconfirmed at the deadline, close the card and show `操作超时，请以实际页面为准`. Stop old receipt
reads and ignore late UI results; refresh reads the current inventory only. The Web deadline does
not cancel a dispatched write or imply any durable outcome.

Create/edit use one compact enable switch; only Create/Save publishes its choice. Removal opens
from the list with exact impact and authority. Five entries and the picker use shared opening
feedback over the existing list or form: 0.5-second reveal, 0.5-second minimum when visible and one
eight-second read deadline. Ready data replaces loading in the same card. Definite failure and
timeout use distinct close-only states; abandoned reads cannot open stale cards. Directory browsing
still uses the confined ResourceLibrary Files read. These Web deadlines do not change provider timeouts.

The Web reads bounded batches with the definition API's raw ID ordering (`sort=id&limit=20`):
the complete authorized population is sorted before paging. New definitions appear at the top
temporarily, copies immediately after their visible source, and edits stay in place; refresh
clears temporary placement. A confirmed save outside the loaded range supplements the same-version
row by exact ID and continuation deduplicates by ID; version change or stale cursor rebuilds the
browsed range from the first batch. The backend rejects new Create/Copy publications at the
10,000-definition limit. Old definition cursors are ignored by the Web; the API's prior orderings
and execution-record paging remain available. On confirmed success, the card and backdrop exit
before the matching readback row highlights; the current row is compared with this submission's
evidence separately, so another session's change is shown as current and never falsely highlighted,
and a recovered readback does not replay the highlight. Failed readbacks show `清单读取失败` with
manual retry and one silent retry while keeping the result; row feedback uses the shared 560 ms
highlight / 180 ms removal motion.
Historical Copy evidence can describe a prior publication in the toast but does not
highlight an absent, changed, or unreadable current row.

**Direct list command:** read the backend's exact saved-definition/configuration identity and action
availability, then open a bounded confirmation using the existing Run once admission and
request-lookup service. Cancellation writes nothing; confirmation sends the exact row snapshot.
Expose any necessary bounded read identity through the existing projection rather than deriving
authority from browser state. The edit page/card has no Run once button; the list is the ordinary
Web command entry. Reuse the existing backend admission/request-lookup behavior within the
submit window.
Admission is a short `已受理` toast, without a Task link. A proved refusal is a short reason in
the same place. The shared deadline and request lookup handle missing replies without new work.
No file selection, grant, manual pre-analysis, post-admission gate or browser execution engine is
introduced; backend full analysis/planning/checks remain required.

Execution records use the existing bounded read projection and bidirectional cursor API contract:
the API rejects mismatched scope/direction and preserves counts before paging. The Web list reads
20-record forward batches from the response `next_cursor`, appends on scroll, deduplicates by
`recordId` and stops at the end without page controls, keeping expanded rows, focus and reading
position. Filter/clear changes start from the first batch and isolate old responses; a failed
continuation retries only that batch, an invalid cursor rebuilds the loaded range from the first
batch under the same filters, and old Web `cursor/dir` addresses no longer address a single page.
Their table has five columns; the definition cell's native button and the summary row toggle one
detail row through `aria-expanded`/`aria-controls`. This changes no Task outcome, time source,
history or permission.

**Source composition and confinement:** validate the saved ResourceLibrary binding and optional
definition-relative source before joining. Derive the canonical Storage-relative effective root
consistently at admission and Worker verification, including a whole library at a nonempty root.
Canonicalizing trusted composition must not legitimize unsafe caller input, absolute paths or
traversal, replace Storage identity, or expand the pinned source. Preserve strict invalid-input and
pin-mismatch refusal. Fix the representation mismatch without rewriting admitted Task pins/history,
rescanning old failed work or changing flow settlement. Directory reads preventing a complete scope
remain flow failure; ended individual file read/processing failure does not itself fail the Task.
Complete enumeration, stability, budgets, source history/ownership, claims/fences and
OrganizerExecutor-only mutation remain unchanged.

No schema, configuration store, queue, engine, status or recovery product was added. Fresh new work
and same-version restart/readback are covered; old-task conversion, cross-version upgrade and
production external-service validation remain excluded. No admitted pins/history are rewritten.

## CURRENT — Task flow status and Automation success rate (Slice48 PASS / CLOSED)

`V2-TASK-012–014` / `V2-AUTO-012` passed independent A Final Review on 2026-11-04 under
[Slice48](https://github.com/kentinya/mediaflow/blob/02fb77dd713bad4dd51c29b6cfc5556ddd6d5b4e/SLICE.md), original Base `ba84272721961c970f1eb85d616a0d129523ab92` through
implementation `a80015e2f7d46e3ad1b8f7b14c453d1030e62104`, including A48-01.
This CURRENT contract supersedes the affected earlier aggregate/recovery/rate/record meanings.
This amends Task aggregate settlement, Automation rate predicates and execution-record Task result/
status filtering under `V2-AUTO-006`. The processing pipeline, Task ownership/queue engine,
media execution authority and original times/attempts/file-effect history retain their boundaries.

```text
existing admitted Task + flow stage/completeness/control/fatal-flow evidence
  -> shared application flow settlement -> five-state durable Task
  -> Task/run projections + Automation Task-only success rate and execution-record Task results

TaskItem / Result / attachment / operation / effect certainty
  -> independent file results, processed progress, history gate and safe recovery
  -> independent file-result counts/detail in Automation execution records
```

**Settlement contract:** current persistent Task and ordinary Task projections use pending, running,
completed, failed and cancelled. Required human waiting stays running with a stage/reason; queue
eligibility and unavailable reads are not extra lifecycle values. Partial-success/paused cease to be
current Task statuses, while existing per-file/attachment/transfer-operation results remain distinct.
The older TaskStatus/pipeline vocabulary cannot become a second durable lifecycle. Centralize the
flow policy at the existing application boundary, with fenced repository enforcement; no parallel
engine or file-count heuristic may overwrite a Task-level failure or acknowledged cancellation.

Completed includes normal closure and file-processing attempts ended by technical failure, including
timeout/interruption, missing formal file Results and unknown Storage effects. Do not require actual
file results, effect verification or remote-stop proof to close such an attempt. Preserve known
steps/failure evidence and explicitly retain missing-result/unknown-effect truth. Genuine remaining
machine work, a currently executing local call and required human decisions stay unfinished; an old
processing marker from the ended technical attempt does not itself prove live work. Task closure must
be persisted under the current owner fence, without a Task-level flow failure or acknowledged cancel.
Task-level root/incomplete traversal, unavailable required pin/relations or orchestration errors may
fail the flow if they prevent normal completion. Distinguish bounded isolated file errors from
failure to prove scope completeness. Missing Worker/claim expiry/loss alone is not failure; a database
write failure is not proof that a terminal state was persisted. Stage, error origin, progress,
successful file counts and effect certainty stay explicit and backend-authoritative.

**Safety and continuation:** retain same Task identity, admission/claim/capacity/source transactions,
immutable pins, cancellation precedence, safe publication and uncertain non-replay. Retire/fence an
ended technical attempt without waiting for a missing file Result; do not keep its ordinary Task slot
solely for that missing result. Task completed never grants replay or clears protection for a genuinely
live mutation. Any still-needed protection against uncertain effects stays authoritative, and known
Results/steps are not overwritten or invented. No new remote-stop detector or verification gate is
selected. Existing four-type continuation may explicitly re-enter eligible work;
no status grants execution or clears a business problem. Recovered file success remains evidence-based.
Automatic history exclusion/new-manual warning uses actual latest formal file outcomes, never parent
Task flow status. Shared ordinary-file Task aggregates adopt this meaning without redesigning their
operation results/queues. Copy/Move/Delete already use Tasks; their operation projections must derive
success/failure/partial/unknown from operation evidence rather than map Task completed to successful
file mutation. Their status remains on the originating library page. Reads/analysis remain mutation-free.

**Metrics contract:** the server uses current durable Task status over the existing authorized
Automation due/definition Run once admitted cohort/local-month window: completed Tasks divided by
completed+failed Tasks. Cancelled and pending/running are excluded from numerator and denominator;
no completed/failed Tasks or unavailable evidence yields no rate. Cancelled Tasks remain in records,
admitted totals and all-ended counts, outside active counts. Server/API/Web denominator explanations
and validation must not reuse the all-ended count (which includes cancellation) as the rate denominator.
Both automatic due and the definition's Run once count. Files manual organizing and
ordinary file operations do not. Explicit continuation keeps the original cohort identity without
another admission. Count stable Task identities once before paging. Remove primary/attachment
success/effect-certainty and frozen file-derived stage-outcome predicates from the rate. Current
lifecycle changes under legal continuation can change the contribution but cannot create another
admitted run. Actual file counts/effects and no-work reasons remain distinct: zero successful files or
absent file Results do not prove no work. Formal per-file Result presence is not a success-rate predicate.

**Execution-record contract:** Task Center and Automation execution-record Task results use the
same current durable Task flow state on a consistent read basis. Each surface applies that flow-state
meaning within its own authorized population. Record status filtering/counts/paging use that flow
state before page limits, with independent bounded file-result counts/causes/effects.
A completed flow with ten failed files displays completed flow plus ten file failures and counts as
Task success; a file-derived initial-stage failure cannot replace the Task's execution result.
Missing Task truth stays unavailable, without guessing from file results. Current lifecycle changes
under permitted continuation update the displayed Task flow state and rate contribution; they do not
rewrite original execution times, append-only attempts or file/effect evidence. Keep records compact,
read-only and free of new execution/recovery controls. No second history/metric execution store is
required. This amends `V2-AUTO-006` result/filter semantics while retaining scoped zero-write reads.

**Consumers/persistence:** audit Task settlement producers, Task/run API and Web models/filters,
Task Center views/counts/progress, ordinary-file service APIs, Automation metrics/readback and existing
export/log/notification Task-status consumers. Unavailable reads do not invent a sixth
state or coerce corrupted facts into pending/completed/failed. Fresh/new work and same-version
reopen/restart must preserve five-state flow, independent results and fences. Old-task/status
conversion, bulk relabelling, cross-version upgrade/rollback and data clearing are not selected.
Any retained historical reads preserve original evidence without restoring paused execution.

## CURRENT — Unified Task scheduling and organizing execution (Slice47 PASS / CLOSED)

**2026-10-31 user amendment:** Organizing AND ordinary-file operations (including Copy/Move)
retire Pause and resume-from-pause across Web/API/CLI and live dedicated dispatch. This supersedes
REQ-TASK-004 / V2-OPS-007 and affected CURRENT/TARGET pause requirements. Cancellation remains
cooperative and preserves completed/uncertain effects. Four-type organizing decision/analysis/
summary/explicit continuation, human/stability waiting and fences remain. The user confirms no
currently paused organizing Tasks: do not build a pause migration, restoration or compatibility
executor. Existing history stays readable without deletion, false relabelling or automatic replay.
The retirement is accepted under Slice47 AC-19 / V2-TASK-007.

`V2-TASK-001–006` and committed [Slice47](https://github.com/kentinya/mediaflow/blob/ba84272721961c970f1eb85d616a0d129523ab92/SLICE.md) select removal of the independent Job system.
This section is CURRENT; affected Job-based contracts are superseded by one Task-owned
scheduling/claim/execution lifecycle. Slice46's Contract/A review remains at
`5144ab1fc2344b06194969cc2c496835729664c0:SLICE.md`; no old acceptance is rewritten.

```text
Files manual / supported API / Automation Run once / Scheduler due occurrence
  -> shared Task admission (scope + trigger + authority + immutable configuration pin)
  -> Task-owned bounded queue eligibility and Worker claim/heartbeat/fence
  -> shared organizing application engine
  -> discovery / parse / recognition / metadata / naming / classification / plan
  -> authorized OrganizerExecutor -> independent TaskItem / Result / effect evidence
  -> existing four-type decisions + exact analysis/summary + explicit continuation
     in the same Task, excluding completed/uncertain effects
```

### Task identity, scheduling and engine

One newly admitted organizing work keeps one Task identity through discovery, business waiting,
confirmation, execution and safe continuation. TaskItems keep source identity and independent
checkpoint/plan/effect/outcome evidence. Internal attempts may append durable evidence, but have
no independent queue or top-level work identity. Current Task lifecycle/stage and original attempt
outcome are different facts; a later aggregate transition cannot erase original Results/failure.
The Task identity is fixed; the physical TaskItem ID is not prescribed. Reused or versioned item IDs
must preserve prior IDs/history and explicit durable same-Task/source-version/pin lineage, accurate
file counts and supported links, without duplicate source ownership or widened content/authority.
Reuse existing evidence/relations; no new mapping or recovery subsystem is required. Earlier attempts
inside supported same-version work retain their identities, relations and original outcomes.

Task owns atomic bounded admission, ready/queued eligibility, current Worker claim generation,
heartbeat/staleness and cooperative controls. Every item/result/aggregate publication observes the
same effective fence. Source ownership spans human waiting work; an execution lease is not
its substitute. Human-waiting work does not busy-loop in claim selection. One system organizing
capacity counts distinct Tasks across manual/due/Run once with pending machine work or a running Worker stage
once, including discovery, analysis, execution and machine-timed stability waiting. Wholly human-waiting
Tasks with no queued/claimed machine work use zero slots. Cancellation requests keep the slot until
active work/calls reach the acknowledged safe boundary. Re-entry and authority consumption share
the capacity transaction: full capacity preserves the existing waiting Task and choices/
summary/results without consuming authority or registering automatic continuation. A full due tick
keeps occurrence/due state unchanged; an exact admitted duplicate reconciles without another slot.
Decision Save is non-queued and needs no slot. Slot release changes neither source ownership nor
effect certainty; capacity is not process/thread parallelism. Discovery,
manual intent/summary/authorization and execution-step records keep their real evidence and authority
roles without acting as alternate organizing queues or competing scheduling owners.

Manual and automatic entrances use one application engine. Entry context preserves existing source
selection/filtering/limits/stability and trigger-specific authority. Files manual retains initial exact
summary/selected confirmation. Scheduled work uses current checked Enabled intent; Run once supplies
one-run saved-scope intent without changing due state or adding another initial confirmation.
Four-type recovery retains explicit safe continuation in every case. Scheduler admits Task and
occurrence/due-state idempotency atomically; it never chooses media policy or invokes Storage mutation.
Worker consumes Task/pin directly; no CLI-output parsing or separate Job execution bridge remains.
Only OrganizerExecutor mutates, with current permission/effect/scope/capability/source/fence checks.

### System runtime settings — user amendment, 2026-11-03

`V2-TASK-011` replaces the Automation-only boundary with three fields in the existing System
Settings page. Remove Automation's settings tab/form and duplicate ordinary editors; old links
navigate to System Settings. Reuse the existing focused API and managed checked publication,
validation, submission reconciliation and per-instance adoption evidence; no new store or endpoint
is required. The publication changes only the submitted runtime settings.

| Existing key | CURRENT consumer |
|---|---|
| `automation.maximumActiveJobs` | One atomic organizing Task allowance, integer 1–10000, shared by Files/API, due/Run once and same-Task machine-work re-entry. It is not execution parallelism; ordinary asynchronous file work retains its existing admission rules. |
| `automation.workerPollSeconds` | Shared resident Worker idle-work cadence for organizing and both library kinds' ordinary asynchronous copy/move/delete. No per-origin cadence or new parallelism. |
| `automation.schedulerPollSeconds` | Scheduler checks for due Automation definitions only; not manual/Run once submission, Worker polling, Cron/interval/timezone or notification cadence. |

Backend-proven origin/definition provenance still determines intent, audit and trigger semantics,
not separate allowances. Apply capacity/eligibility/authority checks in the same repository
transaction at admission/re-entry. Preserve source ownership/fences, full/waiting/cancellation
settlement, exact duplicate reconciliation and current execution pins. Refusal preserves choices,
summary/results and authority; full due work remains due. Explicit runtime overrides and truthful
consumer adoption remain. Configuration/heartbeat rechecks do not become early business polls.

Remove `automation.staleJobAgeSeconds` from editable fields, typed effective values, runtime/API/CLI
arguments, effective/adoption readback and new defaults. Read existing immutable documents with
the old key ignored, preserving raw JSON/digests and legitimate admitted pins; field-edit commands
reject the retired parameter without publication. This does not select old-task/cross-version
upgrade support. Do not add a no-progress observer or Task runtime deadline.

Current Worker heartbeat staleness uses `max(3 × heartbeat interval, 10s)`; claim validity compares
expiry to current service time and each runner renews under its own existing lease. Provider/Storage
adapters retain their individual call timeouts. Preserve these judgments and effect uncertainty:
heartbeat freshness is not business progress, lease expiry is not proof of task failure, and a call
timeout does not prove no mutation. No automatic uncertain replay, forced cancellation or new
supervision is selected. Task47.6 passed B T4 acceptance and the complete original Slice
Base..Head passed independent A Final Review; the accepted Head is recorded in the Contract.

### Recovery, queries and original execution records

Reuse existing Recognition, Metadata candidate/correction, Classification and Conflict forms,
checkpoints, decisions, exact-source analysis, summary/selected confirmation and per-item safe
remaining-scope checks. Migrate their dispatch/relations to Task/TaskItem; do not rebuild recovery or
admit a second top-level organizing Task for newly started work's continuation. Do not repin,
refresh consumed authority, reprocess successful siblings or replay uncertain effects.

Restart/claim-loss continuation uses only supported existing control/recovery boundaries, durable
proof that remaining work is safe, and normal pin/source/authority/fence rechecks. A mutation
dispatched before interruption without durable outcome proof remains uncertain and cannot replay;
lease expiry, timeout, restart or an absent Result does not establish absence of effects. Preserve
the affected step and unaffected siblings' existing permitted actions without promising seamless
automatic continuation at every crash point or adding technical/attachment-only recovery paths.

Queries use Task identity across authoritative organizing lists/counts/cursors, local Files readback,
Automation inventory/records/metrics, bounded scoped logs/audit and JSON exports.
Task Center's two Web views, four-type union and technical-history restriction remain. Original
Automation execution outcome/time/effects are retained independently of current handling, including
no-work/pre-start failures and attachment evidence. A recovery never creates another original
execution. Under accepted Slice48, legal continuation can change the current Task flow result;
original times/attempts/file effects stay factual. Immutable attempt evidence stays inside
the Task/Result responsibility; no independent history execution engine is created.

### Fresh initialization, same-version persistence and Job removal

The supported journey is fresh initialization → submit new work → same-version reopen/restart →
inspect or safely continue that work. Runtime schema, source, installed package and container have
no independent Job table/index, redundant Job-only columns/FKs, repository/domain/service/dispatch
or API/CLI/frontend surface. No compatibility executor, second queue or dual write remains.

Same-version persistence preserves Task/item/attempt relations, admission/pre-start failure,
definition due/occurrences, authorization consumption/audit, decisions/continuations, operational
logs, requests, immutable pins and primary/attachment effects. Exact durable links support readback
and safe continuation; names/timestamps/current Active never reconstruct authority. Retained links
resolve read-only to proved same-version Task/history or bounded unavailable/denied evidence.
Existing schema-readiness and claim/fence checks remain effective. Initialization/reopen failure
does not present an incomplete database as ready or change existing durable work. Pending work
retains its legitimate intent/pin under existing restart rules; entered/partial/uncertain effects
are never blindly requeued. Validation uses isolated fresh/same-version databases and existing
test infrastructure, never user databases/media.

Old-task/Job conversion, old-identifier mapping layers, cross-version upgrade/rollback and
mixed-version writer interoperability are excluded. No actual Base schema53 upgrade fixture or
old-image/new-image upgrade proof is required. This does not authorize clearing user data or
rewriting accepted implementation/history. Prior acceptance facts remain historical in Git. Earlier upgrade descriptions do not add a
current support promise or Slice47 acceptance gate.

Historical published JSON/digests are immutable: read existing configuration and preserve legitimate
pins and explicit overrides during three-field publication/adoption. The retired stale-age key may
remain in raw historical documents without runtime meaning; this is not old-task upgrade support.
Ordinary-file/transfer consumers share Worker idle cadence but retain their own admission rules;
notifications retain their own policy. Integration does not authorize an unrelated queue/supervisor rewrite.

## CURRENT — Source-history gate for new organizing (Slice47)

`V2-TASK-008–010` adds one shared per-source admission decision to the existing Task engine.
Server-proven trigger/admission context distinguishes definition due/Run once from deliberate new
manual selection and from same-Task four-type continuation. Browser flags, display names and a
Task's aggregate status are not authority. An enclosing directory Task may already exist before
the concrete file decision is possible; apply the gate before per-file Provider/execution admission.

Query existing organizing TaskItem/Result/source evidence by canonical Storage/path and comparable
version across library bindings, selecting its latest formal organizing outcome before bounding
display. Use durable attempt/admission ordering and lineage, not a late old publication's arrival
time, to identify the newer work. Definition due/Run once excludes only latest failed/partial;
a later manual success removes that exclusion while retaining earlier results. Genuine replacement
is new content; absent/incomparable evidence does not silently drop
history. Preserve complete traversal, limits, attachments/stability and truthful excluded/no-work
projection; build no FileIndex replacement, independent processing engine or queue.

For explicit new manual work, the backend supplies summary-bound applicable history/effect warnings
and rechecks relevant reviewed effects together with live source, plan, current permission, capacity
and exact selected scope. An unrelated history append does not by itself invalidate confirmation.
Historical partial/unknown outcomes alone do not block this new request. Required source/
destination lock handoff and predecessor application-owner fencing are atomic, per exact affected
source/generation, not task-wide lock deletion. Never reopen/replay the old item, rewrite its
Results/pin/unknown evidence, refresh its consumed authority, release siblings or authorize later
stale-owner steps. Necessary lock/claim/fence/current handling-state updates are allowed; immutable
history is not a requirement that all old Task/item fields stay byte-for-byte unchanged. A concrete
item queued/processing without its own terminal outcome retains mutual exclusion; parent Task
running and historical unknown markers alone cannot reclassify a failed/partial item as active.
No remote completion proof is required. Unresolved mutation evidence is not erased to make admission
succeed. A warned new manual request is the authorized exception to blanket historical refusal;
automatic and old-attempt uncertain replay remain forbidden.

The user checks actual Storage effects and confirms the normal plan; this is not provider proof
that a remote call ended. No Storage protocol redesign/remote operation-ID polling is selected.
Normal OrganizerExecutor/capability/Hash/conflict/destructive-authority logic handles directories,
targets and remnants; failed attachments keep existing manual guidance. Slice47 retired the
standalone retry-failed command. Slice 58 retired the general CLI and its exclusive work paths.
The current Files analysis, four-type continuation and backend origin and permission checks remain.

This is accepted CURRENT behavior. No old-task/cross-version migration or V1 support is added; fresh and
same-version persistence, audit, idempotency, pins and permission checks remain applicable.

## CURRENT — Slice46 presentation and work-query ownership

[Slice46](https://github.com/kentinya/mediaflow/blob/5144ab1fc2344b06194969cc2c496835729664c0/SLICE.md) owns outcomes/acceptance; `V2-UX-004`, `V2-OPS-014–017`, `V2-FILES-007`
and `V2-AUTO-010/011` identify the accepted amendments after A final review on 2026-10-29.
Unchanged foundation contracts below remain current; this section owns the affected layer boundaries.

- **Presentation:** shared action components supply readable states. The two library pages browse live Storage.
  Ordinary file commands and their records are retired under V2-FILES-007.
  Task Center owns organizing progress and four-type recovery.
  Exact preparation/unknown-request readback remains accessible without the global discovery block.
- **Navigation context:** shared sidebar destinations are ordinary page navigation. Files does not
  derive or carry `returnOps` from a task-center list or an earlier Files visit. Explicit task,
  preparation and organizing links retain their own bounded return state. Files consumes that state
  from the router's committed search through the existing bounded parser, so same-route navigation
  clears the visible return action without a stale mount-time copy. This state conveys no authority.
- **Admission:** reuse Task/Worker/pipeline. Explicit Files organizing admits before business
  readiness. Direct sources use verified duplicate/excluded-extension checks; folder tasks precede
  bounded traversal, with configured primary-type filtering and atomic per-source item admission.
  Do not hold database transactions across Storage I/O. Complete bounds checks precede effects.
- **Intent and planning:** manual summary/selected confirmation is inside the task; Automation
  enable/enabled-successor publication supplies scheduled intent and Run once supplies one-run intent.
  Remove independent-grant dependencies and the normal initial Automation confirmation. Backend
  plans, pins, source/capability/permission checks, destructive intent and fences still govern effects.
- **Work queries:** scope supported organizing admissions and durable Task links before grouping,
  paging, counts or detail. All Task Center views and pending counts share that authorized population;
  browsers cannot filter mixed pages locally. Attention is the distinct four-type union and its
  required human recovery steps. Normal manual WaitingConfirm stays in All, not Attention.
  Exact verified recovery may project Completed without rewriting attempts or double-counting runs.
  Other terminal failures retain factual read-only history; shared administrative recovery remains.
- **Local readback:** use existing durable Tasks/results/claims/audit, bound to principal/library kind/
  source/pin. Browser hints are neither authority nor the sole index. The centered status modal
  reopens work without cancellation, replay, a new queue or universal retry/undo authority.
- **Automation lifecycle:** reconcile confirmed own Save before further Enabled commands; retain peer
  conflict/input/unknown-outcome handling. Check enable/publication intent and permissions through
  every entry. Disabling/removal stops future due admission and unperformed scheduled effects at
  cooperative boundaries. Disabled Run once remains schedule-independent. Retain occurrence/run
  idempotency, immutable admitted pins and historical analysis/grant/failure evidence without replay.
- **Stability and bounds:** scheduled execution and Run once keep the existing shared organizing
  pipeline's real checks and conditional bounded wait/re-scan (RO-5/AC-18), work-scoped observations
  and continuation. Add no cross-run observation or failed-item retry mechanism. Keep Run once's
  `min(definition itemLimit, 100)` primary bound and traversal/evidence budgets.

Storage stays behind ports; only OrganizerExecutor mutates. Successful/uncertain effects never
replay; healthy empty is no-work, while unavailable or incomplete scope is not empty/success.
No second catalog, queue, execution/recovery engine or broader file authority is introduced.

## CURRENT — Admitted transfer Worker lifetime (Slice 39 implementation)

`_files_transfer_worker_context` installs both ResourceLibrary and MediaLibrary transfer consumers
before the first Active configuration exists. The resident runner atomically claims only commands it
advertises, then reconstructs a per-attempt application boundary from the admitted Task's persisted
library-kind command, revision ID and digest. Published superseded revisions remain valid task pins;
current Active is only the authority for new admission and never substitutes for an older pin.
Missing, corrupt or temporarily unusable pins return to the durable queue with bounded recovery
evidence and zero new Storage mutation.

Reconstruction and provider calls run under the existing claim token and lease keeper. The keeper
also renews the resident registration heartbeat, while mutation fences, persisted checkpoints and
uncertainty resolution continue to prevent duplicate or automatic uncertain replay. No queue,
OrganizerExecutor or direct-command authority was replaced.

The API separates service liveness, registration/heartbeat/DB/schema readiness and per-command work readiness.
Report current Active availability independently from support for older admitted snapshots. The
container Worker check verifies a live schema-compatible registration advertising both transfer
commands; it does not confuse no business Active with a dead consumer. API/Web transfer state uses
the same bounded readiness facts and explains waiting.
All health projections remain read-only and make no provider calls or Storage mutation probes.

## Structure and dependency direction

MediaFlow uses a ports-and-adapters layout:

```text
infrastructure adapters → domain ports ← application use cases
                                      ↓
                              API / Operator Web
```

`mediaflow.domain` owns immutable models, value objects and protocols. `mediaflow.application`
coordinates those ports and owns user journeys. `mediaflow.infrastructure` implements storage,
metadata, persistence, logging and transport adapters. `mediaflow.interfaces` exposes the shared
Application behavior through the authenticated API and embedded Operator Web.

The main dependency rule is that business code does not call filesystem, network Storage, SQLite or
provider SDK APIs directly. It uses domain interfaces and application services.

## V1 order and architecture decisions

V1 `1.0.0` and its accepted capability boundaries are recorded in [Release](release.md) and
[Progress](progress.md). Vertical business Slices do not authorize a processing-engine rewrite or
independent competing API/database/frontend products.

## V2 program architecture

`web/` is a feature-first React/TypeScript/Vite SPA with TanStack Router/Query, strict frontend-owned
models and a central authenticated API/query boundary. Python domain/application services and
`/api/*` remain authoritative; presentation/cache never owns business decisions, pins or mutation.

A Node build stage runs `npm ci` from `web/package-lock.json` and `npm run build`. Only static
output enters the Python runtime at `/opt/mediaflow/web/dist`, selected by deployment-owned
`MEDIAFLOW_UI_V2_ASSET_ROOT`. No Node/npm/source/dev server/SSR/CDN or second production HTTP service.
Python serves the V2 static assets at `/` and the API. Asset failure uses ordinary not-found behavior.
See [Deployment](deployment.md#v2-frontend-artifact-and-serving) for serving/security details.

The shared responsive AppShell owns route/auth continuation, bounded return context and permission/
unavailable/not-found recovery. The server session remains HttpOnly; reject 401 authority and clear its
queries, while 403 preserves authenticated identity. Exact path identity survives typed normalization, including
boundary whitespace; navigation/cache cannot confer scope or rewrite an entry's name.
The shared domain path-prefix check distinguishes ordinary colons in supported Storage names from
drive and URI prefixes. Browsing, discovery, planning, recovery and logical OpenList/S3 paths
preserve those names; relative-path, root-confinement and budget checks remain at their boundaries.

Database account/session RBAC, exact immutable Active/pinned work, explicit effect authority, audit,
claim/lease/fence and completed/uncertain non-replay govern current work. TMDB stays behind
MetadataProvider. Unavailable credentials fail closed. [Roadmap](roadmap.md) records the closed milestones.

### Interactive execution authorization

Files manual execution and four-type recovery require an exact durable organizing plan and explicit
confirmation of the selected items and permitted effects. The backend issues server-held, short-lived,
single-use authority bound to the authenticated principal, plan, snapshot, selected items and effect scope.
The browser handles the confirmation. The backend atomically admits work and consumes the authority.
The resident Worker claims the durable Task under a fence, and OrganizerExecutor owns media mutations.
Automation uses scoped intent from checked Enabled publication or explicit Run once, with permission and
execution-time checks.

The V1 execution ticket CLI, header and direct Task submission are retired on main. Supported current
entrances retain exact scopes, pins, limits, audits and fences. Completed and uncertain effects are
preserved without replay.

## Processing pipeline

The production path is:

```text
ResourceLibrary
  → bounded Scan / Discovery with work-scoped source evidence
  → Parse / optional NFO evidence
  → RecognitionRule
  → RecognitionType
  → RecognitionTypePolicy
  → MetadataPolicy / TMDB Provider
  → MediaIdentity
  → NamingPolicy
  → ClassificationPolicy / MediaLibrary
  → OrganizePolicy
  → OrganizePlan
  → OrganizerExecutor
  → TaskItem / Result / history / log
```

Scanner, Parser, Recognition, Metadata lookup, Naming, Classification and Planner are analysis
boundaries. They do not mutate Storage. `OrganizerExecutor` is the only application component that
may invoke mutating Storage operations.

Recognition returns only RecognitionType evidence. It never renames, moves, copies, deletes or
chooses a final library path. `RecognitionTypePolicy` separately resolves Metadata, Naming,
Classification and Organize policies. A type can reuse another type's downstream policies without
changing its identity; RecognitionType C remains C when it uses A's Naming/Classification/Organize
policies.

Technical tags such as resolution, source, codec, audio and HDR are filename/path observations. No
FFmpeg or FFprobe dependency or media-stream inspection is part of the architecture.

Optional same-directory Kodi/Jellyfin-style NFO uses bounded read-only Storage discovery/reads,
rejects DTD/ENTITY and oversized XML, normalizes movie/show/season/episode and Provider/external-ID
evidence, and retains conflicts with filename evidence. NFO neither generates files nor creates a
verified metadata identity by itself.

In `movie` and `tvshow` NFO, `title` and `originaltitle` supply work-title evidence for search.
In `episodedetails` NFO, a nonempty `showtitle` supplies the series title. With a missing or blank
`showtitle`, the series title comes from the filename or directories. Episode `title` and
`originaltitle` are recorded only as local episode evidence. Metadata identification verifies the TV
work through the configured Provider and uses the requested season and episode numbers to confirm
the episode and obtain its title.

## Storage abstraction

The domain `Storage` port covers list, stat, exists, read, write, create directory, move, copy,
delete, hard link and soft link concepts. Each adapter reports explicit capabilities. Unsupported
operations fail with a stable error and never silently fall back to another operation.

Current infrastructure adapters are:

- `LocalStorage`, root-confined with logical relative paths and symlink escape protection;
- `SMBStorage`, behind an infrastructure-only SMB client boundary;
- `OpenListStorage`, behind an infrastructure-only HTTP client boundary;
- `S3Storage`, covering AWS S3, Cloudflare R2 and generic S3-compatible services.

Adapters normalize provider errors into domain Storage errors, redact credentials and apply their
own timeout, retry and streaming rules. Read-only checks use a guarded adapter view. Mutation is
never inferred from capability metadata and no production adapter is assumed to support every
operation.

The reads that open a Storage Management card share one eight-second deadline. The Web reveals
loading after 0.5 seconds and hands the same card to ready or failed content. Closing or changing
the intent fences out late reads. A failed View opening does not trigger diagnostics.

Storage Management detail requires `read`; the diagnostic POST separately requires
`manage_configuration` and binds the Storage ID to the expected Active revision and version.
It reads the configured root and records scoped diagnostic evidence without publishing
configuration, starting work, probing writes or mutating Storage. Web View admits the POST
only when the Storage is enabled and the detail matches the observed Active and permission.
After an unknown or unsafe check result, the browser only reads newer detail evidence for
the same Storage and Active; it does not resubmit the check. Publication never requires it.

Storage configuration uses checked local publication. It binds commands to the exact Active
revision, sequence and digest and retains server-side permission and reference checks.
`POST /api/storages/{id}/copy` accepts a full `candidate` (saved disabled) or the compatible
`newStorageId` and `name` body (retains the source enabled state). These configuration commands
do not move or delete media or change an existing task pin.

The Web reads the inventory in stable Storage ID order. It uses `after` to continue on scroll and
combines only batches from the same Active revision. A failed continuation retains the rows already
read and retries that batch from its original cursor. If Active changes between batches, the Web
rebuilds the browsed range from the first cursor before showing the new revision. The inventory
API retains `q` and `family` for direct callers.

Web writes carry a submission UUID. The audit records the actual principal and a digest of the
exact command. The activation audit and successor Active publish together; a known refusal
uses the same unique audit identity, so only one terminal result can win. In particular, a
confirmed SQLite rollback before commit is not confused with an unknown result. The existing
storage-management route family exposes a bounded `GET /api/operations/storage-management/submission`
with the same mutation permissions, scoped to the authenticated principal and that UUID.
A matched receipt proves the original outcome; comparing a proved published object with current
Active can explain later changes but cannot prove the original outcome by itself.

The browser reconciles the original write within the eight-second submit window.
An in-flight server write may complete after that window. Page refresh or a new card reads the
current state. A confirmed receipt starts inventory readback immediately. Visible progress keeps its 0.5-second
minimum from its first paint and exits immediately when that minimum is already met. The Web reports success when exit completes and
shows the verified Active when the exit and readback are both complete. A pending inventory read
continues past the submit window. Inventory failure recovery uses read-only requests.
See [shared workspace feedback](#shared-workspace-feedback) and the
[Storage Management journey](product-experience.md#storage-management-and-root-recovery).

OpenList metadata and content access have separate HTTP paths. `HttpOpenListClient.stat()`
locates the exact basename in paged `/api/fs/list` responses; `exists()` uses that metadata path.
The configured root is checked by listing itself and uses a synthetic directory entry with size 0
and UTC epoch mtime. Ordinary entries retain their actual size, type and mtime. Complete traversal
establishes absence; list errors remain Storage errors. All directory requests use `refresh: false`
and the provider's cache.

`open_read()` obtains `raw_url` from `/api/fs/get` and streams the content. Same-Storage native
Move／Rename keeps the existing source/conflict checks and target-size/source-absence verification.
NFO, Hash and streamed transfers continue to use the explicit content-read path.

For a same-mount native Move／Rename, the OpenList adapter waits 0.5 seconds after each successful
native response. When both directory and name change, Move runs first, then Rename. A single
native Move or Rename waits once. Manual and automatic organizing, including Run once, share this
adapter behavior. The executor verifies the outcome using cached directory reads. After a Move
timeout, it records the attempt as unverified and ends that file before Rename or final
verification. The current Worker must durably settle the attempt before an authorized sibling
with disjoint paths and passing checks can run in the same Task. The original, target and
intermediate paths and any affected attachment or cleanup paths retain their unverified-effect
protection. [PATCH-20261129-2 acceptance](https://github.com/kentinya/mediaflow/blob/299417b4c7edd583410d790b861c1183c307bc9a/TASK.md)

### Storage and path semantics

`Storage.rootPath` belongs to the adapter. `ResourceLibrary.storagePath` and `MediaLibrary.rootPath`
are normalized paths relative to their referenced Storage. Plans retain Storage identity and logical
relative paths rather than host mount prefixes. Local roots may be host/container absolute paths;
remote roots are provider-specific logical roots.

The current runtime can load all supported Storage kinds from JSON. Managed Web/API guided setup
now exposes one provider-neutral, read-only bounded Storage Browser and directory picker for every
configured Storage kind. Its browser paths are Storage-relative and its continuation is bound to
the exact managed revision, Storage, directory and page request. It remains a read-only bounded
Storage browser. The library APIs and both library pages share live browsing.

For Local Storage, `rootPath` is an absolute path visible inside the execution environment. In a
self-hosted Docker deployment the path must be explicitly bind-mounted with the intended
read-only/read-write permission and container UID/GID ownership or access. Unmapped host paths,
host `/`, the Docker socket and arbitrary host filesystem access are unsupported. The browser
does not expose the Local root itself to the client and rejects paths outside that configured
Storage root.

## Configuration authority and runtime binding

The minimal management bootstrap locates SQLite only. Durable Web accounts, server-side sessions
and host-issued one-time codes are independent of Active. Only a published managed revision provides
runtime business authority; deployment-owned API identity tokens and `api.principals` are retired.

Managed Configuration persists current and historical published snapshots only: Active and
Superseded revisions. One command binds the candidate to the exact Active baseline and checks
permissions, structure, references, safe paths and applicable package constraints locally. Snapshot,
audit and Active pointer commit atomically. A refusal writes no candidate revision and preserves
prior Active. Publication and its write response do not resolve deployment credential references,
probe dependencies or require diagnostic evidence. Explicit Storage, strategy, destination and
Webhook diagnostics keep their own permission, scope and evidence contracts.

Startup, the container probe, host code issuance and offline restore share the read-only
applicability boundary. It accepts fresh or supported current stores with configuration schema 12
and runtime schema 62 when those components are present. A configuration-only store must carry
the current `store_origin` marker. Configuration schema 11 and previous runtime schemas are refused
before startup writes; the earlier schema 11 switch is retired. Backup verification reports file
integrity and applicability independently.

After applicability and maintenance lease checks, production API startup uses the managed service
to publish the default empty business configuration before serving. Publication and system audit
commit once per database, including across concurrent starts. A startup publication failure
aborts startup; previously published but unreadable Active remains an explicit recovery case,
never a reason to install defaults.

After publication, `ManagedConfigurationService` verifies the digest/schema/runtime load and builds an
immutable runtime binding containing revision ID, version and digest. API requests, Workers, Tasks and
scheduled occurrences use that binding or their persisted snapshot identity. A missing, corrupt,
schema-incompatible or runtime-invalid Active fails media work closed and never falls back to JSON.
Publication itself starts no Task, schedule occurrence or media mutation.

The Files-page `+ 添加资源库` action is a bounded convenience over this same authority. Its final
`保存` command uses the save-time Active snapshot as the candidate base and composes successor
configuration, local ResourceLibrary validation, publication and runtime rebinding inside the
backend. The operator does not manage intermediate candidate states. A local validation,
publication or runtime-load failure rejects the command and leaves the previous Active pointer
and runtime authority intact. Settings, Rules, Storage, libraries,
Automation and notification forms use the same direct checked-publication boundary. These managed
publication entrances — typed group apply, full-document publish, portable-package import and corrupt
Active replacement — carry one client request identity into their own activation audit. A lost answer
is reconciled by reading that exact identity and the current Active, so reconnect can show this
request's terminal result and the effective snapshot without another publish. Full JSON import
replaces the document. After an Active conflict its same-page recovery requires explicit confirmation
against the newly read baseline, not an automatic rebase. A settings form follows
a newly read Active when it is clean; with typed input it keeps the input, focus and edit baseline,
synchronizes untouched fields and marks a field another writer changed.

## CURRENT — Empty business runtime and resident configuration lifecycle

Slice 40 delivers this boundary at Implementation Head
`7805fa09d540fdeb5f0b39a5e3ac39c8c5ff7bb7`. At its Base the starter Draft contained empty business
collections, but strict strategy/runtime loading rejected them; V2 Settings was a migration landing,
Scheduler/Notification startup loaded workflow configuration, Notification targets were constructed
at startup and Compose required media mounts. The delivered implementation removes those setup
dependencies while preserving the transfer-specific resident reconstruction above.

The delivered boundary separates three facts: a structurally valid configuration graph, the exact
published immutable Active snapshot, and capability readiness for a command/scope. An empty graph satisfies
the first two after publication, with no fabricated Recognition or policy objects. Every
populated object and declared reference still validates. Runtime construction must represent absent
capabilities without exceptions or development defaults. Command admission returns bounded
unconfigured/unready reasons; a browse/transfer path does not acquire media-pipeline dependencies.

Under `V2-CONFIG-005`, the shared application authority validates populated objects and their
declared references locally. Capability readiness remains separate from publication. Diagnostics
only report observations they actually made; absent or failed evidence does not block Save.

Native `/configuration` reads the automatically published empty Active without a dedicated banner.
It owns full-document publication, a labelled system-settings JSON projection, portable secret-free
export and schema/field-allowlisted editing for supported fields absent elsewhere. The complete
package preserves rule objects; the on-page JSON does not display them. Read/navigation creates
no candidate or work. JSON defaults to runtime-consumed Active, never cache or a historical
substitute. The database locator belongs to deployment. An explicit offline restore may publish
the same immutable store at a new path;
it records that destination as the current deployment locator while published snapshots and Task
pins keep their original bytes, IDs and digests. Runtime uses that locator history when consuming
published snapshots. New publications bind to the current locator. The runtime database owns
the administrator, sessions and issued tokens.
Business configuration edits and imports cannot change these authorities. Export retains
portable business settings and safe secret references. Existing
published snapshot identities remain verifiable; this is no permission to rewrite historical pins.

All three resident services initialize their process/infrastructure boundary independently of media
configuration. Worker retains advertised commands and resolves each admitted immutable work context;
Scheduler obtains current valid snapshot and schedule/admission data together before emission;
Notification Worker obtains current eligible delivery configuration without replacing durable target
identity or weakening leases/recovery. Configuration failure pauses affected work with bounded
reasons and no stale-cache fallback. Current Active governs new admission; intact older admitted
pins remain valid independently of current Active. Activation alone starts no media work or delivery.

Process liveness, DB/schema/registration/heartbeat readiness and command/pin work readiness remain
separate. Fresh Compose uses the bootstrap and durable data. The first administrator is created
with a host-issued code. Local Storage uses explicit mounts and permissions;
mount changes remain deployment operations. Infrastructure health must allow normal unconfigured
waiting without presenting Scheduler/notification work as ready. Recoverable configuration/DB faults
retain resident processes and durable work; schema incompatibility remains fail-closed under the
explicit upgrade/recovery boundary. No API process supervision or new scheduler/queue is introduced.

Backend RBAC, exact successor/concurrency, audit/redaction, published pins, revocable authority,
lease/fence ownership, OrganizerExecutor-only mutation and uncertain-effect recovery stay mandatory.
Deployment/restart-only settings cannot be shown as hot-consumed. Configuration published after
startup is adopted without restarting resident processes. Slice 40’s original acceptance proved
no-Active → empty Active → configured operation, including controlled scheduling/delivery and
transfer regression.

## Historical foundation — V2 organizing rules workspace (Slice 41)

Slice 61 replaces the separate recognition authoring and destination ownership described in this
foundation. Use the [current unified architecture](#current--unified-recognition-configuration-slice-61-pass--closed)
for inventory, analysis scope and command feedback.

```text
/rules focused Save
  → exact Active + object candidate
  → shared object/reference/audit/concurrency services
  → local whole-document validation
  → atomic publication/runtime binding
  → existing Files / Operations / Automation / API consumers

explicit object test / complete-flow test
  → exact bounded non-Active candidate and sample
  → shared production engine → evidence only
```

`RulesWorkspaceCommandService` composes `ConfigurationObjectService` and
`ManagedConfigurationService`; generic revision/object APIs remain shared. Family-local analysis
uses `stage_analysis_candidate`/`RulesObjectAnalysisService`; compatibility complete analysis retains
`stage_preview_candidate`. Save constructs its own focused successor from the current Active and
the submitted object. The API enforces READ/configuration/activation permissions and serializes
runtime preparation with atomic publication. A failure preserves prior Active and correctable input;
unknown publication is reconciled by reading authority before another submission.

Overview hosts the type-binding inventory below the Active counts. The other six inventories cover
recognition types, recognition rules, Metadata, Naming, Classification and Organize policies.
Each inventory opens full-width. Explicit Add/Copy/Edit opens a centered card
over the matching inventory. The existing Edit route retains its exact identity and read APIs.
Search/navigation creates no Draft, Provider call or work. Forms may retain
correctable tab-scoped values, never credentials or Active/execution authority. Unavailable impact
evidence blocks removal. Backend-legal IDs share one grammar across API/navigation/static entry;
only allowlisted edit routes accept a file-like final ID, not arbitrary dotted assets/traversal.

Production priority/score/ambiguity/stop-on-match and one enabled binding per type remain unchanged.
C keeps its identity under A policy reuse. Offline tests use pure engines; explicit live Metadata
calls only the configured Provider. Evidence binds revision/version/digest and goes stale on edits;
analysis grants neither publication nor execution. Save uses shared applicability without forcing
unrelated empty families. Detailed operator inputs/results are in
[Configuration](configuration.md#native-v2-organizing-rules-management) and
[Product Experience](product-experience.md#recognition-and-rules).

## Historical foundation — Object-scoped Rules analysis and complete-flow separation

Use the [current unified architecture](#current--unified-recognition-configuration-slice-61-pass--closed)
for the present authoring shape, analysis scope and inventory.

Family-local Web tests use `RulesObjectAnalysisService` and the authenticated
`/api/operations/rules/analysis/{family}` routes. `stage_analysis_candidate` captures the submitted
object in a non-Active revision from the exact observed Active identity; object field/identity and
necessary-reference validation precedes analysis. It does not require a whole-runtime load merely
to test one object. Results bind family, candidate/revision/digest, purpose, sample and context;
relevant edits or Active changes invalidate freshness. Python retains RBAC, audit, concurrency and
policy authority. Analysis changes no Active pointer and creates no executable work.
The shared Web panel keeps one current run. Main checks and result-local reruns replace it through
pending, success and failure; only the matching run identity may settle that result. Currentness
still binds the submitted candidate/sample/Active, so late evidence cannot become current again.

RecognitionRule reuses production Parser/condition evaluation, reports bounded expected/actual
condition truth including non-match, and stops before downstream policy resolution. It does not
force a type or claim that one rule wins global competition. Binding validity (type, uniqueness and
four references) is checked by Save; there is no separate object test. Metadata has two independent
explicit diagnostics: a fresh bounded connectivity probe and a title/year query using the policy's
query type, language, region and matching rules. Typed Naming and Classification samples reuse the
pure production engines; Classification validates its own destination references. Organize explains
effects, permissions and required capabilities inside its settings without fabricating observed
physical readiness; it has no separate object test. Local offline analysis performs zero Provider
and media Storage I/O.

RecognitionType's former single-test position is the sole Web `完整策略检查` entry. It uses the
exact current Active and the shared complete pipeline, including real recognition competition and
policy resolution. It reports missing prerequisites and labels supplied offline synthetic identity;
explicit live Metadata intent remains separate. Overview carries real counts and the type-binding
inventory, not a separate complete-check block. Binding and Organize are settings-only; Metadata
offers two independent diagnostics. Necessary destination observations are bounded read-only
Storage calls.
Save independently validates the whole successor locally before atomic activation.
Diagnostic evidence grants neither publication nor execution. Historical full-test
API behavior/evidence, immutable snapshots and admitted Task/Automation pins retain their
original scope. No alternate domain evaluator, runtime authority or Storage mutator is introduced.

The Rules workspace owns its content title/description without a routine manual refresh; its shared
topbar contains the account control. Overview shows real counts/enabled totals above the complete
type-binding inventory with its search, state filter and Add/Copy/Edit; each of the seven inventories
keeps one local search, and the six inventories with an enable state retain the existing state filter
while OrganizePolicy filters by search only. Entry, a successful publication and an Active
change observed while the page is visible reread the same exact Active and retain the current
section, filters, scroll and unsaved form input; a failed background read labels the prior snapshot
as not current and offers a bounded reread. The shared authorized-read boundary still owns
authentication and read failures; it does not present cached data as a successful refresh.
Normal workspace chrome omits the Active sequence and Settings handoff; exact Active publication
checks remain authoritative, diagnostics stay in Settings, and unavailable configuration retains
its allowlisted Settings return context. Category cards and inventory layouts retain their
behavior; the centered form cards follow the accepted Slice54 contract below. Styles are scoped
to Rules; shared shell navigation/authentication and other business routes retain their behavior.

<a name="current--organizing-rules-dialogs-and-readability-slice54-pass--closed"></a>

## Historical foundation — Organizing rules dialogs and readability (Slice54 PASS / CLOSED)

[Slice54](https://github.com/kentinya/mediaflow/blob/05b51268f60f8cc932f6c71d9cfa1efac1227b3e/SLICE.md#a-final-review--pass--closed) passed independent A Final Review on 2026-11-11. V2-RULES-010–012
established the centered cards. Slice 61 replaces the seven-family inventory, complete-flow
scope, classification destination and timeout handling below; use the
[current Rules journey](product-experience.md#recognition-and-rules).

Rules inventory hosts all seven families' Add/Copy/Edit cards. Existing allowlisted edit URLs
retain exact family/object identity but render the same card above the appropriate inventory.
Direct links, refresh/authentication continuation and history keep that identity and a legal default
close destination. This replaces standalone full-page editing without retiring edit/read APIs or
the legal-ID/static-entry contract. Separate list return state, per-family/object draft, test
sample/evidence and exact publication authority.

Reuse the feature-independent modal shell/lifecycle where practical, with only necessary compatible
extensions. Rules owns subject-bound reads, drafts, discard/in-flight/unknown-save behavior, focused
commands and inventory readback. Correctable drafts are scoped by confirmed principal, family,
mode and object/source, paired with the Active identity of their original read. A retained
unknown Save freezes the submitted candidate/baseline; close/reopen/refresh never replays it.
Adopt/recheck explicitly applies a coherent value/baseline/form-authority context. List return
state preserves filters, scroll and focus independently of publication authority. Background, focus,
stable geometry and motion are presentation concerns.
Shared Automation/library/Storage/task consumers retain accepted behavior, including Slice53
original-request reconciliation and exact handoff.

Object tests continue through RulesObjectAnalysisService and existing analysis routes with exact
candidate/purpose/sample/currentness. The RecognitionType editor's complete-flow tab is the sole
Rules Web entry for checking the complete published Active graph.
The former form-only complete-preview component and its consumers are removed; the shared
production pipeline, configuration checks, DryRun and preview APIs remain. No general backend/API
cleanup is included. Structured evidence remains available
when technical details move behind diagnostics.

Save still uses exact read-baseline concurrency, existing command services, local whole-successor
validation and atomic publication. Layout cannot rebind authority, lose hidden
fields, weaken stale/reference/permission checks or replay uncertain publication. No new schema,
Provider, Storage operation, permission/publication protocol, rule engine, execution/recovery model
or persistence authority. Prior pins/history remain unchanged.

## Persistence

The runtime SQLite repository persists Tasks, TaskItems, Results, locks, review queues,
organizing intents/plans/executions, work-scoped discovery/stability/source evidence,
Automation Definitions/Task scheduling/occurrences, notification delivery,
execution authority, security audit and operational logs. The configuration SQLite repository
persists managed revisions, object/reference state, activation/test evidence and configuration audits.
Compatibility versions are declared by the runtime/configuration repositories and managed-document
loader; inspect those constants rather than treating a copied schema number as a feature status.

Fresh initialization creates the complete current structure. Existing supported V2 data retains its IDs,
relationships and snapshot identities. Any required structural adjustment is transactional. Incompatible or
malformed databases are refused before durable modification. Backup and same-version restore preserve
applicable data and confer no media execution authority.

## Libraries and work-scoped source evidence

`ResourceLibrary` defines where source media is discovered, including Storage identity, relative
path, extension/include/exclude rules, depth and file stability policy. Internal discovery is
read-only; durable observations and source identities belong only to explicit work. Temporary/actively
written files remain excluded by configured rules, including real elapsed unchanged-size observation.

FileIndex and its global occurrence/disposition catalog, repositories, product surfaces, schema and
sync/reprocess/repair paths are absent. Shared library browsing reads bounded Storage list/stat,
never Task/Result membership, and creates no observations or work. Explicit work retains exact
Storage/path/metadata/fingerprint, plan/version/pin, claims/locks and known/uncertain effects for
admission/revalidation/recovery; these are not a substitute global file directory. Results do not
permanently suppress a later new source merely because its path matches. No old-index production
migration or automatic user-data clear/drop/rebuild is introduced.

`MediaLibrary` defines a destination Storage and relative root. Classification selects the library
and relative path; Naming supplies directory and filename. The final target is composed from the
MediaLibrary root, classification path and naming path, with path safety checks before planning.

A revised classification rule carries `mediaLibraryId` and one safe relative `path`; neither the
MediaLibrary display name nor its ID contributes a path segment. A rule created under the earlier
contract additionally carries a `library` prefix, and the runtime composes
`root/library/path/naming` for it so an existing snapshot, preview, plan, pin or result keeps its
original meaning. The two contracts are distinguished by the presence of that prefix, so a
published revised successor is a deliberate operator conversion rather than a schema change. A
rule whose explicit `mediaLibraryId` is missing is never resolved from its display name.

## Tasks, Results and processing recovery

Long-running organizing work is represented by one persisted Task and its TaskItems/Results.
The Task owns queue admission, claim/heartbeat/fence, processing stage and settlement. Cancellation
is cooperative and does not interrupt an in-flight Provider/Storage call or undo recorded effects.
Pause/resume-from-pause and the independent CLI retry-failed entrance are retired.
Four-type recovery uses explicit decision → analysis → exact summary → confirmation in that Task;
new deliberate organizing is distinct work governed by the source-history contract above.

Each item has an independently persisted Processing Checkpoint with stage, pinned configuration
identity, known effects, effect certainty, failure category and next action. Safe recovery can
continue analysis-only stages or create bounded one-item/batch continuations. Successful siblings are
not replayed or hidden. Partial or uncertain mutation is investigation-only unless a separately
proven safe action is offered.

Conflict/review decisions are persistence-only and do not execute media. The current Web carries the
operator from a resolved conflict or review through exact-source re-analysis, continuation admission
and the original Organize outcome. Successful siblings remain terminal and uncertain effects remain
investigation-only.

## CURRENT — V2 Operations projection (foundations42, amended48)

Task/TaskItem/Result, manual execution and four-type recovery services retain execution authority.
The Python application projection reads exact Task-owned admission/discovery/analysis/execution links
into one operator-visible work. Admission/pre-start failures stay visible in that Task. Original
Automation attempt outcome/time/effects are write-once evidence separate from current Task flow. Queue settlement never
overrides item/Result truth or counts continuation as another original execution.

```text
V2 Operations inventory / selected detail / records / task-linked recovery
  -> typed authenticated query and command boundary
  -> Python Task projection + existing lifecycle / review / recovery admission
  -> Task / TaskItem / Result / audit / log repositories
  -> explicit safe continuation -> resident Worker -> OrganizerExecutor
```

Repositories supply bounded deterministic text/safe-scope/status/kind/time queries and aggregate
counts from the same authorized population and consistent read basis. Cursors bind query and
authorization context. No browser merge of independently paged work, page-only counts or
reading global logs to find one task. SQLite reads the page and aggregates in the same read
transaction. Additive schema40–42 indexes and `operations_run_display` retain bounded admission
display context without rewriting legacy rows or creating authority. Names and scopes derive from
durable admission or the pinned snapshot, never silently from current Active; missing legacy
evidence remains explicitly unavailable.

Progress is projected per work kind from durable evidence, independently of success rate. Unknown
discovery totals remain unknown; primary item counts reconcile, while discovery errors and attachment steps
remain separate. Waiting/ignored/uncertain items do not become successes. Details compose per-item
plan/step/result/checkpoint and bounded linked logs/audit; result truth does not depend on logs.
The existing secret-free result-package service remains export authority.

The duplicate Organize execution Web page, route, destination registration and exclusive query
wrapper are removed. Existing Task detail/evidence remains the result surface; former execution-page
links use the exact returned or durably linked Task identity. The backend execution objects, APIs,
history and admission reconciliation remain, including the execution-list read used to prevent
duplicate confirmation. Old Web execution URLs use ordinary not-found/auth handling without a
compatibility resolver.

The Task Center renders one selected file's evidence below its row on the current server page,
or before the table as an independent card when that row is absent or the list is unavailable.
Both positions reuse the same exact run/item query and recovery components. Unsaved decision
drafts belong to the run detail outside the filtered/paged list's mount boundary, keyed by item
with the existing checkpoint/decision validation; run/account mount boundaries retain isolation.
Presentation changes do not submit recovery commands. See the
[current evidence contract](task-center-page-spec.md#current--任务正文与文件证据).

Creation reuses live ResourceLibrary Files selection, exact intent/Preview and existing explicit
manual execution admission, preserving contextual return to the selected run. FileIndex is not
physical source authority; MediaLibrary is not a new organizing source. Slice45 supersedes the
separate Preview product and its routes; supported Task links and authentication stay intact.

`scope_continuation` retains shared source/lineage/remaining-scope eligibility helpers; its
standalone admission/Worker services are removed. Retired scope-control commands refuse without
work; no Job, successor organizing Task or pause restoration path is created.
`ManualTaskContinuationService` routes four-type analysis to the Task's linked discovery or automatic
continuation. Exact summary confirmation re-enters that Task atomically with current capacity and
authority checks while retaining the reviewed immutable execution pin. HTTP does not perform long
media work. Successful/ignored/uncertain effects cannot replay, and consumed authority or withdrawn
scheduled intent cannot be restored by continuation. Internal item versions retain explicit durable
source/attempt/result lineage. Legacy schema43/44 Job continuation details remain in Git.

`TaskItemRecoveryService` composes existing checkpoint/review/recovery boundaries for the native
task-linked Recognition/Metadata/Classification/conflict forms.
Decision persistence is non-executing. Explicit bounded analysis and any later exact mutation
admission remain separate authority boundaries even when safe non-mutating steps are composed.
Mixed recovery batches preserve independent accepted/refused outcomes and link original item,
decision, continuation, Preview/execution and Result. Unknown effects remain investigation-only;
retired direct file retry/re-recognition/rematch/re-plan APIs stay retired.

Bounded active-work polling and manual refresh are read-only; unknown mutation outcomes are queried
before another explicit command. API/Web share permission/version/duplicate checks, redaction,
readiness and safe recovery behavior. No additional scheduler, Worker supervisor, Provider, global
Review inbox, history cleanup, universal rollback or automatic uncertain replay was introduced by42.
Slice45 adds the typed cross-Task lists below. The original42 acceptance at `ce3fc2a3e70d40279fa725b5d7dc838d11123980` remains historical;
this section applies the accepted47 Task-owned continuation and accepted48 flow/query amendments.

## CURRENT — Task Center query, summary confirmation and typed recovery (Slice45)

[The Task Center specification](task-center-page-spec.md), stable `V2-OPS-009–012` and the committed
Contract own complete page/journey acceptance. Compose existing authorities:

```text
two Web views → typed query/command boundary
→ authorized admitted-organizing Task/item/problem/checkpoint projection
→ bounded preparation → exact in-context summary → separate confirmation
→ atomic admission → resident Worker → OrganizerExecutor
```

Each Web view reads its complete authorized population without a date or problem-type list predicate.
Exact run/problem-file location and detail filters remain separate from those list conditions.
Management API consumers keep their existing filters; the applied conditions, rows, total, statistics
and cursor stay bound to one read snapshot. Manual refresh owns a local busy lifetime over its
bounded reads, including active detail reads; in-flight same-query polling can be joined.
Background polling never drives the manual busy indicator. Normal refresh preserves visible
content and valid context while rendering real changes; read/auth failures retain the shared
authoritative boundary.

Query before grouping/paging; bind cursors/counts to the authorized consistent population. Group each
problem by durable Task/run links; current problems, effects and lifecycle remain distinct. Never
infer links from labels/times, count pending automatically as human attention, or hide admission/pre-start failures.
Recovery uses existing decisions/checkpoints/continuations, retaining siblings/history and immutable
pins. Save/analysis grants no mutation; confirmation binds exact sources/plans/subset/effect scope.
Material change needs a fresh summary. Unknown submissions reconcile, never automatically resubmit.
No second queue, lifecycle, configuration or recovery engine. Exact internal organizing analysis/plan
records remain under their real responsibilities; the standalone Preview product exits under
V2-OPS-013 below. Organizing DryRun and shared Rules/configuration checks stay supported.

Slice46 narrows this CURRENT population to admitted organizing work, retained by Slice47:
center membership is proved by persisted organizing admission, not a command label or a DryRun.
A Task counts once across its own discovery, analysis, confirmation and execution. Analysis-only
work stays outside the center's admitted organizing population. Four-type lineage remains until the
required decision/analysis/summary/confirmation is resolved; plain queued/running is not human
Attention. A technical failure leaves four-type Attention and stays factual read-only All
history. Under Slice48, completed is the durable flow outcome regardless of file failures;
recovered display additionally requires verified success of every necessary item and durable completed
flow, preserving original attempts/results. A failed flow is never overridden by file success. Saved batches apply the same per-item classification. Task management reads remain;
Job collections/submission/control/stale-requeue are removed. Legacy UI links resolve a proved
same-version organizing Task to the center or ordinary work to its originating library, otherwise
bounded unavailable/denied evidence, with no execution or old-Job identity mapping.

Scan is absent on first deployment, including definition modes and dedicated compatibility guards:
ordinary route/argument/shared type validation rejects before discovery/admission/authority. Shared
Scanner/filtering/real elapsed observation/planning remain inside supported workflows, without a
manual Scan prerequisite. No old Scan migration/history/takeover obligation or runtime/media clearing.
Supported same-version restart/results/pins/claims/non-replay remain required and validated.

## CURRENT — FileIndex retirement and shared live listing (Slice45)

[The FileIndex retirement design](file-index-retirement-spec.md) owns `V2-FILES-005/006` and complete
consumer/removal acceptance. The library APIs, ResourceLibrary Files and MediaLibrary resolve the same Active
library kind/ID/root through shared bounded live Storage list/stat behavior. Browsing persists no
catalog/observations/work, grants no authority and calls no Provider/Hash/mutation.

Global index/occurrence/disposition tables, repositories/stand-ins, product APIs/CLI,
initialization, sync/reprocess/repair and all actual consumers are removed, without a renamed cache
or no-op repository. Exact source/plan/pin/observation/results/locks remain bounded to explicit work;
reopen/recovery cannot replay known or uncertain effects. Fresh deployments have no index schema;
no old-index migration/dual-write/API compatibility and no automatic clear/drop/rebuild of user data.
Necessary shared Automation coupling may be cleaned without preserving43 UI or resuming its redesign.

Continuation cursors for the shared live listing are stateless and authenticated with one
deployment-internal key generated create-if-absent in the managed configuration store. The key is
internal metadata (not business configuration, not part of an Active revision, never portable or
exported) so a cursor issued by one API process stays verifiable by a later process. A strictly
read-only listing reads the key without creating or upgrading the store and refuses an uninitialized
store explicitly rather than minting a one-off process key.

## CURRENT — Standalone Preview retirement and shared analysis (Slice45)

[The Preview retirement design](preview-retirement-spec.md) owns `V2-OPS-013` / RO-8. Use the Scan
first-deployment standard: no standalone Preview Web/V1/API/CLI/aliases/help, Job/Task/command,
scheduled/definition-bound dispatch/retry/continuation, exclusive schema/services/repositories,
composition or compatibility/retirement layer. Old inputs ordinarily reject under normal auth and
shared supported-type validation before Storage/Provider/admission/authority; no conversion to Organize.

Web Files and Task recovery use shared Organize analysis and planning with each entrance's
actual scope, pin and policy choices. The API calls the application service directly.
Web flow: Organize DryRun -> persist complete immutable source/configuration/plan/version evidence -> project
same-page summary -> exact explicit authority/admission -> revalidate the confirmed plan/source/permission
-> existing Worker/OrganizerExecutor/Result. Summary text alone is not an execution plan; material
source/plan changes require updated analysis/summary and fresh confirmation.
Rules, configuration and Automation preflight reuse real planning.
Preserve current candidate/definition/scope/permission boundaries, elapsed stability, findings,
attachments, capabilities and source revalidation. Analysis grants no permission and creates no
formal execution waiting/recovery backlog. Plan publication, pins/claims/fences and non-replay remain.

Shared exact-plan and recovery/authority records remain under organizing/Task responsibilities.
Internal `manual_previews` names and organize-plan API paths describe fixed plan data, not an
independently runnable Preview product. Long analysis uses the existing discovery Worker and durable
publication fence; no second queue/engine or automatic authority is introduced. Analysis-only
findings do not create formal execution blockers; delayed publication after accepted cancellation
cannot create a new confirmable plan.

No old Preview migration/takeover/history/cancel/export/V1-parity framework; no runtime/media clear or
automatic rebuild. Fresh deployments contain no independent Preview schema, while supported organizing
work reopens and recovers safely. These Slice45 contracts passed final review; necessary merged43
coupling cleanup did not itself accept the broader43 workspace; that was accepted separately.

## Manual organize

Manual organization uses a durable intent and exact immutable organizing plan before execution. The plan
contains the selected source identity, reviewed Storage ID, Storage-relative source path,
Storage-derived source fingerprint, choices, pinned configuration, destination, operation,
attachments, conflict and capability evidence. A separate one-shot authority and explicit
confirmation admits only the exact selected plan items.

Admission rechecks versions, reviewed source fingerprint, conflicts, capabilities and authority in
one SQLite transaction, then acquires source/destination/attachment locks. Execution does not
resolve the source through a catalog: the service reconstructs the plan from persisted organizing data,
opens the reviewed Storage ID, calls `stat(source_path)`, and compares the live Storage fingerprint
with `preview.source_fingerprint`. Missing sources and fingerprint mismatches fail closed before any
mutation; request bodies cannot supply arbitrary paths, operations or provider payloads.
`OrganizerExecutor` performs the actual mutation and persists each effect/result/checkpoint
independently.

Explicit manual-authorization API endpoints retain their bounded execution service. The V2 Operations
flow atomically admits an exact plan selection
with server-held one-shot authority, returns a durable execution/Task identity, and lets the
resident processing Worker claim it under a persisted fence before any mutation. V2 ResourceLibrary
Files uses live Storage for exact preparation and explicit manual Organize admission; indexed
compatibility entry points are removed. Supported API organizing enters the same Task kernel with
its explicit execute permission and one-shot authority. Web preparation performs zero-mutation
analysis. Execution requires explicit confirmation and the relevant destructive-effect permissions;
revalidation, RBAC, conflict and capability gates
remain in force, and only `OrganizerExecutor` mutates Storage.

MetadataPolicy query type is the sole lookup/type constraint: Movie accepts movie, TV accepts TV,
Auto accepts both, and None performs no lookup while retaining the existing complete offline path.
Legacy policy `mediaType` never supplies a default or limits an identity; new policy saves omit it.
MediaCandidate/MediaIdentity retain their own types for Provider detail, naming and classification.

For automatic S02+ title searches, the shared identification service uses bounded season evidence
to decide which candidates to verify and to calculate their final scores. Within the pinned request
budget it checks the season and every requested episode through the configured Provider. A unique
verified candidate can match if it reaches the automatic threshold. Verified alternatives and
eligible candidates left unchecked by the budget go to human selection. Recovery re-analysis
checks the selected TV work against the same episode requirements. A missing season or episode
reopens search correction for that TaskItem with the mismatch reason and prior decision audit.
Transport, authentication and rate-limit errors retain technical failure handling.

New manual intents initialize without historical metadata identities. Source-grounded typed evidence
and candidates may be offered as `allowedMetadataIdentities`, but become analysis input only after
an explicit save for the current item. Number-only history cannot supply a typed candidate. New
analysis reads local NFO evidence and uses the configured Provider cache for lookup. In the same
Task, saved review/correction or intent choices feed the shared analysis with their own type.
Exact summary generation consumes its persisted, source/pin-bound identity without querying the
Provider again or creating a duplicate review. These paths retain version checks, source authority,
immutable pins and explicit execution. No schema change or historical backfill is involved. See the
[manual journey](product-experience.md#manual-organize) and
[configuration fields](configuration.md#metadata-query-type-and-saved-identity).

## CURRENT — Bounded folder discovery and safe restart

ResourceLibrary Files list/grid admits folder or mixed selections to
`MediaDiscoveryService`, the resident discovery Worker and additive SQLite discovery/observation
records. Admission pins actor, library kind/ID, Storage/root and immutable configuration; it
reconciles equivalent open scopes independently of recent-list windows. Native status/progress,
findings, exclusions, waiting/read errors and cooperative controls precede explicit Freeze into the
existing manual intent, exact Preview and separately confirmed OrganizerExecutor execution.
MediaLibrary is not an organizing source. Discovery neither uses FileIndex for authority nor
calls Providers or mutates media.

The concrete bounds are 100 selected scopes, 100 primary sources, 10,000 visited entries,
1,000 directories, 2,000 page fetches, 100 entries per page, safety depth 32 and 600 active seconds.
Provider entries/cursors and exact relative paths are confined and deduplicated; metadata calls
stay outside SQLite write transactions. The pinned production configuration loader and shared
pure filters apply extension/include/exclude/depth/stability rules to automatic folder expansion at
every entrance. A directly selected file is instead the operator's own inclusion decision: it is
admitted unless it is explicitly excluded for that exact file (the built-in temporary/download
suffixes or a configured extension exclusion) or outside the configured depth. A suffix merely
absent from the configured allowlist, an include-rule miss and a non-extension exclude/match rule
therefore keep their unchanged automatic meaning without becoming an additional manual veto. The
same deliberate rule governs the expansion of a folder the operator selected by hand: inside it the
*one* retained automatic file filter is the ResourceLibrary's configured primary-media extension set
(video by default), so pictures, subtitles and NFO cannot become independent primaries merely because
they sat in the selected folder, artwork-off never promotes them, and the existing other-same-stem
attachment setting keeps working. Automatic walks (Scanner, definition-bound Run once, remaining-scope
recovery) keep the complete include/exclude/match filtering unchanged; the distinction is carried by
the durable admission mode of the record, not by a global weakening of the shared predicates. A
refusal of one deliberately selected item is that item's own durable `refusedEntries` outcome with its
bounded reason and next action, never a veto on its eligible siblings; structural, RBAC, root and
budget validation still refuse the whole request, and a selection in which nothing is admissible is
refused with its first item's reason instead of admitting empty work.
Folder
participation, safety/traversal budgets and real stability are unaffected.
Size stability is re-observed after real elapsed time; waiting releases the claim until its due
observation rather than consuming idle budgets or busy-looping. Explicit and walked regular-file
observations share the existing same-directory attachment matcher under the retained main's actual
pinned default manual policy before counting/freeze. Trailers remain attachments across selection,
paging and Preview; no parent directory outside the admitted scope is enumerated to associate them.

Ownership/version fences preserve accepted controls and reject stale-owner publication. Material
entry/depth/time/primary refusals remain durable and cannot expose an executable first-N prefix.
Isolated read errors preserve known sources for explicitly acknowledged subset review. Finalize
atomically creates one linked intent with its discovery transition; repeated/concurrent calls
cannot orphan or duplicate authority. Legal long source paths retain exact identity through the
manual handoff while run/search projections remain bounded.

Cancellation remains cooperative; Pause/resume-from-pause is retired. If a crash/control race or
incompatible old record prevents provable continuation of unfrozen discovery, native recovery
preserves history/findings, settles/fences that attempt and offers deliberate distinct new
discovery. Lost admission responses recover a proved original request or remain unresolved with
Operations inspection; they never guess a newer root/pin or automatically resubmit. Guaranteed
seamless continuity across activation changes, every legacy duplicate and arbitrary crash/control
combinations remains deferred. Frozen pins and completed/uncertain media effects are never repinned
or automatically replayed. Historical schema-38→45 evidence stays in Git; current support covers fresh new work and
same-version reopen/restart, not old-task takeover or cross-version migration.

### CURRENT — Files-admitted organizing Task and verified source ownership (Slice46)

Explicit Files 整理 commits the pinned queued `manual_organize` Task and its discovery record in one
transaction before traversal, Provider/business decisions or plan readiness. The Task's organizing
admission marker proves center membership; it is not permission to mutate. Manual execution still
requires the exact reviewed summary and selected confirmation. Discovery owns bounded read-only
work, TaskItems own their real findings/decisions, and only OrganizerExecutor mutates after all checks.

Task state follows discovery/stability/analysis and controls. A walk with remaining decisions or
initial confirmation stays unfinished. Failed/cancelled work retains its cause. Later
progress never reopens a terminal execution. One accepted manual work is counted once across its
linked discovery/analysis/execution records. Exact verified per-item recovery may project Completed
without rewriting original failed attempts; ignored/skipped/cancelled/technical/uncertain siblings
never prove all-success.

When Files discovery stops at the primary-source limit, the Worker publishes the preparation
failure and settled scheduling state together. The recorded discoveries remain readable, and the
Task's terminal state releases its source ownership. The resident Worker also settles waiting
records in a supported database when the linked preparation proves the same stop before planning
or execution admission. The settlement transaction checks the association, versions, claims,
controls and file/effect history.

Each caller request has its own durable `media_discovery_admission_outcomes` row: submitted scope,
newly admitted/existing/refused items and reasons. Shared progress cannot overwrite another
request's outcome. Convergence requires the same principal, library/Storage binding, immutable pin
and admission kind. Only an open unfrozen manifest can widen within bounds; a failed extension
reports every uncommitted/refused item, never silently drops a sibling. Another principal's owned
source yields a bounded refusal without disclosing that principal's work ID or merging into it.

Source ownership is independent of short-lived execution leases:

- Identity is Storage plus exact canonical Storage-relative path and comparable content version,
  never filename, library-relative text alone, label, principal or today's Active. Distinct canonical
  paths remain independent, including equal names under different roots.
- Reviewed fingerprints remain library-bound. Cross-binding comparisons use observed size,
  modification instant and provider-validator names; same-binding fingerprints can prove replacement.
  A proven replacement is new content. Missing/incomparable evidence is unknown and cannot release
  a live claim. Pre-change rows use only their own persisted pin/binding/progress fallback; a proven
  different canonical path never matches by a coincidental relative name.
- Queued/running/four-type decision and saved-decision work keeps ownership. Settled
  `dry_run/success/skipped/cancelled/failed/ignored` items do not create perpetual history locks;
  partial/uncertain effects retain their non-replay protections. Legal continuations exclude their
  own persisted lineage, without exempting other work of the same library.
- Discovery/preparation existence does not retain ownership after its linked flow or exact file
  has ended. Discovery completion alone does not end a healthy unconfirmed organizing Task.
  A failed item in a live mixed batch releases only that item; eligible siblings keep their pin,
  ownership and confirmation. New admission and old-summary authority/confirmation use the same
  committed eligibility in their transactions; ended Files work cannot become an unlinked new Task.
- Direct-file ownership is re-proved in the same `BEGIN IMMEDIATE` transaction as admission.
  Folder tasks precede traversal; each discovered concrete source is atomically reserved with its
  manifest/item publication. Manual, scheduled, Run once and continuation entrances share the
  ownership boundary. Storage `stat/list` I/O stays outside transactions.
- Queries restrict to the exact source before bounding owner results; recent-history windows never
  decide that a source is free. No global source catalog or unbounded history load is introduced.
- A refused source is removed by its exact Storage-relative manifest key, while the operator sees
  its library-relative path. Prune the source/observation/finding/counters together, preserving distinct
  free siblings. Control/reconcile settlement repeats that same reservation/prune decision so
  cancellation or lease loss cannot restore the rejected source through a fallback publication.

`GET /api/resource-libraries/{id}/files/organize-work` provides principal/library-scoped paged
history and exact `requestId` reconciliation. Files uses the exact-request read for unknown admission;
ordinary directory browsing has no organizing-history panel or history polling. The selected Task
Center run read exposes optional `filesPreparation {discoveryId, resourceLibraryId, continuable}`
from the discovery durably linked to that exact Task. Its eligible `继续整理` action opens the existing
shared per-file preparation in place above the preserved `/operations` list/detail background, using the
exact selected `run` plus the one closed `dialog=organize` marker. The browser carries no discovery or
library identity; the preparation is resolved only from that Task's backend association. Closing removes
the marker and restores the same list/detail context. The retired `/operations/organize/new` receiving
page has no route, alias, redirect, guidance shell or authentication-continuation destination; its old
addresses are ordinary not-found. This read-only association carries no execution authority; the original
preparation retains its pin/context, summary, explicit confirmation and execution readback after
reload/re-authentication.

The backend projects the linked Task's existing flow as `organizeFlow {taskId, status, continuable}`
for the preparation/intent/summary. These response fields add no stored state or schema.
The center renders its preparation section only when this exact association is continuable.
Ended work has no preparation section or history/restart links; its flow, item effects and evidence
remain in Task detail. An ended Task Center continuation address removes the organizer marker
while preserving the exact Task and its detail state. Files retains current preparation outcomes
and an exact Task result link when a previously opened preparation has ended. The intent
`latestPlan.previewId` association still supports live re-analysis and the separate admission
read still checks the original submission.
The Files entry starts deliberate new work under the existing source-history contract.

The retired generic new-organize address is an ordinary not-found; ResourceLibrary Files remains the
only new-work entry. Ordinary initial summary confirmation stays in All outside Attention.
The center uses only the admitted organizing population and four-type lineage described above.

Shell return context comes from the router's committed validated search, preserving bounded
filters/selection through Files and recovery without a second address-bar-derived state or allowing
credential-shaped/oversized keys. Detailed Task46.3 repair history remains at
`29a6d6d0064a5de766086446b345ae5ec2fe790f:docs/architecture.md`; it is not a second current contract.

<a name="current--manual-organize-dialog-slice53-pass--closed"></a>

### CURRENT — Shared manual organizer and exact submission

Accepted [Slice53](https://github.com/kentinya/mediaflow/blob/8bc3ef905a76b96ef8ec327154b92e9b9972ea05/SLICE.md#closure-packet-and-a-final-review), `V2-OPS-018/019`, reuses existing typed API/query, durable
discovery/intent/plan, exact selected execution and original-request reconciliation. CURRENT
Files-admitted Task/source ownership above remains in force; engine/schema/authority are unchanged.

Files hosts the modal above its preserved background. The Task Center hosts the same modal above its
own preserved list/detail background; its canonical `继续整理` address is the exact `run` plus the closed
`dialog=organize` marker, and the preparation is resolved from that Task's backend association through
refresh/re-authentication. No browser-supplied preparation/library identity is accepted, and the retired
standalone receiving route is gone. Route adaptation must not guess current Active, a newer Task or a
different source. Reuse feature-independent ModalCardShell presentation, not library/Automation fields or
commands.

After an exact association opens the card, a transient background Task-detail read failure retains
that same mounted organizer, its drafts and original unknown-submission identity. The card exposes
the read issue and rereads the same Task. First-entry read failures have no retained association;
permission loss, a missing Task or a settled association change use their existing unavailable state.

The organizer owns itemId/preparation/summary-bound drafts, inclusion, active file, explicit
save-then-reanalysis, exact-plan review, final confirmation and unknown-submission state. One
per-file `保存并重新分析` action covers both the unsaved decision and an already saved decision whose
analysis was refused. The recovery read publishes one bounded native-analysis projection from the
exact Task's scheduling row (`queue_state` and `machine_stage`); only a queued/claimed analysis stage
proves admission after reopen, while human waiting, a queue refusal or a settled Task is a known
non-admission. The overall Task flow status is never used as admission proof because an ordinary
human wait also reads `running`; Files keeps its linked discovery as the exact analysis stage. Its
saved-decision facts and waiting state stay in the same form position; a read failure stays unknown
instead of re-enabling a request that was already accepted. No second analysis action or replacement
button exists. Navigation is read-only. Late responses cannot switch files or overwrite unrelated
drafts. Summary/subset changes invalidate stale dangerous authorization; server gates remain
authoritative.
Preparation presentation derives from actual discovery stages and counts, with technical messages
in diagnostics and no empty file pager. The organizer keeps a stable presentation boundary for real
step changes; unchanged polling preserves it, and reduced motion presents the new state without
animation. File/step changes reset body scroll and keep focus within the dialog. These are
presentation states, not new durable workflow or admission states.
The browser saves the immutable submission identity (previewId, copied itemIds, intentVersion,
allowOverwrite and allowSourceCleanup) before sending the final Execute request. Browser storage
binds this record to the verified principal and exact Files preparation or recovery item. Credentials
and execution authority stay outside the record. Sibling reanalysis can replace the editable summary
while the saved submission remains available for the admission read.

The organizer, Task detail and per-item recovery use the existing read-only admission endpoint.
The browser deduplicates concurrent checks for the same principal and exact submission. Task
detail and per-item recovery keep bounded automatic checks; Slice 59 batch review instead uses
the explicit follow-up described below. An absent record after a lost response leaves the original
confirmation pending until checked. When the same batch is still eligible and reconfirmation is
available, the operator can explicitly confirm it and the backend atomic admission check
deduplicates a racing request. Task detail shows admission checks separately from progress and
durable file results.

Both normal execution admission and reconciliation-proven admission use the returned exact taskId
and shared Task detail, closing the organizer. Slice 59 leaves Files on its original directory;
Task Center continues to host the same Task detail over its list. Missing or failed reads retain
known exact identities and never fall back to a guessed Task or another execution submission.
Ended work has no original-plan history view, but the exact linked Task evidence remains readable.

### CURRENT — Files organizer and Task Center projection (Slice59 PASS / CLOSED)

[`V2-OPS-020–022`](v2-requirements.md#current--slice-59-files-manual-organize-and-task-center-pass--closed)
reuse the hosted organizer, Task detail and same-Task native recovery. The Web review stages track
real preparation and current file/summary identities; a proved readback updates the exact row,
and the Files host preserves the original route context through the exact Task handoff.
Valid list links and query cursors preserve view and page; retired date and type scopes are dropped.
Exact file links preserve Task/item identity independently. The
Attention problem-file projection combines the existing four authorized predicates, groups by
original Task and deduplicates its aggregate by Task/item. Visible file evidence moves with the
same item without changing authority or draft ownership.

The SQLite run inventory and overview read the same formal file-result projection as part of
their existing read transactions. Success requires a verified current Result; partial and
failure remain distinct from uncertain or missing evidence. The latest Result is chosen from
the exact Task/item, and an incompatible status is not evidence of the current outcome. Older
status counters stay compatible and do not supply unsupported ended-list claims. Flow status,
progress dispositions, current-result counts, attachment evidence and history remain independent.
These are read changes, with no added schema, command, authority or replay rule.

A preparation that provably contains no work or a terminal incomplete/over-limit scope settles
under the existing Worker fence without a confirmable prefix. The bounded legacy cleanup only
settles matching stranded shapes after checking the original task, discovery and execution
boundaries. For mixed batches, the current blocked row's own review evolution does not invalidate
an eligible sibling's plan; source, choice, pin, foreign review/version and effect-authorization
checks remain required. The original submitted plan and exact selected effects are reconciled
independently of the current editable plan. A single initial confirmation read never resubmits;
if admission cannot be proved, the review offers a deliberate reread.

Task detail owns progress and file results. Ordinary batch confirmation can reopen the exact
organizer; four-type plans are confirmed in the original file evidence. Early Task admission,
legitimate pins, source ownership, five-state flow versus file effects, Executor-only mutation,
RBAC/fences and completed/uncertain non-replay remain CURRENT.

## Automation and unattended execution

The current Automation Task Definition model is scoped to a configured ResourceLibrary and bounded
source path. Scheduler atomically admits one Task with durable occurrence/due-state evidence. Each Task pins
the Active snapshot at creation; the Worker consumes that Task through the shared engine/pipeline
and records independent TaskItem/Result evidence.

The current implementation accepts automatic-organization only; removed Scan modes have no
compatible executor or dedicated history layer. The complete native Automation workspace below is
separately accepted by Slice43; Slice45's closure and retirement boundaries remain unchanged.

Scheduled intent is persistent and scoped to checked Enabled publication; disable/removal withdraws
it without an independent grant. The Worker rechecks live permission/definition continuity, the
admitted immutable pin, scope, capabilities and conflicts at each unperformed mutation boundary.
Completed/in-flight effects are not rolled back; uncertain mutation is never automatically replayed.

### CURRENT — Automation intent and real Run once (Slice46 PASS / CLOSED)

The ordinary V2 inventory/detail reads saved definitions and bounded `executionReadiness`, without
querying historical grant eligibility. Enabled is a published schedule state, not proof of a valid
future plan. Removed definitions retain their historical identity, and unavailable reads retain
their failure state. Confirmed focused Save advances the same form's publication identity while
preserving later input. Peer changes retain the old candidate. Unknown responses retain principal-scoped
candidate/action/base identity and reconcile only the matching durable command and activation audit;
absence is unknown, never permission to replay. Reconnect does not resubmit commands.

All activation paths share publication intent checks. An enabled definition or deliberately saved
enabled successor requires the publisher's current `GRANT_UNATTENDED_EXECUTION` capability plus the
entry's existing configuration permissions. Activation audit stores principal, trusted-local flag and
an effective-scope digest atomically with Active. Unrelated administration changes retain the prior
intent; unreferenced Storage changes do not expand it. Effective context includes the definition,
source ResourceLibrary, strategy graph, destination libraries and referenced Storage configurations.
Activation history retains its actual actor. For current publication, Workers check the publishing
administrator's current capability and scheduled scope before effects.

The existing Scheduler checks current authority before normal due admission; enable itself admits
nothing. Tasks keep immutable revision/definition/scope pins. Worker/Executor checks current permission
and Enabled/presence before each remaining effect, including attachments/cleanup. Activation ancestry
also proves no intervening disable/removal: re-enabling cannot resurrect an old queued occurrence.
An enabled successor may preserve legitimately admitted work without repinning. Completed effects
and ongoing Storage calls are not rolled back. Legacy grants/revocations remain history, not gates.

Run once requires `EXECUTE_MANUAL_ORGANIZE` and an exact principal/request/observed-publication fence.
One SQLite transaction inserts its Pending organizing Task, scheduling state and explicit-origin display context;
request uniqueness and capacity checks leave neither duplicate work nor orphan Tasks. Disabled
schedules remain runnable without changing due state. Worker consumes the pinned snapshot through
the same organizing pipeline, without an initial picker/Preview/confirmation. A previously started
Task is never rescanned after claim recovery; uncertain/completed effects require investigation.
Pending cancellation settles the unstarted Task in the same transaction.

Before any Run once effect, configured-scope enumeration must be readable and complete within
`min(itemLimit,100)`, 10,000 visited entries, 1,000 directory reads, 2,000 pages (100 entries/page), depth 32 and 600 aggregate list-read seconds.
Unsafe/duplicate entries, invalid/repeated cursors, read failure or overflow refuse the whole prefix. These are cooperative
budgets around Storage calls, not an interrupt of an in-flight provider call. Existing real age/size
observation and one conditional wait/re-scan in `(0,60]` seconds remain; waiting consumes no read
budget. Ready siblings proceed without waiting; remaining unstable items are factual technical
failures outside four-type Attention. Healthy empty alone is no-work.

Recognition/metadata/classification/conflict blockers retain independent native Task Center recovery.
Completed linked analysis is not resolution: definition Tasks reuse the existing exact one-item
intent, source validation, summary and explicit continuation, preserving original pin and sibling
results. Durable Task links and explicit origin count each work once; original attempts and recovery
progress remain distinct. Historical analysis records retain their old read/explicit-confirm semantics
and receive no automatic execute authority. Only OrganizerExecutor mutates media via Storage.

This amendment passed independent A final review with Slice46. The Slice43 accepted foundation
below remains historical where V2-AUTO-010/011 replace its normal grant and initial analysis/
confirmation sequence. Files initial confirmation is unchanged.

### CURRENT — V2 Automation workspace and consumed engine settings (Slice43 PASS / CLOSED)

Slice43 is PASS / CLOSED at implementation `97316131946bdecc483b684f6e6f6ecb98c5594d` after
whole-Slice A review from the original Base; its accepted Contract is retained at
[`e9f1a8dc:SLICE.md`](https://github.com/kentinya/mediaflow/blob/e9f1a8dc607cfc6d5ea02141b058da8ce849cd70/SLICE.md),
not the root Contract for a later Slice. The hold Contract `ed974e0df8b263f631bfe48b524da461013d8780:SLICE.md` and preservation
branch `frozen/slice-43-2026-10-15` remain unchanged. Accepted45 Scan/Preview/FileIndex removal
is an integration invariant; no exclusive retired models/repos/routes or second engine are restored.

[V2-AUTO-001–009](v2-requirements.md#automation-workspace-requirements--current-slice-43-pass--closed) describe
the accepted contract: reuse managed definitions/occurrences/grants, Scheduler/Worker/Operations and exact focused
publication, not another queue/config store. V2-AUTO-010/011 above replace independent grants
and initial manual Run once confirmation. Run once uses the same bounded pipeline and explicit
one-run command intent; min(definition ceiling,100) bounds primaries, incomplete/overflow refuses
a first-N prefix, and schedule due state/history grants do not become manual authority.
Durable origin/request/principal/pin links preserve deduplication and truthful historical metrics.

The Web creation card is a consumer of the existing focused checked-create command. The no-ID
`/operations/automation/lifecycle` and former `/operations/automation/new` routes share the same
list background and form. One stable browser-generated ID and observed Active fence belong to
the creation session; ordinary time choices compile to the existing interval/Cron fields, while
the backend owns due-time calculation, validation and default-disabled or explicitly enabled atomic
publication under Slice49. Directory selection uses the existing bounded ResourceLibrary-scoped
read-only Files API. In-flight UI state is distinct from an ended unknown response; retained principal-scoped command context permits only exact
publication reconciliation. List context and focus restoration introduce no configuration or
execution authority, draft store or additional backend entry point.

Automation execution records add a records-only `recordOutcome` envelope on the existing bounded
GET: status, noWork, confirmed primary success count and concise Chinese statement/failureReason/
nextStep. Under accepted Slice48, SQLite reads the current durable Task flow state and independent
TaskItem/Result/attachment evidence without changing persisted states/schema or traversing Storage.
Completed flow remains completed with failed/partial/skipped/ignored files, unknown effects or absent
Results; failed flow and acknowledged cancellation remain failed/cancelled even with verified file
success. Live/human-waiting work stays unfinished; unavailable Task truth stays unavailable.
Recovered display requires both durable completed flow and exact verified file-recovery evidence.
Frozen original-stage times/attempts/effects remain historical evidence, never a current status override.

The optional `outcome` records filter consumes this same SQL classification over the mandatory
original-Automation population, before counts, page windows and bidirectional cursors. Principal,
definition/trigger/raw-status/outcome/time/direction scope binds the API cursor to the actual conditions.
Raw `status`, records-only outcome filtering/counts, the API bidirectional cursor contract, the Web
scroll-append range, the run envelope, Task Center and metrics share the same current Task flow
authority. The API keeps scope/direction-bound cursors and rejects mismatches; the Web sends no
filters, keeps the server order, appends one bounded batch at a time, deduplicates by record identity
and rebuilds from the first batch on an invalid continuation cursor. Each tab/settings return gets a
fresh cursorless visit scope, so old continuations and rebuilds cannot merge into it. A reread failure
retains valid rows, expanded details and its retry entry. File results and historical
handling/handoff evidence remain independent. No client-side page filtering, unbounded record
loading, new history store or execution authority is introduced.

The UI consumes this current-flow envelope, independent file facts and original real execution times. Its detail toggle opens
at most 执行结果和时间 / 失败原因 (failed only) / 下一步; it never renders later handling, recovery
counts/instructions, ownership, raw categories/exceptions, Task Center/definition navigation or
commands. Cancelled runs are named as cancelled, not program exceptions; uncertain effects require
inspection, never a no-effect or retry promise. Independent workspaces retain their existing recovery
entry and safe authority; a missing Task link never proves non-execution or authorizes replay.

The records API publishes one complete `failureStage` envelope across proven pre-start and formal
Task failures. A settled pre-start failure retains its durable stage/category/nextAction/statement,
with `items=[]`, all four `effects` counts zero, `itemsTruncated=false` and `unavailable=false`:
there is no admitted item/Result evidence yet; the durable Task and failure remain readable. Supported same-version
records receive this projection without execution. The complete pre-start envelope no
longer causes the unchanged strict Web decoder to reject a readable mixed page. Unavailable formal
Task item evidence still reports `unavailable=true`, and actual denied/malformed/read failures remain
distinct. Records refresh uses the same bounded GET and grants no work, retry or execution authority.

The accepted implementation exposes the three shared runtime fields in System Settings;
`staleJobAgeSeconds` is retired from editable/effective/default/runtime contracts while existing
immutable documents remain readable with it ignored. Task47.6 passed independent B acceptance and Slice47 passed independent A whole-range review. Capacity bounds queued+claimed organizing Tasks in the shared pool. Polling adoption must be proved by
fresh actual consumer values/version at safe resident-loop boundaries, independently of each Task's
media pin. API runtime binding alone is not proof of another process's cadence. Idle/long waits,
heartbeat and lease ownership retain their meaning. Scheduling requires a usable Active.
Preserve supported history/schema/pins and non-replay; no process supervisor or new execution
parallelism. Inventory/records/Run once and the engine-settings publication and
resident adoption below are accepted parts of the same Slice.

#### Focused engine-settings publication and resident adoption

```text
GET /api/operations/automation/settings   READ
  → published target (Active revision id/version/digest + the three values)
  → per-consumer adoption (each *current* resident instance's own report)
  → bounded retained stopped/stale history as diagnostics only

PUT /api/operations/automation/settings   MANAGE_CONFIGURATION
  → strict three-field normalization (no other key, no bool/fractional/non-finite)
  → observed Active captured, no-op detected (publishes nothing)
  → in-memory candidate from that exact Active
  → only automation.{maximumActiveJobs,workerPollSeconds,
                     schedulerPollSeconds} applied
  → whole-candidate validation → runtime preparation → atomic activation

resident Worker/Scheduler loop
  → at each safe loop boundary and on each bounded recheck wake: resolve current
    managed Active → install effective cadence → only then write own report
  → configuration/heartbeat/report wakes bounded by min(cadence, 5s); the
    business claim/tick deadline is preserved across them, so a recheck never
    claims work or ticks the Scheduler early
  → an unchanged live consumer re-reports on the bounded refresh; a failed
    report write is retried and is never acknowledged as adopted
```

Preparation happens **before** publication: the same `before_publish` callback
every other checked Save uses constructs the successor runtime binding while the
previous Active pointer is still authoritative, so a runtime-construction fault
leaves both the persisted Active and the process binding unchanged and reports a
bounded `prepare` stage.

A Save carries a client-generated submission identity. Unknown outcomes are
reconciled against that exact submission's own durable evidence
(`committed` / `superseded` / `not_committed` / `unresolved`). A matching value
alone cannot identify the request that published it. A submission that terminates without owning
a revision — a three-field input refusal, a stale/no-op refusal, or a
persist/validate/prepare/activate fault — records its own bounded terminal
outcome under the same actor + submission identity, so a lost failure response
reconciles into a *terminal, correctable* state instead of a permanently blocked
form. A refusal decided before normalisation (for example the text `3.5` for an
integer field) can only record a bounded content fingerprint plus the rejection
code/field, because the submitted values are not valid for publication; lookup
therefore identifies that exact request *without* re-running publication
validation, while strict validation still governs every value that can actually
be published. Only terminal evidence clears the retained resubmission block,
which survives reload principal-scoped without storing a bearer token.

Recovery after a terminal non-publication, and any edit whose target moved under
a background readback, merges **per field** instead of re-arming the whole form
against a new identity. For each field it compares the baseline value the edit
started from, the operator's typed value and the value published now: an
untouched field takes the current publication (preserving another writer's
change), a changed-but-unsaved field keeps the operator's value, an already-equal
value needs no publication, and a genuine same-field overlap requires an explicit
"use current" / "keep mine" choice before Save is offered. The identity checked by
the next Save is always the latest one, so a further concurrent writer is still
fenced. The baseline values are part of the retained context; a context retained
by an older build has none and recovery then asks explicitly per differing field
rather than guessing which fields the operator edited.

Reconciliation does not rebase that editing context: the original baseline
identity/values and the unresolved conflict set survive it, so a real overlap
stays visible with both current and typed values and cannot be saved until the
operator chooses. The merged decision is bound to the exact current target read
from the reconcile answer (or an awaited successful refetch), never the
pre-request value; a failed current read leaves Save unavailable instead of
making a stale merge publishable. An explicit choice is remembered together with
the published value it reviewed, so a further change to that field reopens the
conflict rather than inheriting the old decision.

While a Save is outstanding the three inputs are read-only, so a keystroke can
never belong to a request that already left the browser. A value that still
races the response is retained and explicitly re-based onto the just-published
identity rather than being cleared or silently attached to the old one. That
comparison uses the edit snapshot the request actually started from, never the
merged candidate the request sent: the two differ by construction, so comparing
against the candidate would treat another writer's preserved field as a fresh
keystroke and restore its old value after a successful Save.

`SystemSettingsService` applies the advanced settings groups through
`/api/system/settings`. The focused engine-settings command handles the three runtime fields.
Both publish checked candidates directly. Shared validation stays in
`mediaflow.domain.system_settings` (now including finite-number rejection) and the
three-field subset/bounds/meanings live in `mediaflow.domain.automation_settings`.
`AutomationSettingsService` composes the existing `ManagedConfigurationService`
activation and `_document_evidence` audit rather than duplicating them.

Adoption evidence is durable state (`resident_settings_adoption`) written only by the owning process *after* it installed the cadence.
Registration and heartbeat cannot write it, so an unreported consumer is reported
as unreported, and a later publication is never mistaken for an older adoption
because the row carries the publication identity it adopted. The collective claim
covers only the two resident cadence consumers; the API-local capacity
basis is projected separately and never inflates a polling-adoption statement.

Current consumer membership is derived at read time from the existing
registration lifecycle and heartbeat freshness, never from a stored flag, the
newest registration only, one successful report, matching values, or a bounded
evidence page. Every registration that is live at the read timestamp is a current
consumer and must satisfy its own adoption checks — including an overridden,
unreported, incompatible-schema or older-publication instance — so one healthy
replica can never hide another's pending state. A registration that is `stopped`
or has an expired heartbeat is retained history: it stays visible as bounded
diagnostics (`historyCount` is the real total, `history` the bounded page) with a
diagnostic next action, and it can neither veto nor certify the current
population, so a fresh replacement or a recovered process restores the
collective claim without touching the predecessor row. The same instance rejoins
the current checks as soon as it heartbeats freshly again; freshness thresholds
and the registration/report rows are unchanged. Empty, stopped-only, stale-only,
unreadable-registration and unreadable-evidence reads are all explicitly
unproven rather than an empty (apparently healthy) population, and the Web
normalizer refuses a document whose collective flag contradicts its instance
evidence, whose `instanceCount` disagrees with the rows it carries, or that mixes
a live row into history.

The shared Task kernel owns organizing capacity.
No process supervisor or execution parallelism is added. A poll override is never rewritten by Web
Save, and `maximumActiveJobs` counts queued/claimed organizing Tasks rather than threads or files.

## API and Operator Web

The API is a versioned WSGI application over shared application/repository services. It provides
authenticated configuration, files, tasks, reviews, manual organize, recovery, automation,
notifications, logs, Explore, security audit and system status routes. RBAC is applied
at the shared service boundary; 401/403 behavior and Web/API projections are tested together.

The React/TypeScript SPA at `/` is the only Web interface served by Python. The
[accepted Explore contract](#current--v2-explore-homepage-slice51-pass--closed) defines the homepage
and Dashboard retirement. V2 exposes Explore, ResourceLibrary Files, MediaLibrary, Storage,
Settings, Rules and the Operations route family for Tasks and Organize,
Automation and Notifications. The unified Operations task center provides native task-linked
decision/recovery, cross-Task problem-type lists and same-Task four-type analysis/summary/confirmation. Cross-Task
bulk mutation and arbitrary historical Reprocess remain deferred. Advanced JSON and managed lifecycle
operations remain available in Settings. The SPA uses the shared `/api/*` application authority.
The browser holds no session secret: the server sets an HttpOnly session cookie, and
`/api/auth/status` restores the current account projection before protected routes read. A
read-only response confirms the current account before the browser uses recovery hints that
survive a page reload. The hints carry context only.

The appearance provider above the router owns one versioned `localStorage` record per browser
profile and origin. It contains the theme, scene and at most one retained image. The provider
supplies Entry and the application shell, and authenticated `/configuration?panel=appearance`
is the editing surface. The continuation allowlist admits that fixed panel. Business configuration
and appearance have separate read and write paths.

Presets use licensed, same-origin build assets. The browser decodes local JPG, PNG and WebP up to
15 MiB and checks the decoded size against 40 million pixels. It scales retained images to a
1920 px maximum edge and caps the encoded JPEG string at 1,250,000 characters. The renderer paints
the bytes to canvas under the existing CSP. Selection and persistence stay in the browser and
late image results respect the latest selection. Scroll indicators overlay native scroll
containers as presentation. The transfer modal confines scroll to the dialog and restores the
background viewport on close.

The fixed `python -m mediaflow.resident_entry api` entry serves through the Waitress WSGI adapter.
Inside the image the listener port is fixed at the container port 8080; Compose publishes the host
port onto that port and the API healthcheck requests the same port. The mounted deployment
environment file therefore cannot override `MEDIAFLOW_API_HOST/PORT/THREADS`; container preflight
and the probe refuse them, and a source installation sets those variables on its own process
instead. The container entrypoint accepts only the four service names (`api`, `worker`, `scheduler`,
`notification-worker`) or the bounded host-maintenance operations; there is no general command
dispatcher, arbitrary executable forwarding or startup-argument override. Neither the entry nor the
listener claims TLS termination, certificate management or public Internet exposure; host binding
and reverse-proxy trust remain deployment boundaries.

The resident processing Worker durably registers before claiming work, heartbeats while live,
records clean stop, binds to an immutable runtime snapshot and uses Worker identity plus a per-claim
fence token for completion. Authenticated API/Web expose bounded Worker registration, readiness,
owner heartbeat and stale/no-Worker recovery evidence separately from API process health. Claim
admission fails closed for stale lease, unsupported schema and incompatible snapshots, with explicit
queued continuation records preserving safe pinned recovery. The API process does not and must not
start, supervise or register a Worker subprocess implicitly.

## Notifications and operational logging

The notification layer contains a signed HTTPS Webhook transport, durable delivery Outbox, bounded
retry, delivery leases and dead-letter state. Definition cards open in the Webhook list.
The New, Edit and Copy addresses open cards there. Under `/operations/notifications`, retired
paths `webhooks/$id` and `deliveries/$id` return the ordinary not-found view. Delivery detail and recovery
stay in the delivery list. The Web ignores old `status` filters and replaces the history entry
with the clean list address.

Definitions append in ascending raw ID order and combine batches from one immutable Active.
The Web requests `/api/notifications?limit=20` across all statuses, then uses `next_cursor`
for continuation. Independent API callers can still filter by status. A failed continuation
retains the loaded rows and retries its cursor. Recovery rebuilds the browsed range and locates
the original delivery by ID, falling back to a visible neighbor only if that ID is absent.
Web and API use the same application permissions. The [shared feedback policy](#shared-workspace-feedback)
covers loading and return from Settings.

Webhook object commands use the existing checked publication path. Create, edit, copy, enable,
disable and delete bind the selected definition and candidate to the exact Active revision and
version. Editable copy also checks the source and always publishes the copy disabled. One successor
and its audit commit atomically after local validation. Publication never resolves the signing
secret or contacts the receiver. Deleting a definition leaves historical deliveries and previously
sent requests intact. Existing API request forms remain supported.

Web publication receipts use the existing Settings reconciliation boundary, scoped by actor,
request ID, action, target, baseline and copy source when applicable. The current browser page
owns the request identity. During the eight-second submit window an exact receipt can establish
the original outcome. A whole-candidate validation refusal carries the bounded
`candidate_validation_failed` reason in the direct response and the matching refusal receipt.
Confirmation starts a separate read of current Active. The list stays in place through card exit,
then presents the current result or a read-only retry. A failed read after a confirmed save gets
one automatic read. The operator can explicitly retry a read failure.

Webhook signatures use HMAC-SHA256 over `timestamp + "." + exact UTF-8 body`. The Web row test
uses the exact published definition. The existing form-test API checks the supplied inputs
against its observed Active. A test makes at most one signed request and creates no Outbox record.
A successful API response may carry a failed signature-test outcome. The Web reports that outcome. Reads,
audits and diagnostics omit signing secrets, signatures, delivery bodies and raw exception text.

The Worker uses bounded backoff for transport failures, HTTP 429 and HTTP 5xx. Other HTTP 4xx
enter dead-letter. Claim expiry uses `deliveryLeaseSeconds` (default 300). The Worker checks the
original receiver identity against usable Active configuration and waits if the original binding
is missing, disabled or changed. Requeue of one dead letter resets its
attempt count. Explicit resolution of an expired lease preserves the attempt count. Both check
the exact observed delivery state and keep the delivery ID and receiver binding, allowing receiver
deduplication when an attempt's effect is unknown. Each Worker result is written only for the
still-owning delivering status, claim update time and attempt number. A late result cannot replace
recovered state or a later claim. Recovery updates notification state without changing media
results. [Operator journey](product-experience.md#notification-definitions-and-deliveries)

Operational logs use bounded redacted records with TRACE/DEBUG/INFO/WARN/ERROR semantics. Security
and configuration audits are separate durable projections. Secret values, authorization headers,
cookies, API keys, passwords and arbitrary provider exception text do not cross public evidence or
logging boundaries.

## Safety boundaries

- Scanning, parsing, recognition, metadata lookup, naming, classification and planning are zero-mutation.
- DryRun/Preview runs the complete applicable analysis path but does not execute Storage mutation.
- Only `OrganizerExecutor` invokes mutating Storage methods.
- Overwrite and delete require explicit policy/authority; they are never silent.
- HardLink and SoftLink never fall back to Copy or Move.
- Local and logical remote paths are normalized and confined before access.
- API/Web reads and status pages do not create Tasks, invoke Providers or mutate Storage unless an
  explicit action says so.
- Secret references are allowed; secret values are not persisted in managed documents or evidence.

## Backup, restore and migration

Offline maintenance stops the services before SQLite backup, which uses the SQLite snapshot API
and integrity verification. Restore is an explicit, non-overwriting same-version operation into
a controlled destination. Fresh initialization and
same-version reopen/restart preserve supported work. Schema incompatibility fails closed without
changing durable state or authorizing media work; old-task/Job conversion, cross-version upgrade/
rollback and mixed-version writers are outside current support. Prior upgrade tooling and evidence
remain historical and do not establish a current migration promise.

## Delivery references

Accepted delivery ranges and deferrals live once in [Progress](progress.md). Fresh setup and
managed publication are described above; Storage lifecycle in [Configuration](configuration.md),
production/restart/recovery in [Deployment](deployment.md), and operator outcomes in
[Product Experience](product-experience.md). Earlier per-Slice delivery notes are reachable through
this document's historical checkpoint; they are not independent architecture states.

## Slice 38 architecture — CURRENT delivered capability

### MediaLibrary file management and route separation

The delivered Slice 38 baseline exposes ResourceLibrary Files at `/resourcelib/files` and
MediaLibrary at `/medialib/files`; the old `/library/files` and `/library`
registrations use bounded route recovery. Media-scoped browse, direct commands and transfers resolve
MediaLibrary authority independently of ResourceLibrary authority. The delivered page-local edit
journey covers both library kinds.

Both pages reuse the shared shell and suitable presentation/command mechanisms. Each owns its
library selection, query/navigation state, form and allowed actions. The MediaLibrary path is:

```text
MediaLibrary ID + relative path
  -> exact Active MediaLibrary / Storage / root binding
  -> confined live Storage reads and bounded command admission
  -> OrganizerExecutor for explicit mutations
  -> durable per-item Task/result/recovery and refreshed live listing
```

Media-scoped `/api/media-libraries/...` endpoints share application behavior with Web. Existing
resource-scoped APIs and Files Organize retain their semantics. Library kind must be unambiguous in
lookup, cursor/evidence binding, cache keys, transfer manifests, persisted execution and recovery;
equal IDs do not grant cross-kind authority. Historical ResourceLibrary work stays readable and
safely resumable. Resolve actual Storage paths to reject aliased self/descendant transfers. Only
narrowly required persistence changes belong to this Slice, with migration/recovery validation.

MediaLibrary Copy/Move uses MediaLibrary endpoints on both sides, within/across supported Storages.
Existing capabilities, evidence, conflicts, explicit destructive intent, snapshot pinning, Worker
fencing and non-replay remain mandatory. Files retains its existing ResourceLibrary transfers and
Organize-to-MediaLibrary pipeline. General cross-kind direct transfer is deferred. MediaLibrary
browsing does not use FileIndex/Result membership or invoke recognition, metadata or media Organize.

Page-local ResourceLibrary/MediaLibrary create/edit/removal composes existing managed validation,
reference checks and atomic activation/runtime binding without probing Storage. Edit resolves one
exact Active object by immutable ID, merges only the focused fields while preserving unexposed
configuration, and rejects a stale Active baseline before publication. It creates no media work or
physical directory and never migrates root contents. Failures preserve Active; configuration
removal preserves files. Broader object/ID migration and general configuration editing remain on
the existing Configuration surface. No card statistics, thumbnail collection/content requests,
new providers, stream inspection or FFmpeg/FFprobe are introduced.

### V1.x/V2 deferrals

The V1 baseline deferred Provider switching, additional production providers, built-in accounts and
sessions, OIDC, general Secret Store/Docker Secrets integration, automatic uncertain-mutation
replay, historical rollback and specialized notification channels. Slice57 updates the V2 account
and session boundary. [Current V2 authentication](#current--single-web-administrator-and-scoped-api-tokens-slice57-pass--closed)

## UI-V2 Files and Manual Organize authority update — 2026-09-13

```text
ResourceLibrary ID + exact relative path
→ exact Active Storage/root → guarded live list/stat
→ explicit organize preparation → SourceIdentity + immutable plan
→ separately confirmed durable execution → Worker live-source revalidation → OrganizerExecutor
```

`RuntimeFilesBrowserService` has no FileIndex dependency or compatibility argument for physical
listing/authority. The frontend supplies library/path/cursor, not Storage paths, FileID, occurrence
or fingerprints as authority. `create_current_from_storage` derives evidence from live stat and
`create_from_sources`; execution opens the reviewed Storage/path directly, never re-resolves via
FileIndex. Index feedback/sync is removed; result/display failure cannot replay media.
The current Files page shows no recognition/organize-status feedback.

## Historical UI-V2 direct file-management authority — 2026-09-14

V2-FILES-007 retires the routes, worker and records described in this section.

Ordinary create-folder/text, rename, Copy/Move/Delete and allowlisted text Edit use shared confined
application commands and OrganizerExecutor without media recognition/metadata/naming/planning/
Preview or raw-token ceremony. Enforce RBAC, exact library kind/Active binding, capabilities,
current entry evidence, path/selection/entry/depth/projection limits and explicit Delete/Replace/Save
intent. Cross-kind direct transfer, Upload/Download, arbitrary binary/media editing, unbounded/root
delete and host-path access remain outside scope.

Same-Storage operations need advertised native capability, no silent fallback. Cross-Storage Move
is explicit Copy→destination digest verification→Delete-source; failed verification preserves the
source, known partial effects retain both-copy diagnosis and uncertain effects require investigation.
Long/batch work uses durable per-item Tasks/checkpoints; live listing stays authoritative after work.
Rename/Delete use metadata-only evidence with optional provider fingerprint: once observed it remains
binding. Text Edit separately binds loaded content digest and is capped at 512 KiB.
Result/display failure never admits/replays a command. The durable Delete/fencing detail follows.

## CURRENT — Slice 44 RO-1 metadata fences and durable Delete

Rename and confirmed Delete bind the exact library kind/ID, Storage/root, relative path and
immutable configuration snapshot to server-observed type, size and modification time; the
provider fingerprint is optional. When observed, a fingerprint remains binding and cannot vanish
or change. Evidence and confirmation reads use metadata only and never read selected file bytes or
run FULL Hash. This permits SMB/OpenList-like providers to support these operations while
acknowledging indistinguishable replacement and external check-to-write windows as limits of the
available provider observations.

Both library pages preserve exact long names/whitespace in list/grid navigation, provide full-name
hover/focus disclosure and bounded breadcrumb scrolling, and reflow controls below long paths
without overlapping entries. Display truncation never rewrites path authority.

Long and batch Delete persists the exact flattened confirmed scope, one TaskItem per entry and its
effect certainty in the existing `files_transfers` claim/lease/mutation-fence table. The resident
Files Worker reconstructs the pinned kind and immutable revision, removes children before
directories, and invokes mutation only through `OrganizerExecutor`. Safe cancellation and existing permitted recovery are available through the originating
library's local status readback; Pause/resume-from-pause is retired; an uncertain delete is read back and recorded for investigation, never replayed. Existing transfer rows without a
`direct_delete` authority discriminator remain Copy/Move work and keep their historical format.

The native Delete pages create a request ID before submitting and retain only that ID, the exact
confirmed paths and scope digest in principal-scoped session storage. The backend binds the ID to
the exact library kind/ID, scope, and immutable configuration pin, and uses it as the durable Task
identity. Reusing the same ID and binding reads back the existing Task; reusing it with a different
binding is rejected. After an unknown HTTP response, each page reads that Task before offering an
explicit repeat with the same ID and unchanged scope. Duplicate paths and selected descendants are
collapsed to the same canonical top-level Delete scope for impact and admission. Known item-level
refusals persist bounded categories through TaskItem, Result and status projections; the pages map
those categories to recovery guidance without exposing adapter exception text.

## UI-V2 Files and shared-shell contract update — 2026-09-14

The shared light AppShell and Files hierarchy use [the Files visual specification](file-page-visual-spec.md).
Obsolete design images remain only in Git; current composition and acceptance follow the written
specification and actual user journeys. Sample data is not runtime authority. Exact entry/path
identity, responsive/keyboard navigation and bounded actionable states apply to both library kinds;
page-specific commands remain behind the shared Python authority.


## Slice 37 delivery — 2026-09-22

See [Progress](progress.md) for accepted Base/Head and deferrals; closure did not grant unrelated
business scope or automatic uncertain replay.
