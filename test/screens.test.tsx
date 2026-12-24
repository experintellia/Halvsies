// The screens as someone who is in the chat sees them. The other render tests
// load the document without a host, so nobody there is ever "you" to the
// screens that register you (useSelfId); here a host is installed first.
import { render } from "preact";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  addExpense,
  deleteSettlement,
  doc,
  getProfile,
  importSnapshot,
  listExpenses,
  listMembers,
  listSettlements,
  provider,
  recordPayment,
  removeMember,
  setProfile,
} from "../src/state/doc";
import {
  formatMoney,
  type Expense,
  type Member,
  type PaymentProfile,
} from "../src/state/model";
import { Balances } from "../src/ui/Balances";
import { ExpenseForm } from "../src/ui/ExpenseForm";
import { ExpenseList } from "../src/ui/ExpenseList";
import { MembersSheet } from "../src/ui/MembersSheet";
import { PaymentMethodWizard } from "../src/ui/PaymentMethodWizard";
import type { WizardTarget } from "../src/ui/PaymentMethodWizard";
import { Payments } from "../src/ui/Payments";
import { PayUpSheet } from "../src/ui/PayUpSheet";
import { uninstallWebxdc } from "./webxdc-mock";

const { ME, chat } = vi.hoisted(() => {
  const chat: string[] = [];
  const ME = "me@x.de";
  // Before the imports above: state/doc.ts looks for the host once, on load.
  (window as unknown as { webxdc: unknown }).webxdc = {
    selfAddr: ME,
    selfName: "Mia",
    setUpdateListener: () => Promise.resolve(),
    sendUpdate: () => {},
    sendToChat: (m: { text: string }) => {
      chat.push(m.text);
      return Promise.resolve();
    },
  };
  return { ME, chat };
});
const BEN = "ben@x.de";
const CAT = "cat@x.de";

let host: HTMLDivElement;

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));
const eur = (cents: number): string => formatMoney(cents, "EUR");

async function tap(el: Element | undefined | null): Promise<void> {
  if (!el) throw new Error("tap() got no element");
  el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  el.dispatchEvent(new Event("pointerup", { bubbles: true }));
  await settle();
}
const buttons = (): HTMLButtonElement[] =>
  Array.from(host.querySelectorAll("button"));
/** By accessible name, or the start of the visible text. */
const button = (name: string): HTMLButtonElement | undefined =>
  buttons().find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent ?? "")
      .trim()
      .startsWith(name),
  );
function field(label: string): HTMLInputElement {
  const found = Array.from(host.querySelectorAll("label")).find(
    (l) => l.querySelector(".field-label")?.textContent === label,
  );
  const input = found?.querySelector("input");
  if (!input) throw new Error(`no field "${label}"`);
  return input;
}
async function type(input: HTMLInputElement, text: string): Promise<void> {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
}
async function enter(el: Element, isComposing = false): Promise<void> {
  el.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing,
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
}
const show = async (view: preact.ComponentChild): Promise<void> => {
  render(view, host);
  await settle();
};

function expense(over: Partial<Expense> = {}): Expense {
  return {
    id: "e1",
    title: "Pizza",
    amountCents: 3000,
    payerId: ME,
    split: { mode: "even", entries: { [ME]: 0, [BEN]: 0, [CAT]: 0 } },
    date: "2026-12-20",
    createdBy: ME,
    editedAt: 0,
    ...over,
  };
}

beforeEach(() => {
  // You, two people in the chat, and two who don't use the app. An import
  // would make Ben and Cat strangers to this chat, so they are written the
  // way their own devices would.
  const members = doc.getMap<Member>("members");
  members.clear();
  importSnapshot("{}");
  for (const [id, name] of [
    [ME, "Mia"],
    [BEN, "Ben"],
    [CAT, "Cat"],
  ])
    members.set(id, { id, name, isVirtual: false, addr: id });
  for (const [id, name] of [
    ["oma", "Oma"],
    ["opa", "Opa"],
  ])
    members.set(id, { id, name, isVirtual: true });
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  render(null, host);
  host.remove();
  chat.length = 0;
});
afterAll(() => {
  provider?.destroy();
  uninstallWebxdc();
});

