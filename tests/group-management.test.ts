import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setup, signUp, as, makeGroup, type App } from "./helpers.js";
import type { Store } from "../src/store.js";

let app: App;
let store: Store;
let cleanup: () => Promise<void>;
let alice: Awaited<ReturnType<typeof signUp>>;
let bob: Awaited<ReturnType<typeof signUp>>;
let charlie: Awaited<ReturnType<typeof signUp>>;
let groupId: string;

beforeEach(async () => {
  ({ app, store, cleanup } = await setup());
  alice = await signUp(app, "Alice");
  bob = await signUp(app, "Bob");
  charlie = await signUp(app, "Charlie");
  groupId = await makeGroup(app, alice, [bob, charlie]); // Alice is the owner
});
afterEach(() => cleanup());

const url = (path = "") => `/api/groups/${groupId}${path}`;
/** Alice pays 300 for all three: Alice +200, Bob -100, Charlie -100. */
const dinner = () =>
  as(app, alice).post(url("/expenses"), {
    description: "Dinner", paidBy: alice.id, amount: "300", currency: "INR", participantIds: [alice.id, bob.id, charlie.id],
  });
const pay = (from: typeof bob, amount = "100") =>
  as(app, from).post(url("/payments"), { from: from.id, to: alice.id, amount });

describe("group view", () => {
  it("shows who owns the group", async () => {
    const res = await as(app, bob).get(url());
    expect(res.body.ownerId).toBe(alice.id);
    expect(res.body.formerMembers).toEqual([]);
  });
});

describe("rename group", () => {
  it("the owner can rename it", async () => {
    const res = await as(app, alice).put(url(), { name: "  Goa 2026  " });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe("Goa 2026");
    expect((await as(app, bob).get(url())).body.name).toBe("Goa 2026");
  });

  it("validates the name", async () => {
    expect((await as(app, alice).put(url(), { name: "" })).status).toBe(400);
    expect((await as(app, alice).put(url(), { name: "x".repeat(61) })).status).toBe(400);
  });

  it("other members cannot rename it", async () => {
    const res = await as(app, bob).put(url(), { name: "Mine now" });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/owner/i);
  });
});

describe("delete group", () => {
  it("the owner can delete a settled group, along with its expenses and payments", async () => {
    await dinner();
    await pay(bob);
    await pay(charlie);
    expect((await as(app, alice).del(url())).status).toBe(204);
    expect((await as(app, alice).get(url())).status).toBe(404);
    const data = await store.read();
    expect(data.groups).toEqual([]);
    expect(data.expenses).toEqual([]);
    expect(data.payments).toEqual([]);
  });

  it("refuses while someone still owes money", async () => {
    await dinner();
    const res = await as(app, alice).del(url());
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/settled up/i);
  });

  it("other members cannot delete it", async () => {
    expect((await as(app, bob).del(url())).status).toBe(403);
  });
});

describe("leave group / remove member", () => {
  it("a settled member can leave; they lose access but their name is kept", async () => {
    expect((await as(app, charlie).del(url(`/members/${charlie.id}`))).status).toBe(204);
    expect((await as(app, charlie).get("/api/groups")).body).toEqual([]);
    expect((await as(app, charlie).get(url())).status).toBe(403);
    const group = (await as(app, alice).get(url())).body;
    expect(group.members.map((m: { name: string }) => m.name)).toEqual(["Alice", "Bob"]);
    expect(group.formerMembers).toEqual([{ id: charlie.id, name: "Charlie", email: charlie.email }]);
  });

  it("cannot leave while owing or being owed money", async () => {
    await dinner();
    const owes = await as(app, bob).del(url(`/members/${bob.id}`));
    expect(owes.status).toBe(409);
    expect(owes.body.error).toBe("Bob still owes ₹100.00. Everyone must be settled up before leaving the group");
    const owed = await as(app, alice).del(url(`/members/${alice.id}`));
    expect(owed.status).toBe(409);
  });

  it("can leave after settling up, and balances still work afterwards", async () => {
    await dinner();
    await pay(bob);
    expect((await as(app, bob).del(url(`/members/${bob.id}`))).status).toBe(204);
    const res = await as(app, alice).get(url("/balances"));
    expect(res.status).toBe(200);
    expect(res.body.balances.map((b: { name: string; amount: string }) => `${b.name} ${b.amount}`)).toEqual(["Alice 100.00", "Charlie -100.00"]);
    expect(res.body.settlements).toHaveLength(1);
  });

  it("the owner can remove a settled member; others cannot", async () => {
    expect((await as(app, bob).del(url(`/members/${charlie.id}`))).status).toBe(403);
    expect((await as(app, alice).del(url(`/members/${charlie.id}`))).status).toBe(204);
  });

  it("returns 404 for someone who is not a member", async () => {
    expect((await as(app, alice).del(url("/members/nobody"))).status).toBe(404);
  });

  it("when the owner leaves, the next member becomes owner", async () => {
    expect((await as(app, alice).del(url(`/members/${alice.id}`))).status).toBe(204);
    expect((await as(app, bob).get(url())).body.ownerId).toBe(bob.id);
    expect((await as(app, bob).put(url(), { name: "Bob's trip" })).status).toBe(200);
  });

  it("the last member cannot leave and is told to delete the group", async () => {
    await as(app, alice).del(url(`/members/${charlie.id}`));
    await as(app, alice).del(url(`/members/${bob.id}`));
    const res = await as(app, alice).del(url(`/members/${alice.id}`));
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/delete the group/i);
  });

  it("a former member can be added back", async () => {
    await as(app, charlie).del(url(`/members/${charlie.id}`));
    const res = await as(app, alice).post(url("/members"), { email: charlie.email });
    expect(res.status).toBe(201);
    expect(res.body.formerMembers).toEqual([]);
    expect((await as(app, charlie).get(url())).status).toBe(200);
  });
});

describe("history involving someone who left", () => {
  let expenseId: string;
  let paymentId: string;

  beforeEach(async () => {
    expenseId = (await dinner()).body.id;
    paymentId = (await pay(charlie)).body.id;
    // Charlie is now settled (-100 + 100) and leaves.
    expect((await as(app, charlie).del(url(`/members/${charlie.id}`))).status).toBe(204);
  });

  it("their expenses can no longer be edited or deleted", async () => {
    const edit = await as(app, alice).put(url(`/expenses/${expenseId}`), {
      description: "Dinner", paidBy: alice.id, amount: "600", currency: "INR", participantIds: [alice.id, bob.id],
    });
    expect(edit.status).toBe(409);
    expect(edit.body.error).toMatch(/left the group/i);
    expect((await as(app, alice).del(url(`/expenses/${expenseId}`))).status).toBe(409);
  });

  it("their payments can no longer be deleted", async () => {
    const res = await as(app, alice).del(url(`/payments/${paymentId}`));
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/left the group/i);
  });

  it("the history still lists them", async () => {
    const expenses = (await as(app, alice).get(url("/expenses"))).body;
    expect(expenses[0].participantIds).toContain(charlie.id);
  });
});
