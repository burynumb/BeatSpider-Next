import { setTimeout as delay } from "node:timers/promises";

const MAX_ATTEMPTS = 3;
const MAX_WAIT_MS = 120_000;
const MAX_DATE_MS = 8.64e15;
const stopped = () => new Error("已停止搜索");

function retryTime(value, now, fallback) {
  const hint = value?.trim();
  // Some services also return fractional seconds.
  if (/^\d+(?:\.\d+)?$/.test(hint))
    return Math.min(MAX_DATE_MS, now + Math.ceil(Number(hint) * 1000));
  // Avoid Date.parse interpreting malformed numbers as dates.
  if (/^[a-z]{3,9}[ ,].*\d{2}:\d{2}:\d{2}/i.test(hint)) {
    const date = Date.parse(hint);
    if (Number.isFinite(date)) return Math.max(now, date);
  }
  return now + fallback;
}

async function wait(sleep, ms, signal) {
  if (!signal) return sleep(ms);
  if (signal.aborted) throw stopped();
  // A custom clock may leave its timer pending even after cancellation.
  const abort = Promise.withResolvers();
  const cancel = () => abort.reject(stopped());
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await Promise.race([abort.promise, sleep(ms, signal)]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

async function readBuffer(res, limit) {
  if (!res.ok || Number(res.headers.get("content-length")) > limit) {
    res.body?.cancel?.().catch(() => {});
    if (res.ok) throw new Error("返回的数据超过大小限制");
    throw new Error(
      res.status === 404
        ? "找不到这首歌曲或歌单，可能已被删除"
        : `服务返回 ${res.status}，请检查地址或稍后重试`,
    );
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Error("返回的数据超过大小限制");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function createRequester({
  fetcher = fetch,
  now = Date.now,
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
  notify = () => {},
} = {}) {
  const deadlines = new Map();
  function defer(origin, until, since) {
    const previous = deadlines.get(origin);
    if (previous && previous.until >= until) return;
    // Keep a long cooldown paused even when less than two minutes remain.
    const paused = until - since > MAX_WAIT_MS ||
      (previous?.until > since && previous.paused);
    deadlines.set(origin, { until, paused });
  }

  function checkPause({ until, paused }) {
    const time = new Date(Math.ceil(until / 1000) * 1000).toLocaleString(
      "zh-CN", { hour12: false },
    );
    if (paused) {
      const message = `服务暂时繁忙，请求已暂停，最早可于 ${time} 重试`;
      notify(message);
      throw new Error(message);
    }
    return time;
  }

  return async function request(
    url,
    { signal, method = "GET", headers = {}, body, limit = 32 * 1024 * 1024 } = {},
  ) {
    const { protocol, origin } = new URL(url);
    if (protocol !== "https:") throw new Error("在线地址必须使用 https://");
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // Another in-flight response can extend the deadline while we sleep.
      while (deadlines.has(origin)) {
        if (signal?.aborted) throw stopped();
        const deadline = deadlines.get(origin);
        const remaining = deadline.until - now();
        if (remaining <= 0) {
          deadlines.delete(origin);
          break;
        }
        const time = checkPause(deadline);
        notify(
          `服务暂时繁忙，等待 ${Math.ceil(remaining / 1000)} 秒，最早于 ${time} 重试，可停止搜索`,
        );
        await wait(sleep, remaining, signal);
      }
      if (signal?.aborted) throw stopped();
      try {
        const timeout = AbortSignal.timeout(30000);
        const res = await fetcher(url, {
          method,
          body,
          headers: {
            "User-Agent":
              "BeatSpiderNext/4.0 (+https://github.com/WGzeyu/BeatSpider)",
            ...headers,
          },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (res.status === 429 || res.status >= 500) {
          const since = now();
          defer(
            origin,
            retryTime(res.headers.get("retry-after"), since, attempt * 1000),
            since,
          );
          res.body?.cancel?.().catch(() => {});
          if (attempt === MAX_ATTEMPTS) {
            checkPause(deadlines.get(origin));
            throw new Error(`服务暂时繁忙（${res.status}），请稍后重试`);
          }
          continue;
        }
        return await readBuffer(res, limit);
      } catch (e) {
        if (signal?.aborted) throw stopped();
        if (
          e.name !== "TimeoutError" &&
          !/fetch failed|network|timeout/i.test(e.message)
        )
          throw e;
        if (attempt === MAX_ATTEMPTS)
          throw new Error(
            "网络连接失败或超时。请检查网络；也可以使用本地曲库或缓存。",
          );
        const since = now();
        defer(origin, since + 800 * attempt, since);
      }
    }
  };
}
