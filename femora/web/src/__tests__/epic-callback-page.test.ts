// public/epic-callback.js: Epic's redirect target. It must strip code/state from the address bar and history before
// anything else runs, keep them only in this tab's sessionStorage, and leave for the app without a Referer.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const pub = join(__dirname, "..", "..", "public");
const js = readFileSync(join(pub, "epic-callback.js"), "utf8");
const html = readFileSync(join(pub, "epic-callback.html"), "utf8");

function run(search: string, base = "https://florina787.github.io/Bea/") {
  const store = new Map<string, string>();
  const order: string[] = [];
  const win = {
    location: { search, pathname: new URL("epic-callback.html", base).pathname, replace: vi.fn((u: string) => order.push(`replace ${u}`)) },
    history: { replaceState: vi.fn((_s: unknown, _t: string, u: string) => order.push(`replaceState ${u}`)) },
    sessionStorage: { setItem: (k: string, v: string) => { store.set(k, v); order.push(`store ${k}`); } },
  };
  new Function("window", "document", js)(win, { baseURI: base });
  return { win, store, order };
}

describe("epic-callback page", () => {
  it("moves code and state into sessionStorage, strips the URL first, and returns to the records page", () => {
    const { win, store, order } = run("?code=CODE-abc&state=STATE-xyz");
    expect(order[0]).toBe("replaceState /Bea/epic-callback.html");       // address bar cleaned before anything else
    const saved = JSON.parse(store.get("femora.epic.callback")!);
    expect(saved).toMatchObject({ code: "CODE-abc", state: "STATE-xyz" });
    expect(typeof saved.at).toBe("number");
    expect(win.location.replace).toHaveBeenCalledWith("https://florina787.github.io/Bea/app/records");
    expect(order.join("\n")).not.toMatch(/replace .*CODE|replaceState .*CODE/);
  });

  it("passes Epic's error through and caps sizes", () => {
    const { store } = run(`?error=access_denied&state=${"s".repeat(500)}`);
    const saved = JSON.parse(store.get("femora.epic.callback")!);
    expect(saved.error).toBe("access_denied");
    expect(saved.state).toHaveLength(200);
    expect(saved.code).toBeUndefined();
  });

  it("works at the dev-server root too", () => {
    const { win } = run("?code=c&state=s", "http://localhost:5174/");
    expect(win.location.replace).toHaveBeenCalledWith("http://localhost:5174/app/records");
  });

  it("loads nothing from third parties, sends no Referer and runs no inline script", () => {
    expect(html).toContain('<meta name="referrer" content="no-referrer" />');
    expect(html).toMatch(/Content-Security-Policy" content="default-src 'none'; script-src 'self'/);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html.match(/<script[^>]*>/g)).toEqual(['<script src="epic-callback.js">']);
    expect(js).not.toMatch(/fetch|XMLHttpRequest|sendBeacon|https?:\/\//);
  });
});
