import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { documentSchema, emptyDocument, type OrgDocument } from "../shared/model";

const FILE = "organizations.json";
const MAX_BYTES = 4_000_000;

/** Only the host-provided plugin directory is used; no client path ever reaches the file system. */
export function createStore(root: string) {
  const file = path.join(root, FILE);
  let queue: Promise<unknown> = Promise.resolve();

  async function ensureRoot() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("ORG_STORAGE_UNSAFE: Storage directory is not a regular directory.");
  }

  async function read(): Promise<OrgDocument> {
    await ensureRoot();
    let raw: string;
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BYTES)
        throw new Error(
          "ORG_STORAGE_INVALID: The Organization file is not a regular file or is too large. It was left as it is.",
        );
      raw = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyDocument();
      throw error;
    }
    try {
      return documentSchema.parse(JSON.parse(raw));
    } catch (cause) {
      // A damaged file is reported and kept; it is never replaced by an empty one.
      throw new Error(
        "ORG_STORAGE_INVALID: The Organization file could not be read. It was left as it is.",
        { cause },
      );
    }
  }

  async function write(doc: OrgDocument) {
    const body = JSON.stringify(documentSchema.parse(doc));
    const temp = path.join(root, `.${FILE}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, body, { mode: 0o600, flag: "wx" });
      await rename(temp, file);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }

  /** Changes run one at a time, so two Bots reporting together cannot lose each other's write. */
  function update<T>(change: (doc: OrgDocument) => T): Promise<T> {
    const run = queue.then(async () => {
      const doc = structuredClone(await read());
      const result = change(doc);
      doc.revision += 1;
      await write(doc);
      return result;
    });
    queue = run.catch(() => undefined);
    return run;
  }

  return { read: () => queue.then(read, read), update };
}

export type Store = ReturnType<typeof createStore>;
