"""Object-scoped rules testing and the separate complete-flow check (Slice 44 RO-4).

This module owns the one shared application boundary RO-4 promises: an operator
explicitly tests the *exact unsaved object* in an Add/copy/Edit form using only
that object's necessary inputs, and separately runs complete-flow analysis from
Rules Overview.

Two deliberately different authorities live here:

* :meth:`RulesObjectAnalysisService.analyze` explains exactly one submitted
  object of one family from one exact captured configuration context.  It reuses
  the production Parser, condition engine, Naming and Classification semantics and
  never loads a whole managed runtime, resolves an unrelated family or touches a
  Provider or media Storage.  A valid local result is *not* publication,
  runtime-eligibility or execution authority.
* :meth:`RulesObjectAnalysisService.complete_flow` is the separately labelled
  complete-flow entry.  It reuses the existing complete Python chain (recognition
  competition, policy resolution, Metadata, Naming, Classification, OrganizePlan)
  and reports truthful missing-stage blockers.  Its offline identity is explicitly
  synthetic and performs no Provider call; live Metadata stays separately explicit.

Neither path admits executable work, changes Active, mutates Storage or replays a
previous request.  Every result is bound to the submitted purpose/object/candidate/
sample/context so a later relevant edit or Active change makes it visibly stale.
"""

from __future__ import annotations

import copy
import os
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import PurePosixPath

from mediaflow.application.classification import (
    ClassificationPolicyRegistry,
    ClassificationPreviewService,
)
from mediaflow.application.configuration_objects import ConfigurationObjectService
from mediaflow.application.configuration_values import (
    canonical_objects,
)
from mediaflow.application.media_parser import MediaParserService
from mediaflow.application.metadata import (
    CandidateMatcher,
    MetadataIdentificationService,
    MetadataPolicyRegistry,
)
from mediaflow.application.naming import NamingPolicyRegistry, NamingPreviewService
from mediaflow.application.rules_workspace_commands import (
    RULE_FAMILIES,
    RulesWorkspaceCommandService,
    rules_family_section,
)
from mediaflow.application.strategy_test import (
    StrategyConfigurationError,
    StrategyTestResult,
    strategy_runner_from_configuration,
)
from mediaflow.domain.catalog_number import filename_catalog_numbers, normalize_catalog_number
from mediaflow.domain.classification import (
    ClassificationError,
    ClassificationStatus,
)
from mediaflow.domain.configuration_management import (
    ManagedConfigurationRevision,
    RulesWorkspaceSaveError,
)
from mediaflow.domain.library import ResourceLibrary
from mediaflow.domain.metadata import (
    MediaIdentity,
    MediaQueryType,
    MediaType,
    MetadataError,
    MetadataErrorCode,
    MetadataIdentificationStatus,
    MetadataPolicy,
    RetryPolicy,
)
from mediaflow.domain.naming import NamingError
from mediaflow.domain.organizer import OrganizePolicy
from mediaflow.domain.parser import FileContext
from mediaflow.domain.recognition import (
    PolicyResolutionError,
    RecognitionResult,
    RecognitionStatus,
    RecognitionType,
)
from mediaflow.infrastructure.metadata_provider_bootstrap import (
    MetadataProviderBootstrapError,
    metadata_provider_secret_env_fields,
)
from mediaflow.infrastructure.runtime_configuration import RuntimeConfiguration

MAX_ANALYSIS_TEXT = 240
MAX_ANALYSIS_ITEMS = 32
MAX_ASSOCIATED_RULES = 64

# The documented local conclusions.  "not_applicable" is a normal outcome, not a
# technical failure, and runtime eligibility is deliberately a separate fact.
ANALYSIS_OUTCOMES = (
    "valid",
    "matched",
    "not_matched",
    "not_applicable",
    "invalid_input",
    "failed",
)

SAMPLE_FIELDS = frozenset(
    {
        "path",
        "title",
        "originalTitle",
        "mediaType",
        "recognitionType",
        "provider",
        "providerId",
        "year",
        "season",
        "episode",
        "episodes",
        "episodeTitle",
        "resolution",
        "source",
        "videoCodec",
        "audio",
        "hdr",
        "version",
        "releaseGroup",
        "extension",
        "genres",
        "countries",
        "languages",
        "keywords",
        "overview",
    }
)

RULE_SAMPLE_FIELDS = frozenset(
    {
        "path",
        "resourceLibraryId",
        "title",
        "year",
        "season",
        "episode",
        "extension",
        "resolution",
        "source",
        "videoCodec",
        "audio",
        "hdr",
        "version",
        "releaseGroup",
    }
)


@dataclass(frozen=True)
class AnalysisResult:
    """One bounded, secret-free object-analysis result bound to its own inputs."""

    family: str
    object_id: str | None
    outcome: str
    conclusion: str
    result: dict[str, object] = field(default_factory=dict)
    message: str | None = None
    next_action: str | None = None
    failure_category: str | None = None
    applicability: str = "applicable"
    runtime_eligibility: str = "separate"
    readiness: str | None = None
    provider_calls: int = 0
    storage_reads: int = 0
    local_only: bool = True
    identity_status: str | None = None
    synthetic_identity: bool = False
    blockers: tuple[dict[str, object], ...] = ()

    def __post_init__(self) -> None:
        if self.family not in (*RULE_FAMILIES, "recognitionConfigurations"):
            raise ValueError("analysis family is unsupported")
        if self.outcome not in ANALYSIS_OUTCOMES:
            raise ValueError("analysis outcome is unsupported")

    def document(self) -> dict[str, object]:
        return {
            "family": self.family,
            "objectId": self.object_id,
            "outcome": self.outcome,
            "conclusion": self.conclusion,
            "applicability": self.applicability,
            "runtimeEligibility": self.runtime_eligibility,
            "readiness": self.readiness,
            "result": copy.deepcopy(self.result),
            "message": self.message,
            "nextAction": self.next_action,
            "failureCategory": self.failure_category,
            "sideEffects": "none",
            "retrySafe": True,
            "providerCalls": self.provider_calls,
            "storageReads": self.storage_reads,
            "candidateState": "check_only",
            "localOnly": self.local_only,
            "identityStatus": self.identity_status,
            "syntheticIdentity": self.synthetic_identity,
            "blockers": copy.deepcopy(list(self.blockers)),
        }


