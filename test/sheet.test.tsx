// Swipe-down to close, and the one thing it must never do: throw away input.
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "../src/ui/components/Sheet";
import { SubPage } from "../src/ui/components/SubPage";

let host: HTMLElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  render(null, host);
  host.remove();
});

/** Preact runs effects after paint — two macrotasks here (see weights.test). */
const settle = () => new Promise((r) => setTimeout(r, 50));

function touch(el: Element, type: string, y: number): Event {
  const e = new Event(type, { bubbles: true, cancelable: true });
  const touches = type === "touchend" ? [] : [{ clientX: 0, clientY: y }];
  Object.defineProperty(e, "touches", { value: touches });
  el.dispatchEvent(e);
  return e;
}

/** Drags from y=0 to `dy` and lets go; returns the move event. */
function swipe(el: Element, dy: number): Event {
  touch(el, "touchstart", 0);
  const move = touch(el, "touchmove", dy);
  touch(el, "touchend", dy);
  return move;
}

async function open(dirty = false) {
  const onClose = vi.fn();
  render(
    <Sheet open onClose={onClose} title="T" dirty={dirty}>
      <p>body</p>
    </Sheet>,
    host,
  );
  await settle();
  return { onClose, panel: host.querySelector<HTMLElement>(".sheet")! };
}

