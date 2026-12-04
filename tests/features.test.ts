import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setup, signUp, as, makeGroup, type App } from "./helpers.js";

let app: App;
let cleanup: () => Promise<void>;
let alice: Awaited<ReturnType<typeof signUp>>;
let bob: Awaited<ReturnType<typeof signUp>>;
let groupId: string;

beforeEach(async () => {
  ({ app, cleanup } = await setup());
  alice = await signUp(app, "Alice");
  bob = await signUp(app, "Bob");
  groupId = await makeGroup(app, alice, [bob]);
});
afterEach(() => cleanup());

const expense = (extra: object = {}) => ({
  description: "Lunch", paidBy: alice.id, amount: "100", currency: "INR", participantIds: [alice.id, bob.id], ...extra,
});
const add = (extra: object = {}) => as(app, alice).post(`/api/groups/${groupId}/expenses`, expense(extra));

describe("expense date", () => {
  it("stores the date the expense happened", async () => {
    expect((await add({ date: "2026-11-20" })).body.date).toBe("2026-11-20");
  });

  it("defaults to today", async () => {
    expect((await add()).body.date).toBe(new Date().toLocaleDateString("en-CA"));
  });

  it.each(["2026-02-30", "20-11-2026", "yesterday", "2026-1-5", 20261120])("rejects %j", async (date) => {
    const res = await add({ date });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/date/i);
  });

  it("lists expenses by date, oldest first", async () => {
    await add({ description: "Later", date: "2026-11-25" });
    await add({ description: "Earlier", date: "2026-11-20" });
    const res = await as(app, bob).get(`/api/groups/${groupId}/expenses`);
    expect(res.body.map((e: { description: string }) => e.description)).toEqual(["Earlier", "Later"]);
  });

  it("can be changed when editing", async () => {
    const id = (await add({ date: "2026-11-20" })).body.id;
    const res = await as(app, alice).put(`/api/groups/${groupId}/expenses/${id}`, expense({ date: "2026-11-21" }));
    expect(res.body.date).toBe("2026-11-21");
  });
});

describe("group list includes your balance", () => {
  it("shows each user their own balance in every group", async () => {
    await add(); // Alice paid 100 for both: Alice +50, Bob -50
    const forAlice = (await as(app, alice).get("/api/groups")).body;
    const forBob = (await as(app, bob).get("/api/groups")).body;
    expect(forAlice[0].myBalance).toBe("50.00");
    expect(forBob[0].myBalance).toBe("-50.00");
  });
});
