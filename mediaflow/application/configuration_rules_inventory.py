"""Active Rules inventory and System Settings readiness reads."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING

from mediaflow.application.configuration_snapshot import (
    ManagedConfigurationService,
)
from mediaflow.application.configuration_values import (
    canonical_objects,
)
from mediaflow.domain.configuration_management import (
    ManagedConfigurationRevision,
    RuntimeSnapshotUnavailable,
)

if TYPE_CHECKING:
    pass


class ConfigurationRulesInventory:
    """Keep inventory and readiness scoped to a single Active read."""

    def __init__(self, managed: ManagedConfigurationService) -> None:
        self._managed = managed

    # The Rules workspace read projection (Slice 41, Task 41.1) must deliver
    # the complete bounded inventory, never a silently truncated page.  Active
    # rule families live inside one managed document capped at 1 MiB
    # (``_canonical_document``), so every legal Active section is bounded by
    # that document rather than by an arbitrary per-section page.  The
    # per-family limits below are the exact document-derived maxima: each is
    # the largest section that can coexist with one minimal object in every
    # other required family inside a 1 MiB canonical document.  Backend and
    # frontend enforce the same bound, so a validated Active section can never
    # fail closed in the browser as malformed.
    _RULES_INVENTORY_LIMITS = {
        "recognitionConfigurations": 47569,
        "metadataPolicies": 33758,
        "namingPolicies": 95138,
        "classificationPolicies": 47569,
        "organizePolicies": 34884,
    }

    _RULE_FAMILIES = {
        "recognitionConfigurations": "recognitionConfigurations",
        "metadataPolicies": "metadataPolicies",
        "namingPolicies": "namingPolicies",
        "classificationPolicies": "classificationPolicies",
        "organizePolicies": "organizePolicies",
    }

    # Which lifecycle operations the backend actually accepts for one family.
    # The V2 workspace renders exactly this authority: it never offers an action
    # the application would reject (OrganizePolicy has no enable state) and never
    # implies a family is authored here when it is a later dependent unit.
    _RULE_WORKSPACE_FAMILIES = (
        "metadataPolicies",
        "namingPolicies",
        "classificationPolicies",
        "organizePolicies",
    )
    _RULE_WORKSPACE_DEFERRED = "this rules family is not available in the current workspace"

    def _rules_actions(self, *, available: bool, reason: str | None = None) -> dict[str, object]:
        unavailability = None if available else (reason or "unavailable")
        actions: dict[str, object] = {}
        for family in self._RULE_FAMILIES:
            authored = family in self._RULE_WORKSPACE_FAMILIES
            supports_enabled = family != "organizePolicies"
            actions[family] = {
                "create": authored and available,
                "edit": authored and available,
                "copy": authored and available,
                "toggle": authored and available and supports_enabled,
                "remove": authored and available,
                "blocker": (
                    None
                    if authored and available
                    else (
                        self._RULE_WORKSPACE_DEFERRED
                        if authored is False and available
                        else unavailability
                    )
                ),
            }
        return actions

    @staticmethod
    def _rules_text(value: object, maximum: int = 240) -> str:
        text = str(value or "").replace("\x00", " ").replace("\r", " ").replace("\n", " ")
        return text[:maximum]

    @classmethod
    def _rules_summary(cls, family: str, item: Mapping[str, object]) -> str:
        """One short operator-language summary for a list row.

        The summary is searchable in the same inventory request, so it uses the
        same business vocabulary as the form labels instead of exposing raw
        enum/technical spellings to the operator.
        """

        if family == "metadataPolicies":
            query_type = cls._rules_text(item.get("mediaQueryType") or "auto", 32)
            return " · ".join(
                value
                for value in (
                    cls._rules_text(item.get("providerId"), 64),
                    {
                        "auto": "电影或剧集",
                        "movie": "电影",
                        "tv": "剧集",
                        "none": "不查询",
                    }.get(query_type, query_type),
                    cls._rules_text(item.get("language"), 32),
                    cls._rules_text(item.get("region"), 32),
                )
                if value
            )
        if family == "namingPolicies":
            mode = cls._rules_text(item.get("mediaTypeMode") or "auto", 32)
            return {
                "auto": "按媒体类型使用模板",
                "movie": "电影模板",
                "tv": "剧集模板",
                "shared": "通用模板",
            }.get(mode, f"{mode} 模板")
        if family == "classificationPolicies":
            rules = item.get("rules", [])
            return f"{len(rules) if isinstance(rules, list) else 0} 条分类规则"
        if family == "organizePolicies":
            operation = cls._rules_text(item.get("operation") or "MOVE", 32).upper()
            conflict = cls._rules_text(item.get("conflictStrategy") or "manual", 32)
            operation_label = {
                "MOVE": "移动",
                "COPY": "复制",
                "HARD_LINK": "硬链接",
                "SOFT_LINK": "软链接",
            }.get(operation, operation)
            conflict_label = {
                "manual": "手动处理",
                "skip": "跳过",
                "rename": "自动改名",
                "overwrite": "覆盖",
            }.get(conflict, conflict)
            return f"{operation_label} · 冲突时{conflict_label}"
        return cls._rules_text(item.get("description") or "识别配置", 240)

    @classmethod
    def _rules_reference_counts(cls, document: Mapping[str, object]) -> dict[tuple[str, str], int]:
        counts: dict[tuple[str, str], int] = {}

        def add(family: str, object_id: object) -> None:
            if isinstance(object_id, str) and object_id:
                key = (family, object_id)
                counts[key] = counts.get(key, 0) + 1

        for binding in canonical_objects(document, "recognitionConfigurations"):
            add("metadataPolicies", binding.get("metadataPolicy"))
            add("namingPolicies", binding.get("namingPolicy"))
            add("classificationPolicies", binding.get("classificationPolicy"))
            add("organizePolicies", binding.get("organizePolicy"))
        return counts

    def active_rules_workspace(
        self,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
        limit: int | None = None,
        after: str | None = None,
        exact_id: str | None = None,
    ) -> dict[str, object]:
        """Return one complete, secret-free read model from the exact Active revision."""

        paginated = limit is not None
        try:
            active = self._managed.active()
        except Exception:
            document = self._rules_unavailable(family=family, query=query, enabled=enabled)
        else:
            if active is None:
                document = self._rules_no_active(family=family, query=query, enabled=enabled)
            else:
                document = self._rules_workspace_from_active(
                    active,
                    family=family,
                    query=query,
                    enabled=enabled,
                    limit=limit,
                    after=after,
                    exact_id=exact_id,
                )
        document_active = document.get("active")
        # The public inventory keeps its Task 41.1 contract: no revisionId
        # crosses this HTTP boundary. The exact identity is published only by
        # the narrow ``active_rule_readiness`` Settings projection, which is
        # derived from the same single in-memory Active object.
        if isinstance(document_active, dict):
            document = {
                **document,
                "active": {
                    key: value for key, value in document_active.items() if key != "identity"
                },
            }
        if paginated and "hasMore" not in document:
            document = {**document, "hasMore": False, "nextAfter": None}
        return document

    def active_rule_readiness(self) -> dict[str, object]:
        """Return the Settings readiness projection bound to one Active read.

        The identity and the counts/state/gaps are derived from the same
        immutable Active revision object held in memory for this call, so a
        concurrent activation that lands between two repository reads can never
        produce a mixed snapshot whose revision identity describes one revision
        while the counts describe another. The revision identity itself stays
        out of the rules-inventory contract (Task 41.1) and is only published
        through this narrow Settings projection.
        """

        try:
            active = self._managed.active()
        except Exception:
            return {
                "available": False,
                "reason": "unavailable",
                "active": None,
                "state": "UNAVAILABLE",
                "gaps": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            }
        if active is None:
            return {
                "available": False,
                "reason": "no_active",
                "active": None,
                "state": "NO_ACTIVE",
                "gaps": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            }
        document = self._rules_workspace_from_active(active, include_sections=False)
        if not document.get("available"):
            reason = document.get("reason")
            readiness = document.get("readiness")
            readiness = readiness if isinstance(readiness, dict) else {}
            return {
                "available": False,
                "reason": reason if reason in {"no_active", "malformed"} else "unavailable",
                "active": None,
                "state": readiness.get("state", "UNAVAILABLE"),
                "gaps": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            }
        document_active = document.get("active")
        document_active = document_active if isinstance(document_active, dict) else {}
        readiness = document.get("readiness")
        readiness = readiness if isinstance(readiness, dict) else {}
        overview = document.get("overview")
        overview = overview if isinstance(overview, dict) else {}
        identity = document_active.get("identity")
        return {
            "available": True,
            "reason": None,
            "active": identity if isinstance(identity, dict) else None,
            "state": readiness.get("state", "UNAVAILABLE"),
            "gaps": list(readiness.get("gaps") or []),
            "counts": dict(overview.get("counts") or {}),
            "enabledCounts": dict(overview.get("enabledCounts") or {}),
        }

    def _rules_unavailable(
        self,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
    ) -> dict[str, object]:
        return {
            "available": False,
            "reason": "unavailable",
            "active": None,
            "readiness": {"state": "UNAVAILABLE", "gaps": []},
            "overview": {
                "relationship": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            },
            "sections": {key: [] for key in self._RULE_FAMILIES},
            "actions": self._rules_actions(available=False, reason="unavailable"),
            "filters": {"family": family, "query": query, "enabled": enabled},
        }

    def _rules_no_active(
        self,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
    ) -> dict[str, object]:
        return {
            **self._rules_unavailable(family=family, query=query, enabled=enabled),
            "reason": "no_active",
            "actions": self._rules_actions(available=False, reason="no_active"),
            "readiness": {"state": "NO_ACTIVE", "gaps": []},
        }

    def _rules_workspace_from_active(
        self,
        active: ManagedConfigurationRevision,
        *,
        family: str | None = None,
        query: str = "",
        enabled: bool | None = None,
        include_sections: bool = True,
        limit: int | None = None,
        after: str | None = None,
        exact_id: str | None = None,
    ) -> dict[str, object]:
        """Derive the workspace read model from one in-memory Active revision.

        ``active`` is the single repository read the caller already performed.
        Every projection below — identity, counts, gaps, sections — is derived
        from this one immutable object, so two repository reads can never mix
        one revision's identity with another's counts.
        """

        unavailable: dict[str, object] = {
            "available": False,
            "reason": "unavailable",
            "active": None,
            "readiness": {"state": "UNAVAILABLE", "gaps": []},
            "overview": {
                "relationship": [],
                "counts": {key: 0 for key in self._RULE_FAMILIES},
                "enabledCounts": {key: 0 for key in self._RULE_FAMILIES},
            },
            "sections": {key: [] for key in self._RULE_FAMILIES},
            "actions": self._rules_actions(available=False, reason="unavailable"),
            "filters": {"family": family, "query": query, "enabled": enabled},
        }
        try:
            self._managed.verify_integrity(active)
            raw = {
                name: canonical_objects(active.document, section)
                for name, section in self._RULE_FAMILIES.items()
            }
            references = self._rules_reference_counts(active.document)
        except RuntimeSnapshotUnavailable:
            return unavailable
        except Exception:
            return {
                **unavailable,
                "reason": "malformed",
                "actions": self._rules_actions(available=False, reason="malformed"),
                "readiness": {"state": "MALFORMED", "gaps": []},
            }

        needle = query.strip().casefold()
        sections: dict[str, list[dict[str, object]]] = {}
        counts: dict[str, int] = {}
        enabled_counts: dict[str, int] = {}
        # Readiness gaps are bounded to one entry per rule family so the Web
        # contract never receives more gaps than families; the bounded message
        # and next action explain the durable state without unbounded text.
        gap_text: dict[str, list[str]] = {}
        gap_actions: dict[str, str] = {}
        for family_name, values in raw.items():
            ordered = sorted(values, key=lambda value: str(value.get("id", "")))
            family_limit = self._RULES_INVENTORY_LIMITS[family_name]
            if len(ordered) > family_limit:
                return {
                    **unavailable,
                    "reason": "malformed",
                    "actions": self._rules_actions(available=False, reason="malformed"),
                    "readiness": {"state": "MALFORMED", "gaps": []},
                }
            counts[family_name] = len(ordered)
            enabled_counts[family_name] = sum(
                1 for value in ordered if value.get("enabled", True) is not False
            )
            if not ordered:
                gap_text.setdefault(family_name, []).append(
                    f"No Active {family_name} are configured."
                )
                gap_actions[family_name] = (
                    f"Add {family_name} before the recognition-to-policy chain can be used."
                )
            projected: list[dict[str, object]] = []
            for value in ordered:
                object_id = str(value["id"])
                name = self._rules_text(value.get("name") or object_id, 160)
                description = self._rules_text(value.get("description"), 320)
                summary = self._rules_summary(family_name, value)
                is_enabled = value.get("enabled", True) is not False
                if family is not None and family_name != family:
                    continue
                if enabled is not None and is_enabled is not enabled:
                    continue
                if needle and not any(
                    needle in candidate.casefold()
                    for candidate in (object_id, name, description, summary)
                ):
                    continue
                item: dict[str, object] = {
                    "id": object_id,
                    "name": name,
                    "description": description,
                    "enabled": is_enabled,
                    "summary": summary,
                    "references": {
                        "incoming": references.get((family_name, object_id), 0),
                        "impact": (
                            "referenced"
                            if references.get((family_name, object_id), 0)
                            else "unreferenced"
                        ),
                    },
                }
                projected.append(item)
            sections[family_name] = projected

        has_more = False
        next_after: str | None = None
        if family is not None and exact_id is not None:
            selected = [item for item in sections[family] if item["id"] == exact_id]
            sections = {name: (selected if name == family else []) for name in self._RULE_FAMILIES}
        elif family is not None and limit is not None:
            target = sections[family]
            remaining = (
                target if after is None else [item for item in target if str(item["id"]) > after]
            )
            page = remaining[:limit]
            has_more = len(remaining) > len(page)
            next_after = str(page[-1]["id"]) if has_more and page else None
            sections = {name: (page if name == family else []) for name in self._RULE_FAMILIES}

        configurations = raw["recognitionConfigurations"]
        if configurations and not any(
            item.get("enabled", True)
            and any(group.get("enabled", True) for group in item["matches"])
            for item in configurations
        ):
            gap_text["recognitionConfigurations"] = ["No enabled recognition match groups."]
            gap_actions["recognitionConfigurations"] = "Check the recognition configurations."

        gaps = [
            {
                "family": family_name,
                "message": self._rules_text(" ".join(messages), 320),
                "nextAction": self._rules_text(gap_actions[family_name], 320),
            }
            for family_name, messages in gap_text.items()
        ]

        return {
            "available": True,
            "reason": None,
            "active": {
                "status": "ACTIVE",
                "version": active.version,
                "sequence": active.revision_sequence or active.version,
                # The exact revision identity stays inside this internal
                # projection only. The public rules inventory keeps its Task
                # 41.1 contract (no revisionId on the wire); the narrow
                # Settings readiness projection publishes it via
                # ``active_rule_readiness`` so identity and counts always
                # describe the same in-memory Active object.
                "identity": {
                    "status": "ACTIVE",
                    "revisionId": active.revision_id,
                    "version": active.version,
                    "sequence": active.revision_sequence or active.version,
                },
            },
            "readiness": {
                "state": "READY" if not gaps else "PARTIAL" if any(counts.values()) else "EMPTY",
                "gaps": gaps,
            },
            "overview": {
                "relationship": [
                    "RecognitionConfiguration",
                    "MetadataPolicy",
                    "NamingPolicy",
                    "ClassificationPolicy",
                    "OrganizePolicy",
                ],
                "counts": counts,
                "enabledCounts": enabled_counts,
            },
            "sections": sections if include_sections else {key: [] for key in self._RULE_FAMILIES},
            "actions": self._rules_actions(available=True),
            "filters": {"family": family, "query": query, "enabled": enabled},
            **(
                {"hasMore": has_more, "nextAfter": next_after}
                if family is not None and limit is not None
                else {}
            ),
        }
