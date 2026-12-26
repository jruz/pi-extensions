import { randomUUID } from "node:crypto";
import {
  lstat,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { parseJson } from "../shared/validation.ts";
import type { Job } from "./jobs.types.ts";

const ownerName =
  /^owner-(?:(?<pid>[1-9]\d*)-(?<start>\d+)|released)-[a-f0-9-]{36}$/u;
const metadataSchema = z
  .object({
    command: z.string().max(200),
    group: z
      .object({ id: z.uuid(), index: z.int().nonnegative() })
      .readonly()
      .optional(),
    host: z.string(),
    id: z.uuid(),
    workspace: z.string(),
  })
  .readonly();
const errno = z.object({ code: z.string() });

const missing = (error: unknown): undefined => {
  const parsed = errno.safeParse(error);
  if (parsed.success && parsed.data.code === "ENOENT") return undefined;
  throw error;
};

const processStart = async (pid: string) => {
  const contents = await readFile(`/proc/${pid}/stat`, "utf8").catch(missing);
  if (contents === undefined) return undefined;
  const fields = contents.slice(contents.lastIndexOf(") ") + 2).split(" ");
  const started = z.string().regex(/^\d+$/u).parse(fields[19]);
  return fields[0] === "Z" || fields[0] === "X" ? undefined : started;
};

const ownerGone = async (owner: string) => {
  const groups = ownerName.exec(owner)?.groups;
  if (groups === undefined) return false;
  const { pid, start } = groups;
  if (pid === undefined) return true;
  const active = await processStart(pid);
  return active !== start;
};

const moveOwner = async (directory: string, previous: string, next: string) => {
  const source = join(directory, previous);
  const target = join(directory, next);
  const moved = await rename(source, target).then(() => true, missing);
  return moved === true;
};

export const jobPrefix = "pi-bgr-";

export const openRecovery = async (cwd: string) => {
  if (process.platform !== "linux") return undefined;
  const workspace = await realpath(cwd);
  const boot = await readFile("/proc/sys/kernel/random/boot_id", "utf8");
  const namespace = await readlink("/proc/self/ns/pid");
  const host = `${boot.trim()}:${namespace}`;
  const uid = process.geteuid?.();
  if (uid === undefined)
    throw new Error("background recovery: cannot identify current user");
  const pid = `${process.pid}`;
  const start = await processStart(pid);
  if (start === undefined)
    throw new Error("background recovery: cannot identify the current process");
  const token = randomUUID();
  const owner = `owner-${pid}-${start}-${token}`;

  const claim = async (
    directory: string,
    survives: (job: Job) => Promise<boolean>,
  ) => {
    const info = await lstat(directory).catch(missing);
    if (
      info === undefined ||
      !info.isDirectory() ||
      info.uid !== uid ||
      (info.mode & 0o777) !== 0o700
    )
      return undefined;
    const entries = await readdir(directory).catch(missing);
    const owners = entries?.filter((entry) => ownerName.test(entry));
    const previous = owners?.length === 1 ? owners[0] : undefined;
    if (previous === undefined) return undefined;
    const metadataPath = join(directory, "job.json");
    const text = await readFile(metadataPath, "utf8").catch(missing);
    if (text === undefined) return undefined;
    const value = parseJson(text);
    const data = metadataSchema.parse(value);
    if (data.workspace !== workspace || data.host !== host) return undefined;
    if (!(await ownerGone(previous))) return undefined;
    const job = {
      command: data.command,
      directory,
      ...(data.group === undefined ? {} : { group: data.group }),
      id: data.id,
    };
    if (!(await survives(job))) return undefined;
    const won = await moveOwner(directory, previous, owner);
    return won ? job : undefined;
  };

  const recover = async (survives: (job: Job) => Promise<boolean>) => {
    const root = tmpdir();
    const entries = await readdir(root, { withFileTypes: true });
    const candidates = entries.filter(
      (entry) => entry.isDirectory() && entry.name.startsWith(jobPrefix),
    );
    const claims = candidates.map((entry) => {
      const directory = join(root, entry.name);
      return claim(directory, survives);
    });
    return Promise.allSettled(claims);
  };

  return {
    record: async (job: Job) => {
      const metadataPath = join(job.directory, "job.json");
      const text = JSON.stringify({
        command: job.command,
        group: job.group,
        host,
        id: job.id,
        workspace,
      });
      await writeFile(metadataPath, text, { mode: 0o600 });
      const marker = join(job.directory, owner);
      await writeFile(marker, "", { mode: 0o600 });
    },
    recover,
    release: async (job: Job) => {
      const replacement = randomUUID();
      await moveOwner(job.directory, owner, `owner-released-${replacement}`);
    },
  };
};
