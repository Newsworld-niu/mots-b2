/**
 * The built-in communication content (交际): 14 scenarios × 3 topics, each with tips, a model dialogue and 8 phrases.
 * Heavy text: only the 交际 page, its form and the search palette load it (on demand); the entry bundle reads the
 * id tables in lib/communication-schema.ts instead (a unit test keeps both identical).
 */
import type { CommScenario, CommTopic } from "./communication-schema";
import { DAILY_SCENARIOS, DAILY_TOPICS } from "./communication-daily";
import { SOCIAL_SCENARIOS, SOCIAL_TOPICS } from "./communication-social";

export const COMM_SCENARIOS: readonly CommScenario[] = [...DAILY_SCENARIOS, ...SOCIAL_SCENARIOS];
export const COMM_TOPICS: readonly CommTopic[] = [...DAILY_TOPICS, ...SOCIAL_TOPICS];
export const COMM_PHRASE_COUNT = COMM_TOPICS.reduce((n, t) => n + t.phrases.length, 0);
