import { afterEach, describe, expect, it } from "vitest";
import { render } from "preact";
import { Amount, parseAmountInput } from "../src/ui/components/Amount";

describe("parseAmountInput", () => {
  it("accepts a comma decimal separator", () => {
    expect(parseAmountInput("12,50")).toBe(1250);
  });

  it("accepts a dot decimal separator", () => {
    expect(parseAmountInput("12.5")).toBe(1250);
  });

  it("keeps a leading-zero fraction", () => {
    expect(parseAmountInput("0.05")).toBe(5);
  });

  it("truncates a third decimal instead of rounding up", () => {
    expect(parseAmountInput("0.999")).toBe(99);
    expect(parseAmountInput("1234.999")).toBe(123499);
    expect(parseAmountInput("1,234.999")).toBe(123499);
  });

  it("reads groups of three digits as thousands", () => {
    expect(parseAmountInput("12,000")).toBe(1200000);
    expect(parseAmountInput("12.000")).toBe(1200000);
    expect(parseAmountInput("¥1,500")).toBe(150000);
    expect(parseAmountInput("1.234.567")).toBe(123456700);
    expect(parseAmountInput("1.234,56")).toBe(123456);
    expect(parseAmountInput("1,234,567.89")).toBe(123456789);
    expect(parseAmountInput("1,20,000")).toBe(12000000);
  });

  it("reads three decimals where money has three", () => {
    for (const c of ["BHD", "JOD", "KWD", "LYD", "OMR", "TND"]) {
      expect(parseAmountInput("12.500", c)).toBe(1250);
      expect(parseAmountInput("1,234.500", c)).toBe(123450);
      expect(parseAmountInput("1,234,567", c)).toBe(123456700);
    }
  });

  // Thousands separators next to a decimal part, as pasted from a bank or a
  // bill: German, English, French, Swiss.
  it.each([
    ["1.234,56", 123456],
    ["1,234.56", 123456],
    ["1.234.567,89", 123456789],
    ["1 234,50", 123450],
    ["1\u00a0234,50\u00a0€", 123450],
    ["1'234.50", 123450],
  ])("reads %s with its thousands separators", (text, cents) => {
    expect(parseAmountInput(text)).toBe(cents);
  });

  it("reads an amount that is still being typed", () => {
    expect(parseAmountInput("12,")).toBe(1200);
    expect(parseAmountInput(",5")).toBe(50);
    expect(parseAmountInput("007")).toBe(700);
  });

  it("takes the largest bookable amount and refuses one cent more", () => {
    expect(parseAmountInput("999999999,99")).toBe(99999999999);
    expect(parseAmountInput("1000000000")).toBeNull();
    expect(parseAmountInput("9".repeat(400))).toBeNull(); // Infinity
  });

  it("strips currency symbols and spaces", () => {
    expect(parseAmountInput("€ 12,50")).toBe(1250);
  });

  it("does not read an abbreviation's dot as the decimal separator", () => {
    expect(parseAmountInput("Rs.500")).toBe(50000);
    expect(parseAmountInput("12.50 kr.")).toBe(1250);
    expect(parseAmountInput("Fr. 12,50")).toBe(1250);
    // Combining marks belong to the letters: Hindi, Tamil, a decomposed "č".
    expect(parseAmountInput("रु.500")).toBe(50000);
    expect(parseAmountInput("ரூ.500")).toBe(50000);
    expect(parseAmountInput("12.50 Kc\u030c.")).toBe(1250);
  });

  it("treats an empty string as zero", () => {
    expect(parseAmountInput("")).toBe(0);
  });

  it("rejects non-numeric input instead of producing NaN", () => {
    expect(parseAmountInput("abc")).toBeNull();
  });

  it("rejects negative amounts", () => {
    expect(parseAmountInput("-5")).toBeNull();
  });

  it("never returns NaN or a float for any input", () => {
    for (const s of ["", "abc", "-5", "12,50", "0.05", "€12.999", "..", "-"]) {
      const v = parseAmountInput(s);
      if (v !== null) expect(Number.isInteger(v)).toBe(true);
    }
  });
});

// The expense sheet autofocuses this field the moment it opens, and only then
// does its init effect write the expense being edited. Whatever guards the
// text against outside writes therefore cannot be "is focused" — that was true
// before the amount ever arrived, and every edit opened showing an empty box.
describe("Amount follows the value until the user types", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const input = () => host.querySelector("input") as HTMLInputElement;
  const show = (cents: number) =>
    render(
      <Amount
        label="Amount"
        valueCents={cents}
        onChange={() => {}}
        currency="EUR"
        autoFocus
      />,
      host,
    );
  const type = (text: string) => {
    input().value = text;
    input().dispatchEvent(new Event("input", { bubbles: true }));
  };
  // Preact defers passive effects past a frame; test/setup.ts's rAF shim makes
  // them land on the next macrotasks rather than never.
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };

  afterEach(() => render(null, host));

  it("picks up a value that arrives after focus", async () => {
    show(0);
    input().focus();
    show(3200);
    await settle();
    expect(input().value).toBe("32.00");
  });

  it("does not clobber a half-typed amount", async () => {
    show(0);
    input().focus();
    type("12,");
    show(9999); // e.g. a remote update landing mid-keystroke
    await settle();
    expect(input().value).toBe("12,");
  });

  it("re-formats from the committed value on blur", async () => {
    show(0);
    input().focus();
    type("12,5");
    render(
      <Amount
        label="Amount"
        valueCents={1250}
        onChange={() => {}}
        currency="EUR"
      />,
      host,
    );
    await settle();
    input().dispatchEvent(new Event("blur", { bubbles: true }));
    await settle();
    expect(input().value).toBe("12.50");
  });
});
