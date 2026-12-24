// What the chat does to a shared ledger: updates that arrive late, twice, out
// of order or not until next week, and people who change the same thing before
// they hear from each other. convergence.test.ts has the everyday cases (add,
// edit, delete, pay on two peers); this file has the awkward ones.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { WebxdcProvider, type WebxdcTransport } from "y-webxdc";
import { createDoc, expenseChanges, type Store } from "../src/state/doc";
import { netBalances, validateSplit } from "../src/state/balances";
import { simplifyDebts } from "../src/state/simplify";
import {
  moneyUnit,
  type Expense,
  type MemberId,
  type Split,
} from "../src/state/model";
import { installWebxdc, uninstallWebxdc } from "./webxdc-mock";

const ANNA = "a@x.de";
const BOB = "b@x.de";
const CAROL = "c@x.de";

function push(from: Store, to: Store): void {
  Y.applyUpdateV2(to.doc, Y.encodeStateAsUpdateV2(from.doc));
}

function syncAll(...peers: Store[]): void {
  for (const p of peers) push(p, peers[0]);
  for (const p of peers) push(peers[0], p);
}

/**
 * A peer whose writes win (high) or lose (low) against another's made at the
 * same moment: Yjs settles two writes to one key by client id. Pinning it lets
 * a test check both outcomes instead of whichever the run happened to draw.
 */
function peer(clientId: number, addr?: string, name = ""): Store {
  const s = createDoc();
  s.doc.clientID = clientId;
  if (addr) s.registerSelf(addr, name || addr);
  return s;
}

const balancesOf = (s: Store): Record<MemberId, number> =>
  netBalances(
    s.listExpenses(),
    s.listSettlements(),
    s.listMembers().map((m) => m.id),
    moneyUnit(s.getSettings().groupCurrency),
  );

/** Everything a screen can show, for comparing two peers. */
const view = (s: Store): unknown => ({
  settings: s.getSettings(),
  members: s.listMembers(),
  profiles: s.listMembers().map((m) => s.getProfile(m.id)),
  expenses: s.listExpenses(),
  settlements: s.listSettlements(),
  balances: balancesOf(s),
});

/** Same view everywhere, a ledger that adds up, and one a backup accepts. */
function expectAgreement(...peers: Store[]): void {
  for (const p of peers) {
    expect(view(p)).toEqual(view(peers[0]));
    const balances = balancesOf(p);
    expect(Object.values(balances).reduce((x, y) => x + y, 0)).toBe(0);
    expect(() => simplifyDebts(balances)).not.toThrow();
    for (const e of p.listExpenses()) expect(validateSplit(e)).toBeNull();
  }
}

function expense(id: string, over: Partial<Expense> = {}): Expense {
  return {
    id,
    title: `Expense ${id}`,
    amountCents: 3000,
    payerId: ANNA,
    split: { mode: "even", entries: { [ANNA]: 1, [BOB]: 1 } },
    date: "2026-07-30",
    createdBy: ANNA,
    editedAt: 1,
    ...over,
  };
}

const payment = (fromId: MemberId, toId: MemberId, amountCents: number) => ({
  fromId,
  toId,
  amountCents,
  date: "2026-07-30",
  createdBy: fromId,
});

/** Run a scenario twice, so that each side's writes win once. */
const bothOrders = describe.each([
  ["Anna's write wins", 2, 1],
  ["Bob's write wins", 1, 2],
] as const);

/** Anna and Bob, in sync, with whatever `setup` put in the ledger. */
function pair(
  [ca, cb]: readonly [number, number],
  setup: (a: Store) => void = () => {},
): [Store, Store] {
  const a = peer(ca, ANNA, "Anna");
  const b = peer(cb, BOB, "Bob");
  setup(a);
  syncAll(a, b);
  return [a, b];
}

// --- random operations over a bad connection ----------------------------------

