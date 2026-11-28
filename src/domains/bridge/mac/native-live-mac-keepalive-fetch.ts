import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";

/**
 * A small fetch for the daemon's recall requests that keeps its connection open
 * until the server closes it. Node's own fetch drops an idle connection after 4 s,
 * so every recall a few seconds apart paid a new TLS handshake (about 0.7-1 s from
 * this Mac; measured 2026-11-28). Only what the recall uses: string bodies, no
 * redirects (a 3xx is returned as a non-ok response), abort by signal.
 */
export function createKeepAliveFetch(): {fetch: typeof fetch; close(): void} {
  const agents = {
    "http:": new HttpAgent({keepAlive: true, maxSockets: 4}),
    "https:": new HttpsAgent({keepAlive: true, maxSockets: 4}),
  };
  const keepAliveFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new TypeError("Unsupported protocol.");
    const signal = init.signal ?? undefined;
    signal?.throwIfAborted();
    const body = init.body == null ? undefined : typeof init.body === "string" ? init.body : undefined;
    if (init.body != null && body === undefined) throw new TypeError("Only string bodies are supported.");
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
        method: init.method ?? "GET", headers, agent: agents[url.protocol as "http:" | "https:"], signal,
      }, resolve);
      request.on("error", reject);
      request.end(body);
    });
    const responseHeaders = new Headers();
    for (const [name, value] of Object.entries(response.headers)) {
      if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
      else if (value !== undefined) responseHeaders.set(name, value);
    }
    const status = response.statusCode ?? 0;
    if (status === 204 || status === 304) { response.resume(); return new Response(null, {status, headers: responseHeaders}); }
    return new Response(drainingStream(response), {status, headers: responseHeaders});
  }) as typeof fetch;
  return {fetch: keepAliveFetch, close: () => { agents["http:"].destroy(); agents["https:"].destroy(); }};
}

/**
 * Like Readable.toWeb, except that cancelling reads the rest and discards it. Node
 * destroys the socket when a response is cancelled mid-body, which closed the warm
 * connection on every ping; drained, it goes back to the pool. Bodies here are small.
 */
function drainingStream(response: IncomingMessage): ReadableStream<Uint8Array> {
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      response.on("data", (chunk: Buffer) => { if (!cancelled) controller.enqueue(new Uint8Array(chunk)); });
      response.on("end", () => { if (!cancelled) controller.close(); });
      response.on("error", error => { if (!cancelled) controller.error(error); });
    },
    cancel() { cancelled = true; response.resume(); },
  });
}
