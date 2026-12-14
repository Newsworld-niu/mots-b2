import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, Repeat, RotateCcw, Sparkles, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ready, useAiConfig } from "../../ai/config";
import { checkRewrite } from "../../ai/tasks";
import { checkGrammarEquivalence } from "../../ai/tasks/writing";
import { fillParts } from "../../lib/drill-fill";
import {
  answerOf,
  checkTyped,
  explainOrthographyError,
  findPitfallById,
  findRuleByTag,
  fullOf,
  grammarTokenOverlap,
  joinOrderTokens,
  orderRight,
  resolveTag,
  sectionForTag,
  shuffled,
  stripGrammarMarks,
  tagLabel,
  type ChoiceDrill,
  type Drill,
  type FixDrill,
  type GrammarData,
  type GrammarPoint,
  type OrderDrill,
  type TransformDrill,
  type TypeDrill,
} from "../../lib/grammar";
import { useKeys } from "../../lib/keys";
import { useNavGuard } from "../../lib/nav-guard";
import { go, useLocation } from "../../lib/router";
import { cue } from "../../lib/sound";
import { hashSeed, shuffle } from "../../lib/text";
import { ESSAY_TAG, shouldAmendRewrite, skipDrill } from "../../store/grammar";
import { Rating } from "../../store/srs";
import { store, useStore } from "../../store/store";
import { AccentKeys } from "../../ui/AccentKeys";
import { confirmAction } from "../../ui/ConfirmSheet";
import { Speak } from "../../ui/Speak";
import { gradeRound, sectionHref, tagBadge, useNextKeys, type Answered, type Graded, type Pending, type Result, type RunSpec, type Step } from "./helpers";
import { FormulaBlock, MixedGrammarText, PitfallList, RichGrammarText, RuleBody } from "./RichGrammar";

/** Leave the round for the point page at the rule a drill trains (asks first while the round is unfinished). */
const OpenRuleContext = createContext<((point: GrammarPoint, g: string | undefined) => void) | null>(null);

export function Session({
  data,
  run,
  onRestart,
  onExit,
}: {
  data: GrammarData;
  run: RunSpec;
  /** Start another round in place of this one (retry the mistakes, or 再来一轮). */
  onRestart: (spec: RunSpec) => void;
  onExit: () => void;
}) {
  const initial = run.steps;
  // the points of the round as they were when it started: a custom point deleted meanwhile (another tab, sync)
  // still shows its title and its drills, and is never written back (store/grammar.ts)
  const [snapshot] = useState(() => new Map(initial.map((s) => [s.point, data.points.find((p) => p.id === s.point)] as const).filter((x): x is [string, GrammarPoint] => !!x[1])));
  const pointOf = (id: string) => data.points.find((p) => p.id === id) ?? snapshot.get(id) ?? missingPoint(id);
  const settings = useStore((s) => s.settings);
  const [i, setI] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [log, setLog] = useState<Answered[]>([]);
  const [graded, setGraded] = useState<Graded[] | null>(null);
  const gradedRef = useRef(false);
  const active = i < initial.length && log.length > 0;
  useNavGuard(active && run.mode !== "retry", "本轮语法练习尚未完成，离开不会记录本轮复习进度，确定离开？");
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, []);
  const step = initial[i];

  const answer = useCallback(
    (result: Result, value: string, extra?: { aiNote?: string; orthographyHint?: string | null }) => {
      if (pending || !step) return;
      // an accent slip counts as right but is remembered (the round is then graded Hard, not Good)
      const ok = result !== "wrong";
      if (settings.sfx) void cue(result !== "wrong" ? "correct" : "wrong");
      setPending({ result, value, ...extra });
      setLog((l) => [...l, { step, ok, value, ...(result === "accent" ? { accent: true } : {}) }]);
    },
    [pending, step, settings.sfx],
  );
  /** 算我对 / the AI found a rewrite right: the last answer counts as right. */
  const amend = useCallback(() => {
    setPending((p) => (p ? { ...p, result: "right" } : p));
    setLog((l) => l.map((x, k) => (k === l.length - 1 ? { ...x, ok: true } : x)));
  }, []);
  const clearAccent = useCallback(() => {
    setPending((p) => (p ? { ...p, accentCleared: true } : p));
  }, []);
  const next = useCallback(() => {
    setPending(null);
    if (i + 1 >= initial.length && !gradedRef.current) {
      gradedRef.current = true;
      setGraded(gradeRound(log, run.mode));
    }
    setI((n) => n + 1);
  }, [i, initial.length, log, run.mode]);

  const loc = useLocation();
  /** The grammar set the round was started from, kept on links back to the point page. */
  const deckId = loc.route.page === "grammar" ? loc.route.d : undefined;
  const openRule = useCallback(
    async (target: GrammarPoint, g: string | undefined) => {
      const section = sectionForTag(target, g);
      if (
        active &&
        run.mode !== "retry" &&
        !(await confirmAction({
          title: "离开练习去看讲义？",
          message: `本轮尚未完成，现在离开不会记入复习调度。${section ? "确定去看这条规则？" : "确定去看本点讲义？"}`,
          confirmLabel: "去看讲义",
          cancelLabel: "继续做题",
        }))
      ) {
        return;
      }
      onExit();
      go({ page: "grammar", p: target.id, ...(deckId ? { d: deckId } : {}), ...(section ? { section } : {}) });
    },
    [active, run.mode, onExit, deckId],
  );

  const exitSession = async () => {
    if (
      active &&
      run.mode !== "retry" &&
      !(await confirmAction({
        title: "结束本轮语法练习？",
        message: "本轮尚未完成，提前退出不会记入复习调度，确定离开？",
        confirmLabel: "确定退出",
        danger: true,
      }))
    ) {
      return;
    }
    onExit();
  };

  if (i >= initial.length) {
    const baseOrigin = run.origin ?? { mode: run.mode === "retry" ? "round" : run.mode, label: run.label };
    return (
      <Summary
        pointOf={pointOf}
        log={log}
        graded={graded ?? []}
        mode={run.mode}
        onRetry={(steps) => onRestart({ steps, mode: "retry", label: "本轮错题重练", origin: baseOrigin, again: run.again })}
        onAgain={
          run.again
            ? () => onRestart({ steps: run.again!(), mode: baseOrigin.mode, label: baseOrigin.label, origin: baseOrigin, again: run.again })
            : undefined
        }
        onExit={onExit}
        deckId={deckId}
      />
    );
  }
  const point = pointOf(step.point);
  const d = step.drill;
  const q = { point, pending, onAnswer: answer, onNext: next, onAmend: amend, onAccentCleared: clearAccent };
  return (
    <OpenRuleContext.Provider value={openRule}>
    <div className="page practice typing gram-run">
      <header className="typing-top">
        <button className="btn btn-ghost" onClick={() => void exitSession()}>
          结束
        </button>
        <div className="learn-progress">
          <span style={{ width: `${(i / initial.length) * 100}%` }} />
        </div>
        <span className="typing-meter">
          <b>{i + 1}</b> / {initial.length}
        </span>
      </header>
      <section className="typing-stage gram-stage">
        {(run.mode !== "round" || run.label) && (
          <p className={`gram-run-mode is-${run.mode}`}>
            {run.mode === "retry" ? <Repeat size={14} /> : null}
            {run.mode === "retry" ? "错题重练巩固 · 不重复计入调度" : run.mode === "focused" ? `专项 · ${run.label ?? ""}` : run.label}
          </p>
        )}
        <p className="stage-label">
          <span className="dot dot-review" />
          {point.title}
          {d.g && (d.g === ESSAY_TAG || !!pending) && <span className="gram-tag-chip">{d.g === ESSAY_TAG ? "作文错句" : tagLabel(point, d.g)}</span>}
        </p>
        {d.k === "c" ? (
          <ChoiceQuestion key={i} drill={d} {...q} />
        ) : d.k === "o" ? (
          <OrderQuestion key={i} drill={d} {...q} />
        ) : d.k === "t" ? (
          <TypeQuestion key={i} drill={d} {...q} />
        ) : d.k === "f" ? (
          <FixQuestion key={i} drill={d} {...q} />
        ) : (
          <TransformQuestion key={i} drill={d} {...q} />
        )}
      </section>
    </div>
    </OpenRuleContext.Provider>
  );
}

