import { z } from "zod";
import { breathLexicalScore } from "../../runtime/breath/breath-recall.js";
import type { BreathSemanticScorer } from "../../runtime/breath/breath-semantic-recall.js";
import { chooseMindRecall } from "./native-live-mac-mind-choice.js";
import { untilAborted, type NativeLiveMacMindLibrary } from "./native-live-mac-mind-library.js";

const uuid = z.guid();
/** The Hook's own recall request, unchanged; the Mac adds its choice before forwarding it. */
export const mindLocalRecallInputSchema = z.object({
  session_id: z.string().min(1).max(256),
  query: z.string().min(1).max(16_000),
  exclude_ids: z.array(uuid).max(20_000),
  caller: z.literal("claude_code"),
  context_epoch: z.number().int().min(0).max(2147483647),
  receipt_mode: z.literal("signed_v1"),
}).strict();
export type MindLocalRecallInput = z.infer<typeof mindLocalRecallInputSchema>;

/** The Hook's Stop receipt, forwarded unchanged. */
export const mindLocalConfirmInputSchema = z.object({
  recall_id: uuid,
  recall_token: z.string().min(80).max(4096).optional(),
  context_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  caller: z.literal("claude_code"),
}).strict();
export type MindLocalConfirmInput = z.infer<typeof mindLocalConfirmInputSchema>;

const confirmedSchema = z.object({
  success: z.literal(true),
  data: z.looseObject({recall_id: uuid, outcome: z.enum(["confirmed", "replayed"])}),
});

const answerSchema = z.object({
  success: z.literal(true),
  data: z.looseObject({
    context: z.string().max(50_000),
    memory_ids: z.array(uuid).max(4),
    semantic_mode: z.literal("snapshot_v1"),
  }),
});

/**
 * Recall chosen on the Mac with the rule the owner picked in the 2026-11-28 blind
 * review (the trial rule: 0.8 floor, 0.04 above the prompt's median, at most two).
 * The server still renders the context and signs the receipt, and it honors the
 * choice only when the library version matches its current records, so a deleted,
 * edited or hidden memory can never be delivered from a stale copy. Any doubt
 * returns null and the Hook takes its existing path.
 */
export class NativeLiveMacMindLocalRecall {
  constructor(private readonly options: {
    library: NativeLiveMacMindLibrary;
    scorer: BreathSemanticScorer;
    baseUrl: string;
    token: string;
    fetch?: typeof fetch;
    /** Keep the server connection open while she is talking; nothing is sent once idle. */
    warm?: {intervalMs: number; idleMs: number};
  }) {
    this.options.library.signal.addEventListener("abort", () => this.stopWarm(), {once: true});
  }

  private warmTimer: NodeJS.Timeout | undefined;
  private lastRecallAt = 0;

  async recall(input: MindLocalRecallInput, limits: {timeoutMs?: number} = {}): Promise<Record<string, unknown> | null> {
    const timeoutMs = limits.timeoutMs ?? 1500;
    if (timeoutMs <= 0) return null;
    // One budget from the moment the Hook asked: scoring counts against it too.
    const signal = AbortSignal.any([this.options.library.signal, AbortSignal.timeout(timeoutMs)]);
    const library = this.options.library.current();
    // Warm first, so the handshake overlaps the library download.
    this.warm();
    if (!library) { this.options.library.refresh(); return null; }
    try {
      const excluded = new Set(input.exclude_ids);
      const eligible = library.memories.filter(memory => !excluded.has(memory.stateId));
      const scores = eligible.length ? await untilAborted(signal, this.options.scorer.score({
        query: input.query,
        candidates: eligible.map(memory => ({...memory, kind: "memory" as const})),
      })) : new Map<string, number>();
      const rows = eligible.map(memory => ({
        id: memory.stateId,
        sem: scores.get(memory.stateId) ?? 0,
        lex: breathLexicalScore(input.query, memory.text),
      }));
      const chosen = chooseMindRecall(rows);
      const response = await untilAborted(signal, (this.options.fetch ?? fetch)(`${this.options.baseUrl}/internal/mind/recall`, {
        method: "POST", redirect: "error", signal,
        headers: {authorization: `Bearer ${this.options.token}`, "content-type": "application/json"},
        body: JSON.stringify({
          ...input,
          semantic_snapshot_version: library.version,
          snapshot_scores: Object.fromEntries(chosen.map(id => [id, scores.get(id) ?? 0])),
        }),
      }));
      if (!response.ok) { await response.body?.cancel(); return null; }
      const parsed = answerSchema.safeParse(await untilAborted(signal, response.json() as Promise<unknown>));
      if (!parsed.success) {
        // The server answers in legacy mode when our version is stale: reload, never use it.
        this.options.library.refresh();
        return null;
      }
      return parsed.data.data;
    } catch {
      return null;
    }
  }

  /**
   * Records a delivered recall over the connection the prompt already opened, so
   * Stop does not pay a new handshake. Null means the Hook confirms directly.
   */
  async confirm(input: MindLocalConfirmInput, limits: {timeoutMs?: number} = {}): Promise<Record<string, unknown> | null> {
    const timeoutMs = limits.timeoutMs ?? 1500;
    if (timeoutMs <= 0) return null;
    const signal = AbortSignal.any([this.options.library.signal, AbortSignal.timeout(timeoutMs)]);
    try {
      const response = await untilAborted(signal, (this.options.fetch ?? fetch)(`${this.options.baseUrl}/internal/mind/recall/confirm`, {
        method: "POST", redirect: "error", signal,
        headers: {authorization: `Bearer ${this.options.token}`, "content-type": "application/json"},
        body: JSON.stringify(input),
      }));
      if (!response.ok) { await response.body?.cancel(); return null; }
      const parsed = confirmedSchema.safeParse(await untilAborted(signal, response.json() as Promise<unknown>));
      return parsed.success && parsed.data.data.recall_id === input.recall_id ? parsed.data.data : null;
    } catch {
      return null;
    }
  }

  /**
   * Opens the server connection now if it is not already warm, then keeps it open
   * until `idleMs` pass with no recall or incoming message. Cheap to call often.
   */
  warm(): void {
    const warm = this.options.warm;
    this.lastRecallAt = Date.now();
    if (!warm || warm.idleMs <= 0 || this.warmTimer || this.options.library.signal.aborted) return;
    const ping = () => {
      // Unauthenticated and database-free; only the open connection matters.
      const signal = AbortSignal.any([this.options.library.signal, AbortSignal.timeout(5000)]);
      (this.options.fetch ?? fetch)(`${this.options.baseUrl}/health`, {redirect: "error", signal})
        .then(response => response.body?.cancel(), () => undefined);
    };
    this.warmTimer = setInterval(() => {
      if (Date.now() - this.lastRecallAt >= warm.idleMs) { this.stopWarm(); return; }
      ping();
    }, warm.intervalMs);
    this.warmTimer.unref();
    ping();
  }

  private stopWarm(): void {
    clearInterval(this.warmTimer);
    this.warmTimer = undefined;
  }
}

/**
 * Warms the recall connection when the daemon takes a message (an iPhone turn), so
 * the handshake runs while Claude Code starts and the Hook finds it open. An empty
 * poll does nothing. Wraps the relay object's own method in place.
 */
export function warmOnReservation<I, R>(relay: {reserveNext(input: I): Promise<R | null>}, warm: () => void): void {
  const reserveNext = relay.reserveNext.bind(relay);
  relay.reserveNext = async (input: I) => {
    const reservation = await reserveNext(input);
    if (reservation) warm();
    return reservation;
  };
}