describe("Sheet swipe", () => {
  it("closes on a swipe down", async () => {
    const { onClose, panel } = await open();
    expect(swipe(panel, 200).defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 250));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("springs back instead of closing while it holds input", async () => {
    const { onClose, panel } = await open(true);
    swipe(panel, 200);
    await new Promise((r) => setTimeout(r, 250));
    expect(onClose).not.toHaveBeenCalled();
    expect(panel.style.transform).toBe("");
  });

  it("leaves an upward swipe to scroll the body", async () => {
    const { onClose, panel } = await open();
    expect(swipe(panel, -200).defaultPrevented).toBe(false);
    await new Promise((r) => setTimeout(r, 250));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("ignores a backdrop tap while it holds input", async () => {
    const { onClose } = await open(true);
    host
      .querySelector(".sheet-backdrop")!
      .dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("SubPage focus", () => {
  // It renders inside the screen it covers, so only being a modal keeps
  // Tab (and a screen reader) out of the hidden list underneath.
  it("is a labelled modal that keeps Tab inside", async () => {
    const behind = document.createElement("button");
    host.appendChild(behind);
    const inner = document.createElement("div");
    host.appendChild(inner);
    render(
      <SubPage open title="Add expense" onBack={() => {}}>
        <input autoFocus />
      </SubPage>,
      inner,
    );
    await settle();
    const page = host.querySelector<HTMLElement>(".subpage")!;
    expect(page.getAttribute("role")).toBe("dialog");
    expect(page.getAttribute("aria-modal")).toBe("true");
    expect(
      document.getElementById(page.getAttribute("aria-labelledby")!)
        ?.textContent,
    ).toBe("Add expense");

    // autoFocus never fires on a layer mounted after page load; useLayer
    // does it by hand.
    const input = page.querySelector("input")!;
    expect(document.activeElement).toBe(input);

    // Tab out of the last field: the browser moves focus behind the page,
    // and it is wrapped back to the first stop (the Back button)…
    const tab = (shiftKey = false) =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey }),
      );
    tab();
    // Wrapped on keydown already: with nothing focusable after the page
    // (group settings, the setup screen), the browser would leave the page.
    expect(document.activeElement).toBe(page.querySelector(".subpage-back"));
    input.focus();
    tab();
    behind.focus();
    expect(document.activeElement).toBe(page.querySelector(".subpage-back"));
    // …and Shift+Tab off the first stop wraps to the last.
    tab(true);
    behind.focus();
    expect(document.activeElement).toBe(input);

    // Without a Tab, focus may leave on purpose (the copy fallback's
    // off-screen textarea): it is left alone.
    await settle();
    behind.focus();
    expect(document.activeElement).toBe(behind);
    render(null, inner);
  });
});

describe("closing a layer whose opener is gone", () => {
  it("lands on <main>, not <body>", async () => {
    const main = document.createElement("main");
    main.tabIndex = -1;
    host.appendChild(main);
    const opener = document.createElement("button");
    host.appendChild(opener);
    opener.focus();
    const inner = document.createElement("div");
    host.appendChild(inner);
    render(
      <Sheet open onClose={() => {}} title="T">
        <p>body</p>
      </Sheet>,
      inner,
    );
    await settle();
    opener.remove(); // e.g. the row of the expense just deleted
    render(null, inner);
    await settle();
    expect(document.activeElement).toBe(main);
  });

  it("also when the opener goes in the same render (a settled debt)", async () => {
    const main = document.createElement("main");
    main.tabIndex = -1;
    host.appendChild(main);
    const opener = document.createElement("button");
    host.appendChild(opener);
    opener.focus();
    const inner = document.createElement("div");
    host.appendChild(inner);
    render(
      <Sheet open onClose={() => {}} title="T">
        <button>Yes, record it</button>
      </Sheet>,
      inner,
    );
    await settle();
    host.querySelector<HTMLElement>(".sheet button:not(.sheet-close)")!.focus();
    render(null, inner); // focus goes back to the opener…
    opener.remove(); // …which the same update then removes
    await settle();
    expect(document.activeElement).toBe(main);
  });
});

describe("the opener", () => {
  // Effects run after paint; a fast keyboard user can already be inside the
  // layer by then. The opener must still be what was focused when it opened.
  it("is what had focus when the layer opened, not when its effect ran", async () => {
    const opener = document.createElement("button");
    host.appendChild(opener);
    opener.focus();
    const inner = document.createElement("div");
    host.appendChild(inner);
    render(
      <Sheet open onClose={() => {}} title="T">
        <button>Inside</button>
      </Sheet>,
      inner,
    );
    // Before any effect has run: focus moves into the sheet.
    host.querySelector<HTMLElement>(".sheet button:not(.sheet-close)")!.focus();
    await settle();
    render(null, inner);
    await settle();
    expect(document.activeElement).toBe(opener);
  });
});

describe("Sheet swipe: what isn't a swipe down", () => {
  const drag = (panel: HTMLElement, to: Array<[number, number]>): boolean => {
    touch(panel, "touchstart", 0);
    let claimed = false;
    for (const [x, y] of to) {
      const e = new Event("touchmove", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "touches", {
        value: [{ clientX: x, clientY: y }],
      });
      panel.dispatchEvent(e);
      claimed ||= e.defaultPrevented;
    }
    return claimed;
  };
  const closedAfter = async (onClose: () => void): Promise<boolean> => {
    await new Promise((r) => setTimeout(r, 250));
    return vi.mocked(onClose).mock.calls.length > 0;
  };
  const tall = (panel: HTMLElement) =>
    Object.defineProperty(panel, "offsetHeight", { value: 600 });

  it("a short pull springs back", async () => {
    const { onClose, panel } = await open();
    tall(panel);
    expect(drag(panel, [[0, 100]])).toBe(true);
    expect(panel.style.transform).toBe("translateY(100px)");
    touch(panel, "touchend", 100);
    expect(panel.style.transform).toBe("");
    expect(await closedAfter(onClose)).toBe(false);
  });

  it("a sideways move, as along the payment methods, is left alone", async () => {
    const { onClose, panel } = await open();
    // Decided on the first move: turning downward later doesn't claim it.
    expect(
      drag(panel, [
        [60, 10],
        [60, 300],
      ]),
    ).toBe(false);
    touch(panel, "touchend", 300);
    expect(await closedAfter(onClose)).toBe(false);
  });

  it("a pull while the body is scrolled down scrolls it up", async () => {
    const { onClose, panel } = await open();
    Object.defineProperty(panel, "scrollTop", { value: 40 });
    expect(drag(panel, [[0, 300]])).toBe(false);
    touch(panel, "touchend", 300);
    expect(await closedAfter(onClose)).toBe(false);
  });

  it("a second finger puts the sheet back", async () => {
    const { onClose, panel } = await open();
    drag(panel, [[0, 300]]);
    const pinch = new Event("touchstart", { bubbles: true });
    Object.defineProperty(pinch, "touches", { value: [{}, {}] });
    panel.dispatchEvent(pinch);
    expect(panel.style.transform).toBe("");
    touch(panel, "touchend", 300);
    expect(await closedAfter(onClose)).toBe(false);
  });
});

describe("closing a sheet with a field in it", () => {
  // A rename is saved on blur, and a field that unmounts while focused never
  // blurs: closing has to do it.
  it.each([
    [
      "Close",
      () =>
        host
          .querySelector(".sheet-close")!
          .dispatchEvent(new Event("pointerup", { bubbles: true })),
    ],
    [
      "Escape",
      () =>
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
    ],
  ])("%s leaves the field first", async (_, close) => {
    const calls: string[] = [];
    render(
      <Sheet open onClose={() => calls.push("close")} title="T">
        <input onBlur={() => calls.push("blur")} />
      </Sheet>,
      host,
    );
    await settle();
    host.querySelector("input")!.focus();
    close();
    expect(calls).toEqual(["blur", "close"]);
  });
});

it("Escape closes only the layer on top", async () => {
  const below = vi.fn();
  const top = vi.fn();
  render(
    <SubPage open title="Below" onBack={below}>
      <SubPage open title="Top" onBack={top}>
        x
      </SubPage>
    </SubPage>,
    host,
  );
  await settle();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(top).toHaveBeenCalledTimes(1);
  expect(below).not.toHaveBeenCalled();
});

it("focus stays in the sheet when the button you pressed goes away", async () => {
  const show = async (gone: boolean) => {
    render(
      <Sheet open onClose={() => {}} title="T">
        {!gone && <button className="b">Fewer</button>}
      </Sheet>,
      host,
    );
    await settle();
  };
  await show(false);
  host.querySelector<HTMLElement>(".b")!.focus();
  await show(true);
  expect(document.activeElement).toBe(host.querySelector(".sheet"));
});
