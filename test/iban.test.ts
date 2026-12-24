import { describe, expect, it } from "vitest";
import {
  normalizeIban,
  isValidIban,
  formatIban,
  isValidBic,
} from "../src/pay/iban";

const KNOWN_VALID = [
  "DE89370400440532013000",
  "GB82WEST12345698765432",
  "FR1420041010050500013M02606",
  "NL91ABNA0417164300",
];

// Synthetically constructed (no real-world country currently issues 34-char
// IBANs) to exercise the incremental mod-97 algorithm at ISO 13616's max
// length. Hand-checked: rearranged numeric string mod 97 === 1.
const IBAN_34 = "XK59120123456789012345678901ABCDEF";

describe("isValidIban", () => {
  it("accepts known-valid IBANs", () => {
    for (const iban of KNOWN_VALID) expect(isValidIban(iban)).toBe(true);
  });

  it("accepts a genuine 34-character IBAN (max ISO 13616 length)", () => {
    expect(IBAN_34.length).toBe(34);
    expect(isValidIban(IBAN_34)).toBe(true);
  });

  it("rejects the same IBANs with one digit changed", () => {
    expect(isValidIban("DE88370400440532013000")).toBe(false);
    expect(isValidIban("GB83WEST12345698765432")).toBe(false);
    expect(isValidIban("FR1420041010050500013M02607")).toBe(false);
    expect(isValidIban("NL92ABNA0417164300")).toBe(false);
    expect(isValidIban("XK58120123456789012345678901ABCDEF")).toBe(false);
  });

  it("normalizes lowercase and spaced input before validating", () => {
    expect(isValidIban("de89 3704 0044 0532 0130 00")).toBe(true);
    expect(isValidIban("  gb82 west 1234 5698 7654 32  ")).toBe(true);
  });

  it("rejects too-short and too-long input", () => {
    expect(isValidIban("DE8937040044")).toBe(false); // < 15
    expect(isValidIban("DE89" + "3704004405320130001234567890")).toBe(false); // > 34
  });

  it("rejects non-alphanumeric characters", () => {
    expect(isValidIban("DE89-370400440532013000")).toBe(false);
    expect(isValidIban("DE89370400440532013!00")).toBe(false);
  });

  it("rejects a shape that doesn't start with 2 letters + 2 digits", () => {
    expect(isValidIban("D189370400440532013000")).toBe(false);
    expect(isValidIban("12893704004405320130000")).toBe(false);
  });
});

describe("normalizeIban", () => {
  it("strips whitespace and uppercases", () => {
    expect(normalizeIban(" de89 3704 0044 0532 0130 00 ")).toBe(
      "DE89370400440532013000",
    );
  });
});

describe("formatIban", () => {
  it("groups the normalized IBAN in 4s", () => {
    expect(formatIban("de89370400440532013000")).toBe(
      "DE89 3704 0044 0532 0130 00",
    );
  });
});

describe("isValidBic", () => {
  it("accepts 8- and 11-character BICs", () => {
    expect(isValidBic("DEUTDEFF")).toBe(true);
    expect(isValidBic("DEUTDEFF500")).toBe(true);
  });

  it("normalizes lowercase/spaced input", () => {
    expect(isValidBic(" deutdeff ")).toBe(true);
  });

  it("rejects malformed BICs", () => {
    expect(isValidBic("DEUTDEF")).toBe(false); // 7 chars
    expect(isValidBic("1EUTDEFF")).toBe(false); // digit in bank code
    expect(isValidBic("DEUTDEFF12")).toBe(false); // 10 chars
  });
});

// The examples of the SWIFT IBAN registry, for countries whose IBANs are the
// shortest, the longest, or carry letters.
describe("registry examples", () => {
  const REGISTRY = [
    "NO93 8601 1117 947",
    "BE68 5390 0754 7034",
    "CZ65 0800 0000 1920 0014 5399",
    "CH93 0076 2011 6238 5295 7",
    "SE45 5000 0000 0583 9825 7466",
    "IT60 X054 2811 1010 0000 0123 456",
    "MT84 MALT 0110 0001 2345 MTLC AST0 01S",
  ];

  it("are valid, and print the way the registry prints them", () => {
    for (const iban of REGISTRY) {
      expect(isValidIban(iban)).toBe(true);
      expect(formatIban(normalizeIban(iban))).toBe(iban);
    }
  });

  // Swapping neighbours is the typo people make, and mod 97 finds all of them.
  it("are invalid with any two different neighbouring digits swapped", () => {
    for (const printed of REGISTRY) {
      const iban = normalizeIban(printed);
      for (let i = 4; i < iban.length - 1; i++) {
        const [a, b] = [iban[i], iban[i + 1]];
        if (a === b || !/\d\d/.test(a + b)) continue;
        expect(isValidIban(iban.slice(0, i) + b + a + iban.slice(i + 2))).toBe(
          false,
        );
      }
    }
  });
});
