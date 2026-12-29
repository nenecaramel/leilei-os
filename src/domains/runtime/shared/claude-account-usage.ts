import { and, eq } from "drizzle-orm";
import type { createDatabase } from "../../../database/client.js";
import {
  runtimeClaudeAccountUsageSnapshots,
} from "../../../database/schema.js";
import type {
  NativeLiveNormalizedEvent,
} from "../../conversation/native-live-conversation-orchestrator.js";

type Database = ReturnType<typeof createDatabase>["db"];

export type ClaudeAccountUsageWindow = {
  kind: string;
  utilization: number | null;
  resets_at: string | null;
};

export type ClaudeAccountUsageOverage = {
  status: string | null;
  resets_at: string | null;
  disabled_reason: string | null;
  is_using: boolean | null;
};

export type ClaudeAccountUsageRuntimeSnapshot = {
  kind: "claude_account_usage";
  provider: "claude_code";
  status: string | null;
  active_window: string | null;
  windows: ClaudeAccountUsageWindow[];
  overage: ClaudeAccountUsageOverage | null;
  surpassed_threshold: number | null;
};

export type ClaudeAccountUsageSnapshot = {
  provider: "claude_code";
  windows: ClaudeAccountUsageWindow[];
  overage: ClaudeAccountUsageOverage | null;
  observed_at: string;
};

export interface ClaudeAccountUsageWriter {
  observeRuntimeEvents(input: {
    userId: string;
    events: ReadonlyArray<{
      sequence: number;
      event: NativeLiveNormalizedEvent;
    }>;
  }): Promise<void>;
}

export interface ClaudeAccountUsageLiveWriter {
  recordLiveUsage(input: {
    userId: string;
    windows: ClaudeAccountUsageWindow[];
  }): Promise<void>;
}

export interface ClaudeAccountUsageReader {
  readLatest(userId: string): Promise<ClaudeAccountUsageSnapshot | null>;
}

export class DrizzleClaudeAccountUsageRepository
implements ClaudeAccountUsageWriter, ClaudeAccountUsageLiveWriter, ClaudeAccountUsageReader {
  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async observeRuntimeEvents(input: {
    userId: string;
    events: ReadonlyArray<{
      sequence: number;
      event: NativeLiveNormalizedEvent;
    }>;
  }): Promise<void> {
    let latest:
      | {
          snapshot: ClaudeAccountUsageRuntimeSnapshot;
          providerSessionId: string | null;
        }
      | null = null;

    for (const item of input.events) {
      const snapshot = parseClaudeAccountUsageRuntimeEvent(item.event);
      if (!snapshot) continue;
      latest = {
        snapshot,
        providerSessionId: item.event.provider_session_id ?? null,
      };
    }

    if (!latest) return;

    await this.store({
      userId: input.userId,
      snapshot: latest.snapshot,
      providerSessionId: latest.providerSessionId,
      windowsComplete: false,
    });
  }

  async recordLiveUsage(input: {
    userId: string;
    windows: ClaudeAccountUsageWindow[];
  }): Promise<void> {
    await this.store({
      userId: input.userId,
      snapshot: {
        kind: "claude_account_usage",
        provider: "claude_code",
        status: null,
        active_window: null,
        windows: input.windows,
        overage: null,
        surpassed_threshold: null,
      },
      providerSessionId: null,
      windowsComplete: true,
    });
  }

  private async store(input: {
    userId: string;
    snapshot: ClaudeAccountUsageRuntimeSnapshot;
    providerSessionId: string | null;
    windowsComplete: boolean;
  }): Promise<void> {
    const observedAt = this.now();
    const table = runtimeClaudeAccountUsageSnapshots;
    const values = {
      providerSessionId: input.providerSessionId,
      observedAt,
      updatedAt: observedAt,
    };
    await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(table)
        .values({
          userId: input.userId,
          provider: input.snapshot.provider,
          snapshot: input.snapshot,
          ...values,
        })
        .onConflictDoNothing()
        .returning({ userId: table.userId });
      if (created) return;

      const row = and(
        eq(table.userId, input.userId),
        eq(table.provider, input.snapshot.provider),
      );
      const [stored] = await tx
        .select({ snapshot: table.snapshot })
        .from(table)
        .where(row)
        .for("update");
      await tx
        .update(table)
        .set({
          snapshot: mergeClaudeAccountUsage(
            parseClaudeAccountUsageRuntimeSnapshot(stored?.snapshot),
            input.snapshot,
            { now: observedAt, windowsComplete: input.windowsComplete },
          ),
          ...values,
        })
        .where(row);
    });
  }

  async readLatest(
    userId: string,
  ): Promise<ClaudeAccountUsageSnapshot | null> {
    const [row] = await this.db
      .select({
        provider: runtimeClaudeAccountUsageSnapshots.provider,
        snapshot: runtimeClaudeAccountUsageSnapshots.snapshot,
        observedAt: runtimeClaudeAccountUsageSnapshots.observedAt,
      })
      .from(runtimeClaudeAccountUsageSnapshots)
      .where(
        and(
          eq(runtimeClaudeAccountUsageSnapshots.userId, userId),
          eq(runtimeClaudeAccountUsageSnapshots.provider, "claude_code"),
        ),
      )
      .limit(1);

    if (!row) return null;
    const snapshot = parseClaudeAccountUsageRuntimeSnapshot(row.snapshot);
    if (!snapshot) {
      throw new Error("Stored Claude account usage snapshot is invalid.");
    }
    return {
      provider: "claude_code",
      windows: snapshot.windows,
      overage: snapshot.overage,
      observed_at: row.observedAt.toISOString(),
    };
  }
}

