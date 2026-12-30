"""Shared SQL for the Operations run population and evidence projections."""

from __future__ import annotations

from datetime import datetime

from mediaflow.domain.manual_safety import searchable_identity_text
from mediaflow.domain.operations_run import (
    COMMAND_LABELS,
    DISCOVERY_COMMAND_LABEL,
    ORGANIZING_RETRY_TASK_FAMILIES,
    ORGANIZING_TASK_SEED_TASK_FAMILIES,
    RECOVERY_PROBLEM_TYPES,
    OperationsRunView,
)
from mediaflow.domain.task_persistence import (
    MEDIA_LIBRARY_TASK_COMMAND_PREFIX,
    SETTLED_ITEM_STATUSES,
    SETTLED_TASK_FLOW_STATUSES,
    TECHNICAL_STOP_STAGE,
)
from mediaflow.infrastructure.sqlite_runtime_schema import (
    task_command_family_sql,
)


def _run_search_pattern(search: str) -> str:
    """Build the escaped LIKE pattern matching one safe text search value."""

    return search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def run_search_identity(value: object) -> str | None:
    """The one persisted value the run inventory may put into search text.

    Registered on every runtime connection as ``mf_run_search_text``.  The
    run document feeds each raw identity it would otherwise concatenate —
    anchor ID, historical source/target scope and the bounded display
    context — through this scalar function, which returns only the exact
    publicly published form of the value (and ``None`` when the public
    projection would replace it with the redaction marker).  Search,
    filtered totals and status partitions therefore can never match text
    the API hides, no matter which producer or legacy row wrote the column.
    """

    return searchable_identity_text(value)


def command_family_pattern(command: str) -> str:
    """Build the escaped LIKE pattern matching ``<command>:<derived identity>``."""

    escaped = command.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"{escaped}:%"


def _sql_string(value: str) -> str:
    """Quote one trusted, already-validated SQL string literal."""

    return "'" + value.replace("'", "''") + "'"


#: The per-item original-stage evidence expressions shared by the write-once
#: freeze (``task_initial_executions``) and the Automation records read model,
#: so one durable vocabulary can never disagree with itself.  Aliases: ``i`` is
#: the TaskItem row and ``r`` its latest Result (or NULL when none exists).
#: The frozen write evaluates these expressions inside the claim-fenced
#: transaction that publishes the stage's end, so the frozen counts describe
#: exactly the item states that stage published.
TASK_ITEM_STAGE_EVIDENCE_SELECT = """
                    COALESCE(lower(r.status), i.status) AS disposition,
                    CASE WHEN r.effect_certainty = 'verified_complete'
                         AND lower(r.status) = 'success' THEN 1
                         WHEN r.primary_completed = 1 THEN 1 ELSE 0 END AS succeeded,
                    CASE WHEN r.effect_certainty IN ('unknown', 'attempted_unverified')
                         OR (json_valid(r.uncertain_effects) AND
                             json_array_length(r.uncertain_effects) > 0)
                         THEN 1 ELSE 0 END AS uncertain,
                    CASE WHEN r.effect_certainty = 'partial' THEN 1 ELSE 0 END AS partial_effect,
                    CASE WHEN r.result_id IS NULL
                         THEN 1 ELSE 0 END AS missing_result,
                    CASE WHEN r.result_id IS NULL
                         OR r.effect_certainty NOT IN ('none', 'verified_complete', 'partial',
                                                   'unknown', 'attempted_unverified')
                         OR NOT json_valid(r.attachment_results)
                         OR NOT json_valid(r.uncertain_effects)
                         THEN 1
                         WHEN json_type(r.attachment_results) <> 'array'
                           OR json_type(r.uncertain_effects) <> 'array'
                           OR json_array_length(r.attachment_results) <> r.attachment_count
                         THEN 1 ELSE 0 END AS unreadable,
                    (SELECT COUNT(*) FROM json_each(
                        CASE WHEN json_valid(r.attachment_results)
                             THEN r.attachment_results ELSE '[]' END
                    ) a WHERE a.type = 'object' AND
                        (lower(json_extract(a.value, '$.status')) IN
                            ('failed', 'partial', 'skipped', 'ignored', 'cancelled', 'unexecuted')
                         OR json_extract(a.value, '$.effect_certainty') IN
                            ('unknown', 'attempted_unverified', 'partial'))
                    ) AS attachment_failed,
                    (SELECT COUNT(*) FROM json_each(
                        CASE WHEN json_valid(r.attachment_results)
                             THEN r.attachment_results ELSE '[]' END
                    ) a WHERE CASE WHEN a.type <> 'object' THEN 1
                        WHEN json_extract(a.value, '$.status') IS NULL
                          OR lower(json_extract(a.value, '$.status')) NOT IN
                            ('success', 'failed', 'partial', 'skipped', 'ignored', 'cancelled',
                             'unexecuted')
                          OR json_extract(a.value, '$.effect_certainty') IS NULL
                          OR json_extract(a.value, '$.effect_certainty') NOT IN
                            ('none', 'verified_complete', 'partial', 'unknown',
                             'attempted_unverified')
                          OR (lower(json_extract(a.value, '$.status')) = 'success'
                              AND json_extract(a.value, '$.effect_certainty')
                                  <> 'verified_complete')
                        THEN 1 ELSE 0 END
                    ) AS attachment_unreadable
"""


# The same original-admission population drives pages, counts, metrics and latest runs.
# Follow-ups are excluded by durable lineage, even when they inherit the definition origin.


ORIGINAL_AUTOMATION_ADMISSION_WHERE = (
    "WHERE is_recovery_follow_up = 0 AND run_kind = 'task' AND origin_definition_id IS NOT NULL"
)


_RUN_QUERY_SELECT = """
    WITH RECURSIVE organizing_tasks(task_id, depth) AS (
        -- A Task whose own persisted admission proves it is admitted
        -- organizing work, plus every Task a legal continuation/retry
        -- relation names as part of the same journey.  Membership is never
        -- guessed from a label, a path or a timestamp.
        SELECT tasks.task_id, 0 AS depth
        FROM tasks tasks
        WHERE substr(tasks.command, 1, length('media_'))
              <> {media_library_prefix}
          AND (tasks.execute_authorized = 1
               AND {organizing_task_seed_families})
        UNION
        {organizing_retry_union}
    )
    SELECT 'task' AS run_kind, tasks.task_id AS anchor_id, tasks.created_at AS sort_at,
           NULL AS linked_task_id, NULL AS transfer_task_id,
           NULL AS schedule_id, NULL AS definition_id,
           tasks.scope_path AS source_scope, NULL AS resource_library_id,
           NULL AS worker_id, tasks.status AS anchor_status
    FROM tasks tasks
    JOIN organizing_tasks admitted ON admitted.task_id = tasks.task_id
    UNION ALL
    SELECT 'discovery' AS run_kind,
           media_discoveries.discovery_id AS anchor_id,
           media_discoveries.created_at AS sort_at,
           media_discoveries.intent_id AS linked_task_id,
           NULL AS transfer_task_id,
           NULL AS schedule_id, NULL AS definition_id,
           NULL AS source_scope, media_discoveries.resource_library_id,
           media_discoveries.claim_worker_id, media_discoveries.status AS anchor_status
    FROM media_discoveries media_discoveries
    -- A discovery that admitted its own durable organizing Task is
    -- represented by that Task row.  Emitting both would count and list the
    -- same operator work twice, so this branch covers only preparations
    -- that keep their original preparation-only lineage.  A preparation is
    -- Task Center work only when it carries a durable definition origin
    -- (a definition-bound Run once); a plain analysis/preview preparation
    -- is not organizing work and never leaks into a center list or count.
    WHERE media_discoveries.organize_task_id IS NULL
    AND ({organizing_discovery_membership})
"""


def command_label_sql(command_expression: str) -> str:
    """A SQL CASE expression mirroring :func:`known_command_label`.

    The run inventory must search the exact bounded Chinese business labels
    the API publishes, so this expression is generated from the same shared
    ``COMMAND_LABELS`` map: a repository search for ``扫描``/``手动整理`` and
    the published ``command_label`` can never disagree, and an unknown legacy
    command yields NULL (honestly unrecognized) in both places.
    """

    expression = command_expression
    family = (
        f"CASE WHEN instr({expression}, ':') > 0 "
        f"THEN substr({expression}, 1, instr({expression}, ':') - 1) "
        f"ELSE {expression} END"
    )
    prefix = MEDIA_LIBRARY_TASK_COMMAND_PREFIX
    media_raw = f"substr({expression}, {len(prefix) + 1})"
    media_family = (
        f"CASE WHEN instr({media_raw}, ':') > 0 "
        f"THEN substr({media_raw}, 1, instr({media_raw}, ':') - 1) "
        f"ELSE {media_raw} END"
    )
    family_cases = " ".join(
        f"WHEN {_sql_string(name)} THEN {_sql_string(label)}"
        for name, label in COMMAND_LABELS.items()
    )
    # SQLite string concatenation propagates NULL, so an unknown MediaLibrary
    # family stays NULL (unrecognized) exactly like ``known_command_label``.
    return (
        f"CASE WHEN substr({expression}, 1, {len(prefix)}) = {_sql_string(prefix)} THEN "
        f"'媒体库' || CASE {media_family} {family_cases} ELSE NULL END "
        f"ELSE CASE {family} {family_cases} ELSE NULL END END"
    )


