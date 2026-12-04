import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";

export const RATES = { INR: "1", USD: "83", EUR: "90" };
export const JWT_SECRET = "test-secret";

/** A fresh app backed by its own temporary db file. */
export async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "api-test-"));
  const dbPath = join(dir, "db.json");
  const store = createStore(dbPath);
  const app = createApp({ store, rates: RATES, jwtSecret: JWT_SECRET, bcryptRounds: 4 });
  return {
    app,
    store,
    dbPath,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

export type App = Awaited<ReturnType<typeof setup>>["app"];

/** Registers + logs in a user, returns their id and token. */
export async function signUp(app: App, name: string) {
  const email = `${name.toLowerCase()}@example.com`;
  const password = "password123";
  const reg = await request(app).post("/api/auth/register").send({ name, email, password });
  const login = await request(app).post("/api/auth/login").send({ email, password });
  return { id: reg.body.id as string, email, token: login.body.token as string };
}

type SignedUp = Awaited<ReturnType<typeof signUp>>;

/** Makes requests as the given user. */
export const as = (app: App, user: { token: string }) => {
  const auth = (r: request.Test) => r.set("Authorization", `Bearer ${user.token}`);
  return {
    get: (url: string) => auth(request(app).get(url)),
    post: (url: string, body: object) => auth(request(app).post(url)).send(body),
    put: (url: string, body: object) => auth(request(app).put(url)).send(body),
    del: (url: string) => auth(request(app).delete(url)),
  };
};

/** Creates a group owned by `owner` with everyone else added. Returns the group id. */
export async function makeGroup(app: App, owner: SignedUp, others: SignedUp[], baseCurrency = "INR") {
  const id = (await as(app, owner).post("/api/groups", { name: "Trip", baseCurrency })).body.id as string;
  for (const u of others) await as(app, owner).post(`/api/groups/${id}/members`, { email: u.email });
  return id;
}