export function parseClaudeAccountUsageRuntimeEvent(
  event: NativeLiveNormalizedEvent,
): ClaudeAccountUsageRuntimeSnapshot | null {
  if (event.type !== "runtime") return null;
  return parseClaudeAccountUsageRuntimeSnapshot(event.payload);
}

export function parseClaudeAccountUsageRuntimeSnapshot(
  value: unknown,
): ClaudeAccountUsageRuntimeSnapshot | null {
  if (!isRecord(value)) return null;
  if (
    value.kind !== "claude_account_usage"
    || value.provider !== "claude_code"
  ) {
    return null;
  }

  const windows = Array.isArray(value.windows)
    ? parseClaudeAccountUsageWindows(value.windows)
    : [];

  const overage =
    value.overage === null || value.overage === undefined
      ? null
      : parseOverage(value.overage);

  const status = nullableString(value.status);
  const activeWindow = nullableString(value.active_window);
  const surpassedThreshold = nullableFiniteNumber(
    value.surpassed_threshold,
  );

  if (
    windows.length === 0
    && !status
    && !activeWindow
    && !overage
    && surpassedThreshold === null
  ) {
    return null;
  }

  return {
    kind: "claude_account_usage",
    provider: "claude_code",
    status,
    active_window: activeWindow,
    windows,
    overage,
    surpassed_threshold: surpassedThreshold,
  };
}

export function parseClaudeAccountUsageWindows(
  value: readonly unknown[],
): ClaudeAccountUsageWindow[] {
  return value
    .slice(0, 32)
    .map(parseWindow)
    .filter((window): window is ClaudeAccountUsageWindow => window !== null);
}

/**
 * A runtime event may name only the limits that changed, so the others are kept
 * until their own reset. A live answer lists every window and replaces them all.
 */
export function mergeClaudeAccountUsage(
  previous: ClaudeAccountUsageRuntimeSnapshot | null,
  next: ClaudeAccountUsageRuntimeSnapshot,
  options: { now: Date; windowsComplete: boolean },
): ClaudeAccountUsageRuntimeSnapshot {
  const stillCurrent = (resetsAt: string | null) =>
    resetsAt === null || Date.parse(resetsAt) > options.now.getTime();
  const named = new Map(next.windows.map((window) => [window.kind, window]));
  const kept = options.windowsComplete
    ? []
    : (previous?.windows ?? []).filter((window) =>
        named.has(window.kind) || stillCurrent(window.resets_at));
  const windows = kept.map((window) => named.get(window.kind) ?? window);
  const present = new Set(windows.map((window) => window.kind));
  const previousOverage =
    previous?.overage && stillCurrent(previous.overage.resets_at)
      ? previous.overage
      : null;
  return {
    ...next,
    windows: [
      ...windows,
      ...next.windows.filter((window) => !present.has(window.kind)),
    ],
    overage: next.overage ?? previousOverage,
  };
}

function parseWindow(value: unknown): ClaudeAccountUsageWindow | null {
  if (!isRecord(value)) return null;
  const kind = nullableString(value.kind);
  if (!kind) return null;
  return {
    kind,
    utilization: nullableFiniteNumber(value.utilization),
    resets_at: nullableIsoTimestamp(value.resets_at),
  };
}

function parseOverage(value: unknown): ClaudeAccountUsageOverage | null {
  if (!isRecord(value)) return null;
  return {
    status: nullableString(value.status),
    resets_at: nullableIsoTimestamp(value.resets_at),
    disabled_reason: nullableString(value.disabled_reason),
    is_using:
      typeof value.is_using === "boolean"
        ? value.is_using
        : null,
  };
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim().slice(0, 128)
    : null;
}

function nullableFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : null;
}

function nullableIsoTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toISOString()
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(
    value
    && typeof value === "object"
    && !Array.isArray(value),
  );
}