def _organizing_population_sql() -> dict[str, str]:
    """The shared Task Center population expressions (Slice46 RO-4).

    Task Center lists, counts, summaries, sources, cursors and exact-ID
    reads must all speak about *admitted organizing work* only.  Membership
    is derived from supported command semantics and the durable admission /
    lineage relations the real producers write — never from a display label,
    a path substring or a timestamp:

    - a Job is organizing work when its own admission proves it (an
      ``organize`` occurrence, including one that failed before any Task
      existed);
    - a *standalone* Task is organizing work only when a durable admission or
      a legal lineage relation proves it:

      * a Files admission persists ``manual_organize`` with
        ``execute_authorized=1`` inside the admission transaction, so an
        explicitly admitted work stays present while it is still
        discovering, analyzing or waiting for its first confirmation;
      * a real organize execution intent persists ``organize`` with
        ``execute_authorized=1`` (an Automation occurrence, a confirmed
        manual execution, a retry that keeps the original authority);
      * a ``retry`` / ``retry-failed`` names the exact predecessor Task in
        its own persisted command identity, and every Task that relation
        produced is part of the same journey.

      A standalone ``organize`` DryRun — the CLI run without ``--execute`` —
      records ``execute_authorized=0`` and no admission relation, so it and
      its analysis-only successors are excluded from every center list,
      count, source option, cursor and deep link while the Task/Result rows
      stay intact.  A MediaLibrary-owned ``media_`` command is never
      organizing work;
    - a ``media_discoveries`` preparation row is organizing work only when
      it carries a durable definition origin (a definition-bound Run once)
      and never admitted its own organizing Task.  A plain analysis/preview
      preparation is not organizing work.
    """

    def placeholders(values: tuple[str, ...]) -> str:
        return ", ".join(_sql_string(value) for value in values)

    media_prefix = _sql_string(MEDIA_LIBRARY_TASK_COMMAND_PREFIX)
    task_family = task_command_family_sql("tasks.command")
    # An explicit retry records the exact predecessor Task inside its own
    # persisted command identity, so the join is a real persisted identity
    # equality rather than a name or timing guess.
    retry_prefixes = " UNION ALL ".join(
        f"SELECT {_sql_string(family + ':')} AS prefix" for family in ORGANIZING_RETRY_TASK_FAMILIES
    )
    retry_union = f"""SELECT successor.task_id AS task_id,
               relation.depth + 1 AS depth
        FROM organizing_tasks relation
        JOIN ({retry_prefixes}) families ON 1 = 1
        JOIN tasks successor
          ON successor.command = families.prefix || relation.task_id
        WHERE relation.depth < 16
          AND substr(successor.command, 1, length('media_')) <> {media_prefix}"""
    discovery_origin = (
        "(media_discoveries.definition_origin_json IS NOT NULL"
        " AND media_discoveries.definition_origin_json <> '')"
    )
    return {
        "media_library_prefix": media_prefix,
        # A Files admission or a confirmed execution intent keeps its own
        # persisted authority from the admission transaction, so this flag
        # plus a supported family is the admission proof — never a current
        # Active guess and never a display label.
        "organizing_task_seed_families": (
            f"({task_family} IN ({placeholders(ORGANIZING_TASK_SEED_TASK_FAMILIES)}))"
        ),
        "organizing_retry_union": retry_union,
        "organizing_discovery_membership": discovery_origin,
    }


def _run_query_population_select() -> str:
    """The organizing-only row population of the Task Center read model.

    One projection over the exact same three durable anchor kinds the
    vocabulary already shares (admitted Job, standalone Task, definition-
    bound Run-once preparation), restricted to Task Center membership.  The
    population is applied *inside* the subquery that page, filtered total,
    status partitions, attention, summary, source options, cursor windows,
    exact-ID detail, items, records and export all read, so a record outside
    the center can never be reached through a legacy list, cursor, count or
    deep link.  No consumer can widen it after the fact.
    """

    population = _organizing_population_sql()
    return _RUN_QUERY_SELECT.format(**population)


def run_query_clauses(
    *,
    status: str | None,
    command: str | None,
    search: str | None,
    created_after: datetime | None,
    created_before: datetime | None,
    attention: bool = False,
    view: str | None = None,
    problem_type: str | None = None,
    source: str | None = None,
    definition_id: str | None = None,
    trigger: str | None = None,
    automation_admissions: bool = False,
) -> tuple[list[str], list[object]]:
    """Bounded WHERE clauses shared by the page and the count queries.

    Every clause binds to a real persisted column of the unified
    population; nothing infers a link or a label from free-form data.
    ``attention`` is an explicit, composable population facet over the
    derived current-problem facet — it never replaces the status
    partition and is always submitted as a first-class filter, so a
    cursor minted with it can never be replayed without it.  ``view``
    selects one of the nine sibling views and ``problem_type`` selects
    one cross-Task recovery list; both are real persisted-evidence
    filters rather than client-side page filtering.

    ``definition_id`` and ``trigger`` are the Automation execution-record
    selectors.  They bind the same admission-written identities the run
    row already publishes: a scheduled occurrence through the Job's own
    persisted ``definition_id`` column, and a deliberate definition Run
    once through the durable ``operations_run_display.origin_definition_id``
    recorded with the admission.  Neither is derived from the current
    Active configuration, so a renamed or removed definition keeps its
    historical records reachable.
    """

    clauses: list[str] = []
    parameters: list[object] = []
    if status is not None:
        clauses.append("derived_status = ?")
        parameters.append(status)
    if attention:
        clauses.append("derived_attention = 1")
    if view is not None:
        if view == OperationsRunView.RUNNING.value:
            # Real unfinished work: queued, executing or waiting on
            # internal stability.  The complement of the ended view, so the
            # two lifecycle views partition the population without a gap.
            clauses.append("derived_status NOT IN ('completed', 'failed', 'cancelled')")
        elif view == OperationsRunView.ENDED.value:
            clauses.append("derived_status IN ('completed', 'failed', 'cancelled')")
        elif view == OperationsRunView.ATTENTION.value:
            clauses.append("derived_attention = 1")
        elif view in RECOVERY_PROBLEM_TYPES:
            clauses.append(f"has_{view}_problem = 1")
    if problem_type is not None:
        clauses.append(f"has_{problem_type}_problem = 1")
    if source is not None:
        clauses.append("effective_scope = ?")
        parameters.append(source)
    if command is not None:
        clauses.append("(effective_command = ? OR effective_command LIKE ? ESCAPE '\\')")
        parameters.extend((command, command_family_pattern(command)))
    if search is not None:
        clauses.append("run_search LIKE ? ESCAPE '\\'")
        parameters.append(f"%{_run_search_pattern(search)}%")
    if created_after is not None:
        clauses.append("sort_at >= ?")
        parameters.append(created_after.isoformat())
    if created_before is not None:
        clauses.append("sort_at <= ?")
        parameters.append(created_before.isoformat())
    if definition_id is not None:
        # The admission-written definition identity on the Task's durable
        # display evidence.  An unrelated run carries no origin and is
        # therefore never claimed by this selector.
        clauses.append("origin_definition_id = ?")
        parameters.append(definition_id)
    if trigger is not None:
        clauses.append("derived_trigger = ?")
        parameters.append(trigger)
    if automation_admissions:
        # The mandatory Automation-original-admission population predicate.
        # One original admitted Automation run is either a Scheduler-emitted
        # occurrence (its own Job carries the definition/schedule identity)
        # or a deliberate definition Run once (the admission-written manual
        # origin on the exact admitted execution's Task).  An ordinary
        # Files/CLI Job, a standalone manual organize Task, a preparation-
        # only discovery/analysis and a rejected or blocked attempt (never
        # admitted at all) are therefore excluded from original-run counts,
        # pages, metrics and latest-outcome selection.
        #
        # A durable follow-up is excluded from the *original* population by
        # its own persisted recovery lineage (see
        # :attr:`_recovery_follow_up_sql`), never by removing the definition
        # origin from the row: an existing supported recovery execution
        # deliberately inherits the original admission's origin, so origin
        # alone cannot distinguish it from the run the operator is reading.
        # The same rule therefore applies to every consumer below.
        clauses.append(
            "is_recovery_follow_up = 0 AND run_kind = 'task' AND origin_definition_id IS NOT NULL"
        )
    return clauses, parameters


