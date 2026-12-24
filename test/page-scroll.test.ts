// main.tsx's two guards against iOS sliding the whole page: which drags are
// refused, and undoing the scroll a closed keyboard leaves behind.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const vv = Object.assign(new EventTarget(), {
  height: 800,
  offsetTop: 0,
  scale: 1,
});
const scrollTo = vi.fn();

beforeAll(async () => {
  vi.stubGlobal("visualViewport", vv);
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("scrollTo", scrollTo);
  // No #app here, so importing it only installs the two listeners.
  await import("../src/main");
});
afterAll(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});
beforeEach(() => {
  scrollTo.mockClear();
  Object.assign(vv, { height: 800, offsetTop: 0, scale: 1 });
  vi.stubGlobal("scrollY", 0);
});

/** Lays the page out: happy-dom has no layout, so sizes are given. */
function page(html: string, scrollable: string[] = []): void {
  document.body.innerHTML = html;
  for (const el of document.querySelectorAll("*")) {
    const tall = scrollable.some((s) => el.matches(s));
    Object.defineProperty(el, "clientHeight", { value: 100 });
    Object.defineProperty(el, "scrollHeight", { value: tall ? 500 : 100 });
  }
}

/** Drags on the element marked `id="at"`; true if the page may move. */
function drag(fingers = 1): boolean {
  const e = new Event("touchmove", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "touches", { value: Array(fingers).fill({}) });
  document.getElementById("at")!.dispatchEvent(e);
  return !e.defaultPrevented;
}

it("lets a list drag only when there is more of it to see", () => {
  const list = '<main class="app-content"><p id="at"></p></main>';
  page(list, [".app-content"]);
  expect(drag()).toBe(true);
  page(list);
  expect(drag()).toBe(false);
});

it("refuses a drag on the header and the tab bar", () => {
  page('<nav id="at"></nav><main class="app-content"></main>', [
    ".app-content",
  ]);
  expect(drag()).toBe(false);
});

it("goes by the nearest box, not one that is covered", () => {
  // A sub-page is mounted inside the tab it covers.
  page(
    '<main class="app-content"><div class="subpage"><header id="at"></header></div></main>',
    ["main"],
  );
  expect(drag()).toBe(false);
  page('<div class="sheet-backdrop" id="at"><div class="sheet"></div></div>', [
    ".sheet",
  ]);
  expect(drag()).toBe(false);
});

it("leaves pinching, and panning a zoomed page, alone", () => {
  page('<nav id="at"></nav>');
  expect(drag(2)).toBe(true);
  vv.scale = 2;
  expect(drag()).toBe(true);
});

it("puts the page back once the keyboard is gone, and not before", () => {
  vi.stubGlobal("scrollY", 120);
  vv.height = 450;
  vv.dispatchEvent(new Event("resize"));
  expect(scrollTo).not.toHaveBeenCalled();

  vv.height = 800;
  vv.dispatchEvent(new Event("resize"));
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0);
});

it("doesn't scroll a page that is where it belongs", () => {
  vv.dispatchEvent(new Event("resize"));
  expect(scrollTo).not.toHaveBeenCalled();
});
