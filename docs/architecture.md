# Architecture

This document describes the current component boundaries and the selected target changes. The
[Requirements](requirements.md) and [V2 Requirements](v2-requirements.md) own stable requirement IDs.
[Product Experience](product-experience.md) owns operator journeys. The [Development Workflow](development-workflow.md)
owns lifecycle, validation and repository rules. Git contains detailed delivery history.

## System structure

MediaFlow uses ports and adapters. Domain models and ports define business concepts, application
services coordinate use cases, infrastructure supplies external adapters and persistence, and
interfaces expose authenticated HTTP and the embedded Web application.

```text
Infrastructure adapters → Domain ports ← Application services
                                      ↓
                          Authenticated API and Web
```

Business code uses Storage, metadata, configuration, persistence and transport interfaces. It does
not call filesystem, remote-storage or provider SDKs directly. The Web and API share application
authority. Browser state and presentation do not own permissions, immutable configuration pins or
mutation decisions.

The processing pipeline is:

```text
ResourceLibrary → bounded discovery → Parser → RecognitionRule → RecognitionType
→ RecognitionTypePolicy → MetadataProvider → MediaIdentity → NamingPolicy
→ ClassificationPolicy → OrganizePolicy → OrganizePlan
→ OrganizerExecutor → TaskItem / Result
```

Discovery, parsing, recognition, provider lookup, naming, classification and planning are read-only
with respect to media Storage. Only `OrganizerExecutor` invokes mutating Storage operations.

## Deployment and process boundaries

The Python service serves the static React/TypeScript SPA at `/` and an unversioned authenticated
`/api/*` contract through WSGI. `/api/v1` and `/api/v2` are unknown routes. The Web production
artifact is built with Vite and served by Python. It does not require a Node production server,
server-side rendering or a second HTTP service.

The entry and navigation shell load separately from workspace code. Python serves only hashed
assets listed in the build manifest with one-year immutable caching; the manifest is internal.
HTML and unversioned assets are not cached so a full reload can discover a new deployment.

The container and installed runtime expose four independently supervised resident roles: API,
Worker, Scheduler and Notification Worker. The bounded `host_operations` entry issues initial
administrator codes and performs offline SQLite backup, verification and restore. The API does not
start or supervise workers. Health, process liveness, configuration readiness and work readiness
remain separate. See [Deployment](deployment.md) for service and network configuration.

The Worker registers and heartbeats before claiming work. It binds a claim to its runtime snapshot
and a per-claim fence. A stale lease, unsupported schema or incompatible snapshot fails closed.
Scheduler and Notification Worker independently read current managed authority and retain durable
schedule, receiver and delivery identity. A service failure does not turn an unavailable read into
an empty result or discard durable work.

## Identity and authorization

SQLite stores the single Web administrator, server-side sessions and issued API tokens. The server
sets an HttpOnly session cookie with SameSite protection and Secure over HTTPS. Cookie writes
compare the browser origin with the request scheme, Host and effective port; a missing port
uses the corresponding HTTP or HTTPS default, not the backend listener port. Authentication
resolves a Web session or Bearer token to an auditable principal.
`read_only` and `admin` tokens receive backend permission sets at issuance. Only an authenticated
Web administrator manages tokens. A token principal remains distinct from the administrator session.

Each session stores its remember choice. Browser sessions expire after 12 hours idle or 24 hours
total; remembered sessions expire after 7 days idle or 30 days total. On opening an existing
current store, the session mode is backfilled from the original absolute lifetime.

Authentication rate limits use the WSGI client address. The production listener accepts a forwarded
client address only from one explicitly configured proxy peer; direct connections use their own
address. Proxy headers do not grant account or request authority. Password sign-in limits failures
by account and source. Unknown names share a separate budget per source. The local runtime SQLite
database shares the four limits (recognized-name, unknown-name, setup and reset) across API
processes and restarts. Each limit holds at most 1,024 live buckets, and each bucket admits at most
five failed or in-flight attempts. Admission reserves a slot atomically before credential
verification without holding a database write lock during hashing. A failure stays counted for
15 minutes after verification; an unfinished reservation expires 15 minutes after admission. A
successful request clears its bucket's failures in the credential transaction, leaving other
in-flight requests counted. At capacity, an unseen bucket waits for a slot to expire or be cleared.

The backend checks current authority at publication and work admission. Audits record actor and
bounded command identity without credentials. A command binds its principal, request identity,
validated inputs and exact Active baseline where the route defines reconciliation. Comparing a
matching value or a later inventory does not prove which request completed. Unknown outcomes use a
read of the original durable evidence before a new explicit command. A confirmed admission retains
its legitimate pin and claim/fence even if the admitting token later expires or is revoked.

