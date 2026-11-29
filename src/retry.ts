import { config, log, sleep } from "./config";

/** A failure worth trying again: network trouble, rate limits, server errors. */
export class TransientError extends Error {
  constructor(message: string, public retryAfterMs?: number) {
    super(message);
  }
}

/** A failure that needs the owner, with a plain-language message. */
export class PlainError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

export async function withRetry<T>(what: string, fn: () => Promise<T>, attempts = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const transient = e instanceof TransientError || (e instanceof TypeError && /fetch|network|connect/i.test(e.message));
      if (!transient || i === attempts - 1) break;
      const wait = (e as TransientError).retryAfterMs ?? config.retryBaseMs * 2 ** i;
      log.info(`${what}: temporary problem (${(e as Error).message}); trying again (${i + 2} of ${attempts})`);
      await sleep(wait);
    }
  }
  if (last instanceof TransientError) throw new PlainError(`${what} could not be reached after several tries: ${last.message}`, "unreachable");
  if (last instanceof TypeError) throw new PlainError(`${what} could not be reached after several tries.`, "unreachable");
  throw last;
}

/** Turn an HTTP answer into the right kind of error. */
export async function checkResponse(service: string, res: Response): Promise<Response> {
  if (res.ok) return res;
  if (res.status === 429 || res.status >= 500) {
    const ra = Number(res.headers.get("retry-after"));
    throw new TransientError(`${service} answered ${res.status}`, ra ? ra * 1000 : undefined);
  }
  let detail = "";
  try {
    const body = (await res.json()) as any;
    detail = body?.error?.message || body?.error_description || body?.message || "";
  } catch {}
  if (res.status === 401 || res.status === 403)
    throw new PlainError(`${service} refused the key. Check the ${service} key in Settings.${detail ? ` (${detail})` : ""}`, "auth");
  throw new PlainError(`${service} rejected the request (${res.status})${detail ? `: ${detail}` : ""}.`, "rejected");
}

/**
 * One failed request to the AI writing service, with what the episode page shows: the HTTP status
 * (none for a timeout or no connection), a plain message, how long it took, and whether another
 * attempt may help (rate limits, overload, timeouts and unreadable answers may; a refused key does not).
 */
export class WriterError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
    public status?: number,
    public ms?: number,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}
