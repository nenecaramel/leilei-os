import { bindNativeLiveInput, checkQueuedNativeLiveInput, type NativeLiveInputBindingRequest } from "./native-live-input-binding.js";
import { renewNativeLiveSessionLease, renewNativeLiveExecutionLease, NATIVE_LIVE_EXECUTION_LEASE_MS } from "./native-live-execution-lease.js";
import { prepareNativeLiveBackgroundResult, submitNativeLiveBackgroundResult } from "./native-live-background-result-repository.js";
import type { NativeLiveBackgroundPrepare, NativeLiveBackgroundSubmit, NativeLiveBackgroundPrepared, NativeLiveBackgroundAck } from "../protocol/native-live-background-result.js";
import { checkNativeLiveExecutionAdmission } from "./native-live-execution-admission.js";
import type { NativeLiveExecutionAdmission } from "../protocol/native-live-execution-admission.js";
import { and, eq, sql } from "drizzle-orm";
import type { createDatabase } from "../../../database/client.js";
import { nativeLiveRuntimeListenerLeases, nativeLiveTurnPreparations } from "../../../database/schema.js";
import type { NativeLivePreparedTurn } from "../turn/native-live-backend-turn-coordinator.js";
import type { NativeLiveDaemonLeaseState, NativeLiveDaemonRejectCode } from "../mac/native-live-mac-daemon-loop.js";
import { hasDiscardedWakeReceipt } from "../turn/turn-repository/discard-wake.js";
import { type RelayMutationOutcome, type NativeLiveBackendRelayPort, NativeLiveBackendRelayError } from "./native-live-backend-relay-contract.js";
import { type RelayPreparationRow, preparationSelection, mapPreparation } from "./native-live-backend-relay-rows.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const LISTENER_LEASE_MS = NATIVE_LIVE_EXECUTION_LEASE_MS;
const RESERVATION_LEASE_MS = NATIVE_LIVE_EXECUTION_LEASE_MS;
// Far beyond one lease: a live writer renews every 20s, and the owner's
// outbox replays a saved result before it reserves again.
const ORPHANED_DELIVERY_UNKNOWN_MS = 10 * 60_000;

