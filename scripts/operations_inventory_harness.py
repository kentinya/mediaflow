#!/usr/bin/env python3
"""Isolated real-Python browser harness for V2 Operations (Tasks 42.1–42.3).

One process serves both the built V2 artifact at the Web root (through the
production static-serving boundary) and the real ``MediaFlowApi`` over one
temporary SQLite runtime database, so Playwright drives the exact packaged
Python stack instead of a Node fake. Every seeded run is created through a
real supported producer or the real Worker claim/linkage path:

- ``POST /api/jobs`` admits a durable pending Job through the supported
  remote organize entry (explicit execute intent, enabled checked switch and
  one issued one-shot execution authorization); the same request from the
  viewer principal must answer 403, so no permission is bypassed;
- ``PersistentTaskCoordinator.create`` creates standalone durable Tasks, the
  same coordinator every production task producer uses;
- one real ``IntervalScheduler.tick`` over the checked Active definitions emits
  the definition-pinned Job, giving the scheduled trigger real occurrence
  evidence instead of a hand-written pin;
- ``AutomationWorker.run_next`` claims the pending Job and links its Task
  through the real ``complete_claimed_job`` write path.

One of those coordinator-created Tasks also carries a rich, fully durable
detail population for the selected-run journey (Task 42.2): six ``TaskItem``
rows across five dispositions, two ``PersistentResultRecord`` rows (one
verified, one whose effects stay unverified), two operational logs and one
captured ``PipelineEvidence`` row, each written through the repository write
path its real producer uses — so 任务详情 progress, the server-filtered item
pages, 操作记录, one item's evidence and the result package export all serve
only durable SQLite rows, never fixture JSON.

Four test-only control routes exist for the browser journey (they are harness
infrastructure, not product endpoints, and never touch product documents):

- ``POST /__harness__/run-worker`` runs one real Worker claim + linkage;
- ``POST /__harness__/seed-dead-letter-delivery`` publishes one real
  Notification event and lets the production Notification Worker exhaust its
  bounded attempts against a local failing transport, so the browser recovery
  journey requeues a delivery that reached dead-letter through the real
  publisher/worker path;
- ``POST /__harness__/run-manual-organize`` admits one exact Preview through
  the real API and completes its MOVE through ``ManualOrganizeExecutionWorker``;
- ``POST /__harness__/register-manual-worker`` makes the real Worker readiness
  projection available to a browser-admitted organize run;
- ``POST /__harness__/stop-manual-worker`` cleanly stops that same Worker
  through the production Worker service, so a browser can re-read a completed
  preparation after its Worker no longer advertises discovery;
- ``POST /__harness__/run-manual-worker`` claims and completes one already
  admitted browser execution through ``ManualOrganizeExecutionWorker``;
- ``POST /__harness__/run-standalone-pipeline`` executes one file through the
  real standalone ``PersistentTaskCoordinator → MediaOrganizerService →
  OrganizerExecutor`` assembly (the supported `organize --execute` shape, with
  no Manual preview/plan linkage), over temporary Local Storage and a local
  synthetic MetadataProvider;
- ``POST /__harness__/seed-inventory-poll-population`` creates one active
  mixed-progress Task and three terminal failures through real Task
  coordinator/repository paths;
- ``POST /__harness__/seed-time-filter-population`` creates three adjacent
  local-day Task groups (23 same-day rows plus one previous-day and one
  next-day row) through the real coordinator so the browser proves the
  time-range boundaries and server paging;
- ``POST /__harness__/append-inventory-poll-failure`` appends a terminal Task
  so the browser can prove that a visible terminal-only inventory refreshes;
- ``POST /__harness__/arm-preparation-freeze`` makes the next real
  discovery Worker pass pause *after* it publishes the frozen preparation and
  leave the analysis unpublished; ``GET /__harness__/preparation-freeze-state``
  reports that a pause was reached and ``POST /__harness__/release-preparation-freeze``
  resumes the same real pass.  This only widens a real freeze→analysis window
  for the browser proof; it writes no product state and fabricates no stage;
- ``POST /__harness__/arm-primary-limit-settlement`` holds the real Task
  settlement *after* the durable 101st-source walk is published;
  ``GET /__harness__/primary-limit-settlement-state`` reports that the real
  settlement was reached and ``POST /__harness__/release-primary-limit-settlement``
  resumes the same production settlement.  This only widens a real
  walk→settlement window for the browser proof; it writes no product state and
  fabricates no stage;
- ``POST /__harness__/restart`` closes and reopens the runtime database and
  API object over the same file, which is exactly what a process restart does
  to durable state;
- ``POST /__harness__/start-resident-consumers`` starts the production
  ``ResidentLoop`` cadence adoption/reporting consumers for Worker and
  Scheduler, and ``POST /__harness__/restart-resident-consumer?service=…``
  gracefully stops one of them and starts a fresh replacement through the same
  production registration path, so the settings readback is proved over the
  ordinary restart boundary and the predecessor row stays retained.

The run-detail result-package export is served by the shared package-exchange
authority; it reads durable Task/Result rows and writes one best-effort audit
row. The Manual Organize proof uses a checked temporary Active configuration,
temporary Local Storage and a synthetic MetadataProvider; no production
configuration or external service is involved. One additional bounded read
exists for the browser journeys: ``GET /__harness__/manual-file-state`` reports
the source/destination state of one synthetic fixture file (``file=``, default
``Three.2003.mkv``), relative to the temporary roots only.

No production media, credential, Storage adapter, Provider or external service
is involved. The script fails fast when the built artifact is missing.
"""

from __future__ import annotations

import argparse
import copy
import dataclasses
import io
import json
import os
import socketserver
import sqlite3
import sys
import threading
import time
import urllib.parse
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from datetime import time as datetime_time
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4
from wsgiref.simple_server import WSGIRequestHandler, WSGIServer, make_server

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from mediaflow.application.accounts import AccountService, hash_password  # noqa: E402
from mediaflow.application.classification_review import ClassificationReviewService  # noqa: E402
from mediaflow.application.configuration_objects import ConfigurationObjectService  # noqa: E402
from mediaflow.application.configuration_snapshot import ManagedConfigurationService  # noqa: E402
from mediaflow.application.conflict_resolution import ConfirmationService  # noqa: E402
from mediaflow.application.media_organizer import (  # noqa: E402
    MediaOrganizerBatchResult,
    MediaOrganizerService,
)
from mediaflow.application.metadata import MetadataProviderRegistry  # noqa: E402
from mediaflow.application.metadata_correction import MetadataCorrectionService  # noqa: E402
from mediaflow.application.metadata_review import MetadataReviewService  # noqa: E402
from mediaflow.application.organizer import OrganizerExecutor  # noqa: E402
from mediaflow.application.package_exchange import PackageExchangeService  # noqa: E402
from mediaflow.application.recognition_review import RecognitionReviewService  # noqa: E402
from mediaflow.application.scanner import StorageScanner  # noqa: E402
from mediaflow.application.strategy_test import (  # noqa: E402
    SyntheticMetadataProvider,
    strategy_runner_from_configuration,
)
from mediaflow.application.task_runtime import PersistentTaskCoordinator  # noqa: E402
from mediaflow.domain.accounts import Account  # noqa: E402
from mediaflow.domain.classification import (  # noqa: E402
    ClassificationPolicy,
    ClassificationResult,
    ClassificationRule,
    ClassificationStatus,
)
from mediaflow.domain.configuration_management import (  # noqa: E402
    ConfigurationDestinationPrecheckStatus,
    ConfigurationStorageCheckStatus,
    ConfigurationStrategyTestStatus,
)
from mediaflow.domain.failure import FailureExplanation  # noqa: E402
from mediaflow.domain.logging import LogLevel, OperationalLogRecord  # noqa: E402
from mediaflow.domain.media_evidence import EvidenceSection, PipelineEvidence  # noqa: E402
from mediaflow.domain.metadata import (  # noqa: E402
    CandidateMatchResult,
    CandidateMatchStatus,
    CandidateScore,
    EpisodeIdentity,
    MediaCandidate,
    MediaIdentity,
    MediaType,
    MetadataError,
    MetadataErrorCode,
    MetadataIdentificationResult,
    MetadataIdentificationStatus,
    ScoreComponent,
)
from mediaflow.domain.organizer import (  # noqa: E402
    AttachmentPolicy,
    Conflict,
    ConflictStrategy,
    ConflictType,
    ExecutionEffectCertainty,
    ExecutionResult,
    ExecutionStatus,
    OrganizeOperationType,
    OrganizePlan,
    OrganizePolicy,
    PlanStatus,
    StorageLocation,
)
from mediaflow.domain.parser import ParseResult  # noqa: E402
from mediaflow.domain.recognition import (  # noqa: E402
    RecognitionResult,
    RecognitionStatus,
    RecognitionType,
)
from mediaflow.domain.security import (  # noqa: E402
    ApiPermission,
    ApiRole,
    ResolvedApiPrincipal,
)
from mediaflow.domain.source_evidence import (  # noqa: E402
    OccurrenceState,
    occurrence_id_for,
    source_fingerprint,
)
from mediaflow.domain.task_persistence import (  # noqa: E402
    PersistentResultRecord,
    PersistentTask,
    PersistentTaskItem,
    PersistentTaskStatus,
    TaskItemStatus,
)
from mediaflow.infrastructure.configuration_snapshot import (  # noqa: E402
    build_configuration_snapshot,
)
from mediaflow.infrastructure.json_history import JsonLinesOperationHistoryRepository  # noqa: E402
from mediaflow.infrastructure.local_storage import LocalStorage  # noqa: E402
from mediaflow.infrastructure.runtime_configuration import (  # noqa: E402
    load_managed_runtime_configuration,
    load_runtime_configuration,
    with_managed_snapshot,
)
from mediaflow.infrastructure.sqlite_configuration_management import (  # noqa: E402
    SQLiteConfigurationRepository,
)
from mediaflow.infrastructure.sqlite_runtime import (  # noqa: E402
    SCHEMA_VERSION,
    SQLiteTaskRepository,
)
from mediaflow.interfaces.service_api import MediaFlowApi  # noqa: E402
from mediaflow.interfaces.v2_ui import asset_root  # noqa: E402
from tests.task_engine_test_helpers import (  # noqa: E402
    ManualOrganizeExecutionWorker,
    MediaDiscoveryWorker,
)

HARNESS_TOKEN = "harness-viewer-token"
HARNESS_ADMIN_TOKEN = "harness-admin-token"
E2E_ACCOUNT_PASSWORD = "e2e-password"
WORKER_ID = "harness-inventory-worker"


class _HarnessWebhookTransport:
    """A local signed-webhook receiver for the real notification journey.

    The production API's explicit test still composes and signs exactly one
    request through this adapter; only the remote HTTPS destination is
    replaced so the isolated browser proof never contacts example.invalid.
    The harness can return a chosen receiver status and reports every request,
    including its signed headers, for the isolated browser proof.
    """

    def __init__(self) -> None:
        self.requests: list[object] = []
        self.status = 204

    def send(self, request) -> int:
        self.requests.append(request)
        return self.status

    def reported_requests(self) -> list[dict[str, object]]:
        return [
            {
                "url": request.url,
                "headers": dict(request.headers),
                "body": request.body.decode("utf-8", errors="replace"),
            }
            for request in self.requests[-32:]
        ]


WEBHOOK_TRANSPORT = _HarnessWebhookTransport()


PRINCIPAL = ResolvedApiPrincipal(
    "harness",
    HARNESS_TOKEN,
    frozenset(
        {
            ApiPermission.READ,
            ApiPermission.SUBMIT_DRY_RUN,
            ApiPermission.CANCEL_JOB,
        }
    ),
)

ADMIN_PRINCIPAL = ResolvedApiPrincipal(
    "harness-admin",
    HARNESS_ADMIN_TOKEN,
    frozenset(ApiPermission),
)


def configured_harness_admin(principal_id: str) -> ResolvedApiPrincipal:
    """Resolve a synthetic test principal through production config validation."""

    document = json.loads(
        (REPO_ROOT / "config" / "strategy.example.json").read_text(encoding="utf-8")
    )
    document["api"] = {
        "principals": [
            {
                "id": principal_id,
                "tokenEnv": "MEDIAFLOW_HARNESS_ADMIN_TOKEN",
                "roles": ["admin"],
            }
        ]
    }
    with patch.dict(os.environ, {"MEDIAFLOW_HARNESS_ADMIN_TOKEN": HARNESS_ADMIN_TOKEN}):
        resolved = load_runtime_configuration(document).resolve_api_principals()
    if len(resolved) != 1 or resolved[0].principal_id != principal_id:
        raise RuntimeError("harness principal configuration did not retain its identity")
    return resolved[0]


@dataclasses.dataclass(frozen=True)
class ManagedHarnessContext:
    """Temporary Active configuration used by the real Manual Organize proof."""

    root: Path
    configuration_repository: SQLiteConfigurationRepository
    configuration_service: ManagedConfigurationService
    bootstrap_document: dict[str, object]
    active: object
    runtime: object
    metadata_registry: MetadataProviderRegistry
    #: The exact JSON document path the resident Worker is given as
    #: ``--config``.  The Worker resolves the continuation's immutable pin
    #: through managed authority from this file, so it must point at the same
    #: managed store the browser's API serves.
    config_path: Path | None = None


def seed_web_accounts(repository) -> None:
    """Create the browser accounts for this isolated harness run.

    The browser uses the shipped account login and session cookie; the legacy
    harness Bearer identities remain only for direct fixture assertions so a
    background permission check sees the same account identity.
    """

    if repository.count_accounts() > 0:
        return
    now = datetime.now(UTC)
    for username, role in (
        ("viewer", ApiRole.OPERATOR),
        ("admin", ApiRole.ADMIN),
        ("readonly", ApiRole.VIEWER),
        ("limited", ApiRole.VIEWER),
        ("expired", ApiRole.VIEWER),
    ):
        account_id = (
            "harness-admin"
            if username == "admin"
            else "harness"
            if username == "viewer"
            else f"harness-account-{username}"
        )
        repository.create_account(
            Account(
                account_id,
                username,
                (role,),
                True,
                now,
                now,
                now,
            ),
            hash_password(E2E_ACCOUNT_PASSWORD),
        )


def build_api(
    repository: SQLiteTaskRepository,
    *,
    managed: ManagedHarnessContext | None = None,
    storage_adapters: dict[str, object] | None = None,
) -> MediaFlowApi:
    """One real API object over the runtime repository and optional Active pin.

    The repository-only export authority reads durable Task/Result rows and
    writes one best-effort audit row.  When this isolated harness owns a
    temporary managed fixture, the same API also serves the real Manual
    Organize admission and execution endpoints against its temporary Local
    Storage and synthetic MetadataProvider.
    """

    managed_options: dict[str, object] = {}
    if managed is not None:
        managed_options = {
            "configuration_service": managed.configuration_service,
            "bootstrap_document": managed.bootstrap_document,
            "system_status": build_configuration_snapshot(managed.runtime),
            "storage_adapters": storage_adapters,
            "metadata_provider_registry_factory": lambda _policies: managed.metadata_registry,
        }
    api = MediaFlowApi(
        repository,
        principals=(PRINCIPAL, ADMIN_PRINCIPAL),
        account_service=AccountService(repository),
        webhook_transport=WEBHOOK_TRANSPORT,
        **managed_options,
    )
    if managed is None:
        # Without a managed fixture the API composes no configuration service,
        # so only the repository-backed result export can be served. With the
        # temporary Active fixture the API's own package exchange already owns
        # both the real configuration revision store and this repository; it
        # must not be replaced, or the real configuration package export would
        # report a service that the fixture actually provides.
        api._configuration_services.package_exchange = PackageExchangeService(None, repository)
    return api


class _QueryScopedMetadataProvider(SyntheticMetadataProvider):
    """Keep unrelated browser fixtures outside each search's candidate budget."""

    def search_movie(self, query, policy=None, **kwargs):
        candidates = super().search_movie(query, policy, **kwargs)
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        normalized = "".join(
            character.casefold() for character in str(title) if character.isalnum()
        )
        return tuple(
            value
            for value in candidates
            if normalized
            in "".join(character.casefold() for character in value.title if character.isalnum())
        )


#: The dedicated Metadata-search correction probe titles.  Only searches for
#: these titles reach the year-conditional responses below; every other
#: fixture's candidates and data stay exactly as they were.
_YEAR_PROBE_TITLES = ("dialogyear", "yearrecovery")
#: Provider identities the probe answers per queried year: the operator-edited
#: year 2024 resolves to one identity, an explicitly cleared year to another,
#: and the parsed original year 2025 to no candidate at all.  Each probe title
#: owns its own identities so a saved selection re-identifies that exact title.
_YEAR_PROBE_IDENTITIES = {
    ("dialogyear", 2024): "731",
    ("dialogyear", None): "732",
    ("yearrecovery", 2024): "733",
    ("yearrecovery", None): "734",
}
_YEAR_PROBE_TITLES_BY_ID = {
    provider_id: title
    for title, year in _YEAR_PROBE_IDENTITIES
    for provider_id in (_YEAR_PROBE_IDENTITIES[(title, year)],)
}


class _YearSensitiveMetadataProvider(_QueryScopedMetadataProvider):
    """Serve year-conditional candidates for the dedicated correction probe only.

    Every probe search input is recorded so the browser journey can observe
    the exact ``(media type, title, year)`` the real recovery service
    forwarded.  Non-probe titles delegate to the unchanged query-scoped
    behavior, so no other fixture's candidates or data change.
    """

    def __init__(self, candidates, *, episodes: tuple[int, ...] = ()) -> None:
        super().__init__(candidates, episodes)
        self.search_calls: list[dict[str, object]] = []

    def _probe_search(self, media_type: str, query) -> tuple | None:
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        normalized = "".join(
            character.casefold() for character in str(title) if character.isalnum()
        )
        if normalized not in _YEAR_PROBE_TITLES:
            return None
        year = getattr(query, "year", None)
        self.search_calls.append({"mediaType": media_type, "title": str(title), "year": year})
        provider_id = _YEAR_PROBE_IDENTITIES.get((normalized, year))
        if provider_id is None:
            return ()
        return (
            MediaCandidate(
                "tmdb",
                provider_id,
                MediaType.MOVIE if media_type == "movie" else MediaType.TV,
                str(title),
                year=year,
                genres=("Animation",),
                countries=("JP",),
            ),
        )

    def search_movie(self, query, policy=None, **kwargs):
        probe = self._probe_search("movie", query)
        return probe if probe is not None else super().search_movie(query, policy, **kwargs)

    def search_tv(self, query, policy=None, **kwargs):
        probe = self._probe_search("tv", query)
        return probe if probe is not None else super().search_tv(query, policy, **kwargs)

    def get_movie(self, provider_id, policy=None, **kwargs):
        if provider_id not in _YEAR_PROBE_TITLES_BY_ID:
            return super().get_movie(provider_id, policy, **kwargs)
        self.calls += 1
        return MediaIdentity(
            "tmdb",
            provider_id,
            MediaType.MOVIE,
            _YEAR_PROBE_TITLES_BY_ID[provider_id],
            year=2024 if provider_id in {"731", "733"} else None,
            genres=("Animation",),
            countries=("JP",),
        )

    def get_tv(self, provider_id, policy=None, **kwargs):
        if provider_id not in _YEAR_PROBE_TITLES_BY_ID:
            return super().get_tv(provider_id, policy, **kwargs)
        self.calls += 1
        return MediaIdentity(
            "tmdb",
            provider_id,
            MediaType.TV,
            _YEAR_PROBE_TITLES_BY_ID[provider_id],
            year=2024 if provider_id in {"731", "733"} else None,
            genres=("Animation",),
            countries=("JP",),
        )


#: The dedicated Season-probe correction journey.  Two same-title TV works
#: differ only in first-air year and in Season 4 ownership: the 2024 identity
#: has no Season 4 at all, the 2019 identity owns E01-E08.  The probe source's
#: pinned two-request Metadata policy can therefore verify neither candidate
#: automatically, which is exactly the bounded same-name judgment the
#: PATCH-20261120-1 Task requires the real browser journey to exercise.
_SEASON_PROBE_TITLE = "黑袍纠察队"
_SEASON_PROBE_WRONG_ID = "831"
_SEASON_PROBE_RIGHT_ID = "832"
_SEASON_PROBE_CANDIDATES = (
    MediaCandidate(
        "tmdb",
        _SEASON_PROBE_WRONG_ID,
        MediaType.TV,
        _SEASON_PROBE_TITLE,
        year=2024,
        genres=("Action",),
        countries=("US",),
    ),
    MediaCandidate(
        "tmdb",
        _SEASON_PROBE_RIGHT_ID,
        MediaType.TV,
        _SEASON_PROBE_TITLE,
        year=2019,
        genres=("Action",),
        countries=("US",),
    ),
)


class _SeasonProbeMetadataProvider(_YearSensitiveMetadataProvider):
    """Serve the Season-probe TV identities without touching any other fixture.

    A probe-titled TV search returns exactly the two same-title candidates and
    records the exact ``(media type, title, year)`` it received, so the browser
    journey can observe that an automatic S02+ analysis and a cleared-year
    correction both reach the Provider unbounded by the filename year.  Season
    reads stay year-conditional: the 2024 identity has no Season 4 while the
    2019 identity owns E01-E08.  Every other identity delegates to the
    unchanged year-sensitive behavior.
    """

    def __init__(self, candidates, *, episodes: tuple[int, ...] = ()) -> None:
        super().__init__((*candidates, *_SEASON_PROBE_CANDIDATES), episodes=episodes)

    @staticmethod
    def _probe_title(query) -> str | None:
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        normalized = "".join(
            character.casefold() for character in str(title) if character.isalnum()
        )
        return str(title) if normalized == _SEASON_PROBE_TITLE else None

    def search_tv(self, query, policy=None, **kwargs):
        title = self._probe_title(query)
        if title is None:
            return super().search_tv(query, policy, **kwargs)
        self.search_calls.append(
            {"mediaType": "tv", "title": title, "year": getattr(query, "year", None)}
        )
        return _SEASON_PROBE_CANDIDATES

    def get_season(self, provider_id, season, policy=None, **kwargs):
        if provider_id not in (_SEASON_PROBE_WRONG_ID, _SEASON_PROBE_RIGHT_ID):
            return super().get_season(provider_id, season, policy, **kwargs)
        self.calls += 1
        if provider_id == _SEASON_PROBE_WRONG_ID:
            raise MetadataError(MetadataErrorCode.NOT_FOUND, "season not found")
        return MediaIdentity(
            "tmdb",
            provider_id,
            MediaType.TV,
            _SEASON_PROBE_TITLE,
            season=season,
            episode_metadata=tuple(
                EpisodeIdentity(number, f"Episode {number}") for number in range(1, 9)
            ),
        )


#: One source whose metadata search is answered by the local test Provider with
#: a connection failure.  The backend then publishes its real metadata-stage
#: technical failure and no candidate decision.
_PROVIDER_FAILURE_TITLE = "providerfail"


class _ProviderFailureMetadataProvider(_SeasonProbeMetadataProvider):
    """Inject one metadata connection failure without touching other fixtures.

    The failed source parses to ``ProviderFail``; every other search continues
    through the unchanged probe/scoped behavior.  The error travels the real
    metadata identification path, so the durable plan records a provider error
    instead of an invented candidate problem.
    """

    def search_movie(self, query, policy=None, **kwargs):
        title = getattr(query, "title_candidate", getattr(query, "title", query))
        normalized = "".join(
            character.casefold() for character in str(title) if character.isalnum()
        )
        if normalized == _PROVIDER_FAILURE_TITLE:
            self.calls += 1
            raise MetadataError(
                MetadataErrorCode.CONNECTION_FAILED,
                "connection refused by the local test provider",
            )
        return super().search_movie(query, policy, **kwargs)


def add_recognition_match(document: dict, recognition_id: str, match: dict) -> None:
    configuration = next(
        item for item in document["recognitionConfigurations"] if item["id"] == recognition_id
    )
    configuration["matches"].append(match)


