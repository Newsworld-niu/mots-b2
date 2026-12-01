/**
 * 交际 · AI 一键补全: complete a phrase card or a whole topic (summary, tips, model dialogue, phrases) the learner
 * started. The answer is cleaned with the same limits as stored data; the form fills only the fields still empty.
 *
 * Loaded on demand by the 交际 form only (never by the entry bundle).
 */
import {
  COMM_LEN,
  COMM_LEVELS,
  COMM_REGISTERS,
  MAX_COMM_TOPIC_DIALOGUE,
  MAX_COMM_TOPIC_PHRASES,
  MAX_COMM_TOPIC_TIPS,
  commLine,
  commText,
  isCommLevel,
  isCommRegister,
  type CommDialogueLine,
  type CommLevel,
  type CommRegister,
} from "../../lib/communication-schema";
import { aiJson } from "../clients";

type Request = typeof aiJson;

export interface CommAiOptions {
  signal?: AbortSignal;
  request?: Request;
}

export interface CommPhraseDraft {
  fr: string;
  zh: string;
  register: CommRegister | "";
  note: string;
  reply: string;
}

export interface CommTopicDraft {
  title: string;
  fr: string;
  level: CommLevel | "";
  summary: string;
  tips: string[];
  dialogue: CommDialogueLine[];
  phrases: CommPhraseDraft[];
}

const str = { type: "string" };
const PHRASE_FIELDS = {
  fr: str,
  zh: str,
  register: { type: "string", enum: [...COMM_REGISTERS] },
  note: str,
  reply: str,
};
const PHRASE_REQUIRED = Object.keys(PHRASE_FIELDS);

const STYLE = `French as it is really spoken in France today, natural and idiomatic, with correct accents and French typography (a space before ; : ? !). "register": "formel" (administrative, written or deferential French), "courant" (standard everyday French, including polite "vous" to a shop assistant) or "familier" (relaxed French among friends); judge the whole sentence, not only tu / vous. "zh": natural simplified Chinese. "note": a short usage or cultural tip in Chinese, or "". "reply": a natural French answer someone could give, or "".`;

export function cleanCommPhraseDraft(raw: unknown): CommPhraseDraft {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    fr: commLine(r.fr, COMM_LEN.phraseFr),
    zh: commLine(r.zh, COMM_LEN.phraseZh),
    register: isCommRegister(r.register) ? r.register : "",
    note: commLine(r.note, COMM_LEN.phraseNote),
    reply: commLine(r.reply, COMM_LEN.phraseReply),
  };
}

export function cleanCommTopicDraft(raw: unknown): CommTopicDraft {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    title: commLine(r.title, COMM_LEN.topicTitle),
    fr: commLine(r.fr, COMM_LEN.topicFr),
    level: isCommLevel(r.level) ? r.level : "",
    summary: commText(r.summary, COMM_LEN.topicSummary),
    tips: list(r.tips)
      .map((t) => commLine(t, COMM_LEN.tip))
      .filter(Boolean)
      .slice(0, MAX_COMM_TOPIC_TIPS),
    dialogue: list(r.dialogue)
      .map((l) => {
        const o = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
        return { speaker: commLine(o.speaker, COMM_LEN.speaker), fr: commLine(o.fr, COMM_LEN.lineFr), zh: commLine(o.zh, COMM_LEN.lineZh) };
      })
      .filter((l) => l.fr)
      .slice(0, MAX_COMM_TOPIC_DIALOGUE),
    phrases: list(r.phrases)
      .map(cleanCommPhraseDraft)
      .filter((p) => p.fr && p.zh)
      .slice(0, MAX_COMM_TOPIC_PHRASES),
  };
}

/** Complete one phrase of a communication topic. */
export async function fillCommPhraseDraft(
  partial: { scenario: string; topic: string } & Partial<CommPhraseDraft>,
  opts: CommAiOptions = {},
): Promise<CommPhraseDraft> {
  const request = opts.request ?? aiJson;
  const r = await request<CommPhraseDraft>("text", {
    system: `You complete one useful phrase for a Chinese learner of French (A2–B2) who practises a real-life communication situation. Keep what the learner wrote unless it is wrong French; fill the empty fields. ${STYLE} The French phrase stays short (at most 80 characters).`,
    text: `Situation so far:\n${JSON.stringify(partial)}`,
    schema: { type: "object", properties: PHRASE_FIELDS, required: PHRASE_REQUIRED, additionalProperties: false },
    schemaName: "comm_phrase_draft",
    signal: opts.signal,
  });
  return cleanCommPhraseDraft(r);
}

/** Complete a whole topic: summary, tips, a short model dialogue and the phrases worth learning. */
export async function fillCommTopicDraft(
  partial: { scenario: string } & Partial<Omit<CommTopicDraft, "phrases">> & { phrases?: Partial<CommPhraseDraft>[] },
  opts: CommAiOptions = {},
): Promise<CommTopicDraft> {
  const request = opts.request ?? aiJson;
  const r = await request<CommTopicDraft>("text", {
    system: `You write a short communication lesson for a Chinese learner of French (A2–B2, DELF / TCF / TEF oral exams): one real-life situation. Keep what the learner wrote unless it is wrong French; fill the empty parts. "title": the situation in Chinese. "fr": the same in French. "level": A2, B1 or B2. "summary": two or three sentences in Chinese on the situation and what to say. "tips": 2–4 cultural or pragmatic tips in Chinese (quote the key French words). "dialogue": a natural model dialogue of 4–8 short lines ("speaker": a first name or a role in French). "phrases": 6–8 phrases worth learning for this situation. ${STYLE}`,
    text: `Lesson so far:\n${JSON.stringify(partial)}`,
    schema: {
      type: "object",
      properties: {
        title: str,
        fr: str,
        level: { type: "string", enum: [...COMM_LEVELS] },
        summary: str,
        tips: { type: "array", items: str },
        dialogue: {
          type: "array",
          items: { type: "object", properties: { speaker: str, fr: str, zh: str }, required: ["speaker", "fr", "zh"], additionalProperties: false },
        },
        phrases: { type: "array", items: { type: "object", properties: PHRASE_FIELDS, required: PHRASE_REQUIRED, additionalProperties: false } },
      },
      required: ["title", "fr", "level", "summary", "tips", "dialogue", "phrases"],
      additionalProperties: false,
    },
    schemaName: "comm_topic_draft",
    thinking: "low",
    signal: opts.signal,
  });
  return cleanCommTopicDraft(r);
}
