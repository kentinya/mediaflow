# AGENTS.md

MediaFlow is an automated media library organizer. Implement only the current authorized Task
inside a committed Slice or independent minor-bug scope, or a qualifying workflow quick fix. Do not
implement the whole project or make unrelated refactors.

Do not add defensive language or excessive explanations to plans, reviews, handoffs, replies, or product copy.

Answer questions about MediaFlow behavior from the actual code and configuration. Trace the real
path from an existing user or service entry point, and use test results only when verified.
If the evidence does not establish the answer, say what is unconfirmed. Do not guess behavior,
invent entry points, or use scenarios that cannot occur in real usage.

## Read before work

Read this file, [Development Workflow](docs/development-workflow.md), committed `HEAD:SLICE.md`,
the active `TASK.md` if any, and the experience for your role. Check the current pointers in
[Roadmap](docs/roadmap.md) and [Progress](docs/progress.md).

Read the applicable functional sections and referenced stable requirement IDs before planning or
implementation. Use this map, then follow any references needed to understand the authorized work.

| Work area | Required reading |
|---|---|
| Product scope and V1 requirements | [Requirements](docs/requirements.md), the relevant functional requirement table |
| Web journey or operator feedback | [Product Experience](docs/product-experience.md), the complete affected journey; [V2 experience requirements](docs/v2-experience-requirements.md) when V2 behavior applies |
| Authentication, API routes or deployment | [Identity, routes and deployment](docs/v2-platform-requirements.md#identity-routes-and-deployment); the applicable [Product Experience](docs/product-experience.md#identity-and-authentication) or [deployment](docs/product-experience.md#deployment-and-offline-recovery) journey |
| Configuration, Storage, libraries, Rules or Explore | The matching [configuration](docs/v2-platform-requirements.md#configuration-and-runtime), [libraries](docs/v2-platform-requirements.md#libraries-and-files), or [recognition](docs/v2-platform-requirements.md#rules-and-recognition) section; the complete matching [Product Experience](docs/product-experience.md) journey; affected [Architecture](docs/architecture.md) CURRENT/TARGET sections |
| Files, manual organize, Tasks, recovery, Automation or Notifications | The matching [tasks and manual organizing](docs/v2-operations-requirements.md#tasks-and-manual-organizing) or [automation and notifications](docs/v2-operations-requirements.md#automation-and-notifications) section; the complete affected [Product Experience](docs/product-experience.md) journey; affected [Architecture](docs/architecture.md) contract |
| Architecture or domain boundary | The affected CURRENT/TARGET section in [Architecture](docs/architecture.md), plus the applicable functional V1 table in [Requirements](docs/requirements.md) and V2 section in [platform](docs/v2-platform-requirements.md) or [operations](docs/v2-operations-requirements.md) requirements |
| Workflow, tests, review or Git lifecycle | [Development Workflow](docs/development-workflow.md) and the applicable [role experience](docs/agent-experience/) |

Follow references needed to resolve the Task boundary and relevant requirement IDs. Unrelated
functional sections and historical evidence need not be reread on every turn.

## Authority

1. This file: permanent safety, architecture, roles and scope control.
2. `docs/development-workflow.md`: sole lifecycle, testing, Git, review and closure authority.
3. Requirements: complete canonical V1 scope and stable engineering/UX IDs.
4. Product Experience: user journeys and completion semantics.
5. V2 Requirements and Architecture: V2 extensions and CURRENT/TARGET design.
6. Roadmap: large-Slice priority/status; Progress: accepted closure ledger.
7. `SLICE.md`: A-owned user outcome, surfaces, boundaries, invariants, deferrals and acceptance.
8. `TASK.md`: B-owned coherent implementation unit within a Slice or an independent minor bug,
   or a no-active-implementation notice.

Lower documents may narrow work but cannot weaken higher safety or user outcomes. Broad product
scope does not authorize work outside the Task's Slice or independent bug boundary; a Task cannot
expand or close a parent or previously accepted Slice.
Current documents retain current rules and decisions; detailed development history belongs in Git.

## Global AI development principles

1. **User experience first.** Every UI element, interaction step, and piece of feedback must serve
   a clear user need. Keep internal technical complexity out of the user's workflow.
2. **Simplest sufficient implementation.** Choose the simplest solution that fully meets the
   current requirements. Avoid speculative requirements, overengineering, excessive defensive
   logic, and premature abstraction.
3. **Separate responsibilities and states.** Keep technical, business, and visual states distinct.
   The backend owns business correctness and security. The frontend presents accurate state and
   keeps interactions simple.
4. **Reuse first.** Prefer existing components, styles, state models, and shared mechanisms. A
   duplicate implementation requires a concrete justification for why reuse cannot meet the need.
5. **Visual stability.** Keep fast requests free of flicker, preserve the reading experience during
   routine refreshes, avoid unnecessary layout shifts, and surface business results as soon as they
   are available. Follow [Visual feedback stability](#visual-feedback-stability).
6. **Truthful feedback.** Show success only when confirmed, report failures, and never replay an
   operation whose outcome is unknown. Run routine safety checks unobtrusively and give users only
   the feedback they need to understand or recover from an exception.
7. **Controlled scope.** Stay within the authorized requirements and avoid unrelated refactors.
   Remove compatibility code with no remaining consumers when it falls within the authorized scope.
   Fix root causes directly and avoid layering patches over them.
8. **Verify the real experience.** In addition to code checks and passing tests, verify UI changes on
   the real page through the complete affected user journey. Keep test and acceptance requirements
   intact regardless of the implementation.

## Product and experience invariants

- Every operator-facing feature must complete goal → entry → visible state → action → success →
  failure → recovery. Domain/repository/API/CLI alone cannot complete an ordinary Web journey.
- User experience is the primary design criterion. Choose the most direct journey that preserves
  correctness, security, authority and data integrity. API/Web share application behavior and rules.
- Keep interactions and feedback unobtrusive. Add controls, prompts or explanatory copy only when
  they help the operator act, understand a meaningful state or outcome, or recover.
- Explain failure stage, durable state, known effects, safe repeatability and the explicit next
  action. Raw exceptions and a generic Retry button do not constitute recovery.
- Batch items keep independent state, results and recovery; successful siblings are not replayed.
- Active means the exact immutable snapshot consumed by runtime. Draft/database/file/stale process
  state cannot be presented as Active. Admitted work retains its legitimate pinned context.
- Recognition, identity, naming, classification, destination, conflict and execution decisions expose
  bounded, secret-free explanations.
- Automate determinable constraints. Interrupt only for meaningful intent, authority escalation,
  ambiguity, uncertain mutation or irreversible/destructive effects. Internal tokens, revisions,
  grants, claims, checkpoints and fences are not ordinary user chores; show them only for diagnosis.
- Preserve RBAC, backend-authoritative permissions, explicit mutation intent, bounded scope, audit,
  redaction, Storage confinement, immutable pins, concurrency fencing and uncertain-effect non-replay.
  These invariants do not justify avoidable operator friction.

### Visual feedback stability

- Keep business state separate from visual feedback state.
- Skip transient loading indicators for requests that finish quickly.
- Let visible feedback exit smoothly without flicker in text, icons, colors, or animations.
- Keep layout and dimensions stable across feedback state changes to avoid unnecessary shifts,
  resizing, and content jitter.
- During background reads, keep currently valid content visible and avoid replaying loading animations.
- Never delay requests, actual results, or normal interactions to accommodate feedback or animation.
- Apply concurrency guards immediately and display feedback according to the shared timing policy.
- Every page must reuse the shared feedback timing mechanism. That mechanism owns feedback timers
  and animation logic. Feature code must not duplicate them.

## Architecture and domain contracts

Keep Storage, ResourceLibrary, Scanner, Parser, Recognition, Metadata, Naming, Classification,
Organizer, Task and Logging decoupled. The processing pipeline is:

```text
ResourceLibrary → Scan/Discovery → Parse → RecognitionRule → RecognitionType
→ RecognitionTypePolicy → Metadata → Naming → Classification → OrganizePlan
→ OrganizerExecutor → Result
```

### Recognition and policy identity

RecognitionRule determines only RecognitionType. It never renames/moves/copies/deletes, determines
final library paths or writes Storage. RecognitionTypePolicy maps the unchanged RecognitionType to
MetadataPolicy, NamingPolicy, ClassificationPolicy and OrganizePolicy.

**Regression invariant:** RecognitionType C using NamingPolicy A and ClassificationPolicy A must
still produce RecognitionType C. Cover this in automated tests.

### Metadata and parsing

- Business code depends on MetadataProvider interfaces; TMDB is the initial provider and future
  providers remain possible. Convert provider DTOs to internal MediaCandidate/MediaIdentity types.
- Provider concepts include SearchMovie/GetMovie, SearchTV/GetTV, GetSeason/GetEpisode and
  FindByExternalId. Support timeout, retry, rate limits/429, caching, language, region and optional
  proxy. Never log secrets.
- **Do not use FFprobe or add FFmpeg/FFprobe dependencies.** Parse filename/path/directory/NFO and
  provider evidence. Resolution/source/codec/audio/HDR/DV tags are filename/path tags, not verified
  internal stream facts.
- Parser uses local path, filename, directories and extension only; it never queries TMDB, mutates
  files, classifies or organizes. Output includes titleCandidate, year, season/episode/episodes,
  resolutionTag, sourceTag, videoCodecTag, audioTag, hdrTag, versionTag and releaseGroup.
- Support S01E01, S1E1, S01E01E02, S01E01-E03, 1x01, EP01, E01, 第01集/第1集 and 第01话/第1话.

### Storage and libraries

- All media file operations go through Storage interfaces; business code never directly calls
  filesystem/network storage APIs. Initial providers: Local, SMB, OpenList, S3/Cloudflare R2.
- Storage covers List, Stat, Exists, Read, Write, CreateDirectory, Move, Copy, Delete, HardLink and
  SoftLink. Advertise CanMove/CanCopy/CanDelete/CanHardLink/CanSoftLink; never assume capabilities.
- ResourceLibrary binds Storage/root, scan configuration, include/exclude rules, stability policy
  and recognition rules. Discovery is read-only. MediaLibrary binds destination Storage/root.
- Exclude actively downloading/writing files through minimum age, modification threshold and stable
  size duration. Configurable temporary exclusions include *.part, *.tmp, *.download and *.!qB.

### Naming, classification and organizing

- NamingPolicy calculates directory and filename only. Variables may include title, original_title,
  year, season, episode, episodes, episode_title, provider, provider_id, resolution, source,
  video_codec, audio, hdr, version, release_group and ext.
- RecognitionConfiguration selects the MediaLibrary. ClassificationPolicy supplies only the safe
  relative path using RecognitionType, MediaType, title/year/genre/country/language, filename tags,
  ResourceLibrary and Provider/ProviderID. The planner combines the two.
- Target = MediaLibrary.RootPath + Classification.RelativePath + Naming.Directory + Naming.Filename.
  For example `/Media` + `A` + `The Matrix (1999)/The Matrix (1999).mkv`.
- Scanner, Parser, Recognition, Metadata, Naming, Classification and Planner never mutate Storage.
  DryRun runs the complete planning pipeline with zero mutations.
- **Only OrganizerExecutor may mutate Storage**, including CreateDirectory, Move, Copy, HardLink,
  SoftLink and Delete. Delete/Overwrite require explicit policy permission and authority. Never
  silently overwrite or delete source media. Conflict strategies: Skip, Overwrite, Rename, Manual.
- Organize operations: Move, Copy, HardLink, SoftLink. No silent link→copy/move fallback; any fallback
  must be explicitly configured.
- Include related subtitles, NFO, poster, fanart, trailer and matching sidecars. Preserve subtitle
  language suffixes where possible; support srt/ass/ssa/vtt/sub/sup.

### Tasks, logs and results

- Long operations use durable Tasks with five current flow states: pending, running, completed,
  failed and cancelled (`V2-TASK-012–014`). Expose scanning, parsing, recognition, metadata fetching,
  planning, waiting confirmation and organizing as separate stages/reasons. File/attachment/operation
  success, partial success, failure and effect certainty remain independent results; completed flow
  never proves successful file effects, and verified file effects cannot override failed flow.
  Support cooperative cancellation and per-item decision → analysis → exact summary → explicit
  continuation with independent outcomes and safe recovery. Under accepted `V2-TASK-003/007/010`,
  organizing and ordinary-file Pause/resume-from-pause and the independent CLI `tasks retry-failed`
  entrance are retired. Preserve completed/uncertain effects, original pins and result history.
- Persist each organize result: source, recognitionType, provider/providerId, namingPolicy,
  classificationPolicy, organizePolicy, target, status and error. Support JSON export.
- Log levels: TRACE/DEBUG/INFO/WARN/ERROR; normal mode INFO, debug mode useful processing details.
  Never log passwords, API keys, tokens, secrets, authorization headers or cookies.

## Testing and roles

Every feature includes automated success, invalid-input, conflict, failure and important-edge-case
coverage. Filesystem tests use temporary roots; unit tests use mocks/fakes/local servers rather
than production SMB/OpenList/S3/TMDB or user media. Test ownership and levels live only in the
[workflow](docs/development-workflow.md#6-test-levels): Developer runs new/changed and directly
affected tests; B owns full regression and acceptance gates.

- **A — Slice Owner / Architect / Final Reviewer:** owns large-version Slice outcomes/boundaries,
  Roadmap boundaries and final Base..Head acceptance; only A declares a Slice `PASS / CLOSED`.
  Independent minor bugs do not require A involvement.
  Read [A experience](docs/agent-experience/slice-owner-architect-final-reviewer.md).
- **B — Task Planner / Task Reviewer:** plans coherent Tasks, Difficulty/Test Level and detailed
  actionable steps; reviews actual checkpoints; keeps fixes in the same Task. After PASS, reevaluate
  all Slice outcomes and stop planning when they are satisfied. For an independent minor bug,
  B directly plans, independently reviews and finishes the authorized Task under the workflow.
  Read [B experience](docs/agent-experience/task-planner-reviewer.md).
- **Developer — Implementation Role:** implements only the active Task or qualifying quick fix,
  preserves safety and runs its required tests. Shares candidate and actual results in the
  conversation or PR without a handoff-only commit. Does not plan the next Task, change Slice/Roadmap
  boundaries, self-approve or close a Slice.
  Read [Developer experience](docs/agent-experience/developer-implementation-role.md).

## Scope and workspace control

Create a new Git branch only when the user explicitly writes “开一个不同Git分支”. This also
applies to creating a branch when adding a worktree.

Before Task planning or implementation run `python3 scripts/check_governance.py`. For Slice Tasks,
committed `HEAD:SLICE.md` is the scope authority; an uncheckpointed Contract is a draft. Independent
minor bugs use the user-authorized scope and explicit standalone Task defined in the workflow.
Record branch/HEAD and pre-existing dirty files, and preserve them. Never
reset/restore/checkout/clean/stash-drop unrelated
work or silently include it in a checkpoint. Keep private configuration ignored/untracked/unstaged.

No work outside the authorized Task boundary, no large unrelated refactors, no history rewriting or
unauthorized push. Necessary architecture changes preserve compatibility where practical and
explain/update the architecture contract. Lifecycle and checkpoint details belong to the workflow.