interface QuestionProps<D extends Drill> {
  point: GrammarPoint;
  drill: D;
  pending: Pending | null;
  onAnswer: (r: Result, v: string, extra?: { aiNote?: string; orthographyHint?: string | null }) => void;
  onNext: () => void;
  onAmend: () => void;
  onAccentCleared?: () => void;
}

/** The sentence with one part in bold. */
function Marked({ s, b, with: w }: { s: string; b: [number, number]; with?: string }) {
  const [before, answer, after] = w === undefined ? [s.slice(0, b[0]), s.slice(...b), s.slice(b[1])] : fillParts({ s, b }, w);
  return (
    <>
      {before}
      <b>{answer}</b>
      {after}
    </>
  );
}

function Feedback({
  point,
  drill,
  pending,
  onNext,
  onAmend,
  onAccentCleared,
}: {
  point: GrammarPoint;
  drill: Drill;
  pending: Pending;
  onNext: () => void;
  onAmend: () => void;
  onAccentCleared?: () => void;
}) {
  const [skipped, setSkipped] = useState(false);
  const ai = useAiConfig();
  const [checking, setChecking] = useState<"idle" | "busy" | { verdict: "correct" | "almost" | "wrong"; why: string; corrected: string } | "error">("idle");
  const [retryValue, setRetryValue] = useState("");
  const [retriedOk, setRetriedOk] = useState(false);
  const [accentRetry, setAccentRetry] = useState("");
  const [accentRetriedOk, setAccentRetriedOk] = useState(false);
  const retryInput = useRef<HTMLInputElement>(null);
  const accentInput = useRef<HTMLInputElement>(null);
  const nextBtn = useRef<HTMLButtonElement>(null);
  const isAccent = pending.result === "accent";
  const needsAccentRetype = isAccent && !accentRetriedOk;
  const ok = pending.result === "right" || accentRetriedOk;
  const mine = drill.g === ESSAY_TAG;
  const expectedTargets = drill.k === "t" || drill.k === "x" ? drill.a : drill.k === "f" ? drill.r : drill.k === "o" ? [drill.s] : [answerOf(drill)];
  const clozeCtx = drill.k === "t" || drill.k === "f" ? { before: drill.s.slice(0, drill.b[0]), after: drill.s.slice(drill.b[1]) } : undefined;
  const verdict =
    pending.result === "right"
      ? "答对了"
      : isAccent
        ? accentRetriedOk
          ? "已重敲巩固 ✓"
          : "重音微瑕，请按正确重音重敲一遍"
        : "没关系，记住它";
  const chosenWhy = drill.k === "c" && !ok ? drill.e?.[pending.value] : undefined;
  const otherOpts = drill.k === "c" && drill.e ? Object.entries(drill.e).filter(([k]) => ok || k !== pending.value) : [];
  const askAi = async () => {
    if (drill.k !== "x") return;
    setChecking("busy");
    try {
      const req = { given: drill.q, task: drill.h, reference: drill.s, answer: pending.value, pointTitle: point.title };
      const r = await checkRewrite(req);
      setChecking(r);
      if (shouldAmendRewrite(r.verdict)) onAmend();
    } catch {
      setChecking("error");
    }
  };
  const checkRetry = (e: React.FormEvent) => {
    e.preventDefault();
    if (drill.k !== "x" || typeof checking !== "object") return;
    const targets = [checking.corrected, ...drill.a].filter(Boolean);
    if (checkTyped(retryValue, targets) === "right") setRetriedOk(true);
  };
  const checkAccentRetype = (e: React.FormEvent) => {
    e.preventDefault();
    if (checkTyped(accentRetry, expectedTargets, clozeCtx) === "right") {
      setAccentRetriedOk(true);
      onAccentCleared?.();
      requestAnimationFrame(() => nextBtn.current?.focus());
    }
  };
  return (
    <div className={`conj-feedback ${pending.result === "right" ? "is-right" : isAccent ? "is-accent" : "is-wrong"}`} role="status">
      <p className="feedback-verdict">{verdict}</p>
      {pending.orthographyHint && <p className="warn small">{pending.orthographyHint}</p>}
      {pending.aiNote && <p className="muted small">AI 等价核验：{pending.aiNote}</p>}
      {isAccent && !accentRetriedOk && (
        <form className="gram-almost-retry" onSubmit={checkAccentRetype}>
          <input
            ref={accentInput}
            className="conj-input"
            value={accentRetry}
            onChange={(e) => setAccentRetry(e.target.value)}
            placeholder={`按正确重音重敲：${expectedTargets[0] ?? ""}`}
            aria-label="按正确重音重输"
            lang="fr"
            autoFocus
          />
          <button type="submit" className="btn btn-ghost btn-sm" disabled={!accentRetry.trim()}>
            确认重输
          </button>
          <AccentKeys input={accentInput} value={accentRetry} onChange={setAccentRetry} />
        </form>
      )}
      {chosenWhy && (
        <p className="gram-chosen">
          你选的 <b lang="fr">{pending.value}</b>：<MixedGrammarText text={chosenWhy} />
        </p>
      )}
      {drill.k === "f" && (
        <p className="gram-fix-verdict">{drill.r.length ? <>划线部分应改为 <b lang="fr">{drill.r.join(" / ")}</b></> : "原句没有错。"}</p>
      )}
      <p className="gram-full" lang="fr">
        {drill.k === "c" || drill.k === "t" ? (
          <Marked s={drill.s} b={drill.b} />
        ) : drill.k === "f" ? (
          drill.r.length ? <Marked s={drill.s} b={drill.b} with={drill.r[0]} /> : <Marked s={drill.s} b={drill.b} />
        ) : (
          fullOf(drill)
        )}
        <Speak url={null} text={fullOf(drill)} size="sm" />
      </p>
      {drill.k === "t" && drill.a.length > 1 && <p className="muted gram-also">也对：{drill.a.slice(1).join(" / ")}</p>}
      {drill.k === "x" && drill.a.length > 1 && <p className="muted gram-also">也可以：{drill.a.slice(1).join(" / ")}</p>}
      {drill.z && <p className="gram-zh">{drill.z}</p>}
      <p className="gram-why">
        <MixedGrammarText text={drill.y} />
      </p>
      {otherOpts.length > 0 &&
        (ok ? (
          <details className="gram-others">
            <summary>为什么其他选项不对</summary>
            <ul>
              {otherOpts.map(([opt, why]) => (
                <li key={opt}>
                  <b lang="fr">{opt}</b>：<MixedGrammarText text={why} />
                </li>
              ))}
            </ul>
          </details>
        ) : (
          <div className="gram-others is-open">
            <p className="gram-others-title">其余选项的排除理由</p>
            <ul>
              {otherOpts.map(([opt, why]) => (
                <li key={opt}>
                  <b lang="fr">{opt}</b>：<MixedGrammarText text={why} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      <RuleGlance key={drill.s + (drill.g ?? "")} point={point} drill={drill} defaultOpen={pending.result === "wrong"} />
      {mine && !ok && (
        <div className="gram-amend">
          <button className="link" onClick={onAmend}>
            我改得也对，算我对
          </button>
        </div>
      )}
      {drill.k === "x" && !ok && (
        <div className="gram-amend">
          {typeof checking === "object" ? (
            <div className="gram-ai-verdict">
              <p>
                AI：{checking.verdict === "correct" ? "你的句子也对。" : checking.verdict === "almost" ? "转换对了，有个小错（保留错误权重，请修正重输）。" : "还不对。"}
                {checking.why}
                {checking.corrected && checking.corrected !== pending.value && (
                  <>
                    {" "}
                    改正：<span lang="fr">{checking.corrected}</span>
                  </>
                )}
              </p>
              {checking.verdict === "almost" && (
                retriedOk ? (
                  <p className="muted small">已重输巩固 ✓（仍计入本次错题权重以便近期巩固）</p>
                ) : (
                  <form className="gram-almost-retry" onSubmit={checkRetry}>
                    <input
                      ref={retryInput}
                      value={retryValue}
                      onChange={(e) => setRetryValue(e.target.value)}
                      placeholder="按改正后的句子重输一遍"
                      aria-label="重输改正后的句子"
                      lang="fr"
                    />
                    <button type="submit" className="btn btn-ghost btn-sm" disabled={!retryValue.trim()}>
                      检查重输
                    </button>
                    <AccentKeys input={retryInput} value={retryValue} onChange={setRetryValue} />
                  </form>
                )
              )}
            </div>
          ) : (
            <>
              {ready.text(ai) && (
                <button className="btn btn-ghost" onClick={askAi} disabled={checking === "busy"}>
                  <Sparkles size={15} /> {checking === "busy" ? "AI 在看…" : checking === "error" ? "AI 没连上，再试一次" : "我的写法可能也对：让 AI 看看"}
                </button>
              )}
              <button className="link" onClick={onAmend}>
                我确定我的也对，算我对
              </button>
            </>
          )}
        </div>
      )}
      <button ref={nextBtn} className={`btn btn-xl ${ok ? "btn-sage" : "btn-terra"}`} disabled={needsAccentRetype} onClick={onNext} autoFocus={!needsAccentRetype}>
        继续 <ArrowRight size={20} />
      </button>
      {!mine && (
        <button
          className="link gram-skip"
          disabled={skipped}
          onClick={() => {
            skipDrill(point.id, drill);
            setSkipped(true);
          }}
        >
          {skipped ? "以后不会再出这题" : "这题有问题（答案不对、两个都对、句子不通），不再出现"}
        </button>
      )}
    </div>
  );
}

function ChoiceQuestion({ point, drill, pending, onAnswer, onNext, onAmend }: QuestionProps<ChoiceDrill>) {
  const right = answerOf(drill);
  const options = useMemo(() => shuffle([...drill.o], hashSeed(drill.s)), [drill]);
  const keys: Record<string, () => void> = {};
  if (pending) {
    keys.Enter = onNext;
    keys[" "] = onNext;
  } else options.forEach((o, k) => (keys[String(k + 1)] = () => onAnswer(o === right ? "right" : "wrong", o)));
  useKeys(keys);
  return (
    <>
      <p className="gram-sentence" lang="fr">
        {drill.s.slice(0, drill.b[0])}
        <span className={`gram-blank ${pending ? (pending.result !== "wrong" ? "is-right" : "is-wrong") : ""}`}>{pending ? right : " ".repeat(Math.max(6, right.length + 2))}</span>
        {drill.s.slice(drill.b[1])}
      </p>
      {drill.h && (
        <p className="gram-hint">
          <MixedGrammarText text={drill.h} />
        </p>
      )}
      <ul className="options conj-options">
        {options.map((o, k) => {
          const isAnswer = o === right;
          const chosen = pending?.value === o;
          const cls = pending ? (isAnswer ? "is-answer" : chosen ? "is-chosen" : "is-dim") : "";
          return (
            <li key={o}>
              <button className={`option ${cls}`} onClick={() => onAnswer(isAnswer ? "right" : "wrong", o)} disabled={!!pending}>
                <kbd>{k + 1}</kbd>
                <span lang="fr">{o}</span>
                {pending && isAnswer && <Check size={20} className="option-mark" />}
                {pending && chosen && !isAnswer && <X size={20} className="option-mark" />}
              </button>
            </li>
          );
        })}
      </ul>
      {pending && <Feedback point={point} drill={drill} pending={pending} onNext={onNext} onAmend={onAmend} />}
    </>
  );
}

function OrderQuestion({ point, drill, pending, onAnswer, onNext, onAmend }: QuestionProps<OrderDrill>) {
  const pool = useMemo(() => shuffled(drill.t, hashSeed(drill.s)).map((w, i) => ({ w, i })), [drill]);
  const [picked, setPicked] = useState<number[]>([]);
  const words = picked.map((k) => pool[k].w);
  const complete = picked.length === pool.length;
  const check = () => onAnswer(orderRight(drill, words) ? "right" : "wrong", joinOrderTokens(words, drill.p));
  const keys: Record<string, () => void> = {};
  if (pending) {
    keys.Enter = onNext;
    keys[" "] = onNext;
  } else {
    if (picked.length === pool.length) keys.Enter = check;
    keys.Backspace = () => setPicked((p) => p.slice(0, -1));
  }
  useKeys(keys);
  return (
    <>
      <p className="gram-zh gram-order-zh">{drill.z}</p>
      <p className="gram-hint">
        <MixedGrammarText text={drill.h} />
      </p>
      <div className={`gram-answer ${pending ? (pending.result !== "wrong" ? "is-right" : "is-wrong") : ""}`} lang="fr" aria-label="你的句子">
        {picked.length === 0 && <span className="gram-placeholder">按顺序点下面的词</span>}
        {picked.map((k, n) => (
          <button key={k} className="gram-chip is-picked" disabled={!!pending} onClick={() => setPicked((p) => p.filter((_, j) => j !== n))}>
            {pool[k].w}
          </button>
        ))}
        {drill.p && complete && <span className="gram-order-p">{drill.p.trim()}</span>}
      </div>
      {picked.length > 0 && (
        <p className="gram-order-preview" lang="fr" aria-live="polite">
          <small>预览</small>
          {capitalize(joinOrderTokens(words, complete ? drill.p : ""))}
        </p>
      )}
      <div className="gram-pool" lang="fr">
        {pool.map((x, k) => (
          <button key={k} className="gram-chip" disabled={!!pending || picked.includes(k)} onClick={() => setPicked((p) => [...p, k])}>
            {x.w}
          </button>
        ))}
      </div>
      {!pending && (
        <div className="summary-actions">
          <button className="btn btn-ghost" onClick={() => setPicked([])} disabled={!picked.length}>
            重来
          </button>
          <button className="btn btn-primary" onClick={check} disabled={picked.length !== pool.length}>
            检查 <kbd>Enter</kbd>
          </button>
        </div>
      )}
      {pending && <Feedback point={point} drill={drill} pending={pending} onNext={onNext} onAmend={onAmend} />}
    </>
  );
}

const capitalize = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** A text box with buttons for French letters; Enter submits. */
function FrenchInput({ value, onChange, onSubmit, disabled, label, wide, autoFocus = true }: { value: string; onChange: (v: string) => void; onSubmit: () => void; disabled: boolean; label: string; wide?: boolean; autoFocus?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  return (
    <form
      className={`conj-type gram-type ${wide ? "is-wide" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled && value.trim()) onSubmit();
      }}
    >
      <input
        ref={input}
        className="conj-input"
        value={value}
        onChange={(e) => !disabled && onChange(e.target.value)}
        readOnly={disabled}
        lang="fr"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        aria-label={label}
      />
      {!disabled && (
        <>
          <AccentKeys input={input} value={value} onChange={onChange} />
          <button type="submit" className="btn btn-primary" disabled={!value.trim()}>
            确认 <kbd>Enter</kbd>
          </button>
        </>
      )}
    </form>
  );
}

function TypeQuestion({ point, drill, pending, onAnswer, onNext, onAmend, onAccentCleared }: QuestionProps<TypeDrill>) {
  const ai = useAiConfig();
  const [value, setValue] = useState("");
  const [verifying, setVerifying] = useState(false);
  useNextKeys(pending, onNext);
  const right = answerOf(drill);
  const before = drill.s.slice(0, drill.b[0]);
  const after = drill.s.slice(drill.b[1]);
  const submit = async () => {
    const v = value.trim();
    if (!v || verifying) return;
    const det = checkTyped(v, drill.a, { before, after });
    if (det !== "wrong") return onAnswer(det, v);
    const orthoHint = explainOrthographyError(v, drill.a);
    if (!orthoHint && ready.text(ai) && grammarTokenOverlap(v, drill.a) >= 0.45) {
      setVerifying(true);
      try {
        const eq = await checkGrammarEquivalence({
          kind: "type",
          pointTitle: point.title,
          prompt: drill.h,
          sentenceContext: `${before}___${after}`,
          expected: drill.a,
          answer: v,
        });
        if (eq.equivalent) return onAnswer("right", v, { aiNote: eq.why });
        if (eq.accentOnly) return onAnswer("accent", v, { aiNote: eq.why });
        return onAnswer("wrong", v, { aiNote: eq.why });
      } catch {
        /* fallback to deterministic verdict */
      } finally {
        setVerifying(false);
      }
    }
    onAnswer("wrong", v, { orthographyHint: orthoHint });
  };
  return (
    <>
      <p className="gram-sentence" lang="fr">
        {before}
        <span className={`gram-blank ${pending ? (pending.result !== "wrong" ? "is-right" : "is-wrong") : ""}`}>{pending ? right : " ".repeat(Math.max(6, right.length + 2))}</span>
        {after}
      </p>
      <p className="gram-hint">
        <MixedGrammarText text={drill.h} />
      </p>
      <FrenchInput value={pending ? pending.value : value} onChange={setValue} onSubmit={() => void submit()} disabled={!!pending || verifying} label="填空" />
      {verifying && <p className="muted small">AI 正在静默核验等价表达…</p>}
      {pending && <Feedback point={point} drill={drill} pending={pending} onNext={onNext} onAmend={onAmend} onAccentCleared={onAccentCleared} />}
    </>
  );
}

function FixQuestion({ point, drill, pending, onAnswer, onNext, onAmend, onAccentCleared }: QuestionProps<FixDrill>) {
  const ai = useAiConfig();
  const segment = drill.s.slice(drill.b[0], drill.b[1]);
  const before = drill.s.slice(0, drill.b[0]);
  const after = drill.s.slice(drill.b[1]);
  const [editing, setEditing] = useState(drill.g === ESSAY_TAG);
  const [value, setValue] = useState(segment);
  const [verifying, setVerifying] = useState(false);
  const sayRight = () => onAnswer(drill.r.length ? "wrong" : "right", "（没有错）");
  const submit = async () => {
    const v = value.trim();
    if (!v || verifying) return;
    if (checkTyped(v, [segment], { before, after }) === "right") return sayRight();
    if (!drill.r.length) return onAnswer("wrong", v);
    const det = checkTyped(v, drill.r, { before, after });
    if (det !== "wrong") return onAnswer(det, v);
    const orthoHint = explainOrthographyError(v, drill.r);
    if (!orthoHint && ready.text(ai) && grammarTokenOverlap(v, drill.r) >= 0.45) {
      setVerifying(true);
      try {
        const eq = await checkGrammarEquivalence({
          kind: "fix",
          pointTitle: point.title,
          prompt: drill.h || "改正划线部分语法错误",
          sentenceContext: drill.s,
          expected: drill.r,
          answer: v,
        });
        if (eq.equivalent) return onAnswer("right", v, { aiNote: eq.why });
        if (eq.accentOnly) return onAnswer("accent", v, { aiNote: eq.why });
        return onAnswer("wrong", v, { aiNote: eq.why });
      } catch {
        /* fallback to deterministic verdict */
      } finally {
        setVerifying(false);
      }
    }
    onAnswer("wrong", v, { orthographyHint: orthoHint });
  };
  const keys: Record<string, () => void> = {};
  if (pending && (pending.result !== "accent" || pending.accentCleared)) {
    keys.Enter = onNext;
    keys[" "] = onNext;
  } else if (!pending && !editing) {
    keys["1"] = sayRight;
    keys["2"] = () => setEditing(true);
  }
  useKeys(keys);
  return (
    <>
      <p className="gram-sentence gram-fix" lang="fr">
        {before}
        <u>{segment}</u>
        {after}
      </p>
      <p className="gram-hint">
        <MixedGrammarText text={drill.h || "划线部分对吗？有错就改正（也可能没有错）"} />
      </p>
      {!pending && !editing && (
        <ul className="options conj-options gram-fix-options">
          <li>
            <button className="option" onClick={sayRight}>
              <kbd>1</kbd>
              <span>没有错</span>
            </button>
          </li>
          <li>
            <button className="option" onClick={() => setEditing(true)}>
              <kbd>2</kbd>
              <span>有错，我来改</span>
            </button>
          </li>
        </ul>
      )}
      {(editing || (pending && pending.value !== "（没有错）")) && (
        <FrenchInput value={pending ? pending.value : value} onChange={setValue} onSubmit={() => void submit()} disabled={!!pending || verifying} label="改正划线部分" />
      )}
      {verifying && <p className="muted small">AI 正在静默核验等价改写…</p>}
      {pending && pending.value === "（没有错）" && <p className="gram-hint">你的回答：没有错</p>}
      {pending && <Feedback point={point} drill={drill} pending={pending} onNext={onNext} onAmend={onAmend} onAccentCleared={onAccentCleared} />}
    </>
  );
}

function TransformQuestion({ point, drill, pending, onAnswer, onNext, onAmend, onAccentCleared }: QuestionProps<TransformDrill>) {
  const ai = useAiConfig();
  const [value, setValue] = useState("");
  const [verifying, setVerifying] = useState(false);
  useNextKeys(pending, onNext);
  const submit = async () => {
    const v = value.trim();
    if (!v || verifying) return;
    const det = checkTyped(v, drill.a);
    if (det !== "wrong") return onAnswer(det, v);
    const orthoHint = explainOrthographyError(v, drill.a);
    if (!orthoHint && ready.text(ai) && grammarTokenOverlap(v, drill.a) >= 0.45) {
      setVerifying(true);
      try {
        const eq = await checkGrammarEquivalence({
          kind: "transform",
          pointTitle: point.title,
          prompt: drill.h,
          sentenceContext: drill.q,
          expected: drill.a,
          answer: v,
        });
        if (eq.equivalent) return onAnswer("right", v, { aiNote: eq.why });
        if (eq.accentOnly) return onAnswer("accent", v, { aiNote: eq.why });
        return onAnswer("wrong", v, { aiNote: eq.why });
      } catch {
        /* fallback to deterministic verdict */
      } finally {
        setVerifying(false);
      }
    }
    onAnswer("wrong", v, { orthographyHint: orthoHint });
  };
  return (
    <>
      <p className="gram-hint gram-task">
        <MixedGrammarText text={drill.h} />
      </p>
      <p className="gram-sentence gram-given" lang="fr">
        {drill.q}
        <Speak url={null} text={drill.q} size="sm" />
      </p>
      <FrenchInput value={pending ? pending.value : value} onChange={setValue} onSubmit={() => void submit()} disabled={!!pending || verifying} label="写出改好的句子" wide />
      {verifying && <p className="muted small">AI 正在静默核验等价句型转换…</p>}
      {pending && <Feedback point={point} drill={drill} pending={pending} onNext={onNext} onAmend={onAmend} onAccentCleared={onAccentCleared} />}
    </>
  );
}

/**
 * 对应语法规则速览: the rule or trap the drill trains, right inside the question (open after a wrong answer).
 * The toggle does not take focus on click, so Enter / space still go on to the next question.
 */
export function RuleGlance({ point, drill, defaultOpen }: { point: GrammarPoint; drill: Drill; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const openRule = useContext(OpenRuleContext);
  const g = drill.g ?? "";
  const pitfall = findPitfallById(point, g);
  // a tiered pitfall is shown with the rule it belongs to
  const rule = findRuleByTag(point, g) ?? (pitfall ? findRuleByTag(point, pitfall.tag) : undefined);
  const trap = /^t\d+$/.test(g) && !point.format ? point.traps[Number(g.slice(1))] : undefined;
  const ruleSection = sectionForTag(point, g);
  // a drill with no tag (a class supplement) still leads back to its point's page
  const canOpen = !!openRule && g !== ESSAY_TAG && (!!ruleSection || !drill.g);
  let title: string;
  let body: React.ReactNode;
  if (g === ESSAY_TAG) {
    title = "你自己的错句";
    body = (
      <p>
        这题来自{drill.h.includes("口语") ? "你的口语" : "你的作文"}批改：
        <s lang="fr">{drill.s}</s>
      </p>
    );
  } else if (rule) {
    title = `${tagBadge(point, g)} · ${pitfall ? tagLabel(point, g) : stripGrammarMarks(rule.h)}`;
    body = (
      <>
        {pitfall && <PitfallList pitfalls={[pitfall]} />}
        <RuleBody text={rule.text} lead={rule.lead} sections={rule.sections} compact foldReadingNotes />
        {rule.formula && rule.formula.length > 0 && <FormulaBlock formulas={rule.formula} />}
        {rule.ex[0] && (
          <p className="gram-glance-ex">
            {/* the French example and its translation on two lines */}
            <RichGrammarText text={rule.ex[0][0]} lang="fr" />
            <small>{rule.ex[0][1]}</small>
          </p>
        )}
      </>
    );
  } else if (pitfall) {
    // a tiered pitfall hung under no rule (only a layer)
    title = `${tagBadge(point, g)} · ${tagLabel(point, g)}`;
    body = <PitfallList pitfalls={[pitfall]} />;
  } else if (trap) {
    const pitfalls = (point.pitfalls ?? []).filter((x) => x.tag === g);
    title = `${tagBadge(point, g)} · ${tagLabel(point, g)}`;
    body = (
      <>
        <p>
          <MixedGrammarText text={trap} />
        </p>
        {pitfalls.length > 0 && <PitfallList pitfalls={pitfalls.slice(0, 2)} />}
      </>
    );
  } else {
    title = "本点口诀";
    body = (
      <p>
        <MixedGrammarText text={point.motto ?? point.intro} />
      </p>
    );
  }
  return (
    <div className={`gram-glance ${open ? "is-open" : ""}`}>
      <button
        type="button"
        className="gram-glance-toggle"
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((v) => !v)}
      >
        <BookOpen size={15} aria-hidden />
        <span>
          对应语法规则速览 <small>{title}</small>
        </span>
        <ChevronDown size={15} className={open ? "is-flipped" : ""} aria-hidden />
      </button>
      {open && (
        <div className="gram-glance-body">
          {body}
          {canOpen && (
            <button type="button" className="link small gram-glance-go" onMouseDown={(e) => e.preventDefault()} onClick={() => openRule!(point, g)}>
              {ruleSection ? "去讲义看这条规则" : "去本点讲义"} <ArrowRight size={13} aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** One wrong answer in the round's review: the question, yours, the right one, the sentence's meaning and why. */
function WrongReview({ point, answered, onExit, deckId }: { point: GrammarPoint; answered: Answered; onExit: () => void; deckId?: string }) {
  const d = answered.step.drill;
  const prompt =
    d.k === "c" || d.k === "t" ? (
      <p className="gram-rv-q" lang="fr">
        {d.s.slice(0, d.b[0])}
        <span className="gram-blank">{"\u2002".repeat(4)}</span>
        {d.s.slice(d.b[1])}
      </p>
    ) : d.k === "f" ? (
      <p className="gram-rv-q gram-fix" lang="fr">
        {d.s.slice(0, d.b[0])}
        <u>{d.s.slice(d.b[0], d.b[1])}</u>
        {d.s.slice(d.b[1])}
      </p>
    ) : d.k === "x" ? (
      <p className="gram-rv-q">
        <span lang="fr">{d.q}</span>
      </p>
    ) : (
      <p className="gram-rv-q">{d.z}</p>
    );
  const right =
    d.k === "c" || d.k === "t" ? (
      <Marked s={d.s} b={d.b} />
    ) : d.k === "f" ? (
      d.r.length ? (
        <Marked s={d.s} b={d.b} with={d.r[0]} />
      ) : (
        <>原句没有错：{d.s}</>
      )
    ) : (
      d.s
    );
  return (
    <li className="gram-rv">
      <p className="gram-rv-meta">
        <span className="gram-tag-chip">{d.g === ESSAY_TAG ? "作文错句" : d.g ? tagBadge(point, d.g) : point.title}</span>
        {d.h && (
          <span className="muted small">
            <MixedGrammarText text={d.h} />
          </span>
        )}
      </p>
      {prompt}
      <p className="gram-rv-mine">
        <X size={14} aria-label="你的作答" /> <span lang="fr">{answered.value || "（未作答）"}</span>
      </p>
      <p className="gram-rv-right">
        <Check size={14} aria-label="正确答案" /> <span lang="fr">{right}</span>
        <Speak url={null} text={fullOf(d)} size="sm" />
      </p>
      {d.z && d.k !== "o" && <p className="gram-zh">{d.z}</p>}
      <p className="gram-why">
        <MixedGrammarText text={d.y} />
      </p>
      <a className="link small" href={sectionHref(point, d.g === ESSAY_TAG ? undefined : d.g, deckId)} onClick={onExit}>
        {point.title}
        {d.g && d.g !== ESSAY_TAG ? ` · ${tagLabel(point, d.g) || tagBadge(point, d.g)}` : ""} <ArrowRight size={13} />
      </a>
    </li>
  );
}

/** A point no longer in the catalogue and not in the round's snapshot: enough to show a title. */
const missingPoint = (id: string): GrammarPoint => ({ id, level: "B1", title: "（已删除的语法点）", fr: "", intro: "", rules: [], traps: [], drills: [] });

function Summary({
  pointOf,
  log,
  graded,
  mode,
  onRetry,
  onAgain,
  onExit,
  deckId,
}: {
  pointOf: (id: string) => GrammarPoint;
  log: Answered[];
  graded: Graded[];
  mode: RunSpec["mode"];
  onRetry: (steps: Step[]) => void;
  onAgain?: () => void;
  onExit: () => void;
  deckId?: string;
}) {
  useEffect(() => {
    if (store.get().settings.sfx) void cue("complete");
    window.scrollTo({ top: 0 });
  }, []);
  const right = log.filter((l) => l.ok).length;
  const wrong = log.filter((l) => !l.ok);
  const weak = new Map<string, { point: GrammarPoint; tag: string; n: number }>();
  for (const { step } of wrong) {
    const point = pointOf(step.point);
    // a weak rule counted once, whatever tag (an old alias) its drills carry
    const tag = resolveTag(point, step.drill.g ?? "");
    const k = `${point.id}|${tag}`;
    weak.set(k, { point, tag, n: (weak.get(k)?.n ?? 0) + 1 });
  }
  return (
    <div className="page practice gram-summary">
      <section className="panel typing-done">
        <p className="eyebrow">{mode === "retry" ? "错题重练结束" : "这一轮结束了"}</p>
        <h1 className="display">
          {right}/{log.length} <small>答对</small>
        </h1>
        {mode === "retry" && <p className="gram-run-mode is-retry">错题重练巩固 · 不重复计入调度</p>}
        {mode !== "retry" && (
          <ul className="gram-result">
            {graded.map((g) => (
              <li key={g.id}>
                <a href={`#/grammar?p=${g.id}`} onClick={onExit}>{pointOf(g.id).title}</a>
                <span>
                  {g.total - g.wrong}/{g.total}
                </span>
                <small>{g.grade === Rating.Good ? "掌握得不错" : g.grade === Rating.Hard ? "有一点小错" : "需要再练，很快会回来"}</small>
              </li>
            ))}
          </ul>
        )}
        {weak.size > 0 && (
          <div className="gram-weak">
            <p className="muted">错在这些地方{mode === "retry" ? "" : "（之后会多出这类题）"}：</p>
            <ul>
              {[...weak.values()]
                .sort((a, b) => b.n - a.n)
                .map(({ point, tag, n }) => (
                  <li key={point.id + tag}>
                    <span>{tag === ESSAY_TAG ? "你作文里的错句" : tagLabel(point, tag) || point.title}</span>
                    {graded.length > 1 && <small className="muted"> · {point.title}</small>}
                    <b>×{n}</b>
                  </li>
                ))}
            </ul>
          </div>
        )}
        {wrong.length > 0 && (
          <section className="gram-review" aria-label="错题复盘">
            <h2 className="eyebrow">错题复盘 · {wrong.length} 题</h2>
            <ol>
              {wrong.map((a, k) => (
                <WrongReview key={k} point={pointOf(a.step.point)} answered={a} onExit={onExit} deckId={deckId} />
              ))}
            </ol>
          </section>
        )}
        <p className="muted small">
          {mode === "retry"
            ? "重练只用来巩固，不会改动复习时间和掌握度。"
            : mode === "focused"
              ? "专项结果已计入细分掌握度；整点复习时间只在出错时提前。"
              : "每个语法点的下次复习时间已经排好。"}
        </p>
        <div className="summary-actions gram-summary-actions">
          {wrong.length > 0 && (
            <button className="btn btn-primary btn-xl" onClick={() => onRetry(wrong.map((a) => a.step))} autoFocus>
              <Repeat size={18} /> 立即重练本轮错题（{wrong.length} 题）
            </button>
          )}
          {onAgain && (
            <button className={`btn ${wrong.length ? "btn-ghost" : "btn-primary btn-xl"}`} onClick={onAgain} autoFocus={!wrong.length}>
              <RotateCcw size={17} /> 再来一轮
            </button>
          )}
          <button className="btn btn-ghost" onClick={onExit} autoFocus={!wrong.length && !onAgain}>
            <ArrowLeft size={17} /> 返回
          </button>
        </div>
      </section>
    </div>
  );
}
