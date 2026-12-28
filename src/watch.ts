import { stat } from "node:fs/promises";

/** What a file looks like now. A file that isn't there has a look too, so making it counts as a change. */
async function look(file: string): Promise<string> {
  const info = await stat(file).catch(() => undefined);
  return info ? `${info.mtimeMs} ${info.size}` : "none";
}

/**
 * Wait until one of the files changes, is made or is deleted, and give the ones that did. `list` is asked again each time, so a
 * new test file is seen. A file saved after `since`, while the last run was still going, counts at once.
 *
 * The files are looked at a few times a second instead of with fs.watch, which misses editors that save by putting a
 * new file in the old one's place, and works differently on every system. These are a handful of files, not a whole project.
 */
export async function nextChange(list: () => Promise<string[]>, since: number, every = 300): Promise<string[]> {
  const before = new Map<string, string>();
  const changed = new Set<string>();
  for (const file of await list()) {
    const now = await look(file);
    before.set(file, now);
    if (Number(now.split(" ")[0]) > since) changed.add(file);
  }
  for (;;) {
    await new Promise((done) => setTimeout(done, every));
    let moved = false;
    const files = await list();
    for (const file of new Set([...before.keys(), ...files])) {
      const now = await look(file);
      if (now === before.get(file)) continue;
      before.set(file, now);
      changed.add(file);
      moved = true;
    }
    // "save all" writes several files, one after the other: wait until they are quiet
    if (changed.size && !moved) return [...changed].sort();
  }
}
