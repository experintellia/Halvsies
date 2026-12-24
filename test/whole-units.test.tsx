// Currencies without decimals (yen, won, forint): nobody can pay a third of a
// yen, so no share, debt or link may carry one.
import { afterEach, describe, expect, it } from "vitest";
import { render } from "preact";
import { amountForUrl, customLink, paypalLink } from "../src/pay/links";
import { netBalances, splitShares, toWholeUnits } from "../src/state/balances";
import { createDoc } from "../src/state/doc";
import {
  formatMoney,
  moneyUnit,
  type Expense,
  type Split,
} from "../src/state/model";
import { simplifyDebts } from "../src/state/simplify";
import { Amount, parseAmountInput } from "../src/ui/components/Amount";

const expense = (amountCents: number, split: Split, id = "e1"): Expense => ({
  id,
  title: "Ramen",
  amountCents,
  payerId: "a",
  split,
  date: "2026-08-02",
  createdBy: "a",
  editedAt: 0,
});
const even: Split = { mode: "even", entries: { a: 0, b: 0, c: 0 } };

describe("whole-unit currencies", () => {
  it("knows which have no decimals, by a fixed list", () => {
    for (const c of ["JPY", "jpy", "KRW", "HUF", "TWD", "ISK"])
      expect(moneyUnit(c)).toBe(100);
    for (const c of ["EUR", "USD", "KWD", "", "nonsense"])
      expect(moneyUnit(c)).toBe(1);
  });

  it("splits ¥1,000 between three into 334, 333 and 333", () => {
    expect(splitShares(expense(100000, even), [], 100)).toEqual({
      a: 33400,
      b: 33300,
      c: 33300,
    });
    // Weights 1:2 of ¥100: 33 and 67.
    expect(
      splitShares(
        expense(10000, { mode: "weights", entries: { a: 1, b: 2 } }),
        [],
        100,
      ),
    ).toEqual({ a: 3300, b: 6700 });
  });

  it("rounds an older expense, keeping exact amounts adding up", () => {
    const old = expense(100000, {
      mode: "exact",
      entries: { a: 33334, b: 33333, c: 33333 },
    });
    const now = toWholeUnits(old, 100);
    expect(now.amountCents).toBe(100000);
    expect(now.split.entries).toEqual({ a: 33400, b: 33300, c: 33300 });
    expect(toWholeUnits(now, 100)).toBe(now);
    expect(toWholeUnits(old, 1)).toBe(old);
    expect(toWholeUnits(expense(1250, even), 100).amountCents).toBe(1300);
    // Never down to nothing: an expense of 0 is not one.
    expect(toWholeUnits(expense(30, even), 100).amountCents).toBe(100);
  });

  it("owes and settles in whole yen", () => {
    const s = createDoc();
    s.setSettings({ groupCurrency: "JPY" });
    s.addExpense(expense(100000, even));
    s.addExpense(expense(50000, even, "e2"));
    const debts = () =>
      simplifyDebts(
        netBalances(s.listExpenses(), s.listSettlements(), [], 100),
      );
    expect(debts().map((t) => t.amountCents)).toEqual([50000, 49900]);
    for (const t of debts())
      s.recordPayment({ ...t, date: "2026-08-03", createdBy: "a" });
    expect(debts()).toEqual([]);
  });

  it("changing the currency and back loses no cents, nor does a backup", () => {
    const s = createDoc();
    s.setSettings({ groupCurrency: "EUR" });
    s.addExpense(expense(1250, even));
    s.recordPayment({
      fromId: "b",
      toId: "a",
      amountCents: 417,
      date: "2026-08-03",
      createdBy: "b",
    });
    s.setSettings({ groupCurrency: "JPY" });
    expect(s.listExpenses()[0].amountCents).toBe(1300);
    expect(s.listSettlements()[0].amountCents).toBe(400);
    s.updateExpense("e1", { title: "Soup" }, 1);
    const copy = createDoc();
    copy.importSnapshot(s.exportSnapshot());
    for (const doc of [s, copy]) {
      doc.setSettings({ groupCurrency: "EUR" });
      expect(doc.listExpenses()[0].amountCents).toBe(1250);
      expect(doc.listSettlements()[0].amountCents).toBe(417);
    }
  });

  it("a settled group stays settled after a restore where everyone claims themselves", () => {
    const old = createDoc();
    old.setSettings({ groupCurrency: "JPY" });
    for (const id of ["a", "b", "c"]) old.registerSelf(id, id);
    const debts = (s: typeof old) =>
      simplifyDebts(
        netBalances(s.listExpenses(), s.listSettlements(), [], 100),
      );
    // 1 and 2 yen left over, by even split and by shares.
    [100000, 50000, 70000].forEach((n, i) =>
      old.addExpense(expense(n, even, `e${i}`)),
    );
    old.addExpense(
      expense(100000, { mode: "weights", entries: { a: 1, b: 1, c: 1 } }, "e9"),
    );
    for (const t of debts(old))
      old.recordPayment({ ...t, date: "2026-08-03", createdBy: "a" });
    expect(debts(old)).toEqual([]);

    // New chat, new addresses, sorting the other way round.
    const chat = createDoc();
    chat.importSnapshot(old.exportSnapshot());
    for (const [me, was] of [
      ["z", "a"],
      ["y", "b"],
      ["x", "c"],
    ]) {
      chat.registerSelf(me, me);
      expect(chat.claimMember(was)).toBeNull();
      expect(debts(chat)).toEqual([]);
    }

    // And again, from the new chat's own backup.
    const third = createDoc();
    third.importSnapshot(chat.exportSnapshot());
    expect(debts(third)).toEqual([]);
    third.registerSelf("m", "m");
    expect(third.claimMember("y")).toBeNull();
    expect(debts(third)).toEqual([]);
  });

  it("links carry no decimals, and other currencies keep theirs", () => {
    expect(amountForUrl(150000, "JPY")).toBe("1500");
    expect(amountForUrl(150000, "EUR")).toBe("1500.00");
    expect(paypalLink("anna", 33400, "JPY")?.url).toBe(
      "https://paypal.me/anna/334JPY",
    );
    const template = {
      id: "x",
      label: "X",
      urlTemplate: "https://pay.example/{amount}/{currency}",
    };
    expect(customLink(template, 33400, "KRW", "")?.url).toBe(
      "https://pay.example/334/KRW",
    );
  });

  it("shows forints without decimals and dollars with them", () => {
    expect(formatMoney(150000, "HUF", "en")).toMatch(/1,500$/);
    expect(formatMoney(150000, "TWD", "en")).toMatch(/1,500$/);
    expect(formatMoney(150000, "USD", "en")).toBe("$1,500.00");
  });
});

describe("typing a yen amount", () => {
  const host = document.createElement("div");
  afterEach(() => render(null, host));

  it("cuts decimals off", () => {
    expect(parseAmountInput("1500", 100)).toBe(150000);
    expect(parseAmountInput("1,500", 100)).toBe(150000);
    expect(parseAmountInput("12.99", 100)).toBe(1200);
  });

  it("shows the amount without them", () => {
    const show = (currency: string) =>
      render(
        <Amount
          label="Amount"
          valueCents={150000}
          onChange={() => {}}
          currency={currency}
        />,
        host,
      );
    show("JPY");
    expect(host.querySelector("input")?.value).toBe("1500");
  });
});
