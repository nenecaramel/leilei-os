import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createKeepAliveFetch } from "../src/domains/bridge/mac/native-live-mac-keepalive-fetch.js";

async function server(t: test.TestContext, handler?: (path: string, body: string) => {status: number; body: string; delayMs?: number}) {
  let connections = 0;
  const seen: Array<{method?: string; path?: string; auth?: string; body: string}> = [];
  const s = createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    seen.push({method: req.method, path: req.url, auth: req.headers.authorization, body});
    const answer = handler?.(req.url ?? "", body) ?? {status: 200, body: JSON.stringify({ok: true})};
    if (answer.delayMs) await new Promise(r => setTimeout(r, answer.delayMs));
    res.writeHead(answer.status, {"content-type": "application/json"}).end(answer.body);
  });
  s.keepAliveTimeout = 60_000;
  s.on("connection", () => { connections += 1; });
  await new Promise<void>(r => s.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>(r => { s.closeAllConnections(); s.close(() => r()); }));
  return {url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, connections: () => connections};
}

test("requests a few seconds apart reuse one connection", async t => {
  const s = await server(t);
  const keepAlive = createKeepAliveFetch();
  t.after(() => keepAlive.close());
  for (const gap of [0, 50, 4500]) {
    await new Promise(r => setTimeout(r, gap));
    const response = await keepAlive.fetch(`${s.url}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {ok: true});
  }
  assert.equal(s.connections(), 1, "the 4.5 s gap is past fetch's own 4 s idle limit");
});

test("method, headers and body are sent; non-2xx is not ok", async t => {
  const s = await server(t, () => ({status: 409, body: "{}"}));
  const keepAlive = createKeepAliveFetch();
  t.after(() => keepAlive.close());
  const response = await keepAlive.fetch(`${s.url}/internal/mind/recall`, {
    method: "POST", headers: {authorization: "Bearer x", "content-type": "application/json"}, body: "{\"a\":1}",
  });
  assert.equal(response.ok, false);
  assert.equal(response.status, 409);
  assert.deepEqual(s.seen, [{method: "POST", path: "/internal/mind/recall", auth: "Bearer x", body: "{\"a\":1}"}]);
});

test("an aborted request rejects promptly", async t => {
  const s = await server(t, () => ({status: 200, body: "{}", delayMs: 1000}));
  const keepAlive = createKeepAliveFetch();
  t.after(() => keepAlive.close());
  const started = Date.now();
  await assert.rejects(keepAlive.fetch(`${s.url}/slow`, {signal: AbortSignal.timeout(100)}));
  assert.ok(Date.now() - started < 500);
});

test("discarding a response body drains it instead of closing the connection", async t => {
  let connections = 0;
  const s = createServer((_req, res) => {
    // Headers first, body later: the body is still in flight when it is discarded.
    res.writeHead(200, {"content-type": "application/json"});
    res.write("{\"ok\":");
    setTimeout(() => res.end("true}"), 80);
  });
  s.keepAliveTimeout = 60_000;
  s.on("connection", () => { connections += 1; });
  await new Promise<void>(r => s.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>(r => { s.closeAllConnections(); s.close(() => r()); }));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const keepAlive = createKeepAliveFetch();
  t.after(() => keepAlive.close());
  for (let i = 0; i < 3; i++) {
    const response = await keepAlive.fetch(`${url}/health`);
    await response.body?.cancel();
    await new Promise(r => setTimeout(r, 150));
  }
  const last = await keepAlive.fetch(`${url}/health`);
  assert.deepEqual(await last.json(), {ok: true});
  assert.equal(connections, 1);
});