def _recovery_follow_up_sql(task_identity: str) -> str:
    """The durable lineage that proves a run is a *follow-up*, not an origin.

    A recovery attempt is always written through an existing persisted
    relation, so this reads those relations only — never a name, a timestamp
    proximity or the current status of some other Task:

    - a Task Center recovery / metadata-correction continuation records the
      exact child Task it produced (``new_task_id``);
    - a same-page recovery execution is the confirmed execution of one
      ``manual_recovery_preparations`` summary, and that table persists the
      exact ``manual_executions.task_id`` it admitted.  That execution is a
      *follow-up* only when it was admitted as a different Task than the
      recovery's own ``source_task_id`` — the historical shape where the
      confirmation minted a new top-level Task.  The same-Task recovery of
      this Task (the admitted execution runs *as* the unfinished source
      Task under the same pin and actor) is that original run's own
      continued work, so it never excludes the run it belongs to.

    A follow-up may legitimately inherit its source's definition origin, so
    this lineage — not the presence or absence of an origin — is what keeps
    it out of the original admitted-run population, its totals, its metric
    cohorts and its per-definition latest outcome.  Nothing about the write
    path changes: the rows keep their recorded origin and stay reachable
    through the Task Center.
    """

    return (
        "(EXISTS (SELECT 1 FROM manual_executions followup_execution "
        f"WHERE followup_execution.task_id = {task_identity} "
        "AND EXISTS (SELECT 1 FROM manual_recovery_preparations followup_preparation "
        "WHERE followup_preparation.execution_id = followup_execution.execution_id "
        "AND followup_preparation.source_task_id <> followup_execution.task_id)))"
    )


def ranked_run_results_sql(task_id_sql: str) -> str:
    # Rank a Task's results once, then match its latest attempt to each
    # file. Filtering by status before ranking could substitute history.
    return f"""
        SELECT result_id, item_id, LOWER(status) AS status, effect_certainty,
               ROW_NUMBER() OVER (
                   PARTITION BY item_id ORDER BY created_at DESC, result_id DESC
               ) AS attempt_order
        FROM task_results WHERE task_id = {task_id_sql}
    """


