import { runtimeError } from "./agent-sdk-transport-support.mjs";

// The SDK names it experimental and says the name will change.
const USAGE_METHOD = "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET";
const ACCOUNT_WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];

function usageWindow(kind, value) {
  if (!value || !Number.isFinite(value.utilization)) return null;
  const percent = Number.isFinite(value.utilization_precise)
    ? value.utilization_precise
    : value.utilization;
  const resetsAt = typeof value.resets_at === "string" ? Date.parse(value.resets_at) : NaN;
  return {
    kind,
    // Percent here, a fraction in rate_limit_event; the snapshot keeps fractions.
    utilization: percent / 100,
    resets_at: Number.isFinite(resetsAt) ? new Date(resetsAt).toISOString() : null,
  };
}

/** Projects the SDK's plan rate limits onto the usage snapshot's windows. */
export function normalizeAgentSdkPlanLimits(rateLimits) {
  if (!rateLimits || typeof rateLimits !== "object") return [];
  const windows = ACCOUNT_WINDOWS.map(kind => usageWindow(kind, rateLimits[kind]));
  for (const scoped of Array.isArray(rateLimits.model_scoped) ? rateLimits.model_scoped : []) {
    const slug = typeof scoped?.display_name === "string"
      ? scoped.display_name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
      : "";
    if (slug) windows.push(usageWindow(`seven_day_${slug}`, scoped));
  }
  const seen = new Set();
  return windows.filter(window => window && !seen.has(window.kind) && seen.add(window.kind));
}

/**
 * Reads the plan's current usage through a short-lived query that never
 * receives a prompt: no model call, no transcript, no Hooks, tools or MCP.
 */
export async function readAgentSdkAccountUsage({ query, cwd, environment, timeoutMs = 15_000 }) {
  let endInput;
  const inputEnded = new Promise(resolve => { endInput = resolve; });
  const active = query({
    // eslint-disable-next-line require-yield
    prompt: (async function* noInput() { await inputEnded; })(),
    options: { cwd, env: environment, settingSources: [], persistSession: false, tools: [], mcpServers: {} },
  });
  // Nothing is expected here; reading keeps startup failures from going unhandled.
  void (async () => { for await (const _message of active); })().catch(() => {});
  let timer;
  try {
    if (typeof active?.[USAGE_METHOD] !== "function")
      throw runtimeError("This Claude Agent SDK cannot read account usage.", { runtimeCode: "RUNTIME_UNAVAILABLE" });
    const answer = await Promise.race([
      active[USAGE_METHOD]({ skipBehaviors: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(runtimeError("Claude usage was not answered in time.", { runtimeCode: "CLAUDE_USAGE_TIMEOUT" })), timeoutMs);
      }),
    ]);
    const windows = answer?.rate_limits_available ? normalizeAgentSdkPlanLimits(answer.rate_limits) : [];
    // A signed-out CLI answers too, without limits.
    if (!windows.length) throw runtimeError("Claude reported no plan limits for this login.", { runtimeCode: "CLAUDE_USAGE_UNAVAILABLE" });
    return windows;
  } finally {
    clearTimeout(timer);
    endInput();
    await Promise.resolve(active?.close?.()).catch(() => {});
  }
}