export class DrizzleNativeLiveBackendRelayRepository
implements NativeLiveBackendRelayPort {
  constructor(private readonly db: Database) {}

  async enqueuePreparation(input: {
    userId: string;
    prepareId: string;
  }): Promise<RelayMutationOutcome> {
    const updated = await this.db
      .update(nativeLiveTurnPreparations)
      .set({
        dispatchStatus: "pending",
        dispatchErrorCode: null,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.prepareId),
          eq(nativeLiveTurnPreparations.status, "prepared"),
          eq(nativeLiveTurnPreparations.dispatchStatus, "staged"),
        ),
      )
      .returning({ id: nativeLiveTurnPreparations.id });

    if (updated.length === 1) return "applied";

    const [current] = await this.db
      .select({
        status: nativeLiveTurnPreparations.status,
        dispatchStatus: nativeLiveTurnPreparations.dispatchStatus,
      })
      .from(nativeLiveTurnPreparations)
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.prepareId),
        ),
      )
      .limit(1);

    if (!current) return "not_found";
    if (current.dispatchStatus !== "staged") {
      return "idempotent";
    }
    return "conflict";
  }

  async renewLease(input: {
    userId: string;
    listenerInstanceId: string;
  }): Promise<NativeLiveDaemonLeaseState> {
    return this.db.transaction(async (transaction) => {
      await transaction.execute(sql`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${input.userId + ":claude_code"}, 0)
        )
      `);

      const [existing] = await transaction
        .select({
          listenerInstanceId:
            nativeLiveRuntimeListenerLeases.listenerInstanceId,
          active: sql<boolean>`${nativeLiveRuntimeListenerLeases.leaseExpiresAt} > now()`,
        })
        .from(nativeLiveRuntimeListenerLeases)
        .where(
          and(
            eq(nativeLiveRuntimeListenerLeases.userId, input.userId),
            eq(
              nativeLiveRuntimeListenerLeases.dispatchTarget,
              "claude_code",
            ),
          ),
        )
        .for("update")
        .limit(1);

      if (
        existing?.active
        && existing.listenerInstanceId !== input.listenerInstanceId
      ) {
        return "busy";
      }

      const state: NativeLiveDaemonLeaseState =
        existing?.listenerInstanceId === input.listenerInstanceId
          ? "renewed"
          : "acquired";

      await transaction
        .insert(nativeLiveRuntimeListenerLeases)
        .values({
          userId: input.userId,
          dispatchTarget: "claude_code",
          listenerInstanceId: input.listenerInstanceId,
          leaseExpiresAt: sql`now() + ${LISTENER_LEASE_MS} * interval '1 millisecond'`,
          updatedAt: sql`now()`,
        })
        .onConflictDoUpdate({
          target: [
            nativeLiveRuntimeListenerLeases.userId,
            nativeLiveRuntimeListenerLeases.dispatchTarget,
          ],
          set: {
            listenerInstanceId: input.listenerInstanceId,
            leaseExpiresAt: sql`now() + ${LISTENER_LEASE_MS} * interval '1 millisecond'`,
            updatedAt: sql`now()`,
          },
        });

      return state;
    });
  }

  async reserveNext(input: {
    userId: string;
    listenerInstanceId: string;
    persistentSessions?: boolean;
    resultOutboxIdle?: boolean;
  }): Promise<NativeLivePreparedTurn | null> {
    return this.db.transaction(async (transaction) => {
      const lease = await transaction.execute<{ user_id: string }>(sql`
        UPDATE native_live_runtime_listener_leases
        SET lease_expires_at =
              now() + ${LISTENER_LEASE_MS} * interval '1 millisecond',
            updated_at = now()
        WHERE user_id = ${input.userId}::uuid
          AND dispatch_target = 'claude_code'
          AND listener_instance_id = ${input.listenerInstanceId}::uuid
          AND lease_expires_at > now()
        RETURNING user_id
      `);
      if (lease.length !== 1) {
        throw new NativeLiveBackendRelayError(
          "LISTENER_NOT_ACTIVE",
          "Native live relay listener lease is not active.",
        );
      }

      await transaction.execute(sql`
        UPDATE native_live_turn_preparations
        SET dispatch_status = 'delivery_unknown',
            delivery_unknown_at = COALESCE(delivery_unknown_at, now()),
            dispatch_error_code = 'RESERVATION_EXPIRED_AFTER_EXECUTION'
        WHERE user_id = ${input.userId}::uuid
          AND dispatch_status IN ('reserved', 'executing')
          AND reservation_expires_at <= now()
          AND execution_started_at IS NOT NULL
      `);

      // Only the owner's durable result outbox can still deliver a
      // delivery_unknown turn. Once that outbox is verifiably idle, nothing
      // will claim a long-orphaned turn; retire it as the turn wait would, or
      // it reads as a running foreground turn and holds every wake forever.
      if (input.resultOutboxIdle === true) {
        await transaction.execute(sql`
          UPDATE native_live_turn_preparations
          SET dispatch_status = 'rejected',
              reserved_by = NULL,
              reserved_at = NULL,
              reservation_expires_at = NULL,
              execution_started_at = NULL,
              dispatch_error_code = 'RESULT_DELIVERY_UNKNOWN',
              updated_at = now()
          WHERE user_id = ${input.userId}::uuid
            AND status = 'prepared'
            AND dispatch_status = 'delivery_unknown'
            AND reserved_by = ${input.listenerInstanceId}::uuid
            AND delivery_unknown_at <= now() - ${ORPHANED_DELIVERY_UNKNOWN_MS} * interval '1 millisecond'
        `);
      }

      await transaction.execute(sql`
        UPDATE native_live_turn_preparations
        SET dispatch_status = 'pending',
            reserved_by = NULL,
            reserved_at = NULL,
            reservation_expires_at = NULL,
            execution_started_at = NULL,
            dispatch_error_code = 'RESERVATION_EXPIRED_BEFORE_EXECUTION'
        WHERE user_id = ${input.userId}::uuid
          AND dispatch_status = 'reserved'
          AND reservation_expires_at <= now()
          AND execution_started_at IS NULL
      `);

      // Once execution starts, lease expiry cannot prove provider failure.
      // Preserve owner and recovery evidence for idempotent late result submission.

      await transaction.execute(sql`
        UPDATE native_live_turn_preparations AS older
        SET dispatch_status = 'rejected',
            reserved_by = NULL,
            reserved_at = NULL,
            reservation_expires_at = NULL,
            execution_started_at = NULL,
            dispatch_error_code = 'SUPERSEDED_BY_NEWER_TURN',
            updated_at = now()
        WHERE older.user_id = ${input.userId}::uuid
          AND older.status = 'prepared'
          AND older.dispatch_status = 'pending'
          AND EXISTS (
            SELECT 1
            FROM native_live_turn_preparations AS newer
            WHERE newer.user_id = older.user_id
              AND newer.conversation_id = older.conversation_id
              AND newer.status = 'prepared'
              AND newer.dispatch_status IN (
                'staged',
                'pending',
                'reserved',
                'executing',
                'delivery_unknown'
              )
              AND (
                newer.created_at > older.created_at
                OR (
                  newer.created_at = older.created_at
                  AND newer.id > older.id
                )
              )
          )
      `);

      // Foreground user intent always wins over a silence opportunity,
      // including a cross-conversation race between /fire and a new send.
      // A staged row that predates the assistant head which created this wake
      // is stranded historical work, not current foreground intent.
      await transaction.execute(sql`
        UPDATE native_live_turn_preparations AS wake
        SET dispatch_status = 'rejected',
            reserved_by = NULL,
            reserved_at = NULL,
            reservation_expires_at = NULL,
            execution_started_at = NULL,
            dispatch_error_code = 'SUPERSEDED_BY_NEWER_TURN',
            updated_at = now()
        WHERE wake.user_id = ${input.userId}::uuid
          AND wake.operation = 'wake'
          AND wake.status = 'prepared'
          AND wake.dispatch_status = 'pending'
          AND EXISTS (
            SELECT 1
            FROM native_live_turn_preparations AS foreground
            WHERE foreground.user_id = wake.user_id
              AND foreground.operation <> 'wake'
              AND foreground.status = 'prepared'
              AND (
                foreground.dispatch_status IN (
                  'pending',
                  'reserved',
                  'executing',
                  'delivery_unknown'
                )
                OR (
                  foreground.dispatch_status = 'staged'
                  AND EXISTS (
                    SELECT 1
                    FROM conversation_messages AS wake_source
                    WHERE wake_source.user_id = wake.user_id
                      AND wake_source.conversation_id =
                        wake.conversation_id
                      AND wake_source.id =
                        (wake.wake_context ->> 'source_head_message_id')::uuid
                      AND wake_source.completed_at IS NOT NULL
                      AND foreground.created_at >=
                        wake_source.completed_at
                  )
                )
              )
          )
      `);

      await transaction.execute(sql`
        DELETE FROM native_live_turn_preparations
        WHERE user_id = ${input.userId}::uuid
          AND operation = 'wake'
          AND status = 'prepared'
          AND dispatch_status = 'rejected'
          AND dispatch_error_code = 'SUPERSEDED_BY_NEWER_TURN'
      `);

      const reserved = await transaction.execute<{ id: string }>(sql`
        WITH candidate AS (
          SELECT id
          FROM native_live_turn_preparations
          WHERE user_id = ${input.userId}::uuid
            AND status = 'prepared'
            AND dispatch_status = 'pending'
            AND (operation <> 'wake'
              OR dispatch_error_code IS DISTINCT FROM 'EXECUTION_START_FAILED'
              OR updated_at <= now() - interval '3 seconds')
          ORDER BY (operation = 'wake') ASC, created_at ASC, id ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        UPDATE native_live_turn_preparations AS preparation
        SET dispatch_status = 'reserved',
            reserved_by = ${input.listenerInstanceId}::uuid,
            reserved_at = now(),
            reservation_expires_at =
              now() + ${RESERVATION_LEASE_MS} * interval '1 millisecond',
            execution_started_at = NULL,
            delivery_unknown_at = NULL,
            dispatch_error_code = NULL,
            updated_at = now()
        FROM candidate
        WHERE preparation.id = candidate.id
          AND preparation.user_id = ${input.userId}::uuid
          AND preparation.dispatch_status = 'pending'
        RETURNING preparation.id
      `);

      if (!reserved[0]) return null;
      // A capability changes dispatch mode, never authorization. Execution and
      // finalization still enforce the captured generation/head/epoch/cursor.
      if (input.persistentSessions === true) await transaction.execute(sql`
        UPDATE native_live_turn_preparations
        SET runtime_mode = 'resume'
        WHERE id = ${reserved[0].id}::uuid AND user_id = ${input.userId}::uuid
          AND operation = 'wake' AND runtime_mode = 'fork'
          AND dispatch_status = 'reserved' AND reserved_by = ${input.listenerInstanceId}::uuid
          AND parent_provider_session_id IS NOT NULL AND parent_provider_checkpoint_id IS NOT NULL
          AND (wake_context->'runtime_generation') ? 'presentation_owner_id'
          AND jsonb_typeof(wake_context->'runtime_generation'->'presentation_owner_id') IN ('string', 'null')
          AND (wake_context->'runtime_generation') ? 'source_revision'
          AND jsonb_typeof(wake_context->'runtime_generation'->'source_revision') IN ('string', 'null')
      `);
      const row = await this.findPreparation(
        transaction as Transaction,
        input.userId,
        reserved[0].id,
      );
      if (row?.operation === "wake" && row.runtimeMode !== "resume") {
        // An autonomous Wake is never a fork. A legacy listener, a missing
        // checkpoint or a pre-generation wake must fail closed, rather than
        // launching a one-shot CLI that can retire a Cron-owning writer.
        await transaction.execute(sql`
          UPDATE native_live_turn_preparations
          SET dispatch_status = 'rejected',
              dispatch_error_code = 'WAKE_REQUIRES_LIVE_SESSION',
              reserved_by = NULL,
              reserved_at = NULL,
              reservation_expires_at = NULL,
              updated_at = now()
          WHERE id = ${reserved[0].id}::uuid AND user_id = ${input.userId}::uuid
            AND dispatch_status = 'reserved'
            AND operation = 'wake'
        `);
        return null;
      }
      return row;
    });
  }

  bindInput(input: NativeLiveInputBindingRequest & { userId: string }) { return bindNativeLiveInput(this.db, input); }

  prepareBackgroundResult(input: NativeLiveBackgroundPrepare & { userId: string }): Promise<NativeLiveBackgroundPrepared> {
    return prepareNativeLiveBackgroundResult(this.db, input);
  }
  submitBackgroundResult(input: NativeLiveBackgroundSubmit & { userId: string }): Promise<NativeLiveBackgroundAck> {
    return submitNativeLiveBackgroundResult(this.db, input);
  }

  async renewSessionLease(input: {userId:string;listenerInstanceId:string}): Promise<boolean> {
    return renewNativeLiveSessionLease(this.db, input);
  }

  async renewExecutionLease(input: NativeLiveExecutionAdmission & { userId: string }): Promise<boolean> {
    return renewNativeLiveExecutionLease(this.db, input);
  }

  async checkExecutionAdmission(input: NativeLiveExecutionAdmission & { userId: string }): Promise<boolean> {
    // Only a still-owned, unstarted queued input can use its old reservation
    // during background publication. Tools require the exact started binding
    // enforced separately by the Mac router.
    return await checkNativeLiveExecutionAdmission(this.db, input)
      || await checkQueuedNativeLiveInput(this.db, input);
  }

  async markExecutionStarted(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<RelayMutationOutcome> {
    const [current] = await this.db
      .select({
        status: nativeLiveTurnPreparations.dispatchStatus,
        reservedBy: nativeLiveTurnPreparations.reservedBy,
      })
      .from(nativeLiveTurnPreparations)
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
        ),
      )
      .limit(1);

    if (!current) return "not_found";
    if (
      current.reservedBy === input.listenerInstanceId
      && current.status === "executing"
    ) {
      return "idempotent";
    }
    if (
      current.reservedBy !== input.listenerInstanceId
      || current.status !== "reserved"
    ) {
      return "conflict";
    }

    const updated = await this.db
      .update(nativeLiveTurnPreparations)
      .set({
        dispatchStatus: "executing",
        executionStartedAt: sql`now()`,
        reservationExpiresAt:
          sql`now() + ${RESERVATION_LEASE_MS} * interval '1 millisecond'`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
          eq(
            nativeLiveTurnPreparations.reservedBy,
            input.listenerInstanceId,
          ),
          eq(nativeLiveTurnPreparations.dispatchStatus, "reserved"),
        ),
      )
      .returning({ id: nativeLiveTurnPreparations.id });

    return updated.length === 1 ? "applied" : "conflict";
  }

  async ownsSubmitReservation(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<boolean> {
    const [row] = await this.db
      .select({ id: nativeLiveTurnPreparations.id })
      .from(nativeLiveTurnPreparations)
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
          eq(
            nativeLiveTurnPreparations.reservedBy,
            input.listenerInstanceId,
          ),
          sql`(
            ${nativeLiveTurnPreparations.dispatchStatus} IN ('executing', 'delivery_unknown', 'completed')
            OR (
              ${nativeLiveTurnPreparations.dispatchStatus} = 'rejected'
              AND ${nativeLiveTurnPreparations.dispatchErrorCode} = 'FINALIZE_CONFLICT'
            )
          )`,
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  async isDiscardedWakeReservation(input: {
    userId: string;
    reservationId: string;
  }): Promise<boolean> {
    return hasDiscardedWakeReceipt(
      this.db,
      input.userId,
      input.reservationId,
    );
  }

  async markCompleted(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<RelayMutationOutcome> {
    const [current] = await this.db
      .select({
        status: nativeLiveTurnPreparations.dispatchStatus,
        reservedBy: nativeLiveTurnPreparations.reservedBy,
      })
      .from(nativeLiveTurnPreparations)
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
        ),
      )
      .limit(1);

    if (!current) return "not_found";
    if (
      current.reservedBy === input.listenerInstanceId
      && current.status === "completed"
    ) {
      return "idempotent";
    }
    if (
      current.reservedBy !== input.listenerInstanceId
      || (
        current.status !== "executing"
        && current.status !== "delivery_unknown"
      )
    ) {
      return "conflict";
    }

    const updated = await this.db
      .update(nativeLiveTurnPreparations)
      .set({
        dispatchStatus: "completed",
        dispatchErrorCode: null,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
          eq(
            nativeLiveTurnPreparations.reservedBy,
            input.listenerInstanceId,
          ),
          sql`${nativeLiveTurnPreparations.dispatchStatus} IN ('executing', 'delivery_unknown')`,
        ),
      )
      .returning({ id: nativeLiveTurnPreparations.id });

    return updated.length === 1 ? "applied" : "conflict";
  }

  async markFinalizeRejected(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
    code: "FINALIZE_CONFLICT";
  }): Promise<RelayMutationOutcome> {
    const [current] = await this.db
      .select({
        status: nativeLiveTurnPreparations.dispatchStatus,
        reservedBy: nativeLiveTurnPreparations.reservedBy,
        errorCode: nativeLiveTurnPreparations.dispatchErrorCode,
      })
      .from(nativeLiveTurnPreparations)
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
        ),
      )
      .limit(1);

    if (!current) return "not_found";
    if (
      current.reservedBy === input.listenerInstanceId
      && current.status === "rejected"
      && current.errorCode === input.code
    ) {
      return "idempotent";
    }
    if (
      current.reservedBy !== input.listenerInstanceId
      || (
        current.status !== "executing"
        && current.status !== "delivery_unknown"
      )
    ) {
      return "conflict";
    }

    const updated = await this.db
      .update(nativeLiveTurnPreparations)
      .set({
        dispatchStatus: "rejected",
        reservationExpiresAt: null,
        dispatchErrorCode: input.code,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
          eq(
            nativeLiveTurnPreparations.reservedBy,
            input.listenerInstanceId,
          ),
          sql`${nativeLiveTurnPreparations.dispatchStatus} IN ('executing', 'delivery_unknown')`,
        ),
      )
      .returning({ id: nativeLiveTurnPreparations.id });

    return updated.length === 1 ? "applied" : "conflict";
  }

  async markDeliveryUnknown(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
  }): Promise<RelayMutationOutcome> {
    const [current] = await this.db
      .select({
        status: nativeLiveTurnPreparations.dispatchStatus,
        reservedBy: nativeLiveTurnPreparations.reservedBy,
      })
      .from(nativeLiveTurnPreparations)
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
        ),
      )
      .limit(1);

    if (!current) return "not_found";
    if (
      current.reservedBy === input.listenerInstanceId
      && (
        current.status === "delivery_unknown"
        || current.status === "completed"
      )
    ) {
      return "idempotent";
    }
    if (
      current.reservedBy !== input.listenerInstanceId
      || current.status !== "executing"
    ) {
      return "conflict";
    }

    const updated = await this.db
      .update(nativeLiveTurnPreparations)
      .set({
        dispatchStatus: "delivery_unknown",
        deliveryUnknownAt: sql`COALESCE(${nativeLiveTurnPreparations.deliveryUnknownAt}, now())`,
        dispatchErrorCode: "RESULT_DELIVERY_UNKNOWN",
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
          eq(
            nativeLiveTurnPreparations.reservedBy,
            input.listenerInstanceId,
          ),
          eq(nativeLiveTurnPreparations.dispatchStatus, "executing"),
        ),
      )
      .returning({ id: nativeLiveTurnPreparations.id });

    return updated.length === 1 ? "applied" : "conflict";
  }

  async rejectReservation(input: {
    userId: string;
    listenerInstanceId: string;
    reservationId: string;
    code: NativeLiveDaemonRejectCode;
  }): Promise<RelayMutationOutcome> {
    const nextStatus =
      input.code === "EXECUTION_START_FAILED" ? "pending" : "rejected";

    const updated = await this.db
      .update(nativeLiveTurnPreparations)
      .set({
        dispatchStatus: nextStatus,
        reservedBy: null,
        reservedAt: null,
        // A transiently busy Wake remains a single durable pending request.
        // Back off rather than spinning on the same reservation every poll.
        // Pending rows have no reservation lease. reserveNext uses this
        // rejection's updatedAt/error code for the bounded Wake backoff.
        reservationExpiresAt: null,
        executionStartedAt: null,
        dispatchErrorCode: input.code,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
          eq(
            nativeLiveTurnPreparations.reservedBy,
            input.listenerInstanceId,
          ),
          sql`${nativeLiveTurnPreparations.dispatchStatus} IN ('reserved', 'executing')`,
        ),
      )
      .returning({ id: nativeLiveTurnPreparations.id });

    if (updated.length === 1) return "applied";

    const [current] = await this.db
      .select({
        status: nativeLiveTurnPreparations.dispatchStatus,
        reservedBy: nativeLiveTurnPreparations.reservedBy,
      })
      .from(nativeLiveTurnPreparations)
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, input.userId),
          eq(nativeLiveTurnPreparations.id, input.reservationId),
        ),
      )
      .limit(1);

    if (!current) return "not_found";
    if (
      current.status === nextStatus
      && (
        nextStatus === "pending"
        || current.reservedBy === null
      )
    ) {
      return "idempotent";
    }
    return "conflict";
  }

  private async findPreparation(
    executor: Transaction,
    userId: string,
    prepareId: string,
  ): Promise<RelayPreparationRow | null> {
    const [row] = await executor
      .select(preparationSelection)
      .from(nativeLiveTurnPreparations)
      .where(
        and(
          eq(nativeLiveTurnPreparations.userId, userId),
          eq(nativeLiveTurnPreparations.id, prepareId),
        ),
      )
      .limit(1);
    if (!row) return null;
    const preparation = mapPreparation(row);
    // An edit or retry rewinds past every later native input, so earlier
    // failures at its parent checkpoint are not residue it must tolerate.
    if (preparation.runtimeMode === "resume" && preparation.operation !== "edit" && preparation.operation !== "retry" && preparation.parentProviderCheckpointId) {
      // Only terminal canonical failures at this exact native branch position
      // can explain an abandoned input; never trust the caller or a JSONL UUID alone.
      // A retry resent a user message already in the transcript, so its
      // native input is identified by the preparation id (see nativeInputId).
      const failures = await executor.execute<{ canonical_user_message_id: string }>(sql`
        SELECT CASE WHEN failed.operation = 'retry' THEN failed.id ELSE failed.canonical_user_message_id END
          AS canonical_user_message_id
        FROM native_live_turn_preparations AS failed
        WHERE failed.user_id = ${userId}::uuid
          AND failed.conversation_id = ${preparation.conversationId}::uuid
          AND failed.parent_provider_session_id = ${preparation.parentProviderSessionId}
          AND failed.parent_provider_checkpoint_id = ${preparation.parentProviderCheckpointId}
          AND failed.expected_working_directory IS NOT DISTINCT FROM ${preparation.expectedWorkingDirectory}
          AND failed.runtime_mode = 'resume'
          AND failed.status = 'finalized_failure'
          AND failed.dispatch_status = 'completed'
          AND failed.failure_code IS NOT NULL
          AND failed.result_hash IS NOT NULL
          AND failed.finalized_at IS NOT NULL
          AND failed.assistant_message_id IS NULL
          AND failed.canonical_user_message_id IS NOT NULL
          AND failed.canonical_user_message_id <> ${preparation.canonicalUserMessageId}::uuid
          AND failed.created_at < (SELECT current_turn.created_at
            FROM native_live_turn_preparations AS current_turn
            WHERE current_turn.id = ${prepareId}::uuid)
        ORDER BY failed.created_at DESC, failed.id DESC
        LIMIT 64
      `);
      // A failed wake left its input below this same cursor; the server
      // recorded it when discarding the wake (recordFailedWakeInputLocked).
      const wakes = await executor.execute<{ input_id: string }>(sql`
        SELECT failed_wake.entry->>'input_id' AS input_id
        FROM conversation_provider_session_checkpoints AS cp
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(cp.runtime_metadata->'native_live_failed_wake_inputs', '[]'::jsonb))
          AS failed_wake(entry)
        WHERE cp.user_id = ${userId}::uuid AND cp.conversation_id = ${preparation.conversationId}::uuid
          AND cp.provider = 'claude_code'
          AND failed_wake.entry->>'provider_session_id' = ${preparation.parentProviderSessionId}
          AND failed_wake.entry->>'parent_checkpoint_id' = ${preparation.parentProviderCheckpointId}
          AND (failed_wake.entry->>'cwd') IS NOT DISTINCT FROM ${preparation.expectedWorkingDirectory}::text
      `);
      const ids = [...new Set([...failures.map(failure => failure.canonical_user_message_id), ...wakes.map(wake => wake.input_id)])];
      if (ids.length) preparation.failedUserMessageUuids = ids;
    }
    return preparation;
  }
}
