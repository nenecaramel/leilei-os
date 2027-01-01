import type { NativeLiveMacMessageImage } from "./native-live-mac-message-images.js";
import { NativeLiveMacTaskStatePublisher, type NativeLiveTaskStateUpdate } from "./native-live-mac-task-state-publisher.js";
import { createNativeLiveMacOutputAttachmentCollector, type NativeLiveMacOutputAttachmentCollector, type NativeLiveMacOutputAttachmentSenderLike } from "./native-live-mac-output-attachment-collector.js";
import { isTransientRelayWaitError } from "./native-live-mac-relay-http.js";
import { isNativeReplacement } from "./native-live-mac-persistent-executor.js";
import { NativeLiveMacExecutionLease } from "./native-live-mac-execution-lease.js";
import { isDeepStrictEqual } from "node:util";
import {
  nativeInputId,
  parseNativeLiveRuntimeCommand,
  type NativeLiveRuntimeCommand,
} from "../protocol/native-live-runtime-protocol.js";
import {
  type NativeLiveMacPersistentSessionOptions,
  type NativeLiveMacPersistentTurnOutput,
  type NativeLiveMacSessionResult,
  type NativeLiveMacActiveTurnController,
  type NativeLiveMacSessionCloseReason,
  type NativeLiveMacSessionCloseDiagnostic,
} from "./native-live-mac-claude-transport.js";
import type { NativeLiveMacDaemonRelayClient } from "./native-live-mac-daemon-loop.js";
import { createNativeLiveMacExecutionAdmission } from "./native-live-mac-execution-admission.js";
import {
  NativeLiveMacSessionRegistry,
  type NativeLiveMacSessionBinding,
} from "./native-live-mac-session-registry.js";
import { resolveNativeLiveMacWorkingDirectory } from "./native-live-mac-working-directory-runtime.js";

/** An edit or retry always starts a new native process. On a busy Mac that can
 * take longer than the 8 seconds an ordinary resume is given. */
const REWIND_STARTUP_TIMEOUT_MS = 30_000;

export type NativeLiveMacPersistentBackgroundOwner = Readonly<{
  conversationId: string; generationId: string;
  source: Readonly<{ prepareId: string; requestId: string }> | null;
  providerSessionId: string; parentProviderCheckpointId: string | null; workingDirectory: string;
  executionStart?: boolean;
  deferred?: boolean;
}>;

export type NativeLiveMacPersistentAcknowledgement =
  | Readonly<{ status: "applied" | "idempotent" | "queued"; providerCheckpointId: string; continuationOnly?: boolean }>
  | Readonly<{ status: "rejected" }>;
type TurnInput = {
  command: NativeLiveRuntimeCommand;
  /** Materialized prompt (attachment paths appended) when the command has attachments. */
  prompt?: string;
  /** Pictures of this command, placed in the message before its text. */
  images?: readonly NativeLiveMacMessageImage[];
  // The sink must use the existing transactional reservation/head fences. An
  // execution-admission snapshot cannot make finalization safe on its own.
  onResult(frame: { command: NativeLiveRuntimeCommand; result: NativeLiveMacSessionResult; providerCheckpointId: string }): Promise<NativeLiveMacPersistentAcknowledgement>;
  permissionHandler?: NativeLiveMacPersistentSessionOptions["permissionHandler"];
  questionHandler?: NativeLiveMacPersistentSessionOptions["questionHandler"];
  /** Emitted only after proving an existing writer was untouched by this rejected Wake. */
  onSafeUnstartedWakeFailure?: () => void;
  controlPump?: (controller: NativeLiveMacActiveTurnController, context: { signal: AbortSignal }) => Promise<void>;
} & NativeLiveMacPersistentTurnOutput;
/** The request may have reached the server: neither a grant nor a refusal. */
function isUncertainRelayOutcome(error: unknown): boolean {
  const failure = error as { name?: string; relayCode?: string; httpStatus?: number } | null;
  const lostSuccessBody = failure?.relayCode === "RELAY_RESPONSE_BODY_UNAVAILABLE"
    && typeof failure.httpStatus === "number" && failure.httpStatus >= 200 && failure.httpStatus < 300;
  return isTransientRelayWaitError(error) || failure?.name === "TimeoutError" || lostSuccessBody;
}

type Slot = TurnInput & {
  inputId: string;
  phase: "executing" | "acknowledging";
  authorize: NativeLiveMacPersistentSessionOptions["authorize"];
  lease?: NativeLiveMacExecutionLease;
  controlAbort?: AbortController;
  resultReady: boolean;
  nativeStarted?: boolean;
  startedBinding?: Promise<void>;
  retryStartedBinding?: () => Promise<void>;
  effectiveCommand?: NativeLiveRuntimeCommand;
  finished: Promise<void>;
  finish(): void;
};

