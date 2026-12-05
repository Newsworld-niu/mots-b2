import { isNative } from "../lib/native";
import { WikiImport } from "./WikiImport";
import { DictionaryLinks } from "./DictionaryLinks";
import { cleanFamily, familiesFor, familyPair, familyHead, useFamilies } from "../lib/families";
import { BookOpen, ImageOff, ImagePlus, Palette, Plus, RefreshCw, Search, Sparkles, Trash2 } from "lucide-react";
import { ready, useAiConfig } from "../ai/config";
import { anotherExample, fillCard, suggestFamily, pictureFor, suggestExtras, type Extras } from "../ai/tasks";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAtlas } from "../atlas/context";
import type { Entry } from "../atlas/types";
import { openWord } from "../lib/router";
import { addToDeck, cardContentNow, cleanCollocations, cleanRelated, createCustomWord, deleteCustomWord, findSame, headOf, ownParts, partsNotWhole, PART_NAMES, senseKey, setWordEdit, updateCustomWord, type OwnParts } from "../store/decks";
import { cancelKeepInView, keepInView } from "../lib/keep-in-view";
import { MAX_COLLOCATIONS, MAX_EXAMPLES, MAX_OWN_SENSES, MAX_RELATED, MAX_TIP, store, useStore, type OwnSense, type UserExample, type WordEdit } from "../store/store";
import { joinGlosses, lookupDict, type DictHit } from "../lib/dict";
import type { Seed } from "../lib/lookup";
import { fileToImage, setImage, useImages } from "../store/images";
import { pictureFromUrl, searchPictures, type PictureHit } from "../lib/picture";
import { confirmAction } from "./ConfirmSheet";
import { toast } from "./Toast";

export const POS_CHOICES: [string, string][] = [
  ["n.m.", "阳性名词（un）"],
  ["n.f.", "阴性名词（une）"],
  ["n.", "名词（阴阳同形 / 复数）"],
  ["v.", "动词"],
  ["adj.", "形容词"],
  ["adv.", "副词"],
  ["loc.", "短语 / 表达"],
  ["prép.", "介词"],
  ["conj.", "连词"],
  ["pron.", "代词"],
  ["interj.", "感叹词"],
  ["", "其他"],
];

/**
 * The choices of a 词性 list: the usual ones, and the part of speech the line has when it is none of them (as 加到卡片
 * and AI 讲解 store it, e.g. v.pr.): shown and kept as it is until the learner picks another one.
 */
function posChoices(value: string): [string, string][] {
  return value && !POS_CHOICES.some(([k]) => k === value) ? [[value, value], ...POS_CHOICES] : POS_CHOICES;
}

type Props =
  | {
      mode: "create";
      deckId?: string;
      initial?: string;
      /** Content picked from a lookup: the form starts with it (自动填写·待核对). */
      seed?: Seed;
      /** Whether the seed counts as filled in automatically (自动填写·待核对; default true). False: content the learner's own data gave. */
      seedAuto?: boolean;
      /** Without `deckId`: an existing card of that spelling is picked instead of a new one (the caller puts it where it belongs). */
      onPickExisting?: (id: string) => void;
      /** The caller tells the learner what happened after saving (no "已添加" from the form). */
      suppressCreateToast?: boolean;
      onDone: (id: string | null) => void;
    }
  | { mode: "custom"; id: string; onDone: (id: string | null) => void }
  | {
      mode: "atlas";
      id: string;
      original: { zh: string };
      /** The card as shown (EntryView): used when the atlas has no cached copy of the entry at hand. */
      entry?: Entry;
      onDone: (id: string | null) => void;
    };

/**
 * The card's examples. With the 生成卡片 service set up, each row has an AI button: it writes a sentence into an empty
 * row and replaces the sentence of a filled one with a different one.
 *
 * `onChange` works on the form's latest list (what 加到卡片 or the AI added meanwhile is in it). An AI sentence goes
 * into the row it was asked for only while that row is still there as it was: a row deleted, changed by the learner or
 * given way to an example added meanwhile drops the reply (rows are told apart by the row itself, not by position).
 */
function Examples({ list, onChange, word, meaning }: { list: UserExample[]; onChange: (f: (cur: UserExample[]) => UserExample[]) => void; word: string; meaning: string }) {
  const ai = useAiConfig();
  const [busy, setBusy] = useState<UserExample | null>(null);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  // another French word in the form: a sentence still being written for the one before is not wanted
  const wordKey = word.trim();
  const wordNow = useRef(wordKey);
  useEffect(() => {
    if (wordNow.current === wordKey) return;
    wordNow.current = wordKey;
    job.current?.abort();
    job.current = null;
    setBusy(null);
  }, [wordKey]);
  const set = (target: UserExample, patch: Partial<UserExample>) => onChange((cur) => cur.map((x) => (x === target ? { ...x, ...patch } : x)));
  const renew = async (target: UserExample) => {
    const asked = word.trim();
    if (!asked) return toast("先填法语", "warn");
    job.current?.abort();
    const c = new AbortController();
    job.current = c;
    setBusy(target);
    try {
      const x = await anotherExample({ word: asked, meaning: meaning.trim(), replaces: target.fr.trim(), avoid: list.map((e) => e.fr.trim()) }, c.signal);
      if (c.signal.aborted || job.current !== c || wordNow.current !== asked) return;
      if (!x.fr) return toast("AI 没有写出例句，再试一次", "warn");
      let dropped = null as "gone" | "twice" | null;
      onChange((cur) => {
        const i = cur.indexOf(target);
        // the row is gone or no longer as it was asked for, or the sentence is in the form already: nothing changes
        if (i < 0) dropped = "gone";
        else if (cur.some((e, j) => j !== i && norm(e.fr) === norm(x.fr))) dropped = "twice";
        else return cur.map((e, j) => (j === i ? { fr: x.fr, zh: x.zh } : e));
        return cur;
      });
      if (dropped) toast(dropped === "gone" ? "这一行已经改动或删除，AI 写的例句没有放进去" : "AI 写的这句已经在例句里了", "warn");
    } catch (e) {
      if (!c.signal.aborted) toast((e as Error).message, "warn");
    } finally {
      if (job.current === c) {
        job.current = null;
        setBusy(null);
      }
    }
  };
  return (
    <div className="wf-examples">
      {list.map((x, i) => (
        <div key={i} className="wf-example">
          <input lang="fr" value={x.fr} onChange={(e) => set(x, { fr: e.target.value, src: undefined, hl: undefined })} placeholder="法语例句，例如 Je mange un avocat." maxLength={400} spellCheck={false} />
          <input value={x.zh} onChange={(e) => set(x, { zh: e.target.value })} placeholder="中文翻译（可不填）" maxLength={400} />
          <div className="wf-example-tools">
            {ready.text(ai) && (
              <button type="button" className="icon-btn" onClick={() => renew(x)} disabled={busy !== null} aria-label={x.fr.trim() ? "让 AI 换一句" : "让 AI 写一句"} title={x.fr.trim() ? "不满意？让 AI 换一句" : "让 AI 写一句"}>
                {busy === x ? <RefreshCw size={16} className="spin" /> : x.fr.trim() ? <RefreshCw size={16} /> : <Sparkles size={16} />}
              </button>
            )}
            {list.length > 1 && (
              <button type="button" className="icon-btn" onClick={() => onChange((cur) => cur.filter((e) => e !== x))} aria-label="删除这条例句" title="删除这条例句">
                <Trash2 size={16} />
              </button>
            )}
          </div>
        </div>
      ))}
      {list.length < MAX_EXAMPLES && (
        <button type="button" className="link" onClick={() => onChange((cur) => [...cur, { fr: "", zh: "" }])}>
          <Plus size={14} /> 再加一条例句
        </button>
      )}
    </div>
  );
}

