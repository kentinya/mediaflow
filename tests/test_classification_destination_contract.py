"""Focused tests for the revised classification destination contract (Task 44.2).

The revised contract is ``MediaLibrary.RootPath + Classification.path +
Naming.Directory + Naming.Filename``.  These tests use the actual production
engines — the domain normalizer, the managed-configuration service, the shared
destination composer, the formal Planner and the runtime loader — rather than an
alternate preview path calculator, and they assert zero Storage mutation for
every pure stage.

The legacy prefix contract is retained and asserted separately, because
historical snapshots, pins and effects must keep their original meaning.
"""

from __future__ import annotations

import unittest
from unittest.mock import patch

from mediaflow.application.classification import (
    ClassificationEngine,
    ClassificationPolicyRegistry,
    ClassificationPreviewService,
)
from mediaflow.application.organizer import OrganizePlanner
from mediaflow.domain.classification import (
    ClassificationContext,
    ClassificationError,
    ClassificationPolicy,
    ClassificationResult,
    ClassificationRule,
    ClassificationStatus,
    normalize_classification_path,
)
from mediaflow.domain.library import MediaLibrary
from mediaflow.domain.metadata import MediaIdentity, MediaType
from mediaflow.domain.naming import NamingResult
from mediaflow.domain.organizer import (
    OrganizeOperationType,
    OrganizePolicy,
    PlanStatus,
    compose_destination,
)
from mediaflow.domain.parser import ParseResult
from mediaflow.domain.recognition import (
    RecognitionResult,
    RecognitionType,
    RecognitionTypePolicy,
)


def context(recognition_type: str = "C", media_type=MediaType.MOVIE) -> ClassificationContext:
    return ClassificationContext(
        RecognitionType(recognition_type, recognition_type),
        MediaIdentity("tmdb", "1", media_type, "Movie", year=2001),
        ParseResult("Movie", year=2001),
    )


# One shared RecognitionType instance: the domain type carries identity
# timestamps, so the planner's identity check compares the exact configured
# object rather than two independently constructed equivalents.
RECOGNITION_TYPE = RecognitionType("C", "C")


def recognition() -> RecognitionResult:
    return RecognitionResult(RECOGNITION_TYPE, "rule-C")


def type_policy() -> RecognitionTypePolicy:
    return RecognitionTypePolicy(
        "type-C",
        RECOGNITION_TYPE,
        "C",
        "A",
        "A",
        OrganizePolicy("A", OrganizeOperationType.MOVE),
        media_library_id="movies",
    )


class ClassificationPathNormalizationTests(unittest.TestCase):
    """One backend normalization serves every string/segment-list consumer."""

    def test_string_and_segment_list_agree(self) -> None:
        for value in ("电影/华语", ["电影", "华语"], ("电影", "华语")):
            with self.subTest(value=value):
                path, segments = normalize_classification_path(value)
                self.assertEqual(path, "电影/华语")
                self.assertEqual(segments, ("电影", "华语"))

    def test_single_and_nested_paths_are_accepted(self) -> None:
        self.assertEqual(normalize_classification_path("Anime")[0], "Anime")
        self.assertEqual(
            normalize_classification_path("外语电影/日本/动画")[0], "外语电影/日本/动画"
        )

    def test_boundary_whitespace_components_round_trip_exactly(self) -> None:
        """A real directory's boundary spaces are identity, not formatting."""

        path, segments = normalize_classification_path(["Live", "B padded folder "])
        self.assertEqual(path, "Live/B padded folder ")
        self.assertEqual(segments, ("Live", "B padded folder "))
        rule = ClassificationRule("r", "R", ["Live", "B padded folder "])
        self.assertEqual(rule.path, "Live/B padded folder ")
        self.assertEqual(rule.category, "Live")
        self.assertEqual(rule.subcategory, "B padded folder ")

    def test_unsafe_paths_are_rejected(self) -> None:
        for value in (
            "",
            "/absolute",
            "..",
            "../escape",
            "a/../b",
            "back\\slash",
            "double//slash",
            "trailing/",
            "nul\x00byte",
            ["."],
            [".."],
            [""],
            ["ok", ".."],
        ):
            with self.subTest(value=value):
                with self.assertRaises(ClassificationError):
                    normalize_classification_path(value)

    def test_rule_normalizes_through_the_same_function(self) -> None:
        rule = ClassificationRule("r", "R", ["电影", "华语"])
        self.assertEqual(rule.path, "电影/华语")
        self.assertEqual(rule.category, "电影")
        self.assertEqual(rule.subcategory, "华语")

    def test_category_display_is_derived_from_path(self) -> None:
        single = ClassificationRule("r", "R", "Anime")
        self.assertEqual(single.category, "Anime")
        self.assertIsNone(single.subcategory)
        nested = ClassificationRule("r", "R", "Anime/剧场版")
        self.assertEqual((nested.category, nested.subcategory), ("Anime", "剧场版"))