A Files submission admits a durable preparation, not permission to mutate media. Manual execution
and four-type recovery require a separately confirmed exact plan, selected subset and permitted
effects. The server creates short-lived single-use execution authority, atomically consumes it at
admission and binds it to the principal, plan, pin, items and effect scope. Automation obtains
scoped intent from checked Enabled publication or an explicit Run once command. Removing a retired
route, mode or default never grants authority.

## Configuration authority and runtime binding

The minimal bootstrap locates the SQLite store. A published managed revision is the runtime business
authority. Managed Configuration retains Active and Superseded revisions. A checked command binds a
candidate to the exact Active baseline, validates its structure, references and safe paths, and
commits the successor, audit and Active pointer atomically. A refusal preserves the prior Active.
Publication alone does not contact Storage or providers, resolve deployment credentials, enqueue
work or mutate media.

Storage and library commands share the managed publication boundary. Explicit policy analysis and
destination checks use separate modules and bind their evidence to the revision being checked.

The configuration graph may be empty. Missing optional capabilities do not require fabricated
policies or prevent publication. Admission reports the capability-specific unavailable or unready
state. When work is admitted, its immutable snapshot identity remains authoritative even after
Active changes. A missing, corrupt or runtime-invalid pin fails closed. The runtime never falls back
to a JSON document, cached Active or a new default for existing work.

Production API startup checks store applicability and maintenance leases, then atomically publishes
the initial empty business configuration for a fresh installation. A publication failure aborts
startup. A previously published but unreadable Active requires explicit recovery. Startup and
publication do not admit media work or deliveries.

API refresh reuses one verified runtime binding only when a fresh SQLite read finds the exact
same Active row and offline-restore locator record. Unchanged requests bypass document decoding
and the API publication lock. A miss is checked again under that lock before validation and
installation. Missing or invalid Active is never served from the cached binding.

Current supported stores use configuration schema 12 and runtime schema 62 where applicable. A
configuration-only store carries its `store_origin` marker. Previous or incompatible schemas are
refused before writes. Reopening an initialized configuration store validates its markers,
layout and cursor-key presence in a read transaction. Only schema creation or missing-key
repair takes a write reservation, and both recheck the store before writing.

Every runtime and managed configuration repository connection enables SQLite foreign keys and
waits up to five seconds on SQLite lock contention. This enforces declared relationships on
new writes without rewriting historical rows or changing the database's journal mode.

Offline restore verifies a backup and publishes it to an empty controlled destination without
overwriting the source. SQLite-internal locator history lets restored snapshots be consumed at the
new deployment location while preserving their original bytes, IDs, digests and Task pins. New
publications use the current locator. Backup integrity and schema applicability are separate checks.

Explicit Storage, recognition, destination, Metadata and Webhook diagnostics retain their own
permission and evidence boundaries. A diagnostic is not a publication prerequisite unless its
specific contract requires that evidence. Managed Settings, Rules, Storage, libraries, Automation
and notifications use checked publication against current Active. Unknown submissions reconcile the
exact request audit and read current Active separately. Reconciliation does not automatically
republish, rebase a stale candidate or equate historical success with current configuration.

Automation's statistics calendar reads `timezone` from the current API runtime binding.
Individual Cron definitions keep their own timezone. Legacy `locale` can round-trip in full
managed documents, but the Settings projection and focused edits exclude it.
The only managed path setting is the operation history file; the database locator stays
bootstrap-owned. Removed cache, log and export paths are rejected on document and package import;
reading a published revision does not rewrite it or its pins.

### Cursor-authentication key

The configuration repository creates one deployment-internal `storage_browser_cursor` key with
create-if-absent behavior during store initialization. If the row is missing on a later
initialization, it generates a replacement. API processes read the persisted value. It is not
business configuration, not part of Active and never exported or shown to operators. Live-list
cursors use it to authenticate continuation context across API processes and restarts.

**TARGET** Refuse a missing or damaged key in an existing store with an explicit service error.
Do not silently generate a replacement. The cursor codec rejects an empty supplied key. Replacing
a non-empty key invalidates cursors signed with the previous value.

## Processing pipeline

The Parser derives local evidence from path, filename, directories and extension. It does not query
metadata providers, classify, organize or mutate Storage. Resolution, source, codec, audio and HDR
labels are filename/path tags, not verified stream facts. MediaFlow does not use FFprobe or depend
on FFmpeg.

