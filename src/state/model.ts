// Shared type contract for the whole app (Plan.md §4). All Yjs-backed data
// shapes and cross-module value types live here — nothing else defines these.

export type MemberId = string;
export type ExpenseId = string;
export type SettlementId = string;

/** Y.Map "settings" (single entry). */
export interface Settings {
  /** ISO 4217 code, e.g. "EUR". All expenses/balances render in this currency. */
  groupCurrency: string;
  title?: string;
}

/** Y.Map "members" entry, keyed by MemberId. */
export interface Member {
  id: MemberId;
  name: string;
  /** true for members added manually (e.g. "Grandma") who never open the app. */
  isVirtual: boolean;
  /** webxdc.selfAddr, set for real members who registered themselves. */
  addr?: string;
  /**
   * Set on your own entry once you answered "Were you in this group before?"
   * (claimed someone, or "No, I'm new here") so it is never asked again — on
   * any of your devices. Not carried by a backup: a new instance asks anew.
   */
  claimAsked?: boolean;
  /**
   * Set when someone claimed this (virtual) member as themselves: the entry
   * stays as a tombstone, hidden from the roster, and every ledger mention of
   * it reads as `mergedInto` (see createDoc's listExpenses). A claim is then
   * one write to one key, so concurrent claims and edits can't collide.
   */
  mergedInto?: MemberId;
}

export interface CustomPaymentMethod {
  /** Stable id so a list of these can be edited/removed without reordering bugs. */
  id: string;
  label: string;
  /** e.g. "https://pay.example/{amount}/{currency}/{ref}" */
  urlTemplate: string;
}

/**
 * A crypto address to receive at. Deliberately NOT amount-carrying: the ledger
 * is fiat-denominated and this app has no network, so it cannot convert. The
 * payer's wallet does the conversion at pay time (Plan.md §5 M2).
 */
export interface CryptoPaymentMethod {
  /** User-facing name, e.g. "Bitcoin" or "USDC on Base". */
  label: string;
  address: string;
  /** Selects the URI scheme; anything else means "show the address only". */
  network?: "bitcoin" | "ethereum" | "monero" | "other";
}

/** Y.Map "profiles" entry, keyed by MemberId — self-edited only. */
export interface PaymentProfile {
  paypalMe?: string;
  iban?: string;
  accountHolder?: string;
  bic?: string;
  revolutTag?: string;
  wiseTag?: string;
  venmo?: string;
  monzoMe?: string;
  /** bunq.me handle (EUR). */
  bunqMe?: string;
  /** Cash App $cashtag, stored WITHOUT the leading "$". */
  cashtag?: string;
  /** UPI virtual payment address, e.g. "anna@upi" (INR). */
  upiVpa?: string;
  crypto?: CryptoPaymentMethod;
  /** Any number of user-defined link templates (Twint, MobilePay, PayNow…). */
  customs?: CustomPaymentMethod[];
  /** Free text: "IBAN transfers only please", "no PayPal after the 3rd", … */
  note?: string;
  /**
   * The method the payee would rather be paid with: a PayMethod id from
   * links.ts ("paypal", "crypto", "custom:<id>", …) or "bank" for the IBAN.
   * The pay-up sheet opens on it. An id that matches nothing is ignored.
   */
  preferred?: string;
}

export type SplitMode = "even" | "weights" | "exact";

export interface Split {
  mode: SplitMode;
  /**
   * Keyed by MemberId. Meaning depends on mode:
   * - "even": participant set — keys matter, values are ignored.
   * - "weights": relative share weights (any positive numbers).
   * - "exact": integer cents each member owes; must sum to the expense amount.
   */
  entries: Record<MemberId, number>;
  /**
   * Whose place a member takes when the leftover cents are handed out in id
   * order: the member they claimed. Without it a claim would move cents
   * between people, and a settled group would owe each other again.
   */
  placeOf?: Record<MemberId, MemberId>;
}

/** Y.Map "expenses" entry, keyed by ExpenseId (ULID-like, sortable). */
export interface Expense {
  id: ExpenseId;
  title: string;
  amountCents: number;
  payerId: MemberId;
  split: Split;
  /** ISO date string, e.g. "2026-07-30". */
  date: string;
  category?: string;
  createdBy: MemberId;
  /** ms timestamp of last edit, passed in by the caller (never Date.now() internally). */
  editedAt: number;
}

