from __future__ import annotations

import io
import json
import sqlite3
import tempfile
import unittest
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from mediaflow.application.manual_organize import ManualOrganizeIntentService
from mediaflow.application.manual_organize_preview import ManualOrganizePreviewService
from mediaflow.application.metadata import MetadataProviderRegistry
from mediaflow.application.strategy_test import SyntheticMetadataProvider
from mediaflow.domain.classification import ClassificationRule
from mediaflow.domain.library import MediaLibrary, ResourceLibrary
from mediaflow.domain.manual_organize import (
    ManualConfigurationSnapshot,
    ManualIntentError,
    ManualPolicyOption,
    ManualRecognitionOption,
)
from mediaflow.domain.manual_organize_preview import (
    MAX_MANUAL_PREVIEW_PLAN_BYTES,
    ManualPreviewConflict,
    ManualPreviewItemStatus,
    ManualPreviewStatus,
    manual_preview_plan_problem,
)
from mediaflow.domain.metadata import (
    MediaCandidate,
    MediaIdentity,
    MediaQueryType,
    MediaType,
    MetadataError,
    MetadataErrorCode,
)
from mediaflow.domain.security import ApiPermission, ResolvedApiPrincipal
from mediaflow.domain.source_reviews import FileReviewLink
from mediaflow.domain.storage import StorageCapabilities
from mediaflow.domain.task_persistence import PersistentResultRecord
from mediaflow.infrastructure.local_storage import LocalStorage
from mediaflow.infrastructure.runtime_configuration import (
    RuntimeConfiguration,
    StorageDefinition,
    with_managed_snapshot,
)
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.infrastructure.strategy_configuration import development_strategy_configuration
from mediaflow.interfaces.service_api import MediaFlowApi
from tests.source_fixtures import append_historical_dry_run
from tests.source_fixtures import source_identity_from_storage as _source_identity
from tests.test_manual_organize_intent import source_metadata_evidence

NOW = datetime(2026, 8, 23, 12, tzinfo=UTC)


class RecordingMetadataProvider(SyntheticMetadataProvider):
    def __init__(self, candidates, episodes=()):
        super().__init__(candidates, episodes)
        self.movie_searches: list[object] = []
        self.tv_searches: list[object] = []
        self.movie_details: list[str] = []
        self.tv_details: list[str] = []

    def search_movie(self, query, policy=None, **kwargs):
        self.movie_searches.append(query)
        return super().search_movie(query, policy, **kwargs)

    def search_tv(self, query, policy=None, **kwargs):
        self.tv_searches.append(query)
        return super().search_tv(query, policy, **kwargs)

    def get_movie(self, provider_id, policy=None, **kwargs):
        self.movie_details.append(provider_id)
        return super().get_movie(provider_id, policy, **kwargs)

    def get_tv(self, provider_id, policy=None, **kwargs):
        self.tv_details.append(provider_id)
        return super().get_tv(provider_id, policy, **kwargs)


SNAPSHOT_ID = "active-1"
SNAPSHOT_DIGEST = "a" * 64


def manual_snapshot() -> ManualConfigurationSnapshot:
    return ManualConfigurationSnapshot(
        SNAPSHOT_ID,
        SNAPSHOT_DIGEST,
        (
            ManualRecognitionOption("A", "Movie", "", "type-A", "A", "A", "A", "A"),
            ManualRecognitionOption("B", "TV", "", "type-B", "B", "B", "B", "B"),
            ManualRecognitionOption("C", "Special", "", "type-C", "C", "A", "A", "A"),
        ),
        (
            ManualPolicyOption("A", "Movie metadata", True, "tmdb", "movie"),
            ManualPolicyOption("B", "TV metadata", True, "tmdb", "tv"),
            ManualPolicyOption("C", "Special metadata", True, "tmdb", "movie"),
        ),
        (
            ManualPolicyOption("A", "Movie naming", True, media_type="movie"),
            ManualPolicyOption("B", "TV naming", True, media_type="tv"),
        ),
        (
            ManualPolicyOption("A", "Movie classification"),
            ManualPolicyOption("B", "TV classification"),
        ),
        (
            ManualPolicyOption("A", "Move", True, operation="move", conflict_strategy="manual"),
            ManualPolicyOption("B", "Copy", True, operation="copy", conflict_strategy="skip"),
        ),
    )


