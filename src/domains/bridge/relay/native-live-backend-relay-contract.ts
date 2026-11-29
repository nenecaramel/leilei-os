import type { NativeLiveInputBindingRequest, NativeLiveInputBinding } from "./native-live-input-binding.js";
import type { NativeLiveBackgroundPrepare, NativeLiveBackgroundSubmit, NativeLiveBackgroundPrepared, NativeLiveBackgroundAck } from "../protocol/native-live-background-result.js";
import type { NativeLiveExecutionAdmission } from "../protocol/native-live-execution-admission.js";
import type { NativeLiveFinalizeFailureCode, NativeLivePreparedTurn } from "../turn/native-live-backend-turn-coordinator.js";
import type { NativeLiveDaemonLeaseState, NativeLiveDaemonRejectCode } from "../mac/native-live-mac-daemon-loop.js";

export type RelayMutationOutcome =
  | "applied"
  | "idempotent"
  | "not_found"
  | "conflict";

export interface NativeLiveBackendRelayPort {
  bindInput?(input: NativeLiveInputBindingRequest & { userId: string }): Promise<NativeLiveInputBinding | null>;
  prepareBackgroundResult?(input: NativeLiveBackgroundPrepare & { userId: string }): Promise<NativeLiveBackgroundPrepared>;
  submitBackgroundResult?(input: NativeLiveBackgroundSubmit & { userId: string }): Promise<NativeLiveBackgroundAck>;
  checkExecutionAdmission?(input: NativeLiveExecutionAdmission & { userId: string }): Promise<boolean>;
  renewSessionLease?(input: {userId:string;listenerInstanceId:string}): Promise<boolean>;
  renewExecutionLease?(input: NativeLiveExecutionAdmission & { userId: string }): Promise<boolean>;
  enqueuePreparation(input: {
    userId: string;
    prepareId: string;
  }): Promise<RelayMutationOutcome>;
  renewLease(input: {
    userId: string;
    listenerInstanceId: string;
  }): Promise<NativeLiveDaemonLeaseState>;
  reserveNext(input: {
    userId: string;
    listenerInstanceId: string;
    persistentSessions?: boolean;
    resultOutboxIdle?: boolean;
  }): Promise<NativeLivePreparedTurn | null>;
  markExecutionStarted(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<RelayMutationOutcome>;
  ownsSubmitReservation(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<boolean>;
  isDiscardedWakeReservation?(input: {
    userId: string;
    reservationId: string;
  }): Promise<boolean>;
  markCompleted(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<RelayMutationOutcome>;
  markFinalizeRejected(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
    code: "FINALIZE_CONFLICT";
  }): Promise<RelayMutationOutcome>;
  markDeliveryUnknown(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<RelayMutationOutcome>;
  rejectReservation(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
    code: NativeLiveDaemonRejectCode;
  }): Promise<RelayMutationOutcome>;
}

export class NativeLiveBackendRelayError extends Error {
  constructor(
    readonly code:
      | "LISTENER_BUSY"
      | "LISTENER_NOT_ACTIVE"
      | "RESERVATION_CONFLICT"
      | "FINALIZE_REJECTED",
    message: string,
    readonly finalizeCode: NativeLiveFinalizeFailureCode | null = null,
  ) {
    super(message);
    this.name = "NativeLiveBackendRelayError";
  }
}
