/**
 * Fills data/db.json with demo data: users, groups, expenses and payments.
 *
 *   npm run seed
 *
 * Everything goes through the real API (in-process), so passwords are hashed,
 * currencies are converted and all validation rules apply. The existing
 * db.json is backed up to data/db.backup-<time>.json first.
 *
 * Every demo user's password is: password123
 */
import { copyFile, rm, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";
import { loadRates } from "../src/rates.js";

const DB_PATH = fileURLToPath(new URL("../data/db.json", import.meta.url));
const PASSWORD = "password123";

// ---------- Start a throwaway instance of the app on a free port ----------
if (await access(DB_PATH).then(() => true, () => false)) {
  const backup = DB_PATH.replace("db.json", `db.backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  await copyFile(DB_PATH, backup);
  console.log(`Backed up existing data to ${backup}`);
  await rm(DB_PATH);
}
const app = createApp({ store: createStore(DB_PATH), rates: loadRates(), jwtSecret: "seed-only" });
const server = app.listen(0);
const base = `http://localhost:${(server.address() as AddressInfo).port}/api`;

type User = { id: string; name: string; email: string; token: string };

async function call(path: string, method: string, body?: object, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`${method} ${path} failed (${res.status}): ${data?.error}`);
  return data;
}

async function createUser(name: string): Promise<User> {
  const email = `${name.toLowerCase()}@example.com`;
  await call("/auth/register", "POST", { name, email, password: PASSWORD });
  const { token, user } = await call("/auth/login", "POST", { email, password: PASSWORD });
  return { ...user, token };
}

async function createGroup(owner: User, name: string, baseCurrency: string, others: User[]) {
  const group = await call("/groups", "POST", { name, baseCurrency }, owner.token);
  for (const u of others) await call(`/groups/${group.id}/members`, "POST", { email: u.email }, owner.token);
  return group.id as string;
}

/** Adds an expense, recorded by the person who paid. */
function expense(groupId: string, paidBy: User, description: string, amount: string, currency: string, date: string, among: User[]) {
  return call(`/groups/${groupId}/expenses`, "POST", {
    description, amount, currency, date, paidBy: paidBy.id, participantIds: among.map((u) => u.id),
  }, paidBy.token);
}

/** Records a settle-up payment, recorded by the payer. */
function payment(groupId: string, from: User, to: User, amount: string) {
  return call(`/groups/${groupId}/payments`, "POST", { from: from.id, to: to.id, amount }, from.token);
}

// ---------- Users ----------
const mahak = await createUser("Mahak");
const john = await createUser("John");
const riya = await createUser("Riya");
const arjun = await createUser("Arjun");
const sara = await createUser("Sara");

// ---------- 1. Europe Trip: multi-currency, people still owe money ----------
const europe = await createGroup(mahak, "Europe Trip 2026", "INR", [john, riya, arjun]);
const all4 = [mahak, john, riya, arjun];
await expense(europe, mahak, "Flights Delhi → Paris", "184000", "INR", "2026-10-02", all4);
await expense(europe, john, "Hotel in Paris (3 nights)", "690", "EUR", "2026-10-05", all4);
await expense(europe, riya, "Louvre tickets", "66", "EUR", "2026-10-06", [mahak, riya, arjun]);
await expense(europe, arjun, "Dinner at Le Marais", "148.50", "EUR", "2026-10-06", all4);
await expense(europe, john, "Train Paris → Rome", "236", "EUR", "2026-10-08", all4);
await expense(europe, riya, "Colosseum tour", "120", "USD", "2026-10-09", all4);
await expense(europe, mahak, "Gelato", "18", "EUR", "2026-10-09", [mahak, riya]);
await expense(europe, arjun, "Airport taxi", "2400", "INR", "2026-10-12", [mahak, john, arjun]);
await payment(europe, riya, mahak, "5000"); // a partial payment

// ---------- 2. Flat 4B: monthly shared costs, partly settled ----------
const flat = await createGroup(riya, "Flat 4B", "INR", [mahak, sara]);
const flatmates = [mahak, riya, sara];
await expense(flat, riya, "November rent", "54000", "INR", "2026-11-01", flatmates);
await expense(flat, mahak, "Electricity bill", "3150", "INR", "2026-11-10", flatmates);
await expense(flat, sara, "Groceries – BigBasket", "2875.40", "INR", "2026-11-14", flatmates);
await expense(flat, mahak, "Wi-Fi (Nov)", "999", "INR", "2026-11-18", flatmates);
await expense(flat, sara, "Cleaning supplies", "640", "INR", "2026-11-25", [riya, sara]);
await expense(flat, riya, "December rent", "54000", "INR", "2026-12-01", flatmates);
await payment(flat, mahak, riya, "18000");

// ---------- 3. NYC Weekend: USD group, fully settled ----------
const nyc = await createGroup(john, "NYC Weekend", "USD", [mahak]);
await expense(nyc, john, "Hotel in Manhattan", "420", "USD", "2026-09-12", [mahak, john]);
await expense(nyc, mahak, "Broadway tickets", "260", "USD", "2026-09-13", [mahak, john]);
await expense(nyc, mahak, "Dinner in Brooklyn", "7400", "INR", "2026-09-13", [mahak, john]);
const { settlements } = await call(`/groups/${nyc}/balances`, "GET", undefined, mahak.token);
const people: Record<string, User> = { [mahak.id]: mahak, [john.id]: john };
for (const s of settlements) await payment(nyc, people[s.from], people[s.to], s.amount);

// ---------- Summary ----------
for (const [name, id] of [["Europe Trip 2026", europe], ["Flat 4B", flat], ["NYC Weekend", nyc]]) {
  const b = await call(`/groups/${id}/balances`, "GET", undefined, mahak.token);
  console.log(`\n${name} (${b.baseCurrency})`);
  for (const x of b.balances) console.log(`  ${x.name.padEnd(6)} ${x.amount.padStart(10)}`);
  for (const s of b.settlements) console.log(`  → ${s.fromName} pays ${s.toName} ${s.amount}`);
  if (!b.settlements.length) console.log("  ✓ everyone settled up");
}
console.log(`\nDemo users (password "${PASSWORD}"): ${[mahak, john, riya, arjun, sara].map((u) => u.email).join(", ")}`);
server.close();
