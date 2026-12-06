/**
 * Shared async timeout & text truncation utilities used across Scheduled Job execution,
 * mail notification delivery, failure alerting, and Cache Monitor value previews.
 */

export async function withTimeout<T>(
  timeoutMs: number | null,
  task: (signal: AbortSignal) => Promise<T>,
  createTimeoutError: (ms: number) => Error = (ms) =>
    new Error(`Operation timed out after ${ms}ms`),
): Promise<T> {
  const controller = new AbortController();
  if (!timeoutMs || timeoutMs <= 0) {
    return task(controller.signal);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const taskPromise = Promise.resolve().then(() => task(controller.signal));
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const timeoutError = createTimeoutError(timeoutMs);
      controller.abort(timeoutError);
      reject(timeoutError);
    }, timeoutMs);
  });

  try {
    return await Promise.race([taskPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (timedOut) {
      // Absorb late rejections from aborted tasks so Node never emits unhandledRejection.
      void taskPromise.catch(() => undefined);
    }
  }
}

export function truncateText(
  text: string,
  maxChars: number,
  buildSuffix: (originalLength: number) => string = (len) => `\n... (已截断，共 ${len} 字符)`,
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, maxChars)}${buildSuffix(text.length)}`,
    truncated: true,
  };
}
