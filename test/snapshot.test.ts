// parseSnapshot reads a file somebody sent to a chat. Whatever is in it, the
// answer is a ledger the app could have made itself, or an error a person can
// read: never a half-import, and never a crash with an engine's own message.
import { describe, expect, it } from "vitest";
import { createDoc, parseProfileFile, parseSnapshot } from "../src/state/doc";

const EXPENSE = {
  id: "e1",
  title: "Pizza",
  amountCents: 3000,
  payerId: "a",
  split: { mode: "even", entries: { a: 1, b: 1 } },
  date: "2026-12-24",
  createdBy: "a",
  editedAt: 1,
};
const SETTLEMENT = {
  id: "s1",
  fromId: "b",
  toId: "a",
  amountCents: 1500,
  date: "2026-12-24",
  createdBy: "b",
};
const expense = (over: object) => ({
  expenses: { e1: { ...EXPENSE, ...over } },
});
const settlement = (over: object) => ({
  settlements: { s1: { ...SETTLEMENT, ...over } },
});
const profile = (p: unknown) => ({ profiles: { a: p } });
const parse = (body: unknown) => parseSnapshot(JSON.stringify(body));

describe("parseSnapshot refuses", () => {
  it.each<[string, unknown, RegExp]>([
    ["null", null, /JSON object/],
    ["a bare string", "hello", /JSON object/],
    ["settings as a list", { settings: [] }, /"settings"/],
    ["members as a list", { members: [] }, /"members"/],
    ["a member that is text", { members: { a: "Anna" } }, /member "a"/],
    ["a member without an id", { members: { a: {} } }, /member "a" has no id/],
    ["an expense that is null", { expenses: { e1: null } }, /expense "e1"/],
    ["no payer", expense({ payerId: "" }), /no payerId/],
    ["an amount above the cap", expense({ amountCents: 1e11 }), /too large/],
    ["an amount past exact integers", expense({ amountCents: 1e20 }), /large/],
    ["no split", expense({ split: null }), /invalid split/],
    [
      "an unknown split mode",
      expense({ split: { mode: "percent", entries: { a: 1 } } }),
      /invalid split/,
    ],
    [
      "nobody in the split",
      expense({ split: { mode: "even", entries: {} } }),
      /participant/,
    ],
    [
      "a share that is text",
      expense({ split: { mode: "weights", entries: { a: "1" } } }),
      /non-numeric split share for "a"/,
    ],
    [
      "a negative weight",
      expense({ split: { mode: "weights", entries: { a: -1, b: 2 } } }),
      /zero or more/,
    ],
    [
      "exact parts that miss the total",
      expense({ split: { mode: "exact", entries: { a: 1000, b: 1000 } } }),
      /add up/,
    ],
    ["a payment that is a list", { settlements: { s1: [] } }, /"s1"/],
    ["a payment without an id", settlement({ id: 7 }), /has no id/],
    ["a payment of nothing", settlement({ amountCents: 0 }), /positive/],
    ["a payment in half cents", settlement({ amountCents: 0.5 }), /whole/],
    ["a payment above the cap", settlement({ amountCents: 1e11 }), /"s1"/],
    ["a payment to nobody", settlement({ toId: "" }), /fromId\/toId/],
    ["a profile that is text", profile("IBAN"), /profile "a"/],
    ["crypto that is text", profile({ crypto: "bc1q" }), /crypto/],
    [
      "crypto without an address",
      profile({ crypto: { label: "B" } }),
      /address/,
    ],
    ["a custom link that is text", profile({ customs: ["x"] }), /custom/],
  ])("%s", (_what, body, reason) => {
    expect(() => parse(body)).toThrow(/^Import failed: /);
    expect(() => parse(body)).toThrow(reason);
  });

  it("JSON's own infinity, 1e999, as a weight", () => {
    const json = JSON.stringify(
      expense({ split: { mode: "weights", entries: { a: 12345 } } }),
    ).replace("12345", "1e999");
    expect(() => parseSnapshot(json)).toThrow(/non-numeric split share/);
  });

  it("without importing the good half of a bad file", () => {
    const s = createDoc();
    s.addVirtualMember("Grandma", 1);
    const before = s.exportSnapshot();
    const body = {
      settings: { groupCurrency: "USD", title: "Other" },
      ...expense({}),
      ...settlement({ amountCents: -1 }),
    };
    expect(() => s.importSnapshot(JSON.stringify(body))).toThrow(/"s1"/);
    expect(s.exportSnapshot()).toBe(before);
  });
});

describe("parseSnapshot fills in what a file leaves out", () => {
  it("everything, for an empty object", () => {
    expect(parse({})).toEqual({
      settings: { groupCurrency: "EUR", title: undefined },
      members: {},
      profiles: {},
      expenses: {},
      settlements: {},
    });
  });

  it("names, dates and authors", () => {
    const { members, expenses, settlements } = parse({
      members: { a: { id: "a", name: 7 } },
      ...expense({
        title: 7,
        date: 7,
        createdBy: undefined,
        editedAt: "yesterday",
      }),
      ...settlement({ date: null, createdBy: "" }),
    });
    expect(members.a).toMatchObject({ name: "a", isVirtual: false });
    expect(expenses.e1).toMatchObject({
      title: "",
      date: "",
      createdBy: "a",
      editedAt: 0,
    });
    expect(settlements.s1).toMatchObject({ date: "", createdBy: "b" });
  });

  it("drops profile fields of the wrong type and keeps the rest", () => {
    const p = parseProfileFile(
      JSON.stringify({
        profile: { iban: 7, paypalMe: ["x"], venmo: "anna", crypto: null },
      }),
    );
    expect(p.venmo).toBe("anna");
    expect(p.iban).toBeUndefined();
    expect(p.paypalMe).toBeUndefined();
    expect(p.crypto).toBeUndefined();
  });

  // The network becomes a link's scheme, so the file must not get to name one.
  it("treats an unknown crypto network as address only", () => {
    const p = parseProfileFile(
      JSON.stringify({
        profile: {
          crypto: { label: "X", address: "a", network: "javascript" },
        },
      }),
    );
    expect(p.crypto).toEqual({ label: "X", address: "a", network: "other" });
  });

  it("cannot reach Object.prototype through a member id", () => {
    parseSnapshot(
      `{"members":{"x":{"id":"__proto__","name":"P","isVirtual":true}}}`,
    );
    expect(({} as { name?: string }).name).toBeUndefined();
  });
});
