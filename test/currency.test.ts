import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMMON_CURRENCIES,
  currencyCodes,
  currencyName,
  deviceLocales,
  regionOf,
  searchCurrencies,
  suggestCurrency,
} from "../src/state/currency";
import { formatMoney, isCurrencyCode } from "../src/state/model";

describe("regionOf", () => {
  it("finds the region subtag wherever it sits", () => {
    expect(regionOf("de-DE")).toBe("DE");
    expect(regionOf("en-gb")).toBe("GB");
    expect(regionOf("zh-Hant-TW")).toBe("TW"); // script subtag in between
    expect(regionOf("sr-Latn-RS")).toBe("RS");
  });

  it("is undefined when there is no region to read", () => {
    expect(regionOf("de")).toBeUndefined();
    expect(regionOf("")).toBeUndefined();
    // "419" (Latin America) is a UN M49 region, which this app doesn't map.
    expect(regionOf("es-419")).toBeUndefined();
  });
});

// After a single-letter subtag come settings (RFC 5646 section 2.2.6), not places:
// "co" is a sort order there, not Colombia, and "ca" a calendar, not Canada.
describe("regionOf with extensions", () => {
  it("ignores everything after a singleton", () => {
    expect(regionOf("de-u-co-phonebk")).toBeUndefined();
    expect(regionOf("en-u-ca-gregory")).toBeUndefined();
    expect(regionOf("en-x-us")).toBeUndefined();
    expect(regionOf("en-GB-u-ca-gregory")).toBe("GB");
    expect(suggestCurrency(["ja-u-ca-japanese"])).toBe("JPY");
  });
});

describe("suggestCurrency", () => {
  it("reads the region, not the language", () => {
    expect(suggestCurrency(["de-DE"])).toBe("EUR");
    expect(suggestCurrency(["de-AT"])).toBe("EUR");
    expect(suggestCurrency(["en-GB"])).toBe("GBP");
    expect(suggestCurrency(["en-US"])).toBe("USD");
    expect(suggestCurrency(["pt-BR"])).toBe("BRL");
    expect(suggestCurrency(["hi-IN"])).toBe("INR");
  });

  // The case the two-pass order exists for: "de" alone is not in the language
  // table (Germany/Austria/Switzerland disagree), and a naive language-first
  // lookup on a de-CH device would have to answer EUR, which is wrong.
  it("prefers a region on a later tag over a language on an earlier one", () => {
    expect(suggestCurrency(["de-CH"])).toBe("CHF");
    expect(suggestCurrency(["de", "de-CH"])).toBe("CHF");
    expect(suggestCurrency(["en", "en-GB"])).toBe("GBP");
  });

  // Bulgaria has used the euro since 1 January 2026.
  it("suggests the euro in Bulgaria", () => {
    expect(suggestCurrency(["bg-BG"])).toBe("EUR");
    expect(suggestCurrency(["bg"])).toBe("EUR");
  });

  it("falls back to the language only where one country owns it", () => {
    expect(suggestCurrency(["ja"])).toBe("JPY");
    expect(suggestCurrency(["sv"])).toBe("SEK");
    expect(suggestCurrency(["pl"])).toBe("PLN");
  });

  // A missing suggestion is fine; a confidently wrong one is not. "en" could
  // be six continents, "es" and "pt" likewise.
  it("declines to guess when the language spans countries", () => {
    expect(suggestCurrency(["en"])).toBeUndefined();
    expect(suggestCurrency(["es"])).toBeUndefined();
    expect(suggestCurrency(["pt"])).toBeUndefined();
    expect(suggestCurrency(["de"])).toBeUndefined();
    expect(suggestCurrency([])).toBeUndefined();
    expect(suggestCurrency(["xx-YY"])).toBeUndefined();
  });

  it("only ever suggests something formatMoney can render", () => {
    const tags = ["de-DE", "en-GB", "ja", "sv", "tr-TR", "pt-BR", "en-ZA"];
    for (const tag of tags) {
      const code = suggestCurrency([tag]);
      expect(code === undefined || isCurrencyCode(code)).toBe(true);
    }
  });
});

describe("currencyCodes", () => {
  it("is a sorted list of valid codes", () => {
    const codes = currencyCodes();
    expect(codes.length).toBeGreaterThanOrEqual(COMMON_CURRENCIES.length);
    expect(codes.every((c) => isCurrencyCode(c))).toBe(true);
    expect([...codes].sort()).toEqual(codes);
    expect(new Set(codes).size).toBe(codes.length); // no duplicates
  });

  // A <select> that silently dropped the group's current currency would
  // change it the next time anyone opened the screen.
  it("always contains the value it was asked to include", () => {
    expect(currencyCodes("XTS")).toContain("XTS");
    expect(currencyCodes("eur")).toContain("EUR");
    expect(currencyCodes("EUR").filter((c) => c === "EUR")).toHaveLength(1);
  });
});