/** mulberry32: small, seeded, the same on every machine. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fuzz(seed: number, steps: number): Store[] {
  const rnd = random(seed);
  // newId() draws its suffix from Math.random.
  vi.spyOn(Math, "random").mockImplementation(rnd);
  const int = (n: number): number => Math.floor(rnd() * n);
  const pick = <T>(xs: T[]): T | undefined => xs[int(xs.length)];
  const addrs = [ANNA, BOB, CAROL, "d@x.de"];
  /** every update anyone made, as sent: incremental, so order matters */
  const log: Uint8Array[] = [];
  const backups: string[] = [];
  let clock = 1_700_000_000_000;
  let clients = 0;

  const open = (state?: Uint8Array): Store => {
    const s = createDoc();
    s.doc.clientID = 1 + int(1000) * 1000 + clients++;
    if (state) Y.applyUpdateV2(s.doc, state);
    s.doc.on("updateV2", (u: Uint8Array, origin: unknown) => {
      if (origin !== "remote") log.push(u);
    });
    return s;
  };
  const deliver = (s: Store, u: Uint8Array): void =>
    Y.applyUpdateV2(s.doc, u, "remote");

  const randomSplit = (ids: MemberId[], amountCents: number): Split => {
    const some = ids.filter(() => rnd() < 0.7);
    const who = some.length > 0 ? some : [ids[0]];
    const mode = pick<Split["mode"]>(["even", "weights", "exact"])!;
    const entries: Record<MemberId, number> = {};
    let left = amountCents;
    who.forEach((id, i) => {
      const part = i === who.length - 1 ? left : int(left + 1);
      left -= part;
      entries[id] =
        mode === "even" ? 0 : mode === "weights" ? 1 + int(4) : part;
    });
    return { mode, entries };
  };

  const act = (s: Store, addr: string): void => {
    s.registerSelf(addr, addr[0].toUpperCase());
    const ids = s.listMembers().map((m) => m.id);
    const now = clock++;
    const amountCents = 1 + int(20000);
    const e = pick(s.listExpenses());
    const m = pick(s.listMembers());
    switch (int(14)) {
      case 0:
      case 1:
      case 2: {
        s.addExpense({
          id: `${now}`,
          title: `T${now}`,
          amountCents,
          payerId: pick(ids)!,
          split: randomSplit(ids, amountCents),
          date: "2026-07-30",
          createdBy: addr,
          editedAt: now,
        });
        break;
      }
      case 3:
      case 4:
      case 5: {
        if (!e) break;
        // As the form does: a valid expense, then only what differs from it.
        const total = rnd() < 0.5 ? amountCents : e.amountCents;
        const after = {
          title: rnd() < 0.5 ? `T${now}` : e.title,
          amountCents: total,
          payerId: rnd() < 0.3 ? pick(ids)! : e.payerId,
          split:
            total === e.amountCents && rnd() < 0.5
              ? e.split
              : randomSplit(ids, total),
          date: e.date,
        };
        s.updateExpense(e.id, expenseChanges(e, after), now);
        break;
      }
      case 6:
        if (e) s.deleteExpense(e.id);
        break;
      case 7: {
        const t = pick(simplifyDebts(balancesOf(s)));
        if (t) s.recordPayment({ ...payment(t.fromId, t.toId, t.amountCents) });
        break;
      }
      case 8: {
        const p = pick(s.listSettlements());
        if (p) s.deleteSettlement(p.id);
        break;
      }
      case 9:
        s.addVirtualMember(`V${now}`, now);
        break;
      case 10:
        if (m) s.removeMember(m.id);
        break;
      case 11:
        if (m) s.claimMember(m.id);
        break;
      case 12:
        if (m && rnd() < 0.5) s.renameMember(m.id, `N${now}`);
        else {
          s.setSettings({
            title: `G${now}`,
            groupCurrency: pick(["EUR", "JPY", "CHF"]),
          });
        }
        break;
      case 13: {
        if (rnd() < 0.5) backups.push(s.exportSnapshot());
        const file = pick(backups);
        if (file && rnd() < 0.3) s.importSnapshot(file, { merge: rnd() < 0.5 });
        break;
      }
    }
  };

  const peers = addrs.map(() => open());
  for (let step = 0; step < steps; step++) {
    const i = int(peers.length);
    act(peers[i], addrs[i]);
    // Some of what was sent reaches somebody: any update, in any order, even
    // one they already have or whose predecessors they have not seen.
    for (let n = int(4); n > 0; n--) deliver(pick(peers)!, pick(log)!);
    // Now and then somebody catches up, or reopens from their saved state.
    if (rnd() < 0.05) for (const u of log) deliver(peers[i], u);
    if (rnd() < 0.05) {
      peers[i] = open(Y.encodeStateAsUpdateV2(peers[i].doc));
    }
  }
  // Everybody hears everything in the end, each in their own order.
  peers.push(open());
  for (const p of peers) {
    const order = log.map((u) => ({ u, at: rnd() }));
    order.sort((x, y) => x.at - y.at);
    for (const { u } of order) deliver(p, u);
  }
  return peers;
}