/** Further meanings, each on its own line of the card (after the first one above). */
function MoreSenses({ list, onChange, atlasMode }: { list: OwnSense[]; onChange: (l: OwnSense[]) => void; atlasMode: boolean }) {
  const set = (i: number, patch: Partial<OwnSense>) => onChange(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="wf-field">
      <span>{atlasMode ? "我加的意思（排在词库义项后面）" : "其他意思（不同的意思分开写，卡片上各占一行）"}</span>
      <div className="wf-senses">
        {list.map((x, i) => (
          <div key={i} className="wf-sense wf-extra-sense">
            <select value={x.pos} onChange={(e) => set(i, { pos: e.target.value })} aria-label="词性">
              {posChoices(x.pos).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <input value={x.zh} onChange={(e) => set(i, { zh: e.target.value })} placeholder="例如 牛油果" maxLength={300} aria-label="中文意思" />
            <button type="button" className="icon-btn" onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label="删除这个意思" title="删除这个意思">
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {list.length < MAX_OWN_SENSES && (
          <button type="button" className="link" onClick={() => onChange([...list, { pos: "", zh: "" }])}>
            <Plus size={14} /> 再加一个意思
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Add a word the atlas does not have, edit one the learner made, or change an atlas word's gloss and examples.
 * A changed atlas word reads the same in every deck (progress and text belong to the word).
 */
export function WordForm(props: Props) {
  const atlas = useAtlas();
  const custom = useStore((s) => (props.mode === "custom" ? s.progress.custom?.[props.id] : undefined));
  const edit = useStore((s) => (props.mode === "atlas" ? s.progress.edits?.[props.id] : undefined));
  const deckWords = useStore((s) => (props.mode === "create" && props.deckId ? s.progress.decks?.find((d) => d.id === props.deckId)?.words : undefined));
  const seed = props.mode === "create" ? props.seed : undefined;
  const [w, setW] = useState(props.mode === "create" ? props.initial ?? seed?.w ?? "" : custom?.w ?? "");
  const [pos, setPos] = useState(custom?.pos ?? (seed ? (POS_CHOICES.some(([k]) => k === seed.pos) ? seed.pos : "") : "n.m."));
  const [zh, setZh] = useState(props.mode === "atlas" ? edit?.zh ?? "" : custom?.zh ?? seed?.zh ?? "");
  const zhNow = useRef(zh);
  zhNow.current = zh;
  // an atlas word: the atlas's own glosses and examples (kept in `orig` once the word has been changed).
  // The cached entry first (the card passed in may show the studied sense first); the card itself when the
  // entry's chunk is not cached at the moment.
  const shown = props.mode === "atlas" ? atlas.peek(props.id) ?? props.entry : undefined;
  const origSenses = shown?.orig?.senses ?? shown?.senses.map((s) => s.zh) ?? [];
  const origEx = shown?.orig?.ex ?? shown?.ex ?? [];
  // an atlas word's collocations and 注意点 as on the card now: the atlas's own (from the entry, which may be a copy kept
  // while the word loads again) with the latest edit, never the entry's own lists (older than the store then)
  const cardParts = (e: WordEdit | undefined) => {
    const base = props.mode === "atlas" ? atlas.peek(props.id) ?? props.entry : undefined;
    return base ? cardContentNow(base, e) : { col: e?.col ?? [], tip: e?.tip ?? "", syn: e?.syn ?? [], ant: e?.ant ?? [], fam: e?.fam ?? [] };
  };
  const [cardAtStart] = useState(() => (props.mode === "atlas" ? cardParts(edit) : undefined));
  const [glosses, setGlosses] = useState<string[]>(() => (props.mode === "atlas" ? edit?.zhMore ?? [] : []));
  // the atlas examples taken off (true) or put back (false) in this form, by number: the others are as the card has
  // them now (× or 恢复 on the card while the form is open is taken in, and kept by the next save)
  const [hideExOps, setHideExOps] = useState<Record<number, boolean>>({});
  const hiddenNow = edit?.hideEx ?? [];
  const isHidden = (i: number) => (i in hideExOps ? hideExOps[i] : hiddenNow.includes(i));
  const setHidden = (i: number, off: boolean) => setHideExOps((o) => ({ ...o, [i]: off }));
  const seenHideEx = useRef<number[]>(hiddenNow);
  const [ipa, setIpa] = useState(custom?.ipa ?? seed?.ipa ?? "");
  const ipaNow = useRef(ipa);
  ipaNow.current = ipa;
  // custom words: the note is the card's 注意点; atlas words: an own 注意点 shown before the atlas tip
  const [note, setNoteRaw] = useState(cardAtStart ? cardAtStart.tip : custom?.note ?? seed?.note ?? "");
  const [col, setColRaw] = useState<Pair[]>(() => toPairs(cardAtStart ? cardAtStart.col : custom?.col ?? seed?.col));
  // the latest form values, for what an AI reply adds to after its wait
  const colNow = useRef(col);
  colNow.current = col;
  const noteNow = useRef(note);
  noteNow.current = note;
  // whether the learner (or the AI in this form) changed the collocations or the 注意点: an atlas word's save writes
  // them as the card's content only then (what changes on the card besides is taken in without counting)
  const colTouched = useRef(false);
  const noteTouched = useRef(false);
  const setCol = (next: Pair[] | ((prev: Pair[]) => Pair[])) => {
    colTouched.current = true;
    setColRaw(next);
  };
  const setNote = (next: string | ((prev: string) => string)) => {
    noteTouched.current = true;
    setNoteRaw(next);
  };
  const [ex, setEx] = useState<UserExample[]>(() => {
    const src = props.mode === "atlas" ? edit?.ex : custom?.ex ?? seed?.ex;
    return src?.length ? src.map((x) => ({ ...x })) : [{ fr: "", zh: "" }];
  });
  const exNow = useRef(ex);
  exNow.current = ex;
  /**
   * The examples changed from the latest list, which every change goes through (the rows, an AI reply after its wait,
   * what 加到卡片 adds meanwhile): `exNow` has it at once, so a reply coming later works on it, never on an older list.
   */
  const changeEx = (f: (cur: UserExample[]) => UserExample[]) => {
    const next = f(exNow.current);
    if (next === exNow.current) return;
    exNow.current = next;
    setEx(next);
  };
  // further meanings, each shown on its own line of the card
  const progress = useStore(s=>s.progress);
  const baseFamilies = useFamilies();
  const famTouchedRef = useRef(false);
  // an atlas word: the learner's family words, else the card's own (built in), else its proposed family group
  const [fam, setFamRaw] = useState<string[]>(
    () =>
      (props.mode === "atlas"
        ? edit?.fam ?? (shown?.fam?.length ? shown.fam : familiesFor(atlas, progress, baseFamilies).find((f) => f.id === props.id)?.examples)
        : custom?.fam ?? seed?.fam) ?? [],
  );
  // whether the learner (or the AI in this form) changed the family words: a save writes them only then (an atlas
  // word left alone keeps the atlas's own family, or its proposed group, as it is: `fam` stays unset)
  const setFam = (next: string[] | ((prev: string[]) => string[])) => {
    famTouchedRef.current = true;
    setFamRaw(next);
  };
  const famNow = useRef(fam);
  famNow.current = fam;
  /** The family words with what the AI proposes merged in; touched only when that changes them. */
  const mergeFamNow = (add: unknown) => {
    const next = withNewFamily(famNow.current, add);
    if (next !== famNow.current) setFam(next);
  };
  const atlasId = props.mode === "atlas" ? props.id : "";
  // a card with family words of its own keeps them: the proposed group only fills a card without any
  const shownHasFam = !!shown?.fam?.length;
  useEffect(() => {
    if (!atlasId || edit?.fam || shownHasFam || famTouchedRef.current || !baseFamilies.length) return;
    setFamRaw(familiesFor(atlas, progress, baseFamilies).find((f) => f.id === atlasId)?.examples ?? []);
  }, [atlasId, edit?.fam, shownHasFam, baseFamilies, atlas, progress]);
  const familyRows = fam.map((value) => {
    const pair = familyPair(value);
    const match = [...atlas.byId.values()].find((r) => familyHead(r.word) === familyHead(pair.fr));
    return { ...pair, zh: pair.zh || (!value.includes("｜") ? match?.zh : "") || "" };
  });
  const changeFamily = (i: number, patch: Partial<{fr:string;zh:string}>) => setFam(familyRows.map((r,j)=> {
    const next = j===i ? {...r,...patch} : r;
    return `${next.fr}｜${next.zh}`;
  }));
  const savedFamily = formatFamily(familyRows);
  const [familyBusy, setFamilyBusy] = useState(false);
  const [wikiSources,setWikiSources] = useState<string[]>((props.mode === "atlas" ? edit?.wikiSources : custom?.wikiSources) ?? []);
  const [more, setMore] = useState<OwnSense[]>(() => (props.mode === "atlas" ? edit?.senses : custom?.senses ?? seed?.senses)?.map((x) => ({ ...x, pos: x.pos ?? "" })) ?? []);
  const moreNow = useRef(more);
  moreNow.current = more;
  // near and opposite words: kept on the card (picked from a lookup), taken off here
  const [syn, setSyn] = useState<string[]>(() => custom?.syn ?? seed?.syn ?? []);
  const [ant, setAnt] = useState<string[]>(() => custom?.ant ?? seed?.ant ?? []);
  // filled from the offline dictionary in this form: saved as 自动填写·待核对
  const [auto, setAuto] = useState(!!seed && (props.mode !== "create" || props.seedAuto !== false));
  const stored = useImages()[props.mode === "create" ? "" : props.id];
  const [image, setImageState] = useState<string | null | undefined>(undefined); // undefined = unchanged
  const picture = image === undefined ? stored ?? null : image;
  const pictureNow = useRef(picture);
  pictureNow.current = picture;
  const [imgMode, setImgMode] = useState<ImageMode>(() => ((props.mode === "atlas" ? edit?.noImg : custom?.noImg) ? "none" : "upload"));
  const imgModeNow = useRef(imgMode);
  imgModeNow.current = imgMode;
  // counts the learner's picture choices (mode, picture picked or taken off), told at once (before React renders): a
  // picture the AI draws for 一键 AI 补全 is only put in when none was chosen while it was drawn
  const imageVer = useRef(0);
  const chooseImgMode = (m: ImageMode) => {
    if (m !== imgModeNow.current) imageVer.current++;
    imgModeNow.current = m;
    setImgMode(m);
  };
  const choosePicture = (v: string | null) => {
    imageVer.current++;
    pictureNow.current = v;
    setImageState(v);
  };
  const noImg = imgMode === "none";

  const hits = useDictHits(props.mode === "atlas" ? "" : w);
  const fill = (h: DictHit) => {
    setW(h.w);
    setPos(POS_CHOICES.some(([k]) => k === h.p) ? h.p : "");
    if (h.ipa) setIpa(h.ipa);
    if (h.zh?.length) setZh(joinGlosses(h.zh));
    const blank = ex.every((x) => !x.fr.trim());
    if (blank && h.ex?.length) {
      const dictEx: UserExample[] = h.ex.slice(0, 2).map(([fr, z, a, b]) => ({ fr, zh: z, src: "tatoeba", hl: [a, b] }));
      changeEx(() => dictEx);
    }
    // lemma-wide extras from the dictionary fill only what the learner has left empty
    if (h.phrases?.length && col.every((c) => !c.fr.trim())) setCol(h.phrases.slice(0, MAX_COLLOCATIONS).map(([fr, zh]) => ({ fr, zh })));
    if (h.derived?.length && fam.every((x) => !familyPair(x).fr)) setFam(h.derived.slice(0, 12).map(([fr, zh]) => (zh ? `${fr}｜${zh}` : fr)));
    if (h.syn?.length && !syn.length) setSyn(h.syn.slice(0, MAX_RELATED));
    if (h.ant?.length && !ant.length) setAnt(h.ant.slice(0, MAX_RELATED));
    setAuto(true);
  };
  // AI 填写: the word's meanings (listed separately), one example for each, and the pronunciation
  const ai = useAiConfig();
  const [filling, setFilling] = useState(false);
  const [filled, setFilled] = useState(false);
  const fillJob = useRef<AbortController | null>(null);
  const familyJob = useRef<AbortController | null>(null);
  // the rows the AI wrote in this form and the learner has not changed since (told apart by the row itself: a row
  // changed in the form, or added by 加到卡片, is another one): filling again replaces them, and leaves the others alone
  const aiWrote = useRef(new Set<UserExample>());
  const aiWroteSenses = useRef(new Set<OwnSense>());
  useEffect(
    () => () => {
      fillJob.current?.abort();
      familyJob.current?.abort();
    },
    [],
  );
  // the French word the form is about now: an AI reply is for the word it was asked for, and only that one
  const wNow = useRef(w);
  wNow.current = w;
  const wordOf = () => (props.mode === "atlas" ? atlas.byId.get(props.id)?.word ?? "" : wNow.current).trim();
  // another French word typed in (or picked): what the AI is still writing for the word before is not wanted, and the
  // buttons are free at once for the new word
  const wordKey = props.mode === "atlas" ? "" : w.trim();
  const seenWordKey = useRef(wordKey);
  useEffect(() => {
    if (seenWordKey.current === wordKey) return;
    seenWordKey.current = wordKey;
    if (fillJob.current) {
      fillJob.current.abort();
      fillJob.current = null;
      setFilling(false);
    }
    if (familyJob.current) {
      familyJob.current.abort();
      familyJob.current = null;
      setFamilyBusy(false);
    }
  }, [wordKey]);
  const aiFill = async (all = false) => {
    const word = wordOf();
    if (!word) return toast("先填法语", "warn");
    fillJob.current?.abort();
    const job = new AbortController();
    fillJob.current = job;
    // the reply is dropped once the form is about another word (or the fill was stopped)
    const stale = () => job.signal.aborted || fillJob.current !== job || wordOf() !== word;
    // the picture is asked for only if, when the fill was started, AI 生成 was chosen and the card had none, and
    // nothing about the picture changed since (one taken off or chosen, or the mode switched, while the text is written)
    const picVer = imageVer.current;
    const picAtStart = all && imgModeNow.current === "ai" && !pictureNow.current;
    const picWanted = () => picAtStart && !stale() && imgModeNow.current === "ai" && !pictureNow.current && imageVer.current === picVer;
    setFilling(true);
    try {
      // the meaning typed by the learner is kept as the first one; one the AI wrote before is written anew
      const given = filled || zhNow.current.includes("□") ? "" : zhNow.current.trim();
      const f = await fillCard({ word, ...(given ? { given } : {}) }, job.signal);
      if (stale()) return;
      if (!f.valid) return toast(`AI 没有把「${word}」认作要学的法语词，请自己填写`, "warn");
      const [first, ...rest] = f.senses;
      const curZh = zhNow.current;
      const blankZh = !curZh.trim() || curZh.includes("□");
      if (!all || blankZh) {
        zhNow.current = first.zh;
        setZh(first.zh);
        setPos(POS_CHOICES.some(([k]) => k === first.pos) ? first.pos : "");
      }
      const keptMore = moreNow.current.filter((x) => x.zh.trim() && (all || !aiWroteSenses.current.has(x)));
      const haveMore = new Set(keptMore.map((x) => senseKey(x.zh)));
      const freshMore: OwnSense[] = [];
      for (const s of rest) {
        const k = senseKey(s.zh);
        if (!k || haveMore.has(k)) continue;
        haveMore.add(k);
        freshMore.push({ pos: POS_CHOICES.some(([p]) => p === s.pos) ? s.pos : "", zh: s.zh });
      }
      // the AI's further meanings only fill the rows left: those already in the form are kept, even more than a card
      // holds (refused at saving, never cut here)
      const addedMore = freshMore.slice(0, Math.max(0, MAX_OWN_SENSES - keptMore.length));
      aiWroteSenses.current = new Set(addedMore);
      const nextMore = [...keptMore, ...addedMore];
      moreNow.current = nextMore;
      setMore(nextMore);
      if (f.ipa && (!all || !ipaNow.current.trim())) {
        ipaNow.current = f.ipa;
        setIpa(f.ipa);
      }
      // a row the learner has begun on either side (only the translation, say) is theirs and stays
      const kept = exNow.current.filter((x) => (x.fr.trim() || x.zh.trim()) && (all || !aiWrote.current.has(x)));
      const haveEx = new Set(kept.map((x) => norm(x.fr)).filter(Boolean));
      const fresh: UserExample[] = [];
      for (const s of f.senses) {
        const fr = s.example.trim();
        if (!fr || haveEx.has(norm(fr))) continue;
        haveEx.add(norm(fr));
        fresh.push({ fr, zh: s.exampleZh });
      }
      // the AI's sentences only fill the rows left: those already in the form are kept, even more than a card holds
      // (refused at saving, never cut here)
      const added = fresh.slice(0, Math.max(0, MAX_EXAMPLES - kept.length));
      aiWrote.current = new Set(added);
      const next = [...kept, ...added];
      const nextEx = next.length ? next : [{ fr: "", zh: "" }];
      changeEx(() => nextEx);
      mergeFamNow(f.fam);
      setAuto(true);
      setFilled(true);
      if (all) {
        const failures: string[] = [];
        try {
          const extras = await suggestExtras(
            { word, pos: first.pos, zh: zhNow.current.trim() || first.zh, have: colNow.current.map((c) => c.fr.trim()).filter(Boolean) },
            job.signal,
          );
          if (stale()) return;
          // only what the AI adds is fitted in, whole or not at all: what the form has stays as it is (a card fuller
          // than it may be stored keeps every word and is refused at saving, never cut here)
          const nextCol = withNewCollocations(colNow.current, extras.col);
          if (nextCol !== colNow.current) setCol(nextCol);
          const nextNote = withNewTips(noteNow.current, extras.tips);
          if (nextNote !== noteNow.current) setNote(nextNote);
        } catch(e) { failures.push(`搭配和注意点：${(e as Error).message}`); }
        if (stale()) return;
        if (picWanted()) {
          // the picture is still wanted: AI 生成 is still chosen and no picture was chosen (or taken off) meanwhile
          try {
            if (!ready.image(ai)) throw new Error("请先配置图片接口");
            const blob = await pictureFor(word, zhNow.current.trim() || first.zh, job.signal);
            if (stale()) return;
            if (picWanted()) {
              const result = await fileToImage(new File([blob],"ai.png",{type:blob.type}));
              if (stale()) return;
              if (picWanted()) {
                pictureNow.current = result;
                setImageState(result);
              }
            }
          } catch(e) { if (picWanted()) failures.push(`图片：${(e as Error).message}`); }
        }
        if (!stale()) toast(failures.length ? `文字已填写；${failures.join("；")}` : "一键补全完成，请核对后保存", failures.length ? "warn" : "ok");
        return;
      }
      const n = f.senses.length;
      toast(f.fix && f.fix !== word ? `已填写 ${n} 个意思；AI 认为拼写应为「${f.fix}」，请核对` : `已填写 ${n} 个意思，每个意思一条例句；请核对`, "ok");
    } catch (e) {
      if (!stale()) toast((e as Error).message, "warn");
    } finally {
      if (fillJob.current === job) {
        fillJob.current = null;
        setFilling(false);
      }
    }
  };
  const addGloss = (g: string) => setZh((z) => (z.split("；").includes(g) ? z : z.trim() ? `${z}；${g}` : g));
  // 不要图片 also drops a picture the word had (even one still being written), so a later change of mind starts
  // clean. A picture written once is not written again by the next 保存并继续改.
  const savePicture = (id: string) => {
    if (noImg) {
      void setImage(id, null);
      setImageState(undefined);
      return;
    }
    if (image === undefined) return;
    const written = image;
    void setImage(id, written).then(() => setImageState((x) => (x === written ? undefined : x)));
  };

  // the same word already in the atlas or among the learner's words: link it instead of making a second copy
  const same = useMemo(() => (props.mode === "create" && w.trim() ? findSame(atlas, w) : []), [atlas, w, props.mode]);

  // what the card's own parts were when the form last read or saved them: what changes besides (加到卡片 in the AI
  // explanation below while the form stays open after 保存并继续改) is taken into the form, and kept by the next save
  const ownNow = (): OwnParts => (props.mode === "create" ? {} : ownParts(store.get().progress, props.id));
  const [ownAtStart] = useState(ownNow);
  const seenOwn = useRef<OwnParts>(ownAtStart);
  // an atlas word: the card's collocations and 注意点 as the form last read or saved them (an atlas item taken off
  // the card with × shows only here, not in the learner's own parts)
  const seenCard = useRef(cardAtStart);
  const cardNow = () => (props.mode === "atlas" ? cardParts(store.get().progress.edits?.[props.id]) : undefined);
  useEffect(() => {
    if (props.mode === "create") return;
    // an atlas example taken off or put back on the card: the card's choice for it, over what the form had for it
    const hidBefore = seenHideEx.current;
    const hidNow = edit?.hideEx ?? [];
    seenHideEx.current = hidNow;
    const flipped = [...new Set([...hidBefore, ...hidNow])].filter((n) => hidBefore.includes(n) !== hidNow.includes(n));
    if (flipped.length)
      setHideExOps((o) => {
        if (!flipped.some((n) => n in o)) return o;
        const next = { ...o };
        for (const n of flipped) delete next[n];
        return next;
      });
    const before = seenOwn.current;
    const now = ownParts(store.get().progress, props.id);
    seenOwn.current = now;
    const cardBefore = seenCard.current;
    const card = cardNow();
    seenCard.current = card;
    if (JSON.stringify(before) === JSON.stringify(now) && JSON.stringify(cardBefore) === JSON.stringify(card)) return;
    const ex = listDelta(before.ex, now.ex, (x) => x.fr);
    if (ex.changed)
      changeEx((cur) => {
        const next = syncList(cur, ex, (x) => x.fr, (x) => ({ ...x }), (x) => !x.fr.trim() && !x.zh.trim());
        return next === cur ? cur : next.length ? next : [{ fr: "", zh: "" }];
      });
    const senses = listDelta(before.senses, now.senses, (x) => x.zh);
    if (senses.changed) setMore((cur) => syncList(cur, senses, (x) => x.zh, (x) => ({ ...x, pos: x.pos ?? "" }), (x) => !x.zh.trim()));
    // an atlas word's collocations and 注意点: those of the card (the atlas's and the learner's together). Not changed
    // in the form: the card's as they are now; changed: what changed on the card besides is taken into the form's
    const colBefore = card ? cardBefore?.col : before.col;
    const colAfter = card ? card.col : now.col;
    if (card && !colTouched.current) {
      if (JSON.stringify(cardBefore?.col) !== JSON.stringify(card.col)) setColRaw(toPairs(card.col));
    } else {
      const cols = listDelta(colBefore, colAfter, headOf);
      if (cols.changed) setColRaw((cur) => syncList(cur, cols, (x) => headOf(x.fr), (x) => toPairs([x])[0], (x) => !x.fr.trim() && !x.zh.trim()));
    }
    // the family words: an atlas word's as on the card (its own, built in or the learner's). Not changed in the form:
    // the card's as they are now (a card without any keeps the proposed group shown); changed: what changed on the
    // card besides is taken into the form's. Never counted as changed in the form.
    if (card && !famTouchedRef.current) {
      if (JSON.stringify(cardBefore?.fam) !== JSON.stringify(card.fam) && (edit?.fam !== undefined || card.fam.length)) setFamRaw(card.fam);
    } else {
      const fams = listDelta(card ? cardBefore?.fam : before.fam, card ? card.fam : now.fam, familyHead);
      if (fams.changed) setFamRaw((cur) => syncList(cur, fams, familyHead, (x) => x, (x) => !familyPair(x).fr));
    }
    const tips = listDelta(tipLines(card ? cardBefore?.tip : before.tip), tipLines(card ? card.tip : now.tip), (x) => x);
    if (card && !noteTouched.current) {
      if (cardBefore?.tip !== card.tip) setNoteRaw(card.tip);
    } else if (tips.changed)
      setNoteRaw((cur) => {
        const lines = cur.split("\n");
        const kept = lines.filter((l) => !tips.removed.has(norm(l)));
        const have = new Set(kept.map(norm));
        const add = tips.added.filter((l) => !have.has(norm(l)));
        if (!add.length && kept.length === lines.length) return cur;
        const body = kept.join("\n").trim();
        return [...(body ? [body] : []), ...add].join("\n");
      });
    if (props.mode === "custom") {
      const syns = listDelta(before.syn, now.syn, headOf);
      if (syns.changed) setSyn((cur) => syncList(cur, syns, headOf, (x) => x, () => false));
      const ants = listDelta(before.ant, now.ant, headOf);
      if (ants.changed) setAnt((cur) => syncList(cur, ants, headOf, (x) => x, () => false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when this card's stored parts change
  }, [custom, edit]);

  const formRef = useRef<HTMLFormElement>(null);

  /**
   * The parts of the form that cannot be stored as they are (more rows than the card holds, or a row too long): named
   * in Chinese. Saving would cut them, so nothing is saved then. What the AI explanation added while the form was open
   * is among the rows, so a full list is the learner's to shorten, never cut at saving.
   */
  const notWhole = (writeFam: boolean): string[] => {
    const out: string[] = [];
    const exRows = ex.filter((x) => x.fr.trim());
    if (exRows.length > MAX_EXAMPLES || exRows.some((x) => x.fr.trim().length > 400 || x.zh.trim().length > 400)) out.push("例句");
    const senseRows = more.filter((x) => x.zh.trim());
    if (senseRows.length > MAX_OWN_SENSES || senseRows.some((x) => x.zh.trim().length > 300)) out.push(props.mode === "atlas" ? "我加的意思" : "其他意思");
    if (writeFam) {
      if (
        savedFamily.length > MAX_RELATED ||
        savedFamily.some((x) => {
          const { fr } = familyPair(x);
          const c = cleanRelated(x);
          return fr.length > 80 || c === null || c !== x;
        })
      )
        out.push(PART_NAMES.fam);
    }
    if (props.mode !== "atlas") {
      const colList = col.filter((p) => p.fr.trim()).map((p) => (p.zh.trim() ? `${p.fr}｜${p.zh}` : p.fr));
      out.push(...partsNotWhole({ col: colList, tip: note, syn, ant }).map((k) => PART_NAMES[k]));
    }
    return out;
  };
  const refuse = (parts: string[]) => {
    toast(`${parts.join("、")}超出卡片能存的数量或长度，未保存：请先删掉几条再保存`, "warn");
    return false;
  };

  /**
   * Save the form. `keepOpen` (保存并继续改): the form stays open, in place, for more changes. Returns whether it was
   * saved (nothing is stored when it is not: the form keeps every row, to be shortened by the learner).
   */
  const saveChanges = (keepOpen: boolean): boolean => {
    if (filling || familyBusy) {
      toast("AI 还在生成，请稍候再保存", "warn");
      return false;
    }
    // the family words are written only when changed in the form (an atlas word left alone keeps the atlas's own
    // family, or its proposed group, unset; an own word keeps what it has); a new word with some has them
    const writeFam = famTouchedRef.current || (props.mode === "create" && savedFamily.length > 0);
    const fam = writeFam ? savedFamily : undefined;
    if (props.mode === "atlas") {
      const full = notWhole(writeFam);
      if (full.length) return refuse(full);
      const cur = store.get().progress.edits?.[props.id];
      // the atlas examples taken off: the card's as they are now, with what was changed in this form
      const hidden = new Set(cur?.hideEx ?? []);
      for (const [n, off] of Object.entries(hideExOps)) {
        if (off) hidden.add(Number(n));
        else hidden.delete(Number(n));
      }
      const hideEx = [...hidden].sort((a, b) => a - b);
      const common = { zh, zhMore: glosses, ex, hideEx, noImg, senses: more, fam, wikiSources };
      if (!colTouched.current && !noteTouched.current) {
        // collocations and 注意点 not changed here: the card keeps them, and its near and opposite words, as they are
        // stored (a full card loses nothing when only its meaning, examples, family or picture change)
        setWordEdit(props.id, { ...common, replaceContent: cur?.replaceContent, col: cur?.col, tip: cur?.tip, syn: cur?.syn, ant: cur?.ant });
      } else {
        // the form's collocations and 注意点 become the card's content. Near and opposite words are not edited here:
        // the card's as they are now, worked out from the atlas's own (the card on the screen may still be loading
        // again) and the latest edit (the AI explanation may have added some). Every part stored whole, or nothing.
        // The part not changed here is the card's as it is now too (what the form shows of it may be older).
        const now = cardParts(cur);
        const colList = colTouched.current ? col.filter((p) => p.fr.trim()).map((p) => (p.zh.trim() ? `${p.fr}｜${p.zh}` : p.fr)) : now.col;
        const tip = noteTouched.current ? note : now.tip;
        const blocked = partsNotWhole({ col: colList, tip, syn: now.syn, ant: now.ant });
        if (blocked.length) return refuse(blocked.map((k) => PART_NAMES[k]));
        setWordEdit(props.id, { ...common, replaceContent: true, syn: now.syn, ant: now.ant, col: colTouched.current ? fromPairs(col) : now.col, tip });
      }
      colTouched.current = false;
      noteTouched.current = false;
      famTouchedRef.current = false;
      setHideExOps({});
      seenHideEx.current = store.get().progress.edits?.[props.id]?.hideEx ?? [];
      seenOwn.current = ownNow();
      seenCard.current = cardNow();
      savePicture(props.id);
      if (keepOpen) {
        toast("已保存，可继续修改", "ok");
        return true;
      }
      toast("已保存，所有卡组里都会这样显示", "ok");
      props.onDone(props.id);
      return true;
    }
    if (!w.trim() || !zh.trim()) {
      toast("法语和中文意思都要填", "warn");
      return false;
    }
    const full = notWhole(writeFam);
    if (full.length) return refuse(full);
    if (props.mode === "custom") {
      updateCustomWord(props.id, { w, pos, zh, ipa, ex, note, auto, noImg, col: fromPairs(col), senses: more, fam, syn, ant, wikiSources });
      famTouchedRef.current = false;
      seenOwn.current = ownNow();
      savePicture(props.id);
      if (keepOpen) {
        toast("已保存，可继续修改", "ok");
        return true;
      }
      toast("已保存", "ok");
      props.onDone(props.id);
      return true;
    }
    const id = createCustomWord({ w, pos, zh, ipa, ex, note, auto, noImg, col: fromPairs(col), senses: more, fam, syn, ant, wikiSources }, props.deckId);
    savePicture(id);
    if (!(props.mode === "create" && props.suppressCreateToast)) toast(props.deckId ? "已加入卡组" : "已添加", "ok");
    props.onDone(id);
    return true;
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    saveChanges(false);
  };

  /** An existing card is picked instead of a new one: into the form's deck, or handed to the caller. */
  const canPick = props.mode === "create" && (!!props.deckId || !!props.onPickExisting);
  const pickExisting = (id: string, label = "已加入卡组") => {
    if (props.mode !== "create") return;
    if (props.deckId) {
      addToDeck(props.deckId, id);
      toast(label, "ok");
      props.onDone(id);
    } else props.onPickExisting?.(id);
  };

  if (props.mode === "custom" && !custom) return <p className="wf-empty">这个词已经删除了。</p>;

  return (
    <form ref={formRef} className="word-form" onSubmit={submit}>
      {ready.text(ai) && <div className="wf-all-ai">
        <button type="button" className="btn btn-primary" onClick={() => aiFill(true)} disabled={filling || familyBusy}><Sparkles size={16}/>{filling ? "AI 正在补全…" : "一键 AI 补全"}</button>
        <p className="wf-hint">补全意思、音标、例句、词族、搭配和注意点。保留已有内容；图片选「AI 生成」且没有图片时一并生成。</p>
      </div>}
      {props.mode !== "atlas" ? (
        <>
          <label className="wf-field">
            <span>法语 *</span>
            <input lang="fr" value={w} onChange={(e) => setW(e.target.value)} placeholder="例如 avocat" maxLength={80} spellCheck={false} autoFocus={!w} required />
          </label>
          {same.length > 0 && (
            <div className="wf-same" role="status">
              <p>已经有这个词了，直接加入就能共用学习进度：</p>
              <ul>
                {same.slice(0, 4).map((s) => {
                  const inDeck = deckWords?.includes(s.id);
                  return (
                    <li key={s.id}>
                      <button type="button" className="link" onClick={() => openWord(s.id)} lang="fr">
                        {s.word}
                      </button>
                      <span>{s.zh}</span>
                      {s.custom && <i className="chip chip-mine">自建</i>}
                      {canPick && (
                        <button type="button" className="btn btn-ghost btn-sm" disabled={inDeck} onClick={() => pickExisting(s.id)}>
                          {inDeck ? "已在卡组里" : "加入这个"}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {hits && <DictPanel hits={hits} word={w} onFill={fill} onGloss={addGloss} onPick={canPick ? pickExisting : undefined} deckWords={deckWords} />}
          <DictionaryLinks word={w} />
          <div className="wf-ai">
            {ready.text(ai) ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => aiFill()} disabled={filling || !w.trim()}>
                <Sparkles size={15} /> {filling ? "AI 填写中…" : filled ? "不满意？让 AI 重新填写" : "AI 填写意思和例句"}
              </button>
            ) : (
              <p className="wf-hint">在「我的 → AI 接口」设置好「生成卡片」的服务后，这里可以让 AI 填写意思和例句。</p>
            )}
          </div>
          <div className="wf-row">
            <label className="wf-field">
              <span>词性</span>
              <select value={pos} onChange={(e) => setPos(e.target.value)}>
                {posChoices(pos).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="wf-field">
              <span>音标（可不填）</span>
              <input value={ipa} onChange={(e) => setIpa(e.target.value)} placeholder="avɔka" maxLength={80} spellCheck={false} />
            </label>
          </div>
          <label className="wf-field">
            <span>中文意思 *</span>
            <input value={zh} onChange={(e) => setZh(e.target.value)} placeholder="例如 律师；牛油果" maxLength={300} required />
          </label>
        </>
      ) : (
        <div className="wf-field">
          <span>中文意思（改成你认为更准确的；留空用词库原文）</span>
          {(origSenses.length ? origSenses : [props.original.zh]).map((o, i) => (
            <label key={i} className="wf-sense">
              {origSenses.length > 1 && <b>{i + 1}</b>}
              <input
                value={i === 0 ? zh : glosses[i - 1] ?? ""}
                onChange={(e) => (i === 0 ? setZh(e.target.value) : setGlosses((m) => Array.from({ length: Math.max(m.length, i) }, (_, k) => (k === i - 1 ? e.target.value : m[k] ?? ""))))}
                placeholder={o}
                maxLength={300}
                aria-label={`义项 ${i + 1} 的中文`}
              />
              {!(i === 0 ? zh : glosses[i - 1]) && (
                <button type="button" className="link" onClick={() => (i === 0 ? setZh(o) : setGlosses((m) => Array.from({ length: Math.max(m.length, i) }, (_, k) => (k === i - 1 ? o : m[k] ?? ""))))}>
                  从原文改
                </button>
              )}
            </label>
          ))}
        </div>
      )}
      {props.mode === "atlas" && origEx.length > 0 && (
        <div className="wf-field">
          <span>词库例句（不合适的可以去掉，或改写成自己的）</span>
          <ul className="wf-orig-ex">
            {origEx.map((x, i) => {
              const off = isHidden(i);
              return (
                <li key={i} className={off ? "is-off" : ""}>
                  <p lang="fr">{x.en}</p>
                  {x.zh && <small>{x.zh}</small>}
                  <div>
                    <button type="button" className="link" onClick={() => setHidden(i, !off)}>
                      {off ? "恢复这句" : "去掉这句"}
                    </button>
                    {!off && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setHidden(i, true);
                          changeEx((l) => [...l.filter((e) => e.fr.trim() || e.zh.trim()), { fr: x.en, zh: x.zh }]);
                        }}
                      >
                        改写
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <WikiImport word={props.mode === "atlas" ? atlas.byId.get(props.id)?.word ?? "" : w} onImport={(items, source) => {
        const senses=items.filter(x=>x.kind==="sense");
        const examples=items.filter(x=>x.kind==="example");
        const related=items.filter(x=>x.kind==="family");
        const nextMore=[...more];
        let main=zh.trim() || (props.mode==="atlas" ? props.original.zh : "");
        let mainPos=pos;
        for(const item of senses) {
          if(!main) {main=item.zh;mainPos=item.pos;}
          else if(main!==item.zh&&!nextMore.some(x=>x.zh===item.zh)) nextMore.push({pos:item.pos,zh:item.zh});
        }
        const nextEx=ex.filter(x=>x.fr.trim());
        for(const item of examples) if(!nextEx.some(x=>x.fr===item.fr)) nextEx.push({fr:item.fr,zh:item.zh});
        const nextFam=withNewFamily(fam,related.map(x=>`${x.fr}｜${x.zh}`));
        if(nextMore.length>MAX_OWN_SENSES || nextEx.length>MAX_EXAMPLES || examples.some(x=>x.fr.length>400||x.zh.length>400) || senses.some(x=>x.zh.length>300)) {
          toast("超过卡片容量（6 个其他意思、5 条例句；释义 300 字、例句 400 字），请缩短内容或减少勾选后重试", "warn");return false;
        }
        if (related.length>0 && (related.some(x=>x.fr.length>80||x.zh.length>38) || new Set([...fam,...related.map(x=>x.fr)].map(familyHead).filter(Boolean)).size>MAX_RELATED)) {
          toast("同族词最多 12 个，法语最多 80 字、中文最多 38 字，请缩短内容或减少勾选后重试", "warn");return false;
        }
        if (!wikiSources.includes(source) && wikiSources.length>=20) {toast("这张卡片的词典来源已达上限", "warn");return false;}
        setZh(main);setPos(mainPos);
        setMore(nextMore);changeEx(()=>nextEx.length?nextEx:[{fr:"",zh:""}]);if(nextFam!==fam) setFam(nextFam);
        setWikiSources(current=>[...new Set([...current,source])]);
        toast("已追加到表单，请核对并保存卡片", "ok");return true;
      }}/>
      {wikiSources.length>0 && <div className="wf-hint">导入来源：{wikiSources.map((url,i)=><a key={url} href={url} target={isNative() ? "_self" : "_blank"} rel="noopener noreferrer">Wiktionnaire 原文 {i+1} · CC BY-SA </a>)}</div>}
      <MoreSenses list={more} onChange={setMore} atlasMode={props.mode === "atlas"} />
      <div className="wf-field">
        <span>{props.mode === "atlas" ? "我的例句（排在词库例句前面，填空题会先用它；点上面的「改写」会把原句放到这里）" : "例句（可不填；没有例句就不出例句填空和听写）"}</span>
        <Examples list={ex} onChange={changeEx} word={props.mode === "atlas" ? atlas.byId.get(props.id)?.word ?? "" : w} meaning={[zh || (props.mode === "atlas" ? props.original.zh : ""), ...more.map((x) => x.zh)].filter(Boolean).join("；")} />
      </div>
      <div className="wf-field">
        <span>同族词（法语＋中文释义，可修改或删除）</span>
        <div className="wf-family-list">
          {familyRows.map((row,i)=><div className="wf-family-row" key={i}>
            <input aria-label={`同族词法语 ${i+1}`} lang="fr" value={row.fr} onChange={e=>changeFamily(i,{fr:e.target.value})} placeholder="法语单词" />
            <input aria-label={`同族词中文 ${i+1}`} value={row.zh} onChange={e=>changeFamily(i,{zh:e.target.value})} placeholder="中文释义（可手填或 AI 补充）" />
            <button type="button" className="icon-btn" aria-label={`删除同族词 ${i+1}`} onClick={()=>setFam(fam.filter((_,j)=>j!==i))}><Trash2 size={16}/></button>
          </div>)}
        </div>
        {!familyRows.length && <p className="muted">还没有同族词，可以手动添加或用 AI 补充。</p>}
        {fam.length < 12 && <button type="button" className="link" onClick={()=>setFam([...fam,"｜"])}><Plus size={14}/>添加同族词</button>}
        <small className="muted">旧卡片优先从词库补上中文；词库没有的可点 AI 补充。AI 内容请核对。</small>
        {ready.text(ai) && <button type="button" className="btn btn-ghost btn-sm" disabled={familyBusy || filling} onClick={async()=>{
          const word=wordOf();
          if(!word) return toast("先填写法语单词", "warn");
          familyJob.current?.abort();
          const job = new AbortController();
          familyJob.current = job;
          // the family is for the word it was asked for: dropped once the form is about another word
          const stale = () => job.signal.aborted || familyJob.current !== job || wordOf() !== word;
          setFamilyBusy(true);
          try { const added = await suggestFamily(word, job.signal); if (!stale()) mergeFamNow(added); } catch(e) { if (!stale()) toast((e as Error).message,"warn"); } finally { if (familyJob.current === job) { familyJob.current = null; setFamilyBusy(false); } }
        }}>{familyBusy ? "正在整理词族…" : "AI 补充词族"}</button>}
      </div>
      {(syn.length > 0 || ant.length > 0) && (
        <div className="wf-field">
          <span>近义词 / 反义词（点一下取下）</span>
          <div className="wf-chips">
            {syn.map((x) => <button type="button" key={`s${x}`} className="chip-btn is-on" onClick={() => setSyn(syn.filter((y) => y !== x))} title="取下这个近义词"><b lang="fr">{x}</b> <small>近</small></button>)}
            {ant.map((x) => <button type="button" key={`a${x}`} className="chip-btn is-on" onClick={() => setAnt(ant.filter((y) => y !== x))} title="取下这个反义词"><b lang="fr">{x}</b> <small>反</small></button>)}
          </div>
        </div>
      )}
      <PictureField mode={imgMode} onMode={chooseImgMode} value={picture} onChange={choosePicture} word={props.mode === "atlas" ? atlas.byId.get(props.id)?.word ?? "" : w} meaning={zh || (props.mode === "atlas" ? props.original.zh : "")} />
      <ExtrasField
        word={props.mode === "atlas" ? atlas.byId.get(props.id)?.word ?? "" : w}
        pos={props.mode === "atlas" ? shown?.senses[0]?.pos ?? "" : pos}
        meaning={zh || (props.mode === "atlas" ? props.original.zh : "")}
        atlasCol={props.mode === "atlas" ? (shown?.col ?? []).filter((c) => !edit?.col?.includes(c)) : []}
        col={col}
        onCol={setCol}
        tip={note}
        onTip={setNote}
      />
      <footer className="wf-actions">
        {props.mode === "custom" && (
          <button
            type="button"
            className="btn btn-ghost btn-danger"
            onClick={async () => {
              if (
                !(await confirmAction({
                  title: `删除「${custom!.w}」？`,
                  message: "它会从所有卡组里移除，学习记录也一起删除。",
                  confirmLabel: "删除",
                  danger: true,
                }))
              )
                return;
              deleteCustomWord(props.id);
              toast("已删除");
              props.onDone(null);
            }}
          >
            <Trash2 size={16} /> 删除这个词
          </button>
        )}
        {/* kept together on the right, on one line even on a narrow phone */}
        <div className="wf-actions-main">
          <button type="button" className="btn btn-ghost" onClick={() => props.onDone(null)}>
            取消
          </button>
          {props.mode !== "create" && (
            // the button stays where it was on the screen while the card above the form changes (a picture shown or not)
            <button type="button" className="btn btn-ghost" onClick={(e) => {
                const scope = e.currentTarget.closest<HTMLElement>(".entry");
                // not saved: nothing moves, nothing is waited for
                keepInView(e.currentTarget, () => void (saveChanges(true) || cancelKeepInView(scope)), scope, props.mode === "atlas" ? props.entry : undefined);
              }}>
              保存并继续改
            </button>
          )}
          <button type="submit" className="btn btn-primary">
            {props.mode === "create" ? "添加" : "保存"}
          </button>
        </div>
      </footer>
    </form>
  );
}

/** Dictionary results for the typed word, looked up a moment after typing stops; null while there is nothing to show. */
function useDictHits(word: string) {
  const [hits, setHits] = useState<DictHit[] | null>(null);
  useEffect(() => {
    const q = word.trim();
    if (!q || /[一-鿿]/.test(q)) {
      setHits(null);
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      lookupDict(q).then((h) => live && setHits(h));
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [word]);
  return hits;
}

const POS_LABEL = Object.fromEntries(POS_CHOICES);

/** 离线词典: what Lexique, Wiktionary and Tatoeba know about the typed word, with one click to fill the form. */
function DictPanel({
  hits,
  word,
  onFill,
  onGloss,
  onPick,
  deckWords,
}: {
  hits: DictHit[];
  word: string;
  onFill: (h: DictHit) => void;
  onGloss: (g: string) => void;
  /** Use an existing card instead (into the form's deck, or handed to the caller); absent: no such button. */
  onPick?: (id: string, label?: string) => void;
  deckWords?: string[];
}) {
  const atlas = useAtlas();
  if (!hits.length)
    return (
      <p className="wf-dict wf-dict-none">
        <BookOpen size={15} /> 离线词典里没有「{word.trim()}」，请自己填写或用 AI 填写。
      </p>
    );
  return (
    <div className="wf-dict">
      <p className="wf-dict-head">
        <BookOpen size={15} /> 离线词典 · 自动填写的内容请核对
      </p>
      <ul>
        {hits.slice(0, 4).map((h, i) => {
          // the lemma of an inflected form may already be in the atlas: link it instead
          const inAtlas = h.form ? findSame(atlas, h.w)[0] : undefined;
          return (
            <li key={`${h.w}-${h.p}-${i}`}>
              <div className="wf-dict-row">
                <b lang="fr">{h.w}</b>
                <span className="pos">{POS_LABEL[h.p] ?? h.p}</span>
                {h.ipa && <span className="ipa">/{h.ipa}/</span>}
                {h.form && <small>「{h.form}」是它的变化形式</small>}
                <span className="wf-spacer" />
                {inAtlas && onPick ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={deckWords?.includes(inAtlas.id)}
                    onClick={() => onPick(inAtlas.id, `已把词库里的 ${inAtlas.word} 加入卡组`)}
                  >
                    {deckWords?.includes(inAtlas.id) ? "原形已在卡组" : "加入词库里的原形"}
                  </button>
                ) : (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onFill(h)}>
                    用这个填写
                  </button>
                )}
              </div>
              {h.zh?.length ? (
                <p className="wf-dict-zh">
                  {h.zh.map(([g, label]) => (
                    <button type="button" key={g} className="chip-btn" onClick={() => onGloss(g)} title={label ? `维基词典义项：${label}` : undefined}>
                      {g}
                    </button>
                  ))}
                </p>
              ) : (
                <p className="wf-dict-note">词典里没有中文翻译，中文意思请自己填。</p>
              )}
              {h.ex?.length ? <p className="wf-dict-note">附 {h.ex.length} 条 Tatoeba 例句</p> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- 常用搭配和注意点 ---------- */

interface Pair {
  fr: string;
  zh: string;
}
const norm = (x: string) => x.trim().toLowerCase();
const tipLines = (t: string | undefined) => (t ?? "").split("\n").map((x) => x.trim()).filter(Boolean);

/** What was added to a list of the card and what was taken off, between two reads of the store (by `key`). */
function listDelta<T>(before: T[] | undefined, now: T[] | undefined, key: (x: T) => string) {
  const had = new Set((before ?? []).map((x) => norm(key(x))));
  const has = new Set((now ?? []).map((x) => norm(key(x))));
  const added = (now ?? []).filter((x) => !had.has(norm(key(x))));
  const removed = new Set([...had].filter((k) => !has.has(k)));
  return { added, removed, changed: added.length > 0 || removed.size > 0 };
}

/**
 * The form's list with what changed on the card besides: rows taken off there are taken out, rows added there are
 * added (after the rows being written; an empty row gives way). The same list when nothing changes for it.
 */
function syncList<T, U>(cur: U[], d: { added: T[]; removed: Set<string> }, key: (x: U) => string, toRow: (x: T) => U, blank: (x: U) => boolean): U[] {
  const kept = cur.filter((x) => blank(x) || !d.removed.has(norm(key(x))));
  const have = new Set(kept.filter((x) => !blank(x)).map((x) => norm(key(x))));
  const add = d.added.map(toRow).filter((x) => !have.has(norm(key(x))));
  if (!add.length && kept.length === cur.length) return cur;
  return add.length ? [...kept.filter((x) => !blank(x)), ...add] : kept;
}

const toPairs = (col: string[] | undefined): Pair[] =>
  (col ?? []).map((c) => {
    const [fr = "", zh = ""] = c.split("｜");
    return { fr, zh };
  });
const fromPairs = (list: Pair[]) => cleanCollocations(list.map((p) => (p.zh.trim() ? `${p.fr}｜${p.zh}` : p.fr)));

/**
 * The form's collocations with new ones after them, each while the list has room for it (MAX_COLLOCATIONS rows in
 * use) and is not there yet. The rows there are kept as they are, even a list already fuller than a card holds.
 * The same list when nothing new fits.
 */
function withNewCollocations(cur: Pair[], add: Pair[]): Pair[] {
  const have = new Set(cur.filter((p) => p.fr.trim()).map((p) => norm(headOf(p.fr))));
  let used = cur.filter((p) => p.fr.trim()).length;
  const fresh: Pair[] = [];
  for (const x of add) {
    const fr = (x.fr ?? "").trim();
    if (!fr || used >= MAX_COLLOCATIONS || have.has(norm(headOf(fr)))) continue;
    have.add(norm(headOf(fr)));
    fresh.push({ fr, zh: (x.zh ?? "").trim() });
    used++;
  }
  if (!fresh.length) return cur;
  // an empty row gives way to what is added
  return [...cur.filter((p) => p.fr.trim() || p.zh.trim()), ...fresh];
}

/**
 * The form's family rows formatted for saving: deduplicated by French head (keeping a non-empty Chinese gloss) as
 * `fr｜zh` (or plain `fr`), without cutting longer Chinese glosses that fit the store's 120-character limit.
 */
function formatFamily(rows: { fr: string; zh: string }[]): string[] {
  const pairs = new Map<string, string>();
  for (const r of rows) {
    const fr = familyHead(r.fr);
    if (!fr) continue;
    const zh = r.zh.trim();
    if (!pairs.has(fr) || zh) pairs.set(fr, zh);
  }
  return [...pairs].map(([fr, zh]) => (zh ? `${fr}｜${zh}` : fr));
}

/**
 * The form's family words with the AI's or dictionary's suggestions merged in (new ones after them, a missing Chinese
 * gloss filled in). Only incoming suggestions are cleaned; existing rows keep their full Chinese glosses and are never
 * cut (a list already fuller than a card holds is refused at saving, never cut here). Returns `cur` unchanged when
 * nothing is added or filled in, so the family is not counted as changed in the form.
 */
function withNewFamily(cur: string[], add: unknown): string[] {
  const suggestions = new Map<string, { fr: string; zh: string; raw: string }>();
  for (const value of cleanFamily(add)) {
    const pair = familyPair(value);
    if (pair.fr) suggestions.set(pair.fr, { ...pair, raw: value });
  }
  if (!suggestions.size) return cur;
  const have = new Set<string>();
  let changed = false;
  const kept = cur.map((value) => {
    const pair = familyPair(value);
    if (!pair.fr) return value;
    have.add(pair.fr);
    const sug = suggestions.get(pair.fr);
    if (sug) {
      suggestions.delete(pair.fr);
      if (!pair.zh && sug.zh) {
        const filled = `${pair.fr}｜${sug.zh}`;
        if (cleanRelated(filled) === filled) {
          changed = true;
          return filled;
        }
      }
    }
    return value;
  });
  const fresh: string[] = [];
  let used = have.size;
  for (const sug of suggestions.values()) {
    if (used >= MAX_RELATED) break;
    if (cleanRelated(sug.raw) !== sug.raw) continue;
    fresh.push(sug.raw);
    used++;
  }
  if (!changed && !fresh.length) return cur;
  // an empty row gives way when new family words are added
  const base = fresh.length ? kept.filter((x) => familyPair(x).fr) : kept;
  return [...base, ...fresh];
}

/**
 * The form's 注意点 with new lines after it, each whole and only while the whole note stays within MAX_TIP (a line
 * that does not fit is skipped, a shorter one after it still tried). The note there is kept as it is, even one
 * already longer than a card holds. The same text when nothing new fits.
 */
function withNewTips(cur: string, add: string[]): string {
  const have = new Set(tipLines(cur).map(norm));
  let out = cur;
  for (const t of add) {
    const line = typeof t === "string" ? t.trim() : "";
    if (!line || have.has(norm(line))) continue;
    const next = !out.trim() ? line : out.endsWith("\n") ? `${out}${line}` : `${out}\n${line}`;
    if (next.trim().length > MAX_TIP) continue;
    have.add(norm(line));
    out = next;
  }
  return out;
}

/**
 * Collocations and 注意点, typed by the learner or picked from the AI's suggestions (AI 推荐): each suggestion is a
 * chip; a click adds it to the card, a second click takes it off again.
 */
function ExtrasField({
  word,
  pos,
  meaning,
  atlasCol,
  col,
  onCol,
  tip,
  onTip,
}: {
  word: string;
  pos: string;
  meaning: string;
  atlasCol: string[];
  col: Pair[];
  onCol: (l: Pair[]) => void;
  tip: string;
  onTip: (t: string) => void;
}) {
  const ai = useAiConfig();
  const [busy, setBusy] = useState(false);
  const [ideas, setIdeas] = useState<Extras | null>(null);
  const set = (i: number, patch: Partial<Pair>) => onCol(col.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const hasCol = (fr: string) => col.some((x) => x.fr.trim().toLowerCase() === fr.trim().toLowerCase());
  const toggleCol = (c: Pair) => (hasCol(c.fr) ? onCol(col.filter((x) => x.fr.trim().toLowerCase() !== c.fr.trim().toLowerCase())) : col.length < MAX_COLLOCATIONS && onCol([...col.filter((x) => x.fr.trim()), c]));
  const tipLines = tip.split("\n").map((t) => t.trim()).filter(Boolean);
  const toggleTip = (t: string) => onTip(tipLines.includes(t) ? tipLines.filter((x) => x !== t).join("\n") : [...tipLines, t].join("\n"));
  const suggest = async () => {
    setBusy(true);
    try {
      setIdeas(await suggestExtras({ word: word.trim(), pos, zh: meaning.trim(), have: [...atlasCol, ...col.map((c) => c.fr).filter(Boolean)] }));
    } catch (e) {
      toast((e as Error).message || "生成失败", "warn");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="wf-field wf-extras">
      <span>常用搭配（可不填）</span>
      <div className="wf-examples">
        {col.map((x, i) => (
          <div key={i} className="wf-example wf-col">
            <input lang="fr" value={x.fr} onChange={(e) => set(i, { fr: e.target.value })} placeholder="法语搭配，例如 prendre rendez-vous" maxLength={100} spellCheck={false} />
            <input value={x.zh} onChange={(e) => set(i, { zh: e.target.value })} placeholder="中文（可不填）" maxLength={50} />
            <button type="button" className="icon-btn" onClick={() => onCol(col.filter((_, j) => j !== i))} aria-label="删除这条搭配">
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {col.length < MAX_COLLOCATIONS && (
          <button type="button" className="link" onClick={() => onCol([...col, { fr: "", zh: "" }])}>
            <Plus size={14} /> 加一条搭配
          </button>
        )}
      </div>
      <label className="wf-field">
        <span>注意点 / 备注（可不填）</span>
        <textarea className="wf-note-input" value={tip} onChange={(e) => onTip(e.target.value)} placeholder="容易错的地方：阴阳性、搭配的介词、易混词、在哪儿遇到的……" maxLength={MAX_TIP} rows={6} />
      </label>
      {ready.text(ai) ? (
        <div className="wf-ideas">
          <button type="button" className="btn btn-ghost btn-sm self-start" onClick={suggest} disabled={busy || !word.trim()}>
            <Sparkles size={15} /> {busy ? "生成中…" : ideas ? "换一批" : "AI 推荐搭配和注意点"}
          </button>
          {ideas && (
            <>
              {ideas.col.length > 0 && <p className="wf-hint">点一下加到卡片上，再点一下取消：</p>}
              <div className="wf-chips">
                {ideas.col.map((c) => (
                  <button type="button" key={c.fr} className={`chip-btn ${hasCol(c.fr) ? "is-on" : ""}`} onClick={() => toggleCol(c)} aria-pressed={hasCol(c.fr)}>
                    <b lang="fr">{c.fr}</b> <small>{c.zh}</small>
                  </button>
                ))}
              </div>
              <div className="wf-chips">
                {ideas.tips.map((t) => (
                  <button type="button" key={t} className={`chip-btn wf-tip-chip ${tipLines.includes(t) ? "is-on" : ""}`} onClick={() => toggleTip(t)} aria-pressed={tipLines.includes(t)}>
                    {t}
                  </button>
                ))}
              </div>
              {!ideas.col.length && !ideas.tips.length && <p className="wf-hint">AI 没有想到值得加的搭配或注意点。</p>}
            </>
          )}
        </div>
      ) : (
        <p className="wf-hint">在「我的 → AI 接口」设置 AI 文本服务后，可以让 AI 推荐搭配和注意点。</p>
      )}
    </div>
  );
}

type ImageMode = "upload" | "auto" | "ai" | "none";

const IMAGE_MODES: [ImageMode, string, typeof ImagePlus][] = [
  ["upload", "自己上传", ImagePlus],
  ["auto", "自动配图", Sparkles],
  ["ai", "AI 生成", Palette],
  ["none", "不要图片", ImageOff],
];

/**
 * The word's picture: upload one, pick one found online (自动配图), or none at all (不要图片).
 * A picture replaces the text plate and turns on the picture question; 不要图片 hides the plate too, and the
 * quiz asks the word through its example sentence or its Chinese meaning instead.
 */
function PictureField({
  mode,
  onMode,
  value,
  onChange,
  word,
  meaning,
}: {
  mode: ImageMode;
  onMode: (m: ImageMode) => void;
  value: string | null;
  onChange: (v: string | null) => void;
  word: string;
  meaning: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="wf-field">
      <span>图片</span>
      <div className="wf-imgmode" role="radiogroup" aria-label="图片">
        {IMAGE_MODES.map(([k, label, Icon]) => (
          <button key={k} type="button" role="radio" aria-checked={mode === k} className={`wf-imgmode-opt ${mode === k ? "is-on" : ""}`} onClick={() => onMode(k)}>
            <Icon size={15} /> {label}
          </button>
        ))}
      </div>
      {mode === "none" ? (
        <p className="wf-hint">卡片上不放图片，也不出看图题；测验改用例句填空，没有例句时看中文选词、拼写。</p>
      ) : (
        <div className="wf-picture">
          {value ? <img src={value} alt="" /> : <span className="wf-picture-empty">还没有图片（卡片上显示文字卡面，不出看图题）</span>}
          {mode === "upload" && (
            <label className="btn btn-ghost btn-sm">
              <ImagePlus size={16} /> {busy ? "处理中…" : value ? "换一张" : "选择图片"}
              <input
                type="file"
                accept="image/*"
                hidden
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  setBusy(true);
                  try {
                    onChange(await fileToImage(f));
                  } catch (err) {
                    toast((err as Error).message || "图片读取失败", "warn");
                  } finally {
                    setBusy(false);
                  }
                }}
              />
            </label>
          )}
          {value && (
            <button type="button" className="link" onClick={() => onChange(null)}>
              去掉图片
            </button>
          )}
        </div>
      )}
      {mode === "auto" && <AutoPicture word={word} current={value} onPick={onChange} />}
      {mode === "ai" && <AiPicture word={word} meaning={meaning} onPick={onChange} />}
    </div>
  );
}

const IMAGE_SERVICE: Record<string, string> = { openai: "OpenAI", gemini: "Google Gemini", openrouter: "OpenRouter" };

/** AI 生成: a picture drawn by the image model (OpenAI, Google Gemini or OpenRouter) from the word and its meaning. */
function AiPicture({ word, meaning, onPick }: { word: string; meaning: string; onPick: (v: string) => void }) {
  const ai = useAiConfig();
  const [busy, setBusy] = useState(false);
  const service = IMAGE_SERVICE[ai.image.provider] ?? ai.image.provider;
  if (!ready.image(ai)) return <p className="wf-hint">先在「我的 → AI 接口」填 {service} 的 Key，才能生成图片。</p>;
  const run = async () => {
    setBusy(true);
    try {
      const blob = await pictureFor(word.trim(), meaning.trim());
      onPick(await fileToImage(new File([blob], "ai.png", { type: blob.type })));
    } catch (e) {
      toast((e as Error).message || "生成失败", "warn");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="wf-auto">
      <p className="wf-hint">按「{word.trim() || "这个词"}」{meaning.trim() ? `（${meaning.trim()}）` : ""}画一张没有文字的插图。每次生成会产生 {service} 的费用。</p>
      <button type="button" className="btn btn-ghost btn-sm self-start" onClick={run} disabled={busy || !word.trim()}>
        <Palette size={16} /> {busy ? "生成中（约 10–30 秒）…" : "生成一张"}
      </button>
    </div>
  );
}

/** 自动配图: search French Wikipedia for the word and let the learner pick one of the pictures. */
function AutoPicture({ word, current, onPick }: { word: string; current: string | null; onPick: (v: string) => void }) {
  const [query, setQuery] = useState(word);
  const [hits, setHits] = useState<PictureHit[] | null>(null);
  const [state, setState] = useState<"idle" | "searching" | "error">("idle");
  const [error, setError] = useState("");
  const [picking, setPicking] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  // follow the French word until the learner edits the search
  useEffect(() => {
    if (!touched) setQuery(word);
  }, [word, touched]);

  const run = async (q: string) => {
    if (!q.trim()) return;
    setState("searching");
    try {
      setHits(await searchPictures(q));
      setState("idle");
    } catch (err) {
      setError((err as Error).message);
      setState("error");
    }
  };
  // search once when the tab opens with a word already typed
  useEffect(() => {
    if (word.trim()) void run(word);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = async (h: PictureHit) => {
    setPicking(h.src);
    try {
      onPick(await pictureFromUrl(h.src));
      setPicked(h.src);
    } catch (err) {
      toast((err as Error).message, "warn");
    } finally {
      setPicking(null);
    }
  };

  return (
    <div className="wf-auto">
      <div className="wf-auto-search">
        <input
          lang="fr"
          value={query}
          onChange={(e) => {
            setTouched(true);
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void run(query);
            }
          }}
          placeholder="搜索词，例如 avocat fruit"
          maxLength={80}
          spellCheck={false}
          aria-label="配图搜索词"
        />
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => run(query)} disabled={!query.trim() || state === "searching"}>
          <Search size={15} /> {state === "searching" ? "搜索中…" : hits ? "重新搜索" : "找图片"}
        </button>
      </div>
      {!query.trim() && !hits && <p className="wf-hint">先填上法语单词，再找图片。</p>}
      {state === "error" && <p className="wf-hint wf-warn">{error}</p>}
      {hits && state !== "error" && (hits.length ? (
        <>
          <ul className="wf-auto-grid">
            {hits.map((h) => (
              <li key={h.src}>
                <button
                  type="button"
                  className={`wf-auto-hit ${picked === h.src && current ? "is-on" : ""}`}
                  onClick={() => pick(h)}
                  disabled={!!picking}
                  aria-pressed={picked === h.src && !!current}
                  title={h.title}
                >
                  <img src={h.src} alt={h.title} loading="lazy" crossOrigin="anonymous" referrerPolicy="no-referrer" />
                  <span>{picking === h.src ? "下载中…" : h.title}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="wf-hint">点一张就用它。图片来自法语维基百科（自由许可），只存在这台设备上。</p>
        </>
      ) : (
        <p className="wf-hint">没找到合适的图片，换个搜索词（比如加上 fruit、animal），或者改成自己上传。</p>
      ))}
    </div>
  );
}