describe("currencyName", () => {
  it("names a currency, or says nothing rather than echoing the code", () => {
    const eur = currencyName("EUR", ["en"]);
    expect(eur === undefined || /euro/i.test(eur)).toBe(true);
    // A code with no display name must come back undefined, never "XTS".
    expect(currencyName("XTS", ["en"])).not.toBe("XTS");
  });
});

describe("searchCurrencies", () => {
  const codes = currencyCodes();

  it("returns everything for an empty query", () => {
    expect(searchCurrencies(codes, "")).toEqual(codes);
    expect(searchCurrencies(codes, "   ")).toEqual(codes);
  });

  it("matches a code, case-insensitively", () => {
    expect(searchCurrencies(codes, "eur")[0]).toBe("EUR");
    expect(searchCurrencies(codes, "SEK")[0]).toBe("SEK");
  });

  it("matches a name, which is the whole point", () => {
    // Nobody knows that Sweden's code is SEK; they know "krona".
    expect(searchCurrencies(codes, "swedish", ["en"])[0]).toBe("SEK");
    expect(searchCurrencies(codes, "british", ["en"])[0]).toBe("GBP");
    expect(searchCurrencies(codes, "indian rupee", ["en"])[0]).toBe("INR");
  });

  it("ignores accents, and survives a locale the engine rejects", () => {
    expect(searchCurrencies(["ISK", "SEK"], "krona", ["en"])).toEqual([
      "ISK",
      "SEK",
    ]);
    // Seen in the wild as navigator.language; DisplayNames throws on it.
    expect(
      searchCurrencies(["SEK", "USD"], "swedish", ["en-US@posix"]),
    ).toEqual(["SEK"]);
  });

  // Ranked, not merely filtered: an exact code beats a name that contains the
  // same letters, so typing a code you know never buries it under prose.
  it("puts an exact code first", () => {
    const hits = searchCurrencies(codes, "INR", ["en"]);
    expect(hits[0]).toBe("INR");
    const prefix = searchCurrencies(codes, "IN", ["en"]);
    expect(prefix.indexOf("INR")).toBeLessThan(prefix.indexOf("ARS"));
  });

  it("is empty for something that matches nothing", () => {
    expect(searchCurrencies(codes, "zzzzqq", ["en"])).toEqual([]);
  });

  it("never invents a code that wasn't offered", () => {
    const subset = ["EUR", "GBP", "SEK"];
    for (const q of ["e", "kron", "pound", "S"]) {
      for (const hit of searchCurrencies(subset, q, ["en"])) {
        expect(subset).toContain(hit);
      }
    }
  });
});

// Amounts are stored in hundredths in every currency, so a currency without
// decimals must still show whole units, not a hundred times too much.
describe("formatMoney", () => {
  const plain = (cents: number, code: string) =>
    formatMoney(cents, code, "en-US").replace(/\s/g, " ");

  it("shows no decimals where the currency has none", () => {
    expect(plain(150000, "JPY")).toBe("¥1,500");
    expect(plain(150000, "KRW")).toBe("₩1,500");
  });

  it("shows three where it has three", () => {
    expect(plain(1250, "KWD")).toBe("KWD 12.500");
  });

  it("is exact at the largest amount and keeps the sign", () => {
    expect(plain(99999999999, "USD")).toBe("$999,999,999.99");
    expect(plain(-5, "USD")).toBe("-$0.05");
  });
});

// Older webviews lack both Intl features this leans on.
describe("on an engine without the newer Intl APIs", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("offers the common currencies, and the bare code as the name", async () => {
    vi.stubGlobal("Intl", { NumberFormat: Intl.NumberFormat });
    vi.resetModules(); // names are cached per module
    const old = await import("../src/state/currency");
    const codes = old.currencyCodes("XTS");
    expect(codes).toEqual([...COMMON_CURRENCIES, "XTS"].sort());
    expect(old.currencyName("EUR", ["en"])).toBeUndefined();
    expect(old.searchCurrencies(codes, "sek", ["en"])).toEqual(["SEK"]);
  });

  it("reads the device language from whichever property there is", () => {
    vi.stubGlobal("navigator", { languages: [], language: "sv-SE" });
    expect(deviceLocales()).toEqual(["sv-SE"]);
    vi.stubGlobal("navigator", {});
    expect(deviceLocales()).toEqual([]);
    vi.stubGlobal("navigator", undefined);
    expect(deviceLocales()).toEqual([]);
  });
});
