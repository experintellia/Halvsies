// What the screens do when something is refused, missing or half filled in:
// the clipboard, a QR code that can't be drawn, a Save that isn't ready, a
// change the document turns down. Each has to say so instead of doing nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "preact";
import {
  addExpense,
  addVirtualMember,
  getProfile,
  importSnapshot,
  listExpenses,
  listMembers,
  setProfile,
} from "../src/state/doc";
import { formatMoney, todayISO, type PaymentProfile } from "../src/state/model";
import { CopyButton } from "../src/ui/components/CopyButton";
import { QR } from "../src/ui/components/QR";
import { ExpenseForm } from "../src/ui/ExpenseForm";
import { MembersSheet } from "../src/ui/MembersSheet";
import { PaymentMethodWizard } from "../src/ui/PaymentMethodWizard";
import { ProfileForm } from "../src/ui/ProfileForm";

let host: HTMLDivElement;

/** Effects land two macrotasks after a render (see test/setup.ts). */
const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 50));

/** Taps ride pointerup in this app (see Row.tsx), so tests must too. */
function tap(el: Element | undefined | null): void {
  if (!el) throw new Error("tap() got no element");
  el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  el.dispatchEvent(new Event("pointerup", { bubbles: true }));
}

/** By visible text or accessible name. */
const button = (name: string): HTMLButtonElement | undefined =>
  Array.from(host.querySelectorAll("button")).find(
    (b) =>
      (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name,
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

const status = (): string =>
  host.querySelector('.form-status[role="status"]')?.textContent ?? "";
/** What a screen reader was last told (announce.ts). */
const announced = (): string =>
  document.querySelector(".sr-only")?.textContent ?? "";

beforeEach(() => {
  importSnapshot("{}"); // shared singleton doc
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(() => {
  render(null, host);
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (document as { execCommand?: unknown }).execCommand;
});

describe("CopyButton", () => {
  /** What the pre-clipboard-API path would put on the clipboard. */
  function stubExecCommand(result: boolean | Error): string[] {
    const copied: string[] = [];
    document.execCommand = () => {
      copied.push((document.activeElement as HTMLTextAreaElement).value);
      if (result instanceof Error) throw result;
      return result;
    };
    return copied;
  }
  const clipboard = (writeText?: (s: string) => Promise<void>): void => {
    vi.spyOn(navigator, "clipboard", "get").mockReturnValue(
      (writeText ? { writeText } : undefined) as Clipboard,
    );
  };
  const IBAN = "DE89 3704 0044 0532 0130 00";

  it.each([
    ["there is no clipboard API", undefined],
    ["the webview denies it", () => Promise.reject(new Error("denied"))],
  ])("copies the old way when %s, and gives focus back", async (_, write) => {
    clipboard(write);
    const copied = stubExecCommand(true);
    render(<CopyButton value={IBAN} />, host);
    button("Copy")!.focus();

    tap(button("Copy"));
    await settle();

    expect(copied).toEqual([IBAN]);
    expect(button("Copied")).toBeDefined();
    expect(document.activeElement).toBe(button("Copied"));
    expect(document.querySelector("textarea")).toBeNull();
  });

  // Claiming "Copied" here would have someone paste an old IBAN.
  it.each([
    ["says no", false],
    ["throws", new Error("blocked")],
  ])("never claims to have copied when that %s too", async (_, result) => {
    clipboard(undefined);
    stubExecCommand(result);
    render(<CopyButton value={IBAN} />, host);

    tap(button("Copy"));
    await settle();

    expect(button("Copy")).toBeDefined();
    expect(button("Copied")).toBeUndefined();
    await vi.waitFor(() => expect(announced()).toMatch(/Couldn't copy/));
  });
});

it("QR says when a payload is too long, instead of drawing nothing", () => {
  // Version 40 at level M, the largest there is, holds 2331 bytes.
  render(<QR payload={"a".repeat(2331)} />, host);
  expect(host.querySelector("svg")).not.toBeNull();
  render(<QR payload={"a".repeat(2332)} />, host);
  expect(host.querySelector("svg")).toBeNull();
  expect(host.textContent).toContain("too long to show as a QR code");
});

describe("ExpenseForm", () => {
  const eur = (cents: number): string => formatMoney(cents, "EUR");
  let closed = 0;

  beforeEach(async () => {
    closed = 0;
    importSnapshot(
      JSON.stringify({
        members: {
          a: { id: "a", name: "Ann" },
          b: { id: "b", name: "Bob" },
          c: { id: "c", name: "Cid" },
        },
      }),
    );
    render(<ExpenseForm open onClose={() => closed++} />, host);
    await settle();
  });

  it("says what is missing only once Save is pressed", async () => {
    expect(status()).toBe("");
    tap(button("Save"));
    await settle();
    expect(status()).toBe("Amount must be more than zero");
    expect(field("Amount").getAttribute("aria-invalid")).toBe("true");
    expect([closed, listExpenses().length]).toEqual([0, 0]);
  });

  it("won't save an expense shared by nobody", async () => {
    await type(field("Amount"), "10");
    for (const row of host.querySelectorAll('[role="checkbox"]')) tap(row);
    await settle();
    tap(button("Save"));
    await settle();
    expect(status()).toBe("Pick at least one participant");
    expect(listExpenses()).toHaveLength(0);
  });

  it("starts exact amounts from an even split and tracks the difference", async () => {
    await type(field("Amount"), "10");
    tap(button("Exact"));
    await settle();
    const part = (name: string) =>
      host.querySelector<HTMLInputElement>(
        `[aria-label="Amount for ${name}"]`,
      )!;
    expect(["Ann", "Bob", "Cid"].map((n) => part(n).value)).toEqual([
      "3.34",
      "3.33",
      "3.33",
    ]);
    expect(host.textContent).toContain("All assigned");

    await type(part("Ann"), "2");
    expect(host.textContent).toContain(`${eur(134)} left to assign`);
    await type(part("Ann"), "5,00");
    expect(host.textContent).toContain(`${eur(166)} over`);
    tap(button("Save"));
    await settle();
    expect(status()).toBe("Exact amounts must add up to the total");
    expect(listExpenses()).toHaveLength(0);

    await type(part("Ann"), "3,34");
    tap(button("Save"));
    await settle();
    expect(closed).toBe(1);
    expect(listExpenses()[0].split).toEqual({
      mode: "exact",
      entries: { a: 334, b: 333, c: 333 },
    });
  });

  it("deletes only on the second press, and is never reopened armed", async () => {
    const e = {
      id: "e1",
      title: "Pizza",
      amountCents: 1000,
      payerId: "a",
      split: { mode: "even" as const, entries: { a: 1, b: 1 } },
      date: "2026-12-24",
      createdBy: "a",
      editedAt: 0,
    };
    addExpense(e);
    const show = async (open: boolean) => {
      render(
        <ExpenseForm open={open} expense={e} onClose={() => closed++} />,
        host,
      );
      await settle();
    };
    await show(true);
    tap(button("Delete"));
    await settle();
    expect(listExpenses()).toHaveLength(1);

    await show(false);
    await show(true);
    tap(button("Delete"));
    await settle();
    expect(listExpenses()).toHaveLength(1);
    tap(button("Really delete?"));
    expect(listExpenses()).toHaveLength(0);
    expect(closed).toBe(1);
  });
});

describe("MembersSheet", () => {
  const names = () => listMembers().map((m) => m.name);
  const show = async () => {
    render(<MembersSheet open onClose={() => {}} />, host);
    await settle();
  };

  it("adds a name, but not a blank one", async () => {
    await show();
    const input = host.querySelector<HTMLInputElement>(
      '[placeholder="Grandma"]',
    )!;
    await type(input, "   ");
    tap(button("Add"));
    expect(names()).toEqual([]);

    await type(input, " Oma ");
    tap(button("Add"));
    await settle();
    expect(names()).toEqual(["Oma"]);
    expect(input.value).toBe("");
  });

  it("puts the old name back when the new one is refused", async () => {
    addVirtualMember("Oma", 1);
    await show();
    const input = host.querySelector<HTMLInputElement>(".name-edit")!;
    input.value = "  ";
    input.dispatchEvent(new Event("blur"));
    await settle();
    expect(input.value).toBe("Oma");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Not renamed — a name cannot be empty.",
    );

    input.value = "Grandma";
    input.dispatchEvent(new Event("blur"));
    await settle();
    expect(names()).toEqual(["Grandma"]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("PaymentMethodWizard", () => {
  let saved: PaymentProfile[];
  const show = async (editing: { kind: "bank" | "crypto" | "custom" }) => {
    saved = [];
    const wizard = (open: boolean) => (
      <PaymentMethodWizard
        open={open}
        editing={editing}
        profile={{}}
        onSave={(p) => saved.push(p)}
        onClose={() => {}}
        previewCents={1000}
        currency="EUR"
        reference="Rome"
      />
    );
    render(wizard(true), host);
    await settle();
  };
  const save = async () => {
    tap(button("Save"));
    await settle();
  };

  it("won't save a bank account a transfer would bounce from", async () => {
    await show({ kind: "bank" });
    await save();
    expect(status()).toBe("Fill in “IBAN” first.");

    await type(field("IBAN"), "DE89 3704 0044 0532 0130 01");
    expect(status()).toBe("That doesn't look like a valid IBAN.");

    await type(field("IBAN"), "de89 3704 0044 0532 0130 00");
    expect(status()).toBe(""); // hasn't got to the holder yet
    await save();
    expect(status()).toBe("Banks need the account holder's name.");

    await type(field("Account holder name"), " Anna Beispiel ");
    await type(field("BIC (optional)"), "COBADE");
    expect(status()).toBe("That doesn't look like a valid BIC.");
    await save();
    expect(saved).toEqual([]);

    await type(field("BIC (optional)"), "coba deff xxx");
    await save();
    expect(saved).toEqual([
      {
        iban: "DE89370400440532013000",
        accountHolder: "Anna Beispiel",
        bic: "COBADEFFXXX",
        preferred: undefined,
      },
    ]);
  });

  it("won't save an unsafe or nameless custom link", async () => {
    await show({ kind: "custom" });
    await type(field("Link template"), "javascript:alert(1)");
    expect(status()).toBe("Template must start with https://.");
    expect(host.querySelector("a")).toBeNull(); // no test link to it either
    await type(field("Link template"), "https://pay.example/{amount}/{ref}");
    await save();
    expect(status()).toBe("Give the link a name.");
    expect(saved).toEqual([]);

    await type(field("Name"), "Twint");
    expect(host.querySelector("a")?.getAttribute("href")).toBe(
      "https://pay.example/10.00/Rome",
    );
    await save();
    expect(saved[0].customs).toMatchObject([
      { label: "Twint", urlTemplate: "https://pay.example/{amount}/{ref}" },
    ]);
  });
});

it("ProfileForm without a host shows the screen and saves nothing", async () => {
  render(<ProfileForm />, host);
  const note = host.querySelector("textarea")!;
  note.value = "IBAN please";
  note.dispatchEvent(new Event("input", { bubbles: true }));
  note.dispatchEvent(new Event("blur"));
  await settle();
  expect(host.textContent).toContain("No payment methods yet");
  expect(getProfile("")).toBeUndefined();
});

describe("the note to payers", () => {
  const me = "note@x.de";
  const area = () => host.querySelector("textarea") as HTMLTextAreaElement;
  const leave = async () => {
    area().dispatchEvent(new Event("blur", { bubbles: true }));
    area().dispatchEvent(new Event("focusout", { bubbles: true }));
    await settle();
  };

  it("shows and keeps a note that arrives while the screen is open", async () => {
    render(<ProfileForm memberId={me} />, host);
    await settle();
    setProfile(me, { paypalMe: "anna", note: "IBAN please" });
    await settle();
    expect(area().value).toBe("IBAN please");
    await leave();
    expect(getProfile(me)?.note).toBe("IBAN please");
  });

  it("saves what was typed, and an emptied note is removed", async () => {
    setProfile(me, { paypalMe: "anna", note: "old" });
    render(<ProfileForm memberId={me} />, host);
    await settle();
    for (const text of ["new", ""]) {
      area().value = text;
      area().dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      await leave();
      expect(getProfile(me)?.note).toBe(text || undefined);
    }
  });
});

describe("todayISO", () => {
  it("is the local date just after midnight, whatever UTC says", () => {
    const at = (h: number) => new Date(2026, 7, 2, h, 30).getTime();
    expect(todayISO(at(0))).toBe("2026-08-02");
    expect(todayISO(at(23))).toBe("2026-08-02");
  });
});
