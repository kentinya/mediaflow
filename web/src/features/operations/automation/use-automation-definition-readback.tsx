import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  AutomationActiveConfigurationModel,
  AutomationDefinitionDocumentModel,
  AutomationDefinitionModel,
  AutomationDefinitionsPage,
} from "../../../entities/operations/automation";
import {
  fetchAutomationTaskDefinitionRow,
  type AutomationDefinitionsRead,
} from "../../../shared/api/automation-api";
import { authStore } from "../../../shared/api/auth-store";
import {
  INVENTORY_HIGHLIGHT_MS,
  locateInventoryRow,
} from "../../../shared/ui/inventory-row-feedback";
import { useInventoryReadback } from "../../../shared/ui/inventory-readback";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { AutomationReadbackNotice } from "./AutomationReadbackNotice";
import { sameActiveConfiguration } from "./automation-active-configuration";
import { automationListQueryKey } from "./automation-query";
import { COMMAND_TIMEOUT_MESSAGE } from "./automation-receipt";
import type { useAutomationDefinitions } from "./use-automation-definitions";

export type ReadBackDefinition = Pick<
  AutomationDefinitionDocumentModel,
  "id" | "name" | "enabled"
> &
  Partial<AutomationDefinitionDocumentModel>;

type SaveReadbackAction = "create" | "edit" | "copy";

interface AutomationListReadbackMeta {
  readonly kind: "save" | "remove" | "runonce";
  readonly sequence: number;
  readonly definition?: ReadBackDefinition;
  readonly action?: SaveReadbackAction;
  readonly matchedMessage?: string;
  readonly sourceId?: string | null;
  readonly removalFocus?: boolean;
  readonly focusId?: string;
}

function matchesReadBack(
  current: AutomationDefinitionDocumentModel,
  expected: ReadBackDefinition,
) {
  return Object.entries(expected).every(
    ([field, value]) =>
      current[field as keyof AutomationDefinitionDocumentModel] === value,
  );
}

