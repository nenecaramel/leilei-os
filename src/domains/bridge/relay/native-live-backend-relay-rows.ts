import { nativeLiveTurnPreparations } from "../../../database/schema.js";
import type { NativeLivePreparedTurn } from "../turn/native-live-backend-turn-coordinator.js";
import { parseNativeLiveExecutionSelection } from "../turn/native-live-execution-selection.js";

export type RelayPreparationRow = NativeLivePreparedTurn & {
  dispatchStatus:
    | "staged"
    | "pending"
    | "reserved"
    | "executing"
    | "delivery_unknown"
    | "completed"
    | "rejected";
  reservedBy: string | null;
};

export const preparationSelection = {
  prepareId: nativeLiveTurnPreparations.id,
  requestId: nativeLiveTurnPreparations.requestId,
  userId: nativeLiveTurnPreparations.userId,
  conversationId: nativeLiveTurnPreparations.conversationId,
  operation: nativeLiveTurnPreparations.operation,
  canonicalUserMessageId:
    nativeLiveTurnPreparations.canonicalUserMessageId,
  wakeContext: nativeLiveTurnPreparations.wakeContext,
  runtimeMode: nativeLiveTurnPreparations.runtimeMode,
  parentProviderSessionId:
    nativeLiveTurnPreparations.parentProviderSessionId,
  expectedWorkingDirectory:
    nativeLiveTurnPreparations.expectedWorkingDirectory,
  parentProviderCheckpointId: nativeLiveTurnPreparations.parentProviderCheckpointId,
  executionSelection: nativeLiveTurnPreparations.executionSelection,
  attachments: nativeLiveTurnPreparations.attachments,
  prompt: nativeLiveTurnPreparations.prompt,
  mindPrepared: nativeLiveTurnPreparations.mindPrepared,
  dispatchStatus: nativeLiveTurnPreparations.dispatchStatus,
  reservedBy: nativeLiveTurnPreparations.reservedBy,
};

export type SelectedRelayPreparationRow = {
  prepareId: string;
  requestId: string;
  userId: string;
  conversationId: string;
  operation: "send" | "retry" | "edit" | "wake";
  canonicalUserMessageId: string | null;
  wakeContext: Record<string, unknown> | null;
  runtimeMode: "new" | "resume" | "fork";
  parentProviderSessionId: string | null;
  expectedWorkingDirectory: string | null;
  parentProviderCheckpointId?: string | null;
  executionSelection: Record<string, unknown> | null;
  attachments: Array<Record<string, unknown>>;
  prompt: string;
  mindPrepared: boolean;
  dispatchStatus: RelayPreparationRow["dispatchStatus"];
  reservedBy: string | null;
};

export function mapPreparation(
  row: SelectedRelayPreparationRow,
): RelayPreparationRow {
  return {
    ...row,
    executionSelection: row.executionSelection === null
      ? null
      : parseNativeLiveExecutionSelection(row.executionSelection),
    attachments: parseRelayAttachments(row.attachments),
  };
}

function parseRelayAttachments(
  value: Array<Record<string, unknown>>,
): NonNullable<NativeLivePreparedTurn["attachments"]> {
  return value.map((item) => {
    const attachmentId = item.attachment_id;
    const filename = item.filename;
    const mimeType = item.mime_type;
    const sizeBytes = item.size_bytes;
    const sha256 = item.sha256;
    const kind = item.kind;

    if (
      typeof attachmentId !== "string"
      || typeof filename !== "string"
      || typeof mimeType !== "string"
      || typeof sizeBytes !== "number"
      || !Number.isSafeInteger(sizeBytes)
      || sizeBytes <= 0
      || typeof sha256 !== "string"
      || !/^[0-9a-f]{64}$/u.test(sha256)
      || (kind !== "image" && kind !== "file")
    ) {
      throw new Error(
        "Stored Native Live relay attachment descriptor is invalid.",
      );
    }

    return {
      attachment_id: attachmentId,
      filename,
      mime_type: mimeType,
      size_bytes: sizeBytes,
      sha256,
      kind,
    };
  });
}
