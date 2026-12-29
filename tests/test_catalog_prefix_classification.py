from __future__ import annotations

import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from mediaflow.application.classification import (
    ClassificationEngine,
    ClassificationPolicyRegistry,
    ClassificationPreviewService,
)
from mediaflow.application.classification_review import ClassificationReviewService
from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.naming import NamingEngine
from mediaflow.domain.classification import (
    ClassificationContext,
    ClassificationError,
    ClassificationPolicy,
    ClassificationResult,
    ClassificationRule,
    ClassificationStatus,
)
from mediaflow.domain.configuration_input import reject_retired_configuration_input
from mediaflow.domain.configuration_integrity import MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION
from mediaflow.domain.configuration_management import ConfigurationObjectKind
from mediaflow.domain.metadata import MediaIdentity, MediaType
from mediaflow.domain.naming import NamingContext, NamingPolicy
from mediaflow.domain.organizer import compose_destination
from mediaflow.domain.parser import ParseResult
from mediaflow.domain.recognition import RecognitionType
from mediaflow.infrastructure.sqlite_runtime import SQLiteTaskRepository
from mediaflow.infrastructure.strategy_user_configuration import parse_classification_policy
from tests.test_metadata_review import create_processing_item


def sample(provider_id, media_type=MediaType.MOVIE):
    return ClassificationContext(
        RecognitionType("C", "Catalog"),
        MediaIdentity("libredmm-javinfo", provider_id, media_type, "Synthetic title"),
        ParseResult("From a different prefix", original_filename="ZZZ-123.mkv", extension="mkv"),
    )