Recognition rules determine only `RecognitionType`. A separate `RecognitionTypePolicy` maps that
identity to Metadata, Naming, Classification and Organize policies. Reusing policies from another
type does not change recognition identity. For example, type C still yields C when it uses type A's
Naming and Classification policies.

Metadata business logic depends on the provider-neutral `MetadataProvider` interface. TMDB is the
initial adapter. Provider DTOs are converted to internal `MediaCandidate` and `MediaIdentity`
models. Provider calls support bounded timeouts, rate-limit handling, configured retry and cache
rules, language, region and optional proxy. Credentials and raw provider exceptions do not enter
public evidence or logs.

The parser keeps short numeric filename stems (optionally with an explicit version label) and
dot-delimited episode numbers after filename release tags (for example
`父母爱情.H265.1080P.未删减版.01.mkv`) separate from explicit episode markers.
An exact `115___<digits>` stem supplies no work title or year; its tail follows the short
numeric stem rules and an eligible directory can supply the work title and year.
A version label describes the name, not a measured bitrate. Independent season directories keep
their existing meaning. A season suffix on a work directory is tentative until its stripped title
matches the confirmed series or an alias. Tentative numbers do not establish a work, a media type,
or the provider's season size.
After existing search, tagged ID or operator selection confirms a TMDB series, verify the
episode in its explicit season or, if no season is given, in the sole listed regular season
using its actual number. Multiple regular seasons need a season hint; an unmarked special
is not inferred. Conflicting season evidence identifies its sources without adopting a number.
NFO's explicit episode takes precedence over a bare number, with any discrepancy recorded.
A complete explicit episode range must verify every requested episode.
For the tagged-folder episode/season-total pair, both file and folder titles must match the TMDB
work and the provider's episode lists must identify one season with that total and episode.
A title-only file requires one listed season with one listed episode; when both media types
are eligible, a same-ID title match in both catalogs requires an operator choice.
Once the work is confirmed, an unresolved tentative number, incomplete multi-episode file or
related season lookup failure retains the work without producing an executable plan.
Ordinary explicit single-episode mismatches retain the existing metadata correction.
Naming refuses to render absent season/episode numbers required by the active templates.
Only directories below the pinned ResourceLibrary root supply folder titles; a deliberately
tagged root can still supply its explicit TMDB ID. Narrowing an Automation scan does not change
that boundary. If a source lacks a usable work title and has no applicable TMDB reference,
organizing opens metadata correction without a title search.

An explicitly selected javinfo Provider view can pin a single catalog for exact movie numbers
(`V2-RULES-014`): FANZA via existing `javinfo`, or JavBus, JavDB and Javarch via
`javinfo-javbus`, `javinfo-javdb` and `javinfo-javarch`. `javinfo-multi` requests the applicable
set with one lookup: FANZA, JavBus and JavDB for ordinary numbers; JavDB and Javarch for FC2.
The views share account request limits and credit cooldown; cached results are isolated by
Provider identity. Identification extracts one unique catalog number from local filename evidence
or accepts one edited number for correction. The adapter checks the echoed source against the
requested set and verifies the exact catalog number. The Provider reference stays pinned; the
actual catalog is separate preview and diagnostic evidence. Asset and stream URLs are not
published. A missing number or non-exact result stays in metadata correction. Only the recognized
item's Provider needs live credentials; unrelated policies stay locally valid. Existing naming,
classification, RecognitionType, plan and confirmation contracts still apply.

`libredmm` and `libredmm-javinfo` are opt-in exact-number Provider views
(`V2-RULES-015`). They share one bounded cache and lookup session per process, using
`GET /api/v1/movies/{id}` on the deployment-owned `LIBREDMM_BASE_URL` HTTPS origin
(public site by default), without redirecting or sending the javinfo key to it.
HTTP 202 is polled within the policy delay and request limits; unresolved requests remain
distinct from misses. An exact v1 work list enters existing metadata choice/reanalysis with
the chosen work ID. The ordered composite reserves a request for javinfo multi-catalog only
when allowed by budget, and uses it only after an explicit v1 movie-not-found response.
The policy reference and the matched source remain separate facts.