def _bounded(value: object, maximum: int = MAX_ANALYSIS_TEXT) -> str | None:
    if value is None:
        return None
    text = str(value)
    return text[:maximum]


def _metadata_error_category(code: MetadataErrorCode) -> str:
    if code is MetadataErrorCode.BILLING_REQUIRED:
        return "provider_billing_required"
    if code in {
        MetadataErrorCode.AUTHENTICATION_FAILED,
        MetadataErrorCode.PERMISSION_DENIED,
        MetadataErrorCode.INVALID_REQUEST,
    }:
        return "provider_authentication"
    if code is MetadataErrorCode.TIMEOUT:
        return "provider_timeout"
    if code is MetadataErrorCode.RATE_LIMITED:
        return "provider_rate_limited"
    if code is MetadataErrorCode.MALFORMED_RESPONSE:
        return "provider_malformed_response"
    if code in {
        MetadataErrorCode.CONNECTION_FAILED,
        MetadataErrorCode.PROVIDER_UNAVAILABLE,
    }:
        return "provider_unavailable"
    return "provider_error"


def _metadata_error_conclusion(code: MetadataErrorCode) -> str:
    if code is MetadataErrorCode.BILLING_REQUIRED:
        return "Provider 账户余额不足"
    if code in {
        MetadataErrorCode.AUTHENTICATION_FAILED,
        MetadataErrorCode.PERMISSION_DENIED,
        MetadataErrorCode.INVALID_REQUEST,
    }:
        return "连通性测试失败:Provider 鉴权或请求被拒绝"
    if code is MetadataErrorCode.TIMEOUT:
        return "连通性测试失败:Provider 请求超时"
    if code is MetadataErrorCode.RATE_LIMITED:
        return "连通性测试失败:Provider 正在限流"
    if code is MetadataErrorCode.CONNECTION_FAILED:
        return "连通性测试失败:无法连接 Provider"
    return "连通性测试失败:Provider 返回技术错误"


def _metadata_error_next_action(code: MetadataErrorCode) -> str:
    if code is MetadataErrorCode.BILLING_REQUIRED:
        return "补足 Provider 账户余额后重新测试"
    if code in {
        MetadataErrorCode.AUTHENTICATION_FAILED,
        MetadataErrorCode.PERMISSION_DENIED,
        MetadataErrorCode.INVALID_REQUEST,
    }:
        return "核对部署环境中的 Provider 凭据与权限,然后显式重新测试连通性"
    if code is MetadataErrorCode.TIMEOUT:
        return "检查网络与 Provider 超时设置,然后显式重新测试连通性"
    if code is MetadataErrorCode.RATE_LIMITED:
        return "等待限流窗口结束后显式重新测试连通性"
    return "检查 Provider 可用性与网络,然后显式重新测试连通性"


