import { randomUUID } from "node:crypto";
import type {
  ClaudeAccountUsageLiveWriter,
  ClaudeAccountUsageWindow,
} from "./claude-account-usage.js";

const DEFAULT_REFRESH_TIMEOUT_MS = 20_000;

export type ClaudeAccountUsageRefreshOutcome = "updated" | "unavailable";

export type ClaudeAccountUsageLiveOutcome =
  | { status: "success"; windows: ClaudeAccountUsageWindow[] }
  | { status: "failure"; failureCode: string };

type PendingRefresh = {
  id: string;
  reserved: boolean;
  promise: Promise<ClaudeAccountUsageRefreshOutcome>;
  settle: (outcome: ClaudeAccountUsageRefreshOutcome) => void;
};

/**
 * Asks the Mac for the plan's current usage while the phone waits.
 *
 * Requests live in memory only: a restart or a sleeping Mac loses nothing but
 * this refresh, and the caller falls back to the stored snapshot.
 */
export class ClaudeAccountUsageRefreshService {
  private readonly pending = new Map<string, PendingRefresh>();

  constructor(
    private readonly writer: ClaudeAccountUsageLiveWriter,
    private readonly wake: {
      notify(input: { userId: string; kind: "foreground" }): Promise<void>;
    },
    private readonly presence: {
      isListenerOnline(): Promise<boolean>;
    } | null = null,
    private readonly timeoutMs = DEFAULT_REFRESH_TIMEOUT_MS,
  ) {}

  refresh(input: { userId: string }): Promise<ClaudeAccountUsageRefreshOutcome> {
    const current = this.pending.get(input.userId);
    if (current) return current.promise;

    let resolve!: (outcome: ClaudeAccountUsageRefreshOutcome) => void;
    const promise = new Promise<ClaudeAccountUsageRefreshOutcome>((done) => {
      resolve = done;
    });
    const request: PendingRefresh = {
      id: randomUUID(),
      reserved: false,
      promise,
      settle: (outcome) => {
        clearTimeout(timer);
        if (this.pending.get(input.userId) === request) {
          this.pending.delete(input.userId);
        }
        resolve(outcome);
      },
    };
    const timer = setTimeout(
      () => request.settle("unavailable"),
      this.timeoutMs,
    );
    this.pending.set(input.userId, request);
    void this.start(input.userId, request);
    return promise;
  }

  reserveNext(input: { userId: string }): { reservationId: string } | null {
    const request = this.pending.get(input.userId);
    if (!request || request.reserved) return null;
    request.reserved = true;
    return { reservationId: request.id };
  }

  async complete(input: {
    userId: string;
    reservationId: string;
    outcome: ClaudeAccountUsageLiveOutcome;
  }): Promise<"completed" | "stale"> {
    const request = this.pending.get(input.userId);
    if (!request || !request.reserved || request.id !== input.reservationId) {
      return "stale";
    }
    if (
      input.outcome.status === "failure"
      || input.outcome.windows.length === 0
    ) {
      request.settle("unavailable");
      return "completed";
    }
    try {
      await this.writer.recordLiveUsage({
        userId: input.userId,
        windows: input.outcome.windows,
      });
    } catch (error) {
      request.settle("unavailable");
      throw error;
    }
    request.settle("updated");
    return "completed";
  }

  private async start(userId: string, request: PendingRefresh): Promise<void> {
    try {
      if (this.presence && !(await this.presence.isListenerOnline())) {
        request.settle("unavailable");
        return;
      }
      await this.wake.notify({ userId, kind: "foreground" });
    } catch {
      request.settle("unavailable");
    }
  }
}