describe("random operations over a bad connection", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))(
    "seed %i ends up the same for everyone",
    (seed) => {
      const peers = fuzz(seed, 120);
      expectAgreement(...peers);
      // …and the result is a ledger the app would restore from its own backup.
      const restored = createDoc();
      restored.importSnapshot(peers[0].exportSnapshot());
      expect(balancesOf(restored)).toEqual(balancesOf(peers[0]));
    },
  );
});

// --- one expense, two people --------------------------------------------------

bothOrders("deleting and editing at the same moment (%s)", (_, ca, cb) => {
  it("a second edit after the delete arrives does not bring it back", () => {
    const [a, b] = pair([ca, cb], (s) => s.addExpense(expense("001")));
    a.deleteExpense("001");
    push(a, b);
    // Bob's form was still open on it.
    b.updateExpense("001", { amountCents: 5000 }, 10);
    syncAll(a, b);

    expect(b.listExpenses()).toEqual([]);
    expectAgreement(a, b);
  });

  it("two edits against one delete come back with both edits", () => {
    const c = peer(3, CAROL, "Carol");
    const [a, b] = pair([ca, cb], (s) =>
      s.addExpense(expense("001", { category: "food" })),
    );
    syncAll(a, b, c);
    a.deleteExpense("001");
    b.updateExpense("001", { amountCents: 5000 }, 10);
    c.updateExpense("001", { title: "Dinner" }, 11);
    syncAll(c, a, b);

    expect(a.listExpenses()).toHaveLength(1);
    expect(a.listExpenses()[0]).toMatchObject({
      ...expense("001", { category: "food" }),
      title: "Dinner",
      amountCents: 5000,
      editedAt: expect.any(Number),
    });
    expectAgreement(a, b, c);
  });

  it("deleting it again after it came back leaves nothing behind", () => {
    const [a, b] = pair([ca, cb], (s) => s.addExpense(expense("001")));
    a.deleteExpense("001");
    b.updateExpense("001", { title: "Dinner" }, 10);
    syncAll(a, b);
    a.deleteExpense("001");
    syncAll(a, b);

    for (const p of [a, b]) {
      expect(p.listExpenses()).toEqual([]);
      expect(p.doc.getMap("expenseEdits").size).toBe(0);
    }
  });
});