def run_query_sql() -> str:
    """One derived, deduplicated run population as a subquery.

    The population is the Task itself plus its admission-written display
    evidence, so a Task keeps one stable identity, count and anchor ID.
    ``derived_status`` is computed from the exact evidence columns with the
    same precedence as
    :func:`mediaflow.domain.operations_run.derive_run_status`, so the
    page and the status partitions share one read basis.

    The outer level derives ``run_search`` from persisted evidence only:
    the run's own identity, its effective historical scope, the bounded
    display context a shared producer recorded at admission (business
    labels, source/target scope) and the same Chinese business label the
    API publishes.  Every identity value is passed through the registered
    ``mf_run_search_text`` scalar first, so search text is exactly the
    publicly published form of each value: a scope/label the API projects
    as the redaction marker contributes nothing, and a substring search —
    from any principal — can never match text the public projection
    hides.  A legacy row without display evidence simply contributes
    nothing to the search text — it is never backfilled from the current
    Active configuration.
    """

    media_prefix = f"{MEDIA_LIBRARY_TASK_COMMAND_PREFIX}%"
    # The exact Task identity of this run: the linked Task through the
    # persisted Job→Task link, a transfer Task, or the standalone Task
    # anchor.  Every problem probe below binds to this same identity.
    task_identity = "COALESCE(runs.linked_task_id, runs.transfer_task_id, runs.anchor_id)"
    settled_statuses = ", ".join(_sql_string(value) for value in sorted(SETTLED_ITEM_STATUSES))
    problem_predicates = {
        problem: problem_item_predicate(problem)[0] for problem in RECOVERY_PROBLEM_TYPES
    }

    def task_item_count(problem: str) -> str:
        predicate = problem_predicates[problem].replace("i.", "problem_items.")
        return (
            "(SELECT COUNT(DISTINCT problem_items.item_id) FROM task_items problem_items "
            f"WHERE problem_items.task_id = {task_identity} AND {predicate})"
        )

    # -- Task Center current problems (Slice46 RO-4) --------------------
    #
    # Attention is the *distinct union of the four business problem types*,
    # nothing else.  A technical failure (Provider transport, Storage,
    # permission/grant, missing configuration/source, partial or uncertain
    # effects), a plain queue admission and an initial manual confirmation
    # are not a fifth type and never inflate attention, pending counts or
    # the type statistics: those remain real, read-only history in
    # All/Ended with their factual reasons, stages, effects, logs and
    # export.
    #
    # A saved business decision that waits for its explicit safe
    # continuation is still the operator's required next step of the same
    # four-type recovery, and the *initial* manual ``waiting_confirm``
    # without such recovery lineage is not a business problem at all.
    # Both facts are decided inside the shared
    # :meth:`_problem_item_predicate`, so the Attention union, every type
    # list and every type file count use one predicate.
    attention_clauses = [_typed_problem_exists(problem) for problem in RECOVERY_PROBLEM_TYPES]
    attention_sql = "CASE WHEN (" + " OR ".join(attention_clauses) + ") THEN 1 ELSE 0 END"
    # A Job that failed *before* any Task existed carries durable structured
    # repair evidence.  Task Center RO-4 does NOT treat it as a fifth
    # attention type -- it stays read-only All/Ended history -- but the
    # shared administrative Automation recovery boundary still needs the
    # exact durable repair facts to publish its own explicit handoff.  The
    # predicate therefore stays *outside* the Attention union.
    run_level_repair = "0"
    # Why a run is in attention, when it is: its current four-type problem
    # set.  A run with no current business problem publishes no reason, so
    # no page can render a generic repair/retry invitation.
    attention_reason_sql = f"CASE WHEN ({attention_sql}) = 1 THEN 'task_problem' ELSE NULL END"
    # The durable "this run is a follow-up" facet, computed once and shared
    # by every consumer that must keep follow-ups out of the *original*
    # Automation population (page, filtered total, status partitions, metric
    # cohorts and per-definition latest outcome all read this same column).
    recovery_follow_up_sql = _recovery_follow_up_sql(task_identity)
    problem_sql = {
        problem: f"CASE WHEN {_typed_problem_exists(problem)} THEN 1 ELSE 0 END"
        for problem in RECOVERY_PROBLEM_TYPES
    }
    problem_file_sql = {problem: task_item_count(problem) for problem in RECOVERY_PROBLEM_TYPES}
    # -- Aggregate recovered completion (B46.4-02, amended by A48-01) -----
    #
    # A48-01: the current supported durable Task flow status is the
    # backend authority.  A flow that really failed or stayed partial is
    # NEVER relabelled completed by file/recovery evidence — verified
    # effects stay independent item facts (``success_items`` and the
    # record's file counts) beside the honest failed flow.  The only
    # remaining recovered-completion projection marks a flow that *did*
    # durably complete through an exact same-Task recovery: it requires
    # the real completed flow status AND the proven per-item recovery
    # evidence below, so a mere completed status or a cleared problem set
    # can never claim "恢复成功" on its own.
    #
    # The whole necessary primary population is still enumerated and each
    # member must prove its own organizing effect:
    #
    # - the item's own latest Result really organized it (verified effect
    #   certainty, no uncertain effect), or
    # - the exact verified-follow-up evidence (source, pin, lineage and
    #   completed effect certainty — the same predicate the per-item read
    #   uses) proves *this* item's original source was really organized.
    #
    # Every other disposition is an item without success proof, and it
    # blocks the projection instead of being skipped over: an ignored,
    # skipped or cancelled item was deliberately *not* organized, a
    # pending/processing/paused item is still owed, and a failed/partial/
    # uncertain item keeps its own honest effect.  A purely technical
    # follow-up failure is likewise no success proof.
    #
    # Nothing here is inferred from a sibling's success, a child Task's
    # totals, a single analysis or a consumed marker: an item either has its
    # own verified effect or the run keeps its honest flow state.
    verified_follow_up = verified_recovery_follow_up_sql("recovery_items")
    verified_own_effect = _verified_own_effect_sql("recovery_items")
    recovered_success = (
        "task_status.task_id IS NOT NULL "
        "AND task_status.status = 'completed' "
        "AND NOT EXISTS (SELECT 1 FROM recognition_reviews recoverable_recognition "
        "WHERE recoverable_recognition.item_id IN ("
        "SELECT pending_item.item_id FROM task_items pending_item "
        f"WHERE pending_item.task_id = {task_identity}) "
        "AND recoverable_recognition.status = 'pending') "
        "AND NOT EXISTS (SELECT 1 FROM metadata_reviews recoverable_metadata "
        "WHERE recoverable_metadata.item_id IN ("
        "SELECT pending_item.item_id FROM task_items pending_item "
        f"WHERE pending_item.task_id = {task_identity}) "
        "AND recoverable_metadata.status = 'pending') "
        "AND NOT EXISTS (SELECT 1 FROM metadata_corrections recoverable_correction "
        "WHERE recoverable_correction.item_id IN ("
        "SELECT pending_item.item_id FROM task_items pending_item "
        f"WHERE pending_item.task_id = {task_identity}) "
        "AND recoverable_correction.status = 'pending') "
        "AND NOT EXISTS (SELECT 1 FROM classification_reviews recoverable_classification "
        "WHERE recoverable_classification.item_id IN ("
        "SELECT pending_item.item_id FROM task_items pending_item "
        f"WHERE pending_item.task_id = {task_identity}) "
        "AND recoverable_classification.status = 'pending') "
        "AND NOT EXISTS (SELECT 1 FROM conflict_confirmations recoverable_conflict "
        "WHERE recoverable_conflict.item_id IN ("
        "SELECT pending_item.item_id FROM task_items pending_item "
        f"WHERE pending_item.task_id = {task_identity}) "
        "AND recoverable_conflict.status = 'pending') "
        "AND NOT EXISTS (SELECT 1 FROM task_items recovery_items "
        f"WHERE recovery_items.task_id = {task_identity} "
        "AND recovery_items.source_path NOT LIKE '%.srt' "
        "AND recovery_items.source_path NOT LIKE '%.ass' "
        "AND recovery_items.source_path NOT LIKE '%.ssa' "
        "AND recovery_items.source_path NOT LIKE '%.vtt' "
        "AND recovery_items.source_path NOT LIKE '%.sub' "
        "AND recovery_items.source_path NOT LIKE '%.sup' "
        "AND recovery_items.source_path NOT LIKE '%.nfo' "
        "AND recovery_items.source_path NOT LIKE '%.jpg' "
        "AND recovery_items.source_path NOT LIKE '%.png' "
        f"AND NOT ({verified_follow_up}) "
        f"AND NOT ({verified_own_effect})) "
        "AND (EXISTS (SELECT 1 FROM manual_recovery_preparations recovered_summary "
        "WHERE recovered_summary.status = 'confirmed' "
        "AND recovered_summary.source_task_id = task_status.task_id)"
        # Files recovery uses the Task's own linked Preview instead of a
        # separate recovery summary row. Require a saved decision and a
        # verified execution on the same item, not another file's result.
        " OR EXISTS (SELECT 1 FROM media_discoveries recovered_files "
        "JOIN manual_execution_items recovered_item "
        "ON recovered_item.task_id = recovered_files.organize_task_id "
        "JOIN task_items decided_item ON decided_item.item_id = recovered_item.task_item_id "
        "AND decided_item.task_id = recovered_item.task_id "
        "WHERE recovered_files.organize_task_id = task_status.task_id "
        "AND recovered_item.result_id IS NOT NULL "
        "AND recovered_item.effect_certainty = 'verified_complete' "
        f"AND {native_current_decision_kind_sql('decided_item')} IS NOT NULL))"
    )
    document = f"""
        SELECT runs.*,
               task_status.status AS linked_task_status,
               COALESCE(task_status.command, runs.anchor_command) AS effective_command,
               CASE
                   WHEN task_status.command IS NOT NULL THEN 'task'
                   ELSE runs.run_kind
               END AS evidence_kind,
               CASE
                   WHEN task_status.command LIKE '{media_prefix}' THEN 'media'
                   WHEN runs.resource_library_id LIKE 'media:%' THEN 'media'
                   -- An aggregate's kind is also proven by any persisted
                   -- item identity: a manual organize Task itself carries
                   -- no kind in its command, but its items do.
                   WHEN EXISTS (
                       SELECT 1 FROM task_items kind_items
                       WHERE kind_items.task_id = COALESCE(
                           runs.linked_task_id, runs.transfer_task_id, runs.anchor_id
                       )
                       AND kind_items.resource_library_id LIKE 'media:%'
                   ) THEN 'media'
                   ELSE 'resource'
               END AS library_kind,
               task_status.total_items, task_status.completed_items,
               task_status.failed_items,
               -- The item bound this admission itself recorded.  Only the
               -- Job occurrence records a *containment* bound (the
               -- definition's item limit at emission time), which is the
               -- durable value a "did this run hit its limit" question
               -- needs.  A standalone Task persists the *selected* count as
               -- its limit, which is not a containment bound, so it stays
               -- explicitly unavailable instead of being misread as
               -- truncation.  Nothing is backfilled from today's Active.
               NULL AS admitted_item_bound,
               (SELECT COUNT(*) FROM task_items population_items
                WHERE population_items.task_id = {task_identity}) AS item_population,
               (
                   SELECT COUNT(*)
                   FROM task_items progress_items
                   WHERE progress_items.task_id = {task_identity}
                   AND progress_items.status IN ({settled_statuses})
               ) AS settled_items,
               CASE WHEN task_status.status IN ('pending', 'running') AND (
                   -- Automatic entry writes concrete sources one at a time.
                   -- An item limit is not a total: excluded sources need not fill it.
                   ((display.origin_definition_id IS NOT NULL
                     OR display.origin_kind = 'remote-organize')
                    AND NOT EXISTS (SELECT 1 FROM task_initial_executions initial
                                    WHERE initial.task_id = task_status.task_id))
                   -- Files can publish individual issues before its first
                   -- complete plan. A later reanalysis does not reopen the scope.
                   OR EXISTS (
                       SELECT 1 FROM media_discoveries preparation
                       WHERE preparation.organize_task_id = task_status.task_id
                         AND NOT EXISTS (SELECT 1 FROM manual_previews plan
                                         WHERE plan.intent_id = preparation.intent_id)
                   )
               ) THEN 1 ELSE 0 END AS progress_scope_open,
               (SELECT CASE
                   WHEN COUNT(DISTINCT CASE
                       WHEN current_items.stage IN (
                           'scanning', 'discovery'
                       ) THEN 'scanning'
                       WHEN current_items.stage IN ('organizing', 'storage', 'strategy')
                           THEN 'organizing'
                       WHEN current_items.stage = 'pipeline' THEN 'processing'
                       ELSE 'unknown'
                   END) = 1 THEN MAX(CASE
                       WHEN current_items.stage IN (
                           'scanning', 'discovery'
                       ) THEN 'scanning'
                       WHEN current_items.stage IN ('organizing', 'storage', 'strategy')
                           THEN 'organizing'
                       WHEN current_items.stage = 'pipeline' THEN 'processing'
                       ELSE 'unknown'
                   END)
                   WHEN COUNT(*) > 1 THEN 'multiple'
                   ELSE NULL END
                FROM task_items current_items
                WHERE current_items.task_id = {task_identity}
                AND current_items.status = 'processing'
               ) AS current_stage,
               task_status.configuration_snapshot_id,
               -- The bounded historical scope: prefer the business
               -- identity the admitting producer recorded inside the
               -- admission transaction (library display name plus the
               -- reviewed scope — durable evidence, never a read-time
               -- Active lookup), then the exact work scope the Task
               -- itself persisted, then the Job's recorded admission
               -- scope.  Ordering the admission-written display first
               -- keeps the searchable business name inside the
               -- published identity, so repository search and the
               -- public projection can never disagree about what this
               -- run is called.  None of these values is ever
               -- backfilled from the current Active.  The derived column
               -- is named ``effective_scope`` because ``runs.*`` already
               -- carries the Job branch's raw ``source_scope``.
               COALESCE(
                   NULLIF(display.source_scope, ''),
                   NULLIF(task_status.scope_path, ''),
                   NULLIF(runs.source_scope, '')
               ) AS effective_scope,
               -- The bounded historical destination scope recorded with
               -- the admission (``None``/unavailable for legacy rows).
               NULLIF(display.target_scope, '') AS effective_target_scope,
               -- The bounded business-label text recorded with the
               -- admission: library names, reviewed scope, safe labels.
               COALESCE(display.search_text, '') AS display_search,
               -- The durable manual definition origin recorded with the
               -- admission, or NULL for an ordinary Files/CLI run.  It is
               -- admission-written immutable evidence: reads never derive
               -- it from today's Active configuration, and it makes the
               -- same Run-once execution reachable from both Automation
               -- history and Operations without a dummy Job.
               display.origin_definition_id AS origin_definition_id,
               display.origin_definition_name AS origin_definition_name,
               display.origin_kind AS origin_kind,
               COALESCE(task_status.updated_at, runs.job_updated_at, runs.sort_at)
                   AS updated_at,
               -- The real execution window, published only when the durable
               -- stage was actually reached.  ``created_at``/
               -- ``updated_at`` are admission/bookkeeping timestamps and
               -- are never reused as a fake execution start or end.
               COALESCE(task_status.started_at, runs.job_started_at)
                   AS execution_started_at,
               COALESCE(task_status.completed_at, runs.job_completed_at)
                   AS execution_finished_at,
               -- Durable item evidence behind the published outcome: a
               -- ``success`` item whose latest Result proves the effect
               -- (or carries no uncertainty) is organized work; a
               -- success item whose latest Result still declares an
               -- uncertain effect is counted separately and never
               -- treated as proven success.
               (SELECT COUNT(*) FROM task_items success_items
                WHERE success_items.task_id = {task_identity}
                AND success_items.status = 'success'
                AND COALESCE((
                    SELECT latest_success.effect_certainty
                    FROM task_results latest_success
                    WHERE latest_success.item_id = success_items.item_id
                      AND latest_success.task_id = success_items.task_id
                    ORDER BY latest_success.created_at DESC,
                             latest_success.result_id DESC
                    LIMIT 1
                ), 'unknown') NOT IN ('attempted_unverified', 'unknown')
               ) AS organization_success_items,
               (SELECT COUNT(*) FROM task_items uncertain_items
                WHERE uncertain_items.task_id = {task_identity}
                AND uncertain_items.status = 'success'
                AND COALESCE((
                    SELECT latest_uncertain.effect_certainty
                    FROM task_results latest_uncertain
                    WHERE latest_uncertain.item_id = uncertain_items.item_id
                      AND latest_uncertain.task_id = uncertain_items.task_id
                    ORDER BY latest_uncertain.created_at DESC,
                             latest_uncertain.result_id DESC
                    LIMIT 1
                ), 'unknown') IN ('attempted_unverified', 'unknown')
               ) AS uncertain_success_items,
               -- Slice 48 RO-3: the ended list's honest per-file outcome
               -- summary reads the durable item statuses, independently of
               -- the Task flow status.  A completed flow with ten failed
               -- files keeps both facts readable.
               (SELECT COUNT(*) FROM task_items summary_items
                WHERE summary_items.task_id = {task_identity}
                AND summary_items.status = 'success'
               ) AS success_items,
               (SELECT COUNT(*) FROM task_items summary_partial
                WHERE summary_partial.task_id = {task_identity}
                AND summary_partial.status = 'partial'
               ) AS partial_items,
               -- The two independent caveat facets: a file whose latest
               -- Result still declares an unknown/unverified effect, and a
               -- settled file whose attempt ended without any Result row.
               (SELECT COUNT(*) FROM task_items effect_items
                LEFT JOIN task_results effect_results
                    ON effect_results.item_id = effect_items.item_id
                    AND effect_results.task_id = effect_items.task_id
                WHERE effect_items.task_id = {task_identity}
                AND effect_items.status IN (
                    'success', 'partial', 'failed'
                )
                AND effect_results.result_id = (
                    SELECT latest_effects.result_id FROM task_results latest_effects
                    WHERE latest_effects.item_id = effect_items.item_id
                      AND latest_effects.task_id = effect_items.task_id
                    ORDER BY latest_effects.created_at DESC,
                             latest_effects.result_id DESC LIMIT 1
                )
                AND COALESCE(effect_results.effect_certainty, 'unknown') IN (
                    'unknown', 'attempted_unverified'
                )
               ) AS uncertain_effect_items,
               (SELECT COUNT(*) FROM task_items missing_items
                LEFT JOIN task_results missing_results
                    ON missing_results.item_id = missing_items.item_id
                    AND missing_results.task_id = missing_items.task_id
                    AND missing_items.stage <> '{TECHNICAL_STOP_STAGE}'
                WHERE missing_items.task_id = {task_identity}
                AND missing_items.status IN (
                    'success', 'partial', 'failed'
                )
                AND missing_results.result_id IS NULL
               ) AS missing_result_items,
               CASE WHEN task_status.task_id IS NOT NULL THEN (
                   WITH latest AS ({ranked_run_results_sql("task_status.task_id")})
                   SELECT json_object(
                       'success', COUNT(CASE WHEN i.status = 'success'
                            AND r.effect_certainty = 'verified_complete' THEN 1 END),
                       'partial', COUNT(CASE WHEN i.status = 'partial'
                            AND r.effect_certainty IN ('verified_complete', 'none')
                            THEN 1 END),
                       'failed', COUNT(CASE WHEN i.status = 'failed'
                            AND r.effect_certainty IN ('verified_complete', 'none')
                            THEN 1 END),
                       'uncertain', COUNT(CASE WHEN r.result_id IS NOT NULL AND (
                            r.effect_certainty NOT IN ('verified_complete', 'none')
                            OR (i.status = 'success'
                                AND r.effect_certainty <> 'verified_complete')
                       ) THEN 1 END),
                       'missing', COUNT(CASE WHEN r.result_id IS NULL THEN 1 END)
                   )
                   FROM task_items i
                   LEFT JOIN latest r ON r.item_id = i.item_id
                       AND r.attempt_order = 1 AND r.status = i.status
                       AND i.stage <> '{TECHNICAL_STOP_STAGE}'
                   WHERE i.task_id = task_status.task_id
                     AND i.status IN ('success', 'partial', 'failed')
               ) END AS file_result_counts,
               CASE
                   -- A48-01: the durable supported Task flow status is the
                   -- one flow authority.  A recovered completion is no
                   -- longer a read-time status override; it only marks the
                   -- ``recovered_completion`` facet of a flow that really
                   -- did complete (the terminal clause below), so a
                   -- durably failed/partial flow can never display as
                   -- completed here or in any consumer of this document.
                   WHEN task_status.status = 'pending' THEN 'pending'
                   WHEN task_status.status = 'running' THEN 'running'
                   -- A bounded discovery carries no Task yet; its own
                   -- durable status is the honest aggregate evidence.
                   WHEN runs.run_kind = 'discovery' THEN
                       CASE runs.anchor_status
                           WHEN 'queued' THEN 'pending'
                           WHEN 'running' THEN 'running'
                           WHEN 'waiting_stability' THEN 'waiting'
                           WHEN 'completed' THEN 'completed'
                           -- A bounded discovery whose walk finished but
                           -- stopped at a budget/depth bound is a
                           -- completed discovery flow; the own discovery
                           -- record keeps its partial result and reasons.
                           WHEN 'partial_success' THEN 'completed'
                           WHEN 'failed' THEN 'failed'
                           ELSE 'cancelled'
                       END
                   WHEN runs.anchor_status = 'pending' THEN 'pending'
                   WHEN runs.anchor_status = 'running' THEN 'running'
                   WHEN task_status.status IN (
                       'completed', 'failed', 'cancelled'
                   ) THEN task_status.status
                   WHEN runs.anchor_status IN ('completed', 'failed', 'cancelled') THEN
                       runs.anchor_status
                   ELSE 'unknown'
               END AS derived_status,
               -- Whether this completed run reached its completion only
               -- because an exact persisted recovery really finished every
               -- necessary item (A48-01: real flow completion AND proven
               -- file recovery are both required).  Published separately so
               -- the UI can say "已完成（恢复成功）" instead of pretending
               -- the original attempt always succeeded.  A failed/partial
               -- flow never publishes it, whatever its file effects prove.
               CASE WHEN {recovered_success} THEN 1 ELSE 0 END
                   AS recovered_completion,
               -- The durable trigger, derived from admission-written
               -- identity only and with exactly the precedence
               -- :meth:`_operations_run_overview` applies, so the SQL
               -- trigger selector and the published row value can never
               -- disagree about what admitted a run.
               CASE
                   WHEN display.origin_kind = 'definition-scheduled' THEN 'scheduled'
                   WHEN runs.schedule_id IS NOT NULL
                        OR runs.definition_id IS NOT NULL THEN 'scheduled'
                   WHEN display.origin_definition_id IS NOT NULL THEN 'manual'
                   ELSE 'manual'
               END AS derived_trigger,
               -- The current, real operator-attention facet (RO-1).  It is
               -- true only when this run has an outstanding decision,
               -- repair or investigation derived from the same durable
               -- review/checkpoint/continuation evidence the recovery
               -- lists read.  A plain queue admission is not attention.
               {attention_sql} AS derived_attention,
               {attention_reason_sql} AS attention_reason,
               -- Only an admission-shaped row can be an Automation
               -- follow-up, so the lineage probe is evaluated for those
               -- rows only.  That keeps the unrestricted Operations
               -- inventory from paying for it on ordinary Files/CLI work.
               CASE
                   WHEN runs.run_kind = 'task'
                        AND display.origin_definition_id IS NOT NULL
                   THEN CASE WHEN {recovery_follow_up_sql} THEN 1 ELSE 0 END
                   ELSE 0
               END AS is_recovery_follow_up,
               -- A pre-Task authoritative failure is *not* a fifth
               -- attention type (RO-4): it never contributes to Attention,
               -- pending counts, type lists or a generic center repair
               -- action.  Its factual category/state/next action remain
               -- readable as read-only history, and the shared
               -- administrative Automation recovery boundary keeps using
               -- them for its own explicit handoff.
               CASE WHEN {run_level_repair}
                    THEN runs.anchor_failure_category ELSE NULL END
                   AS attention_failure_category,
               CASE WHEN {run_level_repair}
                    THEN runs.anchor_failure_durable_state ELSE NULL END
                   AS attention_failure_durable_state,
               CASE WHEN {run_level_repair}
                    THEN runs.anchor_failure_next_action ELSE NULL END
                   AS attention_failure_next_action,
               -- Per-type problem evidence, each from the one shared
               -- durable predicate its own file list reads: a current
               -- blocking review, or the saved decision that still waits
               -- for its explicit safe continuation of that same type.  The
               -- task's Attention union is exactly the OR of these four.
               {problem_sql["recognition"]} AS has_recognition_problem,
               {problem_sql["metadata"]} AS has_metadata_problem,
               {problem_sql["classification"]} AS has_classification_problem,
               {problem_sql["conflict"]} AS has_conflict_problem,
               {problem_file_sql["recognition"]} AS problem_recognition_files,
               {problem_file_sql["metadata"]} AS problem_metadata_files,
               {problem_file_sql["classification"]} AS problem_classification_files,
               {problem_file_sql["conflict"]} AS problem_conflict_files
        FROM (
            SELECT run_rows.*,
                   NULL AS anchor_command,
                   NULL AS job_updated_at,
                   NULL AS job_started_at,
                   NULL AS job_completed_at,
                   NULL AS anchor_job_limit,
                   NULL AS anchor_failure_category,
                   NULL AS anchor_failure_durable_state,
                   NULL AS anchor_failure_next_action
            FROM ({_run_query_population_select()}) run_rows
        ) runs
        LEFT JOIN tasks task_status ON task_status.task_id = COALESCE(
            runs.linked_task_id, runs.transfer_task_id, runs.anchor_id
        )
        LEFT JOIN operations_run_display display ON display.task_id = COALESCE(
            runs.linked_task_id, runs.transfer_task_id, runs.anchor_id
        )
    """
    label_sql = command_label_sql("projected.effective_command")
    return f"""
        SELECT projected.*,
               COALESCE(mf_run_search_text(projected.anchor_id), '') || ' ' ||
                   COALESCE(mf_run_search_text(projected.effective_scope), '') || ' ' ||
                   COALESCE(mf_run_search_text(projected.effective_target_scope), '') || ' ' ||
                   COALESCE(mf_run_search_text(projected.display_search), '') || ' ' ||
                   COALESCE(
                       CASE WHEN projected.run_kind = 'discovery'
                            THEN {_sql_string(DISCOVERY_COMMAND_LABEL)}
                            ELSE {label_sql} END,
                       ''
                   ) AS run_search
        FROM ( {document} ) projected
    """


