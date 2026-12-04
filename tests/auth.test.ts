import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFile } from "node:fs/promises";
import request from "supertest";
import jwt from "jsonwebtoken";
import { setup, signUp, JWT_SECRET, type App } from "./helpers.js";

let app: App;
let dbPath: string;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  ({ app, dbPath, cleanup } = await setup());
});
afterEach(() => cleanup());

const register = (body: object) => request(app).post("/api/auth/register").send(body);
const login = (body: object) => request(app).post("/api/auth/login").send(body);

describe("POST /api/auth/register", () => {
  it("creates a user and never returns the password hash", async () => {
    const res = await register({ name: "Alice", email: "alice@example.com", password: "password123" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: expect.any(String), name: "Alice", email: "alice@example.com" });
  });

  it("stores a hashed password, not the plain text", async () => {
    await register({ name: "Alice", email: "alice@example.com", password: "password123" });
    const raw = await readFile(dbPath, "utf8");
    expect(raw).not.toContain("password123");
    expect(raw).toContain('"passwordHash"');
  });

  it("normalises email to lowercase and trims it", async () => {
    const res = await register({ name: "Alice", email: "  Alice@Example.COM ", password: "password123" });
    expect(res.body.email).toBe("alice@example.com");
  });

  it("rejects a duplicate email, ignoring case", async () => {
    await register({ name: "Alice", email: "alice@example.com", password: "password123" });
    const res = await register({ name: "Other", email: "ALICE@example.com", password: "password123" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already/i);
  });

  it.each([
    [{ email: "a@example.com", password: "password123" }, /name/i],
    [{ name: "A", email: "not-an-email", password: "password123" }, /email/i],
    [{ name: "A", password: "password123" }, /email/i],
    [{ name: "A", email: "a@example.com", password: "short" }, /password/i],
    [{ name: "A", email: "a@example.com" }, /password/i],
  ])("rejects invalid input %j", async (body, message) => {
    const res = await register(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(message);
  });
});

describe("POST /api/auth/login", () => {
  beforeEach(async () => {
    await register({ name: "Alice", email: "alice@example.com", password: "password123" });
  });

  it("returns a token and the user for correct credentials", async () => {
    const res = await login({ email: "Alice@example.com", password: "password123" });
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toMatchObject({ name: "Alice", email: "alice@example.com" });
  });

  it("rejects a wrong password and an unknown email with the same message", async () => {
    const wrong = await login({ email: "alice@example.com", password: "wrongpass1" });
    const unknown = await login({ email: "nobody@example.com", password: "password123" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toBe(unknown.body.error);
  });
});

describe("GET /api/auth/me", () => {
  it("returns the logged-in user", async () => {
    const alice = await signUp(app, "Alice");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${alice.token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: alice.id, name: "Alice", email: "alice@example.com" });
  });

  it("requires a token", async () => {
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
  });

  it("rejects an invalid token", async () => {
    const res = await request(app).get("/api/auth/me").set("Authorization", "Bearer nonsense");
    expect(res.status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const alice = await signUp(app, "Alice");
    const expired = jwt.sign({ sub: alice.id }, JWT_SECRET, { expiresIn: -10 });
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  it("rejects a token signed with a different secret", async () => {
    const alice = await signUp(app, "Alice");
    const forged = jwt.sign({ sub: alice.id }, "wrong-secret");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });
});