/** Y.Map "settlements" entry, keyed by SettlementId — a recorded/marked-paid payment. */
export interface Settlement {
  id: SettlementId;
  fromId: MemberId;
  toId: MemberId;
  amountCents: number;
  /** free-text label of how it was paid, e.g. "PayPal", "cash". */
  method?: string;
  date: string;
  createdBy: MemberId;
}

/** One suggested payment produced by simplify.ts to zero out net balances. */
export interface Transfer {
  fromId: MemberId;
  toId: MemberId;
  amountCents: number;
}

/**
 * ISO-4217 shape check. Intl.NumberFormat throws RangeError on anything that
 * isn't three ASCII letters, so every write path that can set a currency must
 * gate on this — a bad value is durable CRDT state that would otherwise blank
 * the app on every peer, including inside the provider flush.
 */
export function isCurrencyCode(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z]{3}$/.test(v);
}

/**
 * Currencies nobody pays fractions of. A fixed list rather than what Intl
 * says: that depends on the engine's version, and every peer has to split to
 * the same unit. It is ICU 78's list, plus TWD, whose decimals PayPal refuses.
 * Changing it changes how existing groups split.
 */
const WHOLE_CURRENCIES = new Set(
  (
    "AFN ALL BIF CLP COP DJF GNF HUF IDR IQD IRR ISK JPY KMF KPW KRW LAK LBP " +
    "MGA MMK PKR PYG RWF SLL SOS SYP TWD UGX VND VUV XAF XOF XPF YER"
  ).split(" "),
);

/**
 * The smallest amount payable in `currency`, in the ledger's hundredths: 1 for
 * most, 100 for yen and the like. Amounts are stored in hundredths either way,
 * so a group can change its currency without rewriting anything.
 */
export function moneyUnit(currency: string): number {
  return WHOLE_CURRENCIES.has(currency.toUpperCase()) ? 100 : 1;
}

/** Currencies written with three decimals: "12.500" is twelve and a half. */
const THREE_DECIMALS = new Set(["BHD", "JOD", "KWD", "LYD", "OMR", "TND"]);

export const hasThreeDecimals = (currency: string): boolean =>
  THREE_DECIMALS.has(currency.toUpperCase());

/** Formats integer cents as a localized currency string. Divides by 100 only here. */
export function formatMoney(
  cents: number,
  currency: string,
  locale?: string,
): string {
  // Defence in depth: writers gate on isCurrencyCode, but a peer still running
  // an older build can sync a malformed code. Falling back to a plain number
  // keeps the UI (and the provider flush) alive instead of throwing RangeError.
  if (!isCurrencyCode(currency)) return (cents / 100).toFixed(2);
  const options: Intl.NumberFormatOptions = { style: "currency", currency };
  // Show the decimals we split to, whatever this engine's default is. Three
  // (Kuwaiti dinar) stay: they only add a zero.
  const { maximumFractionDigits: usual = 2 } = new Intl.NumberFormat(
    locale,
    options,
  ).resolvedOptions();
  const digits = moneyUnit(currency) > 1 ? 0 : Math.max(2, usual);
  return new Intl.NumberFormat(locale, {
    ...options,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(cents / 100);
}

/**
 * A ULID-ish lexicographically-sortable id: base36 timestamp (fixed width,
 * zero-padded) + a short random suffix. `timestampMs` is a parameter, never
 * Date.now() internally, so callers stay deterministic/testable (Plan.md §7).
 */
export function newId(timestampMs: number, seq = 0): string {
  const ts = timestampMs.toString(36).padStart(9, "0");
  const suffix = (seq >>> 0).toString(36).padStart(4, "0");
  const rand = Math.random().toString(36).slice(2, 6).padStart(4, "0");
  return `${ts}${suffix}${rand}`;
}

/**
 * Does this profile hold anything a payer could use (or read)? Not the
 * fields that only qualify another one: a preferred method, an account
 * holder or BIC without an IBAN.
 */
export function hasPaymentDetails(p: PaymentProfile | undefined): boolean {
  return Object.entries(p ?? {}).some(
    ([k, v]) =>
      k !== "preferred" &&
      k !== "accountHolder" &&
      k !== "bic" &&
      v !== undefined &&
      v !== "" &&
      (!Array.isArray(v) || v.length > 0),
  );
}

/** Local date (not UTC) as "YYYY-MM-DD", from a ms timestamp passed in. */
export function todayISO(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