describe("ExpenseList", () => {
  it("shows what you paid and your share, per expense and in total", async () => {
    addExpense(expense());
    addExpense(
      expense({
        id: "e2",
        title: "",
        amountCents: 500,
        payerId: BEN,
        split: { mode: "even", entries: { [BEN]: 0, [CAT]: 0 } },
      }),
    );
    await show(<ExpenseList />);
    const rows = Array.from(host.querySelectorAll(".expense-row")).map(
      (r) => r.textContent,
    );
    // Newest first within a day.
    expect(rows[0]).toContain(`UntitledBen paid`);
    expect(rows[0]).toContain(`Your share ${eur(0)}`);
    expect(rows[1]).toContain("PizzaYou paid");
    expect(rows[1]).toContain(`Your share ${eur(1000)}`);
    expect(host.querySelector(".summary")!.textContent).toBe(
      `Group spend${eur(3500)}Your share${eur(1000)}`,
    );
  });
});

describe("ExpenseForm", () => {
  it("opens an expense split by shares as it was saved", async () => {
    const e = expense({
      split: { mode: "weights", entries: { [ME]: 1, [BEN]: 300 } },
    });
    addExpense(e);
    await show(<ExpenseForm open expense={e} onClose={() => {}} />);
    // Someone who pays something never reads 0%, nor anyone else 100%.
    expect(host.textContent).toContain("1 share · <1%");
    expect(host.textContent).toContain("300 shares · >99%");
    expect(host.textContent).toContain("(2 of 5)");
    await type(field("Title"), "Pasta");
    await tap(button("Save"));
    expect(listExpenses()[0]).toMatchObject({
      title: "Pasta",
      split: { mode: "weights", entries: { [ME]: 1, [BEN]: 300 } },
    });
  });

  it("opens an exact split as it was saved", async () => {
    const entries = { [ME]: 2900, [BEN]: 100 };
    const e = expense({ split: { mode: "exact", entries } });
    addExpense(e);
    await show(<ExpenseForm open expense={e} onClose={() => {}} />);
    const part = (name: string) =>
      host.querySelector<HTMLInputElement>(`[aria-label="Amount for ${name}"]`);
    expect(part("Mia")!.value).toBe("29.00");
    expect(part("Ben")!.value).toBe("1.00");
    expect(part("Cat")).toBeNull();
    expect(host.textContent).toContain("All assigned");
  });

  it("asks who paid when that person was removed meanwhile", async () => {
    await show(<ExpenseForm open onClose={() => {}} />);
    await type(field("Amount"), "10");
    await tap(button("Paid by Oma"));
    expect(removeMember("oma")).toBeNull();
    await settle();
    await tap(button("Save"));
    expect(host.querySelector(".form-status")!.textContent).toBe(
      "Pick who paid",
    );
    expect(listExpenses()).toHaveLength(0);

    await tap(button("Paid by Mia"));
    await tap(button("Save"));
    const [saved] = listExpenses();
    expect(saved.payerId).toBe(ME);
    expect(Object.keys(saved.split.entries).sort()).toEqual([
      BEN,
      CAT,
      ME,
      "opa",
    ]);
  });

  it("Enter in the title saves, but not while a word is being composed", async () => {
    await show(<ExpenseForm open onClose={() => {}} />);
    await type(field("Amount"), "10");
    await enter(field("Title"), true); // picks a suggestion, e.g. Japanese
    expect(listExpenses()).toHaveLength(0);
    await enter(field("Title"));
    expect(listExpenses()).toHaveLength(1);
  });
});

