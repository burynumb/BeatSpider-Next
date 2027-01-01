import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createRequester } from "../src/core/request.mjs";

const host = "https://metadata.example";
const start = Date.UTC(2026, 0, 1);
const busy = (hint, status = 429) =>
  new Response(null, {
    status,
    headers: hint == null ? {} : { "Retry-After": hint },
  });

function clock() {
  let time = start;
  const timers = new Set();
  return {
    now: () => time,
    sleep: (ms) =>
      new Promise((resolve) => timers.add({ at: time + ms, resolve })),
    async advance(ms) {
      time += ms;
      for (const timer of timers) {
        if (timer.at <= time) {
          timers.delete(timer);
          timer.resolve();
        }
      }
      await flush();
    },
  };
}

test("同服务搜索、歌单和新请求共享最长等待，另一服务不受影响", async () => {
  const time = clock();
  const calls = [];
  const messages = [];
  const request = createRequester({
    ...time,
    notify: (message) => messages.push(message),
    fetcher: async (url) => {
      calls.push([url, time.now() - start]);
      if (calls.length === 1) return busy("30");
      if (calls.length === 2) return busy("10");
      return new Response("ok");
    },
  });
  const search = request(host + "/search");
  const playlist = request(host + "/playlist");
  await flush();
  assert.match(messages[0], /30 秒.*最早.*停止/);
  await time.advance(10000);
  const extra = request(host + "/extra");
  const other = request("https://other.example/");
  await flush();
  assert.deepEqual(calls, [
    [host + "/search", 0],
    [host + "/playlist", 0],
    ["https://other.example/", 10000],
  ]);
  await time.advance(19999);
  assert.equal(calls.length, 3);
  await time.advance(1);
  const results = await Promise.all([search, playlist, extra, other]);
  for (const result of results) assert.deepEqual(result, Buffer.from("ok"));
  assert.deepEqual(calls.slice(3), [
    [host + "/search", 30000],
    [host + "/playlist", 30000],
    [host + "/extra", 30000],
  ]);
});

test("HTTP 日期可延长已有等待，取消不依赖计时器唤醒且不清除共享期限", async () => {
  const time = clock();
  let calls = 0;
  const request = createRequester({
    ...time,
    fetcher: async () => {
      if (++calls === 1) return busy("5");
      if (calls === 2) return busy(new Date(start + 30000).toUTCString(), 503);
      return new Response("ok");
    },
  });
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const first = request(host);
  const second = request(host, options);
  await flush();
  const queued = request(host, options);
  controller.abort();
  await Promise.all(
    [second, queued, request(host, options)].map((pending) =>
      assert.rejects(pending, /已停止搜索/),
    ),
  );
  await time.advance(5000);
  assert.equal(calls, 2);
  await time.advance(25000);
  await first;
  assert.equal(calls, 3);
});

test("3600 秒限速立即暂停，同服务直到到期前都不等待或发送请求", async () => {
  const time = clock();
  const messages = [];
  const calls = [];
  const request = createRequester({
    now: time.now,
    sleep: () => assert.fail("超长限速不应启动计时器"),
    notify: (message) => messages.push(message),
    fetcher: async (url) => {
      calls.push(url);
      return calls.length === 1 ? busy("3600") : new Response("ok");
    },
  });
  const other = "https://other.example/";
  await assert.rejects(request(host), /已暂停.*最早.*重试/);
  const expected = new Date(start + 3_600_000).toLocaleString("zh-CN", {
    hour12: false,
  });
  assert.ok(messages[0].includes(expected));
  await request(other);
  await time.advance(3_599_999);
  await assert.rejects(request(host + "/playlist"), { message: messages[0] });
  assert.deepEqual(calls, [host, other]);
  await time.advance(1);
  assert.deepEqual(await request(host), Buffer.from("ok"));
  assert.deepEqual(calls, [host, other, host]);
});

test("第三次响应给出超过 120 秒的 HTTP 日期也提示暂停", async () => {
  const time = clock();
  let calls = 0;
  const request = createRequester({
    ...time,
    fetcher: async () => {
      if (++calls < 3) return busy("0");
      return busy(new Date(start + 121_000).toUTCString(), 503);
    },
  });
  await assert.rejects(request(host), /已暂停.*最早.*重试/);
  await assert.rejects(request(host), /已暂停/);
  assert.equal(calls, 3);
});

test("120 秒仍使用默认计时器，取消后不再请求", async () => {
  const controller = new AbortController();
  let calls = 0;
  const request = createRequester({
    fetcher: async () => {
      calls++;
      return busy("120");
    },
    notify: () => queueMicrotask(() => controller.abort()),
  });
  await assert.rejects(request(host, { signal: controller.signal }), /已停止搜索/);
  assert.equal(calls, 1);
});

test("无效提示使用有限退避，第三次失败仍为后续请求保留限速", async () => {
  let elapsed = 0;
  const calls = [];
  const request = createRequester({
    now: () => start + elapsed,
    sleep: async (ms) => {
      elapsed += ms;
    },
    fetcher: async () => {
      calls.push(elapsed);
      if (calls.length <= 3)
        return busy(["-1", undefined, "30"][calls.length - 1]);
      return new Response("ok");
    },
  });
  await assert.rejects(request(host), /服务暂时繁忙（429）/);
  assert.deepEqual(calls, [0, 1000, 3000]);
  await request(host);
  assert.equal(calls[3], 33000);
});

test("网络错误最多尝试三次", async () => {
  let elapsed = 0;
  let calls = 0;
  const request = createRequester({
    now: () => start + elapsed,
    sleep: async (ms) => {
      elapsed += ms;
    },
    fetcher: async () => {
      calls++;
      throw new Error("fetch failed");
    },
  });
  await assert.rejects(request(host), /网络连接失败或超时/);
  assert.equal(calls, 3);
  assert.equal(elapsed, 2400);
});

test("保留 HTTPS、请求参数、404 和声明及实际响应大小限制", async () => {
  const responses = [
    new Response("ok"),
    new Response(null, { status: 404 }),
    new Response(null, { headers: { "Content-Length": "99" } }),
    new Response("大"),
  ];
  const request = createRequester({
    fetcher: async (_, options) => {
      if (responses.length === 4) {
        assert.equal(options.method, "POST");
        assert.equal(options.body, "abc");
        assert.equal(options.headers.Accept, "text/plain");
        assert.match(options.headers["User-Agent"], /BeatSpiderNext/);
        assert.ok(options.signal instanceof AbortSignal);
      }
      return responses.shift();
    },
  });
  await assert.rejects(request("http://metadata.example"), /https/);
  await request(host, {
    method: "POST",
    headers: { Accept: "text/plain" },
    body: "abc",
  });
  await assert.rejects(request(host), /找不到这首歌曲或歌单/);
  await assert.rejects(request(host, { limit: 2 }), /大小限制/);
  await assert.rejects(request(host, { limit: 2 }), /大小限制/);
  assert.equal(responses.length, 0);
});
