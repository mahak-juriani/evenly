import { describe, it, expect } from "vitest";
import { Decimal } from "decimal.js";
import { split, convert, balances, settle, parseAmount } from "../src/logic.js";
import { loadRates } from "../src/rates.js";

const asStrings = (shares: { id: string; share: Decimal }[]) =>
  shares.map((s) => [s.id, s.share.toFixed(2)]);

const total = (shares: { share: Decimal }[]) =>
  shares.reduce((sum, s) => sum.plus(s.share), new Decimal(0));

describe("split", () => {
  it("splits an even amount equally", () => {
    expect(asStrings(split("3000", ["alice", "bob", "charlie"]))).toEqual([
      ["alice", "1000.00"],
      ["bob", "1000.00"],
      ["charlie", "1000.00"],
    ]);
  });

  it("gives leftover cents to the first participants", () => {
    expect(asStrings(split("100", ["a", "b", "c"]))).toEqual([
      ["a", "33.34"],
      ["b", "33.33"],
      ["c", "33.33"],
    ]);
    expect(asStrings(split("100.01", ["a", "b", "c"]))).toEqual([
      ["a", "33.34"],
      ["b", "33.34"],
      ["c", "33.33"],
    ]);
  });

  it("shares always add up exactly to the amount", () => {
    for (const amount of ["10", "0.01", "99.99", "1234.57", "9960"]) {
      for (const n of [1, 2, 3, 6, 7]) {
        const people = Array.from({ length: n }, (_, i) => `p${i}`);
        expect(total(split(amount, people)).toFixed(2)).toBe(
          new Decimal(amount).toFixed(2),
        );
      }
    }
  });

  it("gives the whole amount to a single participant", () => {
    expect(asStrings(split("45.50", ["alice"]))).toEqual([["alice", "45.50"]]);
  });

  it("rejects an empty participant list", () => {
    expect(() => split("100", [])).toThrow(/participant/i);
  });

  it("rejects duplicate participants", () => {
    expect(() => split("100", ["a", "a"])).toThrow(/duplicate/i);
  });

  it("rejects zero, negative and invalid amounts", () => {
    expect(() => split("0", ["a"])).toThrow(/amount/i);
    expect(() => split("-5", ["a"])).toThrow(/amount/i);
    expect(() => split("abc", ["a"])).toThrow(/amount/i);
  });

  it("rejects amounts with more than 2 decimal places", () => {
    expect(() => split("10.005", ["a"])).toThrow(/amount/i);
  });
});


// Rates = value of 1 unit in a common reference (INR here).
const RATES = { INR: "1", USD: "83", EUR: "90" };

describe("convert", () => {
  it("converts foreign currency into the base currency (doc example)", () => {
    expect(convert("120", "USD", "INR", RATES).toFixed(2)).toBe("9960.00");
    expect(convert("30", "EUR", "INR", RATES).toFixed(2)).toBe("2700.00");
  });

  it("leaves the amount unchanged for the same currency", () => {
    expect(convert("3000", "INR", "INR", RATES).toFixed(2)).toBe("3000.00");
  });

  it("converts between two non-reference currencies", () => {
    // 120 * 83 / 90 = 110.666... -> 110.67
    expect(convert("120", "USD", "EUR", RATES).toFixed(2)).toBe("110.67");
  });

  it("rounds the result to 2 decimal places (half up)", () => {
    // 100 / 83 = 1.2048... -> 1.20
    expect(convert("100", "INR", "USD", RATES).toFixed(2)).toBe("1.20");
    expect(convert("100", "INR", "USD", RATES).decimalPlaces()).toBeLessThanOrEqual(2);
  });

  it("rejects unknown currencies", () => {
    expect(() => convert("10", "XYZ", "INR", RATES)).toThrow(/currency/i);
    expect(() => convert("10", "INR", "XYZ", RATES)).toThrow(/currency/i);
  });

  it("rejects invalid amounts", () => {
    expect(() => convert("-1", "USD", "INR", RATES)).toThrow(/amount/i);
  });
});