class RulesObjectAnalysisService:
    """Object-scoped analysis over one exact configuration context."""

    def __init__(
        self,
        commands: RulesWorkspaceCommandService,
        objects: ConfigurationObjectService,
    ) -> None:
        self._commands = commands
        self._objects = objects

    # ------------------------------------------------------------------
    # Family-specific local analysis
    # ------------------------------------------------------------------

    def analyze(
        self,
        family: str,
        *,
        revision_id: str,
        object_id: str | None,
        sample: Mapping[str, object] | None = None,
        live_metadata: bool = False,
        diagnostic: str | None = None,
    ) -> AnalysisResult:
        """Analyse exactly one submitted object of ``family`` from one exact revision.

        The revision is the immutable non-Active candidate staged for this
        analysis, so the submitted unsaved object is the authority and no other
        family's unsaved draft can enter the candidate.  Only the requested
        family's own necessary inputs are required.
        """

        if family not in RULE_FAMILIES:
            raise RulesWorkspaceSaveError(
                "rules_analysis_unsupported",
                f"{family!r} is not a rules-workspace object family",
                status=400,
                object_kind=family,
                stage="analyze",
                durable_state="active_unchanged",
                side_effects="none",
                next_action=f"choose one of {', '.join(RULE_FAMILIES)}",
            )
        revision = self._objects._managed.require(revision_id)
        section = rules_family_section(family)
        stored = self._submitted_object(revision, section, object_id)
        resolved_object_id = str(stored.get("id")) if stored is not None else None
        try:
            if family == "metadataPolicies":
                return self._analyze_metadata_policy(
                    revision,
                    stored,
                    resolved_object_id,
                    sample,
                    live_metadata=live_metadata,
                    diagnostic=diagnostic,
                )
            if family == "namingPolicies":
                return self._analyze_naming_policy(revision, stored, resolved_object_id, sample)
            if family == "classificationPolicies":
                return self._analyze_classification_policy(
                    revision, stored, resolved_object_id, sample
                )
            return self._analyze_organize_policy(revision, stored, resolved_object_id)
        except RulesWorkspaceSaveError:
            raise
        except (NamingError, ClassificationError, ValueError, LookupError) as error:
            return AnalysisResult(
                family,
                resolved_object_id,
                "invalid_input",
                "配置或样本无效",
                result={},
                message=_bounded(error, 384) or "invalid input",
                next_action=f"correct the reported {family} field or sample, then explicitly rerun",
                failure_category="invalid_input",
            )

    @staticmethod
    def _submitted_object(
        revision: ManagedConfigurationRevision, section: str, object_id: str | None
    ) -> dict[str, object] | None:
        values = canonical_objects(revision.document, section)
        if object_id is None:
            # A create/copy candidate stages exactly one new object in the section;
            # the highest-ordered new row is the submitted candidate.
            return values[-1] if values else None
        for item in values:
            if str(item.get("id")) == object_id:
                return item
        raise RulesWorkspaceSaveError(
            "rules_object_missing",
            f"{section} object {object_id!r} is not present in the analysed candidate",
            status=404,
            object_kind=section,
            object_id=object_id,
            stage="analyze",
            durable_state="active_unchanged",
            side_effects="none",
            next_action="reopen the object from the current Active inventory and retry",
        )

    # -- MetadataPolicy -------------------------------------------------

    def _analyze_metadata_policy(
        self,
        revision: ManagedConfigurationRevision,
        stored: Mapping[str, object] | None,
        object_id: str | None,
        sample: Mapping[str, object] | None,
        *,
        live_metadata: bool,
        diagnostic: str | None = None,
    ) -> AnalysisResult:
        if stored is None:
            raise ValueError("MetadataPolicy candidate is missing")
        normalized = self._objects._normalize(
            self._objects._section_kind("metadataPolicies"), stored
        )
        policies = tuple(
            self._objects._metadata_policy_from_value(item)
            for item in canonical_objects(revision.document, "metadataPolicies")
        )
        registry = MetadataPolicyRegistry(policies)
        policy = registry.resolve(str(normalized["id"]))
        settings = self._objects._metadata_policy_document(policy)
        readiness = self._metadata_credential_readiness(str(policy.provider_id))
        document: dict[str, object] = {
            "policyId": policy.policy_id,
            "effectiveSettings": settings,
            "credentialReadiness": readiness,
            "mode": (
                diagnostic
                if diagnostic in {"connectivity", "query"}
                else "live"
                if live_metadata
                else "offline"
            ),
            "queryType": policy.query_type.value,
            "verified": False,
        }
        if diagnostic == "connectivity":
            return self._probe_metadata_connectivity(policy, object_id, document)
        if diagnostic == "query":
            if sample is None:
                raise ValueError("metadata query diagnostic requires a bounded sample")
            return self._run_live_metadata(revision, policy, stored, object_id, sample, document)
        if not live_metadata:
            # Offline success proves local configuration only: it does not prove
            # credentials, connectivity or an identified movie/show.
            document["conclusion"] = "本地配置有效;未验证凭据、连通性或识别结果"
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "valid",
                "元数据策略本地配置有效(离线,未调用 Provider)",
                result=document,
                message=(
                    "离线检查只证明本地配置;凭据可用性是独立的就绪事实,且未识别任何影片或剧集"
                ),
                next_action=("如需真实识别,请显式启用实时测试;离线成功不构成 Provider 成功"),
            )
        return self._run_live_metadata(revision, policy, stored, object_id, sample, document)

    def _probe_metadata_connectivity(
        self,
        policy: MetadataPolicy,
        object_id: str | None,
        document: dict[str, object],
    ) -> AnalysisResult:
        """One bounded, explicit connectivity probe against the candidate Provider.

        The probe issues a single fresh search using the candidate policy's own
        language/region/timeout/retry constraints and a fixed harmless title. It
        distinguishes configuration, authentication, timeout, rate limiting and
        transport failure; a zero-result search is still a healthy connection.
        """

        document["diagnostic"] = "connectivity"
        document["mode"] = "connectivity"
        factory = self._objects._metadata_provider_registry_factory
        if factory is None:
            document["failureCategory"] = "provider_not_configured"
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                "连通性测试失败:未配置 Provider",
                result=document,
                message="本服务未配置可构造的 Metadata Provider",
                next_action="配置被引用的 Provider,然后显式重新测试连通性",
                failure_category="provider_not_configured",
                provider_calls=0,
            )
        try:
            registry = factory((str(policy.provider_id),))
            provider = registry.resolve(str(policy.provider_id))
        except MetadataProviderBootstrapError as error:
            document["failureCategory"] = error.category
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                "连通性测试失败:Provider 配置或凭据不可用",
                result=document,
                message=_bounded(error.message, 384),
                next_action=_bounded(error.next_action, 384),
                failure_category=error.category,
                provider_calls=0,
            )
        except Exception as error:
            document["failureCategory"] = "provider_unavailable"
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                "连通性测试失败:Provider 不可用",
                result=document,
                message=_bounded(f"{type(error).__name__}", 384),
                next_action="检查被引用 Provider 的部署配置与凭据,然后显式重新测试连通性",
                failure_category="provider_unavailable",
                provider_calls=0,
            )
        probe = MediaParserService().parse(
            FileContext(
                "offline-preview",
                "offline-preview",
                "MediaFlow.Connectivity.Probe",
                "MediaFlow.Connectivity.Probe",
                (),
                "mkv",
                "",
            )
        )
        # The probe is one bounded, fresh request: exactly one search page and
        # no automatic retry. The candidate's timeout/language/region remain in
        # effect, while its broader query fan-out is not part of a connectivity
        # check and must not be reported as one request.
        probe_policy = replace(
            policy,
            max_search_pages=1,
            max_provider_requests=1,
            retry_policy=RetryPolicy(0),
        )
        catalog_probe = getattr(
            getattr(provider, "capabilities", None), "exact_movie_catalog", False
        )
        connection_probe = getattr(provider, "probe_connection", None)
        if catalog_probe and connection_probe is None:
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "not_applicable",
                "此元数据服务没有单独的连通性探测",
                result=document,
                applicability="not_applicable",
                next_action="输入一个完整番号，在「查询指定媒体」验证站点",
            )
        document["probeLimits"] = {
            "searchPages": 0 if catalog_probe else 1,
            "providerRequests": 1,
            "retryCount": 0,
        }
        try:
            # One fresh request: a cached answer would prove nothing about the
            # live connection the operator just asked to test. A TV-only
            # policy probes its actual search endpoint; the other query types
            # use the movie search the connectivity check needs.
            if catalog_probe:
                connection_probe(probe_policy)
            elif policy.query_type is MediaQueryType.TV:
                provider.search_tv(probe, probe_policy, force_refresh=True)
            else:
                provider.search_movie(probe, probe_policy, force_refresh=True)
        except MetadataError as error:
            category = _metadata_error_category(error.code)
            document["failureCategory"] = category
            document["errorCode"] = error.code.value
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                _metadata_error_conclusion(error.code),
                result=document,
                message=_bounded(error, 384),
                next_action=_metadata_error_next_action(error.code),
                failure_category=category,
                provider_calls=1,
            )
        except Exception as error:
            document["failureCategory"] = "provider_error"
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                "连通性测试失败:Provider 返回技术错误",
                result=document,
                message=_bounded(f"{type(error).__name__}", 384),
                next_action="检查 Provider 可用性与凭据,然后显式重新测试连通性",
                failure_category="provider_error",
                provider_calls=1,
            )
        document["verified"] = True
        return AnalysisResult(
            "metadataPolicies",
            object_id,
            "valid",
            "连通性测试通过:Provider 已返回有界响应",
            result=document,
            message=(
                "凭据验证通过，未查询番号或扣费"
                if catalog_probe
                else "本次探测按候选 Provider、语言、区域与超时发起一次新请求，不重试"
            ),
            next_action=(
                "输入番号做实时测试"
                if catalog_probe
                else "查询指定媒体以验证真实识别结果;连通成功不代表标题一定可匹配"
            ),
            provider_calls=1,
        )

    def _metadata_credential_readiness(self, provider_id: str) -> dict[str, object]:
        return {
            "providerId": provider_id,
            "fields": [
                {
                    "field": field_name,
                    "state": "SET" if os.environ.get(field_name) else "UNSET",
                }
                for field_name in metadata_provider_secret_env_fields(provider_id)
            ],
        }

    def _run_live_metadata(
        self,
        revision: ManagedConfigurationRevision,
        policy: MetadataPolicy,
        stored: Mapping[str, object],
        object_id: str | None,
        sample: Mapping[str, object] | None,
        document: dict[str, object],
    ) -> AnalysisResult:
        """Explicit live test using this candidate policy directly.

        It uses the existing Provider ports with bounded query/path input and does
        not require rule recognition or a type binding.
        """

        if sample is None:
            raise ValueError("live metadata test requires a bounded sample")
        query = sample.get("title") or sample.get("path")
        if not isinstance(query, str) or not query.strip() or len(query) > 512:
            raise ValueError("live metadata test requires a bounded title or path sample")
        sample_year = sample.get("year")
        if sample_year is not None and (
            isinstance(sample_year, bool)
            or not isinstance(sample_year, int)
            or not 1888 <= sample_year <= 2100
        ):
            raise ValueError("live metadata sample year must be an integer from 1888 to 2100")
        factory = self._objects._metadata_provider_registry_factory
        if factory is None:
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                "实时元数据测试未配置 Provider",
                result=document,
                message="本服务未配置可构造的 Metadata Provider",
                next_action="配置被引用的 Provider,然后显式重新运行实时测试",
                failure_category="provider_not_configured",
                provider_calls=0,
            )
        try:
            registry = factory((str(policy.provider_id),))
        except MetadataProviderBootstrapError as error:
            document["failureCategory"] = error.category
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                "实时元数据测试失败:Provider 不可用",
                result=document,
                message=_bounded(error.message, 384),
                next_action=_bounded(error.next_action, 384),
                failure_category=error.category,
                provider_calls=0,
            )
        except Exception as error:
            # Any other construction failure (missing credential, unavailable
            # adapter, …) is reported as an actionable live-test failure rather
            # than surfacing as an opaque server error.
            document["failureCategory"] = "provider_unavailable"
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                "实时元数据测试失败:Provider 不可用",
                result=document,
                message=_bounded(f"{type(error).__name__}", 384),
                next_action="检查被引用 Provider 的部署配置与凭据,然后显式重新运行实时测试",
                failure_category="provider_unavailable",
                provider_calls=0,
            )
        if policy.query_type is MediaQueryType.NONE:
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "not_applicable",
                "该策略未启用查询,实时测试不适用",
                result=document,
                applicability="not_applicable",
                message="mediaQueryType=none 的策略不会向 Provider 发起查询",
                next_action="如需实时识别,请把查询类型改为 movie、tv 或 auto",
            )
        parsed = MediaParserService().parse(
            FileContext(
                "offline-preview",
                "offline-preview",
                query,
                query,
                (),
                "mkv",
                "",
            )
        )
        recognition_type = RecognitionType("metadata-live-test", "Metadata live test", enabled=True)
        recognition = RecognitionResult(
            recognition_type, "metadata-live-test", 1.0, RecognitionStatus.MATCHED
        )
        provider_calls = 1
        try:
            identify_kwargs = {} if sample_year is None else {"search_year": sample_year}
            provider = registry.resolve(policy.provider_id)
            if getattr(getattr(provider, "capabilities", None), "exact_movie_catalog", False):
                if sample.get("title"):
                    number = normalize_catalog_number(query)
                else:
                    filename = PurePosixPath(query.replace("\\", "/"))
                    numbers = filename_catalog_numbers(filename.name, filename.suffix)
                    number = numbers[0] if len(numbers) == 1 else None
                parsed = replace(parsed, title_candidate=number or "")
                identify_kwargs = {"search_year": sample_year, "force_refresh": True}
                provider_calls = int(
                    number is not None
                    and provider.accepts_catalog_number(number)
                    and policy.allows_media_type(MediaType.MOVIE)
                )
            result = MetadataIdentificationService(registry, CandidateMatcher()).identify(
                recognition, parsed, policy, **identify_kwargs
            )
        except Exception as error:  # Provider/transport failure stays bounded
            document["failureCategory"] = "provider_error"
            return AnalysisResult(
                "metadataPolicies",
                object_id,
                "failed",
                "实时元数据测试技术失败",
                result=document,
                message=_bounded(f"{type(error).__name__}", 384),
                next_action="检查 Provider 可用性与凭据,然后显式重新运行实时测试",
                failure_category="provider_error",
                provider_calls=provider_calls,
            )
        identity = result.identity
        document["status"] = result.status.value
        document["query"] = _bounded(result.query, 512)
        document["submittedQuery"] = {
            "title": _bounded(query.strip(), 512),
            "year": sample_year,
        }
        document["identity"] = (
            {
                "provider": _bounded(identity.provider, 96),
                "providerId": _bounded(identity.provider_id, 128),
                **({"sourceCatalog": identity.source_catalog} if identity.source_catalog else {}),
                "mediaType": identity.media_type.value,
                "title": _bounded(identity.title, 512),
                "year": identity.canonical_year,
            }
            if identity
            else None
        )
        candidates: list[dict[str, object]] = []
        if result.match is not None:
            for scored in result.match.candidate_scores[:5]:
                candidate = scored.candidate
                candidates.append(
                    {
                        "providerId": _bounded(candidate.provider_id, 128),
                        "mediaType": candidate.media_type.value,
                        "title": _bounded(candidate.title, 512),
                        "year": candidate.canonical_year,
                        "score": round(scored.total_score, 2),
                        "exactTitle": scored.exact_title,
                        "exactYear": scored.exact_year,
                    }
                )
            document["candidateCount"] = len(result.match.candidate_scores)
            document["candidates"] = candidates
            document["reasons"] = [_bounded(reason, 240) for reason in result.match.reasons[:8]]
        document["verified"] = identity is not None
        pending = (
            result.error is not None and result.error.code is MetadataErrorCode.CATALOG_PENDING
        )
        if document.get("mode") == "query":
            document["diagnostic"] = "query"
        failed = result.status is MetadataIdentificationStatus.PROVIDER_ERROR
        status = result.status.value
        conclusion = {
            "matched": "查询找到并确认了媒体身份",
            "need_confirm": "查询找到候选,但需要人工确认",
            "ambiguous": "查询找到多个相近候选,无法唯一确认",
            "not_found": "查询没有找到匹配的媒体",
            "metadata_mismatch": "查询找到条目,但媒体信息与输入不一致",
            "provider_error": "查询遇到 Provider 技术失败",
        }.get(status, f"查询完成:{status}")
        if document.get("mode") == "query" and status in {"need_confirm", "ambiguous"}:
            conclusion = f"{conclusion};请核对候选后再决定是否采用"
        if pending:
            conclusion = "LibreDMM 仍在处理该番号"
        return AnalysisResult(
            "metadataPolicies",
            object_id,
            "failed"
            if failed
            else "not_matched"
            if status in {"not_found", "metadata_mismatch"}
            else "valid",
            conclusion,
            result=document,
            message=(
                "尚未得到结果，未补查其他片库"
                if pending
                else _bounded(getattr(result.error, "code", "provider_error"), 128)
                if failed
                else "实时测试直接使用本策略的 Provider 端口;它不需要规则识别或类型绑定"
            ),
            next_action=(
                "稍后重新查询这个番号"
                if pending
                else "检查 Provider 凭据/连通性,然后显式重新运行实时测试"
                if failed
                else "核对识别身份;实时结果不改变任何 Active 配置"
            ),
            failure_category="provider_error" if failed else None,
            provider_calls=provider_calls,
        )

    # -- NamingPolicy ---------------------------------------------------

    def _analyze_naming_policy(
        self,
        revision: ManagedConfigurationRevision,
        stored: Mapping[str, object] | None,
        object_id: str | None,
        sample: Mapping[str, object] | None,
    ) -> AnalysisResult:
        if stored is None:
            raise ValueError("NamingPolicy candidate is missing")
        if sample is None:
            raise ValueError("NamingPolicy test requires a typed movie/TV sample")
        policies = tuple(
            self._objects._naming_policy(item)
            for item in canonical_objects(revision.document, "namingPolicies")
        )
        policy_id = str(stored.get("id"))
        normalized_input, context = self._objects._naming_context(sample)
        result = NamingPreviewService(NamingPolicyRegistry(policies)).preview(context, policy_id)
        missing = [
            warning.split(":", 1)[1]
            for warning in result.warnings
            if warning.startswith("missing_variable:")
        ]
        policy = next(item for item in policies if item.policy_id == policy_id)
        return AnalysisResult(
            "namingPolicies",
            object_id,
            "valid",
            "命名策略在提交样本上渲染成功",
            result={
                "appliedPolicyId": result.policy_id,
                "recognitionType": result.recognition_type_id,
                "mediaType": result.media_type.value if result.media_type else None,
                "directory": "/".join(result.directory_segments),
                "filename": _bounded(result.filename, 512),
                "renderedVariables": {
                    key: _bounded(value, 512)
                    for key, value in result.rendered_variables
                    if key != "episode_numbers"
                },
                "sanitizationChanges": [
                    _bounded(item) for item in result.sanitization_changes[:MAX_ANALYSIS_ITEMS]
                ],
                "missingVariableStrategy": policy.missing_variable_strategy.value,
                "missingVariableDecisions": [
                    {"variable": name, "decision": policy.missing_variable_strategy.value}
                    for name in missing[:MAX_ANALYSIS_ITEMS]
                ],
                "warnings": [_bounded(item, 384) for item in result.warnings[:MAX_ANALYSIS_ITEMS]],
                "inputMode": normalized_input.get("mode"),
            },
            message=(
                "缺少的变量已按配置的缺失变量策略处理"
                if missing
                else "所有被模板消费的变量都有提交值"
            ),
            next_action=(
                "补齐样本字段或调整缺失变量策略,然后显式重新运行"
                if missing
                else "如需确认完整目标路径,请使用完整流程检查"
            ),
        )

    # -- ClassificationPolicy -------------------------------------------

    def _analyze_classification_policy(
        self,
        revision: ManagedConfigurationRevision,
        stored: Mapping[str, object] | None,
        object_id: str | None,
        sample: Mapping[str, object] | None,
    ) -> AnalysisResult:
        if stored is None:
            raise ValueError("ClassificationPolicy candidate is missing")
        if sample is None:
            raise ValueError("ClassificationPolicy test requires a typed identity sample")
        policies = tuple(
            self._objects._classification_policy(item)
            for item in canonical_objects(revision.document, "classificationPolicies")
        )
        policy_id = str(stored.get("id"))
        _, context = self._objects._classification_context(sample)
        result = ClassificationPreviewService(ClassificationPolicyRegistry(policies)).preview(
            context, policy_id
        )
        document: dict[str, object] = {
            "appliedPolicyId": result.policy_id,
            "recognitionType": result.recognition_type_id,
            "status": result.status.value,
            "matchedRuleId": result.matched_rule_id,
            "matchedRuleName": _bounded(result.matched_rule_name, 240),
            "relativePath": _bounded(result.relative_path, 1024) or None,
            "matchEvidence": [_bounded(item, 384) for item in result.evidence[:MAX_ANALYSIS_ITEMS]],
            "warnings": [_bounded(item, 384) for item in result.warnings[:MAX_ANALYSIS_ITEMS]],
            "evaluatedRules": len(stored.get("rules") or []),
        }
        if result.status is ClassificationStatus.UNCLASSIFIED:
            return AnalysisResult(
                "classificationPolicies",
                object_id,
                "not_matched",
                "没有任何已启用分类规则匹配提交样本",
                result=document,
                message="未匹配是正常结果;它不表示配置损坏",
                next_action="调整规则条件或样本,然后显式重新运行",
            )
        return AnalysisResult(
            "classificationPolicies",
            object_id,
            "matched",
            "匹配分类规则",
            result=document,
            next_action="如需确认命名与完整目标路径,请使用完整流程检查",
        )

    # -- OrganizePolicy -------------------------------------------------

    def _analyze_organize_policy(
        self,
        revision: ManagedConfigurationRevision,
        stored: Mapping[str, object] | None,
        object_id: str | None,
    ) -> AnalysisResult:
        if stored is None:
            raise ValueError("OrganizePolicy candidate is missing")
        policy: OrganizePolicy = self._objects._organize_policy(stored)
        required = self._objects._required_storage_capabilities(policy)
        warnings = self._objects._organize_policy_warnings(policy)
        return AnalysisResult(
            "organizePolicies",
            object_id,
            "valid",
            "整理策略定义有效",
            result={
                "policyId": policy.policy_id,
                "operation": policy.operation.value,
                "conflictStrategy": policy.conflict_strategy.value,
                "overwriteAuthorized": policy.conflict_strategy.value == "overwrite",
                "deleteAuthorized": (
                    policy.conflict_strategy.value == "overwrite"
                    or policy.source_directory_cleanup.mode.value != "none"
                ),
                "attachments": self._objects._attachment_document(policy),
                "duplicateDetection": self._objects._hash_document(policy),
                "rollback": self._objects._rollback_document(policy),
                "sourceDirectoryCleanup": self._objects._cleanup_document(policy),
                "requiredStorageCapabilities": required,
                "fallback": "none; unsupported capability is a failure",
                "warnings": [_bounded(item, 384) for item in warnings[:MAX_ANALYSIS_ITEMS]],
                # Physical readiness is deliberately unchecked here: only the
                # complete-flow check can observe a real source/destination.
                "physicalReadiness": "未检查",
                "executionReadiness": "未检查",
                "sourceCapability": "未检查",
                "destinationCapability": "未检查",
            },
            message=("本检查只解释预期效果与所需能力;实际源/目标能力、冲突与执行就绪为「未检查」"),
            next_action=("如需真实能力与冲突结论,请使用完整流程检查;本结论不授予执行权限"),
        )

    # ------------------------------------------------------------------
    # Separately labelled complete-flow analysis
    # ------------------------------------------------------------------

    def complete_flow(
        self,
        *,
        revision_id: str,
        resource_library_id: str,
        synthetic_path: str,
        live_metadata: bool = False,
        synthetic_identity: Mapping[str, object] | None = None,
    ) -> AnalysisResult:
        """Run the complete Python chain and report truthful missing-stage blockers."""

        revision = self._objects._managed.require(revision_id)
        try:
            runtime = self._objects._load_runtime_for_analysis(revision)
        except PolicyResolutionError as error:
            # A missing/duplicate/disabled binding is a truthful *binding* blocker,
            # not an opaque whole-graph failure.
            return self._complete_flow_blocker(
                "binding",
                "完整流程缺少可用的识别配置",
                _bounded(str(error), 384),
                "检查识别配置的策略和目标媒体库，然后重新运行",
            )
        except Exception as error:
            return self._complete_flow_blocker(
                "graph",
                "配置图无法加载,完整流程不可用",
                _bounded(f"{type(error).__name__}", 384),
                "修正报告的整体配置错误,然后显式重新运行完整流程检查",
            )
        library = next(
            (
                item
                for item in runtime.resource_libraries
                if item.library_id == resource_library_id and item.enabled
            ),
            None,
        )
        if library is None:
            return self._complete_flow_blocker(
                "source",
                "所选 ResourceLibrary 未知或已停用",
                f"ResourceLibrary {resource_library_id!r} 不可用于完整流程检查",
                "选择一个已启用的 ResourceLibrary,然后显式重新运行",
            )
        identity = self._synthetic_identity(synthetic_identity)
        providers = None
        if live_metadata:
            factory = self._objects._metadata_provider_registry_factory
            if factory is None:
                return self._complete_flow_blocker(
                    "metadata",
                    "实时元数据测试未配置 Provider",
                    "本服务未配置可构造的 Metadata Provider",
                    "配置被引用的 Provider,然后显式重新运行",
                )
            provider_id = self._effective_provider_id(runtime, synthetic_path, library)
            if provider_id is None:
                return self._complete_flow_blocker(
                    "metadata",
                    "无法解析有效的 MetadataPolicy/Provider",
                    "完整流程在识别或策略解析阶段缺少有效引用",
                    "修正识别配置的策略引用，然后重新运行",
                )
            try:
                providers = factory((provider_id,))
            except MetadataProviderBootstrapError as error:
                return self._complete_flow_blocker(
                    "metadata", "实时 Provider 不可用", error.message, error.next_action
                )
            except Exception as error:
                return self._complete_flow_blocker(
                    "metadata",
                    "实时 Provider 不可用",
                    _bounded(f"{type(error).__name__}", 384),
                    "检查被引用 Provider 的部署配置与凭据,然后显式重新运行",
                )
        runner = strategy_runner_from_configuration(runtime.strategy, providers)
        try:
            strategy = runner.run_path(
                synthetic_path,
                live_metadata=providers is not None,
                show_naming=True,
                show_classification=True,
                show_plan=True,
                media_libraries=runtime.media_libraries,
                resource_library_id=library.library_id,
                storage_id=library.storage_id,
                synthetic_identity=identity,
            )
        except (StrategyConfigurationError, PolicyResolutionError) as error:
            return self._complete_flow_blocker(
                "binding",
                "完整流程缺少可解析的下游策略绑定",
                _bounded(str(error), 384),
                "补齐识别配置的策略引用，然后重新运行完整流程检查",
            )
        except Exception as error:
            return self._complete_flow_blocker(
                "graph",
                "完整流程执行失败",
                _bounded(f"{type(error).__name__}", 384),
                "修正报告的配置或引用,然后显式重新运行完整流程检查",
            )
        blockers = self._complete_flow_blockers(strategy, live_metadata=providers is not None)
        document = self._objects._strategy_result_document(
            strategy, live_metadata=providers is not None
        )
        document["missingStages"] = [item["stage"] for item in blockers]
        naming = strategy.naming
        document["naming"] = (
            {
                "status": "complete",
                "directory": _bounded(naming.directory, 4096),
                "directorySegments": [
                    _bounded(item, 512) for item in naming.directory_segments[:16]
                ],
                "filename": _bounded(naming.filename, 4096),
                "warnings": [_bounded(item, 384) for item in naming.warnings[:8]],
            }
            if naming is not None
            else {
                "status": "failed" if strategy.naming_error else "missing",
                "message": _bounded(strategy.naming_error, 384),
            }
        )
        classification = strategy.classification
        document["classification"] = (
            {
                "status": classification.status.value,
                "mediaLibraryId": strategy.policy.media_library_id if strategy.policy else None,
                "relativePath": _bounded(classification.relative_path, 2048),
                "matchedRuleId": _bounded(classification.matched_rule_id, 128) or None,
                "category": _bounded(classification.category, 512) or None,
                "subcategory": _bounded(classification.subcategory, 512) or None,
                "warnings": [_bounded(item, 384) for item in classification.warnings[:8]],
            }
            if classification is not None
            else {
                "status": "failed" if strategy.classification_error else "missing",
                "message": _bounded(strategy.classification_error, 384),
            }
        )
        plan = strategy.organize_plan
        if plan is not None:
            document["plan"] = {
                "target": _bounded(plan.target, 4096),
                "mediaLibraryId": plan.media_library_id,
                "mediaLibraryRoot": _bounded(plan.media_library_root, 1024),
                "relativeDestination": _bounded(plan.relative_destination, 2048),
                "operation": plan.operation.value,
                "status": plan.status.value,
                "conflicts": [
                    {
                        "type": item.conflict_type.value,
                        "source": _bounded(item.source, 1024),
                        "target": _bounded(item.target, 1024),
                        "message": _bounded(item.message, 384),
                    }
                    for item in plan.conflicts[:MAX_ANALYSIS_ITEMS]
                ],
            }
        complete = not blockers and plan is not None
        return AnalysisResult(
            "recognitionConfigurations",
            None,
            "valid" if complete else "invalid_input",
            ("完整流程检查通过:已生成完整整理计划" if complete else "完整流程检查发现缺失阶段"),
            result=document,
            message=(
                "完整流程已完成识别竞争、策略解析、元数据、命名、分类与整理计划"
                if complete
                else "; ".join(item["message"] for item in blockers[:4])
            ),
            next_action=(
                "本地/完整流程检查都不授予执行权限;如需真实整理请使用既有操作流程"
                if complete
                else "按报告补齐缺失阶段,然后显式重新运行完整流程检查"
            ),
            failure_category=None if complete else "incomplete_graph",
            readiness="complete_plan_ready" if complete else "blocked",
            local_only=False,
            identity_status="live_provider" if providers is not None else "synthetic_offline",
            synthetic_identity=providers is None,
            blockers=tuple(blockers),
        )

    def _complete_flow_blockers(
        self, strategy: StrategyTestResult, *, live_metadata: bool
    ) -> list[dict[str, object]]:
        blockers: list[dict[str, object]] = []
        recognition = strategy.recognition
        if recognition.status is RecognitionStatus.UNRECOGNIZED:
            blockers.append(
                {
                    "stage": "recognition",
                    "message": "没有已启用识别规则匹配该路径",
                }
            )
        elif recognition.status is RecognitionStatus.AMBIGUOUS:
            blockers.append(
                {
                    "stage": "recognition",
                    "message": "多个识别类型优先级与分数相同,需要人工判定",
                }
            )
        if strategy.policy is None and recognition.recognition_type_id:
            blockers.append(
                {
                    "stage": "binding",
                    "message": (
                        f"RecognitionType {recognition.recognition_type_id} "
                        "尚未配置可解析的下游绑定"
                    ),
                }
            )
        if recognition.recognition_type_id and strategy.policy is not None:
            metadata = strategy.metadata
            if metadata is None or metadata.identity is None:
                if (
                    metadata is not None
                    and metadata.status is MetadataIdentificationStatus.PROVIDER_ERROR
                ):
                    message = "实时元数据服务请求失败。检查服务连接后重新运行完整流程检查。"
                elif live_metadata:
                    message = "实时元数据未返回身份"
                else:
                    message = "请提供离线合成身份或启用实时元数据，再运行完整流程检查。"
                blockers.append({"stage": "metadata", "message": message})
            if strategy.naming is None:
                blockers.append(
                    {
                        "stage": "naming",
                        "message": _bounded(strategy.naming_error, 384) or "命名策略未产生结果",
                    }
                )
            if strategy.classification is None or (
                strategy.classification.status is not ClassificationStatus.CLASSIFIED
            ):
                blockers.append(
                    {
                        "stage": "classification",
                        "message": _bounded(strategy.classification_error, 384)
                        or "分类策略未生成相对目录",
                    }
                )
            if strategy.organize_plan is None:
                blockers.append(
                    {
                        "stage": "organize",
                        "message": _bounded(strategy.plan_error, 384) or "未生成整理计划",
                    }
                )
        return blockers

    @staticmethod
    def _effective_provider_id(
        runtime: RuntimeConfiguration, path: str, library: ResourceLibrary
    ) -> str | None:
        try:
            runner = strategy_runner_from_configuration(runtime.strategy)
            probe = runner.run_path(
                path,
                resource_library_id=library.library_id,
                storage_id=library.storage_id,
            )
        except Exception:
            return None
        return probe.metadata_policy.provider_id if probe.metadata_policy else None

    def _synthetic_identity(self, value: Mapping[str, object] | None) -> MediaIdentity | None:
        if value is None:
            return None
        title = value.get("title")
        if not isinstance(title, str) or not title.strip() or len(title) > 512:
            raise ValueError("synthetic identity requires a bounded non-empty title")
        media_type_value = value.get("mediaType", MediaType.MOVIE.value)
        try:
            media_type = MediaType(media_type_value)
        except (TypeError, ValueError) as error:
            raise ValueError("synthetic identity mediaType must be movie or tv") from error
        return MediaIdentity(
            "synthetic-offline",
            "synthetic",
            media_type,
            title,
            original_title=_bounded(value.get("originalTitle"), 512),
            year=value.get("year") if isinstance(value.get("year"), int) else None,
            season=value.get("season") if isinstance(value.get("season"), int) else None,
            episode=value.get("episode") if isinstance(value.get("episode"), int) else None,
            episode_title=_bounded(value.get("episodeTitle"), 512),
            genres=tuple(str(item) for item in (value.get("genres") or [])[:64]),
            countries=tuple(str(item) for item in (value.get("countries") or [])[:64]),
            languages=tuple(str(item) for item in (value.get("languages") or [])[:64]),
            keywords=tuple(str(item) for item in (value.get("keywords") or [])[:64]),
            overview=_bounded(value.get("overview"), 2000),
        )

    @staticmethod
    def _complete_flow_blocker(
        stage: str, message: str, detail: str | None, next_action: str
    ) -> AnalysisResult:
        return AnalysisResult(
            "recognitionConfigurations",
            None,
            "invalid_input",
            message,
            result={"blockers": [{"stage": stage, "message": _bounded(detail or message, 384)}]},
            message=_bounded(detail or message, 384),
            next_action=_bounded(next_action, 384),
            failure_category="incomplete_graph",
            readiness="blocked",
            local_only=False,
            identity_status="not_reached",
            blockers=({"stage": stage, "message": _bounded(detail or message, 384)},),
        )
