/**
 * Compact builders for the built-in communication content (lib/communication-daily.ts, lib/communication-social.ts).
 * Phrase ids are "<topic id>-<n>" (n from 1), the form lib/communication-schema.ts builtinCommPhraseTopic expects.
 */
import type { CommDialogueLine, CommLevel, CommPhrase, CommRegister, CommScenario, CommTopic } from "./communication-schema";

export const F: CommRegister = "formel";
export const C: CommRegister = "courant";
export const X: CommRegister = "familier";

/** [French, 中文, register, { note, reply }] */
export type PhraseRow = [fr: string, zh: string, register: CommRegister, extra?: { note?: string; reply?: string }];
/** [speaker, French, 中文] */
export type LineRow = [speaker: string, fr: string, zh: string];

export interface TopicRows {
  id: string;
  scenarioId: string;
  level: CommLevel;
  title: string;
  fr: string;
  summary: string;
  tips: string[];
  dialogue: LineRow[];
  phrases: PhraseRow[];
}

export function topic(t: TopicRows): CommTopic {
  const phrases: CommPhrase[] = t.phrases.map(([fr, zh, register, extra], i) => {
    const p: CommPhrase = { id: `${t.id}-${i + 1}`, fr, zh, register };
    if (extra?.note) p.note = extra.note;
    if (extra?.reply) p.reply = extra.reply;
    return p;
  });
  const dialogue: CommDialogueLine[] = t.dialogue.map(([speaker, fr, zh]) => ({ speaker, fr, zh }));
  return { id: t.id, scenarioId: t.scenarioId, level: t.level, title: t.title, fr: t.fr, summary: t.summary, tips: t.tips, dialogue, phrases };
}

export const scenario = (id: string, label: string, fr: string, desc: string): CommScenario => ({ id, label, fr, desc });