describe("rates.json", () => {
  it("contains the fixed rates assumed for the project", () => {
    const rates = loadRates();
    expect(rates).toMatchObject({ INR: "1", USD: "83", EUR: "90" });
  });
});

// The doc's example, already converted into the base currency (INR).
const DOC_EXPENSES = [
  { paidBy: "alice", amount: convert("120", "USD", "INR", RATES), participants: ["alice", "bob", "charlie"] },
  { paidBy: "bob", amount: convert("3000", "INR", "INR", RATES), participants: ["alice", "bob", "charlie"] },
  { paidBy: "charlie", amount: convert("30", "EUR", "INR", RATES), participants: ["alice", "charlie"] },
];

const fixed = (b: Record<string, Decimal>) =>
  Object.fromEntries(Object.entries(b).map(([id, v]) => [id, v.toFixed(2)]));

describe("balances", () => {
  it("computes net balances for the doc example (paid - owed)", () => {
    expect(fixed(balances(DOC_EXPENSES))).toEqual({
      alice: "4290.00",
      bob: "-1320.00",
      charlie: "-2970.00",
    });
  });

  it("handles a payer who is not part of the split", () => {
    expect(fixed(balances([{ paidBy: "a", amount: "100", participants: ["b"] }]))).toEqual({
      a: "100.00",
      b: "-100.00",
    });
  });

  it("always sums to exactly zero, even with uneven splits", () => {
    const result = balances([
      { paidBy: "a", amount: "100", participants: ["a", "b", "c"] },
      { paidBy: "b", amount: "0.01", participants: ["a", "b", "c"] },
      { paidBy: "c", amount: "33.33", participants: ["a", "b"] },
    ]);
    const sum = Object.values(result).reduce((s, v) => s.plus(v), new Decimal(0));
    expect(sum.isZero()).toBe(true);
  });

  it("includes members with no expenses as zero", () => {
    expect(fixed(balances([], ["a", "b"]))).toEqual({ a: "0.00", b: "0.00" });
  });
});

const dec = (o: Record<string, string>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, new Decimal(v)]));

const asPayments = (p: { from: string; to: string; amount: Decimal }[]) =>
  p.map(({ from, to, amount }) => `${from} -> ${to}: ${amount.toFixed(2)}`);

describe("settle", () => {
  it("produces the doc example settlements", () => {
    expect(asPayments(settle(balances(DOC_EXPENSES)))).toEqual([
      "charlie -> alice: 2970.00",
      "bob -> alice: 1320.00",
    ]);
  });

  it("returns no payments when everyone is settled", () => {
    expect(settle(dec({ a: "0", b: "0" }))).toEqual([]);
    expect(settle({})).toEqual([]);
  });

  it("splits one debtor across several creditors", () => {
    expect(asPayments(settle(dec({ a: "-100", b: "70", c: "30" })))).toEqual([
      "a -> b: 70.00",
      "a -> c: 30.00",
    ]);
  });

  it("settles any random set of balances to zero in at most n-1 payments", () => {
    for (let run = 0; run < 50; run++) {
      const people = Array.from({ length: 2 + (run % 6) }, (_, i) => `p${i}`);
      const expenses = Array.from({ length: 5 }, (_, i) => ({
        paidBy: people[(run + i) % people.length],
        amount: new Decimal(Math.floor(((run + 1) * (i + 7) * 7919) % 100000) + 1).dividedBy(100),
        participants: people.filter((_, j) => (j + i + run) % 3 !== 0 || j === 0),
      }));
      const before = balances(expenses, people);
      const payments = settle(before);

      expect(payments.length).toBeLessThanOrEqual(people.length - 1);
      const after = { ...before };
      for (const { from, to, amount } of payments) {
        expect(amount.gt(0)).toBe(true);
        after[from] = after[from].plus(amount);
        after[to] = after[to].minus(amount);
      }
      for (const value of Object.values(after)) expect(value.isZero()).toBe(true);
    }
  });

  it("rejects balances that do not sum to zero", () => {
    expect(() => settle(dec({ a: "10", b: "-5" }))).toThrow(/zero/i);
  });
});

