import { Router, type RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";
import { normaliseEmail, publicUser } from "./auth.js";
import { balances, convert, parseAmount, settle, split } from "./logic.js";
import type { Rates } from "./rates.js";
import type { Data, Expense, Group, Payment, Store, User } from "./store.js";

type Options = { store: Store; rates: Rates; requireAuth: RequestHandler };

const MAX_GROUP_NAME = 60;
const MAX_DESCRIPTION = 100;
const MAX_AMOUNT = 1_000_000_000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** "₹1,320.00" for messages shown to users (display only; never used for maths). */
const formatMoney = (amount: string, currency: string) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(Number(amount));

/** Today's date on the server, as YYYY-MM-DD. */
const today = () => new Date().toLocaleDateString("en-CA");

/** True for a real calendar date like 2026-11-20 (rejects 2026-02-30). */
function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Parses a user-entered amount: valid format and not absurdly large. */
function readAmount(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") throw new HttpError(400, "Amount is required");
  const amount = badRequest(() => parseAmount(value));
  if (amount.gt(MAX_AMOUNT)) throw new HttpError(400, "Amount is too large");
  return amount;
}

/** Finds a group the user belongs to, or throws 404 / 403. */
export function findMemberGroup(data: Data, groupId: string, userId: string): Group {
  const group = data.groups.find((g) => g.id === groupId);
  if (!group) throw new HttpError(404, "Group not found");
  if (!group.memberIds.includes(userId)) throw new HttpError(403, "You are not a member of this group");
  return group;
}

const groupView = (group: Group, users: User[]) => ({
  id: group.id,
  name: group.name,
  baseCurrency: group.baseCurrency,
  ownerId: group.createdBy,
  members: group.memberIds.map((id) => publicUser(users.find((u) => u.id === id)!)),
  formerMembers: (group.formerMemberIds ?? []).map((id) => publicUser(users.find((u) => u.id === id)!)),
});

function requireOwner(group: Group, userId: string) {
  if (group.createdBy !== userId) throw new HttpError(403, "Only the group owner can do this");
}

/** History that involves someone who left must stay as it is, or their settled balance would change. */
function requireCurrentMembers(group: Group, userIds: string[], what: string) {
  if (!userIds.every((id) => group.memberIds.includes(id))) {
    throw new HttpError(409, `This ${what} involves someone who left the group, so it can't be changed`);
  }
}

/** API shape of an expense, including each participant's share in the base currency. */
const expenseView = ({ groupId: _groupId, ...expense }: Expense) => ({
  ...expense,
  date: expense.date ?? expense.createdAt.slice(0, 10),
  shares: split(expense.baseAmount, expense.participantIds).map(({ id, share }) => ({
    userId: id,
    amount: share.toFixed(2),
  })),
});

const paymentView = ({ groupId: _groupId, ...payment }: Payment) => payment;

/** Converts errors thrown by the pure logic functions into 400 responses. */
function badRequest<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
}

/** Net balance per member of a group, including recorded payments. */
function groupBalances(data: Data, group: Group) {
  return balances(
    data.expenses
      .filter((e) => e.groupId === group.id)
      .map((e) => ({ paidBy: e.paidBy, amount: e.baseAmount, participants: e.participantIds })),
    group.memberIds,
    data.payments.filter((p) => p.groupId === group.id),
  );
}

