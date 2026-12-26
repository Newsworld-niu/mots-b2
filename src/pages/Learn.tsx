import { ArrowRight, BookOpen, Check, Lightbulb, RotateCcw, Share2, Volume2, X } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { prefetch, useAtlas, useEntry } from "../atlas/context";
import { focusRef, focusSense } from "../atlas/merge";
import type { Accent, Entry, WordRef } from "../atlas/types";
import { play, stopAudio } from "../lib/audio";
import { burst } from "../lib/burst";
import { cue } from "../lib/sound";
import { go, openWord, useLocation } from "../lib/router";
import { frenchClueFor, readPureFr, writePureFr } from "../lib/pure-fr";
import { gap, hashSeed, locateWord, normalize, REGISTER_CHOICES, REGISTER_LABELS, shuffle, splitPair } from "../lib/text";
import { articleVerdict } from "../lib/accent";
import { AccentKeys } from "../ui/AccentKeys";
import { ARTICLE_CHOICES, articleTone, isArticleCorrect, isSpellableHeadword, spellTarget } from "../lib/gender";
import { useKeys } from "../lib/keys";
import { requestFamilies, useFamilyStatus } from "../lib/families";
import { effectivePlan, legacyCompletion } from "../store/daily";
import { runJourney, startDaily, usePlanEditor } from "../ui/journey";
import { openSheetCount } from "../ui/Sheet";
import { answer, advance, buildSession, needsFamilies, canRegradePending, canUndoStep, getPendingPrevCard, gradeFor, introduce, isTyped, matchPair, regradePending, sessionStats, undoLastStep, type IntroVerdict } from "../store/session";
import { formatInterval, preview, Rating, type Grade } from "../store/srs";
import { journeyGuard, store, useStore, useStoreShallow, type ActiveSession, type QuizKind, type Step } from "../store/store";
import { matchesJourney, type JourneyGuard } from "../store/journey";
import { EntryView, Highlight, VoicePick } from "../ui/EntryView";
import { Illustration, plateArticle } from "../ui/Illustration";
import { Galaxy } from "../galaxy/Galaxy";
import { AmbiencePicker } from "../ui/Ambience";
import { Ring } from "../ui/Ring";
import { Speak } from "../ui/Speak";
import { shareSession } from "../ui/shareSession";
import { MixedText } from "../ui/MixedText";

const Editing = createContext(false);
const OpenEditor = createContext<() => void>(() => undefined);

function Adjust({ session }: { session?: ActiveSession }) {
  const show = useContext(OpenEditor);
  const remaining = session && [
    session.newIds.filter(id => !(id in session.graded)).length,
    session.reviewIds.filter(id => !(id in session.graded)).length,
  ];
  return <button type="button" aria-label="调整今日计划" className="learn-adjust" onClick={show}
    aria-description={remaining ? `本轮还剩新词 ${remaining[0]}、复习 ${remaining[1]}` : undefined}>
    调整计划
    {remaining && <small>{session?.source === "selection" ? "自选" : "剩余"} · 新 {remaining[0]} · 复 {remaining[1]}</small>}
  </button>;
}

function useStepAction() {
  const guard = journeyGuard();
  const submitted = useRef<JourneyGuard | null>(null);
  const editing = useContext(Editing);
  return (reduce: () => void, success?: () => void) => {
    if (editing || openSheetCount()) return;
    // Two clicks can arrive before Web Locks grants even the first request.
    // Only coalesce this component's own submission for the same phase.
    if (submitted.current && matchesJourney(submitted.current, guard, "step")) return;
    submitted.current = guard;
    void runJourney(guard, "step", () => {
      if (!openSheetCount()) reduce();
    }, success).then(accepted => {
      if (!accepted && submitted.current === guard) submitted.current = null;
    });
  };
}

// Card hydration can remount this page without an actual navigation. That must
// not turn a remote clear into a new direct visit and recreate its queue.
const learnVisits = new WeakSet<ReturnType<typeof useLocation>>();