describe("Balances", () => {
  const hero = () => host.querySelector(".hero")!.textContent!;

  it("one person owes you: asks them", async () => {
    addExpense(expense({ split: { mode: "even", entries: { [BEN]: 0 } } }));
    await show(<Balances />);
    expect(hero()).toContain(`Ben owes you${eur(3000)}`);
    expect(hero()).toContain("You're settled once they pay");
    await tap(button("Ask Ben to pay"));
    expect(host.querySelector(".sheet-title")!.textContent).toBe(
      "Ben owes you",
    );
  });

  it("several owe you: a total, and a row for each", async () => {
    addExpense(expense());
    await show(<Balances />);
    expect(hero()).toContain(`You're owed${eur(2000)}`);
    expect(hero()).toContain("2 payments settle you up");
    const rows = Array.from(host.querySelectorAll(".hero .row")).map(
      (r) => r.querySelector(".row-text")!.textContent,
    );
    expect(rows).toEqual(["Ben owes you", "Cat owes you"]);
  });

  it("you owe several: a total, and a row to pay each", async () => {
    for (const payerId of [BEN, CAT]) {
      const split = { mode: "even" as const, entries: { [ME]: 0 } };
      addExpense(expense({ id: payerId, payerId, split }));
    }
    await show(<Balances />);
    expect(hero()).toContain(`You owe${eur(6000)}`);
    await tap(host.querySelectorAll(".hero .row")[1]);
    expect(host.querySelector(".sheet-title")!.textContent).toBe("You owe Cat");
  });
});

describe("Payments", () => {
  const pay = (
    fromId: string,
    toId: string,
    date: string,
    createdBy = fromId,
  ): void => recordPayment({ fromId, toId, amountCents: 500, date, createdBy });
  const lines = () =>
    Array.from(host.querySelectorAll(".payment-main span:first-child")).map(
      (e) => e.textContent,
    );

  it("lists the newest day first, and says which side you are on", async () => {
    pay(ME, BEN, "2026-12-01");
    pay(CAT, ME, "2026-12-03");
    pay(BEN, CAT, "2026-12-02");
    await show(<Payments />);
    expect(lines()).toEqual(["Cat paid you", "Ben paid Cat", "You paid Ben"]);
    await tap(host.querySelectorAll(".row")[2]);
    expect(host.querySelector(".detail-sub")!.textContent).toContain(
      "recorded by you",
    );
  });

  it("offers no Delete for a payment between two others who use the app", async () => {
    pay(BEN, CAT, "2026-12-01");
    await show(<Payments />);
    await tap(host.querySelector(".row"));
    expect(button("Delete payment")).toBeUndefined();
    expect(host.querySelector(".sheet")!.textContent).toContain(
      "Only Ben or Cat can delete this payment.",
    );
  });

  it("offers it to whoever recorded the payment", async () => {
    pay(BEN, "oma", "2026-12-01", ME);
    await show(<Payments />);
    await tap(host.querySelector(".row"));
    expect(button("Delete payment")).toBeDefined();
  });

  it("closes the details when someone else deletes the payment", async () => {
    pay(ME, BEN, "2026-12-01");
    pay(ME, CAT, "2026-12-01");
    await show(<Payments />);
    await tap(host.querySelector(".row"));
    await tap(button("Delete payment"));
    const open = host.querySelector(".sheet-title")!.textContent;
    const p = listSettlements().find(
      (s) => open === `You paid ${s.toId === BEN ? "Ben" : "Cat"}`,
    )!;
    deleteSettlement(p.id);
    await settle();
    expect(host.querySelector(".sheet")).toBeNull();
    // The other one doesn't open with its Delete already armed.
    await tap(host.querySelector(".row"));
    expect(button("Delete payment")).toBeDefined();
    expect(button("Really delete?")).toBeUndefined();
  });
});