describe("balances with recorded payments", () => {
  it("a payment moves the payer towards zero and the receiver down", () => {
    const result = balances(DOC_EXPENSES, [], [{ from: "bob", to: "alice", amount: "1320" }]);
    expect(fixed(result)).toEqual({ alice: "2970.00", bob: "0.00", charlie: "-2970.00" });
  });

  it("supports partial payments", () => {
    const result = balances(DOC_EXPENSES, [], [{ from: "charlie", to: "alice", amount: "1000.50" }]);
    expect(fixed(result).charlie).toBe("-1969.50");
    expect(fixed(result).alice).toBe("3289.50");
  });

  it("recording every suggested settlement clears all balances", () => {
    const before = balances(DOC_EXPENSES);
    const after = balances(DOC_EXPENSES, [], settle(before));
    for (const value of Object.values(after)) expect(value.isZero()).toBe(true);
    expect(settle(after)).toEqual([]);
  });

  it("rejects invalid payments", () => {
    expect(() => balances([], [], [{ from: "a", to: "b", amount: "0" }])).toThrow(/amount/i);
    expect(() => balances([], [], [{ from: "a", to: "a", amount: "5" }])).toThrow(/themselves/i);
  });
});

describe("parseAmount is strict about the format", () => {
  it.each(["0x10", "1e3", " 5", "5 ", "", "5.", ".5", "+5", "1,000", "Infinity", "NaN"])(
    "rejects %j",
    (value) => {
      expect(() => parseAmount(value)).toThrow(/amount/i);
    },
  );

  it("accepts plain decimal strings and numbers", () => {
    expect(parseAmount("120").toFixed(2)).toBe("120.00");
    expect(parseAmount("0.05").toFixed(2)).toBe("0.05");
    expect(parseAmount(45.5).toFixed(2)).toBe("45.50");
  });

  it("rejects numbers that only look valid in exponent form", () => {
    expect(() => parseAmount(1e-7)).toThrow(/amount/i);
  });

  it("accepts Decimal values produced internally", () => {
    expect(parseAmount(new Decimal("9960")).toFixed(2)).toBe("9960.00");
  });
});

describe("debt simplification (Riya owes me, I owe John -> Riya pays John)", () => {
  it("routes the payment past the person in the middle", () => {
    // I paid ₹100 for Riya; John paid ₹100 for me.
    const net = balances([
      { paidBy: "me", amount: "100", participants: ["riya"] },
      { paidBy: "john", amount: "100", participants: ["me"] },
    ]);
    expect(fixed(net)).toEqual({ me: "0.00", riya: "-100.00", john: "100.00" });
    expect(asPayments(settle(net))).toEqual(["riya -> john: 100.00"]);
  });

  it("handles partial overlap: Riya owes me 100, I owe John 60", () => {
    const net = balances([
      { paidBy: "me", amount: "100", participants: ["riya"] },
      { paidBy: "john", amount: "60", participants: ["me"] },
    ]);
    expect(asPayments(settle(net))).toEqual(["riya -> john: 60.00", "riya -> me: 40.00"]);
  });

  it("collapses a chain: A owes B, B owes C, C owes D -> A pays D", () => {
    const net = balances([
      { paidBy: "b", amount: "50", participants: ["a"] },
      { paidBy: "c", amount: "50", participants: ["b"] },
      { paidBy: "d", amount: "50", participants: ["c"] },
    ]);
    expect(asPayments(settle(net))).toEqual(["a -> d: 50.00"]);
  });
});