class MutationSpyStorage:
    def __init__(self, storage) -> None:
        self.storage = storage
        self.calls: list[str] = []

    @property
    def storage_id(self):
        return self.storage.storage_id

    @property
    def name(self):
        return self.storage.name

    @property
    def read_only(self):
        return self.storage.read_only

    @property
    def capabilities(self):
        return StorageCapabilities(
            can_move=True,
            can_copy=True,
            can_delete=True,
            can_hard_link=True,
            can_soft_link=True,
        )

    def list(self, path):
        return self.storage.list(path)

    def stat(self, path):
        return self.storage.stat(path)

    def exists(self, path):
        return self.storage.exists(path)

    def read(self, path):
        return self.storage.read(path)

    def _mutate(self, operation, *args, **kwargs):
        self.calls.append(operation)
        raise AssertionError(f"Preview attempted Storage mutation: {operation}")

    def write(self, *args, **kwargs):
        return self._mutate("write", *args, **kwargs)

    def create_directory(self, *args, **kwargs):
        return self._mutate("create_directory", *args, **kwargs)

    def move(self, *args, **kwargs):
        return self._mutate("move", *args, **kwargs)

    def copy(self, *args, **kwargs):
        return self._mutate("copy", *args, **kwargs)

    def delete(self, *args, **kwargs):
        return self._mutate("delete", *args, **kwargs)

    def hard_link(self, *args, **kwargs):
        return self._mutate("hard_link", *args, **kwargs)

    def soft_link(self, *args, **kwargs):
        return self._mutate("soft_link", *args, **kwargs)


class FailingMetadataProvider(SyntheticMetadataProvider):
    def search_movie(self, query, policy=None, **kwargs):
        raise MetadataError(
            MetadataErrorCode.PROVIDER_UNAVAILABLE,
            "apiKey=preview-secret provider request failed",
        )