Organizing metadata keeps the complete parsed query. Clearly separated Chinese and English titles
(including a leading `[中文标题]` followed by an English title)
also participate as title alternatives, with only the best comparison contributing title points.
Internal punctuation and sequel numbers stay within each title. Parsed title evidence uses the
same variants and normalization, earning its bounded contribution once only when it exactly
supports a title or alias of the candidate.
If the complete query has no candidate eligible for review, the same search may try those two
titles within the existing request budget, reserving identity and required season lookups.
Results are deduplicated by media type and provider ID before the shared scoring and review gates.
For an English-only automatic query with no candidate eligible for review, TMDB can also
search one page in English without relaxing the year condition. The merged candidates retain
English title evidence for scoring; details and seasons still use the configured language.
The parser recognizes complete bracketed release annotations before determining the title
boundary. It preserves their technical tags, including compact codec/channel labels, and does
not strip arbitrary bracketed title text as a release note. An explicit two-work movie title
marked `Title + Title 2in1` goes to metadata correction instead of automatic title search.

Bounded same-directory NFO reads are read-only. XML DTD/ENTITY input and oversized documents are
rejected. Movie/show/season/episode and external-ID evidence can supplement filename evidence. NFO
cannot create a verified provider identity by itself. For episode NFO, `showtitle` supplies the
series query when nonempty. Otherwise the filename or directory supplies the series name. The
configured provider verifies the work and requested episodes.

With an Auto MetadataPolicy, a parsed season or episode selects TV lookup; otherwise lookup is
normally for a movie. An immediate work folder (or one above the immediate season folder) can
supply the title for a weak filename. Short numeric/quality labels are not work titles, and a
leading zero-padded sort label before a Chinese title with a year can be removed for that query.
Full numeric work titles are retained. Generic folders and the library root cannot supply work
titles; a conflicting folder is not an alias for a reliable filename.

With TMDB and Auto, check both catalogs under one request budget when the title came only
from the folder without season/episode/NFO evidence, or when a titled filename supplies a
tentative number without an explicit episode or NFO. A plausible competing work requires a
candidate choice before checking episodes. Folder-title matches still require a matching year.
For a titled filename without a year, only a unique exact TV work with compatible details can
earn the existing season-verification points toward the automatic threshold. A provider failure
is not evidence against a type.
A work-only TV match from the folder stays unready until verified season and episode evidence is
available. Existing explicit query types, user choices and tagged ID paths take precedence.
For explicit episode markers outside the tentative-number path, the provider
verifies them in the parsed season (including season 0), or season 1 if none was parsed. Naming
uses the verified identity's season, without changing the parser evidence. Metadata correction
starts from the lookup type that produced the finding.

Outside the existing later-season path, automatic TV search without a parsed year lets a single
exact-title leader earn season/episode points before applying the automatic threshold. Other
low-scoring results do not block verification if the leader clears the configured score gap;
multiple exact-title works or close scores still require operator confirmation. The Provider must
confirm the season and every requested episode within the existing request budget. Manual
correction and the Files execution confirmation are unchanged.

## Storage abstraction

The domain Storage port covers List, Stat, Exists, Read, Write, CreateDirectory, Move, Copy, Delete,
HardLink and SoftLink. Adapters advertise capabilities. Unsupported operations return bounded
errors. There is no silent link-to-copy or link-to-move fallback. Local, SMB, OpenList and S3-compatible
adapters confine roots and normalize provider errors. Credentials and secrets are redacted. Adapter
retry, timeout and streaming rules remain infrastructure concerns.

SMB reuses a bounded worker pool across adapters and keeps each adapter's configured concurrency
limit. A timed-out call retains its worker and permit until I/O and any late stream cleanup finish.
Timeout is not cancellation and does not disconnect other requests from a shared session. Requests
explicitly select their configured SMB account on a shared host. A timed-out mutation has an
unverified outcome and is not retried.

`Storage.rootPath` belongs to the adapter. ResourceLibrary storage roots and MediaLibrary roots are
logical paths relative to their configured Storage. Organize plans preserve Storage IDs and logical
paths, not host mount prefixes. Local roots are paths inside the execution environment and require
explicit deployment mounts and permissions. Arbitrary host paths, host root, Docker socket and
unconfined filesystem access are unsupported.

Mutation authority is separate from capability metadata. Overwrite and deletion require explicit
policy and authority. No adapter may silently change the requested operation. Same-Storage native
moves require the advertised operation. Local Move without overwrite uses an atomic no-replace
rename and fails without a fallback if it is unsupported. A refused Move never claims the competing
destination as an effect to roll back. Cross-Storage Move follows the explicit copy, destination
verification and source-delete stages. A failed verification preserves the source. A known partial
or unknown effect remains recorded for investigation and cannot be replayed without proof.