bothOrders("total, split and participants at once (%s)", (_, ca, cb) => {
  const splits: Record<string, [before: Split, after: Split]> = {
    even: [
      { mode: "even", entries: { [ANNA]: 0, [BOB]: 0 } },
      { mode: "even", entries: { [ANNA]: 0, [BOB]: 0, [CAROL]: 0 } },
    ],
    weights: [
      { mode: "weights", entries: { [ANNA]: 1, [BOB]: 2 } },
      { mode: "weights", entries: { [BOB]: 3, [CAROL]: 1 } },
    ],
    exact: [
      { mode: "exact", entries: { [ANNA]: 1000, [BOB]: 2000 } },
      { mode: "exact", entries: { [ANNA]: 500, [BOB]: 0, [CAROL]: 2500 } },
    ],
  };
  const modes = Object.keys(splits);
  const cases = modes.flatMap((x) => modes.map((y) => [x, y] as const));

  it.each(cases)("%s to %s", (from, to) => {
    const c = peer(3, CAROL, "Carol");
    const [a, b] = pair([ca, cb], (s) =>
      s.addExpense(expense("001", { split: splits[from][0] })),
    );
    syncAll(a, b, c);
    a.updateExpense("001", { amountCents: 4001 }, 10);
    b.updateExpense("001", { split: splits[to][1] }, 11);
    c.updateExpense("001", { payerId: CAROL }, 12);
    syncAll(b, a, c);

    const [e] = a.listExpenses();
    expect(e).toMatchObject({ amountCents: 4001, payerId: CAROL });
    expect(e.split.mode).toBe(to);
    expect(Object.keys(e.split.entries).sort()).toEqual(
      Object.keys(splits[to][1].entries).sort(),
    );
    // Nobody who was left out, or put in for nothing, is charged.
    if (to === "exact") expect(e.split.entries[BOB]).toBe(0);
    expectAgreement(a, b, c);
  });
});

// --- members ------------------------------------------------------------------

describe("removing a member an offline peer still uses", () => {
  // What such a member should be called is an open question; that nobody's
  // money changes or goes missing is not.
  it("keeps the expense and the payment, and the ledger adds up", () => {
    const [a, b] = pair([1, 2]);
    const gran = a.addVirtualMember("Grandma", 1).id;
    syncAll(a, b);

    expect(a.removeMember(gran)).toBeNull();
    b.addExpense(
      expense("001", {
        payerId: gran,
        split: { mode: "even", entries: { [gran]: 1, [ANNA]: 1, [BOB]: 1 } },
      }),
    );
    b.recordPayment(payment(BOB, gran, 1000));
    syncAll(a, b);

    expect(balancesOf(a)).toEqual({ [gran]: 1000, [ANNA]: -1000, [BOB]: 0 });
    expectAgreement(a, b);
  });
});

bothOrders("claiming a member while others work (%s)", (_, ca, cb) => {
  let gran = "";
  /** Grandma paid 001 for Anna and herself. */
  const withGran = (): [Store, Store] =>
    pair([ca, cb], (s) => {
      gran = s.addVirtualMember("Grandma", 1).id;
      s.addExpense(
        expense("001", {
          payerId: gran,
          split: { mode: "even", entries: { [gran]: 1, [ANNA]: 1 } },
        }),
      );
    });

  it("an edit naming them lands on the claimer", () => {
    const [a, b] = withGran();
    b.claimMember(gran);
    a.updateExpense(
      "001",
      { split: { mode: "exact", entries: { [gran]: 1000, [ANNA]: 2000 } } },
      10,
    );
    syncAll(a, b);

    expect(balancesOf(a)).toEqual({ [ANNA]: -2000, [BOB]: 2000 });
    expectAgreement(a, b);
  });

  it("a delete stays deleted", () => {
    const [a, b] = withGran();
    b.claimMember(gran);
    a.deleteExpense("001");
    syncAll(a, b);

    expect(a.listExpenses()).toEqual([]);
    expect(balancesOf(a)).toEqual({ [ANNA]: 0, [BOB]: 0 });
    expectAgreement(a, b);
  });

  it("a payment to them settles the debt to the claimer", () => {
    const [a, b] = withGran();
    b.claimMember(gran);
    a.recordPayment(payment(ANNA, gran, 1500));
    syncAll(a, b);

    expect(a.listSettlements()).toMatchObject([{ fromId: ANNA, toId: BOB }]);
    expect(simplifyDebts(balancesOf(b))).toEqual([]);
    expectAgreement(a, b);
  });

  it("removing them does not undo the claim", () => {
    const [a, b] = pair([ca, cb], (s) => {
      gran = s.addVirtualMember("Grandma", 1).id;
    });
    b.claimMember(gran);
    a.removeMember(gran);
    b.addExpense(expense("001", { payerId: gran }));
    syncAll(a, b);

    expect(a.listMembers().map((m) => m.id)).toEqual([ANNA, BOB]);
    expect(a.listExpenses()[0].payerId).toBe(BOB);
    expectAgreement(a, b);
  });
});

