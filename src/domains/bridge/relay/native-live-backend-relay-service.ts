import type { NativeLiveInputBindingRequest } from "./native-live-input-binding.js";
import { NativeLiveBackgroundResultError, type NativeLiveBackgroundPrepare, type NativeLiveBackgroundSubmit, type NativeLiveBackgroundPrepared, type NativeLiveBackgroundAck } from "../protocol/native-live-background-result.js";
import type { NativeLiveExecutionAdmission } from "../protocol/native-live-execution-admission.js";
import { nativeLiveRuntimeCommandFromPreparation, type NativeLiveBackendTurnCoordinator, type NativeLiveFinalizeResult } from "../turn/native-live-backend-turn-coordinator.js";
import type { NativeLiveDaemonLeaseState, NativeLiveDaemonRejectCode, NativeLiveDaemonReservation } from "../mac/native-live-mac-daemon-loop.js";
import { NATIVE_LIVE_RUNTIME_PROTOCOL_VERSION, type NativeLiveRuntimeExecutionResult, isNativeLiveRuntimeFailureCode } from "../protocol/native-live-runtime-protocol.js";
import { type RelayMutationOutcome, type NativeLiveBackendRelayPort, NativeLiveBackendRelayError } from "./native-live-backend-relay-contract.js";

function isAcceptedTerminalFinalize(
  result: NativeLiveFinalizeResult,
): boolean {
  if (result.ok) return true;
  return isNativeLiveRuntimeFailureCode(result.code)
    || result.code === "RUNTIME_PROTOCOL_ERROR";
}

export class NativeLiveBackendRelayService {
  constructor(
    private readonly repository: NativeLiveBackendRelayPort,
    private readonly coordinator: Pick<
      NativeLiveBackendTurnCoordinator,
      "finalize"
    >,
    private readonly workWake?: {
      notify(input:
        | {
            userId: string;
            kind: "foreground";
          }
        | {
            userId: string;
            kind: "turn_terminal";
            prepareId: string;
          }
      ): Promise<void>;
    },
    private readonly runtimeProtocolVersion: 4 = 4,
    private readonly outputAttachmentsEnabled = true,
  ) {}

  async enqueuePreparation(input: {
    userId: string;
    prepareId: string;
  }): Promise<void> {
    const outcome = await this.repository.enqueuePreparation(input);
    this.requireMutation(outcome);
    await this.bestEffortWake(input.userId, "foreground");
  }

  async renewLease(input: {
    userId: string;
    listenerInstanceId: string;
    dispatchTarget: "claude_code";
  }): Promise<NativeLiveDaemonLeaseState> {
    const state = await this.repository.renewLease({
      userId: input.userId,
      listenerInstanceId: input.listenerInstanceId,
    });
    if (state === "busy") {
      return "busy";
    }
    return state;
  }

  async reserveNext(input: {
    userId: string;
    listenerInstanceId: string;
    persistentSessions?: boolean;
    resultOutboxIdle?: boolean;
    dispatchTarget: "claude_code";
  }): Promise<NativeLiveDaemonReservation | null> {
    const preparation = await this.repository.reserveNext({
      userId: input.userId,
      listenerInstanceId: input.listenerInstanceId,
      ...(input.persistentSessions === true ? { persistentSessions: true } : {}),
      ...(input.resultOutboxIdle === true ? { resultOutboxIdle: true } : {}),
    });
    if (!preparation) return null;
    // A persisted checkpoint field marks a modern preparation, including a new
    // turn with a null parent. Preserve its checkpoint-aware command on reserve.
    return {
      reservationId: preparation.prepareId,
      command: nativeLiveRuntimeCommandFromPreparation(
        preparation,
        preparation.parentProviderCheckpointId !== undefined
          || preparation.runtimeMode === "resume"
          ? NATIVE_LIVE_RUNTIME_PROTOCOL_VERSION
          : this.runtimeProtocolVersion,
        this.outputAttachmentsEnabled,
      ),
    };
  }

  bindInput(input: NativeLiveInputBindingRequest & { userId: string }) { return this.repository.bindInput?.(input) ?? Promise.resolve(null); }

  prepareBackgroundResult(input: NativeLiveBackgroundPrepare & { userId: string }): Promise<NativeLiveBackgroundPrepared> {
    if (!this.repository.prepareBackgroundResult) throw new NativeLiveBackgroundResultError("BACKGROUND_UNAVAILABLE");
    return this.repository.prepareBackgroundResult(input);
  }
  async submitBackgroundResult(input: NativeLiveBackgroundSubmit & { userId: string }): Promise<NativeLiveBackgroundAck> {
    if (!this.repository.submitBackgroundResult) throw new NativeLiveBackgroundResultError("BACKGROUND_UNAVAILABLE");
    const receipt = await this.repository.submitBackgroundResult(input);
    if (receipt.outcome === "committed" && !receipt.duplicate) {
      // The existing iOS screen long-polls the canonical conversation head.
      // The database write is already authoritative; waking that observer is
      // advisory and must never turn a committed message into a failed
      // delivery if notification is temporarily unavailable.
      await this.bestEffortTurnTerminalWake(input.userId, input.sourcePrepareId);
    }
    return receipt;
  }

