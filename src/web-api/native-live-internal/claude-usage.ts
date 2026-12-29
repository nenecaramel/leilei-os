import type { RequestHandler } from "express";
import {
  parseClaudeAccountUsageWindows,
} from "../../domains/runtime/shared/claude-account-usage.js";
import type {
  ClaudeAccountUsageLiveOutcome,
} from "../../domains/runtime/shared/claude-account-usage-refresh.js";
import type { NativeLiveRelayInternalDependencies } from "./dependencies.js";
import {
  exactRecord,
  isUuid,
  parseListenerBody,
  parseReservationId,
  requireInternalUser,
  sendInvalid,
} from "./http.js";

export function reserveClaudeUsageHandler(
  dependencies: NativeLiveRelayInternalDependencies,
): RequestHandler {
  return (request, response) => {
    const userId = requireInternalUser(response, request.mcpUserId);
    if (!userId || !dependencies.claudeUsageRefreshService) return;
    if (!parseListenerBody(request.body)) {
      sendInvalid(response);
      return;
    }
    response.json({
      success: true,
      data: dependencies.claudeUsageRefreshService.reserveNext({ userId }),
    });
  };
}

export function submitClaudeUsageResultHandler(
  dependencies: NativeLiveRelayInternalDependencies,
): RequestHandler {
  return async (request, response) => {
    const userId = requireInternalUser(response, request.mcpUserId);
    if (!userId || !dependencies.claudeUsageRefreshService) return;
    const reservationId = parseReservationId(request.params.reservationId);
    const outcome = parseResultBody(request.body);
    if (!reservationId || !outcome) {
      sendInvalid(response);
      return;
    }
    try {
      response.json({
        success: true,
        data: {
          outcome: await dependencies.claudeUsageRefreshService.complete({
            userId,
            reservationId,
            outcome,
          }),
        },
      });
    } catch {
      response.status(503).json({
        success: false,
        error: {
          code: "CLAUDE_USAGE_UNAVAILABLE",
          message: "Claude usage could not be saved.",
        },
      });
    }
  };
}

function parseResultBody(value: unknown): ClaudeAccountUsageLiveOutcome | null {
  const success = exactRecord(value, ["listener_instance_id", "status", "windows"]);
  if (success) {
    if (
      !isUuid(success.listener_instance_id)
      || success.status !== "success"
      || !Array.isArray(success.windows)
    ) return null;
    return {
      status: "success",
      windows: parseClaudeAccountUsageWindows(success.windows),
    };
  }
  const failure = exactRecord(value, ["listener_instance_id", "status", "failure_code"]);
  if (
    !failure
    || !isUuid(failure.listener_instance_id)
    || failure.status !== "failure"
    || typeof failure.failure_code !== "string"
    || !/^[A-Z0-9_]{1,64}$/u.test(failure.failure_code)
  ) return null;
  return { status: "failure", failureCode: failure.failure_code };
}
