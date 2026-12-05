import { Check, ChevronDown, Plus, RefreshCw, Sparkles } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cacheGet, cachePut } from "../ai/cache";
import { getAiConfig, ready, useAiConfig } from "../ai/config";
import { explainWord, type WordExplanation } from "../ai/tasks";
import { useAtlas } from "../atlas/context";
import type { Entry } from "../atlas/types";
import { keepInView, settleKeepInView } from "../lib/keep-in-view";
import { href, openWord } from "../lib/router";
import { addToCard, findSame, headOf, ownParts, removeFromCard, type CardItem } from "../store/decks";
import { useStore } from "../store/store";
import { MixedText } from "./MixedText";
import { SpeakBoth } from "./Speak";
import { toast } from "./Toast";
import { Highlight } from "./WordText";

const OPEN_KEY = "word-atlas:ai-explain-open";
const readOpen = () => {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
};
const writeOpen = (v: boolean) => {
  try {
    localStorage.setItem(OPEN_KEY, v ? "1" : "0");
  } catch {
    /* private mode: just not remembered */
  }
};

interface Saved {
  at: number;
  provider: string;
  model: string;
  data: WordExplanation;
}

const PROVIDER: Record<string, string> = { openai: "OpenAI", deepseek: "DeepSeek", anthropic: "Anthropic", gemini: "Google Gemini", openrouter: "OpenRouter" };
const key = (e: Entry) => `explain:${e.id}:${e.w}`;

// kept here too: what was clicked in the explanation stays where it was (see lib/keep-in-view)
export { keepInView };

type PickState = "mine" | "card" | "none";

/**
 * 加到卡片 for one item of the explanation: add it, take it off again, or say the card already has it.
 * `label` names the item for screen readers (the visible text stays first in the name).
 */
