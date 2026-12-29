import type {
  NativeLiveDaemonRunOutcome,
  NativeLiveMacDaemonRelayClient,
  NativeLiveClaudeUsageExecutor,
  NativeLiveExternalSessionExecutor,
  NativeLiveManualCompactExecutor,
  NativeLiveProviderSessionCleanupExecutor,
} from "./native-live-mac-daemon-contract.js";
import type { NativeLiveMacPersistentExecutor } from "./native-live-mac-persistent-executor.js";

/** Runs only after foreground and semantic queues are empty, in existing priority order. */
export async function runDaemonMaintenance(dependencies: {
  listenerInstanceId: string;
  relay: NativeLiveMacDaemonRelayClient;
  claudeUsageExecutor?: NativeLiveClaudeUsageExecutor | null;
  externalSessionExecutor: NativeLiveExternalSessionExecutor | null;
  manualCompactExecutor: NativeLiveManualCompactExecutor | null;
  providerSessionCleanupExecutor: NativeLiveProviderSessionCleanupExecutor | null;
  persistentExecutor: Partial<Pick<NativeLiveMacPersistentExecutor, "retireSession">> | null;
}): Promise<NativeLiveDaemonRunOutcome | null> {
        // Someone is looking at the usage page, so this goes first.
        const usage = await refreshClaudeUsage(dependencies);
        if (usage) return usage;

        if (
          dependencies.externalSessionExecutor
          && dependencies.relay.reserveExternalSessions
          && dependencies.relay.submitExternalSessionsResult
        ) {
          const external =
            await dependencies.relay.reserveExternalSessions({
              listenerInstanceId: dependencies.listenerInstanceId,
              dispatchTarget: "claude_code",
            });
          if (external) {
            let sessions;
            try {
              sessions =
                await dependencies.externalSessionExecutor
                  .listExternalSessions();
            } catch (error) {
              try {
                await dependencies.relay.submitExternalSessionsResult({
                  listenerInstanceId: dependencies.listenerInstanceId,
                  reservationId: external.reservationId,
                  outcome: {
                    status: "failure",
                    failureCode:
                      externalSessionFailureCode(error),
                  },
                });
              } catch {
                return {
                  outcome:
                    "external_session_list_delivery_unknown",
                  reservationId: external.reservationId,
                };
              }
              return {
                outcome: "external_session_list_failed",
                reservationId: external.reservationId,
              };
            }

            try {
              await dependencies.relay.submitExternalSessionsResult({
                listenerInstanceId: dependencies.listenerInstanceId,
                reservationId: external.reservationId,
                outcome: {
                  status: "success",
                  sessions,
                },
              });
            } catch {
              return {
                outcome:
                  "external_session_list_delivery_unknown",
                reservationId: external.reservationId,
              };
            }
            return {
              outcome: "external_session_list_completed",
              reservationId: external.reservationId,
            };
          }
        }

        if (
          dependencies.manualCompactExecutor
          && dependencies.relay.reserveManualCompact
          && dependencies.relay.submitManualCompactResult
        ) {
          const compact =
            await dependencies.relay.reserveManualCompact({
              listenerInstanceId: dependencies.listenerInstanceId,
              dispatchTarget: "claude_code",
            });
          if (compact) {
            let result;
            try {
              await dependencies.persistentExecutor?.retireSession?.(compact.providerSessionId,"MANUAL_COMPACT");
              result =
                await dependencies.manualCompactExecutor.compactSession(
                  compact.providerSessionId,
                  compact.effectiveWorkingDirectory,
                  compact.providerCheckpointId ?? null,
                  compact.instructions ?? null,
                );
            } catch (error) {
              try {
                await dependencies.relay.submitManualCompactResult({
                  listenerInstanceId: dependencies.listenerInstanceId,
                  reservationId: compact.reservationId,
                  outcome: {
                    status: "failure",
                    failureCode:
                      manualCompactFailureCode(error),
                  },
                });
              } catch {
                return {
                  outcome: "manual_compact_delivery_unknown",
                  reservationId: compact.reservationId,
                };
              }
              return {
                outcome: "manual_compact_failed",
                reservationId: compact.reservationId,
              };
            }

            const summary =
              result.compaction?.postCompact
                ?.map((item) => item.summary ?? null)
                .filter(
                  (value): value is string =>
                    typeof value === "string"
                    && value.trim().length > 0,
                )
                .at(-1) ?? null;
            try {
              // The session is already compacted here. Until the server knows,
              // the next message resumes a position that no longer continues.
              await submitCompacted(dependencies.relay, {
                listenerInstanceId: dependencies.listenerInstanceId,
                reservationId: compact.reservationId,
                outcome: {
                  status: "success",
                  result: {
                    providerSessionId:
                      result.providerSessionId,
                    providerCheckpointId: result.providerCheckpointId ?? null,
                    contextUsage:
                      result.contextUsage ?? null,
                    boundary:
                      result.compaction?.boundary ?? null,
                    summary,
                  },
                },
              });
            } catch {
              return {
                outcome: "manual_compact_delivery_unknown",
                reservationId: compact.reservationId,
              };
            }
            return {
              outcome: "manual_compact_completed",
              reservationId: compact.reservationId,
            };
          }
        }

        if (
          dependencies.providerSessionCleanupExecutor
          && dependencies.relay.reserveProviderSessionCleanup
          && dependencies.relay.submitProviderSessionCleanupResult
        ) {
          const cleanup =
            await dependencies.relay.reserveProviderSessionCleanup({
              listenerInstanceId: dependencies.listenerInstanceId,
              dispatchTarget: "claude_code",
            });
          if (cleanup) {
            try {
              await dependencies.persistentExecutor?.retireSession?.(cleanup.providerSessionId,"SESSION_CLEANUP");
              await dependencies.providerSessionCleanupExecutor.deleteSession(
                cleanup.providerSessionId,
                cleanup.effectiveWorkingDirectory,
              );
            } catch {
              try {
                await dependencies.relay.submitProviderSessionCleanupResult({
                  listenerInstanceId: dependencies.listenerInstanceId,
                  reservationId: cleanup.reservationId,
                  outcome: {
                    status: "failure",
                    failureCode: "DELETE_SESSION_FAILED",
                  },
                });
              } catch {
                return {
                  outcome:
                    "provider_session_cleanup_delivery_unknown",
                  reservationId: cleanup.reservationId,
                };
              }
              return {
                outcome: "provider_session_cleanup_failed",
                reservationId: cleanup.reservationId,
              };
            }

            try {
              await dependencies.relay.submitProviderSessionCleanupResult({
                listenerInstanceId: dependencies.listenerInstanceId,
                reservationId: cleanup.reservationId,
                outcome: { status: "success" },
              });
            } catch {
              return {
                outcome:
                  "provider_session_cleanup_delivery_unknown",
                reservationId: cleanup.reservationId,
              };
            }
            return {
              outcome: "provider_session_cleanup_completed",
              reservationId: cleanup.reservationId,
            };
          }
        }

  return null;
}