export function Learn() {
  const atlas = useAtlas();
  const visit = useLocation();
  useLayoutEffect(() => { learnVisits.add(visit); }, [visit]);
  const { editing, show, editor, day } = usePlanEditor();
  const session = useStore(s => s.progress.session);
  const generation = useStore(s => s.progress.journey?.generation);
  const [entry] = useState(() => {
    const { progress, settings } = store.get();
    return progress.session || learnVisits.has(visit) ? null : { guard: journeyGuard(), target: effectivePlan(progress, settings) };
  });
  const family = useFamilyStatus(!session && !!entry && needsFamilies(entry.target));
  const attempted = useRef(false);
  const [empty, setEmpty] = useState(!entry);
  useEffect(() => {
    if (session || editing) attempted.current = true;
    if (!entry || attempted.current || (needsFamilies(entry.target) && family !== "ready")) return;
    attempted.current = true;
    if (day !== entry.guard.day || entry.target.mode === "stop" ||
        (!entry.target.dailyNew && entry.target.dailyReviewCap === 0)) {
      setEmpty(true);
      return;
    }
    void startDaily(atlas, entry.guard, false).then(ok => { if (!ok) setEmpty(true); });
  }, [session, atlas, family, entry, day, editing]);

  // Never gate the next question on an earlier prefetch. useEntry owns the current id.
  useEffect(() => {
    if (!session || session.finished) return;
    const ids = session.steps.slice(session.index, session.index + 6).map(st => st.id);
    void prefetch(atlas, [...new Set(ids)]);
  }, [atlas, session]);
  useLayoutEffect(() => () => stopAudio(), [generation, session?.id, session?.index]);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) {
      wasEditing.current = true;
      stopAudio();
    } else if (wasEditing.current) {
      wasEditing.current = false;
      const frame = requestAnimationFrame(() => {
        if (openSheetCount()) return;
        const primary = document.querySelector<HTMLElement>(
          ".feedback .btn-xl, .spell-field, .intro-verdict-row .btn-primary, .option:not([disabled]), .pairing button:not([disabled]), .summary-actions .btn-primary, .plan-idle .btn-ghost"
        );
        (primary ?? document.querySelector<HTMLElement>(".learn"))?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [editing]);

  const finished = session && (session.finished || session.index >= session.steps.length);
  const missing = session && !finished && !atlas.byId.has(session.steps[session.index].id);
  const waiting = entry && !empty && !attempted.current && !session;
  const stopped = useStore(s => s.progress.today?.day === day && s.progress.today.mode === "stop");
  return <OpenEditor.Provider value={() => { stopAudio(); setEmpty(true); show(); }}>
    <Editing.Provider value={editing}>
      {!session || missing || (finished && !Object.keys(session.graded).length) ? (
        <div className="learn learn-loading" tabIndex={-1} inert={editing}><div className="panel plan-idle">
          <p role="status">{missing ? "当前词卡已不可用" : stopped ? "今天已暂停" : waiting ?
            family === "error" ? "词族加载失败" : "正在准备旅程…" : "暂无可继续的步骤"}</p>
          {waiting && family === "error" && <button className="link" onClick={requestFamilies}>重试加载词族</button>}
          <Adjust />
          <button className="btn btn-ghost" onClick={() => go({ page: "today" })}>返回今日</button>
        </div></div>
      ) : finished ? <Summary session={session} stopped={stopped} /> : <Runner key={generation} session={session} />}
      {editor}
    </Editing.Provider>
  </OpenEditor.Provider>;
}

function Runner({ session }: { session: ActiveSession }) {
  const editing = useContext(Editing);
  const settingsAccent = useStore((s) => s.settings.accent);
  const [exVoice, setExVoice] = useState<Accent>(settingsAccent);
  const step = session.steps[session.index];
  const total = session.steps.length;
  const act = useStepAction();
  const showUndo = canUndoStep(session.id) && !session.pending;
  const exit = () => {
    stopAudio();
    go({ page: "today" });
  };
  return (
    <div className="learn" inert={editing} tabIndex={-1}>
      <header className="learn-top">
        <button className="icon-btn" onClick={exit} aria-label="暂停并返回">
          <X size={22} />
        </button>
        <div className="learn-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={session.index}>
          <span style={{ width: `${(session.index / total) * 100}%` }} />
        </div>
        {showUndo && (
          <button
            type="button"
            className="icon-btn"
            onClick={() => act(undoLastStep, stopAudio)}
            aria-label="撤销上一题"
            title="撤销上一题"
          >
            <RotateCcw size={17} />
          </button>
        )}
        <span className="learn-count">
          {session.index + 1}
          <small>/{total}</small>
        </span>
        <Adjust session={session} />
        <AmbiencePicker />
      </header>
      <div className="learn-stage" key={`${session.id}-${session.index}-${step.kind}-${step.id}`}>
        {step.kind === "intro" ? <Intro step={step} /> : step.kind === "pairing" ? <Pairing step={step} /> : <Quiz step={step} session={session} exVoice={exVoice} onExVoice={setExVoice} />}
      </div>
    </div>
  );
}

function useStepTimer(feedback = false) {
  const editing = useContext(Editing);
  const timer = useRef<{ start: number; paused?: number; feedback: boolean }>({ start: performance.now(), feedback });
  useLayoutEffect(() => {
    if (timer.current.feedback !== feedback) timer.current = { start: performance.now(), feedback };
    const t = timer.current;
    if (editing) t.paused = performance.now();
    else if (t.paused !== undefined) {
      t.start += performance.now() - t.paused;
      t.paused = undefined;
    }
  }, [editing, feedback]);
  return () => ((timer.current.paused ?? performance.now()) - timer.current.start) / 1000;
}

function EntryLoading({ error, retry }: { error: string | null; retry: () => void }) {
  return error ? <div className="panel plan-idle">
    <p role="alert">词条加载失败，请检查网络后重试。</p>
    <button className="btn btn-ghost" onClick={retry}>重试加载词条</button>
  </div> : <span className="spinner" />;
}

function Intro({ step }: { step: Extract<Step, { kind: "intro" }> }) {
  const atlas = useAtlas();
  const { entry: raw, error, retry } = useEntry(step.id);
  // the sense the deck studies comes first
  const entry = useMemo(() => raw && focusSense(raw, step.sense), [raw, step.sense]);
  const settings = useStore((s) => s.settings);
  const elapsed = useStepTimer();
  const act = useStepAction();
  // a word sheet open on top (#/learn?w=…): nothing is read until it closes
  const editing = useContext(Editing);
  const sheetOpen = !!useLocation().word || editing;
  // read the word once when the card first shows (and again for another voice): changing this card, adding a
  // meaning or an example, or making another card gives a new entry, and must not read it out again. Not read
  // while a word sheet is open: once it closes, a card not read yet is; turning 自动播放 on reads it too.
  const autoPlayedKey = useRef("");
  useEffect(() => {
    if (!entry || entry.id !== step.id || !settings.autoplay || sheetOpen) return;
    const key = `${step.id}:${settings.accent}`;
    if (autoPlayedKey.current === key) return;
    autoPlayedKey.current = key;
    void play(atlas.audio(entry, settings.accent), entry.w, settings.accent);
  }, [entry, atlas, step.id, settings.autoplay, settings.accent, sheetOpen]);
  const next = useCallback(
    (verdict: IntroVerdict) => {
      if (!entry) return;
      const seconds = elapsed();
      act(() => introduce(step.id, verdict, seconds), () => {
        stopAudio();
        if (store.get().settings.sfx) void cue("flip");
      });
    },
    [act, elapsed, step.id, entry],
  );
  // how far away 完全认识 puts the word
  const easy = useMemo(() => formatInterval(preview(undefined, Date.now(), settings.retention)[Rating.Easy]), [settings.retention]);
  useKeys({ Enter: () => next("known"), " ": () => next("known"), "1": () => next("unknown"), "2": () => next("known"), "3": () => next("mastered") });
  if (!entry) return <EntryLoading error={error} retry={retry} />;
  return (
    <div className="intro">
      <p className="stage-label">
        <span className="dot dot-new" /> 初次见面
      </p>
      <EntryView entry={entry} mode="intro" />
      <footer className="learn-actions intro-verdicts">
        <div className="intro-verdict-row" role="group" aria-label="你认识这个词吗">
          <button className="btn btn-ghost btn-xl" onClick={() => next("unknown")}>
            <span>不认识</span>
            <small>熟悉度不增加，很快再见</small>
          </button>
          <button className="btn btn-primary btn-xl" onClick={() => next("known")} autoFocus>
            <span>
              认识 <ArrowRight size={18} />
            </span>
            <small>接着做题，按答题情况安排</small>
          </button>
          <button className="btn btn-ghost btn-xl" onClick={() => next("mastered")}>
            <span>完全认识</span>
            <small>不再出题，约 {easy}后复习</small>
          </button>
        </div>
        <span className="hint-keys">
          <kbd>1</kbd> 不认识 · <kbd>2</kbd> / <kbd>Enter</kbd> 认识 · <kbd>3</kbd> 完全认识
        </span>
      </footer>
    </div>
  );
}

type PairingStep = Extract<Step, { kind: "pairing" }>;
const RIGHT_KEYS = ["a", "b", "c", "d", "e"];
/** The first one or two glosses, short enough for a pairing tile. */
const shortGloss = (zh: string) => zh.replace(/^[a-z.]+\s*/, "").split(/[；;]/).slice(0, 2).join("；");

/**
 * Pairing round (DuoCards-style): match five French words with their meanings.
 * Extra practice only: it never grades a card; a wrong match only goes on the mistakes list.
 */
function Pairing({ step }: { step: PairingStep }) {
  const atlas = useAtlas();
  const settings = useStore((s) => s.settings);
  const elapsed = useStepTimer();
  const act = useStepAction();
  const words = useMemo(() => step.ids.map((id) => atlas.byId.get(id)).filter((w): w is WordRef => !!w), [atlas, step.ids]);
  const left = useMemo(() => shuffle(words, hashSeed(step.id + "l")), [words, step.id]);
  const right = useMemo(() => shuffle(words, hashSeed(step.id + "r")), [words, step.id]);
  const [selL, setSelL] = useState<string | null>(null);
  const [selR, setSelR] = useState<string | null>(null);
  const done = step.matched ?? [];
  const [bad, setBad] = useState<[string, string] | null>(null);
  const misses = step.misses ?? 0;
  const finished = words.length > 0 && words.every(w => done.includes(w.id));

  useEffect(() => {
    setSelL(null);
    setSelR(null);
  }, [step]);
  const check = (l: string, r: string) => {
    act(() => matchPair(step, l, r), () => {
      if (settings.sfx) void cue(l === r ? "correct" : "wrong");
      if (l !== r) {
        setBad([l, r]);
        window.setTimeout(() => setBad(null), 450);
      }
    });
  };
  const pickL = (id: string) => {
    if (done.includes(id)) return;
    const w = atlas.byId.get(id);
    if (w) void play(atlas.audio(w, settings.accent), w.word, settings.accent);
    if (selR) check(id, selR);
    else setSelL(id);
  };
  const pickR = (id: string) => {
    if (done.includes(id)) return;
    if (selL) check(selL, id);
    else setSelR(id);
  };
  const next = useCallback(() => {
    const seconds = elapsed();
    act(() => advance(seconds), stopAudio);
  }, [act, elapsed]);

  const keys: Record<string, () => void> = {};
  if (finished) {
    keys.Enter = next;
    keys[" "] = next;
  } else {
    left.forEach((w, i) => (keys[String(i + 1)] = () => pickL(w.id)));
    right.forEach((w, i) => (keys[RIGHT_KEYS[i]] = () => pickR(w.id)));
  }
  useKeys(keys);

  // nothing to pair (words missing from the index): skip quietly
  useEffect(() => {
    if (words.length < 2) act(() => advance(0));
  }, [words.length, act]);

  const tile = (w: WordRef, side: "l" | "r", i: number) => {
    const isDone = done.includes(w.id);
    const isSel = side === "l" ? selL === w.id : selR === w.id;
    const isBad = bad && (side === "l" ? bad[0] === w.id : bad[1] === w.id);
    return (
      <li key={w.id}>
        <button
          className={`pair-tile ${isDone ? "is-done" : ""} ${isSel ? "is-sel" : ""} ${isBad ? "is-bad" : ""}`}
          onClick={() => (side === "l" ? pickL(w.id) : pickR(w.id))}
          disabled={isDone}
          aria-pressed={isSel}
        >
          <kbd>{side === "l" ? i + 1 : RIGHT_KEYS[i].toUpperCase()}</kbd>
          <span lang={side === "l" ? "fr" : "zh"}>{side === "l" ? w.word : shortGloss(w.zh)}</span>
          {isDone && <Check size={18} className="pair-check" aria-label="已配对" />}
        </button>
      </li>
    );
  };

  return (
    <div className="pairing">
      <p className="stage-label">
        <span className="dot dot-review" /> 配对练习 · 不计入复习安排
      </p>
      <h2 className="pairing-title">把法语词和意思连起来</h2>
      <div className="pairing-cols">
        <ul aria-label="法语">{left.map((w, i) => tile(w, "l", i))}</ul>
        <ul aria-label="中文">{right.map((w, i) => tile(w, "r", i))}</ul>
      </div>
      {finished && (
        <footer className="learn-actions">
          <p className="pairing-result">{misses === 0 ? "全部配对正确！" : `完成，配错 ${misses} 次（已记入错词本）`}</p>
          <button className="btn btn-primary btn-xl" onClick={next} ref={b => { if (!openSheetCount()) b?.focus({ preventScroll: true }); }}>
            继续 <ArrowRight size={20} />
          </button>
        </footer>
      )}
    </div>
  );
}

const KIND_LABEL: Record<QuizKind, string> = {
  meaning: "它是什么意思？",
  picture: "看图，补全这句话",
  listen: "听，是哪个词？",
  spell: "拼出这个词",
  gender: "un 还是 une？",
  cloze: "空格里是哪个词？（选原形）",
  dictation: "听句子，写出空格里的词",
  collocation: "选词填入高频搭配",
  register: "这个词常见于哪种语域？",
};

function Quiz({
  step,
  session,
  exVoice,
  onExVoice,
}: {
  step: Extract<Step, { kind: QuizKind }>;
  session: ActiveSession;
  exVoice: Accent;
  onExVoice: (v: Accent) => void;
}) {
  const atlas = useAtlas();
  const ref = focusRef(atlas.byId.get(step.id)!, step.sense);
  const { entry: raw, error, retry } = useEntry(step.id);
  // a deck that studies another sense of this word asks that sense (avocat: 牛油果, not 律师)
  const entry = useMemo(() => raw && focusSense(raw, step.sense), [raw, step.sense]);
  const settings = useStore((s) => s.settings);
  const pending = session.pending;
  const elapsed = useStepTimer(!!pending);
  const act = useStepAction();
  const [hints, setHints] = useState(0);
  const [pureFr, setPureFr] = useState(readPureFr);
  const [peekZh, setPeekZh] = useState(false);
  const togglePureFr = () => {
    const nextVal = !pureFr;
    setPureFr(nextVal);
    writePureFr(nextVal);
  };
  const options = useMemo(
    () => (step.options ?? []).map((id) => atlas.byId.get(id)).filter((w): w is WordRef => !!w).map((w) => (w.id === step.id ? focusRef(w, step.sense) : w)),
    [atlas, step.options, step.id, step.sense],
  );
  const collocation = useMemo(() => {
    if (!entry?.col.length) return null;
    for (const c of entry.col) {
      const { en, zh } = splitPair(c);
      if (!en) continue;
      const g = gap(en, entry.w, locateWord(en, entry.w));
      if (g) return { fr: en, zh, ...g };
    }
    return null;
  }, [entry]);

  const submit = useCallback(
    (value: string, correct: boolean, accentOnly = false, articleWrong = false, reveal = false) => {
      if (pending || !entry) return;
      const ms = elapsed() * 1000;
      act(() => answer(atlas, step, correct, gradeFor(step.kind, correct, ms, hints > 0 || accentOnly), value, accentOnly, articleWrong, ms / 1000), () => {
        if (correct) {
          const el = document.querySelector<HTMLElement>(isTyped(step.kind) ? ".slots" : `[data-option="${value}"]`);
          const r = el?.getBoundingClientRect();
          if (r) burst(r.left + r.width / 2, r.top + r.height / 2);
        }
        if (settings.sfx) void cue(correct ? "correct" : "wrong");
        if (reveal && entry) openWord(entry.id);
        else if (entry && !openSheetCount()) void play(atlas.audio(entry, settings.accent), entry.w, settings.accent);
      });
    },
    [act, pending, elapsed, settings, atlas, step, hints, entry],
  );

  const next = useCallback(() => {
    const seconds = elapsed();
    act(() => advance(seconds), stopAudio);
  }, [act, elapsed]);

  /** 不会: counted as a miss, the answer is shown and the whole card opens to study it; 继续 goes on once it is closed. */
  const giveUp = useCallback(() => {
    if (pending || !entry) return;
    submit("", false, false, false, true);
  }, [pending, entry, submit]);

  const sentence = entry?.ex[0] ? gap(entry.ex[0].en, entry.w, entry.ex[0].hl) : null;
  // Without an example sentence, dictation becomes spelling; cloze shows the Chinese gloss instead of the sentence.
  // A picture question for a word that has no picture (removed, or 不要图片 chosen after the session was built)
  // becomes a cloze: a text plate would print the answer.
  const noPicture = step.kind === "picture" && !!entry && !atlas.img(entry);
  const noCollocation = step.kind === "collocation" && !!entry && !collocation;
  const noRegister = step.kind === "register" && !!entry && !entry.register;
  const spellFallback: QuizKind = entry && isSpellableHeadword(entry.w) ? "spell" : "meaning";
  const kind: QuizKind = step.kind === "dictation" && !sentence ? spellFallback : noPicture || noCollocation ? "cloze" : noRegister ? "meaning" : step.kind;
  const exVoiceRef = useRef(exVoice);
  exVoiceRef.current = exVoice;
  const playSentence = useCallback(
    (rate = 1, v: Accent = exVoiceRef.current) => entry?.ex[0] && play(atlas.audio(entry, "ex", v), entry.ex[0].en, v, rate),
    [atlas, entry],
  );

  // listen and dictation play once when the question shows: a changed card (new entry, atlas or playSentence)
  // must not play it again. Undoing the answer asks the question again, and plays it again. Nothing plays while a
  // word sheet is open on top; once it closes, a question not played yet is.
  const editing = useContext(Editing);
  const sheetOpen = !!useLocation().word || editing;
  const autoPlayedKey = useRef("");
  const wasPending = useRef(false);
  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      return;
    }
    if (wasPending.current) {
      wasPending.current = false;
      autoPlayedKey.current = "";
    }
    if (!entry || entry.id !== step.id || (kind !== "listen" && kind !== "dictation") || sheetOpen) return;
    const key = `${step.id}:${kind}:${settings.accent}`;
    if (autoPlayedKey.current === key) return;
    autoPlayedKey.current = key;
    if (kind === "listen") void play(atlas.audio(entry, settings.accent), entry.w, settings.accent);
    else void playSentence();
  }, [kind, entry, atlas, step.id, settings.accent, pending, playSentence, sheetOpen]);

  const canRegrade = canRegradePending(session.id, session.index);
  const keys: Record<string, () => void> = {};
  if (pending) {
    keys.Enter = next;
    keys[" "] = next;
    if (canRegrade) {
      keys["1"] = () => act(() => regradePending(Rating.Again, atlas));
      keys["2"] = () => act(() => regradePending(Rating.Hard, atlas));
      keys["3"] = () => act(() => regradePending(Rating.Good, atlas));
      keys["4"] = () => act(() => regradePending(Rating.Easy, atlas));
    }
    if (canUndoStep(session.id)) {
      keys.z = () => act(undoLastStep, stopAudio);
    }
  } else if (kind === "gender") {
    ARTICLE_CHOICES.forEach((a, i) => (keys[String(i + 1)] = () => submit(a, isArticleCorrect(a, ref.g))));
  } else if (kind === "register" && entry?.register) {
    REGISTER_CHOICES.forEach((r, i) => (keys[String(i + 1)] = () => submit(r.value, r.value === entry.register)));
  } else if (!isTyped(kind)) {
    options.forEach((o, i) => (keys[String(i + 1)] = () => submit(o.id, o.id === ref.id)));
  }
  if (!pending && !isTyped(kind)) keys["0"] = giveUp;
  useKeys(entry ? keys : {});

  if (!entry) return <EntryLoading error={error} retry={retry} />;
  const target = kind === "dictation" && sentence ? sentence.hidden : spellTarget(entry);

  const promptEl = (
    <section className="prompt">
      {kind === "meaning" && (
        <div className="prompt-word">
          <h2 className="headword" lang="fr">
            {entry.w}
          </h2>
          <Speak url={atlas.audio(entry, settings.accent)} text={entry.w} accent={settings.accent} label={<span className="ipa">{settings.accent === "us" ? entry.us || entry.uk : entry.uk || entry.us}</span>} />
        </div>
      )}
      {(kind === "cloze" || kind === "dictation") && (
        <div className="prompt-cloze">
          {sentence ? (
            <>
              {/* dictation: the sentence is shown below, with the blank itself as the place to type */}
              {kind === "cloze" && (
                <p className="cloze" lang="fr">
                  {sentence.before}
                  <span className="blank">{pending ? sentence.hidden : "\u3000\u3000\u3000"}</span>
                  {sentence.after}
                </p>
              )}
              {kind === "cloze" && pureFr && !pending && !peekZh ? (
                <div className="cloze-fr-cue">
                  <p className="muted" lang="fr">
                    {frenchClueFor(entry)}
                  </p>
                  <button type="button" className="link small" onClick={() => setPeekZh(true)}>
                    偷看中文翻译
                  </button>
                </div>
              ) : (
                (kind === "cloze" || pending) && <p className="cloze-zh">{entry.ex[0].zh}</p>
              )}
            </>
          ) : (
            <p className="cloze-gloss">
              <span className="pos">{entry.senses[0].pos}</span> {entry.senses[0].zh}
            </p>
          )}
          {kind === "dictation" && (
            <div className="cloze-listen">
              <button className="btn btn-ghost" onClick={() => playSentence()}>
                <Volume2 size={17} /> 再听一遍
              </button>
              <button className="link" onClick={() => playSentence(0.7)}>
                慢速
              </button>
              <VoicePick
                entry={entry}
                value={exVoice}
                onPick={(v) => {
                  onExVoice(v);
                  exVoiceRef.current = v;
                  void playSentence(1, v);
                }}
              />
            </div>
          )}
        </div>
      )}
      {kind === "picture" && (
        <div className="prompt-picture">
          <Illustration src={atlas.img(entry)} word={entry.w} topic={ref.topic} eager />
          <p className="cloze" lang="fr">
            {sentence ? (
              <>
                {sentence.before}
                <span className="blank">{pending ? sentence.hidden : "　　　"}</span>
                {sentence.after}
              </>
            ) : (
              entry.senses[0].zh
            )}
          </p>
          {sentence && pending && <p className="cloze-zh">{entry.ex[0].zh}</p>}
        </div>
      )}
      {kind === "listen" && (
        <div className="prompt-listen">
          <button className="listen-orb" onClick={() => play(atlas.audio(entry, settings.accent), entry.w, settings.accent)} aria-label="再听一遍">
            <Volume2 size={40} strokeWidth={1.6} />
            <span />
          </button>
          <button className="link" onClick={() => play(atlas.audio(entry, settings.accent), entry.w, settings.accent, 0.7)}>
            慢速再听
          </button>
        </div>
      )}
      {kind === "spell" && <SpellPrompt entry={entry} refw={ref} hints={hints} pending={pending} />}
      {kind === "gender" && (
        <div className="prompt-word prompt-gender">
          <h2 className="headword" lang="fr">
            <span className={`blank-art ${pending ? articleTone(entry.art) : ""}`}>{pending ? entry.art : "\u00a0"}</span> {entry.w}
          </h2>
          <p className="gender-zh">{entry.senses[0].zh}</p>
          <Speak url={atlas.audio(entry, settings.accent)} text={entry.w} accent={settings.accent} size="sm" label="听发音" />
        </div>
      )}
      {kind === "collocation" && collocation && (
        <div className="prompt-cloze prompt-collocation">
          <p className="cloze" lang="fr">
            {collocation.before}
            <span className="blank">{pending ? collocation.hidden : "\u3000\u3000\u3000"}</span>
            {collocation.after}
          </p>
          {collocation.zh && <p className="cloze-zh">{collocation.zh}</p>}
        </div>
      )}
      {kind === "register" && (
        <div className="prompt-word prompt-register">
          <h2 className="headword" lang="fr">
            {entry.w}
          </h2>
          <Speak url={atlas.audio(entry, settings.accent)} text={entry.w} accent={settings.accent} label={<span className="ipa">{settings.accent === "us" ? entry.us || entry.uk : entry.uk || entry.us}</span>} />
          <p className="gender-zh">
            <span className="pos">{entry.senses[0].pos}</span> {entry.senses[0].zh}
          </p>
        </div>
      )}
    </section>
  );

  return (
    <div className={`quiz quiz-${kind} ${pending ? (pending.correct ? "is-right" : "is-wrong") : ""}`}>
      <p className="stage-label">
        <span className={`dot ${step.retry ? "dot-retry" : "dot-review"}`} />
        {step.retry ? "再见一面 · " : ""}
        {kind === "spell" && target !== entry.w ? "拼出这个词（连冠词 un / une）" : KIND_LABEL[kind]}
        {kind === "cloze" && (
          <button type="button" className="link pure-fr-toggle" onClick={togglePureFr} aria-pressed={pureFr}>
            {pureFr ? "纯法语线索：开" : "显示整句中文"}
          </button>
        )}
      </p>

      {isTyped(kind) ? (
        <div className="spell-stage">
          {promptEl}
          <SpellInput
            target={target}
            sentence={kind === "dictation" && sentence ? sentence : undefined}
            pending={pending}
            hints={hints}
            onHint={() => setHints((h) => Math.min(target.length - 1, h + 1))}
            onSubmit={(v) => {
              const verdict = articleVerdict(v, target);
              submit(v, verdict === "exact" || verdict === "accent", verdict === "accent", verdict === "article");
            }}
            onGiveUp={giveUp}
          />
        </div>
      ) : (
        <>
          {promptEl}
          {kind === "gender" ? (
            <ul className="options options-gender">
              {ARTICLE_CHOICES.map((a, i) => {
                const isAnswer = isArticleCorrect(a, ref.g);
                const chosen = pending?.value === a;
                const cls = pending ? (isAnswer ? "is-answer" : chosen ? "is-chosen" : "is-dim") : "";
                return (
                  <li key={a}>
                    <button className={`option option-art ${articleTone(a)} ${cls}`} data-option={a} onClick={() => submit(a, isAnswer)} disabled={!!pending}>
                      <kbd>{i + 1}</kbd>
                      <span lang="fr">{a}</span>
                      {pending && isAnswer && <Check size={20} className="option-mark" />}
                      {pending && chosen && !isAnswer && <X size={20} className="option-mark" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : kind === "register" && entry.register ? (
            <ul className="options options-register">
              {REGISTER_CHOICES.map((r, i) => {
                const isAnswer = r.value === entry.register;
                const chosen = pending?.value === r.value;
                const cls = pending ? (isAnswer ? "is-answer" : chosen ? "is-chosen" : "is-dim") : "";
                return (
                  <li key={r.value}>
                    <button className={`option option-reg reg-${r.value} ${cls}`} data-option={r.value} onClick={() => submit(r.value, isAnswer)} disabled={!!pending}>
                      <kbd>{i + 1}</kbd>
                      <span lang="fr">{r.label}</span>
                      <small className="option-reg-hint">{r.hint}</small>
                      {pending && isAnswer && <Check size={20} className="option-mark" />}
                      {pending && chosen && !isAnswer && <X size={20} className="option-mark" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <ul className={`options ${kind === "meaning" ? "options-zh" : "options-en"}`}>
              {options.map((o, i) => {
                const isAnswer = o.id === ref.id;
                const chosen = pending?.value === o.id;
                const cls = pending ? (isAnswer ? "is-answer" : chosen ? "is-chosen" : "is-dim") : "";
                return (
                  <li key={o.id}>
                    <button className={`option ${cls}`} data-option={o.id} onClick={() => submit(o.id, isAnswer)} disabled={!!pending}>
                      <kbd>{i + 1}</kbd>
                      <span lang={kind === "meaning" ? "zh" : "fr"}>{kind === "meaning" ? o.zh : o.word}</span>
                      {pending && isAnswer && <Check size={20} className="option-mark" />}
                      {pending && chosen && !isAnswer && <X size={20} className="option-mark" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {!pending && !isTyped(kind) && (
        <button type="button" className="btn btn-ghost quiz-giveup" onClick={giveUp}>
          不会，看卡片 <kbd>0</kbd>
        </button>
      )}
      {pending && (
        <Feedback
          entry={entry}
          refw={ref}
          correct={pending.correct}
          accentOnly={pending.accentOnly}
          articleWrong={pending.articleWrong}
          grade={pending.grade ?? session.graded[step.id]}
          canRegrade={canRegrade}
          canUndo={canUndoStep(session.id)}
          prevCard={getPendingPrevCard(session.id, session.index)}
          retention={settings.retention}
          onRegrade={(g) => act(() => regradePending(g, atlas))}
          onUndo={() => {

            act(undoLastStep, stopAudio);
          }}
          onNext={next}
        />
      )}
    </div>
  );
}

function SpellPrompt({ entry, refw, hints, pending }: { entry: Entry; refw: WordRef; hints: number; pending?: ActiveSession["pending"] }) {
  const atlas = useAtlas();
  const accent = useStore((s) => s.settings.accent);
  const sentence = entry.ex[0] ? gap(entry.ex[0].en, entry.w, entry.ex[0].hl) : null;
  void hints;
  return (
    <div className={`prompt-spell ${atlas.img(entry) ? "" : "is-text"}`}>
      {/* a text plate would print the answer: only a real picture is shown here */}
      {atlas.img(entry) ? <Illustration src={atlas.img(entry)} word={entry.w} topic={refw.topic} eager className="spell-art" /> : null}
      <div className="prompt-spell-body">
        <p className="spell-zh">
          <span className="pos">{entry.senses[0].pos}</span> {entry.senses[0].zh}
        </p>
        {sentence && (
          <p className="cloze cloze-sm" lang="fr">
            {sentence.before}
            <span className="blank">{pending ? sentence.hidden : "\u00a0"}</span>
            {sentence.after}
          </p>
        )}
        <Speak url={atlas.audio(entry, accent)} text={entry.w} accent={accent} size="sm" label="听发音" />
      </div>
    </div>
  );
}

/**
 * The answer is typed in one visible field, and nothing else changes with the mouse or the focus. In a dictation
 * the field sits in the sentence, in place of the missing word; for a spelling it stands alone. Once answered,
 * static semantic text (<del>/<ins> or accepted answer) replaces the input; giving up on a spelling hides it cleanly.
 */
function SpellInput({ target, sentence, pending, hints, onHint, onSubmit, onGiveUp }: { target: string; sentence?: { before: string; after: string }; pending?: { correct: boolean; value: string }; hints: number; onHint: () => void; onSubmit: (v: string) => void; onGiveUp: () => void }) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const prefix = target.slice(0, hints);
  useEffect(() => {
    if (pending) return;
    if (hints && !normalize(value).startsWith(normalize(prefix))) setValue(prefix);
    input.current?.focus();
  }, [hints, pending]); // eslint-disable-line react-hooks/exhaustive-deps

  const gaveUp = !!pending && !pending.value.trim();
  if (!sentence && gaveUp) return null;

  const slot = !pending ? (
    <input
      ref={input}
      className="spell-field"
      style={{ width: `${Math.max(5, Math.max(target.length, value.length) + 2)}ch` }}
      lang="fr"
      value={value}
      onChange={(e) => setValue(e.target.value.slice(0, target.length + 6))}
      autoFocus
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      spellCheck={false}
      enterKeyHint="done"
      aria-label={sentence ? `填上听到的词，${target.length} 个字符` : `拼写，${target.length} 个字符`}
    />
  ) : gaveUp ? (
    <>
      <span className="spell-sr" lang="zh">
        正确答案：
      </span>
      <ins className="spell-right spell-reveal" lang="fr">
        {target}
      </ins>
    </>
  ) : pending.correct ? (
    <span className="spell-ok" lang="fr">
      {pending.value}
    </span>
  ) : (
    <>
      <span className="spell-sr" lang="zh">
        你的回答：
      </span>
      <del className="spell-wrong" lang="fr">
        {pending.value}
      </del>
      {sentence ? " " : null}
      <span className="spell-sr" lang="zh">
        正确答案：
      </span>
      <ins className="spell-right" lang="fr">
        {target}
      </ins>
    </>
  );

  return (
    <form
      className="spell"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending && value.trim()) onSubmit(value);
      }}
    >
      {sentence ? (
        <p className="cloze spell-sentence" lang="fr">
          {sentence.before}
          {slot}
          {sentence.after}
        </p>
      ) : (
        <div className="spell-alone">{slot}</div>
      )}
      {!pending && <AccentKeys input={input} value={value} onChange={(v) => setValue(v.slice(0, target.length + 6))} />}
      {!pending && (
        <div className="spell-actions">
          <button type="button" className="btn btn-ghost" onClick={onHint} disabled={hints >= target.length - 1}>
            <Lightbulb size={17} /> 提示字母
          </button>
          <button type="button" className="btn btn-ghost" onClick={onGiveUp}>
            不会，看卡片
          </button>
          <button type="submit" className="btn btn-primary" disabled={!value.trim()}>
            确认 <kbd>Enter</kbd>
          </button>
        </div>
      )}
    </form>
  );
}

const REGRADE_OPTS: { grade: Grade; keyHint: string; label: string }[] = [
  { grade: Rating.Again, keyHint: "1", label: "重来" },
  { grade: Rating.Hard, keyHint: "2", label: "困难" },
  { grade: Rating.Good, keyHint: "3", label: "良好" },
  { grade: Rating.Easy, keyHint: "4", label: "简单" },
];

function Feedback({
  entry,
  refw,
  correct,
  accentOnly,
  articleWrong,
  grade,
  canRegrade,
  canUndo,
  prevCard,
  retention,
  onRegrade,
  onUndo,
  onNext,
}: {
  entry: Entry;
  refw: WordRef;
  correct: boolean;
  accentOnly?: boolean;
  articleWrong?: boolean;
  grade?: Grade;
  canRegrade?: boolean;
  canUndo?: boolean;
  prevCard?: ReturnType<typeof getPendingPrevCard>;
  retention: number;
  onRegrade: (g: Grade) => void;
  onUndo: () => void;
  onNext: () => void;
}) {
  const atlas = useAtlas();
  const btn = useRef<HTMLButtonElement>(null);
  const editing = useContext(Editing);
  const sheetOpen = useLocation().word !== null || editing;
  const intervals = useMemo(() => (canRegrade ? preview(prevCard, Date.now(), retention) : null), [canRegrade, prevCard, retention]);
  // focus "continue" on arrival and again once the word sheet closes, so Enter keeps going
  useEffect(() => {
    if (sheetOpen) return;
    const t = setTimeout(() => btn.current?.focus({ preventScroll: true }));
    return () => clearTimeout(t);
  }, [sheetOpen]);
  return (
    <div className={`feedback ${correct ? "is-right" : "is-wrong"}`} role="status">
      <div className={`feedback-inner ${entry.noImg ? "no-art" : ""}`}>
        {!entry.noImg && <Illustration src={atlas.img(entry, "thumb")} word={entry.w} topic={refw.topic} className="feedback-art" art={entry.art} />}
        <div className="feedback-text">
          <p className="feedback-verdict">{accentOnly ? "差一点：只是重音不对" : articleWrong ? `词拼对了，冠词要用 ${entry.art}` : correct ? "答对了" : "没关系，记住它"}</p>
          <p className="feedback-word">
            <b lang="fr">
              {entry.art && <span className={`art ${articleTone(entry.art)}`}>{entry.art}</span>}
              {entry.w}
            </b>
            <span className="ipa">{entry.uk || entry.us}</span>
            {entry.register && <span className={`chip chip-reg reg-${entry.register}`}>{REGISTER_LABELS[entry.register]}</span>}
          </p>
          <p className="feedback-zh">
            {entry.senses.length > 1
              ? entry.senses.slice(0, 4).map((s, i) => (
                  <span key={i} className="feedback-sense">
                    <b>{i + 1}</b>
                    {/* one flex item: the mixed text is a run of nodes, never split into narrow columns */}
                    <span>
                      <MixedText text={s.zh} />
                    </span>
                  </span>
                ))
              : (
                  <>
                    {entry.senses[0].pos} <MixedText text={entry.senses[0].zh} />
                  </>
                )}
          </p>
          {entry.ex[0] && (
            <p className="feedback-ex" lang="fr">
              <Highlight text={entry.ex[0].en} word={entry.w} span={entry.ex[0].hl} />
            </p>
          )}
          {(entry.syn.length > 0 || entry.tip) && (
            <p className="feedback-meta">
              {entry.syn.length > 0 && <span>近义：{entry.syn.slice(0, 2).join(" · ")}</span>}
              {entry.tip && (
                <span>
                  提示：
                  <MixedText text={entry.tip.split("\n")[0]} />
                </span>
              )}
            </p>
          )}
        </div>
        <div className="feedback-actions">
          {canRegrade && intervals && (
            <div className="feedback-regrade" role="group" aria-label="微调记忆评级">
              {REGRADE_OPTS.map((o) => (
                <button
                  key={o.grade}
                  type="button"
                  className={`chip-btn ${grade === o.grade ? "is-on" : ""}`}
                  aria-pressed={grade === o.grade}
                  onClick={() => onRegrade(o.grade)}
                >
                  <kbd>{o.keyHint}</kbd> {o.label} <small>{formatInterval(intervals[o.grade])}</small>
                </button>
              ))}
            </div>
          )}
          {canUndo && (
            <button type="button" className="btn btn-ghost feedback-undo" onClick={onUndo} title="撤销本次作答并重做 (Z)">
              <RotateCcw size={16} /> 撤销
            </button>
          )}
          <button type="button" className="btn btn-ghost feedback-more" onClick={() => openWord(entry.id)}>
            <BookOpen size={18} /> 详情
          </button>
          <button ref={btn} className={`btn btn-xl ${correct ? "btn-sage" : "btn-terra"}`} onClick={onNext}>
            继续 <ArrowRight size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

function Summary({ session, stopped }: { session: ActiveSession; stopped: boolean }) {
  const atlas = useAtlas();
  useEffect(() => {
    if (!stopped && store.get().settings.sfx) void cue("complete");
  }, [stopped]);
  const editing = useContext(Editing);
  const stats = sessionStats(session);
  const oversized = useStore(s => legacyCompletion(s.progress, s.settings)?.tooLarge);
  const guard = useStoreShallow(journeyGuard);
  const words = Object.keys(session.graded).map((id) => atlas.byId.get(id)!).filter(Boolean);
  const wrong = words.filter((w) => session.graded[w.id] === Rating.Again);
  const minutes = Math.max(1, Math.round((session.seconds ?? ((session.finished ?? Date.now()) - session.started) / 1000) / 60));
  const done = () => void runJourney(guard, "replace", () => {
    store.progress((p) => ({ ...p, session: null }));
  }, () => go({ page: "today" }));
  const again = () => void runJourney(guard, "replace", () => {
    store.progress(p => ({ ...p, session: buildSession(atlas, p, store.get().settings, { ids: wrong.map(w => w.id) }) }));
  });
  return (
    <div className="learn summary" inert={editing} tabIndex={-1}>
      <div className="summary-card">
        <div className="summary-sky">
          <Galaxy mode="mini" highlight={words.map((w) => w.id)} ignite />
          <p>这一程点亮了 {words.length} 颗星</p>
        </div>
        <Adjust />
        <p className="eyebrow">{stopped ? "今天已暂停，可调整计划恢复" : "这一程结束了"}</p>
        <h1 className="display">{stats.accuracy >= 90 ? "漂亮的一程。" : stats.accuracy >= 60 ? "稳稳向前。" : "错过的，会再相遇。"}</h1>
        <div className="summary-stats">
          <Ring value={stats.accuracy / 100} size={128} tone={stats.accuracy >= 60 ? "sage" : "terra"}>
            <b>{stats.accuracy}%</b>
            <small>首次正确</small>
          </Ring>
          <dl>
            <div>
              <dt>新词</dt>
              <dd>{stats.fresh}</dd>
            </div>
            <div>
              <dt>复习</dt>
              <dd>{stats.reviewed}</dd>
            </div>
            <div>
              <dt>用时</dt>
              <dd>
                {minutes}
                <small>分钟</small>
              </dd>
            </div>
          </dl>
        </div>
        <ul className="summary-words">
          {words.map((w) => (
            <li key={w.id} className={session.graded[w.id] === Rating.Again ? "is-wrong" : ""}>
              <Illustration src={atlas.img(w, "thumb")} word={w.word} topic={w.topic} art={plateArticle(w)} />
              <span lang="fr">{w.word}</span>
              <small>{w.zh}</small>
            </li>
          ))}
        </ul>
        <p className="summary-note">FSRS 已为每个词排好下次相遇的时间。答错的词，会更早回来。</p>
        {oversized && <p className="summary-note">旧版总量超过可编辑上限。完成或重练将保留成绩，后续按每日设置安排。也可先调整今日计划。</p>}
        <div className="summary-actions">
          {wrong.length > 0 && (
            <button className="btn btn-ghost" onClick={again}>
              <RotateCcw size={18} /> 再练 {wrong.length} 个错词
            </button>
          )}
          <button className="btn btn-ghost" onClick={() => shareSession(atlas, session)}>
            <Share2 size={18} /> 分享成绩卡
          </button>
          <button className="btn btn-primary btn-xl" onClick={done} ref={b => { if (!editing) b?.focus({ preventScroll: true }); }}>
            完成 <ArrowRight size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

export { useKeys } from "../lib/keys";
