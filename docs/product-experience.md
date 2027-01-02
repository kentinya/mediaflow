# MediaFlow Product Experience

This document describes current operator journeys and completion semantics. Stable scope and IDs
live in [Requirements](requirements.md) and [V2 Requirements](v2-requirements.md). Technical
contracts live in [Architecture](architecture.md). Page-specific field details remain in
[Configuration](configuration.md), the [Files specification](file-page-visual-spec.md), the
[MediaLibrary specification](media-library-page-visual-spec.md) and the
[Task Center specification](task-center-page-spec.md).

## Entry and appearance

<a id="current--form-discard-confirmation"></a>

A connected operator opens the Web root `/` and reaches Explore. Supported deep links restore the
intended page after sign-in. ResourceLibrary Files, MediaLibrary, Rules, Storage, System Settings,
Automation, Task Center and Notifications retain distinct navigation identities. Retired routes use
the normal not-found or authentication boundary. The public business API uses `/api/*`.

A fresh supported database can start without media configuration. Production API startup publishes
the default empty-business Active once. The first administrator uses a short-lived host-issued code.
A broken previously published Active follows authorized recovery instead of silently installing
defaults. See [first-time setup](#configuration-and-first-time-setup).

System Settings provides the two themes, four built-in scenes and one browser-local image. A saved
appearance is scoped to this browser profile and origin, applies immediately, survives refresh,
reopening and sign-out, and can be reset to defaults. Older image reads cannot replace a newer
choice. Appearance does not change business configuration. These journey boundaries use
`V2-RETIRE-001`, `V2-UX-004`, `V2-UX-005`, `V2-UX-013` and `V2-UX-014`.

## Shared feedback and list refresh

Fast reads open or update content without a transient loading flash. A first read that remains
pending can show the shared line after 200 ms. Existing valid rows remain visible during background
reads. A pending tab keeps its current content until the target read settles. Page geometry stays
stable while progress appears or exits.

Workspace lists append bounded server-cursor batches near the end of the list. A failed continuation
retains previously loaded rows and retries the same batch. A stale cursor rebuilds the requested
range from the beginning. Changing library, path, query, account or task isolates late responses.
Shared feedback mechanisms own timers and animation; each workspace retains its own query,
permissions and recovery actions.

A checked write locks and sends on the explicit submit. Visual progress never delays the request,
confirmed outcome or necessary readback. Unknown writes are checked through their original request
identity. A failed read is retried as a read. Reduced-motion preferences keep all content and
actions usable.

## Identity and authentication

A single Web administrator signs in with the database-backed account. The server manages sessions
and sets an HttpOnly cookie. Refresh keeps an authorized route. An expired session returns to sign-in
and can continue to the allowed original page. A definite authentication rejection asks the
operator to sign in; a permission refusal remains associated with the authenticated account.

An administrator may issue read-only or administrator API tokens with a name and expiry. The token
is shown once and can be revoked from System Settings. Script tokens remain subject to each route's
normal backend permissions. An explicit invalid Bearer is not replaced by the browser session.
Expiry, revocation or permission changes affect later requests. Durably admitted work retains its
original actor, scope and pin, while a separately required confirmation, continuation or cancellation
checks current authority.

## Configuration and first-time setup

The configuration journey is to inspect actual published values, make one deliberate change and
confirm the resulting Active. Settings shows runtime settings, general settings, API tokens and
configuration tools. The configuration JSON represents current published values. Full JSON import
replaces the document; portable packages keep their receiving-deployment applicability checks.
Business forms use focused, typed publication.

The backend validates references, structure and safe paths locally against the exact Active
baseline, then commits the successor and audit atomically. Save does not resolve deployment
credentials, test external connections, call a Provider or deliver a Webhook. Explicit diagnostics
and actual work retain their own permissions and readiness checks. A successful publication does
not start media work.

A rejected publication preserves prior Active and correctable input. A stale whole-document import
reads actual Active and requires explicit confirmation against that version. A lost response reads
the original request evidence and current Active separately. Reopening, reconnecting or refreshing
never resubmits a write. Business configuration has no ordinary Draft workflow. A supported
previous-version database is kept for its creating version; this version starts with a new empty
data directory. See [Configuration](configuration.md).

## Storage management

Storage Management lists configured Storage objects. Add, Edit and Copy preserve provider-specific
fields and immutable edit identity. Copy is disabled until explicitly enabled. A focused Save uses
local validation and the exact Active baseline. Storage diagnostics are explicit read-only checks;
Save does not imply that credentials or a remote connection were tested. Removing a referenced
Storage is blocked with the actual impact. Removing configuration never deletes files.

A slow card read stays within the same card. A definite failure or timeout has its own state and
can be reopened from the original row. An unknown write is reconciled through the original request
receipt. Only a matching durable receipt proves its result. A current inventory read is separate and
cannot substitute for that receipt. A failed post-save read is recoverable with a read-only retry.

System runtime settings show published values and actual resident adoption separately. Saving
capacity or poll settings does not prove that every Worker or Scheduler adopted them. An explicit
new Task that exceeds organizing capacity is refused with its real queue state and safe next action.

## Recognition and Rules

Rules owns recognition configurations and their ordered match groups, four policy references and
target MediaLibrary. A recognition rule chooses only a RecognitionType. Reusing another type's
Naming, Classification or Organize policies leaves the recognition identity unchanged. For example,
RecognitionType C using policy A still produces C.

The operator opens the five-tab Rules workspace, reads the current Active inventory, and adds,
edits, copies, enables, disables or removes a recognition configuration using its checked card.
Search and analysis create no Draft, work or mutation authority. A save validates the whole
candidate locally and publishes one exact successor. Disabled or missing references, invalid
conditions, unsafe paths, stale baselines and impact failures preserve prior Active and explain the
next action. Unknown publication is reconciled against its exact request before a new explicit
submission.

Object tests bind their candidate and necessary references to the observed Active and remain
zero-mutation. For LibreDMM, enter a complete number in Query Media to verify the configured
v1 station. With the javinfo backup preset, the separate connectivity test verifies only its
backup key; an explicit query may use the paid backup after a confirmed miss. Saving does not query.
The MetadataPolicy editor hides language and region for LibreDMM alone. With javinfo backup,
it shows only the language preference for backup titles. Switching providers keeps entered values.
A classification rule offers Fixed directory or Archive by catalog number. The latter
matches movie identities with a valid catalog number, optionally restricted by additional
conditions, and groups files by prefix under the optional base directory. Existing grouping
rules open in this mode without changing their conditions, priority or enabled state.
The editor shows local directory examples; the single-rule test accepts a sample number
to show the exact relative path without a catalog request. Turn off the per-movie
directory in the Naming Policy if the files should sit directly in that group.
The Naming Policy editor shows templates for its selected application mode.
Turning off the per-movie directory hides its template. Hidden templates keep
their values and remain available for correction if validation finds an error.
The separate complete-flow check evaluates the exact published graph, recognition
competition and safe destination composition without probing destination Storage. A passing check
does not establish destination reachability or grant execution authority. See
[Configuration](configuration.md#native-v2-organizing-rules-management).

## Explore

Explore reads TMDB movie and television browse, search, options and detail through the provider
interface. The page identifies the source and any fallback text. Filters use the supported type,
genre, language, year, rating and sort meanings. Search is an explicit separate mode. Changing
conditions starts a new result context and isolates late responses.

The grid appends and can revisit bounded result pages while keeping the reader's location. A failed
batch retains successful results and retries that batch. Empty results, missing details, Provider
configuration, authentication, rate limits, timeouts and malformed responses remain distinguishable.
Public images use the approved source paths and CSP; credentials remain server-side. Detail opens
above the current grid and closing, Escape or browser Back restores conditions, loaded range,
scroll and focus. Explore reads no media Storage, creates no Task, publishes no Active and grants no
organizing authority. See the [Explore requirements](v2-experience-requirements.md#experience-and-interface).
The default homepage and no-page-title presentation are covered by `V2-EXPLORE-001` and
`V2-EXPLORE-012`.

## Files and MediaLibrary

ResourceLibrary Files and MediaLibrary show live Storage entries under the actual Active library
kind, ID and root. Browsing directories, refreshing and continuing a bounded page do not create a
file catalog, Task, observation, Result, Provider lookup, hash or media mutation. Names, Unicode,
spaces and valid relative paths remain exact. A page cursor is bound to its library kind, identity,
Active configuration and directory. Live changes can invalidate a continuation; an invalid cursor
or failed read offers a scoped read recovery. Listing never falls back to a FileIndex.

ResourceLibrary Files is the only new manual-organizing entry. MediaLibrary is a destination and
browsing surface. Its rows never offer Organize. Ordinary folder/text maintenance, rename, copy,
move, delete and text editing are retired from both pages. Existing transfer and organizing Tasks
remain readable from their owning journey.

Library configuration uses the selected Files page to add or edit a ResourceLibrary. A Save keeps
the same configuration authority, preserves fields and validates the exact candidate. Removing a
library with current references is blocked. Configuration changes do not move, delete or migrate
physical files. MediaLibrary configuration follows the same reference-safe publication semantics.
The live-browsing and direct-maintenance boundaries are `V2-FILES-005` and `V2-FILES-007`.

## Manual organize

### Entry and preparation

The operator selects live files or bounded folders from ResourceLibrary Files and chooses Batch
Organize. One admission creates durable preparation under the current Active pin before business
readiness is known. The original request identity is retained. If the admission reply is lost, the
page checks that exact request and does not submit it again. A definite backend refusal says whether
work was created and preserves the original selection when it can be corrected.

The preparation card stays above the original Files directory. It shows the real scope, checking,
stability and analysis state, bounded exclusions and read failures. Discovery is read-only and
uses the admitted Task's pinned configuration. The Worker checks exact sources, required real
stability intervals, configured depth and item bounds, recognition, metadata, attachments, target
paths, capabilities and conflicts. System Settings sets the number of main files in one organizing
pass (default 100, range 1–100). The Worker completes the current directory listing and checks
attachments before counting stable, unowned primary files. Once the batch fills it does not open
further directories. The review covers only this batch and does not claim unvisited scope was
checked. A read or traversal failure before that boundary is not a filled batch and does not
produce a confirmable plan.

Healthy empty, refused scope, unavailable Worker, cancelled preparation, incomplete traversal and
analysis failure remain distinct. Closing the card does not cancel admitted work. Eligible
Task Center continuation reopens the exact preparation in place.

### Review, confirmation and result

When an exact plan is ready, review each primary file and its attached evidence. A metadata or
classification decision saves only that legal decision and requests zero-mutation reanalysis. The
resulting exact summary must be reviewed before confirmation. Exact-number policies show the
matched catalog. If a file has neither a usable work title nor a TMDB reference, supply the title in
metadata correction; the ResourceLibrary root is not used as a search title.
When a weak filename borrows a work title from its folder, or a filename ends in a standalone
number after release tags, Auto can check both movie and TV results. Choose the work if both
types fit. Once the series is confirmed, a tentative episode number can use a season folder
or the series' only regular season, after checking the episode against the provider.
The review keeps the work and explains a missing number, conflicting
evidence or a failed provider lookup separately. Add the missing season/episode markers or a
matching NFO before reanalysis; a failed lookup does not require choosing the work again.
Alternate versions remain separate files and use the ordinary target-conflict workflow.
Ordinary and FC2 numbers can use the same LibreDMM or multi-catalog policy.
When LibreDMM returns several works for a number, choose the correct work and reanalyze.
When no exact number matches, enter one number in the existing metadata correction form and
reanalyze before checking the updated destination. A pending or failed station lookup is not
a miss and cannot authorize the javinfo backup.
For prefix grouping, review the resolved group (for example `JAV/ABC`) in the
target path. A missing valid movie number cannot authorize a guessed folder.
Previous/Next preserve each file's draft and inclusion state. A changed source or plan requires a fresh summary. Ready, unready,
unselected, refused and already-recorded items remain separate.

Batch confirmation binds the original summary, exact selected items, principal, configuration pin
and permitted overwrite or source-cleanup effects. The backend consumes single-use authority and
admits execution atomically. Unknown submission is reconciled against the original request before
another explicit confirmation. An admitted Task means work was accepted, not that files succeeded.
The Worker revalidates each source and `OrganizerExecutor` performs permitted mutations. Successful
siblings are never replayed. Known partial effects and uncertain outcomes remain visible with their
actual next action. Unknown effects do not offer Retry or force replay.

### Returning to the Task

A proved execution admission opens the exact returned Task in Task Center over the retained Files
or Task Center background. Task flow and per-file/attachment outcomes remain independent. A
completed flow can contain failed or uncertain file effects. The Task Center shows current stage,
progress, results and applicable recovery, with exact source/target and bounded evidence. It never
infers a Task link from a label or chooses the newest Task as a guess.

The ended Task keeps its results and audit but has no organizer restart entry. A failed file may be
selected again from current Files as deliberate new work under current configuration, normal
source ownership, conflict and destructive-action rules. Original history and effects remain.

## Task Center and task results

Task Center lists admitted organizing work. All and Attention use the authorized organizing
population. Attention groups current Recognition, Metadata, Classification and Conflict problems
under their original Task. Plain queued/running work is not a human blocker. A technical failure
without one of those four business decisions remains factual history and does not gain generic
retry controls.

Task flow has pending, running, completed, failed and cancelled states. Discovery stage, waiting
reason, file/attachment outcome and effect certainty are independent. A normally closed flow may
be completed despite file-level technical failures, partial work, unknown effects or absent formal
file Results. That does not claim file success. A Task orchestration or incomplete-scope failure can
fail the Task even if some files succeeded.

Open one Task to inspect its admitted scope, progress, item evidence, results and relevant audit or
logs. Bounded paging retains rows on continuation failure and retries the failed read. Task links
and lineage come from durable evidence. Four-type recovery remains within the same Task and keeps
its original pins, attempts and successful siblings. Saving a decision or reading a summary does
not execute. Exact selected confirmation is required for the next permitted effect. See the
[Task Center specification](task-center-page-spec.md). The organizing boundary retains
`REQ-TASK-004`, `V2-OPS-007`, `V2-OPS-013`, `V2-OPS-014`, `V2-OPS-018`, `V2-OPS-020`,
`V2-TASK-001`, `V2-TASK-007`, `V2-TASK-008` and `V2-TASK-012`.

Automation success rate includes only original due and Run once Tasks. Each Task counts once.
Completed is divided by completed plus failed. Cancelled and unfinished work are excluded. Files
manual organizing and ordinary file operations are outside this statistic. A missing or unavailable
cohort is not shown as a fabricated percentage. Automation rate semantics are `V2-AUTO-006` and
`V2-AUTO-012`.

## Automation

Automation manages saved automatic-organization definitions and read-only execution records. Create,
Edit and Copy use one form. New definitions default disabled. Copy creates a new disabled identity.
An explicit create-and-enable choice requires the current permission for unattended execution.
Schedule and fields publish together through checked configuration. Publishing does not start work.
The Scheduler checks due definitions and admits each occurrence once. Disabled definitions may still
be run through an explicit Run once command when current manual execution permission permits it;
Run once does not change the schedule and has no second initial confirmation.

The source scope, saved definition, request, principal and Active binding remain exact. Run once and
scheduled runs use the same per-run file limit as Files manual organizing. The confirmation card
shows the limit from its observed Active. A run processes up to the limit and leaves the remaining
files at the source. Files excluded by same-version failed or partial history, or owned by another
unfinished task, are recorded without using a slot. The Worker stops expanding discovery when the
batch fills and checks that batch before organizing; the rest of the source has not been scanned.
Recognition and planning share complete lists of the selected parents. If a selected parent cannot
be completed, its items stay at source. An unreadable root or a read failure during candidate
discovery stops the run before effects. Stability uses configured age/mtime and real elapsed
stable-size observations. Unstable files do not use a slot; a necessary wait/re-scan is bounded. Provider, Storage,
configuration, queue, capacity and permission refusals retain their actual stage and recovery.

A lost create, edit, copy, removal or Run once reply is checked against the exact original request.
A matching value or missing row alone does not prove what that request did. Read current Active
separately and never replay an unknown write. The task list omits latest results. Execution records
show only the definition and trigger, current Task flow result, actual start and end, and independent
item counts. Rows do not expand; file and recovery evidence remains in Task Center detail. Row
removal uses exact impact and permission evidence before confirmation. See the [Automation guide](configuration.md#automation-engine-settings-native-focused).
The forms and explicit Run once journey are `V2-AUTO-010`, `V2-AUTO-013` and `V2-AUTO-016`;
runtime settings adoption is `V2-TASK-011`.

## Notifications

The Webhook list and delivery records share the Notifications workspace. Administrators create, edit,
copy, enable, disable and delete definitions through checked publication. A copy is disabled. Save
validates local fields, references, permissions and exact Active without resolving the signing secret
or contacting the receiver. A lost publication response is checked against its own request receipt.
Current Active is displayed separately.

A row test is an explicit single signed request against the exact published definition. It does not
publish configuration or create an Outbox delivery. The result distinguishes request failure from
receiver acceptance that could not be confirmed.

The Notification Worker sends durable deliveries with leases and bounded retry for transport errors,
HTTP 429 and 5xx. Other HTTP 4xx enter dead-letter. Each result belongs to its current claim and
cannot overwrite a later recovery. Delivery detail is in the list. Manual recovery applies only to an
eligible dead letter or expired lease and retains the original delivery and receiver identity.
Unknown effects remain unknown; recovery does not promise that a receiver did not process an
attempt. Secrets, signatures, bodies and raw exceptions do not appear in public evidence.

## Deployment and offline recovery

The API, Worker, Scheduler and Notification Worker run as independently supervised roles. Process
health, database/schema readiness, runtime configuration and work readiness are distinct. A normal
fresh installation can wait for valid business configuration without claiming work is ready.

Offline backup and verification require the relevant services to be stopped. Restore uses an
explicit new empty destination and a maintenance lease. It preserves the original database and
backup. Start the API against the restored database, verify account, Active, live Files, Tasks,
results and audit, then enable background processing when pending and uncertain effects are
understood. Unsupported database versions are refused before writes and do not trigger automatic
migration or data clearing. See the [deployment guide](deployment.md) and
[offline restore procedure](release.md#offline-restore-procedure).

## Completion semantics

Every operator-facing capability has a truthful journey from goal and entry through visible state,
action, confirmed success, failure and recovery. On failure, tell the operator what stage failed,
what durable state is known, what effects may have occurred and the safe next action. A read failure
is not an empty result. A Task admission is not file success. An unknown mutation is never replayed
automatically. Preserve independent batch-item outcomes and do not repeat successful or uncertain
siblings. Internal revisions, tokens, grants, claims and fences remain server authority rather than
routine operator work.
'''

Path('docs/product-experience.md').write_text(out,encoding='utf-8')
print('wrote',len(out.encode()),'bytes',len(out.splitlines()),'lines')
PY
python3 /tmp/mediaflow-md-audit-31a63d/rewrite_experience.py
wc -lc docs/product-experience.md
rg -n '^#{1,3} ' docs/product-experience.md
rg -o '\b(?:V2|REQ|UX)-[A-Z0-9]+-\d{3}\b' docs/product-experience.md | sort -u | wc -l
