# Evenly: multi-currency expense splitter

A Splitwise-style app for tracking shared expenses across currencies: record who paid for what, convert everything into a group's base currency, see who owes whom, and settle up in the fewest payments.

Built for the [Multi-Currency Expense Splitter](Multi-Currency%20Expense%20Splitter.md) assignment, test-first (166 tests).

## Quick start

Requires **Node.js 22.12+** (needed by Vitest).

```bash
npm install
npm run seed     # optional: load demo users, groups and expenses
npm run dev      # http://localhost:3000
npm test         # 166 tests, < 1 second
```

Demo accounts (after `npm run seed`), all with password `password123`:
`mahak@example.com`, `john@example.com`, `riya@example.com`, `arjun@example.com`, `sara@example.com`.
Log in as **Mahak** to see all three demo groups: an unsettled multi-currency trip, a shared flat and a fully settled USD group.

## The assignment's example

Group base currency INR, with fixed rates USD→INR 83 and EUR→INR 90:

| Expense | Paid by | Amount | In INR | Split among |
|---|---|---|---|---|
| Hotel | Alice | USD 120 | 9,960 | Alice, Bob, Charlie (3,320 each) |
| Dinner | Bob | INR 3,000 | 3,000 | Alice, Bob, Charlie (1,000 each) |
| Taxi | Charlie | EUR 30 | 2,700 | Alice, Charlie (1,350 each) |

Result: Alice **+4,290**, Bob **−1,320**, Charlie **−2,970**, so **Charlie pays Alice 2,970** and **Bob pays Alice 1,320**.
This scenario is covered as a unit test ([tests/logic.test.ts](tests/logic.test.ts)) and end-to-end through the API ([tests/balances.test.ts](tests/balances.test.ts)).

## Features

- **Auth:** register and log in with email and password (bcrypt hashing, JWT sessions, login rate limiting).
- **Groups:** create a group with a base currency, add members by email, rename or delete it (owner only), leave or remove members.
- **Expenses:** amount in any supported currency, payer, date, equal split among selected members. Edit and delete.
- **Currency conversion:** every expense is converted to the group's base currency when it is saved.
- **Balances:** net position per member, with a "you owe / you are owed" view for the logged-in user.
- **Settle up:** suggested payments, simplified across the group (if Riya owes you and you owe John, Riya pays John). Recording full or partial payments.
- **Web UI:** dashboard, group page with an activity feed, pop-ups for adding expenses, settling up and group settings.

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (Node.js) | Types catch money and ID mix-ups; one language for frontend and backend |
| API | Express 5 | Small, well known; async errors are handled without wrappers |
| Money | `decimal.js` | Exact decimal arithmetic; JS floats lose cents (0.1 + 0.2 ≠ 0.3) |
| Storage | JSON file (`data/db.json`) | Required by the assignment; sits behind a small store interface so it can be swapped for a real database |
| Auth | `bcryptjs` + `jsonwebtoken` | Standard password hashing; stateless sessions need no session store |
| Frontend | Plain HTML, CSS and JS modules | No build step; the API is the focus, and the UI is a thin client |
| Tests | Vitest + Supertest | Fast unit tests, plus HTTP tests against the real Express app |

## Architecture

```
public/            Browser UI (fetch → /api)
src/
  server.ts        Entry point: config, static files, listen
  app.ts           Express app: security headers, routes, JSON errors
  auth.ts          Register, login, rate limiting, auth middleware
  groups.ts        Groups, members, expenses, payments, balances (HTTP + permission rules)
  logic.ts         Pure domain logic: parseAmount, split, convert, balances, settle
  store.ts         File storage: serialized writes, atomic save
  rates.ts         Loads fixed exchange rates from rates.json
  secret.ts        Persists a generated JWT secret when none is configured
tests/             One file per area (see Testing)
scripts/seed.ts    Demo data, created through the real API
```

**Request flow (add an expense):** the auth middleware verifies the JWT → the route checks group membership → the body is validated → `convert()` turns the amount into the base currency → `store.update()` saves it → later, `GET /balances` recomputes everything with `balances()` and `settle()`.

The money logic in `logic.ts` is pure functions with no I/O, which is what makes it easy to test exhaustively.

## Key design decisions

