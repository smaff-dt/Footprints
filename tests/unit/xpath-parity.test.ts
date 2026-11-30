// @vitest-environment jsdom
/**
 * The extension and the app each read recorded xpaths on their own: the
 * extension (extension/overlay.js) to find the element on the live page, the
 * app (ui/lib/snapshotMath.ts) to find it on the snapshot's map. They must
 * agree, or clicks silently go missing. Here the real overlay finds each
 * element on a small page and names it; the app must recognise that name.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { keysForXpath } from "../../ui/lib/snapshotMath";

interface Overlay {
  findElement(xpath: string[]): Element | null;
  canonicalKeys(el: Element): string[];
}
let overlay: Overlay;

beforeAll(() => {
  document.body.innerHTML = `
    <div id="__next">
      <header><nav><a id="logo" href="/">Astroshop</a><a href="/cart">Cart</a><a href="/account">Account</a></nav></header>
      <main>
        <div>
          <h2>Hot products</h2>
          <div>
            <div><button type="button">Add 1</button></div>
            <div><button type="button">Add 2</button></div>
            <div><p>One</p><p>Two</p><p>Three <button type="button">Add 3</button></p></div>
          </div>
        </div>
        <app-offer2><form><input id="loginForm:username"><button id="loginForm:submit" type="button">Log in</button></form><a href="/help">Help</a></app-offer2>
      </main>
    </div>`;
  const source = readFileSync(resolve(process.cwd(), "extension/overlay.js"), "utf8");
  new Function(source)();
  overlay = (window as unknown as { __footprints: Overlay }).__footprints;
});

const ROOT = ["html", "body", 'div[@id="__next"]'];

/** [what it is, the xpath as Dynatrace records it, the text of the element it must find] */
const CASES: [string, string[], string][] = [
  ["a plain path", [...ROOT, "main", "div", "div", "div", "button"], "Add 1"],
  ["second div, written div[2]", [...ROOT, "main", "div", "div", "div[2]", "button"], "Add 2"],
  ["second div, written div2", [...ROOT, "main", "div", "div", "div2", "button"], "Add 2"],
  ["third p inside third div, old spelling", [...ROOT, "main", "div", "div", "div3", "p3", "button"], "Add 3"],
  ["a heading (h2 is not the second h)", [...ROOT, "main", "div", "h2"], "Hot products"],
  ["an id written [@id=…]", [...ROOT, "main", "app-offer2", "form", 'button[@id="loginForm:submit"]'], "Log in"],
  ["an id written @id=…", ["html", "body", 'div@id="__next"', "main", "app-offer2", "form", 'button@id="loginForm:submit"'], "Log in"],
  ["a component whose name ends with a number", [...ROOT, "main", "app-offer2", "a"], "Help"],
  ["a path starting at the nearest id", ['//*[@id="__next"]', "header", "nav", "a2"], "Cart"],
  ["a path starting at the nearest id, [n] spelling", ['//*[@id="__next"]', "header", "nav", "a[3]"], "Account"],
  ["only an id", ['//*[@id="logo"]'], "Astroshop"],
];

describe("the extension and the app read xpaths alike", () => {
  it.each(CASES)("%s", (_what, xpath, text) => {
    const found = overlay.findElement(xpath);
    expect(found, "the extension finds the element on the page").not.toBeNull();
    expect(found!.textContent!.trim()).toBe(text);
    const onTheMap = overlay.canonicalKeys(found!);
    const fromTheData = keysForXpath(xpath);
    expect(fromTheData.filter((k) => onTheMap.includes(k)), "the app recognises the element on the map").not.toHaveLength(0);
  });

  it("neither finds an element that is not there", () => {
    expect(overlay.findElement([...ROOT, "main", "div", "div", "div[9]", "button"])).toBeNull();
    expect(overlay.findElement([...ROOT, "aside", "a"])).toBeNull();
    expect(overlay.findElement([])).toBeNull();
  });
});