// Usage is auxiliary: an older server without this route, or a lost response,
// must never hold back the work after it.
async function refreshClaudeUsage(dependencies: {
  listenerInstanceId: string;
  relay: NativeLiveMacDaemonRelayClient;
  claudeUsageExecutor?: NativeLiveClaudeUsageExecutor | null;
}): Promise<NativeLiveDaemonRunOutcome | null> {
  const { listenerInstanceId, relay, claudeUsageExecutor } = dependencies;
  if (
    !claudeUsageExecutor
    || !relay.reserveClaudeUsage
    || !relay.submitClaudeUsageResult
  ) return null;
  const request = await relay
    .reserveClaudeUsage({ listenerInstanceId, dispatchTarget: "claude_code" })
    .catch(() => null);
  if (!request) return null;

  const { reservationId } = request;
  let code: string | null = null;
  let outcome: Parameters<typeof relay.submitClaudeUsageResult>[0]["outcome"];
  try {
    outcome = {
      status: "success",
      windows: await claudeUsageExecutor.readClaudeUsage(),
    };
  } catch (error) {
    code = runtimeCodeOf(error) ?? "CLAUDE_USAGE_FAILED";
    outcome = { status: "failure", failureCode: code };
  }
  try {
    await relay.submitClaudeUsageResult({
      listenerInstanceId, reservationId, outcome,
    });
  } catch {
    code ??= "DELIVERY_UNKNOWN";
  }
  return code
    ? { outcome: "claude_usage_refresh_failed", reservationId, code }
    : { outcome: "claude_usage_refreshed", reservationId };
}

function runtimeCodeOf(error: unknown): string | null {
  const code = (error as { runtimeCode?: unknown } | null)?.runtimeCode;
  return typeof code === "string" ? code : null;
}

function externalSessionFailureCode(error: unknown): string {
  if (
    typeof error === "object"
    && error !== null
    && "runtimeCode" in error
    && typeof (error as { runtimeCode?: unknown }).runtimeCode === "string"
  ) {
    return (error as { runtimeCode: string }).runtimeCode;
  }
  return "SESSION_LIST_FAILED";
}

const COMPACT_RESULT_RETRY_DELAYS_MS = [1_000, 4_000];

async function submitCompacted(
  relay: NativeLiveMacDaemonRelayClient,
  input: Parameters<NonNullable<NativeLiveMacDaemonRelayClient["submitManualCompactResult"]>>[0],
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await relay.submitManualCompactResult!(input);
    } catch (error) {
      const status = (error as { httpStatus?: unknown } | null)?.httpStatus;
      const refused = typeof status === "number" && status >= 400 && status < 500;
      const delay = COMPACT_RESULT_RETRY_DELAYS_MS[attempt];
      if (refused || delay === undefined) throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

function manualCompactFailureCode(error: unknown): string {
  if (
    typeof error === "object"
    && error !== null
    && "runtimeCode" in error
    && typeof (error as { runtimeCode?: unknown }).runtimeCode === "string"
  ) {
    return (error as { runtimeCode: string }).runtimeCode;
  }
  return "COMPACT_FAILED";
}
