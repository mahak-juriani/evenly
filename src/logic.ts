import { Decimal } from "decimal.js";

export type Share = { id: string; share: Decimal };

const AMOUNT_PATTERN = /^\d+(\.\d+)?$/;

/**
 * Parses a money amount: must be a positive number with at most 2 decimal places.
 * Strings and numbers from users must be plain decimals ("120", "45.50"): no hex,
 * exponents, signs or spaces, which decimal.js would otherwise accept.
 * Decimal values produced by our own code are trusted as-is.
 */
export function parseAmount(value: Decimal.Value): Decimal {
  if (!Decimal.isDecimal(value) && !AMOUNT_PATTERN.test(String(value))) {
    throw new Error(`Invalid amount: ${value} (use a plain number like 120.50)`);
  }
  const amount = new Decimal(value);
  if (amount.lte(0)) {
    throw new Error(`Invalid amount: ${value} (must be greater than 0)`);
  }
  if (amount.decimalPlaces() > 2) {
    throw new Error(`Invalid amount: ${value} (max 2 decimal places)`);
  }
  return amount;
}

/**
 * Splits an amount equally. Works in whole cents so nothing is lost;
 * leftover cents go one each to the first participants.
 */
export function split(amount: Decimal.Value, participants: string[]): Share[] {
  const total = parseAmount(amount);
  if (participants.length === 0) {
    throw new Error("At least one participant is required");
  }
  if (new Set(participants).size !== participants.length) {
    throw new Error("Duplicate participants are not allowed");
  }

  const cents = total.times(100);
  const baseCents = cents.dividedToIntegerBy(participants.length);
  const leftover = cents.minus(baseCents.times(participants.length)).toNumber();

  return participants.map((id, i) => ({
    id,
    share: baseCents.plus(i < leftover ? 1 : 0).dividedBy(100),
  }));
}

/**
 * Converts an amount between currencies using fixed rates
 * (each rate = value of 1 unit in a common reference currency).
 * Result is rounded to 2 decimal places, half up.
 */
export function convert(
  amount: Decimal.Value,
  from: string,
  to: string,
  rates: Record<string, string>,
): Decimal {
  const value = parseAmount(amount);
  if (!rates[from]) throw new Error(`Unsupported currency: ${from}`);
  if (!rates[to]) throw new Error(`Unsupported currency: ${to}`);
  if (from === to) return value;
  return value
    .times(rates[from])
    .dividedBy(rates[to])
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** An expense whose amount is already in the group's base currency. */
export type BaseExpense = {
  paidBy: string;
  amount: Decimal.Value;
  participants: string[];
};

/**
 * Net balance per person: what they paid minus their share of what they used.
 * Recorded payments are then applied.
 * Positive = is owed money, negative = owes money. Always sums to zero.
 */
/** Money one person handed to another to settle up (in the base currency). */
export type Transfer = { from: string; to: string; amount: Decimal.Value };

export function balances(
  expenses: BaseExpense[],
  members: string[] = [],
  payments: Transfer[] = [],
): Record<string, Decimal> {
  const result: Record<string, Decimal> = {};
  const add = (id: string, value: Decimal) => {
    result[id] = (result[id] ?? new Decimal(0)).plus(value);
  };

  for (const id of members) add(id, new Decimal(0));
  for (const expense of expenses) {
    add(expense.paidBy, parseAmount(expense.amount));
    for (const { id, share } of split(expense.amount, expense.participants)) {
      add(id, share.negated());
    }
  }
  // Paying someone back reduces what you owe (+) and what they are owed (-).
  for (const payment of payments) {
    if (payment.from === payment.to) throw new Error("Someone cannot pay themselves");
    const amount = parseAmount(payment.amount);
    add(payment.from, amount);
    add(payment.to, amount.negated());
  }
  return result;
}

export type Payment = { from: string; to: string; amount: Decimal };

/**
 * Suggests payments that clear all balances (greedy): the biggest debtor pays
 * the biggest creditor, repeat. Each step clears at least one person, so it
 * needs at most n-1 payments.
 */
export function settle(balances: Record<string, Decimal>): Payment[] {
  const entries = Object.entries(balances);
  const sum = entries.reduce((s, [, v]) => s.plus(v), new Decimal(0));
  if (!sum.isZero()) {
    throw new Error(`Balances must sum to zero (got ${sum.toFixed(2)})`);
  }

  // Largest amounts first; ties broken by id so the result is deterministic.
  const byAmountDesc = (a: [string, Decimal], b: [string, Decimal]) =>
    b[1].comparedTo(a[1]) || a[0].localeCompare(b[0]);
  const creditors = entries.filter(([, v]) => v.gt(0)).sort(byAmountDesc);
  const debtors = entries
    .filter(([, v]) => v.lt(0))
    .map(([id, v]): [string, Decimal] => [id, v.negated()])
    .sort(byAmountDesc);

  const payments: Payment[] = [];
  let c = 0;
  let d = 0;
  while (c < creditors.length && d < debtors.length) {
    const amount = Decimal.min(creditors[c][1], debtors[d][1]);
    payments.push({ from: debtors[d][0], to: creditors[c][0], amount });
    creditors[c][1] = creditors[c][1].minus(amount);
    debtors[d][1] = debtors[d][1].minus(amount);
    if (creditors[c][1].isZero()) c++;
    if (debtors[d][1].isZero()) d++;
  }
  return payments;
}