class CatalogPrefixClassificationTest(unittest.TestCase):
    def test_groups_resolved_catalog_numbers_without_changing_names_or_type(self):
        policy = ClassificationPolicy(
            "A",
            "Library",
            (ClassificationRule("group", "Prefix", "JAV", group_by_catalog_prefix=True),),
        )
        naming = NamingPolicy(
            "A", "Files", movie_file_template="{provider_id}.{ext}", use_movie_directory=False
        )
        for provider_id, prefix in (
            ("ABC-123", "ABC"),
            ("ABC-456", "ABC"),
            ("ABC-456~5678", "ABC"),
            ("XYZ-32", "XYZ"),
            ("FC2-PPV-1234567", "FC2"),
        ):
            with self.subTest(provider_id=provider_id):
                context = sample(provider_id)
                result = ClassificationEngine().classify(context, policy)
                self.assertEqual(result.relative_path, f"JAV/{prefix}")
                self.assertEqual(result.recognition_type_id, "C")
                self.assertIn(f"番号前缀：{prefix}", result.evidence)
                rendered = NamingEngine().name(
                    NamingContext("C", context.media_identity, context.parse_result), naming
                )
                self.assertEqual(rendered.directory, "")
                self.assertEqual(rendered.directory_segments, ())
                self.assertEqual(rendered.filename, f"{provider_id}.mkv")
                composed = compose_destination(
                    "Media",
                    result.relative_path,
                    rendered.directory,
                    rendered.directory_segments,
                    rendered.filename,
                )
                self.assertTrue(composed.safe)
                self.assertEqual(composed.target, f"Media/JAV/{prefix}/{provider_id}.mkv")

    def test_bad_inputs_do_not_invent_folders_and_static_rule_still_applies(self):
        grouped = ClassificationRule(
            "group", "Prefix", "", priority=100, group_by_catalog_prefix=True
        )
        static = ClassificationRule("other", "Other", "Other")
        engine = ClassificationEngine()
        for context in (
            sample("42"),
            sample("ABC-123/.."),
            sample("ABC-123~../42"),
            sample("ABC-123", MediaType.TV),
        ):
            with self.subTest(context=context):
                result = engine.classify(
                    context, ClassificationPolicy("A", "Library", (grouped, static))
                )
                self.assertEqual(result.relative_path, "Other")
                with self.assertRaisesRegex(ClassificationError, "需要有效的番号"):
                    engine.classify(context, ClassificationPolicy("A", "Library", (grouped,)))
        self.assertEqual(
            engine.classify(
                sample("FC2-PPV-1234567"), ClassificationPolicy("A", "Library", (grouped,))
            ).relative_path,
            "FC2",
        )
        with self.assertRaises(ClassificationError):
            ClassificationRule("group", "Prefix", "../Outside", group_by_catalog_prefix=True)
        with self.assertRaises(ClassificationError):
            ClassificationRule("static", "Static", "")

    def test_managed_save_and_runtime_both_validate_and_preserve_grouping(self):
        document = {
            "id": "A",
            "rules": [{"id": "group", "result": {"path": "", "groupByCatalogPrefix": True}}],
        }
        normalized = ConfigurationObjectService._normalize(
            ConfigurationObjectKind.CLASSIFICATION_POLICY, document
        )
        self.assertEqual(
            normalized["rules"][0]["result"], {"path": [], "groupByCatalogPrefix": True}
        )
        portable = {
            "version": MANAGED_CONFIGURATION_DOCUMENT_SCHEMA_VERSION,
            "classificationPolicies": [normalized],
        }
        reject_retired_configuration_input(portable)
        with self.assertRaisesRegex(ValueError, "accepts only groupByCatalogPrefix"):
            reject_retired_configuration_input(
                {
                    **portable,
                    "classificationPolicies": [
                        {"rules": [{"result": {"path": ["JAV"], "target": "elsewhere"}}]}
                    ],
                }
            )
        policy = parse_classification_policy(normalized)
        self.assertEqual(policy.rules[0].destination_for(sample("ABC-123").media_identity), "ABC")
        self.assertEqual(
            ConfigurationObjectService._normalize(
                ConfigurationObjectKind.CLASSIFICATION_POLICY, normalized
            ),
            normalized,
        )
        naming = ConfigurationObjectService._naming_policy({"id": "A", "useMovieDirectory": False})
        self.assertFalse(naming.use_movie_directory)
        self.assertTrue(ConfigurationObjectService._naming_policy({"id": "A"}).use_movie_directory)
        for invalid in (
            {"path": "JAV", "groupByCatalogPrefix": "true"},
            {"path": ["folder"] * 32, "groupByCatalogPrefix": True},
            {"path": ["JAV", ".."], "groupByCatalogPrefix": True},
        ):
            with self.assertRaises(ValueError):
                ConfigurationObjectService._normalize(
                    ConfigurationObjectKind.CLASSIFICATION_POLICY,
                    {"id": "A", "rules": [{"id": "group", "result": invalid}]},
                )

    def test_recovery_only_projects_resolvable_paths_from_the_pinned_rule(self):
        grouped = ClassificationRule(
            "group", "Prefix", "JAV", priority=100, group_by_catalog_prefix=True
        )
        static = ClassificationRule("other", "Other", "Other")
        policy = ClassificationPolicy("A", "Library", (grouped, static))
        preview = ClassificationPreviewService(ClassificationPolicyRegistry((policy,)))
        outcome = ClassificationResult(
            policy_id="A", recognition_type_id="C", status=ClassificationStatus.UNCLASSIFIED
        )
        for provider_id, expected in (("ABC-123~5678", ("JAV/ABC", "Other")), ("42", ("Other",))):
            with self.subTest(provider_id=provider_id), tempfile.TemporaryDirectory() as directory:
                repository = SQLiteTaskRepository(Path(directory) / "runtime.sqlite3")
                try:
                    _, _, item = create_processing_item(repository)
                    identity = sample(provider_id).media_identity
                    service = ClassificationReviewService(repository)
                    review = service.create(
                        item, outcome, policy, identity, media_library_id="movies"
                    )
                    choices = repository.list_classification_review_choices(review.review_id)
                    self.assertEqual(tuple(choice.relative_path for choice in choices), expected)
                    chosen = choices[0]
                    self.assertEqual(
                        preview.select_configured_rule(
                            sample(provider_id), "A", chosen.rule_id
                        ).relative_path,
                        chosen.relative_path,
                    )
                    self.assertEqual(
                        service.resolve(review.review_id, 1).selected_relative_path, expected[0]
                    )
                finally:
                    repository.close()

    def test_no_movie_subfolder_does_not_disable_tv_or_permit_an_unsafe_destination(self):
        identity = MediaIdentity(
            "tmdb", "42", MediaType.TV, "Example", year=2000, season=1, episode=1
        )
        ctx = NamingContext("C", identity, ParseResult("Example", extension="mkv"))
        standard = NamingPolicy("A", "Shows")
        self.assertEqual(
            NamingEngine().name(ctx, standard),
            NamingEngine().name(ctx, replace(standard, use_movie_directory=False)),
        )
        for classification, directory, segments in (
            ("../outside", "", ()),
            ("JAV", "..", ()),
            ("JAV", "", ("..",)),
        ):
            self.assertFalse(
                compose_destination(
                    "Media", classification, directory, segments, "ABC-123.mkv"
                ).safe
            )
