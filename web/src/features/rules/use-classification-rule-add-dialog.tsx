import { useEffect, useRef, useState, type RefObject } from "react";
import {
  WORKSPACE_CARD_EXIT_MS,
  prefersReducedMotion,
} from "../../shared/ui/modal-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { ClassificationRuleEditor } from "./ClassificationRuleEditor";
import {
  buildClassificationRule,
  cloneRule,
  resultOfRule,
  TEMPLATES,
  type RuleRow,
} from "./classification-rule-draft";

export function useClassificationRuleAddDialog({
  rules,
  disabled,
  addButtonRef,
  write,
  onSubdialogChange,
  onDraftRuleAdded,
}: {
  readonly rules: readonly RuleRow[];
  readonly disabled: boolean;
  readonly addButtonRef: RefObject<HTMLButtonElement | null>;
  readonly write: (rules: readonly RuleRow[]) => void;
  readonly onSubdialogChange: (open: boolean) => void;
  readonly onDraftRuleAdded: (name: string) => void;
}) {
  const subdialogRef = useRef<HTMLDivElement | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogClosing, setDialogClosing] = useState(false);
  const [preset, setPreset] = useState<string>("blank");
  const [candidate, setCandidate] = useState<RuleRow | null>(null);
  const [candidateBaseline, setCandidateBaseline] = useState<RuleRow | null>(
    null,
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discardButtonRef = useRef<HTMLButtonElement | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const dialogTimer = useRef<number | null>(null);
  const noIssues = new Map<string, string>();
  useEffect(
    () => () => {
      if (dialogTimer.current !== null)
        window.clearTimeout(dialogTimer.current);
      onSubdialogChange(false);
    },
    [onSubdialogChange],
  );
  useEffect(() => {
    onSubdialogChange(dialogOpen);
  }, [dialogOpen, onSubdialogChange]);

  const seedCandidate = (nextPreset: string) => {
    const next = buildClassificationRule(nextPreset, rules);
    setCandidate(next);
    setCandidateBaseline(next === null ? null : cloneRule(next));
    setConfirmDiscard(false);
  };

  const openAddDialog = () => {
    setPreset("blank");
    seedCandidate("blank");
    setDialogError(null);
    setDialogClosing(false);
    setDialogOpen(true);
  };

  const candidateDirty =
    candidate !== null &&
    candidateBaseline !== null &&
    JSON.stringify(candidate) !== JSON.stringify(candidateBaseline);

  const finishCloseAddDialog = () => {
    setDialogOpen(false);
    setDialogClosing(false);
    setDialogError(null);
    setConfirmDiscard(false);
    setCandidate(null);
    setCandidateBaseline(null);
    window.setTimeout(() => addButtonRef.current?.focus(), 0);
  };

  const closeAddDialog = (force = false) => {
    if (dialogClosing) return;
    // Closing a card that owns an edited candidate asks for the same explicit
    // discard decision as the outer form; Add and Cancel are deliberate.
    if (!force && candidateDirty) {
      setConfirmDiscard(true);
      return;
    }
    if (prefersReducedMotion()) {
      finishCloseAddDialog();
      return;
    }
    setDialogClosing(true);
    dialogTimer.current = window.setTimeout(() => {
      dialogTimer.current = null;
      finishCloseAddDialog();
    }, WORKSPACE_CARD_EXIT_MS);
  };

  const choosePreset = (nextPreset: string) => {
    setPreset(nextPreset);
    seedCandidate(nextPreset);
    setDialogError(null);
  };

  const addRule = (keepOpen: boolean) => {
    if (candidate === null) {
      setDialogError("请选择一种创建方式");
      return;
    }
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    if (id === "") {
      setDialogError("规则 ID 不能为空");
      return;
    }
    if (rules.some((rule) => String(rule.id) === id)) {
      setDialogError("规则 ID 已存在；请修改后再添加");
      return;
    }
    const next = cloneRule(candidate);
    next.id = id;
    const newRules = [...rules, next];
    write(newRules);
    onDraftRuleAdded(
      typeof next.name === "string" && next.name !== "" ? next.name : id,
    );
    if (keepOpen) {
      const nextCandidate = buildClassificationRule(preset, newRules);
      if (
        nextCandidate &&
        resultOfRule(candidate).groupByCatalogPrefix === true
      ) {
        nextCandidate.result = {
          ...resultOfRule(nextCandidate),
          groupByCatalogPrefix: true,
        };
      }
      setCandidate(nextCandidate);
      setCandidateBaseline(
        nextCandidate === null ? null : cloneRule(nextCandidate),
      );
      setConfirmDiscard(false);
      setDialogError(null);
      window.setTimeout(() => {
        subdialogRef.current
          ?.querySelector<HTMLElement>('input[type="radio"]:checked')
          ?.focus();
      }, 0);
      return;
    }
    closeAddDialog(true);
  };

  // Sub-dialog keyboard behavior: Escape closes only this smaller card and Tab
  // stays inside it. The outer card suspends its own Escape through the
  // onSubdialogChange signal.
  useEffect(() => {
    if (!dialogOpen) return;
    if (confirmDiscard) {
      discardButtonRef.current?.focus();
      return;
    }
    subdialogRef.current
      ?.querySelector<HTMLElement>('input[type="radio"]:checked')
      ?.focus();
  }, [dialogOpen, confirmDiscard]);

  const addDialog =
    dialogOpen && candidate !== null ? (
      <div
        className={`mf-rules-subdialog-layer${dialogClosing ? " mf-modal-layer-exiting" : ""}`}
        data-workspace-card-exit="true"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeAddDialog();
        }}
      >
        <div className="mf-rules-subdialog-backdrop" aria-hidden="true" />
        <div
          className="mf-rules-subdialog mf-classification-add-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mf-rules-add-rule-title"
          ref={subdialogRef}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeAddDialog();
              return;
            }
            if (event.key !== "Tab") return;
            const focusables = Array.from(
              subdialogRef.current?.querySelectorAll<HTMLElement>(
                'button:not(:disabled), input:not(:disabled):not([type=radio]:not(:checked)), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
              ) ?? [],
            ).filter((element) => element.offsetParent !== null);
            if (focusables.length === 0) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (
              event.shiftKey &&
              (document.activeElement === first ||
                !subdialogRef.current?.contains(document.activeElement))
            ) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }}
        >
          <header className="mf-rules-subdialog-head">
            <div>
              <h3 id="mf-rules-add-rule-title">添加规则</h3>
            </div>
            <button
              type="button"
              aria-label="关闭添加规则"
              onClick={() => closeAddDialog()}
            >
              ×
            </button>
          </header>
          <ScrollRegion
            className="mf-rules-subdialog-body"
            frameClassName="mf-rules-subdialog-body-frame"
            axis="y"
            label="添加规则表单，可滚动"
            focusable
          >
            <details className="mf-classification-disclosure">
              <summary>使用现有模板</summary>
              <div className="mf-rules-template-set">
                <button
                  type="button"
                  data-preset="blank"
                  className="mf-rules-preset"
                  aria-pressed={preset === "blank"}
                  aria-label="空白规则"
                  onClick={() => choosePreset("blank")}
                >
                  <strong>空白规则</strong>
                  <small>自行填写条件和目录</small>
                </button>
                {TEMPLATES.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    data-preset={template.id}
                    className="mf-rules-preset"
                    aria-pressed={preset === template.id}
                    aria-label={template.name}
                    onClick={() => choosePreset(template.id)}
                  >
                    <strong>{template.name}</strong>
                    <small>
                      {template.summary} · 相对目录：{template.path}
                    </small>
                  </button>
                ))}
              </div>
            </details>
            <ClassificationRuleEditor
              rule={candidate}
              disabled={disabled}
              issues={noIssues}
              issuePrefix=""
              onChange={(mutate) =>
                setCandidate((current) =>
                  current === null ? current : mutate(current),
                )
              }
            />
            {dialogError ? (
              <p className="mf-rules-field-error" role="alert">
                {dialogError}
              </p>
            ) : null}
          </ScrollRegion>
          <footer className="mf-rules-subdialog-footer">
            {confirmDiscard ? (
              <>
                <p className="mf-rules-subdialog-discard-copy" role="alert">
                  这条规则尚未添加。
                </p>
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  ref={discardButtonRef}
                  onClick={() => setConfirmDiscard(false)}
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  className="mf-button mf-button-primary"
                  onClick={() => closeAddDialog(true)}
                >
                  放弃并关闭
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  onClick={() => closeAddDialog()}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  onClick={() => addRule(true)}
                  disabled={disabled || dialogClosing}
                >
                  添加并继续
                </button>
                <button
                  type="button"
                  className="mf-button mf-button-primary"
                  onClick={() => addRule(false)}
                  disabled={disabled || dialogClosing}
                >
                  添加
                </button>
              </>
            )}
          </footer>
        </div>
      </div>
    ) : null;
  return { openAddDialog, addDialog };
}
