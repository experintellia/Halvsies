// Open screens while the ledger changes under them: what they show, what they
// save, and that nothing reopens by itself.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "preact";
import * as Y from "yjs";
import {
  addExpense,
  addVirtualMember,
  createDoc,
  deleteExpense,
  deleteSettlement,
  doc,
  importSnapshot,
  listExpenses,
  listSettlements,
  recordPayment,
  removeMember,
  setSettings,
} from "../src/state/doc";
import type { Expense, Split } from "../src/state/model";
import { Balances } from "../src/ui/Balances";
import { ExpenseDetail } from "../src/ui/ExpenseDetail";
import { ExpenseForm } from "../src/ui/ExpenseForm";
import { ExpenseList } from "../src/ui/ExpenseList";
import { PayUpSheet } from "../src/ui/PayUpSheet";

let host: HTMLDivElement;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

function tap(el: Element | undefined | null): void {
  if (!el) throw new Error("tap() got no element");
  el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  el.dispatchEvent(new Event("pointerup", { bubbles: true }));
}
const button = (text: string): HTMLButtonElement | undefined =>
  Array.from(host.querySelectorAll("button")).find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(text),
  );
const press = async (text: string): Promise<void> => {
  tap(button(text));
  await settle();
};
async function type(input: HTMLInputElement, text: string): Promise<void> {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
}
const amount = (): HTMLInputElement =>
  host.querySelector(".amount-input") as HTMLInputElement;
/** The money on each member's row of a split, by name. */
const rows = (): Record<string, string> =>
  Object.fromEntries(
    Array.from(host.querySelectorAll('[role="checkbox"]')).map((r) => [
      r.querySelector(".row-text")?.textContent ?? "",
      r.querySelector(".money")?.textContent ?? "",
    ]),
  );

const even = (...ids: string[]): Split => ({
  mode: "even",
  entries: Object.fromEntries(ids.map((id) => [id, 0])),
});
const expense = (o: Partial<Expense> = {}): Expense => ({
  id: "e1",
  title: "Pizza",
  amountCents: 100000,
  payerId: "a",
  split: even("a", "b", "c"),
  date: "2026-12-24",
  createdBy: "a",
  editedAt: 0,
  ...o,
});
function seed(currency: string, ids: string[], expenses: Expense[] = []): void {
  importSnapshot(
    JSON.stringify({
      settings: { groupCurrency: currency, title: "T" },
      members: Object.fromEntries(
        ids.map((id) => [id, { id, name: id.toUpperCase(), addr: id }]),
      ),
      expenses: Object.fromEntries(expenses.map((e) => [e.id, e])),
    }),
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  render(null, host);
  host.remove();
  vi.useRealTimers();
  importSnapshot("{}"); // shared singleton doc
});

describe("the expense form", () => {
  const open = async (e?: Expense): Promise<void> => {
    render(<ExpenseForm open expense={e} onClose={() => {}} />, host);
    await settle();
  };

  it("leaves out someone removed meanwhile, also as the payer", async () => {
    seed("EUR", ["a", "b"]);
    const gran = addVirtualMember("Gran", 1).id;
    await open();
    await press("Paid by Gran");
    await type(amount(), "90");
    expect(removeMember(gran)).toBeNull();
    await settle();
    await press("Save");
    expect(listExpenses()).toEqual([]);
    await press("Paid by A");
    await press("Save");
    expect(listExpenses()[0].split).toEqual(even("a", "b"));
  });

  it("charges someone who claims a member meanwhile once", async () => {
    seed("EUR", ["a"]);
    const gran = addVirtualMember("Gran", 1).id;
    const zoe = createDoc();
    Y.applyUpdateV2(zoe.doc, Y.encodeStateAsUpdateV2(doc));
    zoe.registerSelf("z", "Z");
    Y.applyUpdateV2(doc, Y.encodeStateAsUpdateV2(zoe.doc));
    await open();
    await press("Paid by Gran");
    await type(amount(), "90");
    expect(zoe.claimMember(gran)).toBeNull();
    Y.applyUpdateV2(doc, Y.encodeStateAsUpdateV2(zoe.doc));
    await settle();
    expect(rows()).toEqual({ A: "€45.00", Z: "€45.00" });
    // Ticking her off works too, though she was picked as two people.
    const zRow = (): Element =>
      Array.from(host.querySelectorAll('[role="checkbox"]')).find((r) =>
        r.textContent?.includes("Z"),
      )!;
    tap(zRow());
    await settle();
    expect(rows()).toEqual({ A: "€90.00", Z: "not included" });
    tap(zRow());
    await settle();
    await press("Save");
    expect(listExpenses()[0].payerId).toBe("z");
    expect(listExpenses()[0].split).toEqual(even("a", "z"));
  });

  it("shows the leftover cent where the ledger has it after a claim", async () => {
    // z claimed a, so z stands in a's place and keeps the extra yen.
    const split = { ...even("b", "c", "z"), placeOf: { z: "a" } };
    seed("JPY", ["b", "c", "z"], [expense({ payerId: "b", split })]);
    const [e] = listExpenses();
    render(
      <ExpenseDetail
        open
        expense={e}
        selfId="b"
        onClose={() => {}}
        onEdit={() => {}}
      />,
      host,
    );
    await settle();
    expect(host.textContent).toMatch(/Z¥334/);
    render(null, host);

    await open(e);
    expect(rows()).toEqual({ B: "¥333", C: "¥333", Z: "¥334" });
    await press("Exact");
    await press("Save");
    expect(listExpenses()[0].split.entries).toEqual({
      b: 33300,
      c: 33300,
      z: 33400,
    });
  });

  it("goes whole when the group switches to yen under it", async () => {
    seed("EUR", ["a", "b"]);
    await open();
    await type(amount(), "12.50");
    amount().dispatchEvent(new Event("blur", { bubbles: true }));
    await press("Exact");
    setSettings({ groupCurrency: "JPY" });
    await settle();
    const inputs = Array.from(
      host.querySelectorAll<HTMLInputElement>(".amount-input"),
    );
    const [total, ...parts] = inputs.map((i) => i.value);
    expect(total).toBe("13");
    expect(parts.join()).toMatch(/^\d+(,\d+)+$/);
    expect(parts.reduce((sum, p) => sum + Number(p), 0)).toBe(13);
    expect(host.textContent).toContain("All assigned");
    await press("Save");
    const [saved] = listExpenses();
    expect(saved.amountCents).toBe(1300);
    expect(Object.values(saved.split.entries).every((n) => n % 100 === 0)).toBe(
      true,
    );
  });

  it("does not take that rounding for an edit", async () => {
    seed(
      "EUR",
      ["a", "b"],
      [
        expense({
          amountCents: 1250,
          split: { mode: "exact", entries: { a: 625, b: 625 } },
        }),
      ],
    );
    await open(listExpenses()[0]);
    setSettings({ groupCurrency: "JPY" });
    await settle();
    await press("Save");
    setSettings({ groupCurrency: "EUR" });
    expect(listExpenses()[0].amountCents).toBe(1250);
    expect(listExpenses()[0].split.entries).toEqual({ a: 625, b: 625 });
  });
});