def automation_record_query_sql(document: str) -> str:
    """Records-only original outcomes, before filtering/counting/paging.

    No recovery lineage, Storage traversal, or new historical store. Results
    belong to this exact Task, including attached-file dispositions. Missing
    or inconsistent proof is unknown, never an inferred success/failure.

    A Task whose FIRST automatic execution stage already ended carries its
    own write-once ``task_initial_executions`` row (schema 57): the record
    then expresses that original stage's own outcome, real window and item
    evidence instead of the Task's current aggregate, so a later same-Task
    recovery can never rewrite the original result or its times.  A row
    without that evidence keeps reading the durable current facts — the
    migration never reconstructs a historical stage it cannot prove.
    """
    settled_dispositions = "('success', 'failed', 'partial', 'skipped', 'ignored', 'cancelled')"
    return f"""
        WITH latest AS (
            SELECT r.*, ROW_NUMBER() OVER (
                PARTITION BY task_id, item_id
                ORDER BY created_at DESC, result_id DESC
            ) AS rank FROM task_results r
        ), item_evidence AS (
            SELECT i.task_id,
                {TASK_ITEM_STAGE_EVIDENCE_SELECT}
            FROM task_items i LEFT JOIN latest r
                ON r.task_id = i.task_id AND r.item_id = i.item_id AND r.rank = 1
        ), evidence AS (
            SELECT task_id, COUNT(*) AS item_count,
                SUM(succeeded) AS success_count, SUM(uncertain) AS uncertain_count,
                SUM(partial_effect) AS partial_effect_count,
                SUM(CASE WHEN disposition = 'success' THEN 1 ELSE 0 END)
                    AS success_status_count,
                SUM(CASE WHEN disposition = 'partial' THEN 1 ELSE 0 END)
                    AS partial_count,
                SUM(CASE WHEN disposition = 'failed' THEN 1 ELSE 0 END)
                    AS failed_status_count,
                SUM(CASE WHEN disposition IN ('skipped', 'ignored') THEN 1 ELSE 0 END)
                    AS skipped_count,
                SUM(CASE WHEN disposition = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_count,
                SUM(CASE WHEN disposition = 'failed' THEN 1 ELSE 0 END)
                    AS failed_count,
                SUM(attachment_failed) AS attachment_failed_count,
                SUM(CASE WHEN missing_result AND disposition IN {settled_dispositions}
                    THEN 1 ELSE 0 END) AS missing_result_count,
                SUM(CASE WHEN unreadable OR attachment_unreadable OR disposition NOT IN
                    {settled_dispositions}
                    THEN 1 ELSE 0 END) AS unreadable_count,
                SUM(CASE WHEN disposition NOT IN {settled_dispositions}
                    THEN 1 ELSE 0 END) AS waiting_count
            FROM item_evidence GROUP BY task_id
        ), original AS (
            SELECT population.*,
                COALESCE(frozen.item_count, e.item_count) AS item_count,
                COALESCE(frozen.success_count, e.success_count) AS success_count,
                COALESCE(frozen.uncertain_count, e.uncertain_count) AS uncertain_count,
                COALESCE(frozen.partial_effect_count, e.partial_effect_count)
                    AS partial_effect_count,
                e.success_status_count AS success_status_count,
                e.partial_count AS partial_count,
                e.failed_status_count AS failed_status_count,
                COALESCE(frozen.skipped_count, e.skipped_count) AS skipped_count,
                COALESCE(frozen.cancelled_count, e.cancelled_count) AS cancelled_count,
                COALESCE(frozen.failed_count, e.failed_count) AS failed_count,
                COALESCE(frozen.attachment_failed_count, e.attachment_failed_count)
                    AS attachment_failed_count,
                COALESCE(e.missing_result_count, 0) AS missing_result_count,
                COALESCE(frozen.unreadable_count, e.unreadable_count) AS unreadable_count,
                COALESCE(frozen.waiting_count, e.waiting_count) AS waiting_count,
                -- A48-01: the record's CURRENT explanation must read the
                -- same Task's current durable item evidence.  The frozen
                -- initial-stage row above stays the preserved historical
                -- window/attempt facts, but its old waiting/unreadable or
                -- zero-success counts are never published as the current
                -- failure reason or current file result of this Task.
                e.waiting_count AS current_waiting_count,
                e.unreadable_count AS current_unreadable_count,
                e.success_count AS current_success_count,
                frozen.started_at AS record_started_at,
                frozen.finished_at AS record_finished_at,
                -- Slice 48 RO-4: the record's own outcome is the exact
                -- current durable Task flow status the Task Center reads —
                -- never a file-derived aggregate and never a relabelled
                -- legacy value for current work.  A completed Task with ten
                -- failed files reads completed here, with those file facts
                -- staying in the independent item evidence.  A legacy row
                -- without a linked Task keeps its anchor/Job evidence, and
                -- a legacy partial_success/paused aggregate is unavailable
                -- evidence instead of being silently promoted into a
                -- current flow status.
                CASE WHEN linked_task_status = 'pending' THEN 'pending'
                     WHEN linked_task_status = 'running' THEN 'running'
                     WHEN linked_task_status = 'completed' THEN 'completed'
                     WHEN linked_task_status = 'failed' THEN 'failed'
                     WHEN linked_task_status = 'cancelled' THEN 'cancelled'
                     WHEN linked_task_status IS NULL AND anchor_status IS NOT NULL
                          AND run_kind = 'discovery' THEN
                          CASE anchor_status
                              WHEN 'queued' THEN 'pending'
                              WHEN 'running' THEN 'running'
                              WHEN 'waiting_stability' THEN 'waiting'
                              WHEN 'completed' THEN 'completed'
                              WHEN 'partial_success' THEN 'completed'
                              WHEN 'failed' THEN 'failed'
                              ELSE 'cancelled'
                          END
                     ELSE 'unknown'
                END AS original_status
            FROM ({document}) population LEFT JOIN evidence e
                ON e.task_id = COALESCE(linked_task_id, transfer_task_id, anchor_id)
            LEFT JOIN task_initial_executions frozen
                ON frozen.task_id = COALESCE(linked_task_id, transfer_task_id, anchor_id)
        ) SELECT original.*,
            CASE WHEN original_status IN ('pending', 'running', 'waiting')
                     THEN original_status
                 WHEN original_status IN ('completed', 'failed', 'cancelled')
                     THEN original_status
                 ELSE 'unknown' END AS record_outcome
        FROM original
    """