Local streaming writes publish a complete file from a private stage on the destination filesystem.
New files request mode `0644`; the filesystem applies umask or inherited POSIX default ACLs.
Explicit streaming overwrites still request `0600`. Native Copy, Move and HardLink retain their
source metadata semantics. No operation retroactively changes existing media permissions.

The shared Web Storage browser and directory picker are bounded read-only operations. Card reads
share an eight-second deadline; a slow request may reveal progress after 500 ms. A read never runs a
write diagnostic. Storage diagnostics are explicit permission-checked commands bound to the Storage
ID and exact Active. They record bounded diagnostic evidence without publishing configuration,
starting media work or mutating Storage. Publication does not require Storage diagnostics.

OpenList full listings and metadata lookups walk at most 100 pages per directory. An incomplete
walk fails instead of returning partial entries or establishing absence. Single-page browsing
remains independent. An HTTP 200 / business 500 response with the explicit directory-resolution
not-found error on the first list page means the directory is absent; other 500 responses remain
errors. The [OpenList v4 list path](https://github.com/OpenListTeam/OpenList/blob/v4.2.10/internal/op/fs.go#L51-L63)
distinguishes resolving the directory from reading its contents. The
[OpenList v4 response](https://github.com/OpenListTeam/OpenList/blob/v4.2.10/server/handles/fsread.go)
uses [offset-bearing Go timestamps](https://pkg.go.dev/time#Time.MarshalJSON); modification times
normalize to UTC, and missing offsets are invalid. Content reads use the explicit content endpoint
and streaming path. OpenList sends its token only to the configured origin (scheme, host and port),
including when following redirects. Only the explicit OpenList file-conflict format overrides
a business 403. Native Move/Rename retains source and conflict checks,
provider response handling and outcome verification. A timed-out native operation is recorded as
unverified and ends that file before a subsequent path operation. A sibling with disjoint paths may
continue only after the original attempt has durably settled and all checks pass.

## Libraries and live browsing

A ResourceLibrary binds a Storage and root, scan/discovery policies, include/exclude rules, stability
requirements and recognition rules. A MediaLibrary binds a destination Storage and root. Recognition
configuration chooses the MediaLibrary; Classification contributes a safe relative path. The final
target combines MediaLibrary root, classification path, naming directory and naming filename.
Under `V2-RULES-016`, a grouped classification rule adds one bounded prefix from the
resolved movie catalog ID after its optional base. The same resolver drives automatic
classification and exact manual-choice paths. An independent movie naming flag can omit
the naming directory without changing filename rendering or TV templates.

ResourceLibrary Files and MediaLibrary use the shared live Storage browser under the current Active.
Each page binds library kind and ID, relative directory, Active and a bounded cursor. The API preserves
exact names, Unicode and boundary whitespace, confines path traversal, applies adapter symlink rules
and reports unknown totals honestly. It does not list unrequested directories to calculate totals.
Page continuation is not a stable snapshot when live Storage changes. A cursor from another library,
configuration, directory or kind is invalid. Browsing creates no FileIndex catalog, task, observation,
result, provider lookup, hash or media mutation. There is no indexed fallback. The current FileIndex
contract is `V2-FILES-005/006` in [V2 Requirements](v2-requirements.md).

Discovery is separate from browsing. Explicit Files selection admits one bounded durable preparation
under a pinned configuration. The resident Worker checks selected files and directories, applies
real stability intervals and bounds, records exact source evidence, plans and links a complete
zero-mutation summary. Paths alone do not become source authority. First stat, old modification time
or an unobserved interval does not establish stable size. Unsupported entries and incomplete scopes
are reported and cannot silently become an executable prefix. Cancellation is cooperative at safe
boundaries. If safe continuation cannot be proved, the work is fenced and a deliberate new Files
submission is required.

Ordinary file create, rename, copy, move, delete and text operations are retired. Fresh stores omit
`files_transfers`; a runtime reopen does not delete retired file-operation data. Results and live
browsing remain separate. MediaLibrary is not a manual organize source.

## Durable Tasks, Results and recovery

Long-running work uses a durable Task, TaskItems and Results. Current Task flow states are pending,
running, completed, failed and cancelled. Process stages and reasons distinguish scanning/discovery,
parsing, recognition, metadata, planning, waiting and organizing. Cooperative cancellation does not
interrupt an in-flight provider or Storage call or undo a recorded effect.

The runtime repository is the connection and lock owner and exposes a stable facade over composed
repositories for queueing, records, recovery, checkpoints, discovery, execution, and the other
runtime stores. Typed facade bindings are generated from the public collaborator methods with
`python scripts/generate_sqlite_runtime_facade.py`; a test detects drift. Collaborators use the
same connection and lock. Transaction-owning methods call
locked helpers on sibling repositories without opening another transaction. Discovery plan rows
and their run link commit together. A claim release commits queue state, affected Tasks and items,
and their applicable discovery or execution projections before notifying terminal observers.

Task flow and individual file, attachment and operation outcomes are separate. Completed flow does
not prove successful effects. Verified file effects do not override a failed flow. Each item's
checkpoint retains stage, source and plan context, pin, known effects, certainty, failure category
and next action. Logs supplement durable Task/Result evidence; they do not replace it.
If the organizing Result write fails after the executor returns, the still-owning Worker may
settle the exact attempt without a formal Result. The fenced item retains the planned target,
known primary effects and a bounded publication diagnostic. An unproved effect stays unknown.
This record is read-only and cannot authorize replay after a restart.

The Worker claims work with a lease and fencing token. A stale owner cannot settle a newer claim.
Workers revalidate the reviewed source and scope before mutation. Successful siblings remain
terminal. Partial or uncertain effects are investigation-only unless the backend proves a specific
safe action. Unknown writes are reconciled against original durable evidence; no ambiguous result
triggers automatic replay. Pause/resume-from-pause and independent `tasks retry-failed` are retired.

Task Center projections use authorized, bounded, deterministic reads. Query conditions, totals,
statistics and cursors share a consistent authorized population. The browser does not merge
independently paged scopes or calculate totals from its loaded page. Task admission, discovery,
analysis, execution, result and recovery links come from durable lineage, not labels or timestamps.
The same Task owns typed Recognition, Metadata, Classification and conflict recovery. Saving a
decision does not execute. Analysis does not authorize mutation. A continuation requires a fresh
exact summary, selected subset and separately checked authority while preserving original pins and
item history. Cross-Task bulk mutation and arbitrary historical reprocessing are not available.

Automation execution counts its original admitted Task once. Preparation, analysis, discovery and
rejected admissions are not executions. Task-flow outcome and file results remain independent.
[Task Center specification](task-center-page-spec.md) describes the Web projection and operator
journey.

## Manual organize

New file-selection organizing begins from ResourceLibrary Files. The browser submits the exact
ResourceLibrary and selected relative paths. The backend admits durable discovery under Active and
returns the request identity. A lost admission response is checked using that original identity.
The request is never replayed while its outcome is unknown.

The Worker performs bounded discovery, stability observation and complete production analysis on
the admitted Task. Files applies the pinned primary-file limit after completing the current
parent's pages and attachment association. Stable, unowned primaries fill the batch; reaching
the limit can leave unopened directories, not an incomplete read of an admitted parent. A
read or traversal failure is separate and cannot authorize that prefix. The item analyzer builds
plan and review evidence. The preview service owns the batch and plan versions. Findings,
attachments, conflicts, capabilities, destinations and incomplete scope remain per-item evidence. Analysis and persisted decisions perform zero media
mutations. The operator reviews the exact fixed summary, selects eligible items and confirms the
permitted effects. At confirmation the backend binds principal, plan, configuration, items and effect
scope, consumes single-use authority and atomically admits execution. The Worker revalidates the
reviewed source and plan under its claim fence. `OrganizerExecutor` is the only Storage mutator.

Task details report `operator_workflow` for manual organizing with a Task scheduling record,
including after settlement. `synchronous_manual_organize` identifies unscheduled legacy records,
which do not support cooperative cancellation.

Four-type Task recovery composes decision, analysis, exact summary and explicit continuation within
the existing Task lineage. It retains each original item, pin, attempt and result. A successful
sibling is never repeated. Unknown effects require evidence and investigation, not replay.
Automatic batch continuation is read from the exact saved item and its original scheduling row:
a pending saved decision in an active automatic pass keeps a next analysis pass owed; a started
item publishes its own analysis stage. A refused or lost POST does not establish either fact.
The current Files journey is in [Product Experience](product-experience.md#manual-organize).
The standalone Preview product is retired. Shared organizing analysis, fixed plans and zero-mutation
checks remain; internal `manual_previews` names do not identify a separate product or execution
queue (`V2-OPS-013`).

## Recognition configuration and Rules

Managed recognition configuration owns a stable recognition identity, ordered match groups, four
policy references and destination MediaLibrary. Rules inventories read exact Active and use bounded
raw-ID cursors. A family editor or test binds the selected object, candidate and applicable
references to the same observed revision. Search, browsing and tests do not create Drafts, call a
provider unless the explicit test requires it, or mutate Storage.

Policy edit links use the same published ID rule as the Rules API. The Web entry
route reads the URL-decoded ID without trimming it or treating it as an asset.

Object-scoped tests validate and analyze the selected candidate and necessary references. The
complete-flow test separately checks the exact Active graph and safe target composition without
constructing Storage adapters or probing the destination. Neither analysis nor Save grants execution
authority. Save validates the complete successor and publishes atomically through managed
configuration. Permission, audit, concurrency and exact submission receipt remain backend-owned.
Unknown publication is reconciled by the original request evidence. Removing or disabling an object
requires current reference/impact evidence. Existing Task pins remain unchanged after publication.

The shared feedback policy and its reusable UI mechanisms are described in
[Shared workspace feedback](#shared-workspace-feedback). Current stable rule IDs are
`V2-CONFIG-005` and `V2-RULES-010–012`.

## Automation and unattended execution

Automation definitions store supported organization scope, policies, schedule and enablement under
managed Active. Create/Edit/Copy share the existing checked forms. Copy creates a new disabled
candidate. Create-time enablement requires explicit choice and the applicable unattended-execution
permission. Enable/disable, edit and removal use focused publication against the exact Active and
current references. Publication records intent and does not itself start a Task.

The Scheduler admits due definitions using the published schedule, current authorization and
immutable snapshot. Run once is an explicit independent admission and does not alter the schedule.
Both paths use the resident Worker, shared discovery/analysis, production planning and Organizer
execution. Files, Run once and due runs pin the same system setting for the maximum primary files
per run. Under V2-AUTO-011, the Worker walks source directory pages only until enough stable
sources pass the live version check and atomic ownership/history admission. It completes only
selected parents and reuses their in-run listings for NFO and attachments, never as a replacement
for live pre-mutation checks. Failed listing completion blocks those items; an unreadable root or
failed candidate traversal blocks the run before effects. Quota stop is distinct from failure or
scope exhaustion. Files uses its own selection, traversal and explicit confirmation of its plan.
Files and Automation share the same queue capacity authority. A due occurrence or Run once
counts once as an original execution; preparation and rejected admission do not count. Schedule
removal or disable withdraws future intent without rewriting admitted work. Unchanged schedules keep
their existing authorization across unrelated publication.

The Web binds each submission to its principal, request identity, source/copy and exact observed
Active. Unknown Create/Edit/Copy/Remove/Run once results use exact durable command evidence. Current
inventory is read separately; historical publication alone does not prove current values or replay
a command. Automation records share the original-admission population with metrics; the records
read computes the latest-Result item count only for the requested page. The definition inventory
does not read per-definition run results. Files and Task Center recovery keep their own permissions
and work lineage.

## Explore and provider interface

Explore is a read-only Web workspace backed by same-origin authenticated browse, search, options and
detail endpoints. `ExploreService` depends on a provider-neutral browse port, implemented by the
TMDB adapter. Organizing metadata remains behind its separate `MetadataProvider` interface. Provider
DTOs do not cross into Web/domain models. Explore does not inspect local media, admit Tasks, publish
Active or grant organizing authority.

Browse and search have bounded page sizes and validated filters. Provider timeouts, rate limits,
missing work, malformed responses and unavailable configuration remain distinct. Server and browser
caches are bounded, expire and retain exact query/principal context. A failed continuation keeps the
visible successful range and allows a read-only retry. Changing filters isolates late responses.
Images use fixed allowlisted same-origin-derived TMDB image paths and configured CSP; the Web does
not proxy arbitrary URLs or send API credentials to image hosts. The retired Dashboard has no route,
API, command or compatibility aggregator. Current Explore requirements are `V2-EXPLORE-001–011`
and `V2-EXPLORE-012–015`.

## Notifications and operational logging

Webhook definitions are managed configuration. Publication checks the exact Active, references,
permissions and candidate, commits the successor and audit atomically, and never resolves the
signing secret or contacts the receiver. A test is an explicit single bounded request and does not
create an Outbox delivery.

The Notification Worker delivers durable Outbox entries using leases, bounded retry for transport
failures and HTTP 429/5xx, and dead-letter state for other failures. It adopts the valid Active
`notifications.pollSeconds` at loop boundaries without restarting or claiming work on configuration
rechecks. It checks the current usable receiver configuration while retaining the delivery's
original binding. Each result is written only
by the current delivery claim. Late outcomes cannot overwrite recovered state or a later claim.
Definition removal does not delete historical deliveries or erase previously sent requests.
Readback and recovery are read-only until an explicitly authorized action. Webhook secrets,
signatures, delivery bodies and raw exceptions are excluded from public evidence and logs.

Operational logs are bounded and redacted, with TRACE/DEBUG/INFO/WARN/ERROR levels. Security and
configuration audits are separate durable projections. Never log passwords, API keys, tokens,
authorization headers, cookies or secret values.

Routine successful Web session reads for Operations polling do not write security audit rows.
Issued API token requests, failed Operations reads and writes still produce bounded audit evidence.
If best-effort outcome recording fails after dispatch, the API logs a fixed error with the HTTP
status, without request data, exception text or any change to the original response.
The API resident periodically applies the published operational-log retention age and count caps
off the request path, even when new operational logging is disabled. Cleanup requires a valid
Active policy that is still current at deletion. It does not delete security or configuration
audits, Tasks, or Results.

On the same background cadence, the API removes up to 500 `security_audit` rows older than
90 days per transaction, oldest first. This fixed UTC age limit is independent of Active
configuration and operational-log retention. A failed batch rolls back and is retried on a
later pass without exposing the underlying exception. Other audit stores, Tasks and Results
are outside this policy.

## Shared workspace feedback

Rules, Storage, Notifications, Automation and Task Center reuse shared Web feedback timing and
presentation components. The shared mechanism owns feedback timers and animations. A fast first
read skips transient progress. A slow request may reveal the shared line after 200 ms without
resizing the content slot. Background reads preserve usable content. Tabs keep the old content until
the destination read settles. Card reads use the shared deadline; submitted commands lock and send
immediately, and feedback does not delay the real request or confirmed result. Reduced motion,
focus, current route and identity guards remain effective. Feature code owns business state, queries,
permissions and recovery, not duplicate timers.

Lists append bounded server-cursor pages and deduplicate on their exact durable identity. A failed
continuation keeps loaded rows and retries the same read. Context changes isolate old responses.
Only an exact matching first readback can show a row confirmation. The detailed shared timing and
UI modules are linked from [V2-UX-004](v2-requirements.md).

## Architecture safety contracts

- Scanner, Parser, Recognition, Metadata lookup, Naming, Classification, analysis and planning do
  not mutate Storage. DryRun performs the complete applicable analysis with zero media effects.
- Only `OrganizerExecutor` invokes mutating Storage operations. Capability declarations do not
  authorize mutation. No silent overwrite, source deletion or link fallback is permitted.
- Preserve exact library kind, root confinement, paths, Storage identity and immutable configuration
  pins across admission, execution and recovery.
- RBAC and backend authority govern every mutation. Explicit intent, bounded scope, audit,
  redaction, concurrency fencing and atomic publication remain mandatory.
- Task-flow state, file outcomes and effect certainty remain separate. Completed and uncertain
  effects are not automatically replayed. Batch siblings retain independent status and recovery.
- Tokens, claims, revisions, grants and checkpoints are server authority and are not ordinary
  operator actions. Public evidence excludes credentials, secrets and raw adapter/provider errors.
- Do not use FFprobe or add FFmpeg/FFprobe dependencies.

These obligations are detailed in [V2 Requirements](v2-requirements.md). The architecture references
the following stable IDs:

| Area | Requirement IDs |
|---|---|
| Organizing and Tasks | `REQ-TASK-004`, `V2-OPS-007`, `V2-OPS-009–012`, `V2-OPS-013`, `V2-OPS-014–017`, `V2-OPS-018/019`, `V2-OPS-020–022` |
| Files and retirement | `V2-FILES-005/006`, `V2-FILES-007`, `V2-RETIRE-001–010` |
| Rules and configuration | `V2-CONFIG-005`, `V2-RULES-010–012` |
| Automation and Task flow | `V2-AUTO-001–009`, `V2-AUTO-006`, `V2-AUTO-010/011`, `V2-AUTO-012`, `V2-AUTO-013–015`, `V2-AUTO-016`, `V2-TASK-001–006`, `V2-TASK-007`, `V2-TASK-008–010`, `V2-TASK-011`, `V2-TASK-012–014` |
| Explore and Web experience | `V2-EXPLORE-001–011`, `V2-EXPLORE-012–015`, `V2-UX-004`, `V2-UX-005–012`, `V2-UX-013`, `V2-UX-014/015` |
