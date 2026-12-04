import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, signUp, as, makeGroup, RATES, type App } from "./helpers.js";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";

let app: App;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  ({ app, cleanup } = await setup());
});
afterEach(() => cleanup());

describe("input limits", () => {
  const register = (body: object) =>
    request(app).post("/api/auth/register").send({ name: "A", email: "a@example.com", password: "password123", ...body });

  it("rejects overly long names and emails", async () => {
    expect((await register({ name: "x".repeat(51) })).body.error).toMatch(/name/i);
    expect((await register({ email: `${"x".repeat(250)}@example.com` })).body.error).toMatch(/email/i);
  });

  it("rejects passwords longer than 72 bytes (bcrypt would silently ignore the rest)", async () => {
    const res = await register({ password: "é".repeat(37) }); // 74 bytes
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/password/i);
  });

  it("rejects long group names, descriptions and huge amounts", async () => {
    const alice = await signUp(app, "Alice");
    expect((await as(app, alice).post("/api/groups", { name: "x".repeat(61), baseCurrency: "INR" })).status).toBe(400);

    const id = await makeGroup(app, alice, []);
    const base = { description: "Hotel", paidBy: alice.id, amount: "100", currency: "INR", participantIds: [alice.id] };
    const long = await as(app, alice).post(`/api/groups/${id}/expenses`, { ...base, description: "x".repeat(101) });
    expect(long.status).toBe(400);
    expect(long.body.error).toMatch(/description/i);

    const huge = await as(app, alice).post(`/api/groups/${id}/expenses`, { ...base, amount: "1000000000.01" });
    expect(huge.status).toBe(400);
    expect(huge.body.error).toMatch(/too large/i);
  });

  it("rejects a huge payment amount", async () => {
    const alice = await signUp(app, "Alice");
    const bob = await signUp(app, "Bob");
    const id = await makeGroup(app, alice, [bob]);
    const res = await as(app, alice).post(`/api/groups/${id}/payments`, { from: bob.id, to: alice.id, amount: "9999999999" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too large/i);
  });
});

describe("error responses", () => {
  it("returns 413 JSON for a request body that is too large", async () => {
    const res = await request(app).post("/api/auth/register").send({ name: "x".repeat(200_000) });
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/too large/i);
  });

  it("returns 404 JSON for unknown API routes", async () => {
    const res = await request(app).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found" });
  });

  it("returns 400 for malformed JSON", async () => {
    const res = await request(app).post("/api/auth/login").set("Content-Type", "application/json").send("{bad");
    expect(res.status).toBe(400);
  });
});

describe("security headers", () => {
  it("sets basic headers and hides the framework", async () => {
    const res = await request(app).get("/api/currencies");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });
});

describe("login rate limiting", () => {
  let limited: App;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ratelimit-"));
    limited = createApp({
      store: createStore(join(dir, "db.json")), rates: RATES, jwtSecret: "s", bcryptRounds: 4,
      loginLimit: { maxAttempts: 3, windowMs: 60_000 },
    });
    await request(limited).post("/api/auth/register").send({ name: "A", email: "a@example.com", password: "password123" });
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const login = (password: string) => request(limited).post("/api/auth/login").send({ email: "a@example.com", password });

  it("blocks further attempts after too many failures, even with the right password", async () => {
    for (let i = 0; i < 3; i++) expect((await login("wrong-pass")).status).toBe(401);
    const blocked = await login("password123");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/too many/i);
  });

  it("a successful login resets the counter", async () => {
    await login("wrong-pass");
    await login("wrong-pass");
    expect((await login("password123")).status).toBe(200);
    await login("wrong-pass");
    await login("wrong-pass");
    expect((await login("password123")).status).toBe(200);
  });
});