1. **Balances are derived, never stored.** They are recalculated from expenses and payments on every request, so editing or deleting an expense can't leave stale totals behind.
2. **Money is exact.** Amounts are `Decimal` in code and decimal strings (`"120.50"`) in JSON. Input must be a plain number with at most 2 decimal places: `decimal.js` would otherwise accept hex (`"0x10"`) and exponents (`"1e3"`).
3. **Splits always add up.** 100 ÷ 3 becomes 33.34 + 33.33 + 33.33. The split works in whole cents, and leftover cents go to the first participants, in a fixed order.
4. **Conversion happens once, when the expense is saved.** The converted amount (`baseAmount`) is stored with the expense, so balances never shift if `rates.json` changes later.
5. **Settlement is greedy with simplification.** Each person's net balance is computed, then the largest debtor is repeatedly matched with the largest creditor. This takes at most *n−1* payments and routes around the person in the middle. The true minimum number of payments is NP-hard to find, and greedy is the standard trade-off.
6. **Permissions follow who is involved:**
   - Any member can add an expense.
   - Only the person who added it, or the person who paid, can edit or delete it.
   - Only the payer or the receiver can record or delete a payment.
   - Renaming, deleting the group and removing other members are owner-only.
7. **Leaving requires a zero balance.** People who left stay in the history, shown as "(left)". Expenses and payments involving them are locked, because changing them would alter a settled balance.
8. **The file store is safe within one process.** Writes are queued so they never overwrite each other. Each save writes a temp file and renames it, so a crash can't corrupt `db.json`.

## API

All endpoints except register, login and currencies need `Authorization: Bearer <token>`. Errors are JSON: `{ "error": "message" }` with status 400, 401, 403, 404, 409, 413 or 429.

| Method | Path | Description |
|---|---|---|
| POST | `/api/auth/register` | `{ name, email, password }` |
| POST | `/api/auth/login` | `{ email, password }` → `{ token, user }` |
| GET | `/api/auth/me` | Current user |
| GET | `/api/currencies` | Supported currency codes |
| GET / POST | `/api/groups` | List my groups (with `myBalance`) / create `{ name, baseCurrency }` |
| GET / PUT / DELETE | `/api/groups/:id` | Details / rename (owner) / delete when settled (owner) |
| POST | `/api/groups/:id/members` | Add a registered user `{ email }` |
| DELETE | `/api/groups/:id/members/:userId` | Leave (self) or remove (owner); balance must be 0 |
| GET / POST | `/api/groups/:id/expenses` | List / add `{ description, amount, currency, paidBy, participantIds, date? }` |
| PUT / DELETE | `/api/groups/:id/expenses/:expenseId` | Edit / delete (creator or payer) |
| GET / POST | `/api/groups/:id/payments` | List / record `{ from, to, amount }` (payer or receiver) |
| DELETE | `/api/groups/:id/payments/:paymentId` | Delete (payer or receiver) |
| GET | `/api/groups/:id/balances` | `{ baseCurrency, balances[], settlements[] }` |

## Testing

Built test-first: each feature started as failing tests, then got the minimum code to pass, then a cleanup.

| File | Tests | Covers |
|---|---|---|
| `logic.test.ts` | 45 | Split rounding, conversion, balances, settlement (incl. 50 randomized cases), simplification chains, strict amount parsing |
| `groups.test.ts` | 26 | Groups, members, expenses, validation, non-member access |
| `group-management.test.ts` | 18 | Rename, delete, leave, remove, owner hand-over, locked history |
| `auth.test.ts` | 16 | Register, login, duplicate emails, invalid, expired and forged tokens |
| `balances.test.ts` | 16 | The assignment example end-to-end, payments, partial settlement |
| `permissions.test.ts` | 14 | Who can record, edit and delete payments and expenses |
| `features.test.ts` | 10 | Expense dates, per-group balance in the group list |
| `hardening.test.ts` | 10 | Length and amount limits, 413/404 JSON errors, security headers, login rate limit |
| `store.test.ts` | 8 | Persistence, 25 concurrent writes, failed updates, old file format |
| `secret.test.ts` | 3 | JWT secret file created once with owner-only permissions |

The UI was also checked end-to-end in a headless browser: the main flows and every error path (wrong password, server down, expired session, unsettled leave and others) show a clear message.

## Assumptions

- **Exchange rates are fixed** in [rates.json](rates.json) (USD 83, EUR 90, relative to INR). The spec gives no source for rates.
- **Equal splits only**, as in the spec's example.
- **Amounts have at most 2 decimal places** (so no zero-decimal currencies like JPY yet).
- **Members must register before they can be added** to a group.

## Known limitations and next steps

- **One server process only:** the file store's write queue is in memory. Production would use SQLite or Postgres behind the same `Store` interface.
- **Not built:** live exchange rates, unequal splits (exact, percentage), password reset (needs email), changing a group's base currency, and real-time updates (the page needs a refresh).
- **Login rate limiting is in memory,** so it resets when the server restarts.
- **The session token lives in `localStorage`.** That's acceptable here because the UI only inserts text content, never HTML. An httpOnly cookie would be the stronger choice.