def build_managed_fixture(
    database: Path,
    root: Path,
    *,
    include_cross_storage_destinations: bool = False,
    storage_adapters: dict[str, object] | None = None,
    document_mutator: Callable[[dict[str, object]], None] | None = None,
) -> tuple[
    SQLiteTaskRepository,
    ManagedHarnessContext,
    MediaFlowApi,
]:
    """Create the real checked Active/Storage path in temp roots."""

    root.mkdir(parents=True, exist_ok=True)
    source_root = root / "source"
    destination_root = root / "destination"
    incoming_root = root / "incoming-source"
    (destination_root / "Movies").mkdir(parents=True, exist_ok=True)
    # PATCH-20261130-1 directory-picker fixtures: one ordinary empty directory
    # and one whose name carries legal boundary whitespace. Both sit under one
    # extra root entry so unrelated root listings keep their existing shape.
    rules_picker_root = destination_root / "Movies" / "Rules Picker"
    (rules_picker_root / "空目录确认").mkdir(parents=True, exist_ok=True)
    (rules_picker_root / "边界空格目录 ").mkdir(parents=True, exist_ok=True)
    source_root.mkdir(parents=True, exist_ok=True)
    (incoming_root / "Incoming").mkdir(parents=True, exist_ok=True)
    source_file = source_root / "One.2001.mkv"
    source_file.write_bytes(b"synthetic browser media")
    (source_root / "Two.2002.mkv").write_bytes(b"second synthetic browser media")
    (source_root / "Three.2003.mkv").write_bytes(b"new-task synthetic browser media")
    (source_root / "Four.2004.mkv").write_bytes(b"default-origin synthetic browser media")
    # Dedicated sibling sources for the RO-2 independence proof, so a real
    # MOVE of one can never consume the other journey's fixtures.
    (source_root / "Ninth.2009.mkv").write_bytes(b"sibling independence synthetic media")
    (source_root / "Tenth.2010.mkv").write_bytes(b"sibling independence synthetic media")
    # Dedicated pair for the opened-summary/subset-admission reconciliation
    # proof, so no other journey's files or expected population changes.
    (source_root / "Fifteenth.2015.mkv").write_bytes(b"subset reconciliation synthetic media")
    (source_root / "Sixteenth.2016.mkv").write_bytes(b"subset reconciliation synthetic media")
    # The RO-2 new-source ambiguity proof's own source.  It has no prior
    # Result/choice/review and exactly two tied provider candidates, so the
    # preparation must withhold automatic selection and ground both candidates
    # for a same-page choice.
    (source_root / "Eleventh.2011.mkv").write_bytes(b"ambiguous identity synthetic media")
    # Slice53 browser fixture: ten brand-new sources whose two tied provider
    # candidates force one explicit metadata decision per file, plus one
    # unambiguous source for the unknown-admission reconciliation journey.
    # They live in their own directory so no other journey's root listing
    # changes.
    dialog_root = source_root / "Dialog"
    dialog_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 11):
        dialog_file = dialog_root / f"Dialog{index:02d}.2011.mkv"
        dialog_file.write_bytes(b"slice53 dialog synthetic media")
        old_time = time.time() - 86400
        os.utime(dialog_file, (old_time, old_time))
    (dialog_root / "DialogUnknown.2021.mkv").write_bytes(
        b"slice53 unknown admission synthetic media"
    )
    # Slice53 conflict regression: an isolated source whose first explicit COPY
    # leaves a target, so the next ordinary MOVE produces a real destination
    # conflict without borrowing another journey's file.
    (dialog_root / "DialogConflict.2022.mkv").write_bytes(b"slice53 conflict synthetic media")
    (dialog_root / "DialogSibling.2023.mkv").write_bytes(
        b"slice53 conflict sibling synthetic media"
    )
    # The metadata-correction journey starts with an unmatched source and
    # uses a separate candidate to isolate its final target.
    (dialog_root / "DialogNoMatch.2024.mkv").write_bytes(
        b"slice53 metadata correction synthetic media"
    )
    for name in ("DialogCancelQueuedFirst.2054.mkv", "DialogCancelQueuedSecond.2055.mkv"):
        source_file = dialog_root / name
        source_file.write_bytes(b"queued preparation cancellation synthetic media")
        old_time = time.time() - 86400
        os.utime(source_file, (old_time, old_time))
    # Slice53 preparation-handoff regression: its own unambiguous source, so
    # the real Worker can publish the frozen walk before the linked plan while
    # the browser observes both durable stages.
    (dialog_root / "DialogFreeze.2020.mkv").write_bytes(
        b"slice53 preparation handoff synthetic media"
    )
    # PATCH-20261111-1 browser fixture: a dedicated directory whose only source
    # parses to the probe title/year.  Its Provider responses are year-
    # conditional (see _YearSensitiveMetadataProvider), so the correction card's
    # search inputs are observable in the browser-visible candidate set.  No
    # other journey's candidates or data change.
    probe_root = source_root / "YearProbe"
    probe_root.mkdir(parents=True, exist_ok=True)
    probe_file = probe_root / "DialogYear.2025.mkv"
    probe_file.write_bytes(b"metadata search year probe synthetic media")
    os.utime(probe_file, (time.time() - 86400, time.time() - 86400))
    # PATCH-20261120-1 browser fixture: a dedicated SeasonProbe source whose
    # filename carries a year that differs from the work that really owns its
    # season.  Its Provider responses are season-conditional (see
    # _SeasonProbeMetadataProvider), so the Files journey reaches the real
    # same-title candidate choice, a deliberate wrong-candidate Season mismatch
    # and the Task Center's prefilled correction form.  No other journey's
    # candidates or data change.
    season_root = source_root / "SeasonProbe"
    season_root.mkdir(parents=True, exist_ok=True)
    season_file = season_root / f"{_SEASON_PROBE_TITLE}.2024.S04E01.mkv"
    season_file.write_bytes(b"season probe synthetic media")
    os.utime(season_file, (time.time() - 86400, time.time() - 86400))
    (dialog_root / "DialogPrepAction.2026.mkv").write_bytes(
        b"slice53 preparation analysis action synthetic media"
    )
    # Task59.4 cancellation regression: its own unambiguous source so the
    # first linked-summary read can be held while another tab cancels the same
    # Task without borrowing a preparation another journey left open.
    (dialog_root / "DialogPrepCancel.2048.mkv").write_bytes(
        b"slice59 preparation cancellation synthetic media"
    )
    # Task59.4 summary-response-first regression: its own source so the summary
    # can reach the browser before the already-durable cancellation read.
    (dialog_root / "DialogPrepCancelFirst.2050.mkv").write_bytes(
        b"slice59 summary-first cancellation synthetic media"
    )
    # Slice53 browser state regression: its own source with two tied provider
    # candidates, so an unsaved per-file choice is a real draft while the
    # browser proves the admitted preparation address across a cancelled Back
    # and a reload + reconnect.  It never executes, so no target is created.
    (dialog_root / "DialogBack.2025.mkv").write_bytes(b"slice53 cancelled back synthetic media")
    # Slice53 A53-01 original-request reconciliation regression: its own pair
    # of sources — the one the operator confirms (and the real Worker moves),
    # and the sibling the operator corrects afterwards.  Each has exactly one
    # unambiguous Provider identity, and neither borrows a file another journey
    # may have already moved.
    (dialog_root / "DialogReconcile.2027.mkv").write_bytes(
        b"slice53 original submission reconciliation synthetic media"
    )
    (dialog_root / "DialogUnselected.2028.mkv").write_bytes(
        b"slice53 untouched sibling synthetic media"
    )
    # Slice56.1 B56-01 reopened-submission regression: its own unambiguous
    # source, accepted by a lost Execute response and then reopened in the
    # Task Center after the real Worker completed it.
    (dialog_root / "DialogReopen.2029.mkv").write_bytes(
        b"slice56 reopened original submission synthetic media"
    )
    # Slice56.1 B56-01 second-confirmation regression: two unambiguous sources
    # let the operator confirm one ready subset, then re-analyze and confirm
    # the remaining sibling on the same Task.  The later lost response is
    # reconciled from that Task's second durable acceptance record.
    (dialog_root / "DialogSubsetFirst.2030.mkv").write_bytes(
        b"slice56 second confirmation first synthetic media"
    )
    (dialog_root / "DialogSubsetSecond.2031.mkv").write_bytes(
        b"slice56 second confirmation second synthetic media"
    )
    # PATCH-20261122-1 B-01 regression: reselect one file whose first
    # preparation is still awaiting confirmation beside one new sibling.  The
    # owned file stays an independently refused selected item, and the new
    # sibling is the only admitted/planned source.
    (dialog_root / "DialogPendingOwned.2033.mkv").write_bytes(
        b"patch pending owned source synthetic media"
    )
    (dialog_root / "DialogPendingSibling.2034.mkv").write_bytes(
        b"patch pending sibling source synthetic media"
    )
    # PATCH-20261122-3 recovery fixture: its own unambiguous source so the
    # browser can reach the frozen human-waiting preparation and prove the
    # advertised same-Task analysis action still runs.
    (dialog_root / "DialogRecovery.2036.mkv").write_bytes(
        b"patch preparation recovery synthetic media"
    )
    # PATCH-20261122-3 summary-read failure fixture: its own unambiguous source
    # so the same preparation can survive one failed linked-summary read and
    # retry that exact summary without a new admission.
    (dialog_root / "DialogReadRetry.2037.mkv").write_bytes(
        b"patch preparation summary retry synthetic media"
    )
    # Task59.1 regression: its own unambiguous source so the Files journey's
    # lost direct analysis can run beside the destination-conflict journey
    # without borrowing (or being refused by) that journey's fixtures.
    (dialog_root / "DialogSearch.2039.mkv").write_bytes(
        b"slice59 live metadata correction synthetic media"
    )
    (dialog_root / "DialogSkip.2041.mkv").write_bytes(b"slice59 live conflict skip synthetic media")
    (dialog_root / "DialogMixed.2042.mkv").write_bytes(b"slice59 mixed decisions synthetic media")
    (dialog_root / "DialogRecognize.2043.mkv").write_bytes(
        b"slice59 recognition decision synthetic media"
    )
    next_problem = dialog_root / "DialogNextBlocker.2053.mkv"
    next_problem.write_bytes(b"slice59 recognition then classification synthetic media")
    (dialog_root / "DialogCandidate.2044.mkv").write_bytes(
        b"slice59 metadata candidate synthetic media"
    )
    (dialog_root / "DialogSkipSibling.2045.mkv").write_bytes(
        b"slice59 skip sibling synthetic media"
    )
    (dialog_root / "DialogLostResponse.2046.mkv").write_bytes(
        b"slice59 lost skip response synthetic media"
    )
    (dialog_root / "DialogLostSibling.2047.mkv").write_bytes(
        b"slice59 lost skip sibling synthetic media"
    )
    (dialog_root / "DialogClassify.2040.mkv").write_bytes(
        b"slice59 live classification decision synthetic media"
    )
    (dialog_root / "DialogDirectLoss.2038.mkv").write_bytes(
        b"slice59 lost direct analysis synthetic media"
    )
    conflict_time = time.time() - 86400
    os.utime(dialog_root / "DialogConflict.2022.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSibling.2023.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogNoMatch.2024.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogFreeze.2020.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPrepAction.2026.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPrepCancel.2048.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPrepCancelFirst.2050.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogBack.2025.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogReconcile.2027.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogUnselected.2028.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogReopen.2029.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSubsetFirst.2030.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSubsetSecond.2031.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPendingOwned.2033.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogPendingSibling.2034.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogRecovery.2036.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogReadRetry.2037.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogDirectLoss.2038.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSearch.2039.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSkip.2041.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogMixed.2042.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogRecognize.2043.mkv", (conflict_time, conflict_time))
    os.utime(next_problem, (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogCandidate.2044.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogSkipSibling.2045.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogLostResponse.2046.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogLostSibling.2047.mkv", (conflict_time, conflict_time))
    os.utime(dialog_root / "DialogClassify.2040.mkv", (conflict_time, conflict_time))
    # PATCH-20261120-2 browser fixture: one dedicated directory with exactly
    # 101 eligible primaries.  Its walk stops at the durable primary bound; one
    # of them is the unambiguous source re-selected for the new small batch.
    primary_limit_root = source_root / "PrimaryLimit"
    primary_limit_root.mkdir(parents=True, exist_ok=True)
    for index in range(100):
        bulk = primary_limit_root / f"Bulk{index:03d}.2011.mkv"
        bulk.write_bytes(b"primary limit bulk synthetic media")
        old_time = time.time() - 86400
        os.utime(bulk, (old_time, old_time))
    limit_file = primary_limit_root / "DialogLimit.2032.mkv"
    limit_file.write_bytes(b"primary limit named synthetic media")
    os.utime(limit_file, (conflict_time, conflict_time))
    # PATCH-20261122-1 browser fixture: one directory with exactly 100 primary
    # files.  Ninety resolve to one unambiguous identity; ten deliberately have
    # no candidate, so one real batch summary carries both a large selected
    # subset and independently explained unselected items.  Two ready names are
    # long/deep on purpose to prove wrapping at 390px without horizontal scroll.
    readability_one_root = source_root / "ReadabilityOne"
    readability_one_root.mkdir(parents=True, exist_ok=True)
    readability_one = readability_one_root / "ReadableOne.2011.mkv"
    readability_one.write_bytes(b"single readability synthetic media")
    os.utime(readability_one, (conflict_time, conflict_time))
    # Task59.1: a separate single-source readiness fixture for the overview and
    # focus journey, so its unconfirmed preparation never owns the file used by
    # the source/target readability assertion.
    readability_dialog_root = source_root / "ReadabilityDialog"
    readability_dialog_root.mkdir(parents=True, exist_ok=True)
    readability_dialog = readability_dialog_root / "ReadableDialog.2011.mkv"
    readability_dialog.write_bytes(b"overview dialog readability synthetic media")
    os.utime(readability_dialog, (conflict_time, conflict_time))
    # Task59.1: one source whose metadata search is refused by the local test
    # Provider and one ready sibling, so the Files overview can prove a real
    # metadata-stage technical failure without inventing a candidate decision.
    provider_failure_root = source_root / "ProviderFailure"
    provider_failure_root.mkdir(parents=True, exist_ok=True)
    (provider_failure_root / "ProviderFail.2011.mkv").write_bytes(
        b"metadata provider failure synthetic media"
    )
    (provider_failure_root / "ProviderReady.2011.mkv").write_bytes(
        b"metadata provider ready sibling synthetic media"
    )
    # One independent failure-only source for the ended read-only summary
    # journey; it shares the ProviderFailure directory but no source ownership
    # with the mixed batch above.
    (provider_failure_root / "ProviderFail.2035.mkv").write_bytes(
        b"metadata provider failure ended summary synthetic media"
    )
    for provider_file in (
        provider_failure_root / "ProviderFail.2011.mkv",
        provider_failure_root / "ProviderReady.2011.mkv",
        provider_failure_root / "ProviderFail.2035.mkv",
    ):
        os.utime(provider_file, (conflict_time, conflict_time))
    readability_ten_root = source_root / "ReadabilityTen"
    readability_ten_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 11):
        readable_ten = readability_ten_root / f"ReadableTen{index:02d}.2011.mkv"
        readable_ten.write_bytes(b"ten readability synthetic media")
        os.utime(readable_ten, (conflict_time, conflict_time))
    readability_root = source_root / "Readability"
    readability_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 89):
        readable = readability_root / f"Readable{index:03d}.2011.mkv"
        readable.write_bytes(b"manual organize readability synthetic media")
        os.utime(readable, (conflict_time, conflict_time))
    detail_paging_root = source_root / "ReadabilityDetailPaging"
    detail_paging_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 22):
        detail_source = detail_paging_root / f"Readable{index:03d}.2011.mkv"
        detail_source.write_bytes(b"task detail continuation synthetic media")
        os.utime(detail_source, (conflict_time, conflict_time))
    deep_readability_root = readability_root / "这是一个非常深的目录名称 用于验证长路径换行与可读性"
    deep_readability_root.mkdir(parents=True, exist_ok=True)
    for long_name in (
        "这是一个非常长的中文电影文件名 用于验证窄屏排版是否正确显示完整标题.2011.mkv",
        "An Extremely Long English Movie Filename For Readability Verification.2011.mkv",
    ):
        long_file = deep_readability_root / long_name
        long_file.write_bytes(b"long readability synthetic media")
        os.utime(long_file, (conflict_time, conflict_time))
    unmatched_root = readability_root / "Unmatched"
    unmatched_root.mkdir(parents=True, exist_ok=True)
    for index in range(1, 11):
        unmatched = unmatched_root / f"Unmatched{index:03d}.2011.mkv"
        unmatched.write_bytes(b"unmatched readability synthetic media")
        os.utime(unmatched, (conflict_time, conflict_time))
    # The managed definition's own reviewed scope.  It stays empty: the
    # Scheduler only *admits* the occurrence, so the fixture needs a real
    # ResourceLibrary-relative directory and no media of its own.  Adding a file
    # here would silently enter the manifest of any definition scoped at the
    # library root.
    (source_root / SCHEDULED_SCOPE).mkdir(parents=True, exist_ok=True)

    document = json.loads(
        (REPO_ROOT / "config" / "strategy.example.json").read_text(encoding="utf-8")
    )
    # The resident Worker opens the runtime Task database from the resolved
    # configuration's own ``databasePath``, so the managed bootstrap store and
    # the runtime rows must be the same SQLite file — exactly the production
    # shape.  Keeping them apart would make the Worker read a different database
    # than the browser and silently invalidate every Worker-driven journey.
    document["persistence"]["databasePath"] = str(database)
    document["storages"][0]["rootPath"] = str(source_root)
    document["storages"][1]["rootPath"] = str(destination_root)
    document["storages"].append(
        {
            "id": "incoming-storage",
            "name": "Incoming storage",
            "type": "local",
            "rootPath": str(incoming_root),
            "enabled": True,
        }
    )
    document["resourceLibraries"][0]["storagePath"] = ""
    document["resourceLibraries"][0]["displayRootPath"] = str(source_root)
    document["mediaLibraries"][0]["rootPath"] = "Movies"
    if include_cross_storage_destinations:
        document["resourceLibraries"].append(
            {
                "id": "destination",
                "name": "Destination",
                "storageId": "media-target",
                "storagePath": "",
                "enabled": True,
                "extensions": ["mkv", "txt"],
            }
        )
        document["mediaLibraries"].append(
            {
                "id": "archive",
                "name": "Archive",
                "storageId": "source-storage",
                "rootPath": "Archive",
            }
        )
        (source_root / "Archive").mkdir(parents=True, exist_ok=True)

    document["resourceLibraries"].append(
        {
            "id": "retirement",
            "name": "Retirement stability",
            "storageId": "source-storage",
            "storagePath": "Retirement",
            "enabled": True,
            "extensions": ["mkv"],
            "stability": {
                "minimumAgeSeconds": 0,
                "modifiedThresholdSeconds": 0,
                "stableSizeDurationSeconds": 3,
            },
        }
    )
    # Task49.1 browser fixture: a real whole-library source whose storagePath is
    # non-empty.  The run-once producer must persist ``Incoming`` (not
    # ``Incoming/``) and the Worker must execute the actual file.
    document["resourceLibraries"].append(
        {
            "id": "incoming",
            "name": "Incoming library",
            "storageId": "incoming-storage",
            "storagePath": "Incoming",
            "enabled": True,
            "extensions": ["mkv"],
            "stability": {
                "minimumAgeSeconds": 0,
                "modifiedThresholdSeconds": 0,
                "stableSizeDurationSeconds": 0,
            },
        }
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "incoming-library",
            "priority": 151,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "incoming"},
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    # PATCH-20261111-1: the dedicated YearProbe source resolves through its own
    # pinned rule, so the Files dialog journey reaches the real Metadata
    # correction card without touching any other fixture's recognition.
    add_recognition_match(
        document,
        "A",
        {
            "id": "year-probe-video",
            "priority": 122,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/YearProbe/"},
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    # Exercise real metadata review and recovery on both problem-file pages.
    add_recognition_match(
        document,
        "C",
        {
            "id": "paged-metadata-video",
            "priority": 122,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {
                        "field": "path",
                        "operator": "contains",
                        "value": "/TaskCenter/PagedMetadata/",
                    },
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    # PATCH-20261120-1: the dedicated SeasonProbe source resolves through its
    # own RecognitionType and a two-request TV Metadata policy, so the first
    # automatic analysis can verify neither same-title candidate within the
    # request budget and the real browser journey reaches the bounded candidate
    # choice, the deliberate wrong-candidate Season mismatch and the prefilled
    # correction form without touching any other fixture's rules.
    document["metadataPolicies"].append(
        {
            "id": "S",
            "name": "Season probe TV",
            "providerId": "tmdb",
            "mediaQueryType": "tv",
            "language": "zh-CN",
            "region": "CN",
            "maxProviderRequests": 2,
            "maxCandidateEnrichments": 2,
        }
    )
    document["recognitionConfigurations"].append(
        {
            "id": "season-probe",
            "name": "Season probe",
            "metadataPolicy": "S",
            "namingPolicy": "B",
            "classificationPolicy": "B",
            "organizePolicy": "A",
            "mediaLibraryId": "tv",
            "matches": [],
        }
    )
    add_recognition_match(
        document,
        "season-probe",
        {
            "id": "season-probe-video",
            "priority": 122,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/SeasonProbe/"},
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    # RO-2/AC-16: a Files 整理 selection resolves each source's RecognitionType
    # through the *pinned* RecognitionRule.  A library whose sources are meant to
    # be organized therefore publishes its own rule here, exactly like a real
    # configured library; a source with no matching rule is now its own native
    # Recognition problem instead of being forced into the first configured type.
    add_recognition_match(
        document,
        "A",
        {
            "id": "retirement-library",
            "priority": 150,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "retirement"},
                    {
                        "field": "extension",
                        "operator": "in",
                        "value": ["mkv", "mp4"],
                    },
                ],
            },
        },
    )
    # RO-2/AC-16: a Files 整理 selection resolves each source's RecognitionType
    # through the *pinned* RecognitionRule, so the ordinary Files journey fixtures
    # publish their own video rule here exactly like a real configured library.  It
    # is deliberately narrow: the native recovery fixtures are reached through the
    # analysis-only `/files/organize` preparation, whose DryRun continuation applies
    # an operator-recognised type and therefore requires an *unrecognized* rule
    # outcome.  A broad rule would make that legal manual selection impossible.
    add_recognition_match(
        document,
        "A",
        {
            "id": "files-journey-video",
            "priority": 120,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "filename",
                        "operator": "regex",
                        "value": (
                            "^(?:One|Two|Three|Four|Ninth|Tenth|Eleventh|"
                            "Thirteenth|Fourteenth)\\.[0-9]{4}\\.(?:mkv|mp4)$"
                        ),
                    },
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "dialog-journey-video",
            "priority": 121,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "filename",
                        "operator": "regex",
                        "value": (
                            r"^Dialog(?:[0-9]{2}\.2011|Unknown\.2021|Conflict\.2022|Sibling\.2023|Back\.2025|Reconcile\.2027|Unselected\.2028|Reopen\.2029|SubsetFirst\.2030|SubsetSecond\.2031|PendingOwned\.2033|PendingSibling\.2034|DirectLoss\.2038)\.mkv$"
                        ),
                    },
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "dialog-slice59-video",
            "priority": 121,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "filename",
                        "operator": "regex",
                        "value": (
                            r"^Dialog(?:Search\.2039|Skip\.2041|Mixed\.2042"
                            r"|Candidate\.2044|SkipSibling\.2045"
                            r"|LostResponse\.2046|LostSibling\.2047)\.mkv$"
                        ),
                    },
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "primary-limit-video",
            "priority": 123,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "path",
                        "operator": "contains",
                        "value": "/PrimaryLimit/",
                    },
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "provider-failure-video",
            "priority": 124,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "path",
                        "operator": "contains",
                        "value": "/ProviderFailure/",
                    },
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    add_recognition_match(
        document,
        "A",
        {
            "id": "readability-video",
            "priority": 124,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "path",
                        "operator": "contains",
                        "value": "/Readability",
                    },
                    {"field": "extension", "operator": "in", "value": ["mkv"]},
                ],
            },
        },
    )
    document["organizePolicies"][0]["attachments"] = {"enabled": True}
    # A real COPY+Rename policy.  COPY is the exact shape in which a verified
    # success leaves the source file in place, so a repeated execution of the
    # same source is visible as a *second* destination file instead of hiding
    # behind a vanished source.
    copy_policy = dict(document["organizePolicies"][0])
    copy_policy.update({"id": "copy-fixture", "operation": "COPY", "conflictStrategy": "rename"})
    document["organizePolicies"].append(copy_policy)
    document["recognitionConfigurations"].append(
        {
            "id": "copy-fixture",
            "name": "Copy fixture",
            "metadataPolicy": "C",
            "namingPolicy": "A",
            "classificationPolicy": "A",
            "organizePolicy": "copy-fixture",
            "mediaLibraryId": "movies",
            "matches": [],
        }
    )
    # The comparison scope of the full-budget recovery proof resolves to the COPY
    # fixture type, so a confirmed recovery really copies: a repeated execution
    # of the same source is then observable as a second destination file.
    add_recognition_match(
        document,
        "copy-fixture",
        {
            "id": "copy-fixture-library",
            "priority": 150,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/FullBudget/"},
                    {
                        "field": "extension",
                        "operator": "in",
                        "value": ["mkv", "mp4"],
                    },
                ],
            },
        },
    )
    # The mixed-scope recovery proof also resolves to the COPY fixture type, so
    # a completed `Left` is visible as a destination copy while `Right` keeps
    # its own legal remaining work.
    add_recognition_match(
        document,
        "copy-fixture",
        {
            "id": "copy-fixture-mixed-library",
            "priority": 150,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/MixedScope/"},
                    {
                        "field": "extension",
                        "operator": "in",
                        "value": ["mkv", "mp4"],
                    },
                ],
            },
        },
    )
    overwrite_policy = dict(document["organizePolicies"][0])
    overwrite_policy.update({"id": "overwrite-fixture", "conflictStrategy": "overwrite"})
    document["organizePolicies"].append(overwrite_policy)
    document["recognitionConfigurations"].append(
        {
            "id": "overwrite-fixture",
            "name": "Overwrite fixture",
            "metadataPolicy": "C",
            "namingPolicy": "A",
            "classificationPolicy": "A",
            "organizePolicy": "overwrite-fixture",
            "mediaLibraryId": "movies",
            "matches": [],
        }
    )
    # Slice59 mixed Files decisions: an enabled classification rule that
    # cannot match the probe's own metadata keeps the real engine outcome
    # unclassified while publishing that rule as the operator's grounded
    # choice.  The probe source resolves through its own pinned type, so no
    # other fixture's classification changes.
    document["classificationPolicies"].append(
        {
            "id": "classify-probe",
            "name": "Classification probe",
            "rules": [
                {
                    "id": "classify-probe-choice",
                    "name": "Probe documentary library",
                    "priority": 100,
                    "conditions": {
                        "mediaType": ["movie"],
                        "genres": ["Documentary"],
                    },
                    "result": {
                        "path": ["Movies", "Probe"],
                    },
                }
            ],
        }
    )
    document["recognitionConfigurations"].append(
        {
            "id": "classify-probe",
            "name": "Classification probe",
            "metadataPolicy": "A",
            "namingPolicy": "A",
            "classificationPolicy": "classify-probe",
            "organizePolicy": "A",
            "mediaLibraryId": "movies",
            "matches": [],
        }
    )
    add_recognition_match(
        document,
        "classify-probe",
        {
            "id": "classify-probe-video",
            "priority": 124,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {
                        "field": "resource_library_id",
                        "operator": "equals",
                        "value": "source",
                    },
                    {
                        "field": "filename",
                        "operator": "equals",
                        "value": "DialogClassify.2040.mkv",
                    },
                ],
            },
        },
    )
    # The single supported remote-organize admission is only reachable with the
    # explicit execute intent, the enabled checked switch and a one-shot
    # execution authorization.  The harness enables the checked switch here so
    # the same supported entry the acceptance evidence uses can seed the
    # pending pre-Task Job, while admission still requires its own issued
    # token (see ``seed``).
    # The delivery journey needs the outbox row a settled Task really writes.
    # The fixture publishes its Webhook as enabled through the ordinary checked
    # draft/activate path, exactly like any other configured definition, so the
    # Task kernel's post-commit publication is the only producer.  The harness
    # sends no external HTTP, so that row stays honestly pending until the
    # dead-letter journey runs the production Notification Worker over a local
    # transport.  The example already carries the current root-level
    # Webhook section and subscribes to its current Task lifecycle events.
    document["webhooks"][0]["enabled"] = True
    # One managed definition whose scope is exactly the fixture's scheduled
    # review scope.  The harness Scheduler tick emits its one real due
    # occurrence at seed time, which is where the definition-pinned pending Job
    # and its scheduled-trigger evidence come from.  No second scheduling
    # mechanism and no hand-written definition pin are introduced.
    document["automationTaskDefinitions"] = [
        {
            "id": SCHEDULED_DEFINITION_ID,
            "name": "Harness scheduled review",
            "enabled": True,
            "resourceLibraryId": "source",
            "sourceScope": SCHEDULED_SCOPE,
            "mode": "automatic-organization",
            "intervalSeconds": 3600.0,
            "itemLimit": 5,
        },
        {
            # The remaining-scope continuation fixture's own reviewed scope.  A
            # mutation-authorized continuation re-checks the published Enabled
            # definition and the current configured permission, so the fixture
            # uses the real production shape.
            "id": CONTINUATION_DEFINITION_ID,
            "name": "Harness continuation review",
            "enabled": True,
            "resourceLibraryId": "source",
            "sourceScope": CONTINUATION_SCOPE,
            "mode": "automatic-organization",
            "intervalSeconds": 3600,
            "itemLimit": 2,
        },
    ]

    if document_mutator is not None:
        document_mutator(document)
    configuration_repository = SQLiteConfigurationRepository(database)
    configuration_service = ManagedConfigurationService(
        configuration_repository,
        bootstrap_database_path=str(database),
        bootstrap_document=document,
    )
    objects = ConfigurationObjectService(
        configuration_service,
    )
    draft = configuration_service.import_draft(document, actor="harness")
    validated = configuration_service.validate(draft.revision_id, actor="harness")
    for storage_id in ("source-storage", "media-target", "incoming-storage"):
        checked = objects.storage_check(
            validated.revision_id,
            storage_id=storage_id,
            expected_version=validated.version,
            expected_digest=validated.digest,
            actor="harness",
        )
        if checked.status is not ConfigurationStorageCheckStatus.PASSED:
            raise RuntimeError(f"temporary Storage check failed for {storage_id}")
    strategy = objects.recognition_strategy_test(
        validated.revision_id,
        expected_version=validated.version,
        expected_digest=validated.digest,
        actor="harness",
        resource_library_id="source",
        synthetic_path="Example.Movie.2024.1080p.mkv",
    )
    if strategy.status is not ConfigurationStrategyTestStatus.COMPLETED:
        raise RuntimeError("temporary recognition strategy test did not complete")
    destination = objects.destination_precheck(
        validated.revision_id,
        expected_version=validated.version,
        expected_digest=validated.digest,
        actor="harness",
        recognition_type="C",
        sample={
            "title": "One",
            "mediaType": "movie",
            "year": 2001,
            "genres": ["Animation"],
            "countries": ["JP"],
            "extension": "mkv",
        },
    )
    if destination.status is not ConfigurationDestinationPrecheckStatus.COMPLETED:
        raise RuntimeError("temporary destination precheck did not complete")
    active = objects.activate_checked(
        validated.revision_id,
        expected_version=validated.version,
        actor="harness",
    )
    runtime = with_managed_snapshot(
        load_managed_runtime_configuration(
            active.document,
            bootstrap_database_path=str(database),
        ),
        snapshot_id=active.revision_id,
        digest=active.digest,
        version=active.version,
    )
    repository = SQLiteTaskRepository(database)
    seed_web_accounts(repository)
    # The fixture records one real observation of the configured scope so a
    # stability policy with a non-zero interval can be proven on a later read.
    scan = StorageScanner(
        runtime.create_storages(),
        clock=lambda: datetime.now(UTC) + timedelta(hours=2),
    ).scan(runtime.resource_libraries[0])
    if scan.status != "completed":
        raise RuntimeError("temporary ResourceLibrary scan did not complete")
    # Fresh sources are created after compatibility fixture indexing.
    retirement_root = source_root / "Retirement"
    retirement_root.mkdir(exist_ok=True)
    for name in ("Thirteenth.2013.mkv", "Fourteenth.2014.mkv"):
        fresh = retirement_root / name
        fresh.write_bytes(b"fresh retirement source")
        old = time.time() - 86400
        os.utime(fresh, (old, old))
    (retirement_root / "Downloading.mkv.part").write_bytes(b"temporary")
    registry = MetadataProviderRegistry(
        (
            _ProviderFailureMetadataProvider(
                (
                    MediaCandidate(
                        "tmdb",
                        "101",
                        MediaType.MOVIE,
                        "One",
                        year=2001,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "102",
                        MediaType.MOVIE,
                        "Two",
                        year=2002,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "103",
                        MediaType.MOVIE,
                        "Three",
                        year=2003,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "104",
                        MediaType.MOVIE,
                        "Four",
                        year=2004,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "113",
                        MediaType.MOVIE,
                        "Thirteenth",
                        year=2013,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "114",
                        MediaType.MOVIE,
                        "Fourteenth",
                        year=2014,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "120",
                        MediaType.MOVIE,
                        "Incoming",
                        year=2020,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "105",
                        MediaType.MOVIE,
                        "Five",
                        year=2005,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The authority-refusal fixture's own remaining sources, so
                    # its exact Preview really produces an actionable plan.
                    MediaCandidate(
                        "tmdb",
                        "107",
                        MediaType.MOVIE,
                        "Seven",
                        year=2007,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "108",
                        MediaType.MOVIE,
                        "Eight",
                        year=2008,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The full-budget recovery fixture's own sources: its one
                    # recorded-but-undecided item must resolve to an actionable
                    # plan, and the newcomer written after admission must never
                    # borrow that item's unit.
                    MediaCandidate(
                        "tmdb",
                        "230",
                        MediaType.MOVIE,
                        "FullBudgetLeft",
                        year=2005,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The mixed-scope recovery fixture's own sources, so both
                    # frozen sources resolve to actionable plans and a completed
                    # `Left` is observable as a destination copy.
                    MediaCandidate(
                        "tmdb",
                        "231",
                        MediaType.MOVIE,
                        "MixedLeft",
                        year=2005,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "232",
                        MediaType.MOVIE,
                        "MixedRight",
                        year=2006,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The RO-2 sibling-independence proof's own sources, so a
                    # real MOVE of one never consumes another journey's media.
                    MediaCandidate(
                        "tmdb",
                        "109",
                        MediaType.MOVIE,
                        "Ninth",
                        year=2009,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "110",
                        MediaType.MOVIE,
                        "Tenth",
                        year=2010,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The RO-2 new-source ambiguity proof's own tied candidates:
                    # two equally-ranked identities for one brand-new source, so
                    # the preparation must ground both and require an explicit
                    # same-page choice before anything can execute.
                    MediaCandidate(
                        "tmdb",
                        "111",
                        MediaType.MOVIE,
                        "Eleventh",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "911",
                        MediaType.MOVIE,
                        "Eleventh",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # The opened-summary/subset-admission proof's own pair, so
                    # its real MOVE never consumes another journey's media.
                    MediaCandidate(
                        "tmdb",
                        "115",
                        MediaType.MOVIE,
                        "Fifteenth",
                        year=2015,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "116",
                        MediaType.MOVIE,
                        "Sixteenth",
                        year=2016,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Slice53's ten per-file decisions: two equally-ranked
                    # identities for each brand-new source, so the Files card
                    # must ground both and wait for the operator's own save.
                    *(
                        MediaCandidate(
                            "tmdb",
                            provider_id,
                            MediaType.MOVIE,
                            f"Dialog{index:02d}",
                            year=2011,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for index in range(1, 11)
                        for provider_id in (f"5{index:02d}", f"6{index:02d}")
                    ),
                    # The unknown-admission source resolves to one identity
                    # and is ready without an extra operator decision.
                    MediaCandidate(
                        "tmdb",
                        "701",
                        MediaType.MOVIE,
                        "DialogUnknown",
                        year=2021,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "702",
                        MediaType.MOVIE,
                        "DialogConflict",
                        year=2022,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "703",
                        MediaType.MOVIE,
                        "DialogSibling",
                        year=2023,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "704",
                        MediaType.MOVIE,
                        "DialogRename",
                        year=2024,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "705",
                        MediaType.MOVIE,
                        "DialogFreeze",
                        year=2020,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "706",
                        MediaType.MOVIE,
                        "DialogPrepAction",
                        year=2026,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "719",
                        MediaType.MOVIE,
                        "DialogPrepCancel",
                        year=2048,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "735",
                        MediaType.MOVIE,
                        "DialogPrepCancelFirst",
                        year=2050,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "710",
                        MediaType.MOVIE,
                        "DialogRecovery",
                        year=2036,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "711",
                        MediaType.MOVIE,
                        "DialogReadRetry",
                        year=2037,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Task59.1: one unambiguous identity, so the Files direct
                    # analysis correction is the only decision this source
                    # needs and no other journey's media is borrowed.
                    MediaCandidate(
                        "tmdb",
                        "718",
                        MediaType.MOVIE,
                        "DialogDirectLoss",
                        year=2038,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Slice59 mixed Files decisions: the search fixture has
                    # no automatic candidate under its parsed title, and the
                    # classification fixture resolves to one identity while
                    # its pinned ClassificationPolicy has no automatically
                    # matching rule.
                    MediaCandidate(
                        "tmdb",
                        "720",
                        MediaType.MOVIE,
                        "CorrectedSearch",
                        year=2039,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "721",
                        MediaType.MOVIE,
                        "DialogClassify",
                        year=2040,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "722",
                        MediaType.MOVIE,
                        "DialogSkip",
                        year=2041,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "723",
                        MediaType.MOVIE,
                        "DialogMixed",
                        year=2042,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "724",
                        MediaType.MOVIE,
                        "DialogRecognize",
                        year=2043,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "753",
                        MediaType.MOVIE,
                        "DialogNextBlocker",
                        year=2053,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "725",
                        MediaType.MOVIE,
                        "DialogCandidate",
                        year=2044,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "726",
                        MediaType.MOVIE,
                        "DialogCandidate",
                        year=2044,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "727",
                        MediaType.MOVIE,
                        "DialogSkipSibling",
                        year=2045,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "728",
                        MediaType.MOVIE,
                        "DialogLostResponse",
                        year=2046,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "729",
                        MediaType.MOVIE,
                        "DialogLostSibling",
                        year=2047,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Slice53 cancelled-Back state regression: two equally
                    # ranked identities, so the current file keeps a real
                    # unsaved choice until the operator saves it.
                    *(
                        MediaCandidate(
                            "tmdb",
                            provider_id,
                            MediaType.MOVIE,
                            "DialogBack",
                            year=2025,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for provider_id in ("707", "708")
                    ),
                    # Slice53 A53-01 reconciliation pair: one unambiguous
                    # identity each, so both sources are ready without an
                    # extra operator decision.
                    MediaCandidate(
                        "tmdb",
                        "709",
                        MediaType.MOVIE,
                        "DialogReconcile",
                        year=2027,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "710",
                        MediaType.MOVIE,
                        "DialogUnselected",
                        year=2028,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # Slice56.1 B56-01: one identity, ready without an extra
                    # operator decision, for the reopened Task Center proof.
                    MediaCandidate(
                        "tmdb",
                        "711",
                        MediaType.MOVIE,
                        "DialogReopen",
                        year=2029,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "712",
                        MediaType.MOVIE,
                        "DialogSubsetFirst",
                        year=2030,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "713",
                        MediaType.MOVIE,
                        "DialogSubsetSecond",
                        year=2031,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # PATCH-20261122-1 B-01: two unambiguous identities for the
                    # still-owned source and its new sibling.
                    MediaCandidate(
                        "tmdb",
                        "715",
                        MediaType.MOVIE,
                        "DialogPendingOwned",
                        year=2033,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "716",
                        MediaType.MOVIE,
                        "DialogPendingSibling",
                        year=2034,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # PATCH-20261120-2: the retained source re-selected in the
                    # new small batch resolves to one unambiguous identity.
                    MediaCandidate(
                        "tmdb",
                        "714",
                        MediaType.MOVIE,
                        "DialogLimit",
                        year=2032,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    # PATCH-20261122-1: ninety readable primaries plus two long
                    # names resolve to one identity each.  The ten Unmatched
                    # files intentionally have no candidate, so the same real
                    # plan exposes a 90/10 selected-vs-unselected batch summary.
                    *(
                        MediaCandidate(
                            "tmdb",
                            f"82{index:03d}",
                            MediaType.MOVIE,
                            f"Readable{index:03d}",
                            year=2011,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for index in range(1, 89)
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82101",
                        MediaType.MOVIE,
                        "这是一个非常长的中文电影文件名 用于验证窄屏排版是否正确显示完整标题",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82102",
                        MediaType.MOVIE,
                        "An Extremely Long English Movie Filename For Readability Verification",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82103",
                        MediaType.MOVIE,
                        "ReadableOne",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82104",
                        MediaType.MOVIE,
                        "ReadableDialog",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    MediaCandidate(
                        "tmdb",
                        "82105",
                        MediaType.MOVIE,
                        "ProviderReady",
                        year=2011,
                        genres=("Animation",),
                        countries=("JP",),
                    ),
                    *(
                        MediaCandidate(
                            "tmdb",
                            f"8211{index}",
                            MediaType.MOVIE,
                            f"ReadableTen{index:02d}",
                            year=2011,
                            genres=("Animation",),
                            countries=("JP",),
                        )
                        for index in range(1, 11)
                    ),
                )
            ),
        )
    )
    config_path = root / "harness-config.json"
    config_path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    managed = ManagedHarnessContext(
        root=root,
        configuration_repository=configuration_repository,
        configuration_service=configuration_service,
        bootstrap_document=document,
        active=active,
        runtime=runtime,
        config_path=config_path,
        metadata_registry=registry,
    )
    api = build_api(
        repository,
        managed=managed,
        storage_adapters=storage_adapters,
    )
    return repository, managed, api


class AppState:
    """The swap-able runtime objects; restart replaces both under one lock."""

    def __init__(
        self,
        database: Path,
        *,
        repository: SQLiteTaskRepository,
        api: MediaFlowApi,
        managed: ManagedHarnessContext,
        storage_adapters: dict[str, object] | None = None,
    ) -> None:
        self._database = database
        #: The Active Storage adapters this isolated harness serves.  A restart
        #: rebuilds the API object over the same durable rows, so the same
        #: adapters must be re-bound; otherwise the reopened API would serve
        #: different Storage than the fixture it just admitted work against.
        self.storage_adapters = storage_adapters
        self._lock = threading.Lock()
        self._manual_lock = threading.Lock()
        self._pipeline_lock = threading.Lock()
        self._inventory_poll_lock = threading.Lock()
        self.repository = repository
        self.api = api
        self.managed = managed
        self.manual_run: dict[str, str] | None = None
        self.pipeline_run: dict[str, str] | None = None
        self.recovery_run: dict[str, str] | None = None
        self.recovery_runs: dict[str, dict[str, str]] = {}
        self.recovery_batch_run: dict[str, object] | None = None
        self.recovery_batch_summary_run: dict[str, object] | None = None
        self.task_center_problems: dict[str, object] | None = None
        self.task_center_problem_page: dict[str, object] | None = None
        self.inventory_poll_population: dict[str, object] | None = None
        self.time_filter_population: dict[str, object] | None = None
        #: The real resident cadence consumers the settings proof starts.
        self.resident_consumers: tuple[_HarnessResidentConsumer, ...] | None = None
        #: One-shot synchronization for the real freeze→analysis race: the
        #: Worker publishes the frozen preparation and waits here until the
        #: browser journey has observed that durable stage. Test infrastructure
        #: only; it never writes or invents product state.
        self.preparation_freeze_gate: dict[str, threading.Event] | None = None
        #: One-shot synchronization for the primary-limit preparation's
        #: durable walk publication and its Task settlement.  The walk and the
        #: Task's terminal pair are separate commits; holding the real
        #: settlement here lets the browser observe both through ordinary
        #: reads. Test infrastructure only; it writes no product state.
        self.primary_limit_settlement_gate: dict[str, threading.Event] | None = None
        #: One-shot network boundary for a lost Execute response whose real
        #: request reaches admission only after the browser's read-only checks.
        self.execute_admission_gate: dict[str, threading.Event] | None = None
        #: One held Notification Worker attempt for the delivery ownership race.
        self.held_delivery_attempt: dict[str, object] | None = None

    @property
    def database(self) -> Path:
        return self._database

    def restart(self) -> None:
        """Close and reopen the runtime database + API over the same file.

        Durable rows, pins, links and Worker registration survive exactly as
        they do across a process restart of the resident services.
        """

        with self._lock:
            self.repository.close()
            self.repository = SQLiteTaskRepository(self._database)
            self.api = build_api(
                self.repository,
                managed=self.managed,
                storage_adapters=self.storage_adapters,
            )
            # The registered Worker's heartbeat must stay claimable across a
            # harness restart; a real resident worker heartbeats continuously.
            worker = (
                self.repository.get_worker(WORKER_ID)
                if hasattr(self.repository, "get_worker")
                else None
            )
            if worker is not None:
                self.repository.heartbeat_worker(WORKER_ID, datetime.now(UTC))


#: The definition identity the real-Python Automation lifecycle proof drives.
AUTOMATION_LIFECYCLE_DEFINITION_ID = "harness-automation"


def harness_definition_id(state: AppState, requested: str | None = None) -> str | None:
    """Resolve the definition a bounded harness control operates on.

    The browser now generates a cryptographic definition ID, so legacy harness
    proofs pass the exact created identity (or use the fixture's retained
    constant). When neither applies, the only active definition is the
    unambiguous target; an empty Active population returns None instead of
    guessing.
    """

    if requested:
        return requested
    active = state.managed.configuration_service.active()
    if active is None:
        return None
    ids = [
        str(item.get("id"))
        for item in active.document.get("automationTaskDefinitions", [])
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    ]
    if AUTOMATION_LIFECYCLE_DEFINITION_ID in ids:
        return AUTOMATION_LIFECYCLE_DEFINITION_ID
    return ids[0] if ids else None


#: The unpublished name a harness successor Draft carries for the corrupt
#: retained-history proof. It must never appear as the removed definition's
#: published history.
AUTOMATION_LIFECYCLE_DRAFT_NAME = "NEVER PUBLISHED browser draft"


#: The managed definition of the inventory's scheduled-trigger fixture and the
#: exact ResourceLibrary-relative scope it reviews.  The Scheduler emits its
#: occurrence; no database edit fakes the pinned Job.
SCHEDULED_DEFINITION_ID = "harness-scheduled"
SCHEDULED_SCOPE = "Scheduled"

STATE: AppState | None = None


def wsgi_request(
    app,
    method: str,
    path: str,
    *,
    query: str = "",
    body: dict | None = None,
    token: str = HARNESS_TOKEN,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict]:
    payload = json.dumps(body).encode("utf-8") if body is not None else b""
    statuses: list[str] = []
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path,
        "QUERY_STRING": query,
        "CONTENT_LENGTH": str(len(payload)),
        "REMOTE_ADDR": "127.0.0.1",
        "HTTP_AUTHORIZATION": f"Bearer {token}",
        "wsgi.input": io.BytesIO(payload),
    }
    for name, value in (headers or {}).items():
        key = "HTTP_" + name.upper().replace("-", "_")
        environ[key] = value
    raw = b"".join(app(environ, lambda status, headers: statuses.append(status)))
    return int(statuses[0].split()[0]), json.loads(raw)


def seed(
    repository: SQLiteTaskRepository,
    api: MediaFlowApi,
    managed: ManagedHarnessContext | None = None,
) -> tuple[SQLiteTaskRepository, MediaFlowApi]:
    """Create one deterministic run population through real producers."""

    # 2. A definition-pinned Job the way the Scheduler admits one: one real due
    #    occurrence is emitted by the production Scheduler over the checked
    #    Active definitions, so the scheduled trigger carries real admission
    #    evidence instead of a hand-written row.
    now = datetime.now(UTC)
    if managed is not None:
        emitted = run_scheduled_definition_tick(managed, repository)
        if not emitted:
            raise SystemExit("harness: scheduled definition occurrence was not emitted")

    # 3. Standalone durable Tasks through the production coordinator.
    coordinator = PersistentTaskCoordinator(repository, repository)
    # A real admitted organizing Task keeps its execution intent: this stands
    # for an admitted run (a Files admission / confirmed execution / Automation
    # occurrence), which is exactly what the Task Center population lists.
    coordinator.create(
        "organize",
        execute_authorized=True,
        scope_path="Movies/Harness",
    )
    failed_task = coordinator.create(
        "manual_organize",
        execute_authorized=True,
        scope_path="Movies/Harness/Failed",
    )
    # The Task ends FAILED after one bounded item failed before the rest, and
    # its admission counters describe the full durable item population the
    # detail journey reads, so the progress facts and the Task facts agree.
    repository.update_task(
        dataclasses.replace(
            failed_task,
            status=PersistentTaskStatus.FAILED,
            completed_at=now + timedelta(seconds=2),
            total_items=len(RICH_ITEMS),
            completed_items=2,
            failed_items=1,
        )
    )
    # 4. The rich selected-run detail population (RO-3) on that same real
    #    Task: items, Results, operational logs and captured evidence, every
    #    row written through its producer's own repository write path.
    seed_run_detail_population(repository, failed_task, now)
    return repository, api


def admit_harness_organize_task(
    repository: SQLiteTaskRepository,
    managed: ManagedHarnessContext | None,
    *,
    actor: str = "harness",
    scope_path: str | None = None,
):
    """Admit one organizing Task through the shared current kernel."""

    from mediaflow.application.task_scheduling import build_scheduled_task_admission
    from mediaflow.domain.task_persistence import RunDisplayContext
    from mediaflow.domain.task_scheduling import TaskTrigger

    active = managed.active if managed is not None else None
    snapshot_id = getattr(active, "revision_id", None)
    snapshot_digest = getattr(active, "digest", None)
    task, state = build_scheduled_task_admission(
        "organize",
        execute_authorized=True,
        trigger=TaskTrigger.MANUAL,
        principal=actor,
        scope_path=scope_path,
        item_limit=1,
        configuration_snapshot_id=snapshot_id,
        configuration_snapshot_digest=snapshot_digest,
        require_configuration_snapshot=snapshot_id is not None,
        now=datetime.now(UTC),
    )
    repository.admit_scheduled_task(
        task,
        state,
        capacity=(managed.runtime.automation_maximum_active_jobs if managed is not None else 100),
        display=RunDisplayContext(source_scope=None, origin_kind="remote-organize"),
    )
    return task


def run_scheduled_definition_tick(
    managed: ManagedHarnessContext, repository: SQLiteTaskRepository
) -> tuple[str, ...]:
    """Emit one real due occurrence of the fixture's managed definition.

    The Scheduler assembly is the resident one: the same ``IntervalScheduler``
    with the checked Active snapshot resolver, the Active's own
    ``automation_task_definitions`` and ResourceLibrary identities, and the
    repository the runtime Task store uses.  The emitted Job and its occurrence
    row are the production write path, never a fabricated definition pin.
    """

    from mediaflow.application.automation import IntervalScheduler
    from mediaflow.domain.automation import SchedulerConfigurationSnapshot

    active = managed.configuration_service.active()
    if active is None:
        raise RuntimeError("harness: scheduled fixture has no Active configuration")
    runtime = managed.runtime
    # Only the inventory's own scheduled definition is due here.  The Active may
    # publish further managed definitions (for example the continuation fixture's
    # definition-bound occurrence, which the continuation journey admits through
    # its own live intent), and emitting them here would change the deterministic
    # four-run population this fixture exists to prove.
    due_definitions = tuple(
        value
        for value in runtime.automation_task_definitions
        if value.definition_id == SCHEDULED_DEFINITION_ID
    )
    scheduler = IntervalScheduler(
        repository,
        configuration_snapshot_resolver=lambda: SchedulerConfigurationSnapshot(
            active.revision_id,
            active.digest,
            runtime.automation_maximum_active_jobs,
            due_definitions,
            active.version,
            tuple(item.library_id for item in runtime.resource_libraries),
            tuple(item.library_id for item in runtime.resource_libraries if item.enabled),
        ),
    )
    return tuple(task.task_id for task in scheduler.tick())


def seed_time_filter_population(state: AppState) -> dict[str, object]:
    """Create a deterministic local-day population for the time-filter journey.

    Every row is a real organizing Task admitted by the production coordinator
    and then re-timed through the repository's own Task update path (the same
    durable ``created_at`` the read model compares). The three groups sit on
    three adjacent local calendar days so the browser can prove a full-day
    range, both single-sided ranges, cross-day ordering and a page boundary
    without inventing a product entry or filtering client-side.
    """

    with state._lock:
        if state.time_filter_population is not None:
            return dict(state.time_filter_population)
        # Resolve the local calendar through the system rules for that date,
        # so a DST change between now and the fixture day cannot shift the
        # browser's selected local day.
        local_today = datetime.now().astimezone().date()
        target_day = local_today - timedelta(days=7)
        previous_day = target_day - timedelta(days=1)
        next_day = target_day + timedelta(days=1)
        day_start = datetime.combine(target_day, datetime_time.min).astimezone()
        day_end = datetime.combine(target_day, datetime_time.max).astimezone()
        coordinator = PersistentTaskCoordinator(state.repository, state.repository)
        task_ids: list[str] = []
        for index in range(23):
            if index == 0:
                created_at = day_start
            elif index == 22:
                created_at = day_end
            else:
                created_at = day_start + timedelta(hours=index)
            created = created_at.astimezone(UTC)
            task = coordinator.create(
                "organize",
                execute_authorized=True,
                scope_path=f"TaskCenter/TimeFilter/{index:02d}",
            )
            state.repository.update_task(
                dataclasses.replace(
                    task,
                    created_at=created,
                    updated_at=created,
                )
            )
            task_ids.append(task.task_id)
        for label, day in (
            ("Previous", previous_day),
            ("Next", next_day),
        ):
            created = datetime.combine(day, datetime_time(12, 0)).astimezone().astimezone(UTC)
            task = coordinator.create(
                "organize",
                execute_authorized=True,
                scope_path=f"TaskCenter/TimeFilter{label}/Only",
            )
            state.repository.update_task(
                dataclasses.replace(
                    task,
                    created_at=created,
                    updated_at=created,
                )
            )
            task_ids.append(task.task_id)
        state.time_filter_population = {
            "targetDate": target_day.isoformat(),
            "previousDate": previous_day.isoformat(),
            "nextDate": next_day.isoformat(),
            "targetTotal": 23,
            "singleDayTotal": 1,
            "taskIds": task_ids,
            "firstSource": "TaskCenter/TimeFilter/00",
            "lastSource": "TaskCenter/TimeFilter/22",
            "previousSource": "TaskCenter/TimeFilterPrevious/Only",
            "nextSource": "TaskCenter/TimeFilterNext/Only",
        }
        return dict(state.time_filter_population)


def seed_inventory_poll_population(state: AppState) -> dict[str, object]:
    """Create durable progress and terminal rows for the live inventory proof."""

    with state._inventory_poll_lock:
        if state.inventory_poll_population is not None:
            return dict(state.inventory_poll_population)
        coordinator = PersistentTaskCoordinator(state.repository, state.repository)
        now = datetime.now(UTC)
        running = coordinator.create(
            "organize",
            # An admitted organizing Task records its real execution intent; the
            # Task Center population reads exactly that persisted admission.
            execute_authorized=True,
            scope_path="Movies/Inventory Live Running",
        )
        state.repository.update_task(
            dataclasses.replace(
                running,
                status=PersistentTaskStatus.RUNNING,
                started_at=now,
                updated_at=now,
                total_items=2,
                completed_items=1,
                failed_items=0,
            )
        )
        for item_id, status, stage, filename in (
            (
                "inventory-live-processed",
                TaskItemStatus.DRY_RUN,
                "completed",
                "Processed.mkv",
            ),
            (
                "inventory-live-current",
                TaskItemStatus.PROCESSING,
                "organizing",
                "Current.mkv",
            ),
        ):
            state.repository.upsert_item(
                PersistentTaskItem(
                    item_id=item_id,
                    task_id=running.task_id,
                    storage_id="harness-inventory-storage",
                    resource_library_id="harness-inventory-library",
                    source_path=f"Inventory Live/{filename}",
                    source_display=filename,
                    status=status,
                    stage=stage,
                    attempts=1,
                    created_at=now,
                    updated_at=now,
                )
            )

        terminal: list[dict[str, str]] = []
        for index in range(1, 4):
            task = coordinator.create(
                "organize",
                execute_authorized=True,
                scope_path=f"Movies/Inventory Poll {index:02}",
            )
            failed_at = now + timedelta(milliseconds=index)
            state.repository.update_task(
                dataclasses.replace(
                    task,
                    status=PersistentTaskStatus.FAILED,
                    updated_at=failed_at,
                    completed_at=failed_at,
                    total_items=1,
                    completed_items=0,
                    failed_items=1,
                    error="synthetic inventory polling fixture",
                )
            )
            state.repository.upsert_item(
                PersistentTaskItem(
                    item_id=f"inventory-poll-failure-{index:02}",
                    task_id=task.task_id,
                    storage_id="harness-inventory-storage",
                    resource_library_id="harness-inventory-library",
                    source_path=f"Inventory Poll/{index:02}.mkv",
                    source_display=f"{index:02}.mkv",
                    status=TaskItemStatus.FAILED,
                    stage="failed",
                    attempts=1,
                    created_at=failed_at,
                    updated_at=failed_at,
                    error="synthetic inventory polling fixture",
                )
            )
            terminal.append({"taskId": task.task_id, "scope": task.scope_path or ""})
        state.inventory_poll_population = {
            "runningTaskId": running.task_id,
            "terminalFailures": terminal,
            "appendedFailure": None,
        }
        return dict(state.inventory_poll_population)


def append_inventory_poll_failure(state: AppState) -> dict[str, object]:
    """Append one terminal failure through the supported Task producer."""

    with state._inventory_poll_lock:
        population = state.inventory_poll_population
        if population is None:
            raise RuntimeError("inventory poll population has not been seeded")
        existing = population.get("appendedFailure")
        if isinstance(existing, dict):
            return dict(existing)
        task = PersistentTaskCoordinator(state.repository, state.repository).create(
            "organize",
            execute_authorized=True,
            scope_path="Movies/Inventory Poll 04",
        )
        failed_at = datetime.now(UTC)
        state.repository.update_task(
            dataclasses.replace(
                task,
                status=PersistentTaskStatus.FAILED,
                updated_at=failed_at,
                completed_at=failed_at,
                total_items=1,
                completed_items=0,
                failed_items=1,
                error="synthetic inventory polling fixture",
            )
        )
        state.repository.upsert_item(
            PersistentTaskItem(
                item_id="inventory-poll-failure-04",
                task_id=task.task_id,
                storage_id="harness-inventory-storage",
                resource_library_id="harness-inventory-library",
                source_path="Inventory Poll/04.mkv",
                source_display="04.mkv",
                status=TaskItemStatus.FAILED,
                stage="failed",
                attempts=1,
                created_at=failed_at,
                updated_at=failed_at,
                error="synthetic inventory polling fixture",
            )
        )
        result = {"taskId": task.task_id, "scope": task.scope_path or ""}
        population["appendedFailure"] = result
        return dict(result)


#: One durable primary item of the rich run-detail population.  The six rows
#: together cover the dispositions an operator diagnoses in 任务详情: a
#: verified success, a success whose storage effect stayed unverified, a
#: failure with a bounded explanation, a waiting decision, a skip and the
#: untouched pending work of a Task that already failed.
@dataclasses.dataclass(frozen=True)
class RichItem:
    suffix: str
    status: TaskItemStatus
    stage: str
    attempts: int
    source_path: str
    destination_path: str | None
    plan_id: str | None
    error: str | None = None
    execution_status: str | None = None


#: Source/destination identities of the rich population: Storage-relative
#: only, so the Operations projection publishes them unchanged.
RICH_ITEMS: tuple[RichItem, ...] = (
    RichItem(
        "01",
        TaskItemStatus.SUCCESS,
        "completed",
        2,
        "Movies/Harness/Failed/Arrival 2016/Arrival.2016.2160p.mkv",
        "Movies/Arrival 2016/Arrival 2016.mkv",
        "harness-plan-01",
        execution_status="SUCCESS",
    ),
    RichItem(
        "02",
        TaskItemStatus.SUCCESS,
        "completed",
        1,
        "Movies/Harness/Failed/Blade Runner 1982/Blade.Runner.1982.1080p.mkv",
        "Movies/Blade Runner 1982/Blade Runner 1982.mkv",
        "harness-plan-02",
        execution_status="SUCCESS",
    ),
    RichItem(
        "03",
        TaskItemStatus.FAILED,
        "failed",
        2,
        "Movies/Harness/Failed/Dune 2021/Dune.2021.2160p.mkv",
        None,
        "harness-plan-03",
        error=FailureExplanation(
            category="destination_collision",
            message="the reviewed destination already exists",
            durable_state="no_media_moved",
            side_effects="none",
            retry_safe=True,
            next_action="resolve the destination conflict, then retry this item",
        ).encode(),
    ),
    RichItem(
        "04",
        TaskItemStatus.WAITING_CONFIRM,
        "waiting_confirm",
        1,
        "Movies/Harness/Failed/Heat 1995/Heat.1995.1080p.mkv",
        None,
        "harness-plan-04",
    ),
    RichItem(
        "05",
        TaskItemStatus.SKIPPED,
        "completed",
        1,
        "Movies/Harness/Failed/Sample 2020/Sample.2020.WEB-DL.mkv",
        None,
        None,
    ),
    RichItem(
        "06",
        TaskItemStatus.PENDING,
        "pipeline",
        0,
        "Movies/Harness/Failed/Pending 2021/Pending.2021.1080p.mkv",
        None,
        None,
    ),
)


def seed_run_detail_population(
    repository: SQLiteTaskRepository,
    task: PersistentTask,
    base: datetime,
) -> None:
    """Attach one rich, fully durable detail population to a real Task.

    Every row goes through the write path its real producer uses —
    ``upsert_item``, ``append_result``, ``append_operational_log`` and
    ``append_evidence`` — so the selected-run detail reads (the progress
    partition, the server-filtered item pages, the exactly-linked operation
    records, one item's evidence and the result package export) can only ever
    serve durable SQLite rows.  The timestamps are one deterministic window
    so the record stream keeps one stable newest-first order.
    """

    storage_id = "harness-storage"
    verified = f"{task.task_id}-01"
    uncertain = f"{task.task_id}-02"
    verified_source = "Movies/Harness/Failed/Arrival 2016/Arrival.2016.2160p.mkv"
    verified_target = "Movies/Arrival 2016/Arrival 2016.mkv"

    for index, spec in enumerate(RICH_ITEMS):
        occurred = base + timedelta(seconds=10 + index)
        repository.upsert_item(
            PersistentTaskItem(
                item_id=f"{task.task_id}-{spec.suffix}",
                task_id=task.task_id,
                storage_id=storage_id,
                resource_library_id="movies",
                source_path=spec.source_path,
                source_display=spec.source_path,
                status=spec.status,
                stage=spec.stage,
                attempts=spec.attempts,
                created_at=occurred,
                updated_at=occurred,
                plan_id=spec.plan_id,
                destination_storage_id=(storage_id if spec.destination_path is not None else None),
                destination_path=spec.destination_path,
                execution_status=spec.execution_status,
                error=spec.error,
            )
        )

    # Two Results: one whose move the executor verified end to end, one whose
    # effect stayed unverified — the progress split publishes them as one
    # confirmed success and one uncertain success that is never counted twice.
    repository.append_result(
        PersistentResultRecord(
            result_id=f"{task.task_id}-result-01",
            task_id=task.task_id,
            item_id=verified,
            source_storage_id=storage_id,
            source_path=verified_source,
            destination_storage_id=storage_id,
            destination_path=verified_target,
            recognition_type="C",
            provider="tmdb",
            provider_id="101",
            metadata_policy_id="C",
            naming_policy_id="A",
            classification_policy_id="A",
            organize_policy_id="A",
            operation="MOVE",
            status="SUCCESS",
            created_at=base + timedelta(seconds=20),
            title="Arrival",
            completed_operations=("MOVE",),
            effect_certainty="verified_complete",
        )
    )
    repository.append_result(
        PersistentResultRecord(
            result_id=f"{task.task_id}-result-02",
            task_id=task.task_id,
            item_id=uncertain,
            source_storage_id=storage_id,
            source_path=RICH_ITEMS[1].source_path,
            destination_storage_id=storage_id,
            destination_path=RICH_ITEMS[1].destination_path,
            recognition_type="C",
            provider="tmdb",
            provider_id="101",
            metadata_policy_id="C",
            naming_policy_id="A",
            classification_policy_id="A",
            organize_policy_id="A",
            operation="MOVE",
            status="SUCCESS",
            created_at=base + timedelta(seconds=21),
            title="Blade Runner",
            completed_operations=("MOVE",),
            effect_certainty="attempted_unverified",
            uncertain_effects=("mutation_outcome",),
        )
    )

    # One captured pipeline-evidence row (kind=evidence in 操作记录), plus the
    # plan-linked operational log the item-evidence read joins through its
    # persisted plan ID and a task-linked failure log (kind=log).
    repository.append_evidence(
        PipelineEvidence(
            evidence_id=f"{task.task_id}-evidence-01",
            task_id=task.task_id,
            item_id=verified,
            attempts=1,
            source_storage_id=storage_id,
            source_path=verified_source,
            captured_at=base + timedelta(seconds=22),
            configuration_snapshot_id=None,
            configuration_snapshot_digest=None,
            outcome="planned",
            sections={
                "parse": EvidenceSection(True, value={"titleCandidate": "Arrival", "year": 2016}),
                "recognition": EvidenceSection(True, value={"recognitionType": "C"}),
                "plan": EvidenceSection(True, value={"operation": "MOVE"}),
            },
        )
    )
    repository.append_operational_log(
        OperationalLogRecord(
            log_id=f"{task.task_id}-log-01",
            occurred_at=base + timedelta(seconds=23),
            level=LogLevel.INFO,
            component="organizer",
            event="organizer.execution_result",
            task_id=task.task_id,
            plan_id="harness-plan-01",
            status="SUCCESS",
        )
    )
    repository.append_operational_log(
        OperationalLogRecord(
            log_id=f"{task.task_id}-log-02",
            occurred_at=base + timedelta(seconds=24),
            level=LogLevel.ERROR,
            component="workflow",
            event="workflow.failed",
            task_id=task.task_id,
            status="failed",
        )
    )


def _request_intent_plan_via_durable_analysis(state: AppState, intent: dict, *, label: str) -> dict:
    """Run the durable intent-page analysis and return the linked exact plan.

    The exact plan is the resident Worker's output over the intent's own
    durable organize run; the API request only records the versioned durable
    stage.  No production path creates a plan inline, so neither does the
    harness.
    """

    status, analysis = wsgi_request(
        state.api,
        "POST",
        f"/api/operations/organize/intents/{intent['intentId']}/previews",
        body={"expectedVersion": intent["version"]},
        token=HARNESS_ADMIN_TOKEN,
    )
    if status != 201:
        raise RuntimeError(f"{label} analysis failed: {status}")
    analysis_run = analysis.get("analysis") or {}
    discovery_id = analysis_run.get("discoveryId")
    if not discovery_id or analysis_run.get("phase") != "analyzing":
        raise RuntimeError(f"{label} analysis did not enter its durable stage: {analysis}")
    preview_id = None
    for _index in range(16):
        claimed = _run_discovery_step(state)
        if claimed is None:
            raise RuntimeError(f"{label} analysis was not claimable")
        if claimed.terminal or claimed.preview_id is not None:
            preview_id = claimed.preview_id
            break
    if not preview_id:
        raise RuntimeError(f"{label} analysis did not settle")
    status, preview = wsgi_request(
        state.api,
        "GET",
        f"/api/operations/organize/previews/{preview_id}",
        token=HARNESS_ADMIN_TOKEN,
    )
    if status != 200:
        raise RuntimeError(f"{label} plan read failed: {status}")
    return preview


def seed_queued_remote_task(state: AppState, *, scope_path: str | None = None) -> dict:
    """Admit one fresh organizing Task through the current kernel."""

    task = admit_harness_organize_task(
        state.repository,
        state.managed,
        actor="harness-claim",
        scope_path=scope_path,
    )
    return {"taskId": task.task_id, "status": task.status.value}


def run_worker_once(state: AppState, *, task_id: str | None = None) -> dict:
    """Claim and advance one kernel-admitted Task with the production engine.

    The independent Job worker is retired.  This route therefore exercises the
    real resident Task engine over the fixture's own queued Task: the same
    claim/fence, automatic pipeline and settlement a deployed Worker uses.  It
    never fabricates a Job row or a Task stage.
    """

    if task_id is None:
        candidates = state.repository.list_tasks(status="pending", limit=100, command="organize")
    else:
        task = state.repository.get_task(task_id)
        candidates = (
            [task]
            if task is not None
            and task.status.value == "pending"
            and task.command in {"organize", "manual_organize"}
            else []
        )
    pending = []
    for task in candidates:
        scheduling = state.repository.get_task_scheduling(task.task_id)
        if scheduling is not None and scheduling.queue_state.value in {"queued", "claimed"}:
            pending.append(task)
    if not pending:
        return {"ran": False, "linked": False, "reason": "no queued Task"}
    # Prefer a Task with a bounded admitted scope: the whole-library remote
    # admission would otherwise claim every fixture source and prevent the
    # later Files journeys from selecting one of them.  This is a fixture
    # selection only; the production claim/engine path is identical.
    bounded = [value for value in pending if value.scope_path]
    target = min(bounded or pending, key=lambda value: (value.created_at, value.task_id))
    advanced = _run_manual_task_once(state, task_id=target.task_id)
    if advanced is None:
        return {"ran": False, "linked": False, "taskId": target.task_id}
    current = state.repository.get_task(target.task_id)
    return {
        "ran": True,
        "linked": True,
        "taskId": target.task_id,
        "status": current.status.value if current is not None else None,
    }


def seed_dead_letter_delivery(state: AppState) -> dict[str, object]:
    """Produce one real dead-letter delivery through the notification chain.

    The production publisher writes the outbox row for one bounded event and
    the production Notification Worker claims it.  A transport that fails only
    this event's requests drives the ordinary attempt/backoff path until the
    delivery reaches its terminal dead-letter row, so the browser recovery
    journey requeues a delivery every prior transition really wrote.  Deliveries
    of earlier settled Tasks are attempted with a successful response, which is
    the progress a resident Notification Worker would make anyway.
    """

    from mediaflow.application.notification import NotificationPublisher, NotificationWorker
    from mediaflow.domain.notification import (
        NotificationDeliveryStatus,
        NotificationEvent,
        NotificationEventType,
    )

    definitions = tuple(item for item in state.managed.runtime.webhooks if item.enabled)
    if not definitions:
        raise RuntimeError("the harness Active configuration has no enabled Webhook")
    definition = definitions[0]
    secret = os.environ.get(definition.secret_env)
    if not secret:
        raise RuntimeError("the harness Webhook secret is unavailable")

    event_id = f"harness-dead-letter-{uuid4()}"
    event = NotificationEvent(
        event_id,
        NotificationEventType.TASK_COMPLETED,
        datetime.now(UTC),
        {"jobId": event_id},
    )
    created = NotificationPublisher(state.repository, (definition,)).publish(event)
    delivery = next((item for item in created if item.webhook_id == definition.webhook_id), None)
    if delivery is None:
        raise RuntimeError("the harness event created no delivery for its Webhook")

    class _EventFailTransport:
        """Fail exactly the seeded event; every other request succeeds."""

        def __init__(self) -> None:
            self.failed_attempts = 0

        def send(self, request) -> int:
            if request.headers.get("X-MediaFlow-Event-ID") == event_id:
                self.failed_attempts += 1
                return 400
            return 204

    transport = _EventFailTransport()
    # The retry backoff schedule is real; a monotonically advancing clock makes
    # each of the Webhook's bounded attempts due immediately in this fixture.
    ticks = iter(range(0, 10_000))
    worker = NotificationWorker(
        state.repository,
        {definition.webhook_id: (definition, secret)},
        transport,
        clock=lambda: datetime.now(UTC) + timedelta(minutes=10 * next(ticks)),
    )
    settled = None
    for _ in range(256):
        result = worker.run_next()
        if result is None:
            break
        if result.delivery_id == delivery.delivery_id:
            settled = result
            if result.status is NotificationDeliveryStatus.DEAD_LETTER:
                break
    if settled is None or settled.status is not NotificationDeliveryStatus.DEAD_LETTER:
        raise RuntimeError("the harness delivery did not reach dead-letter")
    return {
        "deliveryId": delivery.delivery_id,
        "webhookId": delivery.webhook_id,
        "eventId": event_id,
        "status": settled.status.value,
        "failedAttempts": transport.failed_attempts,
    }


def _notification_target(state: AppState):
    definitions = tuple(item for item in state.managed.runtime.webhooks if item.enabled)
    if not definitions:
        raise RuntimeError("the harness Active configuration has no enabled Webhook")
    definition = definitions[0]
    secret = os.environ.get(definition.secret_env)
    if not secret:
        raise RuntimeError("the harness Webhook secret is unavailable")
    return definition, secret


def _publish_harness_delivery(state: AppState, definition, event_id: str):
    from mediaflow.application.notification import NotificationPublisher
    from mediaflow.domain.notification import NotificationEvent, NotificationEventType

    claimed_at = datetime.now(UTC) - timedelta(
        seconds=state.managed.runtime.notification_delivery_lease_seconds + 60
    )
    occurred_at = claimed_at - timedelta(days=36500)
    event = NotificationEvent(
        event_id,
        NotificationEventType.TASK_COMPLETED,
        occurred_at,
        {"jobId": event_id},
    )
    created = NotificationPublisher(state.repository, (definition,)).publish(event)
    delivery = next(
        (item for item in created if item.webhook_id == definition.webhook_id),
        None,
    )
    if delivery is None:
        raise RuntimeError("the harness event created no delivery for its Webhook")
    return delivery, claimed_at


def seed_expired_lease_delivery(state: AppState) -> dict[str, object]:
    """Claim one real delivery at an already-stale time under the Active lease.

    The row reaches ``delivering`` through the production claim update; no SQL
    status is fabricated. The old claim time makes the configured lease expired
    for the browser-facing read without changing the lease setting itself.
    """

    definition, _secret = _notification_target(state)
    event_id = f"harness-expired-lease-{uuid4()}"
    delivery, claimed_at = _publish_harness_delivery(state, definition, event_id)
    lease = state.managed.runtime.notification_delivery_lease_seconds
    claimed = state.repository.claim_next_delivery(
        claimed_at,
        claimed_at - timedelta(seconds=lease),
        webhook_ids=(definition.webhook_id,),
        target_digests={definition.webhook_id: definition.target_digest},
    )
    if claimed is None or claimed.delivery_id != delivery.delivery_id:
        raise RuntimeError("the harness expired lease delivery was not claimed")
    return {
        "deliveryId": claimed.delivery_id,
        "webhookId": claimed.webhook_id,
        "eventId": event_id,
        "status": claimed.status.value,
        "attempts": claimed.attempts,
        "updatedAt": claimed.updated_at.isoformat(),
    }


def start_held_delivery_attempt(state: AppState) -> dict[str, object]:
    """Start one real Worker attempt and hold its receiver response.

    The Worker claims under the same configured lease at an old clock value, so
    the browser sees an expired lease while the transport is still waiting.
    Releasing the response exercises the real result-write ownership guard.
    """

    from mediaflow.application.notification import NotificationWorker

    if state.held_delivery_attempt is not None:
        raise RuntimeError("a held delivery attempt is already active")
    definition, secret = _notification_target(state)
    event_id = f"harness-held-attempt-{uuid4()}"
    delivery, claimed_at = _publish_harness_delivery(state, definition, event_id)
    request_sent = threading.Event()
    release = threading.Event()
    holder: dict[str, object] = {
        "eventId": event_id,
        "deliveryId": delivery.delivery_id,
        "requestSent": request_sent,
        "release": release,
    }

    class _HeldTransport:
        def send(self, request) -> int:
            holder["deliveryId"] = request.headers.get("X-MediaFlow-Delivery")
            request_sent.set()
            if not release.wait(30):
                raise RuntimeError("the held delivery attempt was never released")
            return 503

    worker = NotificationWorker(
        state.repository,
        {definition.webhook_id: (definition, secret)},
        _HeldTransport(),
        delivery_lease_seconds=state.managed.runtime.notification_delivery_lease_seconds,
        clock=lambda: claimed_at,
    )

    def run_attempt() -> None:
        holder["result"] = worker.run_next()

    thread = threading.Thread(target=run_attempt)
    holder["thread"] = thread
    state.held_delivery_attempt = holder
    thread.start()
    if not request_sent.wait(10):
        release.set()
        thread.join(10)
        state.held_delivery_attempt = None
        raise RuntimeError("the held delivery attempt did not reach its receiver")
    current = state.repository.get_delivery(delivery.delivery_id)
    if current is None:
        raise RuntimeError("the held delivery disappeared before its claim was read")
    return {
        "deliveryId": current.delivery_id,
        "webhookId": current.webhook_id,
        "eventId": event_id,
        "status": current.status.value,
        "attempts": current.attempts,
        "updatedAt": current.updated_at.isoformat(),
    }


def release_held_delivery_attempt(state: AppState) -> dict[str, object]:
    holder = state.held_delivery_attempt
    if holder is None:
        raise RuntimeError("no held delivery attempt is active")
    release = holder["release"]
    thread = holder["thread"]
    assert isinstance(release, threading.Event)
    assert isinstance(thread, threading.Thread)
    release.set()
    thread.join(15)
    current = state.repository.get_delivery(str(holder["deliveryId"]))
    state.held_delivery_attempt = None
    if current is None:
        raise RuntimeError("the held delivery disappeared before release")
    return {
        "deliveryId": current.delivery_id,
        "status": current.status.value,
        "attempts": current.attempts,
        "failureCategory": current.failure_category,
        "responseStatus": current.response_status,
        "threadAlive": thread.is_alive(),
    }


def run_delivery_worker_once(state: AppState, delivery_id: str | None = None) -> dict[str, object]:
    """Run the real Worker until the requested delivery has been processed."""

    from mediaflow.application.notification import NotificationWorker

    definition, secret = _notification_target(state)

    class _SuccessTransport:
        def send(self, request) -> int:
            return 204

    worker = NotificationWorker(
        state.repository,
        {definition.webhook_id: (definition, secret)},
        _SuccessTransport(),
        delivery_lease_seconds=state.managed.runtime.notification_delivery_lease_seconds,
    )
    last = None
    for _ in range(64):
        result = worker.run_next()
        if result is None:
            break
        last = result
        if delivery_id is None or result.delivery_id == delivery_id:
            break
    if last is None:
        return {"processed": False, "reason": "no due delivery"}
    return {
        "processed": last.delivery_id == delivery_id,
        "deliveryId": last.delivery_id,
        "status": last.status.value,
        "attempts": last.attempts,
        "failureCategory": last.failure_category,
        "responseStatus": last.response_status,
    }


def run_manual_organize_once(state: AppState) -> dict[str, str]:
    """Admit and execute one exact Preview through the production Worker path."""

    with state._manual_lock:
        if state.manual_run is not None:
            return dict(state.manual_run)
        active = state.managed.active
        state.api._worker_service.register_worker(
            "harness-manual-worker",
            "Harness Manual Organize Worker",
            10.0,
            ("organize", "manual_organize"),
            configuration_snapshot_id=active.revision_id,
            configuration_snapshot_digest=active.digest,
            runtime_schema_version=SCHEMA_VERSION,
        )
        status, intent = wsgi_request(
            state.api,
            "POST",
            "/api/resource-libraries/source/files/organize",
            body={"paths": ["One.2001.mkv"]},
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 201:
            raise RuntimeError(f"Manual Organize intent admission failed: {status}")
        item = intent["items"][0]
        status, intent = wsgi_request(
            state.api,
            "POST",
            f"/api/operations/organize/intents/{intent['intentId']}/items/{item['itemId']}/choice",
            body={
                "expectedVersion": intent["version"],
                "expectedItemVersion": item["version"],
                "recognitionTypeId": "C",
                "namingPolicyId": "A",
                "classificationPolicyId": "A",
                "organizePolicyId": "A",
            },
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 200:
            raise RuntimeError(f"Manual Organize policy selection failed: {status}")
        preview = _request_intent_plan_via_durable_analysis(
            state, intent, label="harness-manual-organize"
        )
        status, execution = wsgi_request(
            state.api,
            "POST",
            f"/api/operations/organize/previews/{preview['previewId']}/execute",
            body={
                "confirmation": True,
                "itemIds": [value["itemId"] for value in preview["items"]],
                "expectedIntentVersion": intent["version"],
            },
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 202:
            raise RuntimeError(f"Manual Organize execution admission failed: {status}")
        if not execution.get("taskId") or not execution.get("executionId"):
            raise RuntimeError("Manual Organize admission returned no durable execution link")

        completed = ManualOrganizeExecutionWorker(
            state.api._organizing_tasks.execution,
            worker_id="harness-manual-worker",
            notice=lambda _line: None,
        ).run_next()
        if completed is None or completed.status.value != "completed":
            raise RuntimeError("Manual Organize Worker did not complete the admitted execution")
        durable = state.repository.get_manual_execution(execution["executionId"])
        if durable is None or durable.task_id != execution["taskId"] or len(durable.items) != 1:
            raise RuntimeError("Manual Organize Worker lost its durable TaskItem linkage")
        state.manual_run = {
            "runId": durable.task_id,
            "taskId": durable.task_id,
            "itemId": durable.items[0].task_item_id,
            "executionId": durable.execution_id,
            "previewId": durable.preview_id,
            "status": completed.status.value,
        }
        return dict(state.manual_run)


def register_manual_worker(state: AppState) -> dict[str, object]:
    """Register the real Worker before the browser's explicit Execute action."""

    active = state.managed.active
    state.api._worker_service.register_worker(
        "harness-manual-worker",
        "Harness Manual Organize Worker",
        10.0,
        ("organize", "manual_organize", "media_discovery"),
        configuration_snapshot_id=active.revision_id,
        configuration_snapshot_digest=active.digest,
        runtime_schema_version=SCHEMA_VERSION,
    )
    return {"registered": True}


def stop_manual_worker(state: AppState) -> dict[str, object]:
    """Stop the registered Worker through the production lifecycle boundary."""

    worker = state.api._worker_service.stop_worker("harness-manual-worker")
    return {"stopped": True, "workerId": worker.worker_id, "status": worker.status.value}


def _run_manual_task_once(state: AppState, *, task_id: str | None = None):
    """Advance new Files work with the resident's production Task engine.

    Legacy runners deliberately exclude these rows. Reuse the API's real
    services and registered Worker identity, including the kernel claim/fence;
    no fixture row or durable stage is manufactured here.
    """
    from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
    from mediaflow.application.task_scheduling import TaskSchedulingService
    from mediaflow.resident_entry import _automatic_task_runner

    register_manual_worker(state)
    if task_id is not None:
        task = state.repository.get_task(task_id)
        state.repository.register_worker(
            "harness-manual-worker",
            "Harness Task Worker",
            10.0,
            ("organize", "manual_organize", "media_discovery"),
            task.configuration_snapshot_id,
            task.configuration_snapshot_digest,
            SCHEMA_VERSION,
            datetime.now(UTC),
        )
    scheduling = TaskSchedulingService(
        state.repository,
        capacity=state.managed.runtime.automation_maximum_active_jobs,
        locks=state.repository,
    )
    worker = ManualTaskEngineWorker(
        state.repository,
        scheduling,
        state.api._organizing_preparation.discovery,
        state.api._organizing_tasks.execution,
        worker_id="harness-manual-worker",
        automatic_runner=_automatic_task_runner(
            state.repository, str(state.managed.config_path), scheduling
        ),
    )
    # A named harness command selects through the production named-Task claim;
    # the real Worker still owns routing, fencing, execution and settlement.
    claim = scheduling.claim_next
    if task_id is not None:

        def claim(**kwargs):
            return scheduling.claim(task_id, **kwargs)

    settlement_gate = state.primary_limit_settlement_gate
    if settlement_gate is not None:
        settle_primary_limit = worker._fail_primary_limit

        def observed_fail_primary_limit(claim):
            settlement_gate["reached"].set()
            settlement_gate["release"].wait(timeout=120)
            return settle_primary_limit(claim)

        worker._fail_primary_limit = observed_fail_primary_limit

    with (
        patch.object(scheduling, "claim_next", claim),
        patch(
            "mediaflow.resident_entry.metadata_provider_registry_from_environment",
            lambda _ids: state.managed.metadata_registry,
        ),
    ):
        return worker.run_next()


def arm_execute_admission_gate(state: AppState) -> dict[str, object]:
    """Hold one real Execute before its atomic admission, once only."""

    gate = {"reached": threading.Event(), "release": threading.Event()}
    state.execute_admission_gate = gate
    return {"armed": True}


def execute_admission_gate_state(state: AppState) -> dict[str, object]:
    gate = state.execute_admission_gate
    return {
        "armed": gate is not None,
        "reached": gate is not None and gate["reached"].is_set(),
    }


def release_execute_admission_gate(state: AppState) -> dict[str, object]:
    gate = state.execute_admission_gate
    if gate is None:
        return {"released": False}
    gate["release"].set()
    state.execute_admission_gate = None
    return {"released": True}


def arm_preparation_freeze_gate(state: AppState) -> dict[str, object]:
    """Arm the one-shot real freeze→analysis synchronization boundary."""

    gate = {"reached": threading.Event(), "release": threading.Event()}
    state.preparation_freeze_gate = gate
    return {"armed": True}


def preparation_freeze_gate_state(state: AppState) -> dict[str, object]:
    """Whether the real Worker published the frozen preparation yet."""

    gate = state.preparation_freeze_gate
    return {
        "armed": gate is not None,
        "reached": gate is not None and gate["reached"].is_set(),
    }


def release_preparation_freeze_gate(state: AppState) -> dict[str, object]:
    """Release the Worker paused after its real frozen publication."""

    gate = state.preparation_freeze_gate
    if gate is None:
        return {"released": False}
    gate["release"].set()
    state.preparation_freeze_gate = None
    return {"released": True}


def arm_primary_limit_settlement_gate(state: AppState) -> dict[str, object]:
    """Arm the one-shot walk-publication → Task-settlement boundary."""

    gate = {"reached": threading.Event(), "release": threading.Event()}
    state.primary_limit_settlement_gate = gate
    return {"armed": True}


def primary_limit_settlement_gate_state(state: AppState) -> dict[str, object]:
    """Whether the real Worker reached the primary-limit settlement."""

    gate = state.primary_limit_settlement_gate
    return {
        "armed": gate is not None,
        "reached": gate is not None and gate["reached"].is_set(),
    }


def release_primary_limit_settlement_gate(state: AppState) -> dict[str, object]:
    """Release the Task settlement paused after the durable truncated walk."""

    gate = state.primary_limit_settlement_gate
    if gate is None:
        return {"released": False}
    gate["release"].set()
    state.primary_limit_settlement_gate = None
    return {"released": True}


def _run_discovery_step(state: AppState, *, task_id: str | None = None):
    service = state.api._organizing_preparation.discovery
    gate = state.preparation_freeze_gate
    persist_frozen = getattr(service, "_persist_frozen", None)
    if gate is not None and callable(persist_frozen):

        def observed_persist_frozen(*args, **kwargs):
            linked = persist_frozen(*args, **kwargs)
            if (
                linked.intent_id is not None
                and linked.preview_id is None
                and linked.status.value in {"completed", "partial_success"}
            ):
                # The frozen walk is durable and the plan is not linked yet.
                # Hold the Worker only until the browser has read this exact
                # stage; the next real pass analyzes as usual.
                gate["reached"].set()
                gate["release"].wait(timeout=15)
            return linked

        service._persist_frozen = observed_persist_frozen
    try:
        # A kernel-linked discovery must be advanced by the Task engine, which
        # owns its Task claim.  The direct Worker helper is only for a
        # non-kernel fixture and must not steal the linked claim.
        linked = [
            item.organize_task_id
            for item in state.repository.list_media_discoveries(limit=100)
            if not item.terminal and item.organize_task_id
        ]
        if task_id is not None:
            # A named journey advances exactly the Task it asked about.  An
            # unrelated unfinished preparation on the shared fixture must not
            # hold that journey back, and a named call never advances it.
            linked = [value for value in linked if value == task_id]
            if not linked:
                return None
        if linked:
            task = _run_manual_task_once(state, task_id=linked[0])
            return state.repository.get_media_discovery_for_task(task.task_id) if task else None
        advanced = MediaDiscoveryWorker(
            service,
            worker_id="harness-discovery-worker",
            notice=lambda _line: None,
        ).run_next()
        return advanced
    finally:
        if gate is not None and callable(persist_frozen):
            service._persist_frozen = persist_frozen


def run_discovery_worker_once(state: AppState) -> dict[str, object]:
    """Advance one admitted preparation through the real bounded-discovery Worker.

    A full preparation first completes its zero-mutation walk, then internally
    freezes the reviewed sources and runs the complete production analysis to
    link the exact Preview.  Each call advances one bounded pass, so the browser
    journey can observe the real durable stages.
    """

    service = state.api._organizing_preparation.discovery
    if service is None:
        return {"advanced": False, "reason": "no media discovery service"}
    with state._manual_lock:
        advanced = _run_discovery_step(state)
        if advanced is None:
            return {"advanced": False, "reason": "no admitted discovery"}
        durable = state.repository.get_media_discovery(advanced.discovery_id)
        if durable is None:
            raise RuntimeError("discovery Worker lost its durable record")
        return {
            "advanced": True,
            "discoveryId": durable.discovery_id,
            "status": durable.status.value,
            "previewId": durable.preview_id,
            "intentId": durable.intent_id,
            "frozen": durable.frozen,
        }


def run_discovery_worker_for(state: AppState, *, discovery_id: str) -> dict[str, object]:
    """Advance exactly one named admitted discovery through the real Worker.

    The generic Worker route claims whichever record is next; this one advances
    the record the browser actually asked about, so a journey can hold one
    admitted preparation back while another one is driven.  Its own linked
    Task is claimed by exact identity, so unrelated unfinished preparations on
    the shared fixture neither block nor consume this pass.  It still goes
    through the real Task claim/lease/publication boundary and never
    fabricates a stage.
    """

    service = state.api._organizing_preparation.discovery
    if service is None:
        return {"advanced": False, "reason": "no media discovery service"}
    with state._manual_lock:
        named = state.repository.get_media_discovery(discovery_id)
        named_task_id = named.organize_task_id if named is not None else None
        for _ in range(16):
            advanced = _run_discovery_step(state, task_id=named_task_id)
            if advanced is None:
                break
            if advanced.discovery_id == discovery_id:
                durable = state.repository.get_media_discovery(discovery_id)
                if durable is None:
                    raise RuntimeError("discovery Worker lost its durable record")
                return {
                    "advanced": True,
                    "discoveryId": durable.discovery_id,
                    "status": durable.status.value,
                    "previewId": durable.preview_id,
                    "intentId": durable.intent_id,
                    "frozen": durable.frozen,
                    "sourceCount": len(durable.sources),
                }
        durable = state.repository.get_media_discovery(discovery_id)
        return {
            "advanced": False,
            "discoveryId": discovery_id,
            "status": durable.status.value if durable is not None else None,
            "previewId": durable.preview_id if durable is not None else None,
            "sourceCount": len(durable.sources) if durable is not None else 0,
        }


def run_manual_worker_once(state: AppState) -> dict[str, object]:
    """Claim one UI-admitted execution and complete it with the real Worker."""

    with state._manual_lock:
        manual_execution = state.api._organizing_tasks.execution
        actual_executor = manual_execution._executor
        fail_before_mutation = getattr(state, "fail_next_manual_execution", False)
        if fail_before_mutation:
            manual_execution._executor = _PreMutationFailureExecutor()
            state.fail_next_manual_execution = False
        try:
            completed = ManualOrganizeExecutionWorker(
                manual_execution,
                worker_id="harness-manual-worker",
                notice=lambda _line: None,
            ).run_next()
            if completed is None:
                before = {
                    value.execution_id: value
                    for task in state.repository.list_tasks(limit=1000)
                    if state.repository.get_task_scheduling(task.task_id) is not None
                    for value in state.repository.list_manual_executions_for_task(task.task_id)
                }
                pending_task_id = next(
                    (v.task_id for v in before.values() if v.status.value == "admitted"), None
                )
                task = _run_manual_task_once(state, task_id=pending_task_id)
                if task is not None:
                    # A Task can stay running for an unselected sibling while
                    # this exact execution has completed. Report the execution,
                    # and never report a previous subset as newly processed.
                    completed = next(
                        (
                            value
                            for value in state.repository.list_manual_executions_for_task(
                                task.task_id
                            )
                            if value != before.get(value.execution_id)
                        ),
                        None,
                    )
        finally:
            manual_execution._executor = actual_executor
        if completed is None:
            return {"completed": False, "reason": "no admitted manual execution"}
        durable = state.repository.get_manual_execution(completed.execution_id)
        if durable is None or durable.task_id != completed.task_id:
            raise RuntimeError("Manual Organize Worker lost its durable Task linkage")
        return {
            "completed": completed.status.value == "completed",
            "executionId": durable.execution_id,
            "taskId": durable.task_id,
            "status": completed.status.value,
            "itemCount": len(durable.items),
        }


def _failure_for_named_execution_items(source_paths):
    """A zero-effect failure seam pinned to exact planned sources.

    The seam runs a real ``OrganizerExecutor`` for every other sibling and
    returns a truthful pre-mutation failure only for the named plan sources, so
    a mixed-outcome journey has genuinely executed siblings and genuinely
    failed items without inventing an execution path.  One, several or all
    reviewed sources can be named; the subset a journey recovers is chosen by
    the operator's own Task Center decision, not by this seam.
    """

    from mediaflow.application.organizer import OrganizerExecutor

    basenames = {
        value.rsplit("/", 1)[-1]
        for value in (source_paths or ())
        if isinstance(value, str) and value
    }

    class _NamedItemsFailureExecutor(OrganizerExecutor):
        def execute(self, plan, storages, **kwargs):
            if plan.source.rsplit("/", 1)[-1] not in basenames:
                return super().execute(plan, storages, **kwargs)
            return ExecutionResult(
                ExecutionStatus.FAILED,
                plan.operation,
                plan.source,
                plan.target,
                plan_id=plan.plan_id,
                resolved_destination=plan.target,
                errors=("harness injected a failure before Storage mutation",),
                effect_certainty=ExecutionEffectCertainty.NONE,
            )

    return _NamedItemsFailureExecutor()


def run_run_once_two_failure_worker(state: AppState, *, execution_id: str) -> dict[str, object]:
    """Execute one admitted Run-once selection with TWO injected item failures.

    This is a harness *driver*, not a new product entry point.  It claims the
    same admitted ``ManualExecution`` the operator confirmed in the browser and
    runs the real ``ManualOrganizeExecutionWorker``/``OrganizerExecutor``, with
    a truthful zero-effect failure injected for the two reviewed sources the
    journey must reconcile per item.  The remaining sibling really executes, so
    a partial subset recovery is proven against genuine durable effects.
    """

    if not execution_id:
        return {"completed": False, "reason": "executionId is required"}
    with state._manual_lock:
        manual_execution = state.api._organizing_tasks.execution
        if manual_execution is None:
            return {"completed": False, "reason": "manual execution service unavailable"}
        execution = manual_execution.get(execution_id)
        execution_items = list(execution.items)
        if len(execution_items) < 3:
            return {
                "completed": False,
                "reason": "the two-failure journey needs at least three selected items",
            }
        failed_sources = []
        for item in execution_items[1:3]:
            durable_item = state.repository.get_item(item.task_item_id)
            if durable_item is not None:
                failed_sources.append(durable_item.source_path)
        actual_executor = manual_execution._executor
        manual_execution._executor = _failure_for_named_execution_items(failed_sources)
        try:
            completed = ManualOrganizeExecutionWorker(
                manual_execution,
                worker_id="harness-run-once-two-failure-worker",
                notice=lambda _line: None,
            ).run_next()
        finally:
            manual_execution._executor = actual_executor
        if completed is None:
            return {"completed": False, "reason": "no admitted manual execution"}
        durable = state.repository.get_manual_execution(completed.execution_id)
        if durable is None or durable.task_id is None:
            raise RuntimeError("Run-once two-failure execution lost its durable Task linkage")
        items = list(state.repository.list_items(durable.task_id))
        failed = [item.item_id for item in items if item.status.value in {"failed", "partial"}]
        succeeded = [item.item_id for item in items if item.status.value == "success"]
        return {
            "completed": completed.status.value in {"completed", "partial_success", "failed"},
            "executionId": durable.execution_id,
            "taskId": durable.task_id,
            "status": completed.status.value,
            "failedItemIds": failed,
            "successItemIds": succeeded,
        }


def run_run_once_mixed_worker(state: AppState, *, execution_id: str) -> dict[str, object]:
    """Execute one admitted Run-once selection with one injected item failure.

    This is a harness *driver*, not a new product entry point: it claims the
    same admitted ``ManualExecution`` the operator confirmed in the browser,
    runs the real ``ManualOrganizeExecutionWorker`` boundary and the real
    ``OrganizerExecutor``, and injects one known-zero-effect failure for the
    last reviewed primary so the operator journey can prove that a successful
    sibling is never replayed while the failed item keeps its own durable state.
    """

    if not execution_id:
        return {"completed": False, "reason": "executionId is required"}
    with state._manual_lock:
        manual_execution = state.api._organizing_tasks.execution
        if manual_execution is None:
            return {"completed": False, "reason": "manual execution service unavailable"}
        execution = manual_execution.get(execution_id)
        execution_items = list(execution.items)
        if len(execution_items) < 2:
            return {
                "completed": False,
                "reason": "the mixed journey needs at least two selected items",
            }
        durable_item = state.repository.get_item(execution_items[-1].task_item_id)
        actual_executor = manual_execution._executor
        manual_execution._executor = _failure_for_named_execution_items(
            (durable_item.source_path if durable_item is not None else None,)
        )
        try:
            completed = ManualOrganizeExecutionWorker(
                manual_execution,
                worker_id="harness-run-once-mixed-worker",
                notice=lambda _line: None,
            ).run_next()
        finally:
            manual_execution._executor = actual_executor
        if completed is None:
            return {"completed": False, "reason": "no admitted manual execution"}
        durable = state.repository.get_manual_execution(completed.execution_id)
        if durable is None or durable.task_id is None:
            raise RuntimeError("Run-once mixed execution lost its durable Task linkage")
        items = list(state.repository.list_items(durable.task_id))
        failed = next((item for item in items if item.status.value in {"failed", "partial"}), None)
        succeeded = next((item for item in items if item.status.value == "success"), None)
        return {
            "completed": completed.status.value in {"completed", "partial_success", "failed"},
            "executionId": durable.execution_id,
            "taskId": durable.task_id,
            "status": completed.status.value,
            "failedItemId": failed.item_id if failed is not None else None,
            "successItemId": succeeded.item_id if succeeded is not None else None,
        }


def _run_once_item_state(state: AppState, *, item_id: str) -> dict[str, object] | None:
    """Read the durable per-item state of one real Run-once execution item.

    Bounded, read-only evidence about the temporary harness roots only: whether
    the failed item's source still exists and whether the successful sibling
    already moved.  It proves the independence obligation without inventing an
    execution or replaying any effect.
    """

    item = state.repository.get_item(item_id)
    if item is None:
        return None
    items = list(state.repository.list_items(item.task_id))
    success = next((value for value in items if value.status.value == "success"), None)
    source_root = state.managed.root / "source"
    results = list(state.repository.list_results(item.task_id))
    success_result = (
        next((value for value in results if value.item_id == success.item_id), None)
        if success is not None
        else None
    )
    return {
        "available": True,
        "taskId": item.task_id,
        "itemId": item.item_id,
        "itemStatus": item.status.value,
        "itemStage": item.stage,
        "sourcePath": item.source_path,
        "sourceExists": (source_root / item.source_path).exists(),
        "successItemId": success.item_id if success is not None else None,
        "successItemStatus": success.status.value if success is not None else None,
        "successSourceExists": (
            (source_root / success.source_path).exists() if success is not None else None
        ),
        "successResultId": success_result.result_id if success_result is not None else None,
    }


def operations_origin_state(state: AppState, *, task_id: str) -> dict[str, object]:
    """Report the durable definition origin of one executed Operations run.

    Reads the real unified Operations projection the operator's own list uses,
    so the browser journey can prove that Automation history and Operations
    reach the *same* durable run with the frozen definition origin, rather than
    a dummy Job or a read-time guess from today's Active configuration.
    """

    if not task_id:
        return {"found": False}
    try:
        overviews = state.repository.list_operations_runs(limit=50)
    except Exception:
        return {"found": False}
    for overview in overviews:
        if overview.task_id != task_id:
            continue
        return {
            "found": True,
            "taskId": overview.task_id,
            "originKind": overview.origin_kind,
            "originDefinitionId": overview.origin_definition_id,
            "originDefinitionName": overview.origin_definition_name,
        }
    return {"found": False}


class _PreMutationFailureExecutor:
    """A local test seam that records one known-zero-effect execution failure."""

    def execute(self, plan, _storages, **_kwargs):
        return ExecutionResult(
            ExecutionStatus.FAILED,
            plan.operation,
            plan.source,
            plan.target,
            plan_id=plan.plan_id,
            resolved_destination=plan.target,
            errors=("harness injected a failure before Storage mutation",),
            effect_certainty=ExecutionEffectCertainty.NONE,
        )


class _RecordedUnknownFailureExecutor:
    """Local test seam: one recorded outcome whose Storage effect stays unknown.

    It performs no Storage call, so the harness file and its target stay exactly
    as reviewed.  The *real* Manual Organize publication path records the
    partial/unknown Result, which is what makes this source's latest formal
    organizing outcome genuinely ``partial`` with an unconfirmed effect.
    """

    def execute(self, plan, _storages, **_kwargs):
        return ExecutionResult(
            ExecutionStatus.PARTIAL,
            plan.operation,
            plan.source,
            plan.target,
            errors=("harness injected an outcome whose Storage effect stays unknown",),
            plan_id=plan.plan_id,
            resolved_destination=plan.target,
            effect_certainty=ExecutionEffectCertainty.UNKNOWN,
            uncertain_effects=("mutation_outcome",),
        )


def seed_recorded_unknown_history(state: AppState, *, filename: str) -> dict[str, object]:
    """Record one real partial/unknown organizing outcome for one fixture file.

    The whole Files admission → bounded analysis → exact summary → selected
    confirmation → Task/Worker publication path is the production one; only the
    executor boundary is a local seam.  The returned facts are read from durable
    rows, so the browser spec proves the finished pass gave its single slot back
    before the operator asks again.
    """

    if filename not in {"One.2001.mkv", "Two.2002.mkv", "Three.2003.mkv"}:
        raise RuntimeError(f"harness: unknown source-history file {filename!r}")
    capacity_before = state.repository.count_scheduled_capacity_use()
    with state._manual_lock:
        register_manual_worker(state)
        status, admitted = wsgi_request(
            state.api,
            "POST",
            "/api/resource-libraries/source/files/discoveries",
            body={
                "paths": [filename],
                "autoPrepare": True,
                "requestId": str(uuid4()),
            },
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 202:
            raise RuntimeError(f"source-history Files admission failed: {status}")
        task_id = admitted.get("organizeTaskId")
        if not task_id:
            raise RuntimeError("source-history Files admission returned no Task")
        preview_id = None
        for _index in range(16):
            advanced = _run_discovery_step(state)
            if advanced is None:
                continue
            if advanced.terminal or advanced.preview_id is not None:
                preview_id = advanced.preview_id
                break
        if not preview_id:
            raise RuntimeError("source-history bounded analysis linked no exact summary")
        status, preview = wsgi_request(
            state.api,
            "GET",
            f"/api/operations/organize/previews/{preview_id}",
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 200:
            raise RuntimeError(f"source-history plan read failed: {status}")
        status, execution = wsgi_request(
            state.api,
            "POST",
            f"/api/operations/organize/previews/{preview_id}/execute",
            body={
                "confirmation": True,
                "itemIds": [value["itemId"] for value in preview["items"]],
                "expectedIntentVersion": preview["intentVersion"],
            },
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 202 or not execution.get("executionId"):
            raise RuntimeError(f"source-history execution admission failed: {status}")
        manual_execution = state.api._organizing_tasks.execution
        actual_executor = manual_execution._executor
        manual_execution._executor = _RecordedUnknownFailureExecutor()
        try:
            # The resident Worker and the shared Task engine are the two
            # production claim paths for one admitted execution; whichever owns
            # this Task first still runs the same publication boundary.
            ManualOrganizeExecutionWorker(
                manual_execution,
                worker_id="harness-manual-worker",
                notice=lambda _line: None,
            ).run_next()
            for _index in range(4):
                _run_manual_task_once(state, task_id=task_id)
                scheduling = state.repository.get_task_scheduling(task_id)
                if scheduling is None or not scheduling.holds_capacity:
                    break
        finally:
            manual_execution._executor = actual_executor
        task = state.repository.get_task(task_id)
        scheduling = state.repository.get_task_scheduling(task_id)
        results = state.repository.list_results(task_id)
        if task is None or scheduling is None or not results:
            raise RuntimeError("source-history journey lost its durable Task/Result")
        latest = results[-1]
        return {
            "taskId": task_id,
            "executionId": execution["executionId"],
            "taskStatus": task.status.value,
            "queueState": scheduling.queue_state.value,
            "capacityBefore": capacity_before,
            "capacityUse": state.repository.count_scheduled_capacity_use(),
            "mutationRecorded": scheduling.mutation_state,
            "resultStatus": latest.status,
            "effectCertainty": latest.effect_certainty,
            "uncertainEffects": list(latest.uncertain_effects),
            "destinationPath": latest.destination_path,
            "sourceExists": (state.managed.root / "source" / filename).is_file(),
            "destinationTargets": manual_file_state(state, filename)["destinationTargets"],
        }


def seed_batch_summary_recovery(state: AppState) -> dict[str, object]:
    """Create a real two-item Manual batch recovery for the R3 browser proof.

    Two sources are admitted through the production Manual Organize services,
    executed by a failure seam that stops before any Storage mutation, then run
    through the real batch continuation and the real resident Worker so each
    child has its own completed linked re-analysis.  The operator then prepares
    each child's independent summary and confirms only the ready subset in the
    task's own interface.
    """

    with state._manual_lock:
        if state.recovery_batch_summary_run is not None:
            return dict(state.recovery_batch_summary_run)
        active = state.managed.active
        names = (
            "Batch/C/BatchSummaryA.2012.mkv",
            "Batch/C/BatchSummaryB.2013.mkv",
        )
        source_files = {}
        for name in names:
            source = state.managed.root / "source" / name
            source.parent.mkdir(parents=True, exist_ok=True)
            source.write_bytes(b"synthetic batch summary media")
            source_files[name] = source
        scan = StorageScanner(
            state.managed.runtime.create_storages(),
            clock=lambda: datetime.now(UTC) + timedelta(hours=2),
        ).scan(state.managed.runtime.resource_libraries[0])
        if scan.status != "completed":
            raise RuntimeError("batch summary fixture ResourceLibrary scan did not complete")

        provider = state.managed.metadata_registry.resolve("tmdb")
        existing_candidates = tuple(getattr(provider, "_candidates", ()))
        provider._candidates = existing_candidates + tuple(
            MediaCandidate(
                "tmdb",
                provider_id,
                MediaType.MOVIE,
                title,
                year=2012,
                genres=("Animation",),
                countries=("JP",),
            )
            for provider_id, title in (("212", "BatchSummaryA"), ("213", "BatchSummaryB"))
            if not any(value.provider_id == provider_id for value in existing_candidates)
        )
        state.api._worker_service.register_worker(
            "harness-batch-summary-worker",
            "Harness Batch Summary Worker",
            10.0,
            ("organize", "manual_organize"),
            configuration_snapshot_id=active.revision_id,
            configuration_snapshot_digest=active.digest,
            runtime_schema_version=SCHEMA_VERSION,
        )
        status, intent = wsgi_request(
            state.api,
            "POST",
            "/api/resource-libraries/source/files/organize",
            body={"paths": list(names)},
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 201:
            raise RuntimeError(f"batch summary intent failed: {status}")
        for item in intent["items"]:
            status, intent = wsgi_request(
                state.api,
                "POST",
                f"/api/operations/organize/intents/{intent['intentId']}"
                f"/items/{item['itemId']}/choice",
                body={
                    "expectedVersion": intent["version"],
                    "expectedItemVersion": item["version"],
                    "recognitionTypeId": "C",
                    "namingPolicyId": "A",
                    "classificationPolicyId": "A",
                    "organizePolicyId": "A",
                },
                token=HARNESS_ADMIN_TOKEN,
            )
            if status != 200:
                raise RuntimeError(f"batch summary choice failed: {status}")
        preview = _request_intent_plan_via_durable_analysis(
            state, intent, label="harness-batch-summary"
        )
        status, execution = wsgi_request(
            state.api,
            "POST",
            f"/api/operations/organize/previews/{preview['previewId']}/execute",
            body={
                "confirmation": True,
                "itemIds": [value["itemId"] for value in preview["items"]],
                "expectedIntentVersion": intent["version"],
            },
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 202:
            raise RuntimeError(f"batch summary admission failed: {status}")
        manual_execution = state.api._organizing_tasks.execution
        actual_executor = manual_execution._executor
        manual_execution._executor = _PreMutationFailureExecutor()
        try:
            completed = ManualOrganizeExecutionWorker(
                manual_execution,
                worker_id="harness-batch-summary-worker",
                notice=lambda _line: None,
            ).run_next()
        finally:
            manual_execution._executor = actual_executor
        if completed is None or completed.status.value != "failed":
            raise RuntimeError("batch summary fixture did not produce a safe failure")
        durable = state.repository.get_manual_execution(execution["executionId"])
        if durable is None or len(durable.items) != 2:
            raise RuntimeError("batch summary fixture lost its manual execution items")
        item_ids = tuple(value.task_item_id for value in durable.items)
        state.recovery_batch_summary_run = {
            "runId": durable.task_id,
            "taskId": durable.task_id,
            "itemIds": list(item_ids),
            "executionId": durable.execution_id,
            "sourceNames": list(names),
        }
        return dict(state.recovery_batch_summary_run)


def _fixture_defer_task_to_human(state: AppState, task_id: str) -> None:
    """Expose one review-ready kernel Task as human-waiting (fixture seam).

    The Task, scheduling row, pin, results and source ownership all come from
    the production Files producer.  This only publishes the state the Task
    engine's own claim-fenced ``defer_to_human`` publishes once a staged
    four-type review/confirmation is the only remaining human work.
    """

    now = datetime.now(UTC).isoformat()
    with state.repository._lock, state.repository._connection:
        state.repository._connection.execute(
            """UPDATE task_scheduling
            SET queue_state=?, machine_stage=NULL, claim_generation=claim_generation+1,
                claim_token=NULL, claim_worker_id=NULL, claimed_at=NULL,
                claim_expires_at=NULL, heartbeat_at=NULL, control_request=NULL,
                control_requested_at=NULL, control_acknowledged_at=NULL, updated_at=?
            WHERE task_id=?""",
            ("waiting_human", now, task_id),
        )
        state.repository._connection.execute(
            "UPDATE tasks SET status=?, completed_at=NULL, error=NULL, updated_at=? "
            "WHERE task_id=?",
            ("running", now, task_id),
        )


def _fixture_set_item_state(
    state: AppState,
    item: PersistentTaskItem,
    status: TaskItemStatus,
    stage: str,
) -> PersistentTaskItem:
    """Prepare one deterministic review fixture on a kernel-managed TaskItem.

    The Task itself, its scheduling row, discovery, Preview and execution all
    come from the production Files/Task engine.  Only this transition into the
    review-owned state is a fixture seam: the real four-type services below then
    own the review, decision and analysis rows through their normal atomic
    repository writes.
    """

    now = datetime.now(UTC)
    with state.repository._lock, state.repository._connection:
        cursor = state.repository._connection.execute(
            "UPDATE task_items SET status=?, stage=?, updated_at=?, error=NULL "
            "WHERE item_id=? AND task_id=?",
            (status.value, stage, now.isoformat(), item.item_id, item.task_id),
        )
    if cursor.rowcount != 1:
        raise RuntimeError("recovery fixture item could not enter its review state")
    updated = state.repository.get_item(item.item_id)
    if updated is None:
        raise RuntimeError("recovery fixture item disappeared")
    return updated


def _fixture_set_item_processing(state: AppState, item: PersistentTaskItem) -> PersistentTaskItem:
    return _fixture_set_item_state(state, item, TaskItemStatus.PROCESSING, "metadata")


def seed_task_item_recovery_journey(
    state: AppState,
    kind: str = "recognition",
    *,
    title: str | None = None,
    year: int | None = None,
    variant: str | None = None,
) -> dict[str, str]:
    """Create one real four-type blocker on a current Files-admitted Task.

    The Files discovery, its kernel-managed Task, the intent, the zero-mutation
    analysis and the Preview all use the production entries. The fixture then
    stages the exact review/confirmation row the operator resolves through the
    ordinary Task Center API. No legacy Job, child Task or pre-kernel manual
    Task is minted, so every decision/re-analysis/summary/confirmation below
    continues this same Task through the resident engine.

    The optional ``title``/``year`` override serves the dedicated
    Metadata-search year probe only: it names its own source file, skips the
    Provider candidate injection and the durable plan request (the probe's
    Provider answers no candidate for the original year by design), and caches
    under its own key so no existing journey's fixture is reused or changed.
    ``variant`` creates another ordinary recovery source for independent
    late-admission scenarios without changing the production journey.
    """

    supported = {
        "recognition",
        "metadata",
        "metadata_correction",
        "classification",
        "conflict",
        "conflict_overwrite",
    }
    if kind not in supported:
        raise ValueError("unsupported recovery fixture kind")
    cache_key = (
        f"{kind}:{title}"
        if title is not None
        else f"{kind}:{variant}"
        if variant is not None
        else kind
    )
    probe_override = title is not None
    with state._manual_lock:
        if cache_key in state.recovery_runs:
            return dict(state.recovery_runs[cache_key])
        active = state.managed.active
        titles = {
            "recognition": "Recovery",
            "metadata": "MetadataChoice",
            "metadata_correction": "MetadataCorrection",
            "classification": "ClassificationRecovery",
            "conflict": "ConflictRecovery",
            "conflict_overwrite": "ConflictOverwriteRecovery",
        }
        years = {
            "recognition": 2005,
            "metadata": 2015,
            "metadata_correction": 2016,
            "classification": 2017,
            "conflict": 2018,
            "conflict_overwrite": 2020,
        }
        organize_policy_id = "overwrite-fixture" if kind == "conflict_overwrite" else "A"
        recognition_type_id = "overwrite-fixture" if kind == "conflict_overwrite" else "C"
        if probe_override:
            title = str(title)
            year = int(year) if year is not None else None
            filename = f"{title}.{year}.mkv" if year is not None else f"{title}.mkv"
        else:
            title = titles[kind]
            year = years[kind]
            if variant is not None:
                title = f"{title}{variant}"
            filename = f"{title}.{year}.mkv"
        provider_id = {
            "recognition": "205",
            "metadata": "215",
            "metadata_correction": "216",
            "classification": "217",
            "conflict": "218",
            "conflict_overwrite": "220",
        }[kind]
        if variant is not None:
            provider_id = f"{provider_id}-{variant.lower()}"
        source_file = state.managed.root / "source" / filename
        source_file.write_bytes(b"synthetic recovery media; no real codec parsing")
        scan = StorageScanner(
            state.managed.runtime.create_storages(),
            clock=lambda: datetime.now(UTC) + timedelta(hours=2),
        ).scan(state.managed.runtime.resource_libraries[0])
        if scan.status != "completed":
            raise RuntimeError("recovery fixture ResourceLibrary scan did not complete")

        provider = state.managed.metadata_registry.resolve("tmdb")
        existing_candidates = tuple(getattr(provider, "_candidates", ()))
        if not probe_override and not any(
            value.provider_id == provider_id for value in existing_candidates
        ):
            provider._candidates = existing_candidates + (
                MediaCandidate(
                    "tmdb",
                    provider_id,
                    MediaType.MOVIE,
                    title,
                    year=year,
                    genres=("Animation",),
                    countries=("JP",),
                ),
            )

        state.api._worker_service.register_worker(
            "harness-recovery-manual-worker",
            "Harness Recovery Manual Worker",
            10.0,
            ("organize", "manual_organize"),
            configuration_snapshot_id=active.revision_id,
            configuration_snapshot_digest=active.digest,
            runtime_schema_version=SCHEMA_VERSION,
        )
        status, admitted = wsgi_request(
            state.api,
            "POST",
            "/api/resource-libraries/source/files/discoveries",
            body={"paths": [filename], "autoPrepare": True},
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 202:
            raise RuntimeError(f"recovery Files discovery admission failed: {status}")
        discovery_id = str(admitted.get("discoveryId") or "")
        if not discovery_id:
            raise RuntimeError("recovery Files discovery admission lost its identity")
        for _index in range(24):
            linked = state.repository.get_media_discovery(discovery_id)
            if linked is not None and linked.intent_id is not None:
                if linked.preview_id is not None or linked.terminal:
                    break
            advanced = _run_discovery_step(state)
            if advanced is None:
                break
        status, discovery_document = wsgi_request(
            state.api,
            "GET",
            f"/api/operations/organize/discoveries/{discovery_id}",
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 200 or not discovery_document.get("intentId"):
            raise RuntimeError(
                f"recovery Files discovery did not link its intent: {status} {discovery_document}"
            )
        task_id = str(discovery_document.get("organizeTaskId") or "")
        intent_id = discovery_document["intentId"]
        status, intent = wsgi_request(
            state.api,
            "GET",
            f"/api/operations/organize/intents/{intent_id}",
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 200:
            raise RuntimeError(f"recovery Manual Organize intent read failed: {status}")
        matching = [
            value for value in state.repository.list_items(task_id) if value.source_path == filename
        ]
        if len(matching) != 1:
            raise RuntimeError("recovery fixture did not keep exactly one TaskItem")
        current = matching[0]
        recognition_service = RecognitionReviewService(
            state.repository,
            state.managed.runtime.strategy.recognition_types,
        )
        preview: dict | None = None
        target_path = ""
        review_id = ""
        if kind == "recognition":
            existing_review = state.repository.get_recognition_review_for_item(current.item_id)
            if existing_review is None or existing_review.status.value != "pending":
                processing = _fixture_set_item_processing(state, current)
                existing_review = recognition_service.create(
                    processing,
                    RecognitionResult(status=RecognitionStatus.UNRECOGNIZED),
                )
            current = _fixture_set_item_state(
                state,
                state.repository.get_item(current.item_id) or current,
                TaskItemStatus.WAITING_RECOGNITION,
                "waiting_recognition",
            )
            review_id = existing_review.review_id
        else:
            item = intent["items"][0]
            status, intent = wsgi_request(
                state.api,
                "POST",
                f"/api/operations/organize/intents/{intent['intentId']}"
                f"/items/{item['itemId']}/choice",
                body={
                    "expectedVersion": intent["version"],
                    "expectedItemVersion": item["version"],
                    "recognitionTypeId": recognition_type_id,
                    "namingPolicyId": "A",
                    "classificationPolicyId": "A",
                    "organizePolicyId": organize_policy_id,
                },
                token=HARNESS_ADMIN_TOKEN,
            )
            if status != 200:
                raise RuntimeError(f"recovery Manual Organize choice failed: {status}")
            if probe_override:
                # The year probe's Provider answers no candidate for the
                # original year by design, so no durable plan request is made:
                # the recognition review is resolved through the real service
                # and the correction seam below stages the exact blocker.
                existing_review = state.repository.get_recognition_review_for_item(current.item_id)
                if existing_review is not None and existing_review.status.value == "pending":
                    recognition_service.resolve(
                        existing_review.review_id,
                        recognition_type_id,
                        actor="harness",
                    )
                    current = state.repository.get_item(current.item_id) or current
            else:
                preview = _request_intent_plan_via_durable_analysis(
                    state, intent, label="harness-recovery-manual"
                )
            current = state.repository.get_item(current.item_id) or current
            existing_review = state.repository.get_recognition_review_for_item(current.item_id)
            if existing_review is not None and existing_review.status.value == "pending":
                recognition_service.resolve(
                    existing_review.review_id, recognition_type_id, actor="harness"
                )
            processing = _fixture_set_item_processing(state, current)
            if kind == "metadata":
                candidate = MediaCandidate(
                    "tmdb",
                    provider_id,
                    MediaType.MOVIE,
                    title,
                    year=year,
                    genres=("Animation",),
                    countries=("JP",),
                )
                identification = MetadataIdentificationResult(
                    MetadataIdentificationStatus.NEED_CONFIRM,
                    RecognitionType("C", "Special"),
                    match=CandidateMatchResult(
                        CandidateMatchStatus.NEED_CONFIRM,
                        candidate,
                        72,
                        (
                            CandidateScore(
                                candidate, 72, (ScoreComponent("title", 72, "title match"),)
                            ),
                        ),
                    ),
                    query=title,
                )
                policy = next(
                    value
                    for value in state.managed.runtime.strategy.metadata_policies
                    if value.policy_id == "C" and value.enabled
                )
                review = MetadataReviewService(state.repository).create(
                    processing, identification, policy.policy_id
                )
                review_id = review.review_id
            elif kind == "metadata_correction":
                policy = next(
                    value
                    for value in state.managed.runtime.strategy.metadata_policies
                    if value.policy_id == "C" and value.enabled
                )
                review = MetadataCorrectionService(state.repository, (policy,)).create(
                    processing,
                    MetadataIdentificationResult(
                        MetadataIdentificationStatus.NOT_FOUND,
                        RecognitionType("C", "Special"),
                        query=title,
                    ),
                    policy,
                    ParseResult(title, year=year, original_filename=filename),
                )
                review_id = review.review_id
            elif kind == "classification":
                policy = next(
                    value
                    for value in state.managed.runtime.strategy.classification_policies
                    if value.policy_id == "A" and value.enabled
                )
                review = ClassificationReviewService(state.repository).create(
                    processing,
                    ClassificationResult(
                        policy_id=policy.policy_id,
                        recognition_type_id="C",
                        status=ClassificationStatus.UNCLASSIFIED,
                    ),
                    policy,
                    MediaIdentity(
                        "tmdb",
                        provider_id,
                        MediaType.MOVIE,
                        title,
                        year=year,
                        genres=("Animation",),
                        countries=("JP",),
                        recognition_type_id="C",
                    ),
                    media_library_id="movies",
                )
                review_id = review.review_id
            elif kind in {"conflict", "conflict_overwrite"}:
                plan_document = (preview or {}).get("items", [{}])[0].get("plan") or {}
                destination = plan_document.get("destination") or {}
                target_path = str(
                    destination.get("storageRelativePath")
                    or destination.get("relativePath")
                    or destination.get("path")
                    or ""
                )
                if not target_path:
                    raise RuntimeError("recovery conflict fixture has no prepared target path")
                destination_file = state.managed.root / "destination" / target_path
                destination_file.parent.mkdir(parents=True, exist_ok=True)
                destination_file.write_bytes(b"existing destination must be preserved")
                policy = next(
                    value
                    for value in state.managed.runtime.strategy.organize_policies
                    if value.policy_id == organize_policy_id
                )
                plan = OrganizePlan(
                    source_storage_id="source-storage",
                    target_storage_id="media-target",
                    source=filename,
                    target=target_path,
                    recognition_type_id="C",
                    naming_policy_id="A",
                    classification_policy_id="A",
                    organize_policy_id=policy.policy_id,
                    conflicts=(
                        Conflict(
                            ConflictType.DESTINATION_EXISTS,
                            filename,
                            target_path,
                            "destination already exists",
                        ),
                    ),
                    status=PlanStatus.CONFLICT,
                    plan_id=str(uuid4()),
                    source_location=StorageLocation("source-storage", filename),
                    destination_location=StorageLocation("media-target", target_path),
                )
                waiting = dataclasses.replace(
                    processing,
                    status=TaskItemStatus.WAITING_CONFIRM,
                    stage="waiting_confirm",
                )
                confirmation = ConfirmationService(state.repository).create(
                    task_id=task_id,
                    item_id=current.item_id,
                    plan=plan,
                    policy=policy,
                    item=waiting,
                )
                review_id = confirmation.confirmation_id
        _fixture_defer_task_to_human(state, task_id)
        current = state.repository.get_item(current.item_id) or current
        run = {
            "runId": task_id,
            "taskId": task_id,
            "itemId": current.item_id,
            "previewId": (preview or {}).get("previewId")
            or discovery_document.get("previewId")
            or "",
            "executionId": "",
            "reviewId": review_id,
            "sourcePath": filename,
            "kind": kind,
            "providerId": provider_id,
            "targetPath": target_path,
        }
        if source_file.read_bytes() != b"synthetic recovery media; no real codec parsing":
            raise RuntimeError("zero-mutation recovery fixture changed the source")
        state.recovery_runs[cache_key] = run
        state.recovery_run = state.recovery_run or run
        return dict(run)


def run_task_item_recovery_worker_once(
    state: AppState, *, item_id: str | None = None
) -> dict[str, object]:
    """Run the real resident queued-workflow handler for the recovery Job."""

    if item_id is not None:
        item = state.repository.get_item(item_id)
        if item is not None and state.repository.get_task_scheduling(item.task_id) is not None:
            advanced = _run_manual_task_once(state, task_id=item.task_id)
            current = state.repository.get_item(item_id)
            return {
                "ran": advanced is not None,
                "taskId": item.task_id,
                "analysisCompleted": current.status.value == "waiting_confirm",
                "itemStatus": current.status.value,
            }

    recovery_item_ids = [
        str(value)
        for value in (
            *(run.get("itemId") for run in state.recovery_runs.values()),
            state.recovery_run.get("itemId") if state.recovery_run else None,
            state.recovery_batch_run.get("singleItemId") if state.recovery_batch_run else None,
            state.recovery_batch_run.get("batchEligibleItemId")
            if state.recovery_batch_run
            else None,
        )
        if value is not None and (item_id is None or str(value) == item_id)
    ]
    if item_id is not None and not recovery_item_ids:
        # Linked blocker TaskItems are native recovery subjects too; the
        # explicit ID is read from the product's recovery detail response.
        recovery_item_ids = [item_id]
    if item_id is None and state.recovery_batch_summary_run is not None:
        recovery_item_ids.extend(
            str(value) for value in state.recovery_batch_summary_run["itemIds"]
        )
    if not recovery_item_ids and item_id is not None:
        # A real Run-once execution is not a seeded fixture: its own durable
        # queued continuation is addressed by the exact item identity the
        # operator selected in Task Center, so the same resident handler can
        # advance it without inventing a fixture record.
        recovery_item_ids = [item_id]
    if not recovery_item_ids:
        raise RuntimeError("task-item recovery fixture has not been seeded")
    advanced_task_ids: list[str] = []
    for value in recovery_item_ids:
        item = state.repository.get_item(value)
        if item is None:
            continue
        advanced = _run_manual_task_once(state, task_id=item.task_id)
        if advanced is not None:
            advanced_task_ids.append(advanced.task_id)
    if not advanced_task_ids:
        return {"ran": False, "reason": "no queued Task for the selected recovery items"}
    return {
        "ran": True,
        "taskId": advanced_task_ids[0],
        "taskIds": advanced_task_ids,
    }


def seed_task_item_recovery_batch(state: AppState) -> dict[str, object]:
    """Create exact pinned TaskItems for single and mixed browser recovery."""

    if state.recovery_batch_run is not None:
        return dict(state.recovery_batch_run)

    source_root = state.managed.root / "source"
    files = {
        "Batch/C/BatchSingle.2006.mkv": b"synthetic single recovery source",
        "Batch/C/BatchEligible.2007.mkv": b"synthetic accepted batch source",
        "Batch/C/BatchStale.2008.mkv": b"synthetic stale batch source",
        "Batch/C/BatchUnknown.2009.mkv": b"synthetic unknown effect sibling",
        "Batch/C/BatchSuccess.2010.mkv": b"synthetic successful sibling",
        "Batch/C/BatchIgnored.2011.mkv": b"synthetic ignored sibling",
    }
    for relative_path, content in files.items():
        source = source_root / relative_path
        source.parent.mkdir(parents=True, exist_ok=True)
        source.write_bytes(content)

    scan = StorageScanner(
        state.managed.runtime.create_storages(),
        clock=lambda: datetime.now(UTC) + timedelta(hours=2),
    ).scan(state.managed.runtime.resource_libraries[0])
    if scan.status != "completed":
        raise RuntimeError("recovery batch fixture ResourceLibrary scan did not complete")

    provider = state.managed.metadata_registry.resolve("tmdb")
    existing_candidates = tuple(getattr(provider, "_candidates", ()))
    added_candidates = tuple(
        MediaCandidate(
            "tmdb",
            provider_id,
            MediaType.MOVIE,
            title,
            year=year,
            genres=("Animation",),
            countries=("JP",),
        )
        for provider_id, title, year in (
            ("206", "BatchSingle", 2006),
            ("207", "BatchEligible", 2007),
        )
        if not any(value.provider_id == provider_id for value in existing_candidates)
    )
    provider._candidates = existing_candidates + added_candidates

    active = state.managed.active
    task = PersistentTaskCoordinator(state.repository, state.repository).create(
        "organize",
        execute_authorized=True,
        scope_path="Batch",
        configuration_snapshot_id=active.revision_id,
        configuration_snapshot_digest=active.digest,
        require_configuration_snapshot=True,
        status=PersistentTaskStatus.RUNNING,
    )
    now = datetime.now(UTC)
    identifiers = {
        "single": f"{task.task_id}-single",
        "eligible": f"{task.task_id}-eligible",
        "stale": f"{task.task_id}-stale",
        "success": f"{task.task_id}-success",
        "unknown": f"{task.task_id}-unknown",
        "ignored": f"{task.task_id}-ignored",
    }
    eligible_failure = FailureExplanation(
        category="analysis_interrupted",
        message="the last analysis stopped before any Storage mutation",
        durable_state="failed",
        side_effects="none",
        retry_safe=True,
        next_action="continue this failed item through a fresh pinned DryRun",
    ).encode()
    unknown_failure = FailureExplanation(
        category="execution_outcome_unknown",
        message="the previous operation outcome could not be verified",
        durable_state="investigation_required",
        side_effects="unknown",
        retry_safe=False,
        next_action="inspect the recorded effect evidence before taking another action",
    ).encode()

    def make_item(item_id: str, path: str, status: TaskItemStatus, stage: str, error=None):
        entry = state.managed.runtime.create_storages()["source-storage"].stat(path)
        observed = source_fingerprint("source-storage", "source", entry)
        if observed.state is not OccurrenceState.VERIFIED or observed.value is None:
            raise RuntimeError(f"recovery batch fixture has no verified source identity for {path}")
        occurrence = occurrence_id_for("source-storage", "source", entry.path, observed.value)
        return PersistentTaskItem(
            item_id=item_id,
            task_id=task.task_id,
            storage_id="source-storage",
            resource_library_id="source",
            source_path=path,
            source_display=path,
            status=status,
            stage=stage,
            attempts=1,
            created_at=now,
            updated_at=now,
            error=error,
            source_occurrence_id=occurrence,
            source_fingerprint=observed.value,
            source_fingerprint_state="verified",
        )

    item_specs = (
        (
            identifiers["single"],
            "Batch/C/BatchSingle.2006.mkv",
            TaskItemStatus.FAILED,
            "failed",
            eligible_failure,
        ),
        (
            identifiers["eligible"],
            "Batch/C/BatchEligible.2007.mkv",
            TaskItemStatus.FAILED,
            "failed",
            eligible_failure,
        ),
        (
            identifiers["stale"],
            "Batch/C/BatchStale.2008.mkv",
            TaskItemStatus.FAILED,
            "failed",
            eligible_failure,
        ),
        (
            identifiers["success"],
            "Batch/C/BatchSuccess.2010.mkv",
            TaskItemStatus.SUCCESS,
            "completed",
            None,
        ),
        (
            identifiers["unknown"],
            "Batch/C/BatchUnknown.2009.mkv",
            TaskItemStatus.FAILED,
            "failed",
            unknown_failure,
        ),
        (
            identifiers["ignored"],
            "Batch/C/BatchIgnored.2011.mkv",
            TaskItemStatus.IGNORED,
            "ignored_by_operator",
            None,
        ),
    )
    for item_id, path, status, stage, error in item_specs:
        state.repository.upsert_item(make_item(item_id, path, status, stage, error))

    result_values = (
        PersistentResultRecord(
            result_id=f"{task.task_id}-result-success",
            task_id=task.task_id,
            item_id=identifiers["success"],
            source_storage_id="source-storage",
            source_path="Batch/C/BatchSuccess.2010.mkv",
            destination_storage_id="media-target",
            destination_path="Movies/BatchSingle (2006)/BatchSingle (2006).mkv",
            recognition_type="C",
            provider="tmdb",
            provider_id="230",
            metadata_policy_id="C",
            naming_policy_id="A",
            classification_policy_id="A",
            organize_policy_id="A",
            operation="MOVE",
            status="SUCCESS",
            created_at=now,
            title="BatchSingle",
            completed_operations=("MOVE",),
            effect_certainty="verified_complete",
        ),
        PersistentResultRecord(
            result_id=f"{task.task_id}-result-unknown",
            task_id=task.task_id,
            item_id=identifiers["unknown"],
            source_storage_id="source-storage",
            source_path="Batch/C/BatchUnknown.2009.mkv",
            destination_storage_id="media-target",
            destination_path="Movies/BatchUnknown (2009)/BatchUnknown (2009).mkv",
            recognition_type="C",
            provider="tmdb",
            provider_id="209",
            metadata_policy_id="C",
            naming_policy_id="A",
            classification_policy_id="A",
            organize_policy_id="A",
            operation="MOVE",
            status="FAILED",
            created_at=now,
            title="BatchUnknown",
            completed_operations=("MOVE",),
            effect_certainty="attempted_unverified",
            uncertain_effects=("mutation_outcome",),
            error=unknown_failure,
        ),
    )
    for result in result_values:
        state.repository.append_result(result)

    state.repository.update_task(
        dataclasses.replace(
            task,
            total_items=len(item_specs),
            completed_items=2,
            failed_items=4,
            updated_at=now,
            completed_at=now,
        )
    )
    state.recovery_batch_run = {
        "runId": task.task_id,
        "taskId": task.task_id,
        "singleItemId": identifiers["single"],
        "batchEligibleItemId": identifiers["eligible"],
        "staleItemId": identifiers["stale"],
        "successItemId": identifiers["success"],
        "unknownItemId": identifiers["unknown"],
        "ignoredItemId": identifiers["ignored"],
        "singleSourcePath": "Batch/C/BatchSingle.2006.mkv",
    }
    return dict(state.recovery_batch_run)


def stale_task_item_batch_selection(state: AppState) -> dict[str, object]:
    """Change one selected checkpoint after the browser captured its version."""

    if state.recovery_batch_run is None:
        raise RuntimeError("recovery batch fixture has not been seeded")
    item_id = str(state.recovery_batch_run["staleItemId"])
    item = state.repository.get_item(item_id)
    if item is None:
        raise RuntimeError("selected stale batch fixture item disappeared")
    state.repository.upsert_item(
        dataclasses.replace(item, stage="failed_after_selection", updated_at=datetime.now(UTC))
    )
    return {"changed": True, "itemId": item_id}


def task_item_recovery_batch_state(state: AppState) -> dict[str, object]:
    """Return relative, read-only state for the single and batch browser journey."""

    if state.recovery_batch_run is None:
        return {"available": False}
    run = state.recovery_batch_run
    item_ids = {
        key: str(run[run_key])
        for key, run_key in (
            ("single", "singleItemId"),
            ("eligible", "batchEligibleItemId"),
            ("stale", "staleItemId"),
            ("success", "successItemId"),
            ("unknown", "unknownItemId"),
            ("ignored", "ignoredItemId"),
        )
    }
    items = {key: state.repository.get_item(item_id) for key, item_id in item_ids.items()}
    return {
        "available": True,
        "taskId": run["taskId"],
        "itemIds": item_ids,
        "itemStatuses": {
            key: value.status.value if value is not None else None for key, value in items.items()
        },
        "itemStages": {
            key: value.stage if value is not None else None for key, value in items.items()
        },
        "sourceExists": {
            path: (state.managed.root / "source" / path).is_file()
            for path in (
                "Batch/C/BatchSingle.2006.mkv",
                "Batch/C/BatchEligible.2007.mkv",
            )
        },
        "targetFiles": [
            value.relative_to(state.managed.root / "destination").as_posix()
            for value in (state.managed.root / "destination").rglob("*")
            if value.is_file()
        ],
    }


def batch_summary_recovery_state(state: AppState) -> dict[str, object]:
    """Return read-only state for the two-item real Manual batch summary proof."""

    if state.recovery_batch_summary_run is None:
        return {"available": False}
    run = state.recovery_batch_summary_run
    item_ids = [str(value) for value in run["itemIds"]]
    items = {item_id: state.repository.get_item(item_id) for item_id in item_ids}
    return {
        "available": True,
        "taskId": run["taskId"],
        "itemIds": item_ids,
        "itemStatuses": {
            item_id: value.status.value if value is not None else None
            for item_id, value in items.items()
        },
        "sourceExists": {
            name: (state.managed.root / "source" / name).is_file() for name in run["sourceNames"]
        },
        "targetFiles": [
            value.relative_to(state.managed.root / "destination").as_posix()
            for value in (state.managed.root / "destination").rglob("*")
            if value.is_file()
        ],
    }


def task_item_recovery_state(state: AppState, *, item_id: str | None = None) -> dict[str, object]:
    """Return bounded test-only state for independent source/result assertions."""

    run = next(
        (
            value
            for value in state.recovery_runs.values()
            if item_id is not None and value.get("itemId") == item_id
        ),
        state.recovery_run if item_id is None else None,
    )
    if run is None:
        # A real Run-once execution is not a seeded fixture: the same bounded
        # test-only read resolves it from the explicit item identity the
        # browser already holds.
        if item_id is not None:
            resolved = _run_once_item_state(state, item_id=item_id)
            if resolved is not None:
                return resolved
        return {"available": False}
    task = state.repository.get_task(run["taskId"])
    source = state.repository.get_item(run["itemId"])
    success_item = (
        state.repository.get_item(run["successItemId"]) if run.get("successItemId") else None
    )
    results = state.repository.list_results(run["taskId"], limit=100)
    executions = state.repository.list_manual_executions_for_task(run["taskId"])
    provider = state.managed.metadata_registry.resolve("tmdb")
    return {
        "available": True,
        "taskId": run["taskId"],
        "itemId": run["itemId"],
        "successItemId": run.get("successItemId"),
        "taskStatus": task.status.value if task else None,
        "itemStatus": source.status.value if source else None,
        "itemStage": source.stage if source else None,
        "resultIds": [value.result_id for value in results if value.item_id == run["itemId"]],
        "executionIds": [
            value.execution_id
            for value in executions
            if any(item.task_item_id == run["itemId"] for item in value.items)
        ],
        "sourceResultHistory": [
            {
                "resultId": value.result_id,
                "status": value.status,
                "effectCertainty": value.effect_certainty,
            }
            for value in state.repository.list_results(run["taskId"], limit=100)
            if value.item_id == run["itemId"]
        ],
        "siblingStatuses": {
            value.source_path: value.status.value
            for value in state.repository.list_items(run["taskId"])
            if value.item_id != run["itemId"]
        },
        "providerCalls": getattr(provider, "calls", None),
        "conflictTargetPreserved": (
            (state.managed.root / "destination" / run["targetPath"]).read_bytes()
            == b"existing destination must be preserved"
            if run.get("kind") in {"conflict", "conflict_overwrite"}
            and (state.managed.root / "destination" / run["targetPath"]).is_file()
            else None
        ),
        "sourceExists": (state.managed.root / "source" / run["sourcePath"]).is_file(),
        "successItemStatus": (success_item.status.value if success_item is not None else None),
        "successSourceExists": (
            (state.managed.root / "source" / str(run["successSourcePath"])).is_file()
            if run.get("successSourcePath")
            else None
        ),
        "successResultId": run.get("successResultId"),
        "targetFiles": [
            value.relative_to(state.managed.root / "destination").as_posix()
            for value in (state.managed.root / "destination").rglob("*")
            if value.is_file()
        ],
    }


def task_result_state(state: AppState, *, task_id: str | None = None) -> dict[str, object]:
    """Return bounded durable item/result evidence for one harness Task."""

    if not isinstance(task_id, str) or not task_id.strip():
        return {"available": False}
    task = state.repository.get_task(task_id)
    if task is None:
        return {"available": False}
    return {
        "available": True,
        "taskId": task.task_id,
        "taskStatus": task.status.value,
        "items": [
            {
                "itemId": item.item_id,
                "sourcePath": item.source_path,
                "status": item.status.value,
            }
            for item in state.repository.list_items(task_id, limit=100)
        ],
        "results": [
            {
                "resultId": result.result_id,
                "itemId": result.item_id,
                "sourcePath": result.source_path,
                "status": result.status,
                "effectCertainty": result.effect_certainty,
                "completedOperations": list(result.completed_operations),
            }
            for result in state.repository.list_results(task_id, limit=100)
        ],
    }


def manual_file_state(state: AppState, filename: str = "Three.2003.mkv") -> dict[str, object]:
    """Return relative-only state for one new-task synthetic source file.

    The file identity comes from the harness query string (`file=`); the
    default keeps the original new-task journey file. The name is validated
    against the synthetic fixture set so the read stays bounded to files the
    harness itself created.
    """

    allowed = (
        "One.2001.mkv",
        "Two.2002.mkv",
        "Three.2003.mkv",
        "Four.2004.mkv",
        "Ninth.2009.mkv",
        "Tenth.2010.mkv",
        "Eleventh.2011.mkv",
        "Fifteenth.2015.mkv",
        "Sixteenth.2016.mkv",
        "Dialog/DialogConflict.2022.mkv",
        "Dialog/DialogSibling.2023.mkv",
        "Dialog/DialogNoMatch.2024.mkv",
        "Dialog/DialogRename.2024.mkv",
        "Dialog/DialogReconcile.2027.mkv",
        "Dialog/DialogUnselected.2028.mkv",
        "Dialog/DialogReopen.2029.mkv",
        "Dialog/DialogSubsetFirst.2030.mkv",
        "Dialog/DialogSubsetSecond.2031.mkv",
        "PrimaryLimit/DialogLimit.2032.mkv",
        "Dialog/DialogDirectLoss.2038.mkv",
        "Dialog/DialogSearch.2039.mkv",
        "Dialog/DialogClassify.2040.mkv",
        "Dialog/DialogSkip.2041.mkv",
        "Dialog/Dialog01.2011.mkv",
        "Dialog/DialogMixed.2042.mkv",
        "Dialog/DialogRecognize.2043.mkv",
        "Dialog/DialogNextBlocker.2053.mkv",
        "Dialog/DialogCandidate.2044.mkv",
        "Dialog/DialogSkipSibling.2045.mkv",
        "Dialog/DialogLostResponse.2046.mkv",
        "Dialog/DialogLostSibling.2047.mkv",
        "YearProbe/DialogYear.2025.mkv",
        f"SeasonProbe/{_SEASON_PROBE_TITLE}.2024.S04E01.mkv",
    )
    if filename not in allowed:
        raise RuntimeError(f"harness: unknown manual-file-state file {filename!r}")
    stem = Path(filename).name.split(".")[0]
    source = state.managed.root / "source" / filename
    destination = state.managed.root / "destination"
    targets = sorted(
        path.relative_to(destination).as_posix()
        for path in destination.rglob(f"{stem}*.mkv")
        if path.is_file()
    )
    return {
        "sourceExists": source.is_file(),
        "destinationTargets": targets,
    }


#: The unique Task command of the real standalone processing-chain proof.  It is
#: the supported ``organize`` family with its own durable identity suffix (the
#: exact ``<family>:<identity>`` form the real producers write), so it is real
#: Task Center organizing work *and* the browser spec can isolate its run with
#: the existing server-side exact command filter without touching the seeded
#: population's counts.
PIPELINE_TASK_COMMAND = "organize:harness-standalone"

#: The managed source file the standalone chain organizes.  Its path contains
#: the `/电影/` directory the checked Active recognition rules match to
#: RecognitionType A, and its identity ("Two", 2002, Animation/JP) is distinct
#: from the Manual journey's "One" so no destination conflict can mask the
#: executor's durable MOVE steps.
PIPELINE_SOURCE_FILE = "电影/Two.2002.mkv"


# The authority-refusal fixture's own ResourceLibrary-relative scope and its
# two eligible remaining sources.
AUTHORITY_SCOPE = "Authority"
AUTHORITY_FIRST_FILE = "Seven.2007.mkv"
AUTHORITY_SECOND_FILE = "Eight.2008.mkv"
AUTHORITY_MISSING_PIN_SCOPE = "AuthorityMissingPin"
AUTHORITY_MISSING_PIN_FILES = ("BrokenPinA.2017.mkv", "BrokenPinB.2018.mkv")
AUTHORITY_TARGETS = (
    "Movies/Movies/Anime/Seven (2007) [tmdbid-107]/Seven (2007).mkv",
    "Movies/Movies/Anime/Eight (2008) [tmdbid-108]/Eight (2008).mkv",
)

#: The exact definition-bound scope used as a second current Automation
#: The managed definition whose exact reviewed scope holds the continuation
#: fixture.  A mutation-authorized remaining-scope continuation is admitted only
#: with a live published Enabled definition and current permission, so the
#: fixture publishes the real definition.
CONTINUATION_DEFINITION_ID = "harness-continuation"
CONTINUATION_SCOPE = "C/Continuation"


def publish_configuration_successor(state: AppState):
    """Publish a checked, operationally identical B successor for pin tests."""

    service = state.managed.configuration_service
    active = service.active()
    if active is None:
        raise RuntimeError("temporary managed configuration has no Active revision")
    draft = service.import_draft(active.document, actor="harness-authority-successor")
    validated = service.validate(draft.revision_id, actor="harness-authority-successor")
    objects = state.api._configuration_services.objects
    if objects is None:
        raise RuntimeError("temporary managed configuration object service is unavailable")
    for storage_id in ("source-storage", "media-target"):
        checked = objects.storage_check(
            validated.revision_id,
            storage_id=storage_id,
            expected_version=validated.version,
            expected_digest=validated.digest,
            actor="harness-authority-successor",
        )
        if checked.status is not ConfigurationStorageCheckStatus.PASSED:
            raise RuntimeError(f"successor Storage check failed for {storage_id}")
    strategy = objects.recognition_strategy_test(
        validated.revision_id,
        expected_version=validated.version,
        expected_digest=validated.digest,
        actor="harness-authority-successor",
        resource_library_id="source",
        synthetic_path="Example.Movie.2024.1080p.mkv",
    )
    if strategy.status is not ConfigurationStrategyTestStatus.COMPLETED:
        raise RuntimeError("successor recognition strategy test did not complete")
    destination = objects.destination_precheck(
        validated.revision_id,
        expected_version=validated.version,
        expected_digest=validated.digest,
        actor="harness-authority-successor",
        recognition_type="C",
        sample={
            "title": "One",
            "mediaType": "movie",
            "year": 2001,
            "genres": ["Animation"],
            "countries": ["JP"],
            "extension": "mkv",
        },
    )
    if destination.status is not ConfigurationDestinationPrecheckStatus.COMPLETED:
        raise RuntimeError("successor destination precheck did not complete")
    return objects.activate_checked(
        validated.revision_id,
        expected_version=validated.version,
        actor="harness-authority-successor",
    )


def authority_execution_state(
    state: AppState, *, source_task_id: str | None = None
) -> dict[str, object]:
    """Expose only the authority-pin and fixture-file evidence for the browser proof."""

    task = state.repository.get_task(source_task_id) if source_task_id else None
    active = state.managed.configuration_service.active()
    scope = task.scope_path if task is not None and task.scope_path else AUTHORITY_SCOPE
    if scope == AUTHORITY_MISSING_PIN_SCOPE:
        filenames = AUTHORITY_MISSING_PIN_FILES
    else:
        filenames = (AUTHORITY_FIRST_FILE, AUTHORITY_SECOND_FILE)
    source_root = state.managed.root / "source" / scope
    destination_root = state.managed.root / "destination"
    destination_paths = AUTHORITY_TARGETS if scope == AUTHORITY_SCOPE else ()
    return {
        "available": task is not None,
        "sourceTaskId": task.task_id if task else None,
        "scope": scope,
        "sourceTaskStatus": task.status.value if task else None,
        "taskSnapshotId": task.configuration_snapshot_id if task else None,
        "taskSnapshotDigest": task.configuration_snapshot_digest if task else None,
        "activeSnapshotId": active.revision_id if active else None,
        "activeSnapshotDigest": active.digest if active else None,
        "sourceFiles": {filename: (source_root / filename).is_file() for filename in filenames},
        "destinationFiles": sorted(
            relative_path
            for relative_path in destination_paths
            if (destination_root / relative_path).is_file()
        ),
    }


def seed_authority_refusal(state: AppState, *, missing_snapshot: bool = False) -> dict[str, object]:
    """Create one real unfinished Task whose recorded pin is no longer current.

    The retired remaining-scope Preview entrance must stay an ordinary unknown
    route and inspect no historical pin.  The Task itself is a normal current
    running admission with two still-undecided sources.
    """

    active = state.managed.active
    current_active = state.managed.configuration_service.active() or active
    source_root = state.managed.root / "source"
    fixture_scope = AUTHORITY_MISSING_PIN_SCOPE if missing_snapshot else AUTHORITY_SCOPE
    fixture_files = (
        AUTHORITY_MISSING_PIN_FILES
        if missing_snapshot
        else (AUTHORITY_FIRST_FILE, AUTHORITY_SECOND_FILE)
    )
    authority_root = source_root / fixture_scope
    authority_root.mkdir(parents=True, exist_ok=True)
    (authority_root / fixture_files[0]).write_bytes(b"authority synthetic media")
    (authority_root / fixture_files[1]).write_bytes(b"authority synthetic media two")
    coordinator = PersistentTaskCoordinator(state.repository, state.repository)
    task_snapshot_id = (
        "harness-missing-configuration-revision" if missing_snapshot else active.revision_id
    )
    task = coordinator.create(
        "organize",
        execute_authorized=True,
        scope_path=fixture_scope,
        item_limit=2,
        configuration_snapshot_id=task_snapshot_id,
        configuration_snapshot_digest=current_active.digest if missing_snapshot else active.digest,
        require_configuration_snapshot=True,
    )
    successor = None if missing_snapshot else publish_configuration_successor(state)
    return {
        "taskId": task.task_id,
        "status": task.status.value,
        "scope": fixture_scope,
        "taskSnapshotId": task_snapshot_id,
        "activeSnapshotId": (successor.revision_id if successor else current_active.revision_id),
        "remainingSources": list(fixture_files),
    }


def run_automation_run_once_worker(
    state: AppState, *, discovery_id: str, failure_fixture: str = ""
) -> dict[str, object]:
    """Advance the explicit Run once Task through the resident Task engine.

    The named failure fixture injects a bounded pre-effect failure at the real
    Executor seam; every other sibling executes normally against the temporary
    roots.  No Job row or second engine exists on this path.

    ``publication`` (A48-01) is a different, explicit fault: it fails exactly
    ONE terminal-completed ``release_scheduled_claim`` SQLite write with
    ``sqlite3.OperationalError("database is locked")`` — the same real
    boundary the Python fault regression uses — so the unmodified engine
    durably publishes its own flow failure after the confirmed execution's
    real Storage effects.  No Task/status/Result row is fabricated here.
    """

    task = state.repository.get_task(discovery_id)
    scheduling = state.repository.get_task_scheduling(discovery_id)
    if task is not None and scheduling is not None:
        if failure_fixture == "publication":
            original_release = SQLiteTaskRepository.release_scheduled_claim
            injection = {"count": 0}

            def one_failed_publication(repository, *args, **kwargs):
                published = kwargs.get("task")
                if (
                    not injection["count"]
                    and published is not None
                    and published.status.value == "completed"
                ):
                    injection["count"] += 1
                    raise sqlite3.OperationalError("database is locked")
                return original_release(repository, *args, **kwargs)

            with patch.object(
                SQLiteTaskRepository, "release_scheduled_claim", one_failed_publication
            ):
                advanced = _run_manual_task_once(state, task_id=task.task_id)
            return {
                "advanced": advanced is not None,
                "taskId": task.task_id,
                "publicationFailures": injection["count"],
                "status": state.repository.get_task(task.task_id).status.value,
            }
        failed_sources = {
            "first": ("One.2001.mkv",),
            "one": ("Two.2002.mkv",),
            "two": ("Two.2002.mkv", "Three.2003.mkv"),
            "third": ("Three.2003.mkv",),
        }.get(failure_fixture)
        if failed_sources:
            executor = _failure_for_named_execution_items(failed_sources)
            with patch(
                "mediaflow.application.automation_definition_execution.OrganizerExecutor",
                lambda *_args: executor,
            ):
                advanced = _run_manual_task_once(state, task_id=task.task_id)
        else:
            advanced = _run_manual_task_once(state, task_id=task.task_id)
        current = state.repository.get_task(task.task_id)
        items = state.repository.list_items(task.task_id)
        return {
            "advanced": advanced is not None,
            "taskId": task.task_id,
            "status": current.status.value if current is not None else None,
            "failedItemIds": [
                value.item_id for value in items if value.status.value in {"failed", "partial"}
            ],
            "successItemIds": [value.item_id for value in items if value.status.value == "success"],
        }

    # A Run once URL may still carry its bounded discovery identity: advance
    # that production discovery Task rather than inventing a Job.
    service = state.api._organizing_preparation.discovery
    if service is None or not discovery_id:
        return {"advanced": False, "reason": "Run once Task was not found"}
    discovery = state.repository.get_media_discovery(discovery_id)
    if discovery is None or not discovery.organize_task_id:
        return {"advanced": False, "reason": "Run once Task was not found"}
    advanced = _run_manual_task_once(state, task_id=discovery.organize_task_id)
    current = state.repository.get_task(discovery.organize_task_id)
    return {
        "advanced": advanced is not None,
        "taskId": discovery.organize_task_id,
        "status": current.status.value if current is not None else None,
    }


def automation_run_once_state(state: AppState, *, discovery_id: str) -> dict[str, object]:
    """Report the durable Run-once manifest for the browser proof.

    Bounded reads only: the exact frozen source paths and the durable origin.
    No Storage, Provider or work is touched.
    """

    task = state.repository.get_task(discovery_id)
    scheduling = state.repository.get_task_scheduling(discovery_id)
    if task is not None and scheduling is not None:
        document = state.api._organizing_preparation.run_once.document(
            state.api._organizing_preparation.run_once.get(discovery_id)
        )
        items = state.repository.list_items(task.task_id)
        return {
            "found": True,
            **document,
            "discoveryId": task.task_id,
            "scopePath": task.scope_path,
            "sources": [item.source_path for item in items],
            "primarySourceCount": len(items),
            "items": [
                {"itemId": item.item_id, "status": item.status.value, "path": item.source_path}
                for item in items
            ],
        }

    service = state.api._organizing_preparation.discovery
    if service is None or not discovery_id:
        return {"found": False}
    try:
        discovery = service.get(discovery_id)
    except Exception:
        return {"found": False}
    origin = discovery.definition_origin
    return {
        "found": True,
        "discoveryId": discovery.discovery_id,
        "status": discovery.status.value,
        "primarySourceCount": len(discovery.sources),
        "sources": [item.get("path") for item in discovery.sources],
        "intentId": discovery.intent_id,
        "frozen": discovery.frozen_at is not None,
        "definitionId": origin.definition_id if origin is not None else None,
        "sourceScope": origin.source_scope if origin is not None else None,
        "effectivePrimaryLimit": (origin.effective_primary_limit if origin is not None else None),
    }


def automation_lifecycle_state(
    state: AppState, definition_id: str | None = None
) -> dict[str, object]:
    """Report the durable definition/authority state for the lifecycle proof.

    Bounded reads only: the Active definitions, the definition's current
    published Enabled state and the linked occurrence count. No Storage,
    Provider or work is touched.
    """

    configuration_service = state.managed.configuration_service
    active = configuration_service.active()
    target_id = harness_definition_id(state, definition_id)
    definitions = (
        [
            {
                "id": item.get("id"),
                "name": item.get("name"),
                "enabled": item.get("enabled"),
                "mode": item.get("mode"),
                "resourceLibraryId": item.get("resourceLibraryId"),
                "itemLimit": item.get("itemLimit"),
                "sourceScope": item.get("sourceScope"),
                "intervalSeconds": item.get("intervalSeconds"),
                "cron": item.get("cron"),
                "timezone": item.get("timezone"),
            }
            for item in active.document.get("automationTaskDefinitions", [])
        ]
        if active is not None
        else []
    )
    occurrences = state.api._automation.occurrences
    authority_state = None
    if active is not None:
        stored = next(
            (
                item
                for item in active.document.get("automationTaskDefinitions", [])
                if isinstance(item, dict) and item.get("id") == target_id
            ),
            None,
        )
        authority_state = {
            "status": "active" if stored is not None and stored.get("enabled") is True else "none",
        }
    occurrence_total = 0
    if occurrences is not None:
        try:
            occurrence_total = len(occurrences.list(target_id, limit=20))
        except Exception:
            occurrence_total = 0
    return {
        "activeRevisionId": active.revision_id if active is not None else None,
        "definitions": definitions,
        "authority": authority_state,
        "occurrenceTotal": occurrence_total,
    }


def open_automation_definition_draft(
    state: AppState, definition_id: str | None = None
) -> dict[str, object]:
    """Open one real successor Draft with an unpublished definition candidate.

    The corrupt-history browser proof needs a same-ID Draft candidate that was
    never published, created through the real managed Draft authority (not a
    database edit). It returns the Draft revision identity so the caller can
    assert the candidate stayed stored yet was never presented as the removed
    definition's published history.
    """

    configuration_service = state.managed.configuration_service
    active = configuration_service.active()
    if active is None:
        return {"error": "no Active configuration"}
    try:
        draft = configuration_service.create_successor_draft(
            actor="harness",
            expected_active_revision_id=active.revision_id,
            expected_active_version=active.revision_sequence or active.version,
            expected_active_digest=active.digest,
            verified_active=active,
        )
        document = copy.deepcopy(draft.document)
        definitions = document.get("automationTaskDefinitions")
        if not isinstance(definitions, list):
            return {"error": "Active carries no Automation definition section"}
        target_id = harness_definition_id(state, definition_id)
        candidate = next(
            (
                item
                for item in definitions
                if isinstance(item, dict) and item.get("id") == target_id
            ),
            None,
        )
        if candidate is None:
            return {"error": "the lifecycle definition is not present in the Active"}
        candidate["name"] = AUTOMATION_LIFECYCLE_DRAFT_NAME
        edited = configuration_service.edit_draft(
            draft.revision_id,
            document,
            expected_version=draft.version,
            actor="harness",
        )
    except Exception as error:
        return {"error": f"draft open failed: {type(error).__name__}"}
    return {
        "draftRevisionId": edited.revision_id,
        "draftName": AUTOMATION_LIFECYCLE_DRAFT_NAME,
    }


def restore_source_media(state: AppState) -> dict[str, object]:
    """Recreate the deterministic source media the browser journeys organize.

    A real Move execution genuinely relocates the source file, so a later
    sequential test would find an empty scope.  This restores the exact original
    synthetic bytes under the same ResourceLibrary-relative paths so every test
    starts from the same known population.  It is a test-fixture control only:
    it writes the temporary harness source root, never a product code path.
    """

    source_root = state.managed.root / "source"
    (source_root / "电影/Three.2003.mkv").unlink(missing_ok=True)
    # The scoped definition fixtures. They are restored below rather than only
    # deleted: a narrowed success scope must still hold its two primaries after
    # a previous test moved one of them, otherwise the next journey would find
    # an empty scope and report a misleading refusal.
    scoped_fixtures = {
        "电影/One.2001.mkv": b"synthetic browser media",
        "电影/Two.2002.mkv": b"second synthetic browser media",
    }
    for relative_path in scoped_fixtures:
        (source_root / relative_path).unlink(missing_ok=True)
    # The Run-once restart journey executes these same deterministic fixtures
    # through OrganizerExecutor. Restore their source files before the next
    # browser test and clear only their known outputs from this temporary
    # harness destination, so an earlier successful Move cannot turn a later
    # preview into an unrelated destination conflict.
    destination_root = state.managed.root / "destination"
    fixture_outputs = (
        ("One", 2001, "101"),
        ("Two", 2002, "102"),
        ("Three", 2003, "103"),
        ("Four", 2004, "104"),
        ("Incoming", 2020, "120"),
    )
    for title, year, provider_id in fixture_outputs:
        directory_name = f"{title} ({year}) [tmdbid-{provider_id}]"
        filename = f"{title} ({year}).mkv"
        output = destination_root / "Movies" / "Movies" / "Anime" / directory_name / filename
        output.unlink(missing_ok=True)
        parent = output.parent
        while parent != destination_root:
            try:
                parent.rmdir()
            except OSError:
                break
            parent = parent.parent
    files = {
        "One.2001.mkv": b"synthetic browser media",
        "Two.2002.mkv": b"second synthetic browser media",
        "Three.2003.mkv": b"new-task synthetic browser media",
        "Four.2004.mkv": b"default-origin synthetic browser media",
        # Slice59 Task59.4: one unique source for the hosted in-progress
        # preparation reopen. No other journey selects or executes it, so the
        # deliberately unfinished preparation cannot take a sibling fixture.
        "Task59Reopen.2049.mkv": b"slice59 in-progress preparation synthetic media",
        **scoped_fixtures,
    }
    for relative_path, content in files.items():
        target = source_root / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    incoming_file = state.managed.root / "incoming-source" / "Incoming" / "Incoming.2020.mkv"
    incoming_file.parent.mkdir(parents=True, exist_ok=True)
    incoming_file.write_bytes(b"non-empty library root synthetic media")
    old = time.time() - 86400
    os.utime(incoming_file, (old, old))
    scan = StorageScanner(
        state.managed.runtime.create_storages(),
        clock=lambda: datetime.now(UTC) + timedelta(hours=2),
    ).scan(state.managed.runtime.resource_libraries[0])
    if scan.status != "completed":
        raise RuntimeError("restored harness media could not be reindexed")
    return {"restored": sorted(files), "indexStatus": scan.status}


def seed_scheduled_worker_scope(state: AppState) -> dict[str, object]:
    """Create and index one recognized source under an exact scoped definition."""

    relative_path = "电影/One.2001.mkv"
    target = state.managed.root / "source" / relative_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"scheduled Worker exact Preview fixture")
    scan = StorageScanner(
        state.managed.runtime.create_storages(),
        clock=lambda: datetime.now(UTC) + timedelta(hours=2),
    ).scan(state.managed.runtime.resource_libraries[0])
    if scan.status != "completed":
        raise RuntimeError("scheduled Worker fixture could not be indexed")
    entry = state.managed.runtime.create_storages()["source-storage"].stat(relative_path)
    observed = source_fingerprint("source-storage", "source", entry)
    return {
        "sourcePath": relative_path,
        "scanStatus": scan.status,
        "observed": observed.state is OccurrenceState.VERIFIED,
    }


def seed_run_once_mixed_scope(state: AppState, *, conflict=True) -> dict[str, object]:
    """Create and index two recognized sources for the native mixed-recovery run."""

    files = {
        "电影/One.2001.mkv": b"synthetic browser media",
        "电影/Two.2002.mkv": b"second synthetic browser media",
    }
    for relative_path, content in files.items():
        target = state.managed.root / "source" / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    if conflict:
        # Create a real destination collision from the existing zero-mutation planner.
        runtime = state.managed.runtime
        storages = runtime.create_storages()
        strategy = strategy_runner_from_configuration(
            runtime.strategy, state.managed.metadata_registry, storages=storages
        )
        service = MediaOrganizerService(
            strategy,
            StorageScanner(storages),
            storages,
            {v.library_id: v for v in runtime.media_libraries},
            runtime.strategy.recognition_type_policies,
            JsonLinesOperationHistoryRepository(
                state.managed.root / "run-once-fixture-analysis.jsonl"
            ),
            source_display_roots=dict(runtime.resource_display_roots),
        )
        result = service.process_file(
            "电影/Two.2002.mkv",
            resource_library=runtime.resource_libraries[0],
            storage_path="电影/Two.2002.mkv",
            execute=False,
        )
        if result.plan is None:
            raise RuntimeError("Run once conflict fixture has no actual plan")
        collision = state.managed.root / "destination" / result.plan.destination_location.path
        collision.parent.mkdir(parents=True, exist_ok=True)
        collision.write_bytes(b"preserve existing destination")
    scan = StorageScanner(
        state.managed.runtime.create_storages(),
        clock=lambda: datetime.now(UTC) + timedelta(hours=2),
    ).scan(state.managed.runtime.resource_libraries[0])
    if scan.status != "completed":
        raise RuntimeError("mixed Run-once fixture could not be indexed")
    return {"sourcePaths": sorted(files), "scanStatus": scan.status}


def seed_run_once_two_failure_scope(state: AppState) -> dict[str, object]:
    """Create and index three recognized sources for the two-failure journey.

    Three items, two of which the harness Worker will fail before any Storage
    mutation.  That is exactly the shape the read model must reconcile per
    original item: recovering only one failure can never resolve the record.
    """

    files = {
        "电影/One.2001.mkv": b"synthetic browser media",
        "电影/Two.2002.mkv": b"second synthetic browser media",
        "电影/Three.2003.mkv": b"third synthetic browser media",
    }
    for relative_path, content in files.items():
        target = state.managed.root / "source" / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    scan = StorageScanner(
        state.managed.runtime.create_storages(),
        clock=lambda: datetime.now(UTC) + timedelta(hours=2),
    ).scan(state.managed.runtime.resource_libraries[0])
    if scan.status != "completed":
        raise RuntimeError("two-failure Run-once fixture could not be indexed")
    return {"sourcePaths": sorted(files), "scanStatus": scan.status}


def reset_automation_definitions(state: AppState) -> dict[str, object]:
    """Publish an empty Automation section through the real managed authority.

    The isolated browser journey runs several sequential tests against one
    temporary configuration store. Each test must start from a known definition
    population, so this control route performs a real focused successor
    publication that removes every definition — the same production boundary
    the browser exercises, not a database edit. The removed definitions'
    Scheduler due-state rows are cleared through the runtime repository, so a
    later journey recreating the same definition ID starts with a fresh due
    state exactly as a genuinely new definition would.
    """

    configuration_service = state.managed.configuration_service
    active = configuration_service.active()
    if active is None:
        return {"error": "no Active configuration"}
    definition_ids = [
        str(item.get("id"))
        for item in active.document.get("automationTaskDefinitions", [])
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    ]
    draft = configuration_service.create_successor_draft(
        actor="harness",
        expected_active_revision_id=active.revision_id,
        expected_active_version=active.revision_sequence or active.version,
        expected_active_digest=active.digest,
        verified_active=active,
    )
    document = copy.deepcopy(draft.document)
    document["automationTaskDefinitions"] = []
    edited = configuration_service.edit_draft(
        draft.revision_id,
        document,
        expected_version=draft.version,
        actor="harness",
        audit_context={
            "kind": "schedule",
            "objectId": "",
            "action": "harness_reset",
            "before": None,
            "after": None,
        },
    )
    validated = configuration_service.validate(edited.revision_id, actor="harness")
    if validated.status.value != "validated":
        return {"error": "reset validation failed", "errors": list(validated.validation_errors)}
    activated = configuration_service.activate(
        validated.revision_id,
        expected_version=validated.version,
        actor="harness",
    )
    state.repository.clear_automation_definition_schedule_states(tuple(definition_ids))
    return {
        "removed": definition_ids,
        "activeRevisionId": activated.revision_id,
    }


def automation_record_evidence(
    state: AppState, *, definition_id: str | None = None, run_id: str | None = None
) -> dict[str, object]:
    """Exact numeric Automation records evidence for the browser journey.

    A native assertion must compare a real numeric total and a real record
    identity, not a substring of the rendered text.  This reads the same
    bounded window and the same population predicate the Automation records
    page uses, through the real repository, and never mutates anything.
    """

    arguments: dict[str, object] = {
        "limit": 100,
        "automation_admissions": True,
        "record_evidence": True,
    }
    if definition_id:
        arguments["definition_id"] = definition_id
    try:
        window = state.repository.operations_runs_window(**arguments)
    except Exception as error:  # pragma: no cover - diagnostic only
        return {"available": False, "reason": str(error)}
    page = list(window.page)
    document: dict[str, object] = {
        "available": True,
        "total": int(window.total),
        "statusCounts": dict(window.status_counts),
        "population": [item.run_id for item in page],
        "definitionId": definition_id,
        "sideEffects": "none",
    }
    if run_id:
        record = next((item for item in page if item.task_id == run_id), None)
        if record is None:
            document["record"] = None
        else:
            document["record"] = {
                "runId": record.run_id,
                "taskId": record.task_id,
                "status": record.status.value,
                "organized": record.organized_successfully,
                "successItems": record.organization_success_items,
                "uncertainSuccessItems": record.uncertain_success_items,
                "admittedItemBound": record.admitted_item_bound,
                "reachedItemBound": record.reached_item_bound,
            }
            # The same real read the browser's records page consumes: the
            # per-original-item handling coverage and the concrete failure
            # evidence, so a native assertion can compare exact numbers instead
            # of scraping rendered Chinese text.
            if record.task_id:
                handling = state.repository.automation_linked_handling((record.task_id,))
                document["handling"] = handling.get(record.task_id)
                evidence = state.repository.automation_record_failure_evidence((record.task_id,))
                document["failureEvidence"] = evidence.get(record.task_id)
                from mediaflow.application.automation_record_display import (
                    automation_record_display,
                )

                document["recordOutcome"] = automation_record_display(
                    record, evidence.get(record.task_id)
                )
                original = record.automation_record_evidence or {}
                document["recordStartedAt"] = original.get("record_started_at")
                document["recordFinishedAt"] = original.get("record_finished_at")
    return document


def seed_automation_record_page(state: AppState, *, runs: int = 26) -> dict[str, object]:
    """Emit many real scheduled occurrences of the fixture definition.

    The native records journey must traverse *beyond* one page through the real
    UI controls, and must do so over genuinely admitted runs rather than a
    fabricated row set. Each call advances the Scheduler clock by one interval
    so the resident Scheduler emits one more due occurrence through its own
    production path; the returned count is the durable occurrence population
    the Automation records read now sees.
    """

    from mediaflow.application.automation import IntervalScheduler
    from mediaflow.domain.automation import SchedulerConfigurationSnapshot

    configuration_service = state.managed.configuration_service
    active = configuration_service.active()
    if active is None:
        return {"error": "no Active configuration"}
    runtime = with_managed_snapshot(
        load_managed_runtime_configuration(
            active.document,
            bootstrap_database_path=str(state.database),
        ),
        snapshot_id=active.revision_id,
        digest=active.digest,
        version=active.version,
    )
    emitted: list[str] = []
    # Every emitted occurrence is dated in the *past*: a future-dated population
    # would outrank genuinely newer records on the newest-first page and make an
    # unrelated journey's record unreachable.
    clock = datetime.now(UTC) - timedelta(seconds=3601 * (max(1, min(60, int(runs))) + 1))
    for _ in range(max(1, min(60, int(runs)))):
        scheduler = IntervalScheduler(
            state.repository,
            configuration_snapshot_resolver=lambda: SchedulerConfigurationSnapshot(
                active.revision_id,
                active.digest,
                runtime.automation_maximum_active_jobs,
                tuple(runtime.automation_task_definitions),
                active.version,
                tuple(item.library_id for item in runtime.resource_libraries),
                tuple(item.library_id for item in runtime.resource_libraries if item.enabled),
            ),
        )
        clock = clock + timedelta(seconds=3601)
        jobs = scheduler.tick(clock)
        if not jobs:
            break
        emitted.extend(task.task_id for task in jobs)
    # The admitted-run population is read through the same bounded window the
    # Automation records page uses, so this reports the real record total the
    # browser will see rather than one definition's occurrence count.
    window = state.repository.operations_runs_window(limit=100, automation_admissions=True)
    return {
        "emitted": emitted,
        "recordTotal": int(window.total),
    }


def crowd_automation_command_trail(state: AppState, *, edits: int) -> dict[str, object]:
    """Publish ordinary focused Automation edits to crowd the command trail.

    The Copy-reconciliation proof must cross the production paging boundary the
    real browser journey cannot reach economically by clicking: after a real
    Copy commits, this control publishes ordinary focused successor revisions
    (the same ``AutomationWorkspaceCommandService`` commands the browser issues,
    not database writes) so the committed Copy's command row is only reachable
    by a reader that pages the durable ledger with a real cursor. The edit
    target is deliberately a definition other than the copy's source, matching
    the shape B reproduced.
    """

    workspace = state.api._automation.workspace
    configuration_service = state.managed.configuration_service
    active = configuration_service.active()
    if workspace is None or active is None:
        return {"error": "no Active Automation workspace"}
    definition_ids = [
        str(item.get("id"))
        for item in active.document.get("automationTaskDefinitions", [])
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    ]
    if not definition_ids:
        return {"error": "no definition to crowd the trail with"}
    target = definition_ids[-1]
    published = 0
    for index in range(max(0, int(edits))):
        try:
            current = configuration_service.active()
            if current is None:
                break
            workspace.save_object(
                {"id": target, "name": f"Harness crowd {index}"},
                actor="harness",
                object_id=target,
                expected_revision_id=current.revision_id,
                expected_version=current.revision_sequence or current.version,
                expected_digest=current.digest,
            )
        except Exception as error:
            return {
                "error": f"crowd publication failed: {type(error).__name__}",
                "published": published,
            }
        published += 1
    return {"published": published, "target": target}


def run_automation_scheduler_tick(
    state: AppState, definition_id: str | None = None
) -> dict[str, object]:
    """Invoke the real managed-definition Scheduler once against the Active.

    The retained-history proof needs a real due occurrence emitted by the
    production Scheduler — not a database edit — so this control constructs
    the exact resident Scheduler assembly (one repository, the managed
    snapshot resolver, the Active definitions) and calls ``tick`` once. The
    emitted occurrence, Job and due-state advance are the same durable rows
    the resident service writes.
    """

    from mediaflow.application.automation import IntervalScheduler
    from mediaflow.domain.automation import SchedulerConfigurationSnapshot

    configuration_service = state.managed.configuration_service
    active = configuration_service.active()
    if active is None:
        return {"error": "no Active configuration"}
    try:
        runtime = with_managed_snapshot(
            load_managed_runtime_configuration(
                active.document,
                bootstrap_database_path=str(state.database),
            ),
            snapshot_id=active.revision_id,
            digest=active.digest,
            version=active.version,
        )
    except Exception as error:
        return {"error": f"runtime configuration did not load: {type(error).__name__}"}
    scheduler = IntervalScheduler(
        state.repository,
        execution_authority=state.api._automation.execution_authority,
        configuration_snapshot_resolver=lambda: SchedulerConfigurationSnapshot(
            active.revision_id,
            active.digest,
            runtime.automation_maximum_active_jobs,
            tuple(runtime.automation_task_definitions),
            active.version,
            tuple(item.library_id for item in runtime.resource_libraries),
            tuple(item.library_id for item in runtime.resource_libraries if item.enabled),
        ),
    )
    emitted = scheduler.tick()
    target_id = harness_definition_id(state, definition_id)
    occurrences = (
        state.repository.list_automation_definition_occurrences(target_id, limit=20)
        if target_id is not None
        else []
    )
    return {
        "emitted": [
            (
                state.repository.get_run_display_context(task.task_id).origin_definition_id
                if state.repository.get_run_display_context(task.task_id) is not None
                else None
            )
            for task in emitted
        ],
        "occurrenceTotal": len(occurrences),
    }


def run_automation_definition_worker_once(
    state: AppState, *, definition_id: str | None = None
) -> dict[str, object]:
    """Run one emitted definition occurrence through the production Task engine."""

    from mediaflow.application.manual_task_engine import ManualTaskEngineWorker
    from mediaflow.application.task_scheduling import TaskSchedulingService
    from mediaflow.infrastructure.sqlite_runtime import SCHEMA_VERSION
    from mediaflow.resident_entry import _automatic_task_runner

    resolved_definition_id = definition_id or AUTOMATION_LIFECYCLE_DEFINITION_ID
    occurrence = state.repository.get_latest_automation_definition_occurrence(
        resolved_definition_id
    )
    if occurrence is None:
        return {"ran": False, "reason": "no emitted definition occurrence"}
    if state.managed.config_path is None:
        return {"ran": False, "reason": "the resident Worker has no managed config path"}
    active = state.managed.configuration_service.active()
    if active is None:
        return {"ran": False, "reason": "no Active configuration"}
    task = state.repository.get_task(occurrence.task_id)
    if task is None:
        return {"ran": False, "reason": "the occurrence Task is unavailable"}
    scheduling = TaskSchedulingService(
        state.repository,
        capacity=state.managed.runtime.automation_maximum_active_jobs,
    )
    worker_id = "harness-automation-definition-worker"
    # The resident Worker registers for the oldest queued Task's admitted pin
    # (the scheduling kernel's ``pending_snapshot``), not today's Active.  A
    # definition disabled after admission must still be claimed under its
    # original pin so the live authority check can stop it and record why.
    state.repository.register_worker(
        worker_id,
        worker_id,
        5.0,
        ("organize",),
        task.configuration_snapshot_id,
        task.configuration_snapshot_digest,
        SCHEMA_VERSION,
        datetime.now(UTC),
    )
    worker = ManualTaskEngineWorker(
        state.repository,
        scheduling,
        None,
        None,
        worker_id=worker_id,
        automatic_runner=_automatic_task_runner(
            state.repository, str(state.managed.config_path), scheduling
        ),
        notice=lambda line: None,
    )
    with patch(
        "mediaflow.resident_entry.metadata_provider_registry_from_environment",
        lambda _provider_ids: state.managed.metadata_registry,
    ):
        completed = worker.run_next()
    state.repository.stop_worker(worker_id, datetime.now(UTC))
    if completed is None:
        return {"ran": False, "reason": "no claimable scheduled definition Task"}
    if completed.task_id != task.task_id:
        return {
            "ran": False,
            "reason": "the Worker claimed a different Task",
            "taskId": completed.task_id,
        }
    persisted_occurrence = state.repository.get_latest_automation_definition_occurrence(
        resolved_definition_id
    )
    return {
        "ran": True,
        "taskId": completed.task_id,
        "taskStatus": completed.status.value,
        "occurrenceId": occurrence.occurrence_id,
        "occurrenceTaskId": (
            persisted_occurrence.task_id if persisted_occurrence is not None else None
        ),
    }


def corrupt_automation_published_history(
    state: AppState, definition_id: str | None = None
) -> dict[str, object]:
    """Corrupt the retained published revisions that carry the definition.

    The real browser journey must prove the actionable unavailable state for
    structurally corrupt published evidence — the shape B reproduced — without
    the browser editing SQLite. This control corrupts the
    ``automationTaskDefinitions`` section of every superseded published revision
    that carries the definition, keeping each revision ID, its stored digest and
    its positive activation audit exactly as durable authority recorded them.
    Every retained candidate is corrupted deliberately: a still-intact revision
    would otherwise resolve the history legitimately (for example through a
    retained occurrence pin), which is correct product behavior but not the
    corrupt-evidence scenario under test. It is harness infrastructure, not a
    product endpoint, and it never touches production configuration.
    """

    import sqlite3

    repository = state.managed.configuration_repository
    requested_id = definition_id or AUTOMATION_LIFECYCLE_DEFINITION_ID
    targets = []
    for revision in repository.list_revisions(limit=500):
        if revision.status.value != "superseded":
            continue
        definitions = revision.document.get("automationTaskDefinitions")
        if isinstance(definitions, list) and any(
            isinstance(item, dict) and item.get("id") == requested_id for item in definitions
        ):
            targets.append(revision)
    if not targets:
        return {"error": "no superseded published revision carries the definition"}
    connection = sqlite3.connect(str(state.database))
    try:
        for target in targets:
            payload = copy.deepcopy(target.document)
            payload["automationTaskDefinitions"] = "corrupt section"
            connection.execute(
                "UPDATE managed_configuration_revisions SET payload=? WHERE revision_id=?",
                (json.dumps(payload), target.revision_id),
            )
        connection.commit()
    finally:
        connection.close()
    return {
        "corruptedRevisionIds": [target.revision_id for target in targets],
        "definitionId": requested_id,
    }


def seed_task_center_problem_journey(state: AppState) -> dict[str, object]:
    """Create the mixed cross-Task problem population for the nine views.

    Every problem is written through the production service its real producer
    uses (``RecognitionReviewService``, ``ClassificationReviewService``, the
    conflict confirmation write path), and every unresolved failure item is a
    real ``task_items`` row.  No fixture flag fakes a current problem, so the
    nine views, their counts and their per-type file lists can only be derived
    from durable evidence.  One Task deliberately carries several problem
    types at once so the overlapping-list semantics are provable.

    Nothing here mutates Storage or calls a Provider; the temporary root and
    the synthetic MetadataProvider are the same isolated fixture the other
    journeys use.
    """

    if state.task_center_problems is not None:
        return dict(state.task_center_problems)
    managed = state.managed
    coordinator = PersistentTaskCoordinator(state.repository, state.repository)
    now = datetime.now(UTC)
    snapshot = managed.active

    def begin(task_id: str, item_id: str, filename: str) -> PersistentTaskItem:
        item = PersistentTaskItem(
            item_id=item_id,
            task_id=task_id,
            storage_id="source-storage",
            resource_library_id="source",
            source_path=filename,
            source_display=filename,
            status=TaskItemStatus.PROCESSING,
            stage="recognizing",
            attempts=1,
            created_at=now,
            updated_at=now,
        )
        state.repository.upsert_item(item)
        return item

    # Task 1: two recognition files and one unresolved technical failure.  The
    # task therefore belongs to both the recognition and failure lists.
    mixed = coordinator.create(
        "organize",
        execute_authorized=True,
        scope_path="TaskCenter/Mixed",
        configuration_snapshot_id=snapshot.revision_id,
        configuration_snapshot_digest=snapshot.digest,
        require_configuration_snapshot=True,
    )
    recognition_types = (RecognitionType("A", "Movie"), RecognitionType("B", "TV"))
    recognition_service = RecognitionReviewService(state.repository, recognition_types)
    for index in range(2):
        item_id = f"{mixed.task_id}-recog-{index}"
        recognition_service.create(
            begin(mixed.task_id, item_id, f"TaskCenter/Mixed/Recog{index}.mkv"),
            RecognitionResult(status=RecognitionStatus.UNRECOGNIZED),
        )
    failure_item_id = f"{mixed.task_id}-failure"
    failure_item = begin(
        mixed.task_id,
        failure_item_id,
        "TaskCenter/Mixed/Broken.mkv",
    )
    state.repository.upsert_item(
        dataclasses.replace(
            failure_item,
            status=TaskItemStatus.FAILED,
            stage="failed",
            error=FailureExplanation(
                category="storage_permission_denied",
                message="the destination Storage rejected the write",
                durable_state="no_media_moved",
                side_effects="none",
                retry_safe=True,
                next_action="repair the destination Storage permission, then re-check this item",
            ).encode(),
        )
    )

    # One successful sibling with a durable Result and one unknown-effect
    # failure keep terminal success and uncertain mutation evidence visible
    # beside the zero-effect technical failure. The unknown checkpoint is
    # deliberately inspect-only.
    success_item_id = f"{mixed.task_id}-success"
    success_path = "TaskCenter/Mixed/Completed.mkv"
    success_item = dataclasses.replace(
        begin(mixed.task_id, success_item_id, success_path),
        status=TaskItemStatus.SUCCESS,
        stage="completed",
        plan_id=f"{mixed.task_id}-success-plan",
        destination_storage_id="target-storage",
        destination_path="Movies/Completed/Completed.mkv",
        execution_status="SUCCESS",
    )
    state.repository.upsert_item(success_item)
    state.repository.append_result(
        PersistentResultRecord(
            result_id=f"{mixed.task_id}-success-result",
            task_id=mixed.task_id,
            item_id=success_item_id,
            source_storage_id="source-storage",
            source_path=success_path,
            destination_storage_id="target-storage",
            destination_path="Movies/Completed/Completed.mkv",
            recognition_type="A",
            provider="tmdb",
            provider_id="451",
            metadata_policy_id="A",
            naming_policy_id="A",
            classification_policy_id="A",
            organize_policy_id="A",
            operation="MOVE",
            status="SUCCESS",
            created_at=now,
            title="Completed sibling",
            completed_operations=("MOVE", "ATTACHMENT_MOVE"),
            attachment_count=1,
            effect_certainty="verified_complete",
        )
    )

    unknown_item_id = f"{mixed.task_id}-unknown-effect"
    unknown_path = "TaskCenter/Mixed/UnknownEffect.mkv"
    unknown_failure = FailureExplanation(
        category="execution_outcome_unknown",
        message="the destination effect could not be verified",
        durable_state="inspection_required",
        side_effects="unknown",
        retry_safe=False,
        next_action="inspect the recorded effect evidence before deciding what to do next",
    )
    unknown_item = dataclasses.replace(
        begin(mixed.task_id, unknown_item_id, unknown_path),
        status=TaskItemStatus.FAILED,
        stage="execution_outcome_unknown",
        plan_id=f"{mixed.task_id}-unknown-plan",
        execution_status="FAILED",
        error=unknown_failure.encode(),
    )
    state.repository.upsert_item(unknown_item)
    state.repository.append_result(
        PersistentResultRecord(
            result_id=f"{mixed.task_id}-unknown-result",
            task_id=mixed.task_id,
            item_id=unknown_item_id,
            source_storage_id="source-storage",
            source_path=unknown_path,
            destination_storage_id="target-storage",
            destination_path="Movies/UnknownEffect/UnknownEffect.mkv",
            recognition_type="A",
            provider="tmdb",
            provider_id="452",
            metadata_policy_id="A",
            naming_policy_id="A",
            classification_policy_id="A",
            organize_policy_id="A",
            operation="MOVE",
            status="FAILED",
            created_at=now,
            title="Unknown effect sibling",
            completed_operations=("MOVE",),
            effect_certainty="unknown",
            uncertain_effects=("mutation_outcome",),
            error=unknown_failure.encode(),
        )
    )

    # The same primary file has both a primary destination conflict and an
    # attached subtitle conflict. Both durable confirmations point back to
    # one TaskItem, so recovery counts one affected primary file rather than
    # two attachment steps.
    conflict_item_id = f"{mixed.task_id}-conflict"
    conflict_source = "TaskCenter/Mixed/ConflictMovie.mkv"
    conflict_item = dataclasses.replace(
        begin(mixed.task_id, conflict_item_id, conflict_source),
        status=TaskItemStatus.WAITING_CONFIRM,
        stage="waiting_confirm",
        plan_id=f"{mixed.task_id}-conflict-plan",
    )
    confirmation_service = ConfirmationService(state.repository)
    conflict_policy = OrganizePolicy(
        f"{mixed.task_id}-conflict-policy",
        OrganizeOperationType.MOVE,
        ConflictStrategy.MANUAL,
        attachments=AttachmentPolicy(enabled=True),
    )

    def create_pending_conflict(
        source_path: str,
        target_path: str,
        plan_id: str,
        *,
        publish_item: bool = True,
    ) -> None:
        plan = OrganizePlan(
            source_storage_id="source-storage",
            target_storage_id="target-storage",
            source=source_path,
            target=target_path,
            recognition_type_id="A",
            naming_policy_id="A",
            classification_policy_id="A",
            organize_policy_id=conflict_policy.policy_id,
            conflicts=(
                Conflict(
                    ConflictType.DESTINATION_EXISTS,
                    source_path,
                    target_path,
                    "destination already exists",
                ),
            ),
            status=PlanStatus.CONFLICT,
            plan_id=plan_id,
            source_location=StorageLocation("source-storage", source_path),
            destination_location=StorageLocation("target-storage", target_path),
        )
        confirmation_service.create(
            task_id=mixed.task_id,
            item_id=conflict_item_id,
            plan=plan,
            policy=conflict_policy,
            item=conflict_item if publish_item else None,
        )

    create_pending_conflict(
        conflict_source,
        "Movies/ConflictMovie.mkv",
        f"{mixed.task_id}-primary-conflict-plan",
    )
    create_pending_conflict(
        "TaskCenter/Mixed/ConflictMovie.en.srt",
        "Movies/ConflictMovie.en.srt",
        f"{mixed.task_id}-attachment-conflict-plan",
        publish_item=False,
    )

    state.repository.update_task(
        dataclasses.replace(
            mixed,
            status=PersistentTaskStatus.RUNNING,
            updated_at=now,
            completed_at=None,
            total_items=6,
            completed_items=1,
            failed_items=2,
        )
    )

    # Task 2: one classification file, proving the classification list.
    classified = coordinator.create(
        "organize",
        execute_authorized=True,
        scope_path="TaskCenter/Classified",
    )
    classification_policy = ClassificationPolicy(
        "classification-a",
        "Classification A",
        rules=(
            ClassificationRule(
                "rule-1",
                "Rule 1",
                "Movies",
                priority=10,
            ),
        ),
    )
    ClassificationReviewService(state.repository).create(
        begin(
            classified.task_id,
            f"{classified.task_id}-class",
            "TaskCenter/Classified/Unclassified.mkv",
        ),
        ClassificationResult(
            policy_id=classification_policy.policy_id,
            recognition_type_id="A",
            status=ClassificationStatus.UNCLASSIFIED,
        ),
        classification_policy,
        MediaIdentity(
            "tmdb",
            "101",
            MediaType.MOVIE,
            "Unclassified",
            year=2001,
        ),
        media_library_id="movies",
    )

    # Task 3: one pending Metadata correction candidate.
    metadata = coordinator.create(
        "organize",
        execute_authorized=True,
        scope_path="TaskCenter/Metadata",
    )
    from mediaflow.application.metadata_correction import MetadataCorrectionService
    from mediaflow.domain.parser import ParseResult

    metadata_policy = next(
        value
        for value in managed.runtime.strategy.metadata_policies
        if value.policy_id == "C" and value.enabled
    )
    MetadataCorrectionService(state.repository, (metadata_policy,)).create(
        begin(
            metadata.task_id,
            f"{metadata.task_id}-metadata",
            "TaskCenter/Metadata/Unknown.mkv",
        ),
        MetadataIdentificationResult(
            status=MetadataIdentificationStatus.NOT_FOUND,
            recognition_type=RecognitionType("C", "Special"),
            query="Unknown",
        ),
        metadata_policy,
        ParseResult(
            title_candidate="Unknown",
            year=1999,
            original_filename="Unknown.mkv",
        ),
    )

    state.task_center_problems = {
        "mixedTaskId": mixed.task_id,
        "mixedRecognitionItemIds": [
            f"{mixed.task_id}-recog-0",
            f"{mixed.task_id}-recog-1",
        ],
        "mixedFailureItemId": failure_item_id,
        "mixedSuccessItemId": success_item_id,
        "mixedUnknownItemId": unknown_item_id,
        "mixedConflictItemId": conflict_item_id,
        "classificationTaskId": classified.task_id,
        "classificationItemId": f"{classified.task_id}-class",
        "metadataTaskId": metadata.task_id,
        "metadataItemId": f"{metadata.task_id}-metadata",
    }
    return dict(state.task_center_problems)


def seed_task_center_problem_page(state: AppState) -> dict[str, object]:
    """Admit one folder with 21 ambiguous metadata matches through Files."""

    with state._manual_lock:
        if state.task_center_problem_page is not None:
            return dict(state.task_center_problem_page)
        scope = "TaskCenter/PagedMetadata"
        folder = state.managed.root / "source" / scope
        folder.mkdir(parents=True, exist_ok=True)
        candidates = []
        for index in range(21):
            title = f"Metadata{index:02d}"
            (folder / f"{title}.mkv").write_bytes(b"synthetic paged metadata source")
            # Equal scores require the operator to choose between two distinct works.
            for choice in range(2):
                candidates.append(
                    MediaCandidate(
                        "tmdb",
                        str(8500 + index * 2 + choice),
                        MediaType.MOVIE,
                        title,
                        year=2001 + choice,
                        genres=("Animation",),
                        countries=("JP",),
                    )
                )
        provider = state.managed.metadata_registry.resolve("tmdb")
        provider._candidates = (*provider._candidates, *candidates)
        register_manual_worker(state)
        status, discovery = wsgi_request(
            state.api,
            "POST",
            "/api/resource-libraries/source/files/discoveries",
            body={"paths": [scope], "autoPrepare": True},
            token=HARNESS_ADMIN_TOKEN,
        )
        if status != 202 or not discovery.get("organizeTaskId"):
            raise RuntimeError(f"paged metadata Files admission failed: {status}")
        task_id = discovery["organizeTaskId"]
        for _index in range(16):
            linked = _run_discovery_step(state, task_id=task_id)
            if linked is not None and (linked.preview_id or linked.terminal):
                break
        items = state.repository.list_items(task_id)
        if len(items) != 21 or any(
            item.status is not TaskItemStatus.WAITING_METADATA for item in items
        ):
            raise RuntimeError("paged metadata analysis did not produce 21 candidate decisions")
        state.task_center_problem_page = {
            "taskId": task_id,
            "itemCount": len(items),
            "firstItemId": items[0].item_id,
            "lastItemId": items[-1].item_id,
        }
        return dict(state.task_center_problem_page)


def run_standalone_pipeline_once(state: AppState) -> dict[str, str]:
    """Execute one real standalone `organize --execute`-shape run.

    This is the assembly the CLI wires for `organize --execute` on one file
    path — and the one the reviewer's P1 names: ``PersistentTaskCoordinator``
    → ``MediaOrganizerService`` → ``OrganizerExecutor`` over the managed
    fixture's temporary Active configuration, Local Storage and a local
    synthetic MetadataProvider.  No Manual intent/preview/execution is created,
    so the TaskItem has no ``manual_execution_items`` linkage and
    ``planEvidence`` correctly reports unavailable: the only durable proof of
    its completed steps is the checkpoint/Result step lists the executor
    itself persisted.  Every mutation stays inside the harness's temporary
    roots; the run is idempotent for one harness lifetime.
    """

    with state._pipeline_lock:
        if state.pipeline_run is not None:
            return dict(state.pipeline_run)
        managed = state.managed
        source_root = managed.root / "source"
        target_root = managed.root / "destination"
        pipeline_file = source_root / PIPELINE_SOURCE_FILE
        pipeline_file.parent.mkdir(parents=True, exist_ok=True)
        pipeline_file.write_bytes(b"synthetic standalone media")

        # The standalone chain opens its own Storage adapters over the same
        # temporary roots, exactly as a second process would; the physical
        # tree stays shared with the managed fixture.
        storages = {
            "source-storage": LocalStorage("source-storage", str(source_root)),
            "media-target": LocalStorage("media-target", str(target_root)),
        }
        runtime = managed.runtime
        resource_library = next(
            item for item in runtime.resource_libraries if item.library_id == "source"
        )
        media_libraries = {item.library_id: item for item in runtime.media_libraries}
        providers = MetadataProviderRegistry(
            (
                SyntheticMetadataProvider(
                    (
                        MediaCandidate(
                            "tmdb",
                            "102",
                            MediaType.MOVIE,
                            "Two",
                            year=2002,
                            genres=("Animation",),
                            countries=("JP",),
                        ),
                    )
                ),
            )
        )
        strategy = strategy_runner_from_configuration(
            runtime.strategy, providers, storages=storages
        )
        coordinator = PersistentTaskCoordinator(state.repository, state.repository)
        # Managed authority: like the CLI, the Task pins the Active snapshot.
        task = coordinator.create(
            PIPELINE_TASK_COMMAND,
            execute_authorized=True,
            scope_path=PIPELINE_SOURCE_FILE,
            configuration_snapshot_id=runtime.configuration_snapshot_id,
            configuration_snapshot_digest=runtime.configuration_snapshot_digest,
            require_configuration_snapshot=runtime.configuration_authority == "MANAGED",
        )
        service = MediaOrganizerService(
            strategy,
            StorageScanner(storages),
            storages,
            media_libraries,
            runtime.strategy.recognition_type_policies,
            JsonLinesOperationHistoryRepository(managed.root / "pipeline-history.jsonl"),
            executor=OrganizerExecutor(),
            source_display_roots=dict(runtime.resource_display_roots),
            task_coordinator=coordinator,
            task_id=task.task_id,
        )
        # The supported single-file branch of `organize --execute`: a bounded
        # ResourceLibrary-relative display path plus its storage path.
        item_result = service.process_file(
            PIPELINE_SOURCE_FILE,
            resource_library=resource_library,
            storage_path=PIPELINE_SOURCE_FILE,
            execute=True,
        )
        finished = coordinator.finish(task.task_id, MediaOrganizerBatchResult((item_result,)))

        items = state.repository.list_items(task.task_id)
        if len(items) != 1:
            raise RuntimeError(
                f"standalone pipeline run expected one durable item, got {len(items)}"
            )
        item = items[0]
        if item.status is not TaskItemStatus.SUCCESS:
            raise RuntimeError(f"standalone pipeline run did not succeed: {item.status.value}")
        results = state.repository.list_results(task.task_id)
        if not results or not results[0].completed_operations:
            raise RuntimeError("standalone pipeline run persisted no completed steps")
        state.pipeline_run = {
            "runId": finished.task_id,
            "taskId": finished.task_id,
            "itemId": item.item_id,
            "status": finished.status.value,
            "sourcePath": PIPELINE_SOURCE_FILE,
        }
        return dict(state.pipeline_run)


class QuietHandler(WSGIRequestHandler):
    def log_message(self, format, *args):  # noqa: A002 - wsgiref API
        return


class ThreadingWSGIServer(socketserver.ThreadingMixIn, WSGIServer):
    daemon_threads = True


def retirement_stability_state(state: AppState, *, change: bool = False):
    root = state.managed.root / "source" / "Retirement"
    source = root / "Thirteenth.2013.mkv"
    if change:
        source.write_bytes(source.read_bytes() + b"changed")
    records = state.repository.list_media_discoveries(limit=500)
    matching = [item for item in records if item.resource_library_id == "retirement"]
    observations = []
    for item in matching:
        observations.extend(
            value.document()
            for value in state.repository.list_media_discovery_observations(
                item.discovery_id, limit=100
            )
        )
    counts = {
        table: state.repository._connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        for table in ("tasks", "task_scheduling", "manual_execution_authorizations")
    }
    return {
        "counts": counts,
        "observations": observations,
        "sources": sorted(path.name for path in root.iterdir()),
        "targets": sorted(
            path.name
            for path in (state.managed.root / "destination").rglob("*")
            if path.is_file() and path.name.startswith(("Thirteenth", "Fourteenth"))
        ),
    }


class _HarnessResidentConsumer:
    """A real resident loop running inside this harness process.

    The browser proof needs a *live consumer that adopts the published engine
    settings and reports its own adoption*, exactly as ``worker run`` does.  It
    reuses the production :class:`ResidentLoop` and the production cadence
    adoption/reporting composition — a thread only provides the process
    boundary — so the readback the browser sees is derived from a real
    adoption, never from a fabricated API row.

    The thread stops on harness shutdown and never claims work, opens a
    Provider or mutates Storage.
    """

    def __init__(self, state: AppState, service: str, field_path: str) -> None:
        self._state = state
        self._service = service
        self._field_path = field_path
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._loop = None

    def start(self) -> None:
        from mediaflow.application.resident_runtime import (
            ResidentLoop,
            build_resident_runtime,
            register_resident_process,
            resident_cadence_adoption,
            resident_instance_id,
        )

        state = self._state
        runtime = build_resident_runtime(str(state.database))
        instance = resident_instance_id(self._service)
        register_resident_process(
            runtime,
            self._service,
            instance,
            heartbeat_interval_seconds=0.2,
        )
        configured = str(state.managed.config_path)
        published_field = "worker" if self._service == "worker" else "scheduler"
        resolver, reporter = resident_cadence_adoption(
            runtime,
            self._service,
            instance,
            field_path=self._field_path,
            published_resolver=_harness_published_cadence(configured, published_field),
        )

        def step(loop) -> int:
            loop.clear_waiting()
            return 0

        loop = ResidentLoop(
            runtime,
            self._service,
            instance,
            heartbeat_interval_seconds=0.2,
            poll_seconds=5.0,
            stdout=io.StringIO(),
            step=step,
            cadence_resolver=resolver,
            adoption_reporter=reporter,
        )
        self._loop = loop
        self._thread = threading.Thread(
            target=lambda: loop.run(
                self._stop.is_set,
                lambda seconds: self._stop.wait(min(seconds, 0.2)),
            ),
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=10.0)


def _harness_published_cadence(configured_path: str, field: str):
    """Resolve the current managed Active publication plus one poll cadence."""

    from mediaflow.domain.automation_settings import engine_values_from_document

    def resolve():
        try:
            configuration = json.loads(Path(configured_path).read_text(encoding="utf-8"))
            database_path = str(configuration["persistence"]["databasePath"])
            with SQLiteConfigurationRepository(database_path) as repository:
                active = repository.get_active_revision()
        except Exception:
            return None
        if active is None:
            return None
        values = engine_values_from_document(active.document)
        if values is None:
            return None
        cadence = values.worker_poll_seconds if field == "worker" else values.scheduler_poll_seconds
        return (
            active.revision_id,
            active.revision_sequence or active.version,
            active.digest,
            float(cadence),
        )

    return resolve


def harness_start_resident_consumer(state: AppState) -> dict[str, object]:
    """Start the real Worker and Scheduler cadence consumers for the browser."""

    if state.resident_consumers is not None:
        return {"started": True, "already": True}
    consumers = (
        _HarnessResidentConsumer(state, "worker", "automation.workerPollSeconds"),
        _HarnessResidentConsumer(state, "scheduler", "automation.schedulerPollSeconds"),
    )
    for consumer in consumers:
        consumer.start()
    state.resident_consumers = consumers
    return {"started": True, "consumers": [item._service for item in consumers]}


def harness_restart_resident_consumer(state: AppState, service: str) -> dict[str, object]:
    """Gracefully stop one real consumer and start its replacement.

    This is the ordinary restart path reduced to one call for the browser proof:
    the stopped consumer's loop finishes its ``finally`` and records its own
    durable stop, and the replacement registers through the same production
    ``register_resident_process`` entry with a brand-new instance identity.
    Nothing deletes the predecessor row, so the readback must keep it as history.
    """

    if state.resident_consumers is None:
        return {"error": "no resident consumers were started"}
    if service not in {"worker", "scheduler"}:
        return {"error": "service must be worker or scheduler"}
    field_path = (
        "automation.workerPollSeconds" if service == "worker" else "automation.schedulerPollSeconds"
    )
    retained: list[_HarnessResidentConsumer] = []
    replaced = False
    for consumer in state.resident_consumers:
        if consumer._service != service:
            retained.append(consumer)
            continue
        consumer.stop()
        replacement = _HarnessResidentConsumer(state, service, field_path)
        replacement.start()
        retained.append(replacement)
        replaced = True
    if not replaced:
        return {"error": "service was not running"}
    state.resident_consumers = tuple(retained)
    return {"restarted": True, "service": service}


def seed_published_recognition_identities(state: AppState) -> dict[str, object]:
    """Publish one real Active whose recognition identities exercise identity rules.

    This fixture exists so the browser journey starts from the actual Rules
    list instead of publishing through a Settings field: the document goes
    through the same managed import/validate/activate path the runtime uses, so
    the identities it carries are exactly what publication accepts. The
    identities are the ones an ordinary browser would otherwise rewrite --
    ``..``, a literal-quote ID, non-ASCII text and ``+``/``.`` punctuation.
    """

    managed = state.managed
    service = managed.configuration_service
    document = copy.deepcopy(service.active().document)
    renames = {"A": "..", "B": '"2026"', "C": "特别篇"}
    for item in document["recognitionConfigurations"]:
        item["id"] = renames.get(item["id"], item["id"])
    # One extra published identity keeps the `+`/`.` punctuation case while the
    # other three renames keep their own rules and bindings intact.
    document["recognitionConfigurations"].append(
        {
            "id": "show.A+1",
            "name": "Punctuated",
            "description": "Punctuation-only identity",
            "metadataPolicy": "A",
            "namingPolicy": "A",
            "classificationPolicy": "A",
            "organizePolicy": "A",
            "mediaLibraryId": "movies",
            "matches": [],
        }
    )
    add_recognition_match(
        document,
        "show.A+1",
        {
            "id": "punctuated-library",
            "priority": 100,
            "score": 100,
            "stopOnMatch": True,
            "condition": {
                "operator": "and",
                "children": [
                    {"field": "resource_library_id", "operator": "equals", "value": "source"},
                    {"field": "path", "operator": "contains", "value": "/特别/"},
                ],
            },
        },
    )
    draft = service.import_draft(document, actor=ADMIN_PRINCIPAL.principal_id)
    validated = service.validate(draft.revision_id, actor=ADMIN_PRINCIPAL.principal_id)
    if validated.status.value != "validated":
        return {"error": "fixture document did not validate"}
    active = service.activate(
        validated.revision_id,
        expected_version=validated.version,
        actor=ADMIN_PRINCIPAL.principal_id,
    )
    return {
        "published": True,
        "revisionId": active.revision_id,
        "identities": ["..", '"2026"', "特别篇", "show.A+1"],
    }


def restore_published_baseline(state: AppState) -> dict[str, object]:
    """Restore the harness bootstrap Active exactly as it was seeded."""

    managed = state.managed
    service = managed.configuration_service
    draft = service.import_draft(
        copy.deepcopy(managed.bootstrap_document), actor=ADMIN_PRINCIPAL.principal_id
    )
    validated = service.validate(draft.revision_id, actor=ADMIN_PRINCIPAL.principal_id)
    active = service.activate(
        validated.revision_id,
        expected_version=validated.version,
        actor=ADMIN_PRINCIPAL.principal_id,
    )
    return {"restored": True, "revisionId": active.revision_id}


def application(environ, start_response):
    path = str(environ.get("PATH_INFO", ""))
    if path.startswith("/__harness__/") and STATE is not None:
        method = str(environ.get("REQUEST_METHOD", "GET")).upper()
        if path == "/__harness__/retirement-state" and method == "GET":
            document = retirement_stability_state(STATE)
        elif path == "/__harness__/retirement-change" and method == "POST":
            document = retirement_stability_state(STATE, change=True)
        elif path == "/__harness__/seed-queued-task" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = seed_queued_remote_task(STATE, scope_path=(query.get("scope") or [None])[0])
        elif path == "/__harness__/run-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            requested_task = (query.get("taskId") or [None])[0]
            document = run_worker_once(STATE, task_id=requested_task)
        elif path == "/__harness__/seed-dead-letter-delivery" and method == "POST":
            document = seed_dead_letter_delivery(STATE)
        elif path == "/__harness__/seed-expired-lease-delivery" and method == "POST":
            document = seed_expired_lease_delivery(STATE)
        elif path == "/__harness__/start-held-delivery-attempt" and method == "POST":
            document = start_held_delivery_attempt(STATE)
        elif path == "/__harness__/release-held-delivery-attempt" and method == "POST":
            document = release_held_delivery_attempt(STATE)
        elif path == "/__harness__/run-delivery-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = run_delivery_worker_once(STATE, (query.get("deliveryId") or [None])[0])
        elif path == "/__harness__/run-manual-organize" and method == "POST":
            document = run_manual_organize_once(STATE)
        elif path == "/__harness__/seed-recorded-unknown-history" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = seed_recorded_unknown_history(
                STATE, filename=(query.get("file") or ["One.2001.mkv"])[0]
            )
        elif path == "/__harness__/register-manual-worker" and method == "POST":
            document = register_manual_worker(STATE)
        elif path == "/__harness__/stop-manual-worker" and method == "POST":
            document = stop_manual_worker(STATE)
        elif path == "/__harness__/run-manual-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            STATE.fail_next_manual_execution = (query.get("failBeforeMutation") or ["0"])[0] == "1"
            document = run_manual_worker_once(STATE)
        elif path == "/__harness__/run-discovery-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            requested_discovery = (query.get("discoveryId") or [""])[0]
            document = (
                run_discovery_worker_for(STATE, discovery_id=requested_discovery)
                if requested_discovery
                else run_discovery_worker_once(STATE)
            )
        elif path == "/__harness__/arm-execute-admission" and method == "POST":
            document = arm_execute_admission_gate(STATE)
        elif path == "/__harness__/execute-admission-state" and method == "GET":
            document = execute_admission_gate_state(STATE)
        elif path == "/__harness__/release-execute-admission" and method == "POST":
            document = release_execute_admission_gate(STATE)
        elif path == "/__harness__/arm-preparation-freeze" and method == "POST":
            document = arm_preparation_freeze_gate(STATE)
        elif path == "/__harness__/preparation-freeze-state" and method == "GET":
            document = preparation_freeze_gate_state(STATE)
        elif path == "/__harness__/release-preparation-freeze" and method == "POST":
            document = release_preparation_freeze_gate(STATE)
        elif path == "/__harness__/arm-primary-limit-settlement" and method == "POST":
            document = arm_primary_limit_settlement_gate(STATE)
        elif path == "/__harness__/primary-limit-settlement-state" and method == "GET":
            document = primary_limit_settlement_gate_state(STATE)
        elif path == "/__harness__/release-primary-limit-settlement" and method == "POST":
            document = release_primary_limit_settlement_gate(STATE)
        elif path == "/__harness__/seed-task-center-problems" and method == "POST":
            document = seed_task_center_problem_journey(STATE)
        elif path == "/__harness__/seed-task-center-problem-page" and method == "POST":
            document = seed_task_center_problem_page(STATE)
        elif path == "/__harness__/seed-task-item-recovery" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            kind = (query.get("kind") or ["recognition"])[0]
            probe_title = (query.get("title") or [None])[0]
            probe_year = (query.get("year") or [None])[0]
            probe_variant = (query.get("variant") or [None])[0]
            document = seed_task_item_recovery_journey(
                STATE,
                kind,
                title=probe_title,
                year=int(probe_year) if probe_year is not None else None,
                variant=probe_variant,
            )
        elif path == "/__harness__/metadata-search-calls" and method == "GET":
            provider = STATE.managed.metadata_registry.resolve("tmdb")
            document = {
                "calls": list(getattr(provider, "search_calls", ())),
            }
        elif path == "/__harness__/metadata-search-calls" and method == "DELETE":
            provider = STATE.managed.metadata_registry.resolve("tmdb")
            if hasattr(provider, "search_calls"):
                provider.search_calls.clear()
            document = {"cleared": True}
        elif path == "/__harness__/run-task-item-recovery-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            item_id = (query.get("itemId") or [None])[0]
            document = run_task_item_recovery_worker_once(STATE, item_id=item_id)
        elif path == "/__harness__/task-item-recovery-state" and method == "GET":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            item_id = (query.get("itemId") or [None])[0]
            document = task_item_recovery_state(STATE, item_id=item_id)
        elif path == "/__harness__/task-result-state" and method == "GET":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            task_id = (query.get("taskId") or [None])[0]
            document = task_result_state(STATE, task_id=task_id)
        elif path == "/__harness__/seed-task-item-recovery-batch" and method == "POST":
            document = seed_task_item_recovery_batch(STATE)
        elif path == "/__harness__/seed-batch-summary-recovery" and method == "POST":
            document = seed_batch_summary_recovery(STATE)
        elif path == "/__harness__/batch-summary-recovery-state" and method == "GET":
            document = batch_summary_recovery_state(STATE)
        elif path == "/__harness__/stale-task-item-batch-selection" and method == "POST":
            document = stale_task_item_batch_selection(STATE)
        elif path == "/__harness__/task-item-recovery-batch-state" and method == "GET":
            document = task_item_recovery_batch_state(STATE)
        elif path == "/__harness__/operations-origin-state" and method == "GET":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            task_id = (query.get("taskId") or [""])[0]
            document = operations_origin_state(STATE, task_id=task_id)
        elif path == "/__harness__/manual-file-state" and method == "GET":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            requested_file = (query.get("file") or ["Three.2003.mkv"])[0]
            document = manual_file_state(STATE, filename=requested_file)
        elif path == "/__harness__/run-standalone-pipeline" and method == "POST":
            document = run_standalone_pipeline_once(STATE)
        elif path == "/__harness__/seed-time-filter-population" and method == "POST":
            document = seed_time_filter_population(STATE)
        elif path == "/__harness__/seed-inventory-poll-population" and method == "POST":
            document = seed_inventory_poll_population(STATE)
        elif path == "/__harness__/append-inventory-poll-failure" and method == "POST":
            document = append_inventory_poll_failure(STATE)
        elif path == "/__harness__/seed-authority-refusal" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            missing_snapshot = (query.get("missingPin") or ["0"])[0] == "1"
            document = seed_authority_refusal(STATE, missing_snapshot=missing_snapshot)
        elif path == "/__harness__/authority-state" and method == "GET":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            task_id = (query.get("taskId") or [None])[0]
            document = authority_execution_state(STATE, source_task_id=task_id)
        elif path == "/__harness__/automation-lifecycle-state" and method == "GET":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = automation_lifecycle_state(
                STATE, definition_id=(query.get("definitionId") or [None])[0]
            )
        elif path == "/__harness__/run-automation-run-once-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            discovery_id = (query.get("discoveryId") or [""])[0]
            document = run_automation_run_once_worker(
                STATE,
                discovery_id=discovery_id,
                failure_fixture=(query.get("failureFixture") or [""])[0],
            )
        elif path == "/__harness__/automation-run-once-state" and method == "GET":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            discovery_id = (query.get("discoveryId") or [""])[0]
            document = automation_run_once_state(STATE, discovery_id=discovery_id)
        elif path == "/__harness__/seed-automation-run-once-analysis" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            definition_id = (query.get("definitionId") or [""])[0]
            analysis = STATE.api._organizing_preparation.run_once.admit(
                definition_id, actor=ADMIN_PRINCIPAL.principal_id
            )
            document = {"discoveryId": analysis.discovery_id}
        elif path == "/__harness__/reset-automation-definitions" and method == "POST":
            document = reset_automation_definitions(STATE)
        elif path == "/__harness__/restore-source-media" and method == "POST":
            document = restore_source_media(STATE)
        elif path == "/__harness__/seed-scheduled-worker-scope" and method == "POST":
            document = seed_scheduled_worker_scope(STATE)
        elif path == "/__harness__/run-run-once-mixed-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = run_run_once_mixed_worker(
                STATE, execution_id=(query.get("executionId") or [""])[0]
            )
        elif path == "/__harness__/run-run-once-two-failure-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = run_run_once_two_failure_worker(
                STATE, execution_id=(query.get("executionId") or [""])[0]
            )
        elif path == "/__harness__/seed-run-once-mixed-scope" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = seed_run_once_mixed_scope(
                STATE, conflict=(query.get("conflict") or ["1"])[0] != "0"
            )
        elif path == "/__harness__/seed-run-once-two-failure-scope" and method == "POST":
            document = seed_run_once_two_failure_scope(STATE)
        elif path == "/__harness__/open-automation-definition-draft" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = open_automation_definition_draft(
                STATE, definition_id=(query.get("definitionId") or [None])[0]
            )
        elif path == "/__harness__/automation-record-evidence" and method == "GET":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = automation_record_evidence(
                STATE,
                definition_id=(query.get("definitionId") or [None])[0],
                run_id=(query.get("runId") or [None])[0],
            )
        elif path == "/__harness__/seed-automation-record-page" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = seed_automation_record_page(
                STATE, runs=int((query.get("runs") or ["26"])[0] or 26)
            )
        elif path == "/__harness__/run-automation-scheduler-tick" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = run_automation_scheduler_tick(
                STATE, definition_id=(query.get("definitionId") or [None])[0]
            )
        elif path == "/__harness__/run-automation-definition-worker" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = run_automation_definition_worker_once(
                STATE, definition_id=(query.get("definitionId") or [None])[0]
            )
        elif path == "/__harness__/corrupt-automation-published-history" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = corrupt_automation_published_history(
                STATE, definition_id=(query.get("definitionId") or [None])[0]
            )
        elif path == "/__harness__/crowd-automation-command-trail" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            raw_edits = (query.get("edits") or ["0"])[0]
            try:
                requested_edits = max(0, min(1000, int(raw_edits)))
            except ValueError:
                requested_edits = 0
            document = crowd_automation_command_trail(STATE, edits=requested_edits)
        elif path == "/__harness__/seed-published-recognition-identities" and method == "POST":
            document = seed_published_recognition_identities(STATE)
        elif path == "/__harness__/restore-published-baseline" and method == "POST":
            document = restore_published_baseline(STATE)
        elif path == "/__harness__/start-resident-consumers" and method == "POST":
            document = harness_start_resident_consumer(STATE)
        elif path == "/__harness__/restart-resident-consumer" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            document = harness_restart_resident_consumer(STATE, (query.get("service") or [""])[0])
        elif path == "/__harness__/restart" and method == "POST":
            STATE.restart()
            document = {"restarted": True}
        elif path == "/__harness__/webhook-requests" and method == "GET":
            document = {"requests": WEBHOOK_TRANSPORT.reported_requests()}
        elif path == "/__harness__/reset-webhook-requests" and method == "POST":
            WEBHOOK_TRANSPORT.requests.clear()
            WEBHOOK_TRANSPORT.status = 204
            document = {"cleared": True}
        elif path == "/__harness__/webhook-response" and method == "POST":
            query = urllib.parse.parse_qs(str(environ.get("QUERY_STRING", "")))
            status = int((query.get("status") or ["204"])[0])
            if status < 100 or status > 599:
                document = {"error": "invalid receiver status"}
            else:
                WEBHOOK_TRANSPORT.status = status
                document = {"status": status}
        elif path == "/__harness__/health" and method == "GET":
            document = {"status": "ok"}
        else:
            document = {"error": "harness route not found"}
        body = json.dumps(document).encode("utf-8")
        start_response(
            "200 OK" if "error" not in document else "404 Not Found",
            [
                ("Content-Type", "application/json; charset=utf-8"),
                ("Content-Length", str(len(body))),
                ("Cache-Control", "no-store"),
            ],
        )
        return [body]
    if (
        STATE.execute_admission_gate is not None
        and str(environ.get("REQUEST_METHOD", "GET")).upper() == "POST"
        and path.startswith("/api/operations/organize/previews/")
        and path.endswith("/execute")
    ):
        gate = STATE.execute_admission_gate
        if not gate["reached"].is_set():
            gate["reached"].set()
            gate["release"].wait(timeout=120)
    return STATE.api(environ, start_response)


def main(argv: list[str] | None = None) -> int:
    global ADMIN_PRINCIPAL

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4183)
    parser.add_argument("--database", type=Path, default=None)
    parser.add_argument(
        "--admin-principal-id",
        default=None,
        help="test-only principal ID resolved through the example runtime config",
    )
    args = parser.parse_args(argv)

    if args.admin_principal_id is not None:
        ADMIN_PRINCIPAL = configured_harness_admin(args.admin_principal_id)

    # The managed Webhook references this deployment environment variable.
    # It is a harness-only value and never a production credential.
    os.environ.setdefault("MEDIAFLOW_WEBHOOK_SECRET", "harness-webhook-secret")
    # MetadataPolicy save checks the deployment credential names, while every
    # Provider call in this harness resolves through its local synthetic test
    # Provider. This placeholder only satisfies that readiness check.
    os.environ.setdefault("TMDB_ACCESS_TOKEN", "harness-local-test-provider")

    if not (asset_root() / "index.html").is_file():
        print(
            "harness: built V2 artifact is missing; run `npm --prefix web run build` first",
            file=sys.stderr,
        )
        return 2

    database = args.database or Path(tempfile_dir()) / "operations-inventory.sqlite3"
    database.parent.mkdir(parents=True, exist_ok=True)
    managed_root = database.parent / f"{database.stem}-manual-organize"
    repository, managed, api = build_managed_fixture(database, managed_root)
    seed(repository, api, managed)
    # Task45.5 live-parity fixtures: mixed media/non-media/directories, Unicode,
    # a long name and boundary whitespace under one directory of each library,
    # so the production CLI and the production Web/API must list byte-identical
    # entries with no Organize filtering and no FileIndex identity.  They are
    # added after the shared fixture (and are only present in this harness), so
    # the direct-files harness's own root listing stays unchanged.
    for library_root in (managed_root / "source", managed_root / "destination" / "Movies"):
        live = library_root / "Live"
        live.mkdir(parents=True, exist_ok=True)
        (live / "Alpha.2001.mkv").write_bytes(b"live alpha")
        (live / "Beta.txt").write_bytes(b"live beta text")
        (live / "Gamma-Directory").mkdir(exist_ok=True)
        (live / "Gamma-Directory" / "child.txt").write_bytes(b"child")
        (live / "长片名.2020.mkv").write_bytes(b"unicode live media")
        (live / f"{'L' * 120}.mkv").write_bytes(b"long live media")
        (live / " padded .mkv").write_bytes(b"whitespace live media")
        # A many-entry directory proves bounded cursor pagination on both sides.
        for index in range(12):
            (live / f"Page-{index:02d}.mkv").write_bytes(b"paged live media")
    global STATE
    STATE = AppState(
        database,
        repository=repository,
        api=api,
        managed=managed,
    )
    # The AC-T7 continuation fixture is deliberately NOT seeded here: the
    # existing inventory assertions depend on the exact four-run population.
    # The retired Pause fixture has no product entry, so no harness route seeds
    # it and no browser journey asserts a historical paused Task.
    # real production coordinator.

    with make_server(
        args.host,
        args.port,
        application,
        server_class=ThreadingWSGIServer,
        handler_class=QuietHandler,
    ) as server:
        print(
            f"operations inventory harness: http://{args.host}:{args.port}/ (database {database})",
            flush=True,
        )
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0


def tempfile_dir() -> str:
    import tempfile

    return tempfile.mkdtemp(prefix="mediaflow-inventory-harness-")


if __name__ == "__main__":
    raise SystemExit(main())