function Pick({ state, what = "加到卡片", label, onClick, keep = keepInView }: { state: PickState; what?: string; label?: string; onClick: () => void; keep?: (el: HTMLElement, change: () => void) => void }) {
  const text = state === "mine" ? "已加 · 移除" : state === "card" ? "卡片已有" : what;
  return (
    <button
      type="button"
      className={`chip-btn ai-add aie-pick ${state === "mine" ? "is-mine" : state === "card" ? "is-card" : ""}`}
      onClick={(e) => keep(e.currentTarget, onClick)}
      disabled={state === "card"}
      aria-pressed={state === "card" ? undefined : state === "mine"}
      aria-label={label ? `${text}：${label}` : undefined}
      title={state === "mine" ? "已经加到卡片上；点一下移除" : state === "card" ? "卡片上本来就有" : "加到这个词的卡片上"}
    >
      {state === "mine" ? <Check size={13} aria-hidden="true" /> : state === "none" ? <Plus size={13} aria-hidden="true" /> : null}
      <span>{text}</span>
    </button>
  );
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A titled part of the explanation, with how many items it holds. */
function Section({ title, count, className = "", children }: { title: string; count: number; className?: string; children: ReactNode }) {
  return (
    <section className={`aie-section ${className}`}>
      <h4 className="aie-sec-title">
        {title}
        <span className="aie-count">
          {count}
          <span className="aie-sr"> 条</span>
        </span>
      </h4>
      {children}
    </section>
  );
}

/**
 * AI 讲解: the word's senses with how they are used, near-synonyms and how they differ, antonyms, collocations,
 * points to watch and its family, written by the 生成卡片 service. Kept on this device after the first time.
 * Every item can be put on the card (加到卡片) and taken off again: meanings, examples, synonyms, antonyms,
 * collocations, points and family words.
 *
 * Laid out as one card: a head with the tools (重新生成, 收起 / 展开), the summary always in view, a glance at what
 * is inside while folded, and the full explanation in sections when open, with 收起讲解 again at its foot.
 */
export function AiExplain({ entry }: { entry: Entry }) {
  const ai = useAiConfig();
  const atlas = useAtlas();
  const [saved, setSaved] = useState<Saved | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // the full explanation is long: folded to its summary until the learner opens it (remembered on this device)
  const [open, setOpen] = useState(() => readOpen());
  const bodyId = useId();
  const titleId = useId();
  const cardRef = useRef<HTMLElement | null>(null);
  // the head's 收起 / 展开详情 stays on the screen in both states: the focus goes there when the clicked button goes away
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const setOpenSaved = (v: boolean) => {
    writeOpen(v);
    setOpen(v);
  };
  /** Open from the bar under the glance: the bar goes away, the focus moves to the head's toggle. */
  const openFromGlance = () => {
    setOpenSaved(true);
    requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }));
  };
  /**
   * Fold from the foot of a long explanation: when the card's top went above the screen, bring it back below the
   * sheet's top edge (in a sheet: only the sheet scrolls) or below the page's sticky bars (on a page); the focus moves
   * to the head's toggle, as the foot goes away.
   */
  const foldFromFoot = () => {
    setOpenSaved(false);
    requestAnimationFrame(() => {
      const card = cardRef.current;
      if (!card) return;
      const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior: ScrollBehavior = reduce ? "auto" : "smooth";
      const cardTop = card.getBoundingClientRect().top;
      const sheet = card.closest<HTMLElement>(".sheet");
      if (sheet) {
        const sheetTop = sheet.getBoundingClientRect().top;
        if (cardTop < sheetTop + 16) {
          const top = Math.max(0, sheet.scrollTop + cardTop - sheetTop - 16);
          // (scrollTo returns nothing: a `?? scrollTop =` fallback would cut the smooth scroll short)
          if (typeof sheet.scrollTo === "function") sheet.scrollTo({ top, behavior });
          else sheet.scrollTop = top;
        }
      } else {
        const stickyBottom = Math.max(0, ...[...document.querySelectorAll<HTMLElement>(".learn-top, .topbar")].map((el) => el.getBoundingClientRect().bottom));
        const offset = stickyBottom + 12;
        if (cardTop < offset) window.scrollTo({ top: Math.max(0, window.scrollY + cardTop - offset), behavior });
      }
      toggleRef.current?.focus({ preventScroll: true });
    });
  };
  const ctrl = useRef<AbortController | null>(null);
  // what the learner added to this card themselves (removable), as opposed to the atlas's own text
  // (the selectors return stored values as they are: a new object here would re-render forever)
  const custom = useStore((s) => s.progress.custom);
  const edits = useStore((s) => s.progress.edits);
  const mine = ownParts({ custom, edits }, entry.id);
  // the saved explanation belongs to this word and spelling: reload it when they change
  const savedKey = key(entry);
  // the card changed (an item was added or taken off): a button clicked while the card was loading again stays in place
  // (the card around this panel, or the panel itself when shown alone): a click on another card is left alone
  const scopeOf = () => cardRef.current?.closest<HTMLElement>(".entry") ?? cardRef.current;
  useLayoutEffect(() => {
    settleKeepInView(scopeOf(), entry);
  }, [entry]);
  const keep = (el: HTMLElement, change: () => void) => keepInView(el, change, scopeOf(), entry);

  useEffect(() => {
    let live = true;
    setSaved(undefined);
    void cacheGet<Saved>(savedKey).then((x) => live && setSaved(x ?? null));
    return () => {
      live = false;
      // a request for the word (or spelling) left behind: stopped, and its answer is not shown here
      ctrl.current?.abort();
      ctrl.current = null;
      setBusy(false);
    };
  }, [savedKey]);

  const run = async () => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    const targetKey = savedKey;
    const stale = () => c.signal.aborted || ctrl.current !== c;
    setBusy(true);
    try {
      const data = await explainWord(
        { word: entry.w, pos: entry.senses.map((s) => s.pos).filter(Boolean).join(" / "), zh: entry.senses.map((s) => s.zh).filter(Boolean).join("；"), examples: entry.ex.map((x) => x.en) },
        c.signal,
      );
      if (stale()) return;
      const cfg = getAiConfig();
      const next: Saved = { at: Date.now(), provider: cfg.text.provider, model: cfg.text.model, data };
      await cachePut(targetKey, next);
      if (stale()) return;
      setSaved(next);
      setOpenSaved(true);
    } catch (e) {
      if (!stale()) toast((e as Error).message || "生成失败", "warn");
    } finally {
      if (ctrl.current === c) {
        ctrl.current = null;
        setBusy(false);
      }
    }
  };

  if (saved === undefined) return null;

  if (!saved)
    return (
      <section ref={cardRef} className={`block ai-explain aie is-empty ${busy ? "is-busy" : ""}`} aria-labelledby={titleId}>
        <div className="aie-head">
          <div className="aie-head-main">
            <span className="aie-mark" aria-hidden="true">
              <Sparkles size={16} />
            </span>
            <h3 className="aie-title" id={titleId}>
              AI 词汇深度讲解
            </h3>
          </div>
        </div>
        <p className="aie-lede">核心义项与语境例句 · 近反义辨析 · 高频搭配 · 易错注意点 · 同根词族</p>
        {ready.text(ai) ? (
          <div className="aie-cta">
            <div className="aie-cta-actions">
              <button type="button" className="btn btn-primary aie-generate" onClick={run} disabled={busy} aria-busy={busy}>
                {busy ? <RefreshCw size={16} className="spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
                {busy ? "正在生成讲解…" : "生成 AI 讲解"}
              </button>
            </div>
            <p className="aie-cta-note" aria-live="polite">
              {busy ? "大约需要 10–30 秒，可以先看下面的例句。" : "生成一次后保存在这台设备上，再打开不重复收费。"}
            </p>
          </div>
        ) : (
          <p className="aie-setup">
            在 <a href={href({ page: "me" })}>我的 → AI 接口</a> 设置 AI 文本服务后，就可以让 AI 讲解这个词。
          </p>
        )}
      </section>
    );

  const d = saved.data;
  const link = (fr: string) => findSame(atlas, fr)[0]?.id;
  const word = (fr: string) => {
    const id = link(fr);
    return id ? (
      <button type="button" className="link aie-word is-link" lang="fr" onClick={() => openWord(id)} title={`查看 ${fr}`}>
        {fr}
      </button>
    ) : (
      <b className="aie-word" lang="fr">
        {fr}
      </b>
    );
  };
  /** Whether the learner added it (mine), the card has it anyway (card), or neither. */
  const stateOf = (inMine: boolean, onCard: boolean): PickState => (inMine ? "mine" : onCard ? "card" : "none");
  const put = (item: CardItem) => addToCard(entry.id, item, entry) || toast("卡片上这一栏已经满了，先移除几条再加", "warn");

  const colState = (fr: string) => stateOf(!!mine.col?.some((c) => same(headOf(c), fr)), entry.col.some((c) => same(headOf(c), fr)));
  const tipState = (t: string) => stateOf((mine.tip ?? "").split("\n").some((x) => x.trim() === t.trim()), entry.tip.includes(t));
  const senseState = (zh: string) => stateOf(!!mine.senses?.some((x) => same(x.zh, zh)), entry.senses.some((x) => same(x.zh, zh)));
  const exState = (fr: string) => stateOf(!!mine.ex?.some((x) => same(x.fr, fr)), entry.ex.some((x) => same(x.en, fr)));
  const relState = (k: "syn" | "ant" | "fam", fr: string) => stateOf(!!mine[k]?.some((x) => same(headOf(x), fr)), entry[k].some((x) => same(headOf(x), fr)));
  const related = (x: { fr: string; zh: string }) => (x.zh ? `${x.fr} (${x.zh})` : x.fr);
  const relPick = (k: "syn" | "ant" | "fam", x: { fr: string; zh: string }) => {
    const st = relState(k, x.fr);
    return <Pick state={st} label={x.fr} keep={keep} onClick={() => (st === "mine" ? removeFromCard(entry.id, { [k]: x.fr }) : put({ [k]: related(x) }))} />;
  };
  /** A word with its gloss and its 加到卡片, on one line however long the gloss. */
  const relRow = (k: "syn" | "ant" | "fam", x: { fr: string; zh: string }) => (
    <div className="aie-row">
      <p className="aie-term">
        {word(x.fr)}
        {x.zh && (
          <span className="aie-gloss">
            <MixedText text={x.zh} />
          </span>
        )}
      </p>
      {relPick(k, x)}
    </div>
  );

  const glance = [
    [d.senses.length, "个义项"],
    [d.collocations.length, "组搭配"],
    [d.synonyms.length, "组辨析"],
    [d.antonyms.length + d.family.length, d.antonyms.length && d.family.length ? "个反义 / 同族词" : d.antonyms.length ? "个反义词" : "个同族词"],
    [d.tips.length, "条注意"],
  ].filter(([n]) => (n as number) > 0) as [number, string][];
  const total = d.senses.length + d.collocations.length + d.synonyms.length + d.antonyms.length + d.family.length + d.tips.length;

  return (
    <section ref={cardRef} className={`block ai-explain aie is-saved ${open ? "is-open" : "is-folded"} ${busy ? "is-busy" : ""}`} aria-labelledby={titleId}>
      <div className="aie-head">
        <div className="aie-head-main">
          <span className="aie-mark" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          <h3 className="aie-title" id={titleId}>
            AI 讲解
          </h3>
          <span className="aie-badge" title="保存在这台设备上，再打开不重复收费">
            本地已存
          </span>
        </div>
        <div className="aie-head-tools aie-actions">
          <button type="button" className="aie-tool aie-redo-btn" onClick={run} disabled={busy} aria-busy={busy} title="让 AI 重新写一遍">
            <RefreshCw size={13} className={busy ? "spin" : ""} aria-hidden="true" />
            <span>{busy ? "生成中…" : "重新生成"}</span>
          </button>
          {total > 0 && (
            <button ref={toggleRef} type="button" className="aie-tool aie-toggle is-strong" onClick={() => setOpenSaved(!open)} aria-expanded={open} aria-controls={bodyId}>
              <span>{open ? "收起" : "展开详情"}</span>
              <ChevronDown size={14} className={`aie-chev ${open ? "is-flipped" : ""}`} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {d.summary && (
        <p className="aie-summary">
          <MixedText text={d.summary} />
        </p>
      )}

      {!open && total > 0 && (
        <div className="aie-folded">
          <ul className="aie-glance" aria-label="讲解概览">
            {glance.map(([n, what]) => (
              <li key={what}>
                <b>{n}</b> {what}
              </li>
            ))}
          </ul>
          <button type="button" className="aie-expand" onClick={openFromGlance} aria-expanded={false} aria-controls={bodyId}>
            展开全部讲解
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="aie-body" id={bodyId} hidden={!open || total === 0}>
        {open && total > 0 && (
          <>
            <p className="aie-hint">每条都能「加到卡片」，加过的再点一下就移除。</p>

            {d.senses.length > 0 && (
              <Section title="核心义项与例句" count={d.senses.length}>
                <ol className="aie-senses ai-senses">
                  {d.senses.map((s, i) => {
                    const st = senseState(s.zh);
                    const xs = s.example ? exState(s.example) : "none";
                    return (
                      <li key={i} className="aie-sense">
                        <div className="aie-sense-head">
                          <p className="aie-sense-label">
                            {d.senses.length > 1 && (
                              <span className="sense-no" aria-label={`义项 ${i + 1}`}>
                                {i + 1}
                              </span>
                            )}
                            {s.pos && <span className="pos">{s.pos}</span>}
                            <b className="aie-sense-zh">
                              <MixedText text={s.zh} />
                            </b>
                          </p>
                          <Pick
                            keep={keep}
                            state={st}
                            what="加这个意思"
                            label={s.zh}
                            onClick={() => (st === "mine" ? removeFromCard(entry.id, { sense: s.zh }) : put({ sense: { pos: s.pos, zh: s.zh } }))}
                          />
                        </div>
                        {s.explain && (
                          <p className="aie-sense-explain">
                            <MixedText text={s.explain} />
                          </p>
                        )}
                        {s.example && (
                          <div className="aie-example">
                            <p className="aie-example-fr">
                              <span lang="fr">
                                <Highlight text={s.example} word={entry.w} />
                              </span>
                              <SpeakBoth text={s.example} className="aie-speak" />
                            </p>
                            <div className="aie-example-foot">
                              {s.exampleZh && (
                                <p className="aie-example-zh">
                                  <MixedText text={s.exampleZh} />
                                </p>
                              )}
                              <Pick
                                keep={keep}
                                state={xs}
                                what="加这条例句"
                                label={s.example}
                                onClick={() => (xs === "mine" ? removeFromCard(entry.id, { ex: s.example }) : put({ ex: { fr: s.example, zh: s.exampleZh } }))}
                              />
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </Section>
            )}

            {d.synonyms.length > 0 && (
              <Section title="近义辨析" count={d.synonyms.length}>
                <ul className="aie-list aie-syns">
                  {d.synonyms.map((x) => (
                    <li key={x.fr} className="aie-syn-item">
                      {relRow("syn", x)}
                      {x.diff && (
                        <p className="aie-diff">
                          <MixedText text={x.diff} />
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            {d.collocations.length > 0 && (
              <Section title="常用搭配" count={d.collocations.length}>
                <ul className="aie-list aie-cols">
                  {d.collocations.map((c) => {
                    const st = colState(c.fr);
                    return (
                      <li key={c.fr} className="aie-col">
                        <p className="aie-col-text">
                          <span className="aie-col-fr" lang="fr">
                            {c.fr}
                          </span>
                          {c.zh && (
                            <small className="aie-col-zh">
                              <MixedText text={c.zh} />
                            </small>
                          )}
                        </p>
                        <Pick state={st} label={c.fr} keep={keep} onClick={() => (st === "mine" ? removeFromCard(entry.id, { col: c.fr }) : put({ col: c.zh ? `${c.fr}｜${c.zh}` : c.fr }))} />
                      </li>
                    );
                  })}
                </ul>
              </Section>
            )}

            {(d.antonyms.length > 0 || d.family.length > 0) && (
              <div className="aie-rel-groups">
                {d.antonyms.length > 0 && (
                  <Section title="反义词" count={d.antonyms.length}>
                    <ul className="aie-list aie-rels">
                      {d.antonyms.map((x) => (
                        <li key={x.fr} className="aie-rel">
                          {relRow("ant", x)}
                        </li>
                      ))}
                    </ul>
                  </Section>
                )}
                {d.family.length > 0 && (
                  <Section title="同根词族" count={d.family.length}>
                    <ul className="aie-list aie-rels">
                      {d.family.map((x) => (
                        <li key={x.fr} className="aie-rel">
                          {relRow("fam", x)}
                        </li>
                      ))}
                    </ul>
                  </Section>
                )}
              </div>
            )}

            {d.tips.length > 0 && (
              <Section title="易错与注意点" count={d.tips.length}>
                <ol className="aie-tips">
                  {d.tips.map((t, i) => {
                    const st = tipState(t);
                    return (
                      <li key={t} className="aie-tip">
                        <span className="aie-tip-no" aria-hidden="true">
                          {i + 1}
                        </span>
                        <p className="aie-tip-text">
                          <MixedText text={t} splitLead />
                        </p>
                        <Pick state={st} label={`注意点 ${i + 1}`} keep={keep} onClick={() => (st === "mine" ? removeFromCard(entry.id, { tip: t }) : put({ tip: t }))} />
                      </li>
                    );
                  })}
                </ol>
              </Section>
            )}

            <footer className="aie-foot">
              <p className="aie-meta">
                {PROVIDER[saved.provider] ?? saved.provider} · {saved.model} · {new Date(saved.at).toLocaleDateString("zh-CN")} · 本地缓存，请结合词典核对
              </p>
              <button type="button" className="aie-tool aie-collapse" onClick={foldFromFoot} aria-expanded={open} aria-controls={bodyId}>
                <span>收起讲解</span>
                <ChevronDown size={14} className="aie-chev is-flipped" aria-hidden="true" />
              </button>
            </footer>
          </>
        )}
      </div>

      {total === 0 && (
        <p className="aie-meta aie-meta-solo">
          {PROVIDER[saved.provider] ?? saved.provider} · {saved.model} · {new Date(saved.at).toLocaleDateString("zh-CN")} · 本地缓存，请结合词典核对
        </p>
      )}
    </section>
  );
}