// One daemon-owned conversation generation; never reuse it after rewind/handoff.
export class NativeLiveMacPersistentTurnRouter {
  private readonly taskStates: NativeLiveMacTaskStatePublisher | null;
  private binding: NativeLiveMacSessionBinding | null = null;
  private generationId: string | null = null;
  private initialCommand: NativeLiveRuntimeCommand | null = null;
  private selection: NativeLiveRuntimeCommand["execution_selection"] = null;
  private active: Slot | null = null;
  private retired = false;
  private closeReason: NativeLiveMacSessionCloseReason | null = null;
  private recoveryFenced = false;
  private suspended = false;
  private closing: Promise<void> | null = null;
  private acknowledgement = Promise.resolve();
  private providerCheckpointId: string | null = null;
  private backgroundSource: NativeLiveMacPersistentBackgroundOwner["source"] = null;
  private backgroundOutputEnabled = false;
  private readonly backgroundOutputs = new Map<string, {
    commandUuid: string; collector: NativeLiveMacOutputAttachmentCollector;
    source: NonNullable<NativeLiveMacPersistentBackgroundOwner["source"]>;
    binding: NativeLiveMacSessionBinding;
  }>();

  constructor(private readonly input: {
    registry: NativeLiveMacSessionRegistry;
    publishTaskState?(value: NativeLiveTaskStateUpdate): Promise<unknown>;
    onSessionClose?(frame: NativeLiveMacSessionCloseDiagnostic): void;
    listenerInstanceId: string;
    taskControlsAvailable?: () => Promise<boolean>;
    outputAttachmentSender?: NativeLiveMacOutputAttachmentSenderLike | null;
    relay: Pick<NativeLiveMacDaemonRelayClient, "bindInput" | "checkExecutionAdmission" | "renewExecutionLease" | "checkTaskAdmission">;
    // Autonomous results deliberately have no foreground command. They require
    // their own durable preparation/branch fence, not the active turn's sink.
    onBackgroundResult(
      owner: NativeLiveMacPersistentBackgroundOwner,
      frame: Parameters<NativeLiveMacPersistentSessionOptions["onBackgroundResult"]>[0] & { providerCheckpointId?: string },
    ): Promise<NativeLiveMacPersistentAcknowledgement>;
    onForegroundCoverage?(conversationId: string, generationId: string, coveringCheckpointId: string): Promise<number>;
    onForegroundPublished?(conversationId: string, generationId: string): Promise<void>;
    onForegroundUnpublished?(conversationId: string): void;
    hasUnpublishedDeferred?(conversationId: string, generationId: string): boolean;
  }) {
    if (!input.listenerInstanceId.trim() || typeof input.onBackgroundResult !== "function") throw new Error("Listener and durable background sink are required.");
    this.input = { ...input };
    this.taskStates = input.publishTaskState ? new NativeLiveMacTaskStatePublisher({
      publish: value => input.publishTaskState!(value),
      isLive: () => !this.retired && !this.suspended && this.binding !== null
        && input.registry.get(this.binding.conversationId, this.binding.generationId) === this.binding,
    }) : null;
  }

