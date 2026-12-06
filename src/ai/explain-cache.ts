/**
 * What the word page's AI 讲解 and the deck page's batch explanation share: the key and the shape of an explanation
 * kept on this device, how it is read back, and what is sent to the AI for one word. One contract, so an explanation
 * written by the batch is the one the word page opens.
 */
import type { Entry } from "../atlas/types";
import { normalizeExplanation, type WordExplanation } from "./tasks/lexicon";

/** An explanation kept on this device (IndexedDB word-atlas-ai). */
export interface SavedExplanation {
  at: number;
  provider: string;
  model: string;
  data: WordExplanation;
}

/** Display names of the text providers. */
export const EXPLAIN_PROVIDER_LABELS: Record<string, string> = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  openrouter: "OpenRouter",
};

/** The cache key of a word's explanation: its id and spelling (a new spelling is a new explanation). */
export const explainCacheKey = (id: string, word: string) => `explain:${id}:${word}`;

/** A saved explanation as read back from this device: checked and cleaned, null when unusable. */
export function readSavedExplanation(x: unknown): SavedExplanation | null {
  if (!x || typeof x !== "object") return null;
  const r = x as Partial<SavedExplanation>;
  const data = normalizeExplanation(r.data);
  if (!data) return null;
  return {
    at: typeof r.at === "number" ? r.at : 0,
    provider: typeof r.provider === "string" ? r.provider : "",
    model: typeof r.model === "string" ? r.model : "",
    data,
  };
}

/** What explainWord is given for a word: its spelling, parts of speech, meanings and examples as on the card. */
export function buildExplainWordInput(entry: Pick<Entry, "w" | "senses" | "ex">): { word: string; pos: string; zh: string; examples: string[] } {
  return {
    word: entry.w,
    pos: entry.senses.map((s) => s.pos).filter(Boolean).join(" / "),
    zh: entry.senses.map((s) => s.zh).filter(Boolean).join("；"),
    examples: entry.ex.map((x) => x.en),
  };
}