describe("MembersSheet", () => {
  beforeEach(() => show(<MembersSheet open onClose={() => {}} />));
  const names = () => listMembers().map((m) => m.name);
  const alert = () => host.querySelector('[role="alert"]')?.textContent;

  it("removes someone on the second press only", async () => {
    await tap(button("Remove Oma"));
    expect(names()).toContain("Oma");
    await tap(button("Really remove Oma"));
    expect(names()).not.toContain("Oma");
    expect(alert()).toBeUndefined();
  });

  it("asking about one person doesn't arm another", async () => {
    await tap(button("Remove Oma"));
    await tap(button("Remove Opa"));
    expect(names()).toEqual(expect.arrayContaining(["Oma", "Opa"]));
    expect(button("Really remove Oma")).toBeUndefined();
    expect(button("Really remove Opa")).toBeDefined();
  });

  it("says why when an expense names them between the two presses", async () => {
    await tap(button("Remove Oma"));
    addExpense(expense({ payerId: "oma" }));
    await settle();
    await tap(button("Really remove Oma"));
    expect(names()).toContain("Oma");
    expect(alert()).toMatch(/^Not removed — .*paid for 1 expense/);
  });

  it("adds on Enter, but not while a name is being composed", async () => {
    const input = host.querySelector<HTMLInputElement>(
      '[placeholder="Grandma"]',
    )!;
    await type(input, "Uma");
    await enter(input, true);
    expect(names()).not.toContain("Uma");
    await enter(input);
    expect(names()).toContain("Uma");
  });

  it("“That's me” merges them, and Back doesn't", async () => {
    addExpense(expense({ payerId: "oma" }));
    await settle();
    const thatsMe = () =>
      Array.from(host.querySelectorAll(".member-row"))
        .find((r) => r.querySelector("[aria-label='Name of Oma']"))!
        .querySelector(".link-btn");
    await tap(thatsMe());
    expect(host.textContent).toContain("Oma paid for 1 expense");
    await tap(button("Back"));
    expect(names()).toContain("Oma");
    await tap(thatsMe());
    await tap(button("Yes, merge into me"));
    expect(names()).not.toContain("Oma");
    expect(listExpenses()[0].payerId).toBe(ME);
    expect(host.querySelector(".sheet-title")!.textContent).toBe("Members");
  });

  it("says why when they are gone by the time you confirm", async () => {
    await tap(
      host
        .querySelector("[aria-label='Name of Oma']")!
        .closest(".member-row")!
        .querySelector(".link-btn"),
    );
    removeMember("oma");
    await tap(button("Yes, merge into me"));
    expect(alert()).toBe("Not merged — they are no longer in this group.");
  });

  it("shows every payment detail before you take them over", async () => {
    const theirs: PaymentProfile = {
      paypalMe: "oma",
      iban: "DE89370400440532013000",
      accountHolder: "Oma Beispiel",
      crypto: { label: "", address: "bc1qoma", network: "bitcoin" },
      customs: [{ id: "c", label: "Twint", urlTemplate: "https://t.example" }],
      note: "No PayPal please",
    };
    setProfile("oma", theirs);
    await tap(
      host
        .querySelector("[aria-label='Name of Oma']")!
        .closest(".member-row")!
        .querySelector(".link-btn"),
    );
    await tap(button("Yes, merge into me"));
    const lines = Array.from(host.querySelectorAll(".method-main")).map((m) =>
      Array.from(m.children).map((c) => c.textContent),
    );
    expect(lines).toEqual([
      ["PayPal", "oma"],
      ["Bank transfer", "DE89 3704 0044 0532 0130 00 · Oma Beispiel"],
      ["Crypto", "bc1qoma"],
      ["Twint", "https://t.example"],
      ["Note", "No PayPal please"],
    ]);
    await tap(button("Yes, they're mine"));
    expect(getProfile(ME)).toEqual(theirs);
  });
});

