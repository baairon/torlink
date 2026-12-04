import { promises as fs } from "node:fs";
import path from "node:path";

export function serializeWrites(): (task: () => Promise<void>) => Promise<void> {
  let chain: Promise<void> = Promise.resolve();
  return (task) => {
    chain = chain.then(task).catch(() => {});
    return chain;
  };
}

// The mode torlink's own files are created with: the owner's alone. They hold
// what the user would not hand another account on the machine, an indexer's
// key in config.json or a private tracker's passkey in a queue entry and a
// kept .torrent. Windows has no such bits and ignores it.
export const OWNER_ONLY = 0o600;

export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: OWNER_ONLY });
  await fs.rename(tmp, file);
}
