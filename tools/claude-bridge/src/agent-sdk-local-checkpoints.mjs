import { durableCheckpointPrefix } from "./provider-checkpoint-prefix.mjs";
import {
  runtimeError,
  nonblankString,
  isSdkDroppedInputMarker, sdkInterruptedTailStart,
  sdkRefusalTailStart,
  sdkAuthenticationFailureTailStart,
  sdkFailedReplyTailStart,
} from "./agent-sdk-transport-support.mjs";
import { isImageSourceNotice, isPlainUserInput } from "./user-message-content.mjs";
import { isDesktopWindowNote } from "./desktop-window-note.mjs";
import { hiddenByRewind, pointAtRecord } from "./native-rewind-mark.mjs";

/**
 * The local SDK transcript as the transport's source of truth: reading it,
 * proving checkpoint ancestry, and checking that a resume or rewind does not
 * drop native history LeileiOS has not seen. Moved out of
 * agent-sdk-claude-transport.mjs unchanged. It reads the transport's cwd,
 * importer and ancestry cache at call time, because tests and the daemon may
 * replace them after construction; it owns no state of its own.
 */
export class AgentSdkLocalCheckpoints {
  constructor(owner, resolveSessionMessages) {
    this.owner = owner;
    this.resolveSessionMessages = resolveSessionMessages;
  }

  async checkpointEntries(sessionId, required, bounds = null) {
    let size=0;
    const check=batch=>{
      if(!bounds)return;
      size+=Buffer.byteLength(JSON.stringify(batch));
      if(size>bounds.maxBytes||batch.length>bounds.maxEntries)throw new Error("Native recovery snapshot exceeds its bound.");
    };
    if (!required) return [];
    const entries = [];
    const importer = this.owner.importSessionToStoreImpl ?? await this.owner.loadImportSessionToStore();
    try { await importer(sessionId, {
      append: async (key, batch) => { if (!key.subpath) { check(batch); if(bounds&&entries.length+batch.length>bounds.maxEntries)throw new Error("Native recovery snapshot exceeds its bound.");entries.push(...batch); } },
      load: async () => null,
    }, { dir: this.owner.cwd, includeSubagents: false, batchSize: 500 });
    } catch (cause) {
      throw runtimeError("Claude provider transcript is unavailable for checkpoint addressing.", {
        runtimeCode: "NO_PROVIDER_SESSION", cause,
      });
    }
    return entries;
  }

  chainEntries(entries) {
    return entries.filter(entry => entry && !entry.isSidechain
      && ["user", "assistant", "system", "attachment"].includes(entry.type)
      && typeof entry.uuid === "string" && Object.hasOwn(entry, "parentUuid"));
  }

  // Desktop-style rewind (Edit): resumeSessionAt an earlier checkpoint drops
  // everything after it from the resumed view. Only LeileiOS's own SDK records
  // (entrypoint sdk-ts) may be dropped; any other writer's record is unseen
  // native history and is never rewound. The JSONL itself is never edited.
  async validateLocalRewindTail(sessionId, checkpointId) {
    const allEntries = await this.checkpointEntries(sessionId, true);
    const tailId = this.chainEntries(allEntries).at(-1)?.uuid;
    const conflict = () => runtimeError(
      "Native session has unsynchronized history; restore it before continuing.",
      { runtimeCode: "PROVIDER_SESSION_CONFLICT" },
    );
    if (!tailId) throw conflict();
    let verified;
    try { verified = durableCheckpointPrefix(allEntries, tailId); }
    catch { throw conflict(); }
    if (!verified.ancestry.has(checkpointId)) throw conflict();
    // The CLI starts history at the last compact boundary in file order, so a
    // checkpoint before it cannot be resumed; Desktop's rewind refuses it too.
    const boundary = allEntries.findLastIndex(entry => entry && !entry.isSidechain
      && entry.type === "system" && entry.subtype === "compact_boundary");
    if (boundary > allEntries.findLastIndex(entry => entry && !entry.isSidechain && entry.uuid === checkpointId)) {
      throw runtimeError("Edit cannot rewind past the latest native compaction.", { runtimeCode: "PROVIDER_SESSION_CONFLICT" });
    }
    const byId = new Map(this.chainEntries(verified.prefix).map(entry => [entry.uuid, entry]));
    // Claude Code looks a message up by the first 24 characters of its id and
    // takes the earliest match. A wake shares them with the message it followed,
    // so asking for the wake would take back everything since that message.
    const firstMatch = new Map();
    for (const { uuid } of byId.values()) if (!firstMatch.has(uuid.slice(0, 24))) firstMatch.set(uuid.slice(0, 24), uuid);
    const prompts = [];
    for (let id = tailId; id !== checkpointId; id = byId.get(id).parentUuid) {
      const entry = byId.get(id);
      if (entry.entrypoint !== "sdk-ts" && !isDesktopWindowNote(entry)) throw conflict();
      if (entry.type === "user" && entry.entrypoint === "sdk-ts" && !entry.isMeta && isPlainUserInput(entry.message?.content)) prompts.push(id);
    }
    // Newest first: the prompts this rewind takes back.
    return { targetId: prompts.findLast(id => firstMatch.get(id.slice(0, 24)) === id) ?? null, lastId: prompts[0] ?? null, entries: allEntries };
  }