export function groupsRouter({ store, rates, requireAuth }: Options): Router {
  const router = Router();
  router.use(requireAuth);
  const me = (res: { locals: Record<string, unknown> }) => res.locals.user as User;

  router.post("/", async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const baseCurrency = req.body?.baseCurrency;
    if (!name) throw new HttpError(400, "Group name is required");
    if (name.length > MAX_GROUP_NAME) throw new HttpError(400, `Group name must be at most ${MAX_GROUP_NAME} characters`);
    if (typeof baseCurrency !== "string" || !rates[baseCurrency]) {
      throw new HttpError(400, "A supported base currency is required");
    }

    const view = await store.update((data) => {
      const group: Group = {
        id: randomUUID(),
        name,
        baseCurrency,
        memberIds: [me(res).id],
        createdBy: me(res).id,
        createdAt: new Date().toISOString(),
      };
      data.groups.push(group);
      return groupView(group, data.users);
    });
    res.status(201).json(view);
  });

  router.get("/", async (_req, res) => {
    const data = await store.read();
    const userId = me(res).id;
    const mine = data.groups.filter((g) => g.memberIds.includes(userId));
    res.json(mine.map((g) => ({ ...groupView(g, data.users), myBalance: groupBalances(data, g)[userId].toFixed(2) })));
  });

  router.get("/:id", async (req, res) => {
    const data = await store.read();
    res.json(groupView(findMemberGroup(data, req.params.id, me(res).id), data.users));
  });

  router.put("/:id", async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!name) throw new HttpError(400, "Group name is required");
    if (name.length > MAX_GROUP_NAME) throw new HttpError(400, `Group name must be at most ${MAX_GROUP_NAME} characters`);
    const view = await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      requireOwner(group, me(res).id);
      group.name = name;
      return groupView(group, data.users);
    });
    res.json(view);
  });

  router.delete("/:id", async (req, res) => {
    await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      requireOwner(group, me(res).id);
      const net = groupBalances(data, group);
      if (Object.values(net).some((v) => !v.isZero())) {
        throw new HttpError(409, "Everyone must be settled up before the group can be deleted");
      }
      data.groups = data.groups.filter((g) => g !== group);
      data.expenses = data.expenses.filter((e) => e.groupId !== group.id);
      data.payments = data.payments.filter((p) => p.groupId !== group.id);
    });
    res.status(204).end();
  });

  /** Leave the group (yourself) or remove someone (owner only). Their balance must be zero. */
  router.delete("/:id/members/:userId", async (req, res) => {
    await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      const target = req.params.userId;
      if (!group.memberIds.includes(target)) throw new HttpError(404, "That person is not a member of this group");
      if (target !== me(res).id) requireOwner(group, me(res).id);
      if (group.memberIds.length === 1) {
        throw new HttpError(409, "You are the last member. Delete the group instead");
      }

      const balance = groupBalances(data, group)[target];
      if (!balance.isZero()) {
        const name = data.users.find((u) => u.id === target)?.name ?? "This member";
        const state = balance.lt(0) ? "still owes" : "is still owed";
        throw new HttpError(
          409,
          `${name} ${state} ${formatMoney(balance.abs().toFixed(2), group.baseCurrency)}. Everyone must be settled up before leaving the group`,
        );
      }

      group.memberIds = group.memberIds.filter((id) => id !== target);
      group.formerMemberIds = [...(group.formerMemberIds ?? []), target];
      if (group.createdBy === target) group.createdBy = group.memberIds[0];
    });
    res.status(204).end();
  });

  router.post("/:id/members", async (req, res) => {
    const email = normaliseEmail(req.body?.email);
    const view = await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      const user = data.users.find((u) => u.email === email);
      if (!user) throw new HttpError(404, "No registered user with this email");
      if (group.memberIds.includes(user.id)) throw new HttpError(409, "User is already a member");
      group.memberIds.push(user.id);
      group.formerMemberIds = (group.formerMemberIds ?? []).filter((id) => id !== user.id);
      return groupView(group, data.users);
    });
    res.status(201).json(view);
  });

  router.get("/:id/expenses", async (req, res) => {
    const data = await store.read();
    const group = findMemberGroup(data, req.params.id, me(res).id);
    const views = data.expenses.filter((e) => e.groupId === group.id).map(expenseView);
    // Stable sort: same-day expenses keep the order they were added in.
    res.json(views.sort((a, b) => a.date.localeCompare(b.date)));
  });

  /** Validates the body of a new or edited expense against the group. */
  function readExpense(body: Record<string, unknown>, group: Group) {
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const { paidBy, currency, participantIds } = body;
    if (!description) throw new HttpError(400, "Description is required");
    if (description.length > MAX_DESCRIPTION) {
      throw new HttpError(400, `Description must be at most ${MAX_DESCRIPTION} characters`);
    }
    const amount = readAmount(body.amount);
    const date = body.date === undefined ? today() : body.date;
    if (typeof date !== "string" || !isValidDate(date)) {
      throw new HttpError(400, "Date must be a real date in the format YYYY-MM-DD");
    }
    if (typeof currency !== "string" || !rates[currency]) {
      throw new HttpError(400, "A supported currency is required");
    }
    if (!Array.isArray(participantIds) || participantIds.length === 0) {
      throw new HttpError(400, "At least one participant is required");
    }
    if (new Set(participantIds).size !== participantIds.length) {
      throw new HttpError(400, "Duplicate participants are not allowed");
    }
    if (typeof paidBy !== "string" || !group.memberIds.includes(paidBy)) {
      throw new HttpError(400, "Payer must be a group member");
    }
    if (!participantIds.every((id) => typeof id === "string" && group.memberIds.includes(id))) {
      throw new HttpError(400, "Every participant must be a group member");
    }
    const baseAmount = convert(amount, currency, group.baseCurrency, rates);
    if (baseAmount.lte(0)) {
      throw new HttpError(400, `Amount is too small to convert to ${group.baseCurrency}`);
    }
    return {
      description,
      date,
      paidBy,
      amount: amount.toFixed(2),
      currency,
      baseAmount: baseAmount.toFixed(2),
      participantIds: participantIds as string[],
    };
  }

  /** Finds an expense in this group that the user may change (they added it or paid for it). */
  function findEditableExpense(data: Data, group: Group, expenseId: string, userId: string): Expense {
    const expense = data.expenses.find((e) => e.id === expenseId && e.groupId === group.id);
    if (!expense) throw new HttpError(404, "Expense not found");
    if (expense.createdBy !== userId && expense.paidBy !== userId) {
      throw new HttpError(403, "Only the person who added or paid for this expense can change it");
    }
    requireCurrentMembers(group, [expense.paidBy, ...expense.participantIds], "expense");
    return expense;
  }

  router.post("/:id/expenses", async (req, res) => {
    const expense = await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      const created: Expense = {
        id: randomUUID(),
        groupId: group.id,
        ...readExpense(req.body ?? {}, group),
        createdBy: me(res).id,
        createdAt: new Date().toISOString(),
      };
      data.expenses.push(created);
      return created;
    });
    res.status(201).json(expenseView(expense));
  });

  router.put("/:id/expenses/:expenseId", async (req, res) => {
    const expense = await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      const existing = findEditableExpense(data, group, req.params.expenseId, me(res).id);
      Object.assign(existing, readExpense(req.body ?? {}, group), { updatedAt: new Date().toISOString() });
      return existing;
    });
    res.json(expenseView(expense));
  });

  router.delete("/:id/expenses/:expenseId", async (req, res) => {
    await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      const expense = findEditableExpense(data, group, req.params.expenseId, me(res).id);
      data.expenses = data.expenses.filter((e) => e !== expense);
    });
    res.status(204).end();
  });

  router.get("/:id/balances", async (req, res) => {
    const data = await store.read();
    const group = findMemberGroup(data, req.params.id, me(res).id);
    const nameOf = (id: string) => data.users.find((u) => u.id === id)?.name ?? "Unknown";

    const net = groupBalances(data, group);

    res.json({
      baseCurrency: group.baseCurrency,
      balances: group.memberIds.map((id) => ({ userId: id, name: nameOf(id), amount: net[id].toFixed(2) })),
      settlements: settle(net).map(({ from, to, amount }) => ({
        from,
        fromName: nameOf(from),
        to,
        toName: nameOf(to),
        amount: amount.toFixed(2),
      })),
    });
  });

  router.get("/:id/payments", async (req, res) => {
    const data = await store.read();
    const group = findMemberGroup(data, req.params.id, me(res).id);
    res.json(data.payments.filter((p) => p.groupId === group.id).map(paymentView));
  });

  /** Records money paid from one member to another to settle up (base currency). */
  router.post("/:id/payments", async (req, res) => {
    const { from, to } = req.body ?? {};
    if (typeof from !== "string" || typeof to !== "string" || !from || !to) {
      throw new HttpError(400, "Choose who paid and who received the payment");
    }
    const amount = readAmount(req.body?.amount);
    if (from === to) throw new HttpError(400, "Someone cannot pay themselves");

    const payment = await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      if (!group.memberIds.includes(from) || !group.memberIds.includes(to)) {
        throw new HttpError(400, "Both people must be group members");
      }
      // Only the two people involved know the payment happened.
      if (me(res).id !== from && me(res).id !== to) {
        throw new HttpError(403, "You can only record payments you made or received");
      }
      const created: Payment = {
        id: randomUUID(),
        groupId: group.id,
        from,
        to,
        amount: amount.toFixed(2),
        createdBy: me(res).id,
        createdAt: new Date().toISOString(),
      };
      data.payments.push(created);
      return created;
    });
    res.status(201).json(paymentView(payment));
  });

  router.delete("/:id/payments/:paymentId", async (req, res) => {
    await store.update((data) => {
      const group = findMemberGroup(data, req.params.id, me(res).id);
      const payment = data.payments.find((p) => p.id === req.params.paymentId && p.groupId === group.id);
      if (!payment) throw new HttpError(404, "Payment not found");
      const userId = me(res).id;
      if (![payment.from, payment.to, payment.createdBy].includes(userId)) {
        throw new HttpError(403, "Only the people involved in this payment can delete it");
      }
      requireCurrentMembers(group, [payment.from, payment.to], "payment");
      data.payments = data.payments.filter((p) => p !== payment);
    });
    res.status(204).end();
  });

  return router;
}