describe("sheets closed by someone else's change stay closed", () => {
  const sheet = (): Element | null => document.querySelector(".sheet");
  const owed = (id: string): Expense =>
    expense({
      id: `x-${id}`,
      split: { mode: "exact", entries: { [id]: 100000 } },
    });
  const paid = {
    fromId: "b",
    toId: "a",
    amountCents: 100000,
    date: "2026-12-24",
    createdBy: "b",
  };

  it("an expense's details", async () => {
    seed("EUR", ["a", "b", "c"], [expense()]);
    render(<ExpenseList />, host);
    await settle();
    tap(host.querySelector(".expense-row"));
    await settle();
    expect(sheet()).not.toBeNull();
    deleteExpense("e1");
    await settle();
    addExpense(expense());
    await settle();
    expect(sheet()).toBeNull();
  });

  it("a recorded payment", async () => {
    // c still owes throughout: "All square" would replace the whole screen,
    // open sheet and all, and hide the problem.
    seed("EUR", ["a", "b", "c"], [owed("b"), owed("c")]);
    recordPayment(paid);
    render(<Balances />, host);
    await settle();
    await press("B paid A");
    expect(sheet()).not.toBeNull();
    deleteSettlement(listSettlements()[0].id);
    await settle();
    recordPayment(paid);
    await settle();
    expect(sheet()).toBeNull();
  });
});

describe("recording a payment", () => {
  it("dates it by the local day, not UTC's", async () => {
    seed("EUR", []);
    const from = addVirtualMember("V", 1).id;
    const to = addVirtualMember("W", 2).id;
    vi.useFakeTimers({ toFake: ["Date"] });
    // Still August 1 in UTC: see the time zone in vitest.config.ts.
    vi.setSystemTime(new Date(2026, 7, 2, 0, 30));
    expect(new Date().toISOString()).toContain("2026-08-01");
    render(
      <PayUpSheet
        open
        direction="pay"
        transfer={{ fromId: from, toId: to, amountCents: 100 }}
        onClose={() => {}}
        onEditPayee={() => {}}
      />,
      host,
    );
    await settle();
    await press("Mark as");
    await press("Yes, record it");
    expect(listSettlements()[0].date).toBe("2026-08-02");
  });
});

describe("the note about rounding leftovers", () => {
  it("is not shown for debts nobody had settled", async () => {
    seed("JPY", ["a", "b", "c"], [expense({ amountCents: 100050 })]);
    render(<Balances />, host);
    await settle();
    expect(host.textContent).toContain("payment");
    expect(host.textContent).not.toContain("rounding leftovers");
  });
});

describe("shares from a crafted file", () => {
  it("don't add up to Infinity when one person claims two of them", () => {
    const s = createDoc();
    s.importSnapshot(
      JSON.stringify({
        members: Object.fromEntries(
          ["a", "b", "c"].map((id) => [id, { id, name: id }]),
        ),
        expenses: {
          e1: expense({
            amountCents: 1000,
            payerId: "c",
            split: { mode: "weights", entries: { a: 1e308, b: 1e308, c: 1 } },
          }),
        },
      }),
    );
    s.registerSelf("me", "Me");
    expect(s.claimMember("a")).toBeNull();
    expect(s.claimMember("b")).toBeNull();
    expect(s.listExpenses()[0].split.entries.me).toBe(Number.MAX_VALUE);
    expect(s.exportSnapshot()).toContain('"me"');
  });
});
