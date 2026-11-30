/**
 * Reading many attachments (photos, scans, PDF pages) one request each, a few at a time: shared by 拍照识别生词
 * (lexicon.ts) and 讲义采集 (study-capture.ts). Each success is kept as soon as it arrives (onItemDone), each failure
 * is reported so that it can be retried alone (pass the successes back as `cached`), a 429 stops launching new items
 * in this pass (they are reported as failures to retry later), and an abort rejects at once.
 */
import type { Attachment } from "../clients";

export const isAbortError = (e: unknown) => (e as Error)?.name === "AbortError";
export const isRateLimited = (e: unknown) => /\b429\b/.test(String((e as Error)?.message ?? ""));

/** True when the error is an output-token truncation (recoverable by image splitting, not by repeating the identical whole-page prompt). */
export const isTruncationVisionError = (e: unknown): boolean => /输出太长被截断/.test(String((e as Error)?.message ?? ""));

/** Errors worth a retry / half-page split (timeouts, dropped/corrupted streams, MAX_TOKENS truncation, transient 5xx); never auth/400/404/429. */
export function isRetryableVisionError(e: unknown): boolean {
  if (isAbortError(e) || isRateLimited(e)) return false;
  const msg = String((e as Error)?.message ?? "");
  return /请求超时|流式响应中断|流式响应数据损坏|网络连接中断|输出太长被截断|服务暂时不可用|(?:HTTP|返回)\s*50[0234]\b|\btimed? ?out\b/i.test(msg);
}

const aborted = () => new DOMException("已取消", "AbortError");

/**
 * Run `count` jobs with at most `limit` in flight, launched in index order; stops launching once `stop()` says so or
 * a job throws, waits for all in-flight workers to settle, and then rethrows the first error.
 */
export async function runPool(count: number, limit: number, job: (index: number) => Promise<void>, stop: () => boolean = () => false): Promise<void> {
  let next = 0;
  let firstErr: unknown = null;
  let failed = false;
  const worker = async () => {
    while (next < count && !failed && !stop()) {
      const i = next++;
      try {
        await job(i);
      } catch (e) {
        if (!failed) {
          failed = true;
          firstErr = e;
        }
      }
    }
  };
  await Promise.allSettled(Array.from({ length: Math.min(Math.max(1, limit), count) }, worker));
  if (failed) throw firstErr;
}

export interface AttachmentItem {
  id: string;
  name?: string;
  attachment: Attachment;
  /** 1-based page slice when `attachment` is a multi-page PDF. */
  page?: { index: number; total: number };
}

export interface AttachmentFailure {
  id: string;
  /** Place in the input. */
  index: number;
  name: string;
  error: Error;
}

export interface AttachmentPoolOptions<T> {
  /** Items read at the same time (default 2). */
  concurrency?: number;
  /** Items already read in an earlier pass (by id): reused without asking the AI again. */
  cached?: ReadonlyMap<string, T>;
  signal?: AbortSignal;
  onProgress?: (info: { done: number; total: number; currentName?: string; streamedChars: number }) => void;
  /** Called as soon as an item is read, so a later failure never loses it. */
  onItemDone?: (id: string, result: T) => void;
}

/** What one read gets: the pass's signal, and where to report the answer text as it streams in. */
export interface RecognizeContext {
  signal?: AbortSignal;
  onDelta: (chunk: string) => void;
}

/** Read every item not in `cached`, one request each (see the module comment). */
export async function runAttachmentRecognition<T>(
  items: ReadonlyArray<AttachmentItem>,
  recognizeOne: (item: AttachmentItem, ctx: RecognizeContext) => Promise<T>,
  opts?: AttachmentPoolOptions<T>,
): Promise<{ results: Map<string, T>; failures: AttachmentFailure[] }> {
  const signal = opts?.signal;
  const results = new Map<string, T>();
  const failures: AttachmentFailure[] = [];
  const todo: number[] = [];
  items.forEach((it, i) => {
    const hit = opts?.cached?.get(it.id);
    if (hit) results.set(it.id, hit);
    else todo.push(i);
  });
  const total = items.length;
  let done = results.size;
  let streamedChars = 0;
  let currentName: string | undefined;
  const progress = () => opts?.onProgress?.({ done, total, currentName, streamedChars });
  progress();
  let rateLimited: Error | null = null;
  const started = new Set<number>();
  await runPool(
    todo.length,
    opts?.concurrency ?? 2,
    async (n) => {
      const i = todo[n];
      const it = items[i];
      started.add(i);
      if (signal?.aborted) throw aborted();
      currentName = it.name;
      progress();
      try {
        const res = await recognizeOne(it, {
          signal,
          onDelta: (chunk) => {
            if (signal?.aborted) return;
            streamedChars += chunk.length;
            progress();
          },
        });
        if (signal?.aborted) throw aborted();
        results.set(it.id, res);
        done++;
        opts?.onItemDone?.(it.id, res);
        progress();
      } catch (e) {
        if (isAbortError(e) || signal?.aborted) throw e;
        const error = e instanceof Error ? e : new Error(String(e));
        if (isRateLimited(error)) rateLimited ??= error;
        failures.push({ id: it.id, index: i, name: it.name ?? "", error });
      }
    },
    () => rateLimited !== null || !!signal?.aborted,
  );
  if (signal?.aborted) throw aborted();
  if (rateLimited) for (const i of todo) if (!started.has(i)) failures.push({ id: items[i].id, index: i, name: items[i].name ?? "", error: rateLimited });
  failures.sort((a, b) => a.index - b.index);
  return { results, failures };
}
