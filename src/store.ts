import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export type User = {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
};

export type Group = {
  id: string;
  name: string;
  baseCurrency: string;
  memberIds: string[];
  /** People who left or were removed. Their past expenses still reference them. */
  formerMemberIds?: string[];
  /** The owner: the creator, or the next member if the owner leaves. */
  createdBy: string;
  createdAt: string;
};

/** Money is stored as decimal strings (e.g. "120.50") so no precision is lost. */
export type Expense = {
  id: string;
  groupId: string;
  description: string;
  /** The day the expense happened (YYYY-MM-DD). Older records may not have it. */
  date?: string;
  paidBy: string;
  amount: string;
  currency: string;
  /** Amount converted into the group's base currency when the expense was added. */
  baseAmount: string;
  participantIds: string[];
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
};

/** A recorded settle-up payment, in the group's base currency. */
export type Payment = {
  id: string;
  groupId: string;
  from: string;
  to: string;
  amount: string;
  createdBy: string;
  createdAt: string;
};

export type Data = { users: User[]; groups: Group[]; expenses: Expense[]; payments: Payment[] };

export type Store = {
  read(): Promise<Data>;
  /** Runs fn on the latest data and saves the result. Updates run one at a time. */
  update<T>(fn: (data: Data) => T): Promise<T>;
};

const emptyData = (): Data => ({ users: [], groups: [], expenses: [], payments: [] });

export function createStore(filePath: string): Store {
  // Chain of pending updates: each one waits for the previous to finish,
  // so two requests can never overwrite each other's changes.
  let queue: Promise<unknown> = Promise.resolve();

  async function read(): Promise<Data> {
    try {
      // Spread over empty data so files saved by older versions get any new collections.
      return { ...emptyData(), ...(JSON.parse(await readFile(filePath, "utf8")) as Partial<Data>) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyData();
      throw err;
    }
  }

  async function write(data: Data): Promise<void> {
    // Write to a temp file then rename: the rename is atomic, so a crash
    // mid-write can never leave a half-written db.json.
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2));
    await rename(tmp, filePath);
  }

  function update<T>(fn: (data: Data) => T): Promise<T> {
    const run = queue.then(async () => {
      const data = await read();
      const result = fn(data); // if this throws, nothing is written
      await write(data);
      return result;
    });
    queue = run.catch(() => undefined); // a failed update must not block later ones
    return run;
  }

  return { read, update };
}
