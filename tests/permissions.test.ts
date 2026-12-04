import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setup, signUp, as, makeGroup, type App } from "./helpers.js";

let app: App;
let cleanup: () => Promise<void>;
let alice: Awaited<ReturnType<typeof signUp>>;
let bob: Awaited<ReturnType<typeof signUp>>;
let charlie: Awaited<ReturnType<typeof signUp>>;
let groupId: string;

beforeEach(async () => {
  ({ app, cleanup } = await setup());
  alice = await signUp(app, "Alice");
  bob = await signUp(app, "Bob");
  charlie = await signUp(app, "Charlie");
  groupId = await makeGroup(app, alice, [bob, charlie]);
});
afterEach(() => cleanup());

const balancesOf = async (user = alice) =>
  (await as(app, user).get(`/api/groups/${groupId}/balances`)).body.balances.map((b: { amount: string }) => b.amount);

describe("who can record a payment", () => {
  const pay = (user: typeof alice, body: object) => as(app, user).post(`/api/groups/${groupId}/payments`, body);

  it("the payer can record it", async () => {
    expect((await pay(bob, { from: bob.id, to: alice.id, amount: "10" })).status).toBe(201);
  });

  it("the receiver can record it", async () => {
    expect((await pay(alice, { from: bob.id, to: alice.id, amount: "10" })).status).toBe(201);
  });

  it("nobody else can record it", async () => {
    const res = await pay(alice, { from: bob.id, to: charlie.id, amount: "10" });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/only record payments you made or received/i);
  });

  it("asks for both people when they are missing", async () => {
    const res = await pay(alice, { amount: "10" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/who paid and who received/i);
  });
});

describe("deleting a payment", () => {
  let paymentId: string;
  beforeEach(async () => {
    await as(app, alice).post(`/api/groups/${groupId}/expenses`, {
      description: "Dinner", paidBy: alice.id, amount: "300", currency: "INR", participantIds: [alice.id, bob.id, charlie.id],
    });
    paymentId = (await as(app, bob).post(`/api/groups/${groupId}/payments`, { from: bob.id, to: alice.id, amount: "100" })).body.id;
  });

  it("the payer or receiver can delete it, and balances go back", async () => {
    expect(await balancesOf()).toEqual(["100.00", "0.00", "-100.00"]);
    expect((await as(app, alice).del(`/api/groups/${groupId}/payments/${paymentId}`)).status).toBe(204);
    expect(await balancesOf()).toEqual(["200.00", "-100.00", "-100.00"]);
    expect((await as(app, alice).get(`/api/groups/${groupId}/payments`)).body).toEqual([]);
  });

  it("someone not involved cannot delete it", async () => {
    expect((await as(app, charlie).del(`/api/groups/${groupId}/payments/${paymentId}`)).status).toBe(403);
  });

  it("returns 404 for an unknown payment", async () => {
    expect((await as(app, alice).del(`/api/groups/${groupId}/payments/nope`)).status).toBe(404);
  });
});

describe("editing and deleting an expense", () => {
  let expenseId: string;
  const dinner = () => ({
    description: "Dinner", paidBy: bob.id, amount: "300", currency: "INR", participantIds: [alice.id, bob.id, charlie.id],
  });
  const url = () => `/api/groups/${groupId}/expenses/${expenseId}`;

  beforeEach(async () => {
    // Alice adds an expense that Bob paid for.
    expenseId = (await as(app, alice).post(`/api/groups/${groupId}/expenses`, dinner())).body.id;
  });

  it("the person who added it can edit it, and balances follow", async () => {
    const res = await as(app, alice).put(url(), { ...dinner(), description: "Dinner (fixed)", amount: "10", currency: "USD", participantIds: [alice.id, bob.id] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: expenseId, description: "Dinner (fixed)", amount: "10.00", currency: "USD", baseAmount: "830.00",
      createdBy: alice.id, updatedAt: expect.any(String),
    });
    expect(res.body.shares).toEqual([
      { userId: alice.id, amount: "415.00" },
      { userId: bob.id, amount: "415.00" },
    ]);
    expect(await balancesOf()).toEqual(["-415.00", "415.00", "0.00"]);
  });

  it("the person who paid can edit it too", async () => {
    expect((await as(app, bob).put(url(), { ...dinner(), amount: "150" })).status).toBe(200);
  });

  it("other members cannot edit or delete it", async () => {
    const edit = await as(app, charlie).put(url(), { ...dinner(), amount: "1" });
    expect(edit.status).toBe(403);
    expect(edit.body.error).toMatch(/added or paid/i);
    expect((await as(app, charlie).del(url())).status).toBe(403);
  });

  it("validates edits like new expenses", async () => {
    const res = await as(app, alice).put(url(), { ...dinner(), amount: "-1" });
    expect(res.status).toBe(400);
  });

  it("deleting removes it from the list and from balances", async () => {
    expect((await as(app, bob).del(url())).status).toBe(204);
    expect((await as(app, alice).get(`/api/groups/${groupId}/expenses`)).body).toEqual([]);
    expect(await balancesOf()).toEqual(["0.00", "0.00", "0.00"]);
  });

  it("returns 404 for an unknown expense", async () => {
    expect((await as(app, alice).put(`/api/groups/${groupId}/expenses/nope`, dinner())).status).toBe(404);
    expect((await as(app, alice).del(`/api/groups/${groupId}/expenses/nope`)).status).toBe(404);
  });

  it("cannot reach an expense through a different group", async () => {
    const otherGroup = await makeGroup(app, alice, []);
    expect((await as(app, alice).del(`/api/groups/${otherGroup}/expenses/${expenseId}`)).status).toBe(404);
  });
});