class ManualOrganizePreviewTests(unittest.TestCase):
    def _fixture(self, source_names: tuple[str, ...]):
        directory = tempfile.TemporaryDirectory()
        target_directory = tempfile.TemporaryDirectory()
        source_root = Path(directory.name)
        target_root = Path(target_directory.name)
        for name in source_names:
            path = Path(source_root, name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"x" * 123)

        database = source_root / "runtime.sqlite3"
        live = LocalStorage("source", source_root)
        sources = tuple(_source_identity(live, name) for name in source_names)
        configuration = RuntimeConfiguration(
            development_strategy_configuration(),
            (
                StorageDefinition("source", "local", str(source_root), "Source"),
                StorageDefinition("target", "local", str(target_root), "Target"),
            ),
            (ResourceLibrary("library", "Library", "source", ""),),
            (),
            (
                MediaLibrary("movies", "Movies", "target", "Movies"),
                MediaLibrary("tv", "TV", "target", "TV"),
            ),
            str(source_root / "history.jsonl"),
            str(database),
        )
        configuration = with_managed_snapshot(
            configuration,
            snapshot_id=SNAPSHOT_ID,
            digest=SNAPSHOT_DIGEST,
        )
        provider = SyntheticMetadataProvider(
            (
                MediaCandidate(
                    "tmdb",
                    "129",
                    MediaType.MOVIE,
                    "One",
                    year=2001,
                    genres=("Animation",),
                    countries=("JP",),
                ),
            )
        )
        return (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        )

    @staticmethod
    def _services(
        repository,
        configuration,
        provider,
        source_root,
        target_root,
    ):
        source = MutationSpyStorage(LocalStorage("source", source_root))
        target = MutationSpyStorage(LocalStorage("target", target_root))
        intents = ManualOrganizeIntentService(
            repository,
            configuration_resolver=manual_snapshot,
            runtime_resolver=lambda snapshot_id, digest: configuration,
            storage_factory=lambda runtime, ids: {"source": source},
        )
        previews = ManualOrganizePreviewService(
            repository,
            intents,
            configuration=configuration,
            providers=MetadataProviderRegistry((provider,)),
            storages={"source": source, "target": target},
        )
        return intents, previews, source, target

    def test_legacy_policy_media_type_does_not_override_a_saved_tv_identity(self):
        """AC-3/4: an explicit tv selection stays tv under old mediaType=movie/Auto."""

        fixture = self._fixture(("One.2001.S01E02.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            _provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                append_historical_dry_run(
                    repository,
                    PersistentResultRecord(
                        "result-tv",
                        "task-tv",
                        "item-tv",
                        "source",
                        "One.2001.S01E02.mkv",
                        None,
                        None,
                        "B",
                        "tmdb",
                        "603",
                        "B",
                        "B",
                        "B",
                        "B",
                        "move",
                        "dry_run",
                        NOW,
                        title="The Show",
                    ),
                )
                repository.append_evidence(
                    source_metadata_evidence(
                        path="One.2001.S01E02.mkv",
                        task_id="task-tv",
                        item_id="item-tv",
                        provider_id="603",
                        media_type="tv",
                        title="The Show",
                    )
                )
                configuration = replace(
                    configuration,
                    strategy=replace(
                        configuration.strategy,
                        metadata_policies=tuple(
                            replace(
                                policy,
                                media_type=MediaType.MOVIE,
                                media_query_type=MediaQueryType.AUTO,
                            )
                            if policy.policy_id == "B"
                            else policy
                            for policy in configuration.strategy.metadata_policies
                        ),
                    ),
                )
                provider = RecordingMetadataProvider(
                    (
                        MediaCandidate(
                            "tmdb",
                            "603",
                            MediaType.TV,
                            "The Show",
                            year=2024,
                        ),
                    ),
                    episodes=(2,),
                )
                source = MutationSpyStorage(LocalStorage("source", source_root))
                target = MutationSpyStorage(LocalStorage("target", target_root))
                intents = ManualOrganizeIntentService(
                    repository,
                    configuration_resolver=manual_snapshot,
                    runtime_resolver=lambda snapshot_id, digest: configuration,
                    storage_factory=lambda runtime, ids: {"source": source},
                )
                previews = ManualOrganizePreviewService(
                    repository,
                    intents,
                    configuration=configuration,
                    providers=MetadataProviderRegistry((provider,)),
                    storages={"source": source, "target": target},
                )
                intent = intents.create((sources[0],), actor="operator")
                # A new organize re-identifies its source.  The historical tv
                # Result/evidence is only an offered candidate here, never the
                # item's initial metadata identity.
                self.assertIsNone(intent.items[0].choice.metadata)
                self.assertEqual(intent.items[0].choice.recognition_type_id, "B")
                intent = intents.update_choice(
                    intent.intent_id,
                    intent.items[0].item_id,
                    {
                        "recognitionTypeId": "B",
                        "metadata": {
                            "provider": "tmdb",
                            "providerId": "603",
                            "mediaType": "tv",
                            "title": "The Show",
                        },
                    },
                    expected_version=1,
                    actor="operator",
                )
                choice = intent.items[0].choice
                self.assertIsNotNone(choice.metadata)
                self.assertEqual(choice.metadata.media_type, "tv")
                # The old policy mediaType stays ignored: Auto permits this tv
                # selection and the TV interface is used, never the movie one.
                preview = previews.create(
                    intent.intent_id,
                    expected_version=intent.version,
                    actor="operator",
                )
                self.assertEqual(
                    ManualPreviewStatus.PREVIEWED, preview.status, preview.items[0].error
                )
                item = preview.items[0]
                self.assertEqual(ManualPreviewItemStatus.PREVIEWED, item.status)
                self.assertEqual(provider.tv_details, ["603"])
                self.assertEqual(provider.movie_details, [])
                self.assertEqual(provider.tv_searches, [])
                self.assertEqual(provider.movie_searches, [])
                identity = item.plan["analysis"]["metadata"]["identity"]
                self.assertEqual(identity["mediaType"], "tv")
                self.assertEqual(identity["providerId"], "603")
                self.assertEqual((identity["season"], identity["episode"]), (1, 2))
                self.assertEqual(item.plan["operation"], "MOVE")
                self.assertEqual([], source.calls)
                self.assertEqual([], target.calls)
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_durable_identity_reuse_needs_no_provider_lookup(self):
        """AC-4: the persisted identity itself produces the summary, no second call."""

        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            _provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                source = MutationSpyStorage(LocalStorage("source", source_root))
                target = MutationSpyStorage(LocalStorage("target", target_root))
                intents = ManualOrganizeIntentService(
                    repository,
                    configuration_resolver=manual_snapshot,
                    runtime_resolver=lambda snapshot_id, digest: configuration,
                    storage_factory=lambda runtime, ids: {"source": source},
                )
                previews = ManualOrganizePreviewService(
                    repository,
                    intents,
                    configuration=configuration,
                    storages={"source": source, "target": target},
                )
                intent = intents.create((sources[0],), actor="operator")
                intent = intents.update_choice(
                    intent.intent_id,
                    intent.items[0].item_id,
                    {"recognitionTypeId": "B"},
                    expected_version=intent.version,
                    actor="operator",
                )
                identity = MediaIdentity(
                    "tmdb",
                    "603",
                    MediaType.TV,
                    "The Show",
                    year=2024,
                    season=1,
                    episode=1,
                    episodes=(1,),
                    episode_title="Pilot",
                    recognition_type_id="B",
                )
                preview = previews.create(
                    intent.intent_id,
                    expected_version=intent.version,
                    actor="operator",
                    reuse_analysis_identity=identity,
                    require_durable_identity=True,
                )
                self.assertEqual(
                    ManualPreviewStatus.PREVIEWED, preview.status, preview.items[0].error
                )
                item = preview.items[0]
                self.assertEqual(ManualPreviewItemStatus.PREVIEWED, item.status)
                self.assertEqual(item.plan["analysis"]["metadata"]["identity"]["mediaType"], "tv")
                self.assertEqual(item.plan["analysis"]["metadata"]["identity"]["providerId"], "603")
                self.assertEqual(item.plan["analysis"]["metadata"]["identity"]["season"], 1)
                self.assertEqual([], source.calls)
                self.assertEqual([], target.calls)
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_storage_source_preview_succeeds_without_file_index_row(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                _intents, previews, source, target = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                preview = previews.create_current_from_storage(
                    scope_kind="file",
                    actor="operator",
                    resource_library_id="library",
                    relative_path="One.2001.mkv",
                )
                self.assertEqual(preview.status, ManualPreviewStatus.PREVIEWED)
                self.assertEqual(preview.source_scope, "file")
                self.assertEqual(preview.source_scope_id, "One.2001.mkv")
                self.assertEqual(len(preview.items), 1)
                item = preview.items[0]
                self.assertEqual(item.source.resource_library_id, "library")
                self.assertEqual(item.source.path, "One.2001.mkv")
                self.assertIsNotNone(item.source.fingerprint)
                self.assertIsNotNone(item.source.occurrence_id)
                self.assertTrue(item.zero_mutation)
                self.assertEqual(source.calls, [])
                self.assertEqual(target.calls, [])
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_a_colon_named_source_path_stays_exact_in_preview(self):
        """PATCH-20261114-1: ordinary name colons are not a URI prefix."""

        relative = "Shows: Archive/One.2001.mkv"
        fixture = self._fixture((relative,))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                _intents, previews, source, target = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                preview = previews.create_current_from_storage(
                    scope_kind="file",
                    actor="operator",
                    resource_library_id="library",
                    relative_path=relative,
                )
                self.assertEqual(preview.source_scope_id, relative)
                self.assertEqual(len(preview.items), 1)
                self.assertEqual(preview.items[0].source.path, relative)
                self.assertEqual(preview.items[0].source.filename, "One.2001.mkv")
                self.assertTrue(preview.items[0].zero_mutation)
                self.assertEqual(source.calls, [])
                self.assertEqual(target.calls, [])
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_single_preview_persists_exact_type_c_plan_and_reloads_without_mutation(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        strategy = configuration.strategy
        configuration = replace(
            configuration,
            strategy=replace(
                strategy,
                recognition_type_policies=tuple(
                    replace(policy, media_library_id="tv")
                    if policy.recognition_type_id == "C"
                    else policy
                    for policy in strategy.recognition_type_policies
                ),
            ),
        )
        try:
            with SQLiteTaskRepository(database) as repository:
                intents, previews, source, target = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0],), actor="operator")
                intent = intents.update_choice(
                    intent.intent_id,
                    intent.items[0].item_id,
                    {
                        "recognitionTypeId": "C",
                        "namingPolicyId": "A",
                        "classificationPolicyId": "A",
                        "organizePolicyId": "A",
                    },
                    expected_version=1,
                    actor="operator",
                )
                preview = previews.create(
                    intent.intent_id,
                    expected_version=intent.version,
                    expected_item_versions={intent.items[0].item_id: intent.items[0].version},
                    snapshot_id=SNAPSHOT_ID,
                    snapshot_digest=SNAPSHOT_DIGEST,
                    actor="operator",
                )
                self.assertEqual(ManualPreviewStatus.PREVIEWED, preview.status)
                item = preview.items[0]
                self.assertEqual(ManualPreviewItemStatus.PREVIEWED, item.status)
                self.assertEqual("C", item.plan["recognitionType"])
                self.assertEqual("C", item.plan["analysis"]["recognition"]["recognitionTypeId"])
                self.assertEqual("A", item.plan["policies"]["namingPolicyId"])
                self.assertEqual("A", item.plan["policies"]["classificationPolicyId"])
                self.assertEqual("A", item.plan["policies"]["organizePolicyId"])
                self.assertTrue(item.plan["destination"]["path"].startswith("TV/"))
                self.assertEqual(item.plan["analysis"]["classification"]["mediaLibraryId"], "tv")
                self.assertTrue(item.plan["zeroMutation"])
                self.assertEqual("not_available_in_this_task", item.execution_state)
                self.assertEqual([], source.calls)
                self.assertEqual([], target.calls)
                self.assertTrue(Path(source_root, "One.2001.mkv").exists())
                self.assertEqual([], list(target_root.rglob("*")))

                reopened = previews.get(preview.preview_id)
                self.assertEqual(preview.document(), reopened.document())
                counts = {
                    name: repository._connection.execute(
                        f"SELECT COUNT(*) AS count FROM {name}"
                    ).fetchone()["count"]
                    for name in ("tasks",)
                }
                self.assertEqual({"tasks": 0}, counts)
            with SQLiteTaskRepository(database) as repository:
                intents, previews, _, _ = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                self.assertEqual(preview.document(), previews.get(preview.preview_id).document())
                self.assertEqual(intent.document(), intents.get(intent.intent_id).document())
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_mixed_batch_keeps_blocker_and_unselected_sibling_independent(self):
        fixture = self._fixture(("One.2001.mkv", "Unknown.2024.mkv"))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                intents, previews, _, _ = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0], sources[1]), actor="operator")
                preview = previews.create(
                    intent.intent_id,
                    expected_version=1,
                    expected_item_versions={item.item_id: item.version for item in intent.items},
                    actor="operator",
                )
                self.assertEqual(
                    [ManualPreviewItemStatus.PREVIEWED, ManualPreviewItemStatus.BLOCKED],
                    [item.status for item in preview.items],
                )
                self.assertIn("metadata", preview.items[1].next_action.lower())
                first_id = intent.items[0].item_id
                refreshed = previews.create(
                    intent.intent_id,
                    [first_id],
                    expected_version=1,
                    expected_item_versions={first_id: 1},
                    actor="operator",
                )
                self.assertEqual((intent.items[1].item_id,), refreshed.unselected_item_ids)
                self.assertEqual(preview.preview_id, refreshed.previous_preview_id)
                historical = repository.get_manual_preview(preview.preview_id)
                self.assertEqual(ManualPreviewStatus.STALE, historical.status)
                self.assertFalse(historical.current)
                self.assertEqual(ManualPreviewItemStatus.STALE, historical.items[0].status)
                self.assertFalse(historical.items[0].current)
                self.assertEqual(ManualPreviewItemStatus.BLOCKED, historical.items[1].status)
                self.assertTrue(historical.items[1].current)
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_linked_blocked_review_does_not_age_ready_siblings(self):
        fixture = self._fixture(("One.2001.mkv", "Unknown.2024.mkv"))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        self.addCleanup(directory.cleanup)
        self.addCleanup(target_directory.cleanup)
        with SQLiteTaskRepository(database) as repository:
            intents, previews, _, _ = self._services(
                repository, configuration, provider, source_root, target_root
            )
            links = {}

            def publish_review(**kwargs):
                links[kwargs["source"].path] = (
                    FileReviewLink("metadata_correction", "review", "pending", "task", "item"),
                )
                return "item"

            repository.publish_task_item_problem = publish_review
            repository.list_file_review_links = lambda storage_id, path, limit=100: links.get(
                path, ()
            )
            intent = intents.create(sources, actor="operator")
            preview = previews.create(
                intent.intent_id, expected_version=1, actor="operator", problem_task_id="task"
            )
            ready, blocked = preview.items
            self.assertEqual(ManualPreviewItemStatus.PREVIEWED, ready.status)
            self.assertEqual(ManualPreviewItemStatus.BLOCKED, blocked.status)
            self.assertEqual("item", blocked.plan["problemTaskItemId"])
            self.assertTrue(previews.get_readonly(preview.preview_id).current)

            path = blocked.source.path
            links[path] = (replace(links[path][0], status="resolved"),)
            self.assertTrue(previews.get_readonly(preview.preview_id).current)

            unrelated = FileReviewLink(
                "metadata", "other-review", "pending", "other-task", "other-item"
            )
            links[path] += (unrelated,)
            self.assertFalse(previews.get_readonly(preview.preview_id).current)
            links[path] = links[path][:1]
            links[ready.source.path] = (unrelated,)
            stale = previews.get_readonly(preview.preview_id)
            self.assertFalse(stale.current)
            self.assertEqual(ManualPreviewItemStatus.STALE, stale.items[0].status)
            self.assertEqual([], list(Path(target_root).rglob("*.mkv")))

    def test_source_and_choice_changes_mark_preview_stale_without_rebuilding(self):
        fixture = self._fixture(("One.2001.mkv", "Unknown.2024.mkv"))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                intents, previews, _, _ = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0], sources[1]), actor="operator")
                preview = previews.create(
                    intent.intent_id,
                    expected_version=1,
                    expected_item_versions={item.item_id: item.version for item in intent.items},
                    actor="operator",
                )
                intent = intents.get(intent.intent_id)
                updated = intents.update_choice(
                    intent.intent_id,
                    intent.items[0].item_id,
                    {"recognitionTypeId": "C"},
                    expected_version=intent.version,
                    actor="operator",
                )
                self.assertEqual(2, updated.version)
                self.assertEqual(
                    ManualPreviewStatus.STALE,
                    repository.get_manual_preview(preview.preview_id).status,
                )
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_snapshot_conflict_publishes_no_preview(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                intents, previews, _, _ = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0],), actor="operator")
                with self.assertRaisesRegex(ManualPreviewConflict, "pinned configuration snapshot"):
                    previews.create(
                        intent.intent_id,
                        expected_version=1,
                        snapshot_id=SNAPSHOT_ID,
                        snapshot_digest="b" * 64,
                        actor="operator",
                    )
                self.assertIsNone(repository.get_latest_manual_preview(intent.intent_id))
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_provider_failure_is_unavailable_and_secret_free(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            _,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                source_storage = MutationSpyStorage(LocalStorage("source", source_root))
                intents = ManualOrganizeIntentService(
                    repository,
                    configuration_resolver=manual_snapshot,
                    runtime_resolver=lambda snapshot_id, digest: configuration,
                    storage_factory=lambda runtime, ids: {"source": source_storage},
                )
                previews = ManualOrganizePreviewService(
                    repository,
                    intents,
                    configuration=configuration,
                    providers=MetadataProviderRegistry(
                        (
                            FailingMetadataProvider(
                                (),
                            ),
                        )
                    ),
                    storages={
                        "source": MutationSpyStorage(LocalStorage("source", source_root)),
                        "target": MutationSpyStorage(LocalStorage("target", target_root)),
                    },
                )
                intent = intents.create((sources[0],), actor="operator")
                preview = previews.create(intent.intent_id, expected_version=1, actor="operator")
                item = preview.items[0]
                self.assertEqual(ManualPreviewItemStatus.UNAVAILABLE, item.status)
                self.assertNotIn("preview-secret", item.error)
                self.assertIn("[redacted]", item.error)
        finally:
            directory.cleanup()
            target_directory.cleanup()

    @staticmethod
    def _offline_configuration(configuration):
        """Keep one pinned snapshot but make MetadataPolicy A genuinely offline.

        A pinned offline identity carries only the bounded source-linked fields, so
        the classification policy needs the same media-type fallback rule a real
        deployment configuration has; the development fixture only ships
        genre-constrained rules.
        """

        strategy = configuration.strategy
        fallback = ClassificationRule(
            "offline-movie",
            "Any movie",
            "Movies/Movies",
            priority=1,
            media_types=(MediaType.MOVIE,),
        )
        return replace(
            configuration,
            strategy=replace(
                strategy,
                metadata_policies=tuple(
                    replace(policy, media_query_type=MediaQueryType.NONE)
                    for policy in strategy.metadata_policies
                ),
                classification_policies=tuple(
                    replace(policy, rules=(*policy.rules, fallback))
                    if policy.policy_id == "A"
                    else policy
                    for policy in strategy.classification_policies
                ),
            ),
        )

    def test_offline_policy_pins_source_linked_identity_without_any_provider(self):
        """A `none` MetadataPolicy must plan from source-linked evidence offline.

        The Choice can only carry an identity the source-linked authority already
        grounded, so an offline policy pins that bounded identity directly instead
        of demanding a live Provider this isolated deployment does not have.  No
        Provider registry is configured here: a live lookup could only fail.
        """

        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            _,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                append_historical_dry_run(
                    repository,
                    PersistentResultRecord(
                        "result-offline",
                        "task-offline",
                        "item-offline",
                        "source",
                        "One.2001.mkv",
                        "target",
                        "Movies/One (2001)/One (2001).mkv",
                        "A",
                        "tmdb",
                        "129",
                        "A",
                        "A",
                        "A",
                        "A",
                        "move",
                        "dry_run",
                        NOW,
                        title="One",
                    ),
                )
                repository.append_evidence(
                    source_metadata_evidence(
                        path="One.2001.mkv",
                        task_id="task-offline",
                        item_id="item-offline",
                        provider_id="129",
                        media_type="movie",
                        title="One",
                    )
                )
                source_storage = MutationSpyStorage(LocalStorage("source", source_root))
                intents = ManualOrganizeIntentService(
                    repository,
                    configuration_resolver=manual_snapshot,
                    runtime_resolver=lambda snapshot_id, digest: configuration,
                    storage_factory=lambda runtime, ids: {"source": source_storage},
                )
                source = MutationSpyStorage(LocalStorage("source", source_root))
                target = MutationSpyStorage(LocalStorage("target", target_root))
                previews = ManualOrganizePreviewService(
                    repository,
                    intents,
                    configuration=self._offline_configuration(configuration),
                    storages={"source": source, "target": target},
                )
                intent = intents.create((sources[0],), actor="operator")
                intent = intents.update_choice(
                    intent.intent_id,
                    intent.items[0].item_id,
                    {
                        "recognitionTypeId": "A",
                        "metadata": {
                            "provider": "tmdb",
                            "providerId": "129",
                            "mediaType": "movie",
                            "title": "One",
                        },
                        "namingPolicyId": "A",
                        "classificationPolicyId": "A",
                        "organizePolicyId": "A",
                    },
                    expected_version=1,
                    actor="operator",
                )
                preview = previews.create(
                    intent.intent_id,
                    expected_version=intent.version,
                    actor="operator",
                )
                self.assertEqual(
                    ManualPreviewStatus.PREVIEWED, preview.status, preview.items[0].error
                )
                item = preview.items[0]
                self.assertEqual(ManualPreviewItemStatus.PREVIEWED, item.status)
                self.assertIsNone(item.error)
                self.assertIsNotNone(item.plan)
                self.assertTrue(item.plan["zeroMutation"])
                self.assertTrue(item.plan["destination"]["path"])
                self.assertEqual("tmdb", item.plan["analysis"]["metadata"]["identity"]["provider"])
                # Zero mutation still holds on the offline path.
                self.assertEqual([], source.calls)
                self.assertEqual([], target.calls)
                self.assertEqual([], list(target_root.rglob("*")))
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_offline_policy_still_requires_source_linked_authority(self):
        """An offline policy must not become a way to invent a metadata identity."""

        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            _,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                source_storage = MutationSpyStorage(LocalStorage("source", source_root))
                intents = ManualOrganizeIntentService(
                    repository,
                    configuration_resolver=manual_snapshot,
                    runtime_resolver=lambda snapshot_id, digest: configuration,
                    storage_factory=lambda runtime, ids: {"source": source_storage},
                )
                source = MutationSpyStorage(LocalStorage("source", source_root))
                target = MutationSpyStorage(LocalStorage("target", target_root))
                ManualOrganizePreviewService(
                    repository,
                    intents,
                    configuration=self._offline_configuration(configuration),
                    storages={"source": source, "target": target},
                )
                intent = intents.create((sources[0],), actor="operator")
                # No durable source authority exists for this file, so the Choice
                # admission itself must reject the ungrounded identity.
                with self.assertRaises(ManualIntentError) as raised:
                    intents.update_choice(
                        intent.intent_id,
                        intent.items[0].item_id,
                        {
                            "recognitionTypeId": "A",
                            "metadata": {
                                "provider": "tmdb",
                                "providerId": "129",
                                "mediaType": "movie",
                                "title": "One",
                            },
                            "namingPolicyId": "A",
                            "classificationPolicyId": "A",
                            "organizePolicyId": "A",
                        },
                        expected_version=1,
                        actor="operator",
                    )
                self.assertEqual("metadata_unverified", raised.exception.code)
                unchanged = intents.get(intent.intent_id)
                self.assertEqual(1, unchanged.version)
                self.assertIsNone(unchanged.items[0].choice.metadata)
                self.assertEqual([], source.calls)
                self.assertEqual([], target.calls)
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_review_and_conflict_evidence_changes_invalidate_current_preview(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                intents, previews, _, _ = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0],), actor="operator")
                preview = previews.create(intent.intent_id, expected_version=1, actor="operator")
                repository.list_file_review_links = lambda storage_id, path, limit=100: (
                    FileReviewLink("metadata", "review-1", "pending", "task-1", "item-1"),
                )
                stale = previews.get(preview.preview_id)
                self.assertEqual(ManualPreviewStatus.STALE, stale.status)
                fresh = previews.create(intent.intent_id, expected_version=1, actor="operator")
                repository.list_confirmations = lambda limit=None: (
                    SimpleNamespace(
                        source_storage_id="source",
                        source_path="One.2001.mkv",
                        confirmation_id="conflict-1",
                        status="pending",
                        configured_strategy="manual",
                        selected_strategy=None,
                        proposed_destination_path=None,
                        updated_at=None,
                        overwrite_authorized=False,
                    ),
                )
                stale_again = previews.get(fresh.preview_id)
                self.assertEqual(ManualPreviewStatus.STALE, stale_again.status)
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_large_provider_identity_is_compacted_to_bounded_plan(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            _,
        ) = fixture
        try:
            huge = "x" * 2048
            provider = SyntheticMetadataProvider(
                (
                    MediaCandidate(
                        "tmdb",
                        "129",
                        MediaType.MOVIE,
                        "One",
                        year=2001,
                        genres=("Animation",) + (huge,) * 64,
                        countries=(huge,) * 64,
                        languages=(huge,) * 64,
                    ),
                )
            )
            with SQLiteTaskRepository(database) as repository:
                intents, previews, _, _ = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0],), actor="operator")
                preview = previews.create(intent.intent_id, expected_version=1, actor="operator")
                plan = preview.items[0].plan
                self.assertLessEqual(
                    len(json.dumps(plan, ensure_ascii=False).encode("utf-8")),
                    MAX_MANUAL_PREVIEW_PLAN_BYTES,
                )
                self.assertTrue(plan["truncated"])
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_preview_publish_is_atomic_on_duplicate_identity_failure(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                intents, previews, _, _ = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0],), actor="operator")
                preview = previews.create(intent.intent_id, expected_version=1, actor="operator")
                with self.assertRaises(sqlite3.IntegrityError):
                    repository.create_manual_preview(preview)
                self.assertEqual(
                    preview.document(), repository.get_manual_preview(preview.preview_id).document()
                )
                self.assertEqual(
                    [preview.preview_id],
                    [
                        value.preview_id
                        for value in repository.list_manual_previews(intent.intent_id)
                    ],
                )
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_retired_global_manual_preview_routes_are_not_available(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                intents, previews, _, _ = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0],), actor="operator")
                viewer = ResolvedApiPrincipal(
                    "viewer", "viewer-token", frozenset({ApiPermission.READ})
                )
                operator = ResolvedApiPrincipal(
                    "operator",
                    "operator-token",
                    frozenset({ApiPermission.READ, ApiPermission.SUBMIT_DRY_RUN}),
                )
                api = MediaFlowApi(
                    repository,
                    principals=(viewer, operator),
                    manual_intent_service=intents,
                    manual_preview_service=previews,
                )
                body = {
                    "expectedVersion": intent.version,
                    "expectedItemVersions": {intent.items[0].item_id: intent.items[0].version},
                    "snapshotId": intent.snapshot_id,
                    "snapshotDigest": intent.snapshot_digest,
                }
                for path, method, request_body, token in (
                    (
                        f"/api/manual-intents/{intent.intent_id}/preview",
                        "POST",
                        body,
                        "operator-token",
                    ),
                    (
                        f"/api/manual-intents/{intent.intent_id}/previews?limit=10",
                        "GET",
                        None,
                        "viewer-token",
                    ),
                    ("/api/manual-previews/preview-id", "GET", None, "viewer-token"),
                ):
                    with self.subTest(path=path):
                        status, document = request(
                            api,
                            path,
                            method=method,
                            body=request_body,
                            token=token,
                        )
                        self.assertEqual(404, status, document)
                        self.assertEqual("not_found", document["error"]["code"])
        finally:
            directory.cleanup()
            target_directory.cleanup()

    def test_preview_never_calls_executor_or_storage_mutation(self):
        fixture = self._fixture(("One.2001.mkv",))
        (
            directory,
            target_directory,
            database,
            source_root,
            target_root,
            sources,
            configuration,
            provider,
        ) = fixture
        try:
            with SQLiteTaskRepository(database) as repository:
                intents, previews, source, target = self._services(
                    repository, configuration, provider, source_root, target_root
                )
                intent = intents.create((sources[0],), actor="operator")
                with patch(
                    "mediaflow.application.strategy_test.OrganizerExecutor.execute",
                    side_effect=AssertionError("Preview called OrganizerExecutor"),
                ):
                    previews.create(intent.intent_id, expected_version=1, actor="operator")
                self.assertEqual([], source.calls)
                self.assertEqual([], target.calls)
        finally:
            directory.cleanup()
            target_directory.cleanup()


