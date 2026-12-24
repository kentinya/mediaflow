# MediaFlow V2 requirements

This document is the canonical V2 extension to the frozen V1 baseline in [Requirements](requirements.md). It preserves stable V2 IDs. The rows below state current obligations and explicitly mark historical IDs whose behavior has been superseded.

## Authority and interpretation

- `CURRENT` requirements describe supported behavior. `TARGET` requirements are selected future behavior and are not represented as implemented.
- A superseded ID remains stable for history and points to the current requirement that replaced its behavior.
- [Architecture](architecture.md) describes component and dependency contracts. [Product Experience](product-experience.md) describes operator journeys. [Configuration](configuration.md) and [Task Center specification](task-center-page-spec.md) own their detailed field and page guidance.
- Backend permissions, explicit intent, safe scope, audit, redaction, immutable pins, concurrency fences and uncertain-effect non-replay remain mandatory across V2.

## Current requirements by functional area

### Experience and interface

Current stable requirements are in [the experience and interface section](v2-experience-requirements.md#experience-and-interface).

### Identity, routes and deployment

Current stable requirements are in [the identity, routes and deployment section](v2-platform-requirements.md#identity-routes-and-deployment).

### Configuration and runtime

Current stable requirements are in [the configuration and runtime section](v2-platform-requirements.md#configuration-and-runtime).

### Libraries and files

Current stable requirements are in [the libraries and files section](v2-platform-requirements.md#libraries-and-files).

### Rules and recognition

Current stable requirements are in [the rules and recognition section](v2-platform-requirements.md#rules-and-recognition).

### Tasks and manual organizing

Current stable requirements are in [the tasks and manual organizing section](v2-operations-requirements.md#tasks-and-manual-organizing).

### Automation and notifications

Current stable requirements are in [the automation and notifications section](v2-operations-requirements.md#automation-and-notifications).

### Security and zero-mutation invariants

Current stable requirements are in [the security and zero-mutation invariants section](v2-platform-requirements.md#security-and-zero-mutation-invariants).

## Shared feedback requirements

Rules, Storage, Notifications and Automation reuse shared feedback timing; Task Center shares the initial list presentation. Business state and visual feedback remain separate. Fast reads avoid transient progress. Slow reads preserve stable content geometry. Background reads retain valid content. Shared UI mechanisms own timers and animation, while each feature retains query, permission and recovery semantics. See [shared workspace feedback](architecture.md#shared-workspace-feedback) and the operator journey in [Product Experience](product-experience.md#shared-feedback-and-list-refresh).

## Current shared business boundaries

Configuration graph validity, published Active and command-specific readiness remain distinct. An empty business graph may be valid. Publication uses local validation and atomic Active/audit commit. Diagnostics and work-specific Storage/provider checks remain separate. Existing admitted work retains its exact pin. A valid older task store is not silently upgraded or converted, and unsupported schemas are rejected before writes.

Files listing uses live Storage under the exact Active library kind, ID and root. Listing creates no catalog, observations, Tasks, Results, authority, provider/hash calls or media effects. Explicit work records its own source and result evidence. Manual organizing starts in ResourceLibrary Files, admits durable work, runs bounded discovery and analysis, then requires an exact summary and explicit selected execution. Automation uses checked Enabled publication or explicit Run once. Shared Rules analysis and organizing plans do not create an independent Preview product, execution backlog or authority.

Current Task flow has five states: pending, running, completed, failed and cancelled. Task flow, file outcome and effect certainty stay independent. Cooperative cancellation and exact same-Task recovery preserve original pins and results. Successful and uncertain effects never replay automatically.