  // resumeSessionAt finds only what the last recorded rewind left in view. When
  // the turn after a rewind never started, or the rewind went further than
  // asked, the canonical checkpoint is out of view and every later turn would
  // fail. Takes the entries the tail was just validated on; the turn itself
  // reports it when this does not work.
  async showCheckpointAgain(sessionId, checkpointId, entries) {
    try {
      const chain = list => this.chainEntries(list);
      if (hiddenByRewind(entries, chain, checkpointId)) await pointAtRecord({
        sessionId, leafUuid: chain(entries).at(-1).uuid, environment: this.owner.environment });
    } catch { /* The start of the turn decides. */ }
  }

  async validateLocalResumeTail(sessionId, checkpointId, userMessageUuid, failedUserMessageUuids) {
    // An ancestry cache proves presence, not that Desktop has stayed at that
    // checkpoint. Read again before query so an unseen native turn is not rewound.
    const allEntries = await this.checkpointEntries(sessionId, true);
    const entries = this.chainEntries(allEntries);
    const tailId = entries.at(-1)?.uuid;
    const conflict = () => runtimeError(
      "Native session has unsynchronized history; restore it before continuing.",
      { runtimeCode: "PROVIDER_SESSION_CONFLICT" },
    );
    if (!tailId) throw conflict();
    let verified;
    try { verified = durableCheckpointPrefix(allEntries, tailId); }
    catch { throw conflict(); }
    if (!verified.ancestry.has(checkpointId)) throw conflict();
    const byId = new Map(this.chainEntries(verified.prefix).map(entry => [entry.uuid, entry]));
    const suffix = [];
    for (let id = tailId; id !== checkpointId; id = byId.get(id).parentUuid) suffix.push(byId.get(id));
    const failedInputs = new Set(failedUserMessageUuids);
    let sameCanonicalTurn = false;
    let failedInputOnly = false;
    const orderedSuffix = suffix.reverse().filter(entry => !isDesktopWindowNote(entry));
    const approvedInputs = new Set([...failedInputs, ...(userMessageUuid ? [userMessageUuid] : [])]);
    const interruptedStart = sdkInterruptedTailStart(orderedSuffix, approvedInputs, sessionId)
      ?? sdkRefusalTailStart(orderedSuffix, approvedInputs, sessionId)
      ?? sdkAuthenticationFailureTailStart(orderedSuffix, failedInputs, sessionId)
      ?? sdkFailedReplyTailStart(orderedSuffix, failedInputs, sessionId);
    // Keep validating any earlier residue. Only the proven closed SDK segment
    // is superseded by resumeSessionAt; the underlying JSONL is never edited.
    const unprovenSuffix = interruptedStart === null ? orderedSuffix : orderedSuffix.slice(0, interruptedStart);
    for (const entry of unprovenSuffix) {
      if (isImageSourceNotice(entry)) continue;
      if (isSdkDroppedInputMarker(entry, approvedInputs, sessionId)) {
        sameCanonicalTurn = false;
        failedInputOnly = true;
        continue;
      }
      const toolResult = entry.type === "user" && Array.isArray(entry.message?.content)
        && entry.message.content.length > 0
        && entry.message.content.every(block => block?.type === "tool_result");
      if (entry.type === "user" && !toolResult) {
        if (userMessageUuid && entry.uuid === userMessageUuid) {
          sameCanonicalTurn = true;
          failedInputOnly = false;
        } else if (failedInputs.has(entry.uuid)) {
          sameCanonicalTurn = false;
          failedInputOnly = true;
        } else throw conflict();
      } else if (failedInputOnly && entry.type !== "attachment") {
        // A failed receipt proves the input, not that generated output is safe to discard.
        throw conflict();
      } else if ((entry.type === "assistant" || toolResult) && !sameCanonicalTurn) {
        throw conflict();
      }
    }
    // A failed/interrupted tail for this exact canonical user UUID is the
    // existing re-delivery case, not a different Desktop conversation turn.
    return { entries: allEntries };
  }