describe("claims that point at each other", () => {
  /**
   * A backup naming everyone, restored before any of them opened the app: to
   * each of them the others look unclaimed. Each then claims the next one.
   */
  function claimInCircle(addrs: MemberId[]): Store[] {
    const file = createDoc();
    for (const addr of addrs) file.registerSelf(addr, addr[0].toUpperCase());
    file.addExpense(
      expense("001", {
        payerId: addrs[0],
        split: { mode: "exact", entries: { [addrs[1]]: 3000 } },
      }),
    );
    file.recordPayment(payment(addrs[1], addrs[0], 1000));
    const importer = peer(50);
    importer.importSnapshot(file.exportSnapshot());

    const claimed = addrs.map((addr, i) => {
      const name = addr[0].toUpperCase();
      const first = peer(1 + i);
      push(importer, first);
      first.registerSelf(addr, name);
      // Reopened, still offline: a new session writes under a new client id.
      // That is what lets every claim beat its target's own registration.
      const s = peer(100 + i);
      push(first, s);
      s.registerSelf(addr, name);
      expect(s.claimMember(addrs[(i + 1) % addrs.length])).toBeNull();
      return s;
    });
    syncAll(...claimed);
    addrs.forEach((addr, i) => {
      const claimer = addrs[(i + addrs.length - 1) % addrs.length];
      expect(claimed[0].getMember(addr)?.mergedInto).toBe(claimer);
    });
    return claimed;
  }

  it.each([2, 3])("%i people in a circle all stay themselves", (n) => {
    const addrs = [ANNA, BOB, CAROL].slice(0, n);
    const peers = claimInCircle(addrs);
    const others = Object.fromEntries(addrs.map((id) => [id, 0]));

    for (const p of peers) {
      expect(p.listMembers().map((m) => m.id)).toEqual(addrs);
      expect(balancesOf(p)).toEqual({ ...others, [ANNA]: 2000, [BOB]: -2000 });
    }
    expectAgreement(...peers);
  });

  it("somebody claimed by one of them still counts as that person", () => {
    const peers = claimInCircle([ANNA, BOB]);
    const gran = peers[0].addVirtualMember("Grandma", 1).id;
    peers[0].addExpense(expense("002", { payerId: gran }));
    peers[0].claimMember(gran);
    syncAll(...peers);

    expect(peers[1].listExpenses()[1].payerId).toBe(ANNA);
    expect(peers[1].listMembers().map((m) => m.id)).toEqual([ANNA, BOB]);
    expectAgreement(...peers);
  });

  it("a chain made at the same moment ends at its last claimer", () => {
    // Dan claims Grandma while Carol, to whom Dan is only a name, claims him.
    const file = createDoc();
    const gran = file.addVirtualMember("Grandma", 1).id;
    file.registerSelf("d@x.de", "Dan");
    file.addExpense(expense("001", { payerId: gran, createdBy: gran }));
    const c = peer(9, CAROL, "Carol");
    c.importSnapshot(file.exportSnapshot());
    const d = peer(1);
    push(c, d);
    d.registerSelf("d@x.de", "Dan");
    d.claimMember(gran);
    c.claimMember("d@x.de");
    syncAll(c, d);

    expect(d.getMember("d@x.de")?.mergedInto).toBe(CAROL);
    expect(d.listExpenses()[0].payerId).toBe(CAROL);
    expectAgreement(c, d);

    // Dan opens the app again: he and Grandma are his.
    d.registerSelf("d@x.de", "Dan");
    syncAll(c, d);
    expect(c.listExpenses()[0].payerId).toBe("d@x.de");
    expectAgreement(c, d);
  });
});

// --- backups ------------------------------------------------------------------

