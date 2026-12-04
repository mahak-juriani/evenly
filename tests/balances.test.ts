import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { Decimal } from "decimal.js";
import { setup, signUp, type App } from "./helpers.js";

let app: App;
let cleanup: () => Promise<void>;
let alice: Awaited<ReturnType<typeof signUp>>;
let bob: Awaited<ReturnType<typeof signUp>>;
let charlie: Awaited<ReturnType<typeof signUp>>;

beforeEach(async () => {
  ({ app, cleanup } = await setup());
  alice = await signUp(app, "Alice");
  bob = await signUp(app, "Bob");
  charlie = await signUp(app, "Charlie");
});
afterEach(() => cleanup());

const post = (url: string, body: object) =>
  request(app).post(url).set("Authorization", `Bearer ${alice.token}`).send(body);
const get = (url: string, token = alice.token) =>
  request(app).get(url).set("Authorization", `Bearer ${token}`);

async function groupWithEveryone(baseCurrency: string) {
  const id = (await post("/api/groups", { name: "Trip", baseCurrency })).body.id;
  await post(`/api/groups/${id}/members`, { email: bob.email });
  await post(`/api/groups/${id}/members`, { email: charlie.email });
  return id as string;
}

async function addDocExpenses(groupId: string) {
  const all = [alice.id, bob.id, charlie.id];
  await post(`/api/groups/${groupId}/expenses`, { description: "Hotel", paidBy: alice.id, amount: "120", currency: "USD", participantIds: all });
  await post(`/api/groups/${groupId}/expenses`, { description: "Dinner", paidBy: bob.id, amount: "3000", currency: "INR", participantIds: all });
  await post(`/api/groups/${groupId}/expenses`, { description: "Taxi", paidBy: charlie.id, amount: "30", currency: "EUR", participantIds: [alice.id, charlie.id] });
}

describe("GET /api/groups/:id/balances", () => {
  it("returns the doc example balances and settlements", async () => {
    const id = await groupWithEveryone("INR");
    await addDocExpenses(id);

    const res = await get(`/api/groups/${id}/balances`, bob.token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      baseCurrency: "INR",
      balances: [
        { userId: alice.id, name: "Alice", amount: "4290.00" },
        { userId: bob.id, name: "Bob", amount: "-1320.00" },
        { userId: charlie.id, name: "Charlie", amount: "-2970.00" },
      ],
      settlements: [
        { from: charlie.id, fromName: "Charlie", to: alice.id, toName: "Alice", amount: "2970.00" },
        { from: bob.id, fromName: "Bob", to: alice.id, toName: "Alice", amount: "1320.00" },
      ],
    });
  });

  it("shows everyone at zero with no settlements when there are no expenses", async () => {
    const id = await groupWithEveryone("INR");
    const res = await get(`/api/groups/${id}/balances`);
    expect(res.body.balances.map((b: { amount: string }) => b.amount)).toEqual(["0.00", "0.00", "0.00"]);
    expect(res.body.settlements).toEqual([]);
  });

  it("works in a non-INR base currency and still sums to zero", async () => {
    const id = await groupWithEveryone("USD");
    await addDocExpenses(id);
    const res = await get(`/api/groups/${id}/balances`);
    expect(res.body.baseCurrency).toBe("USD");
    const sum = res.body.balances.reduce((s: Decimal, b: { amount: string }) => s.plus(b.amount), new Decimal(0));
    expect(sum.isZero()).toBe(true);
    // Hotel 120 USD + Dinner 3000 INR = 36.14 USD + Taxi 30 EUR = 32.53 USD
    // Alice: 120 - 40 (hotel) - 12.05 (dinner 36.14/3, gets a leftover cent) - 16.27 (taxi 32.53/2, leftover cent)
    expect(res.body.balances[0].amount).toBe("51.68");
  });

  it("blocks non-members", async () => {
    const id = await groupWithEveryone("INR");
    const dave = await signUp(app, "Dave");
    expect((await get(`/api/groups/${id}/balances`, dave.token)).status).toBe(403);
  });
});