def _verified_own_effect_sql(item_alias: str) -> str:
    """Whether this TaskItem's own latest attempt really organized it.

    Used by the aggregate recovered-completion projection (B46.4-02) to
    enumerate the whole necessary primary population: an item that its own
    Task attempt already organized keeps that verified success even when a
    sibling needed an exact follow-up.  The *latest* Result of the item's
    own Task is the authority, so an earlier success superseded by a later
    failed/uncertain outcome is never counted as success; a missing Result
    is never a success either.
    """

    return f"""EXISTS (
        SELECT 1 FROM task_results own_effect
        WHERE own_effect.task_id = {item_alias}.task_id
          AND own_effect.item_id = {item_alias}.item_id
          AND lower(own_effect.status) = 'success'
          AND COALESCE(own_effect.effect_certainty, 'unknown')
              NOT IN ('attempted_unverified', 'unknown')
          AND COALESCE(own_effect.uncertain_effects, '[]') = '[]'
          AND own_effect.result_id = (
              SELECT latest_effect.result_id FROM task_results latest_effect
              WHERE latest_effect.task_id = {item_alias}.task_id
                AND latest_effect.item_id = {item_alias}.item_id
              ORDER BY latest_effect.created_at DESC, latest_effect.result_id DESC
              LIMIT 1)
    )"""