bothOrders("restoring a backup while others write (%s)", (_, ca, cb) => {
  describe.each([
    ["replace", false],
    ["merge", true],
  ])("%s", (_mode, merge) => {
    it("keeps the expense, payment and member added meanwhile", () => {
      const [a, b] = pair([ca, cb], (s) => s.addExpense(expense("001")));
      const backup = a.exportSnapshot();
      a.importSnapshot(backup, { merge });
      const gran = b.addVirtualMember("Grandma", 1).id;
      b.addExpense(expense("002", { payerId: gran }));
      b.recordPayment(payment(BOB, ANNA, 1500));
      syncAll(a, b);

      expect(a.listExpenses().map((e) => e.id)).toEqual(["001", "002"]);
      expect(a.listSettlements()).toHaveLength(1);
      expect(a.listMembers()).toHaveLength(3);
      expect(balancesOf(a)[gran]).toBe(3000);
      expectAgreement(a, b);
    });

    it("keeps both what it restored and a rename made meanwhile", () => {
      const [a, b] = pair([ca, cb], (s) => s.addExpense(expense("001")));
      const backup = a.exportSnapshot();
      b.updateExpense("001", { amountCents: 1, payerId: BOB }, 10); // oops
      syncAll(a, b);
      a.importSnapshot(backup, { merge });
      b.updateExpense("001", { title: "Dinner" }, 11);
      syncAll(a, b);

      expect(a.listExpenses()).toHaveLength(1);
      expect(a.listExpenses()[0]).toMatchObject({
        title: "Dinner",
        amountCents: 3000,
        payerId: ANNA,
      });
      expectAgreement(a, b);
    });

    it("two people restoring the same file get it once", () => {
      const [a, b] = pair([ca, cb], (s) => {
        s.addExpense(expense("001"));
        s.recordPayment(payment(BOB, ANNA, 500));
      });
      const backup = a.exportSnapshot();
      a.deleteExpense("001");
      syncAll(a, b);
      a.importSnapshot(backup, { merge });
      b.importSnapshot(backup, { merge });
      syncAll(a, b);

      expect(balancesOf(b)).toEqual({ [ANNA]: 1000, [BOB]: -1000 });
      expect(a.listMembers().every((m) => !m.isVirtual)).toBe(true);
      expectAgreement(a, b);
    });
  });
});

// --- payments and settings ----------------------------------------------------

