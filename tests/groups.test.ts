import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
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

const as = (user: { token: string }) => ({
  get: (url: string) => request(app).get(url).set("Authorization", `Bearer ${user.token}`),
  post: (url: string, body: object) =>
    request(app).post(url).set("Authorization", `Bearer ${user.token}`).send(body),
});

async function createGroup(baseCurrency = "INR") {
  const res = await as(alice).post("/api/groups", { name: "Europe Trip", baseCurrency });
  return res.body.id as string;
}

describe("currencies", () => {
  it("lists the supported currencies", async () => {
    const res = await request(app).get("/api/currencies");
    expect(res.body).toEqual(["INR", "USD", "EUR"]);
  });
});

describe("groups", () => {
  it("requires login", async () => {
    expect((await request(app).post("/api/groups").send({ name: "x", baseCurrency: "INR" })).status).toBe(401);
    expect((await request(app).get("/api/groups")).status).toBe(401);
  });

  it("creates a group with the creator as the first member", async () => {
    const res = await as(alice).post("/api/groups", { name: "Europe Trip", baseCurrency: "INR" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: "Europe Trip",
      baseCurrency: "INR",
      members: [{ id: alice.id, name: "Alice", email: "alice@example.com" }],
    });
  });

  it.each([
    [{ baseCurrency: "INR" }, /name/i],
    [{ name: "Trip", baseCurrency: "XYZ" }, /currency/i],
    [{ name: "Trip" }, /currency/i],
  ])("rejects invalid group %j", async (body, message) => {
    const res = await as(alice).post("/api/groups", body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(message);
  });

  it("lists only the groups the user belongs to", async () => {
    await createGroup();
    await as(bob).post("/api/groups", { name: "Bob's Group", baseCurrency: "USD" });
    const res = await as(alice).get("/api/groups");
    expect(res.body.map((g: { name: string }) => g.name)).toEqual(["Europe Trip"]);
  });

  it("adds a registered user as a member by email", async () => {
    const id = await createGroup();
    const res = await as(alice).post(`/api/groups/${id}/members`, { email: "BOB@example.com" });
    expect(res.status).toBe(201);
    expect(res.body.members.map((m: { name: string }) => m.name)).toEqual(["Alice", "Bob"]);
    // Bob can now see the group
    expect((await as(bob).get(`/api/groups/${id}`)).status).toBe(200);
  });

  it("rejects adding an unknown email or an existing member", async () => {
    const id = await createGroup();
    expect((await as(alice).post(`/api/groups/${id}/members`, { email: "nobody@example.com" })).status).toBe(404);
    expect((await as(alice).post(`/api/groups/${id}/members`, { email: "alice@example.com" })).status).toBe(409);
  });

  it("blocks non-members from seeing or changing a group", async () => {
    const id = await createGroup();
    expect((await as(bob).get(`/api/groups/${id}`)).status).toBe(403);
    expect((await as(bob).post(`/api/groups/${id}/members`, { email: "charlie@example.com" })).status).toBe(403);
    expect((await as(bob).get(`/api/groups/${id}/expenses`)).status).toBe(403);
  });

  it("returns 404 for a group that does not exist", async () => {
    expect((await as(alice).get("/api/groups/does-not-exist")).status).toBe(404);
  });
});

describe("expenses", () => {
  let groupId: string;

  beforeEach(async () => {
    groupId = await createGroup("INR");
    await as(alice).post(`/api/groups/${groupId}/members`, { email: "bob@example.com" });
    await as(alice).post(`/api/groups/${groupId}/members`, { email: "charlie@example.com" });
  });

  const hotel = () => ({
    description: "Hotel",
    paidBy: alice.id,
    amount: "120",
    currency: "USD",
    participantIds: [alice.id, bob.id, charlie.id],
  });

  it("adds an expense and stores the amount converted to the base currency", async () => {
    const res = await as(bob).post(`/api/groups/${groupId}/expenses`, hotel());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      description: "Hotel",
      paidBy: alice.id,
      amount: "120.00",
      currency: "USD",
      baseAmount: "9960.00",
      participantIds: [alice.id, bob.id, charlie.id],
      createdBy: bob.id,
    });
  });

  it("includes each participant's share in the base currency", async () => {
    const res = await as(alice).post(`/api/groups/${groupId}/expenses`, { ...hotel(), amount: "100", currency: "INR" });
    expect(res.body.shares).toEqual([
      { userId: alice.id, amount: "33.34" },
      { userId: bob.id, amount: "33.33" },
      { userId: charlie.id, amount: "33.33" },
    ]);
    const listed = await as(alice).get(`/api/groups/${groupId}/expenses`);
    expect(listed.body[0].shares).toEqual(res.body.shares);
  });

  it("lists the group's expenses in the order they were added", async () => {
    await as(alice).post(`/api/groups/${groupId}/expenses`, hotel());
    await as(alice).post(`/api/groups/${groupId}/expenses`, { ...hotel(), description: "Dinner", amount: "3000", currency: "INR" });
    const res = await as(charlie).get(`/api/groups/${groupId}/expenses`);
    expect(res.body.map((e: { description: string }) => e.description)).toEqual(["Hotel", "Dinner"]);
  });

  it("keeps decimal amounts exact", async () => {
    const res = await as(alice).post(`/api/groups/${groupId}/expenses`, { ...hotel(), amount: "0.10", currency: "EUR" });
    expect(res.body).toMatchObject({ amount: "0.10", baseAmount: "9.00" });
  });

  it.each([
    [{ description: "" }, /description/i],
    [{ amount: "-5" }, /amount/i],
    [{ amount: "0" }, /amount/i],
    [{ amount: "abc" }, /amount/i],
    [{ amount: "10.555" }, /amount/i],
    [{ currency: "XYZ" }, /currency/i],
    [{ participantIds: [] }, /participant/i],
  ])("rejects invalid expense %j", async (override, message) => {
    const res = await as(alice).post(`/api/groups/${groupId}/expenses`, { ...hotel(), ...override });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(message);
  });

  it("rejects duplicate participants", async () => {
    const res = await as(alice).post(`/api/groups/${groupId}/expenses`, { ...hotel(), participantIds: [bob.id, bob.id] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/duplicate/i);
  });

  it("rejects an amount that becomes zero after conversion", async () => {
    // A USD group: 0.01 INR = 0.00012 USD -> rounds to 0.00
    const usdGroup = (await as(alice).post("/api/groups", { name: "US", baseCurrency: "USD" })).body.id;
    const res = await as(alice).post(`/api/groups/${usdGroup}/expenses`, {
      description: "Gum", paidBy: alice.id, amount: "0.01", currency: "INR", participantIds: [alice.id],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too small/i);
  });

  it("requires the payer and all participants to be group members", async () => {
    const outsider = await signUp(app, "Dave");
    const badPayer = await as(alice).post(`/api/groups/${groupId}/expenses`, { ...hotel(), paidBy: outsider.id });
    const badParticipant = await as(alice).post(`/api/groups/${groupId}/expenses`, {
      ...hotel(),
      participantIds: [alice.id, outsider.id],
    });
    expect(badPayer.status).toBe(400);
    expect(badPayer.body.error).toMatch(/member/i);
    expect(badParticipant.status).toBe(400);
    expect(badParticipant.body.error).toMatch(/member/i);
  });

  it("blocks non-members from adding expenses", async () => {
    const outsider = await signUp(app, "Dave");
    expect((await as(outsider).post(`/api/groups/${groupId}/expenses`, hotel())).status).toBe(403);
  });
});
