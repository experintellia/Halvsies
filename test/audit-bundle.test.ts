// @vitest-environment node
//
// The build gate behind CLAUDE.md's sandbox rules. A gate that stopped
// noticing would look exactly like a clean build, so each rule is shown a
// bundle that breaks it. The script finds everything relative to itself: a
// copy of it in a scratch folder audits that folder.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
const put = (path: string, content: string | Uint8Array): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};
function audit(): { ok: boolean; out: string } {
  const r = spawnSync(
    process.execPath,
    [join(root, "scripts/audit-bundle.mjs")],
    { encoding: "utf8" },
  );
  return { ok: r.status === 0, out: r.stdout + r.stderr };
}

const HTML = '<script src="webxdc.js"></script><script src="app.js"></script>';
// The three mentions lib0 brings along, and one link to a payment provider.
const JS =
  'var s=typeof localStorage!=="undefined"&&localStorage?localStorage:new Map;' +
  'var pay="https://paypal.me/"+s;';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "audit-"));
  mkdirSync(join(root, "scripts"));
  copyFileSync(
    "scripts/audit-bundle.mjs",
    join(root, "scripts/audit-bundle.mjs"),
  );
  put("src/pay/links.ts", "export const u = `https://paypal.me/${handle}`;");
  put("dist/index.html", HTML);
  put("dist/app.js", JS);
  put("dist/app.css", "body{color:red}");
  put("dist-xdc/halvsies.xdc", "zip");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("passes a clean bundle", () => {
  const { ok, out } = audit();
  expect(out).toContain("audit-bundle: OK");
  expect(ok).toBe(true);
});

it.each<[string, string, string, string]>([
  ["a fetch", "dist/app.js", `${JS}fetch("x")`, "fetch("],
  ["a websocket", "dist/app.js", `${JS}new WebSocket(u)`, "WebSocket"],
  [
    "a script from a CDN",
    "dist/index.html",
    `${HTML}<script src="https://cdn.example.com/x.js"></script>`,
    "HTML element loading a remote URL",
  ],
  [
    "a protocol-relative stylesheet",
    "dist/index.html",
    `${HTML}<link href="//cdn.example.com/x.css">`,
    "HTML element loading a remote URL",
  ],
  [
    "a font from elsewhere, even a payment provider's host",
    "dist/app.css",
    "@font-face{src:url(https://paypal.me/f.woff)}",
    "CSS url() pointing off-bundle",
  ],
  [
    "a host no payment link uses",
    "dist/app.js",
    `${JS}var t="https://tracker.io/p"`,
    "unexpected external URL host `tracker.io`",
  ],
  [
    "a page without webxdc.js",
    "dist/index.html",
    '<script src="app.js"></script>',
    'does not reference <script src="webxdc.js">',
  ],
  ["webxdc.js shipped along", "dist/webxdc.js", "", "must NOT be shipped"],
  [
    "a mock host",
    "dist/app.js",
    `${JS}window.webxdc={}`,
    "assigns to window.webxdc",
  ],
  [
    "our own localStorage",
    "src/ui/x.ts",
    "localStorage.a = 1",
    "localStorage used in our own source: src/ui/x.ts",
  ],
  [
    "a dependency's localStorage",
    "dist/app.js",
    `${JS}localStorage.a=1`,
    "found 4",
  ],
  ["newer syntax", "dist/app.js", `${JS}s??=1`, "??= (logical assignment"],
  ["top-level await", "dist/app.js", `${JS}await s`, "top-level await"],
])("refuses %s", (_, path, content, reason) => {
  put(path, content);
  const { ok, out } = audit();
  expect(out).toContain(reason);
  expect(out).toContain("1 violation(s)");
  expect(ok).toBe(false);
});

it("refuses an app of 1 MiB, and takes one byte less", () => {
  put("dist-xdc/halvsies.xdc", new Uint8Array(1024 * 1024));
  expect(audit()).toMatchObject({
    ok: false,
    out: expect.stringContaining("must stay under 1 MiB"),
  });
  put("dist-xdc/halvsies.xdc", new Uint8Array(1024 * 1024 - 1));
  expect(audit().ok).toBe(true);
});

it("refuses to pass when there is nothing to audit", () => {
  rmSync(join(root, "dist"), { recursive: true });
  expect(audit().ok).toBe(false);
});
