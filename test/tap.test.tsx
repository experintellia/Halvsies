// The Android WebView tap rule (CLAUDE.md, "Known gotchas"): a tap acts on
// pointerup, because blur can unmount the target before its click arrives. The
// click that then follows must not act a second time, and a keyboard's click,
// which has no pointer events before it, must. Every control that implements
// the rule is held to it here, with the events in the order a browser sends
// them.
import { render, type ComponentChildren } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "../src/ui/components/CopyButton";
import { Row } from "../src/ui/components/Row";
import { Sheet } from "../src/ui/components/Sheet";
import { SubPage } from "../src/ui/components/SubPage";
import { TapButton } from "../src/ui/components/TapButton";

let host: HTMLElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  render(null, host);
  host.remove();
  vi.restoreAllMocks();
});

const send = (el: Element, ...types: string[]): void => {
  for (const type of types) el.dispatchEvent(new Event(type));
};
const click = (el: Element, detail: number): void => {
  el.dispatchEvent(new MouseEvent("click", { detail, bubbles: true }));
};
/** A finger or mouse: the click comes last, counting one press. */
const tap = (el: Element): void => {
  send(el, "pointerdown", "pointerup");
  click(el, 1);
};
/** Enter or Space: a click out of nowhere, counting none. */
const press = (el: Element): void => click(el, 0);

const controls: Array<
  [string, string, (act: () => void) => ComponentChildren]
> = [
  ["Row", ".row", (act) => <Row onActivate={act}>x</Row>],
  [
    "TapButton",
    ".btn",
    (act) => (
      <TapButton className="btn" onActivate={act}>
        x
      </TapButton>
    ),
  ],
  [
    "a sheet's Close",
    ".sheet-close",
    (act) => (
      <Sheet open title="T" onClose={act}>
        x
      </Sheet>
    ),
  ],
  [
    "a sub-page's Back",
    ".subpage-back",
    (act) => (
      <SubPage open title="T" onBack={act}>
        x
      </SubPage>
    ),
  ],
];

describe.each(controls)("%s", (_, selector, view) => {
  it("acts once per tap and once per key press", () => {
    const act = vi.fn();
    render(view(act), host);
    const el = host.querySelector(selector)!;
    tap(el);
    expect(act).toHaveBeenCalledTimes(1);
    press(el);
    expect(act).toHaveBeenCalledTimes(2);
  });
});

it("CopyButton copies once per tap and once per key press", async () => {
  const writeText = vi.fn(() => Promise.resolve());
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue({
    writeText,
  } as unknown as Clipboard);
  render(<CopyButton value="abc" />, host);
  const el = host.querySelector("button")!;
  tap(el);
  expect(writeText).toHaveBeenCalledTimes(1);
  press(el);
  expect(writeText).toHaveBeenCalledTimes(2);
  // Let the "Copied" state land before the button goes.
  await vi.waitFor(() => expect(el.textContent).toBe("Copied"));
});

describe("a Row in a list that scrolls", () => {
  it.each(["pointerleave", "pointercancel"])(
    "is not tapped by a drag that ends on it after %s",
    (type) => {
      const act = vi.fn();
      render(<Row onActivate={act}>x</Row>, host);
      const row = host.querySelector(".row")!;
      send(row, "pointerdown", type, "pointerup");
      expect(act).not.toHaveBeenCalled();
      // A press that began somewhere else is no tap either.
      send(row, "pointerup");
      expect(act).not.toHaveBeenCalled();
    },
  );
});

it("a disabled TapButton does nothing, an aria-disabled one still answers", () => {
  const act = vi.fn();
  const show = (p: { disabled?: boolean; ariaDisabled?: boolean }) => {
    render(
      <TapButton className="btn" onActivate={act} {...p}>
        x
      </TapButton>,
      host,
    );
    return host.querySelector("button")!;
  };
  let el = show({ disabled: true });
  // Some webviews still deliver pointer events to a disabled button.
  send(el, "pointerdown", "pointerup");
  expect(act).not.toHaveBeenCalled();

  el = show({ ariaDisabled: true });
  expect(el.getAttribute("aria-disabled")).toBe("true");
  tap(el);
  expect(act).toHaveBeenCalledTimes(1);
});

describe("a sheet's backdrop", () => {
  it("closes on a tap beside the sheet, not on one inside it", () => {
    const act = vi.fn();
    render(
      <Sheet open title="T" onClose={act}>
        <p>body</p>
      </Sheet>,
      host,
    );
    host
      .querySelector(".sheet p")!
      .dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(act).not.toHaveBeenCalled();
    tap(host.querySelector(".sheet-backdrop")!);
    expect(act).toHaveBeenCalledTimes(1);
  });
});