  async renewSessionLease(input: {userId:string;listenerInstanceId:string}): Promise<boolean> {
    return await this.repository.renewSessionLease?.(input) === true;
  }

  async renewExecutionLease(input: NativeLiveExecutionAdmission & { userId: string }): Promise<boolean> {
    return await this.repository.renewExecutionLease?.(input) === true;
  }

  async checkExecutionAdmission(input: NativeLiveExecutionAdmission & { userId: string }): Promise<boolean> {
    // An older repository cannot authorize execution via late-result ownership.
    return await this.repository.checkExecutionAdmission?.(input) === true;
  }

  async markExecutionStarted(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<void> {
    const outcome = await this.repository.markExecutionStarted(input);
    this.requireMutation(outcome);
  }

  async submitResult(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
    result: NativeLiveRuntimeExecutionResult;
  }): Promise<NativeLiveFinalizeResult> {
    if (input.result.prepare_id !== input.reservationId) {
      throw new NativeLiveBackendRelayError(
        "RESERVATION_CONFLICT",
        "Native live result reservation identity does not match.",
      );
    }
    const owned = await this.repository.ownsSubmitReservation(input);
    if (!owned) {
      const discarded =
        await this.repository.isDiscardedWakeReservation?.({
          userId: input.userId,
          reservationId: input.reservationId,
        }) ?? false;
      if (discarded) {
        return {
          ok: true,
          outcome: "wake_discarded",
          requestId: input.result.request_id,
          operation: "wake",
          conversationId: input.result.conversation_id,
          providerSessionId:
            input.result.status === "success"
              ? input.result.provider_session_id
              : null,
        };
      }
      throw new NativeLiveBackendRelayError(
        "RESERVATION_CONFLICT",
        "Native live result does not belong to the active reservation.",
      );
    }

    const finalized = await this.coordinator.finalize(
      input.userId,
      input.result,
    );
    if (
      !finalized.ok
      && finalized.code === "FINALIZE_CONFLICT"
    ) {
      const outcome = await this.repository.markFinalizeRejected({
        userId: input.userId,
        listenerInstanceId: input.listenerInstanceId,
        reservationId: input.reservationId,
        code: finalized.code,
      });
      this.requireMutation(outcome);
      await this.bestEffortTurnTerminalWake(
        input.userId,
        input.reservationId,
      );
      return finalized;
    }

    if (
      !finalized.ok
      && !isAcceptedTerminalFinalize(finalized)
    ) {
      throw new NativeLiveBackendRelayError(
        "FINALIZE_REJECTED",
        "Native live backend rejected the runtime result.",
        finalized.code,
      );
    }

    if (
      !finalized.ok
      || !(
        finalized.outcome === "wake_quiet"
        || finalized.outcome === "wake_stale"
        || finalized.outcome === "wake_failed"
        || finalized.outcome === "wake_discarded"
      )
    ) {
      const outcome = await this.repository.markCompleted(input);
      this.requireMutation(outcome);
    }
    await this.bestEffortTurnTerminalWake(
      input.userId,
      input.reservationId,
    );
    return finalized;
  }

  async markResultDeliveryUnknown(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<void> {
    const outcome = await this.repository.markDeliveryUnknown(input);
    this.requireMutation(outcome);
  }

  async rejectReservation(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
    code: NativeLiveDaemonRejectCode;
  }): Promise<void> {
    const outcome = await this.repository.rejectReservation(input);
    this.requireMutation(outcome);
    await this.bestEffortTurnTerminalWake(
      input.userId,
      input.reservationId,
    );
  }

  private async bestEffortWake(
    userId: string,
    kind: "foreground",
  ): Promise<void> {
    try {
      await this.workWake?.notify({ userId, kind });
    } catch {
      // Durable queue state is authoritative; wake delivery is advisory.
    }
  }

  private async bestEffortTurnTerminalWake(
    userId: string,
    prepareId: string,
  ): Promise<void> {
    try {
      await this.workWake?.notify({
        userId,
        kind: "turn_terminal",
        prepareId,
      });
    } catch {
      // Durable terminal turn state is authoritative.
    }
  }

  private requireMutation(outcome: RelayMutationOutcome): void {
    if (outcome === "applied" || outcome === "idempotent") return;
    throw new NativeLiveBackendRelayError(
      outcome === "not_found"
        ? "RESERVATION_CONFLICT"
        : "RESERVATION_CONFLICT",
      "Native live relay reservation is no longer valid.",
    );
  }
}