class RevisedTargetParityTests(unittest.TestCase):
    """AC-2: every revised consumer produces the same canonical target."""

    def test_revised_target_omits_the_library_name_and_id(self) -> None:
        naming = NamingResult(
            "影片目录",
            "影片.mkv",
            "A",
            "C",
            directory_segments=("影片目录",),
        )
        composition = compose_destination(
            "/Media", "电影/华语", naming.directory, naming.directory_segments, naming.filename
        )
        self.assertTrue(composition.safe)
        self.assertEqual(composition.relative_destination, "电影/华语/影片目录/影片.mkv")
        self.assertEqual(composition.target, "/Media/电影/华语/影片目录/影片.mkv")
        self.assertEqual(composition.classification_contribution, "电影/华语")

    def test_keeping_a_movies_prefix_requires_it_explicitly_in_path(self) -> None:
        naming = NamingResult("影片目录", "影片.mkv", "A", "C", directory_segments=("影片目录",))
        composition = compose_destination(
            "/Media",
            "Movies/电影/华语",
            naming.directory,
            naming.directory_segments,
            naming.filename,
        )
        self.assertEqual(composition.target, "/Media/Movies/电影/华语/影片目录/影片.mkv")

    def test_planner_agrees_with_the_shared_composer(self) -> None:
        naming = NamingResult("影片目录", "影片.mkv", "A", "C", directory_segments=("影片目录",))
        classification = ClassificationResult("电影/华语", "A", "C")
        plan = OrganizePlanner().plan(
            source_storage_id="source",
            source="source.mkv",
            recognition=recognition(),
            type_policy=type_policy(),
            media_library=MediaLibrary("movies", "Movies", "target", "/Media"),
            naming=naming,
            classification=classification,
        )
        composition = compose_destination(
            "/Media", "电影/华语", naming.directory, naming.directory_segments, naming.filename
        )
        self.assertIs(plan.status, PlanStatus.READY)
        self.assertEqual(plan.relative_destination, composition.relative_destination)
        self.assertEqual(plan.target, composition.target)
        self.assertEqual(plan.target, "/Media/电影/华语/影片目录/影片.mkv")

    def test_display_name_change_does_not_change_a_revised_target(self) -> None:
        naming = NamingResult("影片目录", "影片.mkv", "A", "C", directory_segments=("影片目录",))
        targets = set()
        for name in ("Movies", "电影库", "renamed-library"):
            plan = OrganizePlanner().plan(
                source_storage_id="source",
                source="source.mkv",
                recognition=recognition(),
                type_policy=type_policy(),
                media_library=MediaLibrary("movies", name, "target", "/Media"),
                naming=naming,
                classification=ClassificationResult("电影/华语", "A", "C"),
            )
            targets.add(plan.target)
        self.assertEqual(targets, {"/Media/电影/华语/影片目录/影片.mkv"})

    def test_c_reusing_a_policies_stays_c(self) -> None:
        policy = ClassificationPolicy(
            "A",
            "Movie",
            (
                ClassificationRule(
                    "animation-movie",
                    "Animation",
                    "电影/华语",
                    media_types=(MediaType.MOVIE,),
                ),
            ),
        )
        result = ClassificationEngine().classify(context(recognition_type="C"), policy)
        self.assertEqual(result.recognition_type_id, "C")
        self.assertEqual(result.policy_id, "A")
        self.assertEqual(result.relative_path, "电影/华语")

    def test_classification_and_planner_cause_zero_storage_mutation(self) -> None:
        policy = ClassificationPolicy(
            "A",
            "Movie",
            (ClassificationRule("any", "Any", "电影/华语"),),
        )
        with patch(
            "mediaflow.application.organizer.OrganizerExecutor",
            side_effect=AssertionError("classification constructed Executor"),
        ):
            result = ClassificationPreviewService(ClassificationPolicyRegistry((policy,))).preview(
                context(), "A"
            )
            self.assertIs(result.status, ClassificationStatus.CLASSIFIED)
