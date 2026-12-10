import { createServer, type IncomingMessage } from "node:http";
import { mkdir, chmod, lstat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { z } from "zod";
import {
  mindLocalConfirmInputSchema, mindLocalRecallInputSchema, type MindLocalConfirmInput, type MindLocalRecallInput,
} from "./native-live-mac-mind-local-recall.js";
import type { BreathSemanticScorer } from "../../runtime/breath/breath-semantic-recall.js";

export function defaultMindRecallSocket() {
  return join(homedir(), ".leileios", "claude-code-mind", "semantic.sock");
}
const schema = z.object({
  query: z.string().min(1).max(16000),
  candidates: z.array(z.object({stateId: z.guid(), kind: z.literal("memory"), text: z.string().max(2000)}).strict()).min(1).max(256),
}).strict();

async function readJson(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Body too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const LOCAL_RECALL_DEFAULT_MS = 1500;
/** The Hook's remaining wait, less a margin for the socket; anything unreadable keeps the default. */
export function localRecallBudget(header: string | string[] | undefined): number {
  const value = typeof header === "string" && /^\d{1,5}$/.test(header) ? Number(header) : NaN;
  if (!Number.isInteger(value) || value > 10_000) return LOCAL_RECALL_DEFAULT_MS;
  return Math.max(0, value - 50);
}

/** Local-only transport for the daemon's existing warm scorer; no Mind storage or queue. */
export async function startMindRecallSemanticServer(
  scorer: BreathSemanticScorer,
  socketPath = defaultMindRecallSocket(),
  localRecall?: {
    recall(input: MindLocalRecallInput, limits?: {timeoutMs?: number}): Promise<Record<string, unknown> | null>;
    confirm?(input: MindLocalConfirmInput, limits?: {timeoutMs?: number}): Promise<Record<string, unknown> | null>;
  },
) {
  await mkdir(dirname(socketPath), {recursive: true, mode: 0o700});
  await chmod(dirname(socketPath), 0o700);
  // The caller holds the existing single-owner daemon lock. Remove only its old socket.
  try {
    const old = await lstat(socketPath);
    if (!old.isSocket() || old.uid !== process.getuid?.()) throw new Error("Unexpected semantic socket owner/type.");
    await unlink(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let busy = false;
  const server = createServer(async (request, response) => {
    const confirming = request.url === "/confirm" && localRecall?.confirm !== undefined;
    if (localRecall && request.method === "POST" && (request.url === "/recall" || confirming)) {
      // Their own path: the scorer's busy flag only guards the legacy /score route.
      const limits = {timeoutMs: localRecallBudget(request.headers["x-leilei-budget-ms"])};
      let answer: () => Promise<Record<string, unknown> | null>;
      try {
        const body = await readJson(request, 1024 * 1024);
        if (confirming) {
          const input = mindLocalConfirmInputSchema.parse(body);
          answer = () => localRecall.confirm!(input, limits);
        } else {
          const input = mindLocalRecallInputSchema.parse(body);
          answer = () => localRecall.recall(input, limits);
        }
      } catch { if (!response.destroyed) response.writeHead(400).end(); return; }
      const data = await answer().catch(() => null);
      if (response.destroyed) return;
      if (!data) { response.writeHead(503).end(); return; }
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({data}));
      return;
    }
    if (request.method !== "POST" || request.url !== "/score") { response.writeHead(404).end(); return; }
    if (busy) { response.writeHead(503).end(); return; }
    busy = true;
    try {
      const payload = await readJson(request, 4 * 1024 * 1024);
      if (response.destroyed) return;
      const input = schema.parse(payload);
      const scores = await scorer.score(input);
      if (!response.destroyed) {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({scores: Object.fromEntries(scores)}));
      }
    } catch { if (!response.destroyed) response.writeHead(503).end(); }
    finally { busy = false; }
  });
  server.requestTimeout = 2000;
  server.headersTimeout = 2000;
  server.on("connection", socket => socket.setTimeout(2500, () => socket.destroy()));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  await chmod(socketPath, 0o600);
  return async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await unlink(socketPath).catch(() => undefined);
  };
}