bothOrders("payments and settings at the same moment (%s)", (_, ca, cb) => {
  it("deleting one payment does not swallow another recorded meanwhile", () => {
    const [a, b] = pair([ca, cb], (s) =>
      s.recordPayment(payment(BOB, ANNA, 1500)),
    );
    a.deleteSettlement(a.listSettlements()[0].id);
    b.recordPayment(payment(BOB, ANNA, 1500));
    syncAll(a, b);

    expect(a.listSettlements()).toHaveLength(1);
    expect(balancesOf(a)).toEqual({ [ANNA]: -1500, [BOB]: 1500 });
    expectAgreement(a, b);
  });

  it("both deleting it deletes it once, and it can be recorded again", () => {
    const [a, b] = pair([ca, cb], (s) =>
      s.recordPayment(payment(BOB, ANNA, 1500)),
    );
    const [{ id }] = a.listSettlements();
    a.deleteSettlement(id);
    b.deleteSettlement(id);
    syncAll(a, b);
    expect(b.listSettlements()).toEqual([]);

    b.recordPayment(payment(BOB, ANNA, 1500));
    syncAll(a, b);
    expect(a.listSettlements()).toHaveLength(1);
    expectAgreement(a, b);
  });

  it("recording and deleting a payment leaves one recorded meanwhile alone", () => {
    const [a, b] = pair([ca, cb], (s) => s.addExpense(expense("001")));
    a.recordPayment(payment(BOB, ANNA, 1500));
    a.deleteSettlement(a.listSettlements()[0].id);
    b.recordPayment(payment(BOB, ANNA, 1500));
    syncAll(a, b);

    expect(a.listSettlements()).toHaveLength(1);
    expect(balancesOf(a)).toEqual({ [ANNA]: 0, [BOB]: 0 });
    expectAgreement(a, b);
  });

  it("a payment both recorded is one, and deleting it deletes both entries", () => {
    const [a, b] = pair([ca, cb], (s) => s.addExpense(expense("001")));
    a.recordPayment({ ...payment(BOB, ANNA, 1500), createdBy: ANNA });
    b.recordPayment({
      ...payment(BOB, ANNA, 1500),
      createdBy: BOB,
      method: "PayPal",
    });
    syncAll(a, b);
    expect(a.listSettlements()).toHaveLength(1);
    expectAgreement(a, b); // on which of the two entries to show, too

    b.deleteSettlement(b.listSettlements()[0].id);
    syncAll(a, b);
    expect(a.listSettlements()).toEqual([]);
    expectAgreement(a, b);
  });

  it("deleting a restored payment leaves the one someone else restored", () => {
    const [a, b] = pair([ca, cb], (s) =>
      s.recordPayment(payment(BOB, ANNA, 1500)),
    );
    const backup = a.exportSnapshot();
    a.importSnapshot(backup, { merge: true });
    a.deleteSettlement(a.listSettlements()[0].id);
    b.importSnapshot(backup, { merge: true });
    expect(b.listSettlements()).toHaveLength(1);
    syncAll(a, b);
    expect(a.listSettlements()).toHaveLength(1);
    expectAgreement(a, b);
  });

  it("a new group name and a new currency both stick", () => {
    const [a, b] = pair([ca, cb], (s) =>
      s.setSettings({ title: "Trip", groupCurrency: "EUR" }),
    );
    a.setSettings({ title: "Rome" });
    b.setSettings({ groupCurrency: "CHF" });
    syncAll(a, b);
    expect(a.getSettings()).toEqual({ title: "Rome", groupCurrency: "CHF" });

    a.setSettings({ groupCurrency: "GBP" });
    b.setSettings({ groupCurrency: "SEK" });
    syncAll(a, b);
    expect(a.getSettings().groupCurrency).toBe(ca > cb ? "GBP" : "SEK");
    expectAgreement(a, b);
  });
});

// --- through the real provider ------------------------------------------------

type Sent = Parameters<WebxdcTransport["sendUpdate"]>[0];
type Listener = Parameters<WebxdcTransport["setUpdateListener"]>[0];

/**
 * A chat: every update sent goes on one numbered list, and each device gets
 * the list from the start, its own updates included, as webxdc promises.
 * A device that is offline neither sends nor receives until it is back.
 */
function chat() {
  const updates: string[] = [];
  const devices: Array<{ catchUp(): void }> = [];
  return {
    updates,
    device() {
      let online = true;
      let listener: Listener | undefined;
      let seen = 0;
      const outbox: string[] = [];
      const device = {
        catchUp(): void {
          while (online && listener && seen < updates.length) {
            const update = JSON.parse(updates[seen++]) as Sent;
            listener({ ...update, serial: seen, max_serial: updates.length });
          }
        },
        setOnline(on: boolean): void {
          online = on;
          if (on) updates.push(...outbox.splice(0));
          for (const d of devices) d.catchUp();
        },
        sendUpdate(update: Sent): void {
          (online ? updates : outbox).push(JSON.stringify(update));
          for (const d of devices) d.catchUp();
        },
        setUpdateListener(cb: Listener): Promise<void> {
          listener = cb;
          device.catchUp();
          return Promise.resolve();
        },
        sendUpdateInterval: 10_000,
        sendUpdateMaxSize: 128_000,
      };
      devices.push(device);
      return device;
    },
  };
}

