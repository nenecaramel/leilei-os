import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

// Compile the production client unchanged; replace only the Auth0 hook,
// React's memo and the build-time auth configuration.
async function loadClient() {
  const directory = await mkdtemp(join(tmpdir(), "web-api-client-"));
  try {
    const result = await build({
      entryPoints: [resolve("web/src/api/useWebApiClient.ts")],
      bundle: true, write: false, format: "esm", platform: "node",
      plugins: [{ name: "client-boundaries", setup(builder) {
        builder.onResolve({ filter: /^(@auth0\/auth0-react|react)$/ }, ({ path }) => ({ path, namespace: "client-test" }));
        builder.onResolve({ filter: /config\/auth$/ }, () => ({ path: "config", namespace: "client-test" }));
        builder.onLoad({ filter: /.*/, namespace: "client-test" }, ({ path }) => ({
          loader: "js",
          contents: path === "config"
            ? 'export const authConfig = { apiBaseUrl: "https://api.leilei.test", audience: "api", scope: "read:diary" };'
            : path === "react"
              ? "export function useMemo(factory) { return factory(); }"
              : "export function useAuth0() { return globalThis.__clientTestAuth; }",
        }));
      } }],
    });
    const output = join(directory, "client.mjs");
    await writeFile(output, result.outputFiles[0].text);
    return await import(pathToFileURL(output).href) as typeof import("../web/src/api/useWebApiClient.js");
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("web API client refuses to send a request when Auth0 returns no access token", async () => {
  const { useWebApiClient, WebApiError } = await loadClient();
  const fetched: string[] = [];
  const priorFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { fetched.push(url); return new Response("{}"); }) as typeof fetch;
  (globalThis as Record<string, unknown>).__clientTestAuth = { getAccessTokenSilently: async () => undefined };
  try {
    const client = useWebApiClient();
    await assert.rejects(client.request("/web-api/diary"), (error: unknown) => {
      assert.ok(error instanceof WebApiError);
      assert.equal(error.status, 401);
      assert.equal(error.code, "missing_access_token");
      return true;
    });
    assert.deepEqual(fetched, []);
  } finally {
    globalThis.fetch = priorFetch;
    delete (globalThis as Record<string, unknown>).__clientTestAuth;
  }
});

test("web API client sends the access token Auth0 returns", async () => {
  const { useWebApiClient } = await loadClient();
  const seen: Array<string | null> = [];
  const priorFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    seen.push(new Headers(init.headers).get("Authorization"));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  (globalThis as Record<string, unknown>).__clientTestAuth = { getAccessTokenSilently: async () => "token-1" };
  try {
    assert.deepEqual(await useWebApiClient().request("/web-api/diary"), { ok: true });
    assert.deepEqual(seen, ["Bearer token-1"]);
  } finally {
    globalThis.fetch = priorFetch;
    delete (globalThis as Record<string, unknown>).__clientTestAuth;
  }
});