def verified_recovery_follow_up_sql(item_alias: str) -> str:
    """Whether this exact TaskItem's own confirmed summary really completed it.

    The current recovery continues the *same* Task/Item, so the proof is
    bound to that item's own confirmed ``manual_recovery_preparations``
    summary and the exact per-item effect of its linked execution.  A
    sibling's success, a queued execution, a different pin or a known/unknown
    partial effect never resolves it.  Shared by inventory, file paging and
    the checkpoint action projection.
    """

    return f"""EXISTS (
        SELECT 1
        FROM manual_recovery_preparations prep
        JOIN task_items root_item ON root_item.item_id = prep.source_item_id
          AND root_item.task_id = prep.source_task_id
        JOIN tasks root_task ON root_task.task_id = root_item.task_id
        JOIN manual_executions execution ON execution.execution_id = prep.execution_id
        JOIN manual_execution_items effect ON effect.execution_id = execution.execution_id
          AND effect.preview_id = prep.preview_id AND effect.intent_id = prep.intent_id
        JOIN task_results result ON result.result_id = effect.result_id
          AND result.task_id = effect.task_id AND result.item_id = effect.task_item_id
        WHERE prep.source_item_id = {item_alias}.item_id
          AND prep.source_task_id = {item_alias}.task_id
          AND prep.status = 'confirmed'
          AND root_task.configuration_snapshot_id = prep.configuration_snapshot_id
          AND root_task.configuration_snapshot_digest = prep.configuration_snapshot_digest
          AND execution.status = 'completed'
          AND execution.configuration_snapshot_id = prep.configuration_snapshot_id
          AND execution.configuration_snapshot_digest = prep.configuration_snapshot_digest
          AND effect.item_id IN (SELECT value FROM json_each(prep.selected_item_ids_json))
          AND json_extract(effect.source_json, '$.storageId') = {item_alias}.storage_id
          AND json_extract(effect.source_json, '$.path') = {item_alias}.source_path
          AND effect.status = 'success' AND effect.effect_certainty = 'verified_complete'
          AND effect.uncertain_effects = '[]'
          AND lower(result.status) = 'success'
    )"""


def _recovery_handoff_state_sql(item_alias: str) -> str:
    """The current recovery handoff state of one original source item.

    Both supported same-interface handoffs are bound to the exact source
    TaskItem, and their own persisted status is the only authority for
    whether the operator still owes the required step:

    The current ``manual_recovery_preparations`` summary projects
    ``prepared`` (nobody confirmed it yet) or ``confirmed`` (the exact ready
    subset was admitted, so the responsibility moved to that execution's own
    durable Result).  A ``superseded``/``stale`` summary is history and never
    keeps a step alive.
    """

    return (
        "COALESCE("
        "(SELECT prep.status FROM manual_recovery_preparations prep "
        f"WHERE prep.source_item_id = {item_alias}.item_id "
        "ORDER BY prep.created_at DESC, prep.preparation_id DESC LIMIT 1), "
        "'')"
    )


def _saved_decision_continuation_sql(item_alias: str) -> str:
    """A saved business decision that still needs its explicit follow-up.

    A recognition/metadata/classification/conflict decision Save moves the
    item to ``pending`` at a ``*_resolved`` stage: the file left its old
    review (so it is no longer a *new* blocker of that type) but the
    required human step is not finished, because the exact safe analysis
    continuation, the summary and the explicit confirmation have not all
    happened yet.

    The saved decision therefore keeps its own four-type responsibility
    until the exact persisted chain proves the whole step is done:

    - the linked analysis continuation is still missing, queued, running or
      failed (nothing after the saved decision yet), or
    - the analysis completed but no current summary was prepared for the
      original item (the operator must still review the new plan), or
    - a summary is ``prepared`` but not confirmed (the operator must still
      confirm the exact ready subset).

    A ``confirmed`` summary moved the responsibility to the execution's own
    Result, and an explicit ``ignore``/``skip`` ended it, so neither keeps
    the old type alive.  A purely technical follow-up failure is *not* a
    four-type problem: only a genuinely new business blocker of any of the
    four types keeps a pending human step, which the per-type predicates
    below decide from their own durable review rows.
    """

    return (
        f"{item_alias}.status = 'pending' "
        f"AND {item_alias}.stage IN ("
        "'recognition_resolved', 'metadata_resolved', 'metadata_correction_resolved', "
        "'classification_resolved', 'conflict_resolved')"
        # The saved decision is only *finished* when the same item's own
        # summary reached a confirmed follow-up.  Until then the same
        # type's required human step is still owed.
        " AND COALESCE(("
        f"{_recovery_handoff_state_sql(item_alias)}"
        "), '') <> 'confirmed'"
    )


def native_current_decision_kind_sql(
    item_alias: str, *, distinguish_metadata_correction: bool = False
) -> str:
    """The newest saved four-type decision on one kernel-managed item.

    A Task-engine-admitted Files item keeps its own identity across the
    whole manual journey (unlike the legacy child-Task recovery chain), so
    the decision that still owes its on-page summary/confirmation is
    exactly the newest RESOLVED review/confirmation on that same item.  The
    comparison uses each record's own durable decision instant, so after a
    Recognition decision is consumed and a later Metadata problem appears,
    only the newest (Metadata) type is reported as owed.  A chain with no
    saved business decision at all yields ``NULL`` and can therefore never
    be published as a five-type problem.
    """

    correction_kind = "metadata_correction" if distinguish_metadata_correction else "metadata"
    return f"""(SELECT newest.kind FROM (
        SELECT kind, occurred_at FROM (
            SELECT 'recognition' AS kind,
                   COALESCE(decided_at, updated_at) AS occurred_at
            FROM recognition_reviews
            WHERE status = 'resolved' AND item_id = {item_alias}.item_id
            UNION ALL
            SELECT 'metadata', COALESCE(decided_at, updated_at)
            FROM metadata_reviews
            WHERE status = 'resolved' AND item_id = {item_alias}.item_id
            UNION ALL
            SELECT '{correction_kind}', COALESCE(decided_at, updated_at)
            FROM metadata_corrections
            WHERE status = 'resolved' AND item_id = {item_alias}.item_id
            UNION ALL
            SELECT 'classification', COALESCE(decided_at, updated_at)
            FROM classification_reviews
            WHERE status = 'resolved' AND item_id = {item_alias}.item_id
            UNION ALL
            SELECT 'conflict', updated_at
            FROM conflict_confirmations
            WHERE status = 'resolved' AND item_id = {item_alias}.item_id
        )
        ORDER BY occurred_at DESC, kind DESC
        LIMIT 1
    ) newest)"""


def files_plan_for_item_sql(item_alias: str) -> str:
    """The linked Files Preview contains a reviewable plan for this exact source."""

    return f"""EXISTS (
        SELECT 1 FROM media_discoveries discovery
        JOIN manual_preview_items plan ON plan.intent_id = discovery.intent_id
        WHERE discovery.organize_task_id = {item_alias}.task_id
          AND plan.configuration_snapshot_id = discovery.configuration_snapshot_id
          AND plan.configuration_snapshot_digest = discovery.configuration_snapshot_digest
          AND (plan.preview_id = discovery.preview_id
               OR (discovery.preview_id IS NULL AND plan.current = 1))
          AND json_extract(plan.source_json, '$.storageId') = {item_alias}.storage_id
          AND json_extract(plan.source_json, '$.path') = {item_alias}.source_path
          AND ({item_alias}.source_fingerprint IS NULL OR
               json_extract(plan.source_json, '$.fingerprint') = {item_alias}.source_fingerprint)
          AND ({item_alias}.source_occurrence_id IS NULL OR
               json_extract(plan.source_json, '$.occurrenceId') = {item_alias}.source_occurrence_id)
          AND json_type(plan.plan_json, '$.executionPlan') = 'object'
          AND (plan.status = 'previewed' OR (
            plan.status = 'stale' AND plan.truncated = 0
            AND json_extract(plan.plan_json, '$.planStatus') IN ('ready', 'noop')
            AND json_extract(plan.plan_json, '$.capabilities.verdict') <> 'capability_gap'
          ))
    )"""


def files_decision_awaiting_analysis_sql(item_alias: str) -> str:
    """Recognize the old subset settlement's premature confirmation projection."""

    decision = native_current_decision_kind_sql(item_alias, distinguish_metadata_correction=True)
    return f"""CASE WHEN {item_alias}.status = 'waiting_confirm'
        AND {item_alias}.stage = 'waiting_confirm' AND {item_alias}.attempts = 0
        AND EXISTS (SELECT 1 FROM media_discoveries d
                    WHERE d.organize_task_id = {item_alias}.task_id)
        AND NOT EXISTS (SELECT 1 FROM conflict_confirmations c
                        WHERE c.item_id = {item_alias}.item_id AND c.status = 'pending')
        AND NOT EXISTS (SELECT 1 FROM manual_execution_items e
                        WHERE e.task_item_id = {item_alias}.item_id)
        AND NOT EXISTS (SELECT 1 FROM task_results r WHERE r.item_id = {item_alias}.item_id)
        AND NOT ({files_plan_for_item_sql(item_alias)})
        THEN {decision} || '_resolved'
    END"""