  async requireCheckpoint(
    sessionId,
    checkpointId,
  ) {
    const id = nonblankString(sessionId);
    if (
      this.owner.localCheckpointAncestry
        .get(id)
        ?.has(checkpointId)
    ) {
      return {
        prefix: null,
        ancestry: this.owner.localCheckpointAncestry.get(id),
        cached: true,
      };
    }

    const allEntries =
      await this.checkpointEntries(sessionId, true);
    const verified =
      durableCheckpointPrefix(allEntries, checkpointId);
    if (id) {
      this.owner.localCheckpointAncestry.set(
        id,
        verified.ancestry,
      );
    }
    return {
      ...verified,
      cached: false,
    };
  }

  async completedCheckpoint(
    sessionId,
    required,
    parentCheckpointId,
  ) {
    let allEntries;
    try {
      allEntries =
        await this.checkpointEntries(sessionId, required);
    } catch (cause) {
      if (required) throw cause;
      return null;
    }
    const entries = this.chainEntries(allEntries);
    const id = entries.at(-1)?.uuid ?? null;
    if (required && (!id || id === parentCheckpointId)) {
      throw runtimeError(
        "Claude turn has no new persisted provider checkpoint.",
        {
          runtimeCode: "NO_PROVIDER_SESSION",
          providerSessionId: sessionId,
        },
      );
    }
    if (id) {
      try {
        const verified =
          durableCheckpointPrefix(allEntries, id);
        this.owner.localCheckpointAncestry.set(
          sessionId,
          verified.ancestry,
        );
      } catch (cause) {
        this.owner.localCheckpointAncestry.delete(sessionId);
        if (required) throw cause;
      }
    }
    return id;
  }

  async requireSession(sessionId, checkpointId = null) {
    const id = nonblankString(sessionId);
    if (!id) {
      throw runtimeError(
        "Claude Agent SDK parent session id is required.",
        { runtimeCode: "NO_PROVIDER_SESSION" },
      );
    }

    const getSessionMessages = await this.resolveSessionMessages();
    let messages;
    try {
      messages = await getSessionMessages(id, {
        dir: this.owner.cwd,
        limit: 1,
      });
    } catch (cause) {
      throw runtimeError(
        `Failed to inspect Claude Agent SDK parent session: ${cause instanceof Error ? cause.message : String(cause)}`,
        { runtimeCode: "RUNTIME_UNAVAILABLE", cause },
      );
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      throw runtimeError(
        "Claude Agent SDK parent session has no complete durable transcript.",
        {
          runtimeCode: "NO_PROVIDER_SESSION",
          parentSessionId: id,
        },
      );
    }
    return { localAvailable: true, status: null };
  }

  // Without a durable store a parent is never "portable": these are the values the
  // store-less path always produced, kept byte for byte for the observability field.
  async prepareSessionForTurn(sessionId) {
    await this.requireSession(nonblankString(sessionId));
    return {
      canComplete: false,
      parentLocalAvailable: true,
      parentStatusBefore: null,
      backfillStatus: "unavailable",
      backfillFailureReason: "Durable SessionStore backfill helpers are unavailable.",
      checkpointRecovered: false,
      recoveryCheckpointIds: undefined,
    };
  }

  async completePortability() {
    return {
      statusAfter: null,
      statusFailureReason: null,
    };
  }
}