describe("PaymentMethodWizard on a saved method", () => {
  const profile: PaymentProfile = {
    paypalMe: "mia",
    iban: "DE89370400440532013000",
    accountHolder: "Mia Beispiel",
    bic: "COBADEFFXXX",
    crypto: { label: "Coins", address: "4Amonero", network: "monero" },
    customs: [
      { id: "c1", label: "Twint", urlTemplate: "https://t.example/{amount}" },
      { id: "c2", label: "Swish", urlTemplate: "https://s.example/{amount}" },
    ],
    note: "thanks",
  };
  let saved: PaymentProfile[];
  const edit = async (editing: WizardTarget, preferred?: string) => {
    saved = [];
    const p = { ...profile, preferred };
    // Closed first: it stays mounted, and fills itself in when opened.
    for (const open of [false, true]) {
      await show(
        <PaymentMethodWizard
          open={open}
          editing={open ? editing : undefined}
          profile={p}
          onSave={(next) => saved.push(next)}
          onClose={() => {}}
          previewCents={1000}
          currency="EUR"
          reference="Rome"
        />,
      );
    }
  };
  const without = (...keys: (keyof PaymentProfile)[]) => {
    const p = { ...profile };
    for (const k of keys) delete p[k];
    return p;
  };

  it.each<[string, WizardTarget, string, PaymentProfile]>([
    [
      "a provider",
      { kind: "provider", field: "paypalMe" },
      "paypal",
      without("paypalMe"),
    ],
    [
      "the bank account, holder and BIC included",
      { kind: "bank" },
      "bank",
      without("iban", "accountHolder", "bic"),
    ],
    ["the wallet", { kind: "crypto" }, "crypto", without("crypto")],
    [
      "one link of two",
      { kind: "custom", id: "c1" },
      "custom:c1",
      { ...profile, customs: [profile.customs![1]] },
    ],
  ])(
    "removes %s and its preferred mark, and nothing else",
    async (_, target, id, rest) => {
      await edit(target, id);
      await tap(button("Remove "));
      expect(saved).toHaveLength(1);
      expect(JSON.parse(JSON.stringify(saved[0]))).toEqual(rest);

      // Someone else's mark is not touched.
      const other = id === "bank" ? "crypto" : "bank";
      await edit(target, other);
      await tap(button("Remove "));
      expect(saved[0].preferred).toBe(other);
    },
  );

  it("fills in a wallet, and saves what was changed", async () => {
    await edit({ kind: "crypto" });
    expect(field("Name").value).toBe("Coins");
    expect(field("Wallet address").value).toBe("4Amonero");
    expect(host.querySelector("select")!.value).toBe("monero");
    await type(field("Name"), "Savings");
    await tap(button("Save"));
    expect(saved[0].crypto).toEqual({ ...profile.crypto, label: "Savings" });
  });

  it("fills in a link, and saves it under the same id", async () => {
    await edit({ kind: "custom", id: "c2" });
    expect(field("Name").value).toBe("Swish");
    expect(field("Link template").value).toBe("https://s.example/{amount}");
    await type(field("Name"), "Swish SE");
    await enter(field("Name"), true);
    expect(saved).toEqual([]);
    await enter(field("Name"));
    expect(saved[0].customs).toHaveLength(2);
    expect(saved[0].customs).toContainEqual({
      ...profile.customs![1],
      label: "Swish SE",
    });
  });
});

describe("PayUpSheet", () => {
  const sheet = (fromId: string, toId: string) =>
    show(
      <PayUpSheet
        open
        transfer={{ fromId, toId, amountCents: 1500 }}
        direction={fromId === ME ? "pay" : "request"}
        onClose={() => {}}
      />,
    );

  it("records what was paid, how, and by whom", async () => {
    setProfile(BEN, { paypalMe: "ben", bunqMe: "ben" });
    await sheet(ME, BEN);
    await tap(
      Array.from(host.querySelectorAll(".method-tab")).find((t) =>
        t.textContent!.includes("bunq"),
      ),
    );
    await tap(host.querySelector(".open-row a"));
    await tap(button("Mark as paid"));
    await tap(button("Cancel"));
    expect(listSettlements()).toEqual([]);
    await tap(button("Mark as paid"));
    await tap(button("Yes, record it"));
    expect(listSettlements()).toMatchObject([
      {
        fromId: ME,
        toId: BEN,
        amountCents: 1500,
        method: "bunq",
        createdBy: ME,
      },
    ]);
  });

  it("a swipe along the methods doesn't switch to the one it ends on", async () => {
    setProfile(BEN, { paypalMe: "ben", bunqMe: "ben" });
    await sheet(ME, BEN);
    const tabs = Array.from(host.querySelectorAll(".method-tab"));
    const pressed = () => tabs.map((t) => t.getAttribute("aria-pressed"));
    const before = pressed();
    expect(before).toEqual(["true", "false"]);
    tabs[0].dispatchEvent(new Event("pointerdown"));
    tabs[1].dispatchEvent(new Event("pointerup"));
    await settle();
    expect(pressed()).toEqual(before);
    // From the keyboard there is no press to have started anywhere.
    tabs[1].dispatchEvent(new MouseEvent("click", { detail: 0 }));
    await settle();
    expect(pressed()).toEqual(["false", "true"]);
  });

  it("asks for the money with an address that has no payment link", async () => {
    setProfile(ME, {
      crypto: { label: "Doge", address: " D8xyz ", network: "other" },
    });
    await sheet(BEN, ME);
    await tap(button("Ask for the money"));
    expect(chat).toEqual([
      `Hey Ben — ${eur(1500)} whenever you get a chance:\nDoge: D8xyz`,
    ]);
  });
});