def task_flow_unfinished_sql(item_alias: str) -> str:
    """Whether this item's parent flow can still own human work."""

    settled = ", ".join(_sql_string(status) for status in sorted(SETTLED_TASK_FLOW_STATUSES))
    return (
        "EXISTS (SELECT 1 FROM tasks owner_task "
        f"WHERE owner_task.task_id = {item_alias}.task_id "
        f"AND owner_task.status NOT IN ({settled}))"
    )


def _native_pending_confirmation_sql(item_alias: str, problem_type: str) -> str:
    """A kernel-managed Task item whose saved four-type decision awaits its
    on-page summary/confirmation.

    The Task engine re-runs the complete zero-mutation analysis after a
    saved decision and parks the exact source at ``waiting_confirm`` once a
    usable plan is ready.  That state is the same required human step the
    legacy chain publishes, but it deliberately creates no Job or child
    recovery Task.  The durable link is either the Task's own Files
    preparation (``media_discoveries.organize_task_id`` with a linked
    Preview) or — for an automatic Task that owns no Files discovery — the
    current ``manual_recovery_preparations`` summary the resident engine
    wrote for this exact TaskItem.  A settled sibling, a different Task or a
    source without its own saved decision therefore never matches.
    """

    return (
        f"({item_alias}.status = 'waiting_confirm' "
        "AND ("
        "EXISTS (SELECT 1 FROM media_discoveries native_ready "
        f"WHERE native_ready.organize_task_id = {item_alias}.task_id "
        "AND native_ready.preview_id IS NOT NULL) "
        "OR EXISTS (SELECT 1 FROM manual_recovery_preparations native_prep "
        f"WHERE native_prep.source_task_id = {item_alias}.task_id "
        f"AND native_prep.source_item_id = {item_alias}.item_id "
        "AND native_prep.current = 1 AND native_prep.status = 'prepared')"
        ") "
        f"AND {native_current_decision_kind_sql(item_alias)} "
        f"= {_sql_string(problem_type)})"
    )


def problem_item_predicate(problem_type: str) -> tuple[str, tuple[object, ...]]:
    """The exact durable predicate of one *business* recovery problem type.

    Kept next to the run document's own problem probes so the view list,
    the Attention union and the per-type file list can never disagree about
    what counts as an outstanding problem.  ``i`` is the ``task_items``
    alias of the caller.

    Only Recognition, Metadata (candidate/correction), Classification and
    Conflict are problem types.  A technical failure -- Provider transport,
    Storage, permission/grant, a missing configuration/source, a partial or
    uncertain effect -- is deliberately *not* one: it is read-only history
    in All/Ended.  Each per-item predicate therefore covers exactly the real
    human situations of that type, all of them backed by persisted rows of
    the same item or its exact persisted recovery chain:

    - a current blocking review of that type (a new business decision);
    - the saved decision that still waits for its explicit safe continuation
      (the same type's required next step, before it really resolved).

    The chain-aware probes below keep the type alive across the whole
    required human journey — saved decision → linked analysis → prepared
    summary — and drop it only when the exact confirmed follow-up already
    took over (or a legal ignore/skip ended the item). Once the parent
    flow ends, its remaining reviews and plans are history, not outstanding
    decisions. A cancellation request or a sibling failure alone does not end the flow.
    A resolver that already recorded its decision must not hide a remaining live blocker
    on the same item: an open review of the type always wins over the
    resolved decision that preceded it.
    """

    saved = _saved_decision_continuation_sql("i")
    native = _native_pending_confirmation_sql("i", problem_type)
    if problem_type == "recognition":
        predicate = (
            "("
            "("
            "EXISTS (SELECT 1 FROM recognition_reviews recog "
            "WHERE recog.item_id = i.item_id AND recog.status = 'pending')"
            " AND i.status IN ('waiting_recognition', 'pending')"
            ")"
            f" OR ({saved} AND i.stage = 'recognition_resolved'"
            " AND NOT EXISTS (SELECT 1 FROM recognition_reviews open_recognition "
            "WHERE open_recognition.item_id = i.item_id"
            " AND open_recognition.status = 'pending'))"
            f" OR ({native})"
            ")"
        )
    elif problem_type == "metadata":
        predicate = (
            "("
            "i.status IN ('waiting_metadata', 'waiting_metadata_correction')"
            " OR (EXISTS (SELECT 1 FROM metadata_reviews meta_reviews "
            "WHERE meta_reviews.item_id = i.item_id AND meta_reviews.status = 'pending')"
            " AND i.status IN ('waiting_metadata', 'waiting_metadata_correction',"
            " 'pending'))"
            " OR (EXISTS (SELECT 1 FROM metadata_corrections meta_corrections "
            "WHERE meta_corrections.item_id = i.item_id "
            "AND meta_corrections.status = 'pending')"
            " AND i.status IN ('waiting_metadata_correction', 'pending'))"
            f" OR ({saved} AND i.stage IN ('metadata_resolved',"
            " 'metadata_correction_resolved')"
            " AND NOT EXISTS (SELECT 1 FROM metadata_reviews open_metadata "
            "WHERE open_metadata.item_id = i.item_id AND open_metadata.status = 'pending')"
            " AND NOT EXISTS (SELECT 1 FROM metadata_corrections open_correction "
            "WHERE open_correction.item_id = i.item_id"
            " AND open_correction.status = 'pending'))"
            f" OR ({native})"
            ")"
        )
    elif problem_type == "classification":
        predicate = (
            "("
            "("
            "EXISTS (SELECT 1 FROM classification_reviews class_reviews "
            "WHERE class_reviews.item_id = i.item_id "
            "AND class_reviews.status = 'pending')"
            " AND i.status IN ('waiting_classification', 'pending')"
            ")"
            f" OR ({saved} AND i.stage = 'classification_resolved'"
            " AND NOT EXISTS (SELECT 1 FROM classification_reviews open_classification "
            "WHERE open_classification.item_id = i.item_id"
            " AND open_classification.status = 'pending'))"
            f" OR ({native})"
            ")"
        )
    elif problem_type == "conflict":
        predicate = (
            "("
            "("
            "EXISTS (SELECT 1 FROM conflict_confirmations conflict "
            "WHERE conflict.item_id = i.item_id AND conflict.status = 'pending')"
            " AND i.status IN ('waiting_confirm', 'pending')"
            ")"
            f" OR ({saved} AND i.stage = 'conflict_resolved'"
            " AND NOT EXISTS (SELECT 1 FROM conflict_confirmations open_conflict "
            "WHERE open_conflict.item_id = i.item_id"
            " AND open_conflict.status = 'pending'))"
            f" OR ({native})"
            ")"
        )
    else:
        raise ValueError("run problem item type is invalid")
    return (
        f"({task_flow_unfinished_sql('i')} AND {predicate})",
        (),
    )


def summary_step_owed_sql(item_alias: str) -> str:
    """The exact same item still owes its summary/confirmation step.

    The step exists only for the item's own admitted retry: its analysis
    has to have produced a usable plan for this same Task — a Files
    preparation with a Preview, or the automatic summary the resident engine
    wrote — and no confirmed summary may have taken over yet.  A failed or
    still-running analysis, an ignored item and a confirmed summary all end
    it.
    """

    analysis_settled = (
        "(EXISTS (SELECT 1 FROM media_discoveries native_ready "
        f"WHERE native_ready.organize_task_id = {item_alias}.task_id "
        "AND native_ready.preview_id IS NOT NULL) "
        "OR EXISTS (SELECT 1 FROM manual_recovery_preparations native_summary "
        f"WHERE native_summary.source_task_id = {item_alias}.task_id "
        f"AND native_summary.source_item_id = {item_alias}.item_id))"
    )
    confirmed = _recovery_handoff_state_sql(item_alias)
    return (
        f"{item_alias}.status = 'pending' "
        f"AND {item_alias}.stage = 'task_retry_requested' "
        "AND (EXISTS (SELECT 1 FROM manual_execution_items source_execution_item "
        f"WHERE source_execution_item.task_id = {item_alias}.task_id "
        f"AND source_execution_item.task_item_id = {item_alias}.item_id) "
        "OR EXISTS (SELECT 1 FROM operations_run_display source_definition_run "
        f"WHERE source_definition_run.task_id = {item_alias}.task_id "
        "AND source_definition_run.origin_definition_id IS NOT NULL)) "
        f"AND {analysis_settled} "
        f"AND COALESCE({confirmed}, '') <> 'confirmed'"
    )


def _typed_problem_exists(problem_type: str) -> str:
    """The exact Task-level existence probe of one business problem type.

    It binds the same per-item predicate the type's file list uses, so the
    Attention union, the type list total and the type file count are one
    fact.  ``task_items`` remains the driving identity, so an attachment
    step is never counted as its own problem file.
    """

    predicate = problem_item_predicate(problem_type)[0]
    task_identity = "COALESCE(runs.linked_task_id, runs.transfer_task_id, runs.anchor_id)"
    return (
        "EXISTS (SELECT 1 FROM task_items problem_items "
        f"WHERE problem_items.task_id = {task_identity} AND "
        + predicate.replace("i.", "problem_items.")
        + ")"
    )
