/** What a failed AI call says about itself besides its message (for retries and rate limiting). */
export interface AiErrorMeta {
  /** HTTP status of the failed response (0 / missing when there was none). */
  status?: number;
  /** How long the service asked to wait before trying again (Retry-After header or the error body), in ms. */
  retryAfterMs?: number;
  /** The service's own error code or status text ("RESOURCE_EXHAUSTED", "insufficient_quota" …). */
  code?: string;
  /** A 429 that means the account's quota or balance is used up (waiting does not help). */
  quotaExhausted?: boolean;
}

/** Error codes the app gives its own AI errors (no request was sent). */
export const AI_ERROR_CODES = {
  /** A custom endpoint synced from the cloud is not confirmed yet: this device's key is not sent there. */
  unconfirmedBaseUrl: "UNCONFIRMED_BASE_URL",
  /** The AI settings changed after the caller settled on a provider / model: nothing was sent. */
  targetChanged: "AI_TARGET_CHANGED",
} as const;

/** The error every AI call throws with a message meant for the learner (re-exported by proxy.ts). */
export class AiError extends Error {
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly code?: string;
  readonly quotaExhausted?: boolean;
  constructor(message?: string, meta?: AiErrorMeta) {
    super(message);
    if (meta?.status !== undefined) this.status = meta.status;
    if (meta?.retryAfterMs !== undefined) this.retryAfterMs = meta.retryAfterMs;
    if (meta?.code !== undefined) this.code = meta.code;
    if (meta?.quotaExhausted) this.quotaExhausted = true;
  }
}