class ManualPreviewPlanProblemTests(unittest.TestCase):
    """The native four-type classifier used to reconcile an existing item.

    A genuine operator decision is already projected onto its TaskItem, while a
    technical/planning failure still has to be synchronized to that same item.
    The classifier therefore has to name exactly the four native problems and
    nothing else.
    """

    def test_native_problems_are_classified(self) -> None:
        self.assertEqual(
            "recognition",
            manual_preview_plan_problem({"analysis": {"stage": "recognition"}}),
        )
        self.assertEqual(
            "recognition",
            manual_preview_plan_problem({"analysis": {"recognition": {"status": "ambiguous"}}}),
        )
        self.assertEqual(
            "metadata",
            manual_preview_plan_problem({"analysis": {"metadata": {"status": "need_confirm"}}}),
        )
        self.assertEqual(
            "metadata",
            manual_preview_plan_problem({"analysis": {"metadata": {"status": "ambiguous"}}}),
        )
        self.assertEqual(
            "metadata_correction",
            manual_preview_plan_problem({"analysis": {"metadata": {"status": "not_found"}}}),
        )
        self.assertEqual(
            "classification",
            manual_preview_plan_problem(
                {"analysis": {"classification": {"status": "unclassified"}}}
            ),
        )
        self.assertEqual(
            "conflict",
            manual_preview_plan_problem(
                {
                    "analysis": {},
                    "conflicts": [{"type": "destination_exists"}],
                    "capabilities": {"verdict": "ok"},
                }
            ),
        )

    def test_technical_and_ready_plans_are_not_problems(self) -> None:
        self.assertIsNone(manual_preview_plan_problem(None))
        self.assertIsNone(manual_preview_plan_problem({}))
        # A ready plan: matched recognition, available metadata/classification,
        # no conflicts.
        self.assertIsNone(
            manual_preview_plan_problem(
                {
                    "analysis": {
                        "recognition": {"status": "matched"},
                        "metadata": {"available": True, "status": "matched"},
                        "classification": {"status": "classified"},
                    },
                    "conflicts": [],
                    "capabilities": {"verdict": "supported"},
                }
            )
        )
        # A Provider failure is technical, never a metadata decision.
        self.assertIsNone(
            manual_preview_plan_problem(
                {"analysis": {"metadata": {"available": False, "status": "provider_error"}}}
            )
        )
        # An inadmissible source is technical.
        self.assertIsNone(
            manual_preview_plan_problem(
                {"analysis": {"stage": "source_admission", "status": "blocked"}}
            )
        )
        # A pure storage capability gap keeps its own technical outcome.
        self.assertIsNone(
            manual_preview_plan_problem(
                {
                    "analysis": {},
                    "conflicts": [{"type": "destination_exists"}],
                    "capabilities": {"verdict": "capability_gap"},
                }
            )
        )


def request(api, path: str, *, method: str = "GET", body=None, token: str = "operator-token"):
    payload = json.dumps(body).encode("utf-8") if body is not None else b""
    statuses = []
    environ = {
        "REQUEST_METHOD": method,
        "PATH_INFO": path.split("?", 1)[0],
        "QUERY_STRING": path.split("?", 1)[1] if "?" in path else "",
        "CONTENT_LENGTH": str(len(payload)),
        "wsgi.input": io.BytesIO(payload),
        "REMOTE_ADDR": "127.0.0.1",
        "HTTP_AUTHORIZATION": f"Bearer {token}" if token else "",
    }
    value = b"".join(api(environ, lambda status, headers: statuses.append(status)))
    return int(statuses[0].split()[0]), json.loads(value)


if __name__ == "__main__":
    unittest.main()