  async execute(input: TurnInput): Promise<NativeLiveMacSessionResult> {
    this.assertLive();
    if (this.suspended) throw new Error("Persistent session is draining for handoff.");
    if (this.active) throw new Error("Persistent turn is active or awaiting durable acknowledgement.");
    const command = freezeCommand(parseNativeLiveRuntimeCommand(input.command));
    const ordinary = ["send", "wake"].includes(command.operation) && ["new", "resume"].includes(command.runtime_mode);
    const replacement = isNativeReplacement(command);
    if ((!ordinary && !replacement)
      || (command.attachments?.length && typeof input.prompt !== "string") || command.failed_user_message_uuids?.length
      || command.parent_provider_checkpoint_id === undefined) throw new Error("Unsupported command for persistent turn routing.");
    if (typeof input.onResult !== "function") throw new Error("Durable turn result sink is required.");
    if (this.initialCommand && command.conversation_id !== this.initialCommand.conversation_id) throw new Error("Persistent router belongs to a different conversation.");
    if (this.binding && (command.runtime_mode !== "resume" || command.parent_provider_session_id !== this.binding.session.sessionId)) throw new Error("Persistent command changed session identity.");
    if (this.binding && command.parent_provider_checkpoint_id !== this.providerCheckpointId
      && !(command.operation === "send" && command.runtime_mode === "resume" && this.input.relay.bindInput))
      throw new Error("Persistent command changed checkpoint; retire before branching.");
    // A stale serialized send can only enter this writer's queue when the
    // server verifies its exact live reservation and branch at bindInput().
    // No retry/edit/wake/foreign session receives this exception.
    if (this.initialCommand && !this.selectionMatches(command) && !this.canSwitchSelection(command)) throw new Error("Execution selection change cannot be applied to the live session.");
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const slot: Slot = { ...input, resultReady: false, finished, finish, command, inputId: nativeInputId(command),
      phase: "executing", authorize: createNativeLiveMacExecutionAdmission({ listenerInstanceId: this.input.listenerInstanceId, command, relay: this.input.relay }) };
    // Reserve before the first await, including path resolution and SDK startup.
    this.active = slot;
    let onCommandStarted: ((frame: { inputId: string; source: string }) => void) | null = null;
    let removeCommandStartedListener: (() => void) | null = null;
    let coveredBackgroundOutstanding = false;
    const hadLiveWriter = this.binding !== null;
    let sdkSubmissionAttempted = false;
    let terminalSubmissionStarted = false;
    try {
      if (this.binding && command.expected_working_directory !== null) {
        const cwd = await resolveNativeLiveMacWorkingDirectory(command.expected_working_directory);
        this.assertSlot(slot);
        if (cwd !== this.binding.workingDirectory) throw new Error("Persistent command changed working directory.");
      }
      const startLease = async () => {
        if (!this.input.relay.renewExecutionLease) return;
        slot.lease = new NativeLiveMacExecutionLease({
          // A lost renewal response is not a revocation of an already granted
          // 60s lease. Retry only within that conservative deadline; explicit
          // denial and initial uncertainty still close the writer immediately.
          transientRetry: { validForMs: 60_000, retryMs: 5_000 },
          renew: async () => {
            try { return await this.input.relay.renewExecutionLease!({ listenerInstanceId: this.input.listenerInstanceId, command: slot.effectiveCommand ?? command }); }
            catch (error) {
              if (isUncertainRelayOutcome(error)) throw error;
              // Authentication, protocol and other non-transport failures do
              // not receive the retry window of an uncertain network response.
              return false;
            }
          },
          onRevoked: async () => { if (this.active === slot && slot.phase === "executing") await this.close("EXECUTION_LEASE_REVOKED"); },
        });
        await slot.lease.start(); this.assertSlot(slot);
      };
      // Reopening can use up most of the server's 60s reservation on a busy
      // Mac, so renew it from before the process starts, not once it is open.
      const reopening = !this.binding && command.runtime_mode === "resume";
      if (reopening) await startLease();
      if (!this.binding) await this.open(slot);
      this.assertSlot(slot);
      if (!this.selectionMatches(command)) {
        await this.binding!.session.applyExecutionSelection!(command.execution_selection);
        this.assertSlot(slot);
        this.selection = command.execution_selection ?? null;
      }
      if (!reopening) await startLease();
      // Queued is an advisory reservation. Only the CLI's exact native start
      // UUID may bind the eventual canonical parent and continuation cursor.
      const bindInput = command.operation === "send" && command.runtime_mode === "resume"
        ? this.input.relay.bindInput?.bind(this.input.relay) : undefined;
      if (bindInput) {
        const queued = await bindInput({ listenerInstanceId: this.input.listenerInstanceId,
          command, phase: "queued", commandUuid: slot.inputId });
        if (!queued || queued.userMessageId !== slot.inputId
          || queued.parentProviderCheckpointId !== command.parent_provider_checkpoint_id)
          throw new Error("Native foreground queued input binding rejected.");
      }
      onCommandStarted = frame => {
        if (!bindInput || this.active !== slot || frame.inputId !== slot.inputId
          || frame.source !== "foreground" || slot.nativeStarted) return;
        slot.nativeStarted = true;
        // A native-start frame can race the preceding background HTTP ACK.
        // Never bind to a canonical head before its earlier receipt settles.
        // Capture only preceding acknowledgements, not this foreground's
        // future finalization (which would deadlock waiting on this binding).
        const precedingAcknowledgements = this.acknowledgement;
        const bindStarted = () => precedingAcknowledgements.then(() => {
          this.assertSlot(slot);
          if (this.suspended) throw new Error("Native binding was fenced during background recovery.");
          return bindInput({ listenerInstanceId: this.input.listenerInstanceId,
            command, phase: "started", commandUuid: frame.inputId });
        }).then(bound => {
          if (!bound || bound.userMessageId !== slot.inputId
            || bound.parentProviderCheckpointId !== this.providerCheckpointId)
            throw new Error("Native foreground started input cannot prove latest checkpoint.");
          // The server may have appended an earlier native background result
          // between queued and started. All subsequent lease/tool checks must
          // authorize the newly proven binding, never the original cursor.
          slot.effectiveCommand = { ...command, parent_provider_checkpoint_id: bound.parentProviderCheckpointId };
          slot.authorize = createNativeLiveMacExecutionAdmission({
            listenerInstanceId: this.input.listenerInstanceId,
            command: slot.effectiveCommand, relay: this.input.relay,
          });
        });
        slot.startedBinding = bindStarted();
        slot.startedBinding.catch(() => {}); // The terminal path awaits the exact result.
        // The server returns an existing started binding unchanged, so a lost
        // response can be asked again instead of discarding a finished reply.
        slot.retryStartedBinding = bindStarted;
      };
      if (bindInput) {
        const events = this.binding!.session.events;
        events.on("command-started", onCommandStarted);
        removeCommandStartedListener = () => events.off("command-started", onCommandStarted!);
      }
      // Once we hand an input to the SDK, its execution outcome can be
      // uncertain. Before this point, a rejected Wake has not changed the
      // provider's state and must not tear down an already running writer.
      sdkSubmissionAttempted = true;
      const resultPromise = this.binding!.session.submit(input.prompt ?? command.prompt, { id: slot.inputId, source: command.operation === "wake" ? "task-notification" : "human",
        ...(input.images?.length ? { images: input.images } : {}), ...this.output(slot) });
      let controls: Promise<void> | null = null;
      if (input.controlPump) {
        slot.controlAbort = new AbortController();
        const session = this.binding!.session;
        const control = async <T>(call: () => Promise<T>, allowClosed = false): Promise<T> => {
          this.assertSlot(slot); if (this.suspended) throw new Error("Persistent session is draining.");
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const receipt = await Promise.race([call(), new Promise<never>((_, reject) => {
              timer = setTimeout(() => { void this.close("CONTROL_RECEIPT_TIMEOUT").catch(() => {}); reject(new Error("Control receipt deadline expired; provider outcome unknown.")); }, 2_000);
            })]);
            if (allowClosed && receipt && typeof receipt === "object" && "session_closed" in receipt && receipt.session_closed === true && this.active === slot && !this.suspended) return receipt;
            this.assertSlot(slot); if (this.suspended) throw new Error("Persistent session is draining."); return receipt;
          } finally { clearTimeout(timer); }
        };
        const controller: NativeLiveMacActiveTurnController = {
          sendUserMessage: (text, options) => control(() => session.sendUserMessage(text, options)),
          interrupt: async () => { const receipt = await control(() => session.interruptTurn(), true); if (!receipt) throw new Error("No active input can be interrupted."); return receipt; },
        };
        controls = Promise.resolve().then(() => input.controlPump!(controller, { signal: slot.controlAbort!.signal }));
        controls.catch(() => {});
      }
      let result: NativeLiveMacSessionResult;
      try { result = await resultPromise; }
      finally { slot.controlAbort?.abort(); await controls?.catch(() => {}); }
      this.assertSlot(slot);
      if (result.inputId !== slot.inputId || result.providerSessionId !== this.binding!.session.sessionId) throw new Error("Persistent result changed input/session identity.");
      if (bindInput) {
        if (!slot.nativeStarted || !slot.startedBinding) throw new Error("Native foreground input started receipt is missing.");
        await this.settleStartedBinding(slot);
      }
      slot.phase = "acknowledging"; // Revoke execution before awaiting the sink.
      slot.lease?.stop();
      await this.acknowledge(async () => {
        this.assertSlot(slot, "acknowledging");
        const providerCheckpointId = await this.binding!.session.verifyCheckpoint({ events: result.events, parentCheckpointId: this.providerCheckpointId });
        this.assertSlot(slot, "acknowledging");
        // The local SDK has proved that F descends the latest native
        // producer checkpoint. Journal the covering frontier *before* F is
        // submitted: a crash must not publish F without preserving B=>F proof.
        if (command.operation === "send") {
          const covered = await this.input.onForegroundCoverage?.(command.conversation_id, this.generationId!, providerCheckpointId);
          coveredBackgroundOutstanding = (covered ?? 0) > 0;
          this.assertSlot(slot, "acknowledging");
        }
        terminalSubmissionStarted = true;
        const outcome = await slot.onResult({ command, result, providerCheckpointId });
        this.assertSlot(slot, "acknowledging");
        const continuationOnly = outcome.status !== "rejected" && outcome.continuationOnly === true;
        if (continuationOnly && command.operation !== "wake") throw new Error("Only a quiet wake can acknowledge continuation without a visible source.");
        this.applyAcknowledgement(outcome, "turn", providerCheckpointId);
        if (!continuationOnly) {
          this.backgroundSource = Object.freeze({ prepareId: command.prepare_id, requestId: command.request_id });
          this.backgroundOutputEnabled = command.output_attachments_enabled !== false && command.protocol_version === 4;
        }
        if (command.operation === "send" && outcome.status !== "rejected") {
          // F is now a canonical head, so buffered autonomous B can be
          // published as the next real message using F's covering checkpoint.
          await this.input.onForegroundPublished?.(command.conversation_id, this.generationId!);
          coveredBackgroundOutstanding = false;
          this.assertSlot(slot, "acknowledging");
        }
      });
      this.assertSlot(slot, "acknowledging");
      return result;
    } catch (error) {
      // Salvage only before any terminal submission, after physically closing
      // this exact writer. Server finalization still owns all branch/owner fences.
      // Never reinterpret a real SDK failure/interruption, handoff or replacement.
      const code = (error as {runtimeCode?: string})?.runtimeCode;
      if (!terminalSubmissionStarted && sdkSubmissionAttempted && this.binding
        && !["INTERRUPTED", "CLAUDE_PROCESS_FAILED", "CLAUDE_LOGIN_REQUIRED"].includes(code ?? "")
        && (!this.closeReason || ["CONTROL_RECEIPT_TIMEOUT", "EXECUTION_LEASE_REVOKED", "SESSION_LEASE_REVOKED", "TURN_FAILED"].includes(this.closeReason))
        && !this.recoveryFenced && !this.suspended && !this.input.hasUnpublishedDeferred?.(command.conversation_id, this.generationId!)) {
        const session = this.binding.session;
        let recovered: Awaited<ReturnType<NonNullable<typeof session.recoverCompletedTurn>>> = null;
        try {
          await this.close("TURN_FAILED");
          if (!(command.operation === "send" && command.runtime_mode === "resume" && this.input.relay.bindInput) || (slot.nativeStarted && slot.startedBinding)) {
            await slot.startedBinding;
            recovered = await session.recoverCompletedTurn?.({inputId:slot.inputId,parentCheckpointId:this.providerCheckpointId}) ?? null;
          }
        } catch { /* Unverified close/ancestry keeps the original failure. */ }
        const canRecover = () => !this.suspended && !this.recoveryFenced && this.active === slot
          && !this.input.hasUnpublishedDeferred?.(command.conversation_id, this.generationId!);
        if (recovered && canRecover() && recovered.result.inputId === slot.inputId && recovered.result.providerSessionId === session.sessionId) {
          slot.phase = "acknowledging";
          await this.acknowledge(async () => {
            if (!canRecover()) throw error;
            terminalSubmissionStarted = true;
            const outcome = await slot.onResult({command,result:recovered!.result,providerCheckpointId:recovered!.providerCheckpointId});
            this.applyAcknowledgement(outcome,"turn",recovered!.providerCheckpointId);
          });
          return recovered.result;
        }
      }
      // F may have failed after B\'s covering evidence was fsynced, or B\'s
      // post-F publication may have failed. Fence synchronously BEFORE another
      // foreground send can be dispatched against a potentially stale head.
      let mustFence = coveredBackgroundOutstanding;
      if (command.operation === "send" && this.generationId && this.input.hasUnpublishedDeferred) {
        try { mustFence = this.input.hasUnpublishedDeferred(command.conversation_id, this.generationId) || mustFence; }
        catch { mustFence = true; } // Corrupt outbox is unsafe to ignore.
      }
      if (command.operation === "send" && mustFence)
        this.input.onForegroundUnpublished?.(command.conversation_id);
      // Provider work or a durable commit may already have happened. Never
      // replay, open a replacement query, or let a later turn consume this slot.
      const safeUnstartedWake = command.operation === "wake" && hadLiveWriter
        && !sdkSubmissionAttempted && !this.suspended && !this.retired
        && this.binding !== null
        && this.input.registry.get(this.binding.conversationId, this.binding.generationId) === this.binding;
      // A Wake rejected before entering the SDK must not kill existing Cron.
      // Once submitted, maintain the existing fail-closed checkpoint policy:
      // an uncertain native output cannot be replayed on the old writer.
      if (safeUnstartedWake) {
        input.onSafeUnstartedWakeFailure?.();
      } else {
        try { await this.close("TURN_FAILED"); } catch { /* Retain failed-close registry owner. */ }
      }
      throw error;
    } finally {
      removeCommandStartedListener?.();
      slot.controlAbort?.abort(); slot.lease?.stop();
      if (this.active === slot) this.active = null;
      this.publishCurrentTaskState();
      slot.finish();
    }
  }

  /** Whether this command can continue this writer: same session and committed checkpoint. */
  matches(rawCommand: NativeLiveRuntimeCommand): boolean {
    if (this.retired || this.suspended || this.active) return false;
    let command: NativeLiveRuntimeCommand;
    try { command = parseNativeLiveRuntimeCommand(rawCommand); } catch { return false; }
    if (!this.binding) return this.initialCommand === null;
    if (this.input.registry.get(this.binding.conversationId, this.binding.generationId) !== this.binding) return false;
    return command.conversation_id === this.binding.conversationId && command.runtime_mode === "resume"
      && command.parent_provider_session_id === this.binding.session.sessionId
      && (command.parent_provider_checkpoint_id === this.providerCheckpointId
        || (command.operation === "send" && this.input.relay.bindInput !== undefined))
      && (this.selectionMatches(command) || this.canSwitchSelection(command));
  }
  // A Wake's selection (the owner's last choice) only opens a writer after a
  // daemon restart; it never gates or switches a writer already running.
  private selectionMatches(command: NativeLiveRuntimeCommand): boolean {
    return command.operation === "wake"
      || isDeepStrictEqual(command.execution_selection ?? null, this.selection);
  }
  // Desktop's /model and /effort: a live writer switches in place, keeping its
  // native tasks. A Wake never switches; thinking has no live switch.
  private canSwitchSelection(command: NativeLiveRuntimeCommand): boolean {
    return command.operation !== "wake" && typeof this.binding?.session.applyExecutionSelection === "function"
      && command.execution_selection != null && this.selection != null
      && command.execution_selection.thinking === this.selection.thinking;
  }
  get isRetired(): boolean { return this.retired; }
  hasActiveTurn(): boolean { return this.active !== null; }
  get providerSessionId(): string | null { return this.binding?.session.sessionId ?? null; }
  async settle(): Promise<void> { await this.acknowledgement; }
  suspend(): void { this.suspended = true; this.active?.controlAbort?.abort(); this.abortBackgroundOutputs(); }
  get workingDirectory(): string | null { return this.binding?.workingDirectory ?? null; }

  async close(reason: NativeLiveMacSessionCloseReason = "EXPLICIT_CLOSE"): Promise<void> {
    if (!["CONTROL_RECEIPT_TIMEOUT", "EXECUTION_LEASE_REVOKED", "SESSION_LEASE_REVOKED", "TURN_FAILED"].includes(reason)) this.recoveryFenced = true;
    this.closeReason ??= reason;
    this.retired = true; // Fence all callbacks synchronously before closing.
    this.taskStates?.close();
    this.abortBackgroundOutputs();
    this.active?.lease?.stop();
    this.active?.controlAbort?.abort();
    if (this.closing) return this.closing;
    const conversationId = this.initialCommand?.conversation_id;
    if (!conversationId || !this.generationId) return;
    const closing = this.input.registry.close(conversationId, this.generationId, reason);
    this.closing = closing;
    try { await closing; }
    finally { if (this.closing === closing) this.closing = null; }
  }

  private publishCurrentTaskState(): void {
    if (this.retired || this.suspended || this.active || !this.binding || !this.backgroundSource
      || !this.binding.session.sessionId || !this.binding.session.listTasks) return;
    try {
      this.taskStates?.observe({prepareId:this.backgroundSource.prepareId,providerSessionId:this.binding.session.sessionId,
        generationId:this.binding.generationId},this.binding.session.listTasks());
    } catch { /* Advisory task metadata must not fail a generated reply. */ }
  }

  private assertLive(): void {
    if (this.retired || (this.binding && this.input.registry.get(this.binding.conversationId, this.binding.generationId) !== this.binding)) throw new Error("Persistent router generation is retired or closed.");
  }
  /** Await the started binding, asking once more when its outcome is unknown.
   * A refusal is final. Concurrent callers share the one retry. */
  private async settleStartedBinding(slot: Slot): Promise<void> {
    try { await slot.startedBinding; }
    catch (error) {
      const retry = slot.retryStartedBinding;
      if (retry && isUncertainRelayOutcome(error)) {
        slot.retryStartedBinding = undefined;
        slot.startedBinding = retry();
      }
      await slot.startedBinding;
    }
  }
  private assertSlot(slot: Slot, phase: Slot["phase"] = "executing"): void {
    this.assertLive();
    if (this.active !== slot || slot.phase !== phase) throw new Error("Persistent reservation is no longer active.");
  }
  private async authorize(context: Parameters<NativeLiveMacPersistentSessionOptions["authorize"]>[0]): Promise<boolean> {
    // Native timers may arrive as soon as the SDK finishes, before our durable
    // result receipt. Join that exact commit; never borrow a later reservation.
    const preceding = this.active;
    if (context.phase === "scheduled" && preceding?.resultReady) {
      await preceding.finished;
      if (this.active !== null) return false;
    }
    const slot = this.active;
    // Autonomous scheduled/tool IDs come only from the SDK guard's exact currently
    // selected autonomous command. A queued foreground is not its execution
    // owner; retain its reservation and use the previous durable task source.
    const queuedBehindNative = (context.phase === "scheduled" || context.phase === "tool") && context.inputId !== null
      && slot?.command.operation === "send" && slot.phase === "executing" && !slot.nativeStarted
      && context.inputId !== slot.inputId;
    if ((!slot || queuedBehindNative) && !this.suspended
      && (context.phase === "tool" || context.phase === "scheduled")
      && (context.inputId === null || context.inputId !== slot?.inputId)
      && this.binding?.session.sessionId && this.backgroundSource && this.input.relay.checkTaskAdmission) {
      const source=this.backgroundSource, binding=this.binding, checkpoint=this.providerCheckpointId;
      try {
        this.assertLive();
        const admitted=await this.input.relay.checkTaskAdmission({listenerInstanceId:this.input.listenerInstanceId,prepareId:source.prepareId,providerSessionId:binding.session.sessionId!});
        this.assertLive();
        return admitted && !this.suspended && this.active === slot
          && (!slot || (queuedBehindNative && !slot.nativeStarted && slot.phase === "executing"))
          && this.binding === binding && this.backgroundSource === source && this.providerCheckpointId === checkpoint;
      } catch {return false;}
    }
    if (this.suspended || !slot || slot.phase !== "executing" || context.inputId !== slot.inputId) return false;
    if (slot.command.operation === "send" && slot.command.runtime_mode === "resume"
      && this.input.relay.bindInput
      && (context.phase !== "input" || slot.nativeStarted)) {
      if (!slot.nativeStarted || !slot.startedBinding) return false;
      try { await this.settleStartedBinding(slot); } catch { return false; }
    }
    try {
      this.assertSlot(slot);
      // Before command_lifecycle.started, the foreground was queued against
      // the previous canonical checkpoint. A native autonomous result can have
      // advanced the verified session checkpoint while it was queued. The
      // queued server binding (and fresh admission check below) is the fence;
      // rejecting that old cursor here would prevent native start and make
      // the authoritative rebind callback unreachable.
      if (context.phase === "input" && this.binding
        && (slot.effectiveCommand ?? slot.command).parent_provider_checkpoint_id !== this.providerCheckpointId
        && !(slot.command.operation === "send" && slot.command.runtime_mode === "resume"
          && this.input.relay.bindInput && !slot.nativeStarted)) return false;
      const checkpoint = this.providerCheckpointId;
      const admitted = await slot.authorize(context);
      this.assertSlot(slot);
      if (this.suspended || checkpoint !== this.providerCheckpointId) return false;
      return admitted;
    } catch { return false; }
  }
  private handler(kind: "permissionHandler" | "questionHandler"): NonNullable<TurnInput[typeof kind]> {
    return async (request, context) => {
      const denied = kind === "questionHandler"
        ? { decision: "cancel", message: "No live turn question handler is available." }
        : { decision: "deny", message: "No live turn permission handler is available.", interrupt: true };
      const slot = this.active;
      if (this.suspended || !slot || !slot[kind]) return denied;
      try {
        this.assertSlot(slot);
        const response = await slot[kind]!(request, context);
        this.assertSlot(slot);
        return this.suspended ? denied : response;
      } catch { return denied; }
    };
  }

  // Output callbacks act only while their own reservation is still executing.
  // The runtime protocol omits output_attachments_enabled when enabled by default;
  // only an explicit false disables it (matching persistent-executor and relay).
  private output(slot: Slot): NativeLiveMacPersistentTurnOutput {
    const guard = <A extends unknown[], R>(handler: ((...args: A) => R) | undefined) => handler && ((...args: A): R => {
      this.assertSlot(slot);
      if (this.suspended) throw new Error("Persistent output is fenced for handoff.");
      return handler(...args);
    });
    return {
      ...(slot.onNormalizedEvent ? { onNormalizedEvent: guard(slot.onNormalizedEvent) } : {}),
      ...(slot.command.output_attachments_enabled !== false && slot.toolImageHandler ? { toolImageHandler: guard(slot.toolImageHandler) } : {}),
      ...(slot.command.output_attachments_enabled !== false && slot.sendFileHandler ? { sendFileHandler: guard(slot.sendFileHandler) } : {}),
    };
  }

  private applyAcknowledgement(outcome: NativeLiveMacPersistentAcknowledgement, kind: string, verified: string): void {
    if (!outcome || (outcome.status !== "applied" && outcome.status !== "idempotent" && !(kind === "background" && outcome.status === "queued")))
      throw new Error(`Persistent ${kind} finalization was rejected.`);
    if (typeof outcome.providerCheckpointId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(outcome.providerCheckpointId)
      || outcome.providerCheckpointId === "00000000-0000-0000-0000-000000000000") throw new Error("Persistent acknowledgement requires its committed provider checkpoint.");
    if (outcome.providerCheckpointId !== verified) throw new Error(`Persistent ${kind} acknowledgement named a different checkpoint than the verified one.`);
    this.providerCheckpointId = outcome.providerCheckpointId;
  }

  private acknowledge<T>(sink: () => Promise<T>): Promise<T> {
    const outcome = this.acknowledgement.then(sink);
    this.acknowledgement = outcome.then(() => {}, () => {});
    return outcome;
  }

  private abortBackgroundOutputs(): void {
    for (const output of this.backgroundOutputs.values()) output.collector.abort();
    this.backgroundOutputs.clear();
  }
  private createBackgroundOutput(input: {segmentId:string;commandUuid:string}): NativeLiveMacOutputAttachmentCollector {
    this.assertLive();
    const binding = this.binding, source = this.backgroundSource;
    if (this.suspended || !binding || !source || !binding.session.sessionId || this.backgroundOutputs.has(input.segmentId))
      throw new Error("No exact autonomous attachment owner is available.");
    const sessionId = binding.session.sessionId;
    const assertOwner = () => {
      this.assertLive();
      if (this.suspended || this.binding !== binding || this.backgroundSource !== source
        || binding.session.sessionId !== sessionId || this.generationId !== binding.generationId)
        throw new Error("Autonomous attachment owner changed.");
    };
    const collector = createNativeLiveMacOutputAttachmentCollector({
      sender: this.backgroundOutputEnabled ? this.input.outputAttachmentSender ?? null : null,
      workingDirectory: () => binding.workingDirectory,
      authorize: async () => {
        assertOwner();
        const admitted = await this.input.relay.checkTaskAdmission?.({
          listenerInstanceId:this.input.listenerInstanceId,prepareId:source.prepareId,providerSessionId:sessionId,
        });
        assertOwner();
        if (admitted !== true) throw new Error("Autonomous attachment admission denied.");
      },
    });
    this.backgroundOutputs.set(input.segmentId,{commandUuid:input.commandUuid,collector,source,binding});
    return collector;
  }

  private async open(slot: Slot): Promise<void> {
    const command = slot.command;
    if (this.input.registry.getGenerationId(command.conversation_id)) throw new Error("Conversation already owns a persistent writer.");
    this.initialCommand = command;
    this.selection = command.execution_selection ?? null;
    this.providerCheckpointId = command.parent_provider_checkpoint_id ?? null;
    const taskControlsAvailable = await this.input.taskControlsAvailable?.() === true;
    this.assertSlot(slot);
    let closePrepareId: string | null | undefined;
    const options: NativeLiveMacPersistentSessionOptions = {
      onCloseDiagnostic: frame => {
        // The host snapshots input/result state before clearing it. This local
        // correlation stays metadata-only and never enters normalized output.
        if (closePrepareId === undefined) closePrepareId = this.active?.command.prepare_id ?? null;
        try { void Promise.resolve(this.input.onSessionClose?.({ ...frame, conversationId: command.conversation_id,
          generationId: this.generationId ?? this.input.registry.getGenerationId(command.conversation_id) ?? undefined,
          prepareId: closePrepareId })).catch(() => {}); } catch { /* Nonfatal observer. */ }
      },
      execution: command.execution_selection,
      perTaskStopAffordance: taskControlsAvailable,
      authorize: context => this.authorize(context),
      ...(this.input.outputAttachmentSender ? {createBackgroundOutput: input => this.createBackgroundOutput(input)} : {}),
      permissionHandler: this.handler("permissionHandler"),
      questionHandler: this.handler("questionHandler"),
      onBackgroundResult: async frame => {
        const captured = frame.segmentId ? this.backgroundOutputs.get(frame.segmentId) : undefined;
        if (frame.segmentId && (!captured || captured.commandUuid !== frame.commandUuid))
          throw new Error("Autonomous attachment segment identity changed.");
        const assertCaptured = () => {
          if (captured && (this.binding !== captured.binding || this.backgroundSource !== captured.source))
            throw new Error("Autonomous attachment source changed before publication.");
        };
        assertCaptured();
        this.assertLive();
        const foreground = this.active;
        // The SDK may emit an autonomous B result immediately after its
        // command_lifecycle.started frame for F, before the asynchronous
        // started-binding HTTP roundtrip has completed. B must not prepare
        // against a server row that is still marked queued.
        const startedBeforeReceipt = foreground?.command.operation === "send" && foreground.nativeStarted === true;
        if (startedBeforeReceipt) {
          if (!foreground.startedBinding) throw new Error("Native foreground start binding was not recorded.");
          await this.settleStartedBinding(foreground);
          this.assertLive();
        }
        if (foreground?.resultReady) { await foreground.finished; this.assertLive(); }
        if (!this.generationId) throw new Error("Persistent background generation is unavailable.");
        await this.acknowledge(async () => {
          this.assertLive();
          const failed = frame.result.is_error === true || (typeof frame.result.subtype === "string" && frame.result.subtype.startsWith("error_"));
          // A failed native turn may have no assistant checkpoint at all. Its
          // failure evidence must still reach the durable sink; it cannot move
          // the continuation cursor or become a successful partial reply.
          const providerCheckpointId = failed ? undefined
            : await this.binding!.session.verifyCheckpoint({ events: frame.events, parentCheckpointId: this.providerCheckpointId });
          this.assertLive();
          // F can finish while the autonomous callback waits for its
          // started-binding ACK or completed turn. A B delivered AFTER F has
          // been acknowledged is a normal post-F successor, not an in-flight
          // deferred segment still owned by the now-retired foreground slot.
          const stillWithinForeground = foreground !== null && this.active === foreground;
          assertCaptured();
          const owner: NativeLiveMacPersistentBackgroundOwner = Object.freeze({ conversationId: command.conversation_id,
            generationId: this.generationId!, source: this.backgroundSource, providerSessionId: this.binding!.session.sessionId!,
            ...(stillWithinForeground && foreground.command.operation === "send" && !startedBeforeReceipt
              ? { executionStart: true } : {}),
            ...(stillWithinForeground && foreground.command.operation === "send"
              ? { deferred: true } : {}),
            parentProviderCheckpointId: this.providerCheckpointId, workingDirectory: this.binding!.workingDirectory });
          const outcome = await this.input.onBackgroundResult(owner, { ...frame, providerCheckpointId });
          if (frame.segmentId) this.backgroundOutputs.delete(frame.segmentId);
          this.assertLive();
          if (failed) throw new Error("Autonomous SDK execution failed; native progress requires verified recovery.");
          this.applyAcknowledgement(outcome, "background", providerCheckpointId!);
        });
        this.assertLive();
      },
    };
    const input = { conversationId: command.conversation_id, expectedWorkingDirectory: command.expected_working_directory, options };
    const opening = command.runtime_mode === "new"
      ? this.input.registry.openNew(input)
      : this.input.registry.openExisting({ ...input, restore: {
          sessionId: command.parent_provider_session_id!, checkpointId: command.parent_provider_checkpoint_id!,
          inputId: slot.inputId, source: command.operation === "wake" ? "task-notification" : "human",
          ...(command.operation === "edit" || command.operation === "retry" ? { rewind: true, timeoutMs: REWIND_STARTUP_TIMEOUT_MS } : {}),
        } });
    this.generationId = this.input.registry.getGenerationId(command.conversation_id);
    this.binding = await opening;
    this.binding.session.events.on("task-state", () => this.publishCurrentTaskState());
    this.binding.session.events.on("turn-result", (frame: { inputId: string }) => {
      if (!this.retired && this.active?.inputId === frame.inputId) this.active.resultReady = true;
    });
    this.assertSlot(slot);
  }
}

function freezeCommand(command: NativeLiveRuntimeCommand): NativeLiveRuntimeCommand {
  // Parser builds fresh nested values; freezing prevents a sink/caller from
  // retargeting callbacks while asynchronous finalization is pending.
  const freeze = (value: unknown): void => {
    if (value && typeof value === "object") { for (const item of Object.values(value)) freeze(item); Object.freeze(value); }
  };
  freeze(command);
  return command;
}