describe("two devices through the real provider", () => {
  const providers: WebxdcProvider[] = [];
  afterEach(() => {
    for (const p of providers.splice(0)) p.destroy();
    vi.useRealTimers();
  });

  function connect(group: ReturnType<typeof chat>) {
    const store = createDoc();
    const device = group.device();
    const provider = new WebxdcProvider({
      webxdc: device,
      ydoc: store.doc,
      getEditInfo: store.editInfo,
      autosaveInterval: 10_000,
    });
    providers.push(provider);
    return { store, device, provider };
  }

  // createDoc() stores have no provider of their own to flush, so here nothing
  // but the timer can send: the safety net, on its own.
  it("the autosave timer alone delivers, once, and then stays quiet", () => {
    vi.useFakeTimers();
    const group = chat();
    const a = connect(group);
    const b = connect(group);
    a.store.registerSelf(ANNA, "Anna");
    a.store.addExpense(expense("001"));
    a.store.updateExpense("001", { title: "Dinner" }, 10);

    vi.advanceTimersByTime(9_999);
    expect(group.updates).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(group.updates).toHaveLength(1);
    expect(b.store.listExpenses()[0].title).toBe("Dinner");
    expectAgreement(a.store, b.store);

    // What arrives is not sent on: two devices must not echo each other.
    vi.advanceTimersByTime(60_000);
    expect(group.updates).toHaveLength(1);
  });

  it("devices that worked offline meet in the middle", () => {
    vi.useFakeTimers();
    const group = chat();
    const a = connect(group);
    const b = connect(group);
    a.store.registerSelf(ANNA, "Anna");
    b.store.registerSelf(BOB, "Bob");
    a.store.addExpense(expense("001"));
    vi.advanceTimersByTime(10_000);

    a.device.setOnline(false);
    b.device.setOnline(false);
    a.store.updateExpense("001", { amountCents: 5000 }, 10);
    a.store.recordPayment(payment(BOB, ANNA, 1500));
    vi.advanceTimersByTime(10_000);
    a.store.addExpense(expense("002"));
    b.store.updateExpense("001", { title: "Dinner" }, 11);
    b.store.recordPayment(payment(BOB, ANNA, 1500));
    vi.advanceTimersByTime(10_000);
    expect(group.updates).toHaveLength(2);
    b.device.setOnline(true);
    a.device.setOnline(true);

    expect(a.store.listExpenses()).toMatchObject([
      { title: "Dinner", amountCents: 5000 },
      { id: "002" },
    ]);
    expect(b.store.listSettlements()).toHaveLength(1);
    expectAgreement(a.store, b.store);

    // Someone added to the group only now gets it all from the chat.
    const late = connect(group);
    late.store.registerSelf(CAROL, "Carol");
    vi.advanceTimersByTime(10_000);
    expect(late.store.listExpenses()).toHaveLength(2);
    expect(a.store.listMembers()).toHaveLength(3);
    expectAgreement(a.store, b.store, late.store);
  });

  it("the app itself sends on every write, and reopens where it left off", async () => {
    const group = chat();
    const open = async (selfAddr: string, selfName: string) => {
      vi.resetModules(); // doc.ts holds the one document of a running app
      const { sendUpdate, setUpdateListener } = group.device();
      Object.assign(installWebxdc({ selfAddr, selfName }), {
        sendUpdate,
        setUpdateListener,
      });
      const app = await import("../src/state/doc");
      providers.push(app.provider!);
      await app.whenHydrated();
      app.ensureSelfRegistered();
      return app;
    };
    try {
      const a = await open(ANNA, "Anna");
      const b = await open(BOB, "Bob");
      a.addExpense(expense("001"));
      expect(b.listExpenses()).toHaveLength(1);
      b.updateExpense("001", { amountCents: 5000 }, 10);
      a.provider!.destroy(); // Anna closes the app
      b.recordPayment(payment(BOB, ANNA, 2500));

      const sent = group.updates.length;
      const again = await open(ANNA, "Anna");
      expect(group.updates).toHaveLength(sent); // opening writes nothing
      expect(again.listExpenses()).toEqual(b.listExpenses());
      expect(again.listSettlements()).toEqual(b.listSettlements());
      expect(again.listMembers().map((m) => m.name)).toEqual(["Anna", "Bob"]);

      again.deleteExpense("001");
      expect(b.listExpenses()).toEqual([]);
    } finally {
      uninstallWebxdc();
    }
  });
});
