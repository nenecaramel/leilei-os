import type {
  ConversationLifecycleStatus,
  ConversationMessageStatus,
  ConversationRuntimeProvider,
  NativeLiveRuntimeEventType,
  NativeLiveRuntimeInteractionKind,
  NativeLiveRuntimeInteractionStatus,
} from "../../database/schema.js";

import type { NativeLiveReadableKind } from './native-live-content-contract.js';
export type NativeLiveContentKind = NativeLiveReadableKind;

export type NativeLiveContentBlockInput = {
  kind: NativeLiveContentKind;
  rawType?: string;
  text?: string | null;
  payload?: Record<string, unknown> | null;
};

export type NativeLiveContentBlock = {
  id: string;
  ordinal: number;
  kind: NativeLiveContentKind;
  rawType: string;
  text: string | null;
  payload: Record<string, unknown> | null;
  createdAt: string;
};

export type NativeLiveMessageActivity = {
  startedAt?: string;
  prepareId: string | null;
  durationMs?: number;
  events: Array<{
    sequence: number;
    event: {
      type: NativeLiveRuntimeEventType;
      provider_session_id?: string;
      payload?: Record<string, unknown>;
    };
    createdAt: string;
  }>;
  interactions: Array<{
    interactionId: string;
    prepareId: string;
    kind: NativeLiveRuntimeInteractionKind;
    request: Record<string, unknown>;
    status: NativeLiveRuntimeInteractionStatus;
    response: Record<string, unknown> | null;
    createdAt: string;
    updatedAt: string;
    resolvedAt: string | null;
    cancelledAt: string | null;
  }>;
};

export type NativeLiveMessage = {
  id: string;
  conversationId: string;
  parentMessageId: string | null;
  role: "user" | "assistant";
  status: ConversationMessageStatus;
  createdAt: string;
  completedAt: string | null;
  blocks: NativeLiveContentBlock[];
  activity?: NativeLiveMessageActivity | null;
  /** The latest compaction saved right after this message. */
  compaction?: NativeLiveMessageCompaction | null;
};

export type NativeLiveMessageCompaction = {
  summary: string;
  compactedAt: string;
};

export type NativeLiveConversationSummary = {
  id: string;
  title: string | null;
  currentHeadMessageId: string | null;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type NativeLiveConversation = {
  id: string;
  userId: string;
  title: string | null;
  lifecycleStatus: ConversationLifecycleStatus;
  currentHeadMessageId: string | null;
  createdAt: string;
  updatedAt: string;
  messages: NativeLiveMessage[];
};

export type NativeLiveProviderCheckpoint = {
  id: string;
  conversationId: string;
  canonicalMessageId: string;
  provider: ConversationRuntimeProvider;
  providerSessionId: string;
  effectiveWorkingDirectory: string | null;
  providerCheckpointId: string | null;
  runtimeMetadata?: Record<string, unknown> | null;
  createdAt: string;
};

export type NativeLiveProviderCheckpointInput = {
  provider: ConversationRuntimeProvider;
  providerSessionId: string;
  effectiveWorkingDirectory?: string | null;
  providerCheckpointId?: string | null;
  runtimeMetadata?: Record<string, unknown> | null;
};

// Presentation evidence only: failure does not manufacture a canonical assistant/checkpoint.
// Stored in owner-scoped conversation metadata, independently of operational retention.
export type NativeLiveFailedTurnEvidence = {
  prepareId: string;
  requestId: string;
  conversationId: string;
  operation: "send" | "edit" | "retry";
  userMessageId: string;
  preparedUserMessage: NativeLiveMessage;
  replacementTargetUserMessageId: string | null;
  anchorHeadMessageId: string | null;
  startedAt: string;
  failureCode: string;
  events: NativeLiveMessageActivity["events"];
  interactions: NativeLiveMessageActivity["interactions"];
};
