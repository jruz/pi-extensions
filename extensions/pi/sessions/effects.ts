import { glob, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  getAgentDir,
  parseSessionEntries,
  SessionManager,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  conversation,
  type Conversation,
} from "../../sessions/conversation.types.ts";
import { savedSessions } from "../../sessions/list.ts";
import { readBranch } from "./conversation.ts";

const directoryFor = (ctx: ExtensionContext, child: boolean) => {
  const dir = ctx.sessionManager.getSessionDir();
  if (dir === "") return SessionManager.create(ctx.cwd).getSessionDir();
  return child ? dirname(dir) : dir;
};

const inputRole = (child: boolean) =>
  child ? ("parent" as const) : ("user" as const);

const readLive = (events: ExtensionAPI["events"], id: string) => {
  const response: { entries?: Conversation } = {};
  const unsubscribe = events.on("sessions:chat", (value) => {
    response.entries = conversation.parse(value);
  });
  try {
    events.emit("sessions:request-chat", id);
    return response.entries;
  } finally {
    unsubscribe();
  }
};

const locate = async (
  id: string,
  dir: string,
  signal: AbortSignal | undefined,
) => {
  const agentDir = getAgentDir();
  const root = join(agentDir, "sessions");
  const file = `*_${id}.jsonl`;
  const local = glob([file, `subagents/${file}`], { cwd: dir });
  const first = await local.next();
  if (!first.done) return join(dir, first.value);
  signal?.throwIfAborted();
  const saved = glob([`*/${file}`, `*/subagents/${file}`], { cwd: root });
  const match = await saved.next();
  if (!match.done) return join(root, match.value);
  return undefined;
};

const readSaved = async (
  id: string,
  path: string,
  signal: AbortSignal | undefined,
) => {
  const text = await readFile(path, { encoding: "utf8", signal });
  const entries = parseSessionEntries(text);
  const header = entries[0];
  if (header?.type !== "session" || header.id !== id)
    throw new Error(`Invalid Pi session: ${id}`);
  const manager = SessionManager.inMemory(header.cwd, undefined, entries);
  const branch = manager.getBranch();
  const directory = dirname(path);
  const name = basename(directory);
  const role = inputRole(name === "subagents");
  return readBranch(branch, role, () => ({ status: "unknown" }));
};

export const createSessionLibrary = (pi: ExtensionAPI, child: boolean) => {
  const paths = new Map<string, string>();
  pi.on("session_shutdown", () => {
    paths.clear();
  });

  const list = async (
    ctx: ExtensionContext,
    role: "main" | "subagent" | "all",
    signal: AbortSignal | undefined,
  ) => {
    const dir = directoryFor(ctx, child);
    const load = async (kind: "main" | "subagent") => {
      if (role !== "all" && role !== kind) return [];
      const source = kind === "main" ? dir : join(dir, "subagents");
      const sessions = await SessionManager.list(
        ctx.cwd,
        source,
        undefined,
        signal,
      );
      return sessions
        .filter((session) => resolve(session.cwd) === ctx.cwd)
        .map((session) => {
          paths.set(session.id, session.path);
          return { ...session, role: kind };
        });
    };
    const main = load("main");
    const subagents = load("subagent");
    const groups = await Promise.all([main, subagents]);
    const sessions = groups.flat();
    return savedSessions.parse(sessions);
  };

  const read = async (
    ctx: ExtensionContext,
    id: string,
    signal: AbortSignal | undefined,
  ) => {
    if (ctx.sessionManager.getSessionId() === id) {
      const entries = ctx.sessionManager.getBranch();
      const role = inputRole(child);
      return readBranch(entries, role, () => ({ status: "unknown" }));
    }
    const live = readLive(pi.events, id);
    if (live !== undefined) return live;
    const directory = directoryFor(ctx, child);
    const cached = paths.get(id);
    const path =
      cached === undefined ? await locate(id, directory, signal) : cached;
    if (path === undefined) return undefined;
    return readSaved(id, path, signal);
  };

  return { list, read };
};