describe("payments (settle up)", () => {
  let groupId: string;
  beforeEach(async () => {
    groupId = await groupWithEveryone("INR");
    await addDocExpenses(groupId);
  });

  const pay = (body: object, token = alice.token) =>
    request(app).post(`/api/groups/${groupId}/payments`).set("Authorization", `Bearer ${token}`).send(body);

  it("records a payment and returns it", async () => {
    const res = await pay({ from: bob.id, to: alice.id, amount: "1320" }, bob.token);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.any(String),
      from: bob.id,
      to: alice.id,
      amount: "1320.00",
      createdBy: bob.id,
      createdAt: expect.any(String),
    });
  });

  it("updates balances and remaining settlements", async () => {
    await pay({ from: bob.id, to: alice.id, amount: "1320" }, bob.token);
    const res = await get(`/api/groups/${groupId}/balances`);
    expect(res.body.balances.map((b: { amount: string }) => b.amount)).toEqual(["2970.00", "0.00", "-2970.00"]);
    expect(res.body.settlements).toEqual([
      { from: charlie.id, fromName: "Charlie", to: alice.id, toName: "Alice", amount: "2970.00" },
    ]);
  });

  it("supports partial payments", async () => {
    await pay({ from: charlie.id, to: alice.id, amount: "970.50" }, charlie.token);
    const res = await get(`/api/groups/${groupId}/balances`);
    expect(res.body.balances[2].amount).toBe("-1999.50");
  });

  it("clears everything once all suggested payments are recorded", async () => {
    const { settlements } = (await get(`/api/groups/${groupId}/balances`)).body;
    for (const s of settlements) await pay({ from: s.from, to: s.to, amount: s.amount });
    const res = await get(`/api/groups/${groupId}/balances`);
    expect(res.body.balances.every((b: { amount: string }) => b.amount === "0.00")).toBe(true);
    expect(res.body.settlements).toEqual([]);
  });

  it("lists recorded payments", async () => {
    await pay({ from: bob.id, to: alice.id, amount: "100" });
    await pay({ from: charlie.id, to: alice.id, amount: "200" });
    const res = await get(`/api/groups/${groupId}/payments`, charlie.token);
    expect(res.body.map((p: { amount: string }) => p.amount)).toEqual(["100.00", "200.00"]);
  });

  it.each([
    ["zero amount", () => ({ from: bob.id, to: alice.id, amount: "0" }), /amount/i],
    ["bad amount", () => ({ from: bob.id, to: alice.id, amount: "1.234" }), /amount/i],
    ["missing amount", () => ({ from: bob.id, to: alice.id }), /amount/i],
    ["paying yourself", () => ({ from: bob.id, to: bob.id, amount: "10" }), /themselves/i],
  ])("rejects %s", async (_name, body, message) => {
    const res = await pay(body());
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(message);
  });

  it("requires both people to be group members", async () => {
    const dave = await signUp(app, "Dave");
    const res = await pay({ from: dave.id, to: alice.id, amount: "10" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/member/i);
  });

  it("blocks non-members", async () => {
    const dave = await signUp(app, "Dave");
    expect((await pay({ from: bob.id, to: alice.id, amount: "10" }, dave.token)).status).toBe(403);
    expect((await get(`/api/groups/${groupId}/payments`, dave.token)).status).toBe(403);
  });
});

describe("simplified suggestions through the API", () => {
  it("Riya owes me and I owe John -> suggests only Riya pays John", async () => {
    const me = alice, riya = bob, john = charlie;
    const id = await groupWithEveryone("INR");
    await post(`/api/groups/${id}/expenses`, { description: "Riya's ticket", paidBy: me.id, amount: "100", currency: "INR", participantIds: [riya.id] });
    await post(`/api/groups/${id}/expenses`, { description: "My lunch", paidBy: john.id, amount: "100", currency: "INR", participantIds: [me.id] });

    const res = await get(`/api/groups/${id}/balances`);
    expect(res.body.balances.map((b: { amount: string }) => b.amount)).toEqual(["0.00", "-100.00", "100.00"]);
    expect(res.body.settlements).toEqual([
      { from: riya.id, fromName: "Bob", to: john.id, toName: "Charlie", amount: "100.00" },
    ]);
  });
});