export function useAutomationDefinitionReadback({
  token,
  authGeneration,
  definitions,
  copySourceReadbackRef,
  showSaveFeedback,
}: {
  readonly token: string | null;
  readonly authGeneration: number;
  readonly definitions: Pick<
    ReturnType<typeof useAutomationDefinitions>,
    "listQuery" | "definitionsQueryKey"
  >;
  readonly copySourceReadbackRef: RefObject<string | null>;
  readonly showSaveFeedback: (
    message: string,
    tone?: "error" | "warning",
  ) => void;
}) {
  const { listQuery, definitionsQueryKey } = definitions;
  const queryClient = useQueryClient();
  const [highlightedDefinitionId, setHighlightedDefinitionId] = useState<
    string | null
  >(null);
  const savedRowFocusRef = useRef<string | null>(null);
  const [savedRowFocusRequest, setSavedRowFocusRequest] = useState(0);
  const [supplementedDefinitions, setSupplementedDefinitions] = useState<
    Readonly<
      Record<
        string,
        {
          readonly item: AutomationDefinitionModel;
          readonly activeConfiguration: AutomationActiveConfigurationModel | null;
        }
      >
    >
  >({});
  const [savedPlacement, setSavedPlacement] = useState<{
    readonly id: string;
    readonly action: SaveReadbackAction;
    readonly sourceId: string | null;
    readonly sourceVisible: boolean;
    readonly sourceRemoved: boolean;
    readonly activeConfiguration: AutomationActiveConfigurationModel | null;
  } | null>(null);
  const [listReadbackMeta, setListReadbackMeta] =
    useState<AutomationListReadbackMeta | null>(null);
  const listReadbackMetaRef = useRef<AutomationListReadbackMeta | null>(null);
  const appliedListReadbackRef = useRef(0);
  const readbackSequenceRef = useRef(0);
  const pendingListReadRef = useRef<Promise<void> | null>(null);
  const saveHandoffSequenceRef = useRef(0);
  const [pagedSaveReadback, setPagedSaveReadback] = useState<{
    readonly definition: ReadBackDefinition;
    readonly action: SaveReadbackAction;
    readonly matchedMessage?: string;
    readonly sourceId?: string | null;
    readonly sequence: number;
  } | null>(null);
  const [pagedSaveReadbackChecking, setPagedSaveReadbackChecking] =
    useState(false);
  const startListReadEarly = useCallback(() => {
    if (token === null) return;
    const key = definitionsQueryKey;
    pendingListReadRef.current = queryClient
      .refetchQueries({ queryKey: key, exact: true })
      .then(
        () => undefined,
        () => undefined,
      );
  }, [definitionsQueryKey, queryClient, token]);

  const readAutomationListSnapshot =
    useCallback(async (): Promise<AutomationDefinitionsPage> => {
      if (token === null) throw new Error("automation readback unavailable");
      const key = definitionsQueryKey;
      const pending = pendingListReadRef.current;
      pendingListReadRef.current = null;
      if (pending !== null) await pending.catch(() => undefined);
      else
        await queryClient
          .refetchQueries({ queryKey: key, exact: true })
          .catch(() => undefined);
      const queryState = queryClient.getQueryState(key);
      const cached = queryClient.getQueryData<{
        readonly pages?: readonly AutomationDefinitionsRead[];
      }>(key);
      const rawPages = cached?.pages ?? [];
      if (
        queryState?.status === "error" ||
        rawPages.length === 0 ||
        rawPages.some((page) => !page.ok)
      ) {
        throw new Error("automation readback unavailable");
      }
      const first = rawPages[0];
      if (first === undefined || !first.ok) {
        throw new Error("automation readback unavailable");
      }
      const base = first.model.activeConfiguration;
      if (
        !rawPages.every(
          (page) =>
            page.ok &&
            sameActiveConfiguration(page.model.activeConfiguration, base),
        )
      ) {
        throw new Error("automation readback unavailable");
      }
      const pages = rawPages.map(
        (page) =>
          (page as Extract<AutomationDefinitionsRead, { ok: true }>).model,
      );
      const items = new Map(
        pages.flatMap((page) =>
          page.items.map((item) => [item.document.id, item] as const),
        ),
      );
      return {
        ...first.model,
        items: [...items.values()],
        nextCursor: pages.at(-1)?.nextCursor ?? null,
        previousCursor: null,
      };
    }, [definitionsQueryKey, queryClient, token]);

  const listReadback = useInventoryReadback<AutomationDefinitionsPage>({
    scopeKey: `${token ?? ""}|${authStore.getGeneration()}|automation`,
    read: readAutomationListSnapshot,
    accept: () => listReadbackMetaRef.current !== null,
  });
  const listReadbackStart = listReadback.start;
  const listReadbackExitCompleteMark = listReadback.exitCompleteMark;
  const listReadbackRetry = listReadback.retry;
  const listReadbackReset = listReadback.reset;
  const resetListReadbackState = useCallback(() => {
    setSupplementedDefinitions({});
    setSavedPlacement(null);
    setHighlightedDefinitionId(null);
    setListReadbackMeta(null);
    listReadbackMetaRef.current = null;
    appliedListReadbackRef.current = 0;
    pendingListReadRef.current = null;
    listReadbackReset();
  }, [listReadbackReset]);
  useEffect(
    () => resetListReadbackState,
    [authGeneration, resetListReadbackState, token],
  );

  const startAutomationReadback = useCallback(
    (meta: Omit<AutomationListReadbackMeta, "sequence">) => {
      const sequence = ++readbackSequenceRef.current;
      const full: AutomationListReadbackMeta = { ...meta, sequence };
      listReadbackMetaRef.current = full;
      setListReadbackMeta(full);
      appliedListReadbackRef.current = 0;
      listReadbackStart();
      listReadbackExitCompleteMark();
    },
    [listReadbackExitCompleteMark, listReadbackStart],
  );

  const refreshDefinitionRead = useCallback(() => {
    setSavedPlacement(null);
    setHighlightedDefinitionId(null);
    setSupplementedDefinitions({});
    void queryClient.invalidateQueries({ queryKey: [automationListQueryKey] });
  }, [queryClient]);

  // At eight seconds the current inventory is read at once. The timeout
  // statement waits for the card's exit callback, so it is never painted over
  // the still-visible form.
  const onSaveTimeoutRead = useCallback(() => {
    // The timeout is this save's final conclusion: it takes the feedback handoff
    // from every older save. Any older list, identity or manual read which
    // resolves later must not replace the timeout statement or its highlight.
    saveHandoffSequenceRef.current += 1;
    listReadbackReset();
    setListReadbackMeta(null);
    listReadbackMetaRef.current = null;
    setPagedSaveReadback(null);
    refreshDefinitionRead();
  }, [listReadbackReset, refreshDefinitionRead]);
  const onSaveTimedOut = useCallback(() => {
    showSaveFeedback(COMMAND_TIMEOUT_MESSAGE, "warning");
  }, [showSaveFeedback]);

  // The reconciled row mark is bounded like the toast: it names the row while
  // the operator reads the reconciliation notice, then drops away.
  useEffect(() => {
    if (highlightedDefinitionId === null) return;
    const timer = window.setTimeout(() => {
      setHighlightedDefinitionId(null);
    }, INVENTORY_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlightedDefinitionId]);

  function savedResultLabel(
    action: SaveReadbackAction,
    definition: ReadBackDefinition,
  ): string {
    if (action === "create") {
      return definition.enabled
        ? `已创建并启用「${definition.name}」`
        : `已创建「${definition.name}」，保存时停用`;
    }
    if (action === "copy") {
      return `已保存停用副本「${definition.name}」`;
    }
    return `已保存「${definition.name}」，保存时${
      definition.enabled ? "启用" : "停用"
    }`;
  }

  function savedSuccessMessage(
    action: SaveReadbackAction,
    definition: ReadBackDefinition,
  ): string {
    if (action === "create") {
      return definition.enabled
        ? `已创建并启用「${definition.name}」。`
        : `已创建「${definition.name}」，当前停用。`;
    }
    if (action === "copy") {
      return `已保存停用副本「${definition.name}」。`;
    }
    return `已保存「${definition.name}」，当前${
      definition.enabled ? "启用" : "停用"
    }。`;
  }

  /**
   * Finish the save handoff from the one current readback already requested by
   * the first confirmed reply. A peer change, removal or failed read is never
   * presented as the save's present value.
   */
  async function applyMatchedSave(
    definition: ReadBackDefinition,
    action: SaveReadbackAction,
    current: AutomationDefinitionDocumentModel,
    matchedMessage: string | undefined,
    model: AutomationDefinitionsPage,
    sourceId: string | null,
    sequence: number,
    suppressMark = false,
  ) {
    if (sequence !== saveHandoffSequenceRef.current) return;
    const active = model.activeConfiguration;
    const rows = model.items.map((item) => item.document);
    let sourceVisible = false;
    let sourceRemoved = false;
    if (action === "copy" && sourceId !== null) {
      if (rows.some((row) => row.id === sourceId)) {
        sourceVisible = true;
      } else {
        try {
          const source = await fetchAutomationTaskDefinitionRow(
            token,
            sourceId,
          );
          if (sequence !== saveHandoffSequenceRef.current) return;
          if (
            source.ok &&
            source.model.definition.definitionState === "active" &&
            sameActiveConfiguration(source.model.activeConfiguration, active)
          ) {
            sourceVisible = false;
            sourceRemoved = false;
          } else if (!source.ok && source.failure.kind === "not_found") {
            sourceRemoved = true;
          } else if (
            source.ok &&
            source.model.definition.definitionState === "historical"
          ) {
            sourceRemoved = true;
          }
        } catch {
          sourceVisible = false;
          sourceRemoved = false;
        }
      }
    }
    if (suppressMark) {
      setSavedPlacement(null);
      setHighlightedDefinitionId(null);
      savedRowFocusRef.current = current.id;
      setSavedRowFocusRequest((value) => value + 1);
    } else {
      setSavedPlacement((previous) => {
        if (
          action === "edit" &&
          previous?.id === current.id &&
          previous.action === "copy"
        ) {
          return { ...previous, activeConfiguration: active };
        }
        return {
          id: current.id,
          action,
          sourceId,
          sourceVisible,
          sourceRemoved,
          activeConfiguration: active,
        };
      });
      setHighlightedDefinitionId(current.id);
      savedRowFocusRef.current = current.id;
      setSavedRowFocusRequest((value) => value + 1);
    }
    showSaveFeedback(matchedMessage ?? savedSuccessMessage(action, definition));
  }

  /**
   * Finish the save handoff from the one current readback already requested by
   * the first confirmed reply. A peer change, removal or failed read is never
   * presented as the save's present value.
   */
  async function completeSaveHandoff(
    definition: ReadBackDefinition,
    action: SaveReadbackAction,
    matchedMessage?: string,
    sequence?: number,
    sourceId: string | null = null,
    suppressMark = false,
  ) {
    if (sequence !== undefined && sequence !== saveHandoffSequenceRef.current)
      return;
    setPagedSaveReadback(null);
    const model = listQuery.data?.ok === true ? listQuery.data.model : null;
    const baseCurrent =
      model?.items.find((row) => row.document.id === definition.id)?.document ??
      null;
    const supplement = supplementedDefinitions[definition.id];
    const current =
      baseCurrent ??
      (supplement !== undefined &&
      model !== null &&
      sameActiveConfiguration(
        supplement.activeConfiguration,
        model.activeConfiguration,
      )
        ? supplement.item.document
        : null);
    if (listQuery.isError || listQuery.data?.ok !== true) {
      setHighlightedDefinitionId(null);
      setSavedPlacement(null);
      showSaveFeedback(
        matchedMessage ?? savedSuccessMessage(action, definition),
      );
      return;
    }
    if (current === null) {
      if (
        sequence !== undefined &&
        model?.nextCursor !== null &&
        model?.nextCursor !== undefined
      ) {
        await verifyUnloadedSaveHandoff(
          definition,
          action,
          matchedMessage,
          sequence,
          sourceId,
          suppressMark,
        );
        return;
      }
      setHighlightedDefinitionId(null);
      setSavedPlacement(null);
      showSaveFeedback(
        `${savedResultLabel(action, definition)}；当前不在任务列表。`,
        "warning",
      );
      return;
    }
    if (matchesReadBack(current, definition)) {
      if (sequence === undefined || model === null) return;
      await applyMatchedSave(
        definition,
        action,
        current,
        matchedMessage,
        model,
        sourceId,
        sequence,
        suppressMark,
      );
      return;
    }
    setHighlightedDefinitionId(null);
    setSavedPlacement(null);
    showSaveFeedback(
      action === "copy"
        ? `${savedResultLabel(action, definition)}；设置随后有变，当前为「${current.name}」，上限 ${current.itemLimit}，已${current.enabled ? "启用" : "停用"}。`
        : `${savedResultLabel(action, definition)}；当前为「${current.name}」，已${
            current.enabled ? "启用" : "停用"
          }。`,
      "warning",
    );
  }

  /** Verify and supplement a saved row the bounded list read has not loaded yet. */
  async function verifyUnloadedSaveHandoff(
    definition: ReadBackDefinition,
    action: SaveReadbackAction,
    matchedMessage?: string,
    sequence?: number,
    sourceId: string | null = null,
    suppressMark = false,
  ) {
    const result = await fetchAutomationTaskDefinitionRow(token, definition.id);
    if (sequence !== undefined && sequence !== saveHandoffSequenceRef.current)
      return;
    const model = listQuery.data?.ok === true ? listQuery.data.model : null;
    if (
      result.ok &&
      result.model.definition.definitionState === "active" &&
      (model === null ||
        sameActiveConfiguration(
          result.model.activeConfiguration,
          model.activeConfiguration,
        ))
    ) {
      const current = result.model.definition.document;
      if (matchesReadBack(current, definition)) {
        setPagedSaveReadback(null);
        setSupplementedDefinitions((previous) => ({
          ...previous,
          [current.id]: {
            item: result.model.definition,
            activeConfiguration: result.model.activeConfiguration,
          },
        }));
        if (model !== null) {
          await applyMatchedSave(
            definition,
            action,
            current,
            matchedMessage,
            {
              ...model,
              items: [...model.items, result.model.definition],
            },
            sourceId,
            sequence ?? saveHandoffSequenceRef.current,
            suppressMark,
          );
        }
        return;
      }
      setPagedSaveReadback(null);
      setHighlightedDefinitionId(null);
      setSavedPlacement(null);
      showSaveFeedback(
        action === "copy"
          ? `${savedResultLabel(action, definition)}；设置随后有变，当前为「${current.name}」，上限 ${current.itemLimit}，已${current.enabled ? "启用" : "停用"}。`
          : `${savedResultLabel(action, definition)}；当前为「${current.name}」，已${
              current.enabled ? "启用" : "停用"
            }。`,
        "warning",
      );
      return;
    }
    setHighlightedDefinitionId(null);
    if (result.ok) {
      if (
        result.model.definition.definitionState === "active" &&
        model !== null &&
        !sameActiveConfiguration(
          result.model.activeConfiguration,
          model.activeConfiguration,
        )
      ) {
        setPagedSaveReadback(null);
        showSaveFeedback(
          `${savedResultLabel(action, definition)}；任务列表已更新，请重新读取清单核对。`,
          "warning",
        );
        refreshDefinitionRead();
        return;
      }
      setPagedSaveReadback(null);
      setSavedPlacement(null);
      showSaveFeedback(
        `${savedResultLabel(action, definition)}；当前不在任务列表。`,
        "warning",
      );
      return;
    }
    if (sequence === undefined) return;
    setPagedSaveReadback({
      definition,
      action,
      matchedMessage,
      sourceId,
      sequence,
    });
    showSaveFeedback(matchedMessage ?? savedSuccessMessage(action, definition));
  }

  async function retryPagedSaveReadback() {
    const pending = pagedSaveReadback;
    if (pending === null || pagedSaveReadbackChecking) return;
    setPagedSaveReadbackChecking(true);
    try {
      await queryClient.refetchQueries({
        queryKey: definitionsQueryKey,
        exact: true,
        type: "active",
      });
      await verifyUnloadedSaveHandoff(
        pending.definition,
        pending.action,
        pending.matchedMessage,
        pending.sequence,
        copySourceReadbackRef.current,
      );
    } finally {
      setPagedSaveReadbackChecking(false);
    }
  }

  function markDefinitionReadBack(
    definition: ReadBackDefinition,
    action: SaveReadbackAction,
    matchedMessage?: string,
    sourceId: string | null = null,
  ) {
    saveHandoffSequenceRef.current += 1;
    setSavedPlacement((previous) =>
      action === "edit" && previous?.id === definition.id ? previous : null,
    );
    setHighlightedDefinitionId(null);
    setSupplementedDefinitions({});
    showSaveFeedback(matchedMessage ?? savedSuccessMessage(action, definition));
    startAutomationReadback({
      kind: "save",
      definition,
      action,
      matchedMessage,
      sourceId,
    });
  }

  const handleSaveConfirmed = useCallback(() => {
    startListReadEarly();
  }, [startListReadEarly]);
  useLayoutEffect(() => {
    if (
      listReadbackMeta === null ||
      !listReadback.exitComplete ||
      listReadback.phase !== "done" ||
      listReadback.result === null
    ) {
      return;
    }
    if (
      listReadbackMeta.kind !== "save" ||
      appliedListReadbackRef.current === listReadbackMeta.sequence
    )
      return;
    appliedListReadbackRef.current = listReadbackMeta.sequence;
    const meta = listReadbackMeta;
    if (meta.kind === "save" && meta.definition && meta.action) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Apply the settled readback before painting the published inventory.
      void completeSaveHandoff(
        meta.definition,
        meta.action,
        meta.matchedMessage,
        meta.sequence,
        meta.sourceId ?? null,
        listReadback.recovered,
      );
      return;
    }
    // The handoff uses the list in the same render as the completed read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    listReadback.exitComplete,
    listReadback.phase,
    listReadback.recovered,
    listReadback.result,
    listReadbackMeta,
  ]);
  const listReadbackActive =
    listReadbackMeta !== null &&
    listReadback.exitComplete &&
    listReadback.phase !== "idle";
  const listReadbackFailed =
    listReadbackActive && listReadback.phase === "failed";
  const listReadbackVisible =
    listReadbackActive &&
    (listReadbackFailed ||
      (listReadback.phase === "reading" && listReadback.showWaiting));
  const listReadbackBlocking = listReadback.blockInteractions;
  const displayDefinitionItems = useCallback(
    (definitionsPage: AutomationDefinitionsPage | null) => {
      if (definitionsPage === null) return [];
      const map = new Map<string, AutomationDefinitionModel>();
      for (const item of definitionsPage.items) {
        map.set(item.document.id, item);
      }
      for (const [id, extra] of Object.entries(supplementedDefinitions)) {
        if (
          !map.has(id) &&
          sameActiveConfiguration(
            extra.activeConfiguration,
            definitionsPage.activeConfiguration,
          )
        ) {
          map.set(id, extra.item);
        }
      }
      const items = Array.from(map.values()).sort((left, right) =>
        left.document.id < right.document.id
          ? -1
          : left.document.id > right.document.id
            ? 1
            : 0,
      );
      const placement =
        savedPlacement !== null &&
        sameActiveConfiguration(
          savedPlacement.activeConfiguration,
          definitionsPage.activeConfiguration,
        )
          ? savedPlacement
          : null;
      if (placement === null) return items;
      const target = items.find((item) => item.document.id === placement.id);
      if (target === undefined) return items;
      const rest = items.filter((item) => item !== target);
      if (placement.action === "create") return [target, ...rest];
      if (
        placement.action === "copy" &&
        placement.sourceVisible &&
        placement.sourceId !== null
      ) {
        const sourceIndex = rest.findIndex(
          (item) => item.document.id === placement.sourceId,
        );
        if (sourceIndex >= 0) {
          return [
            ...rest.slice(0, sourceIndex + 1),
            target,
            ...rest.slice(sourceIndex + 1),
          ];
        }
        return [...rest, target];
      }
      if (
        placement.action === "copy" &&
        !placement.sourceRemoved &&
        placement.sourceId !== null
      ) {
        return [...rest, target];
      }
      return items;
    },
    [savedPlacement, supplementedDefinitions],
  );
  const region = listReadbackVisible ? (
    <div className="mf-count-section" aria-label="自动化任务列表">
      <div className="mf-rules-state" role="status">
        <StatusBanner
          variant={listReadbackFailed ? "error" : "info"}
          title={listReadbackFailed ? "清单读取失败" : "正在读回清单"}
        >
          <p>
            {listReadbackFailed
              ? "本次操作结果已确认；当前清单没有读回。"
              : "正在读取本次操作后的当前自动化任务清单。"}
          </p>
          {listReadbackFailed && (
            <div className="mf-actions">
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={listReadbackRetry}
              >
                重新读取
              </button>
            </div>
          )}
        </StatusBanner>
      </div>
    </div>
  ) : null;

  const notice =
    pagedSaveReadback !== null ? (
      <AutomationReadbackNotice
        title="清单读取失败"
        message="本次保存结果已确认；当前任务清单没有读回。"
        retryLabel="重新读取"
        refreshing={pagedSaveReadbackChecking}
        onRetry={() => void retryPagedSaveReadback()}
      />
    ) : null;

  const completedAction =
    listReadbackActive &&
    listReadback.phase === "done" &&
    listReadback.result !== null &&
    listReadbackMeta.kind !== "save"
      ? listReadbackMeta
      : null;
  const focusSavedRow = useCallback(() => {
    const id = savedRowFocusRef.current;
    if (id === null) return;
    const row =
      Array.from(
        document.querySelectorAll<HTMLTableRowElement>(
          "[data-automation-definition-row]",
        ),
      ).find((candidate) => candidate.dataset.automationDefinitionRow === id) ??
      null;
    if (row === null) return;
    savedRowFocusRef.current = null;
    const entry =
      document.getElementById(`automation-edit-entry-${id}`) ??
      row.querySelector<HTMLElement>("[data-automation-edit-entry]");
    window.requestAnimationFrame(() => locateInventoryRow(row, entry));
  }, []);

  return {
    startListReadEarly,
    startAutomationReadback,
    completedAction,
    listReadbackVisible,
    listReadbackFailed,
    listReadbackBlocking,
    region,
    notice,
    displayDefinitionItems,
    focusSavedRow,
    savedRowFocusRequest,
    highlightedDefinitionId,
    refreshDefinitionRead,
    handleSaveConfirmed,
    onSaveTimeoutRead,
    onSaveTimedOut,
    markDefinitionReadBack,
  };
}
