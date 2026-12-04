import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, type User } from "../src/store.js";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "store-test-"));
  file = join(dir, "nested", "db.json");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const user = (id: string): User => ({
  id,
  email: `${id}@example.com`,
  name: id,
  passwordHash: "hash",
  createdAt: "2026-01-01T00:00:00.000Z",
});

describe("file store", () => {
  it("returns empty data when the file does not exist yet", async () => {
    expect(await createStore(file).read()).toEqual({ users: [], groups: [], expenses: [], payments: [] });
  });

  it("loads a file saved before payments existed", async () => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(dir, "nested"), { recursive: true });
    await writeFile(file, JSON.stringify({ users: [user("alice")], groups: [], expenses: [] }));
    const data = await createStore(file).read();
    expect(data.payments).toEqual([]);
    expect(data.users).toHaveLength(1);
  });

  it("persists updates to disk so a new store sees them", async () => {
    await createStore(file).update((data) => {
      data.users.push(user("alice"));
    });
    const reloaded = await createStore(file).read();
    expect(reloaded.users.map((u) => u.id)).toEqual(["alice"]);
  });

  it("returns the value produced by the update function", async () => {
    const result = await createStore(file).update((data) => {
      data.users.push(user("bob"));
      return data.users.length;
    });
    expect(result).toBe(1);
  });

  it("keeps money amounts exactly as decimal strings", async () => {
    const store = createStore(file);
    await store.update((data) => {
      data.expenses.push({
        id: "e1", groupId: "g1", description: "Hotel", paidBy: "alice",
        amount: "0.10", currency: "USD", baseAmount: "8.30",
        participantIds: ["alice"], createdBy: "alice", createdAt: "2026-01-01T00:00:00.000Z",
      });
    });
    const raw = await readFile(file, "utf8");
    expect(raw).toContain('"amount": "0.10"');
    expect((await store.read()).expenses[0].baseAmount).toBe("8.30");
  });

  it("does not lose any writes when updates run concurrently", async () => {
    const store = createStore(file);
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        store.update((data) => {
          data.users.push(user(`u${i}`));
        }),
      ),
    );
    expect((await store.read()).users).toHaveLength(25);
  });

  it("writes nothing if the update function throws, and keeps working afterwards", async () => {
    const store = createStore(file);
    await store.update((data) => {
      data.users.push(user("alice"));
    });
    await expect(
      store.update((data) => {
        data.users.push(user("ghost"));
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await store.update((data) => {
      data.users.push(user("bob"));
    });
    expect((await store.read()).users.map((u) => u.id)).toEqual(["alice", "bob"]);
  });

  it("leaves no temporary files behind", async () => {
    const store = createStore(file);
    await store.update((data) => {
      data.users.push(user("alice"));
    });
    expect(await readdir(join(dir, "nested"))).toEqual(["db.json"]);
  });
});
