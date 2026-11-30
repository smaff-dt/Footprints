/**
 * Footprints – what the extension does on the page being pictured.
 *
 * 1. Finds every clicked element on the page from the xpath that Dynatrace
 *    recorded for it (both spellings seen in the data: `div[2]` and `div2`,
 *    `a[@id="x"]` and `a@id="x"`).
 * 2. Maps the page: its areas (landmarks, named components, large visual
 *    blocks) and every block a visitor can see and point at.
 * 3. Saves a snapshot: a picture of the whole page plus that map, sent to the
 *    Footprints app. By hand, from a small panel shown on the page; or
 *    automatically, driven by the background worker (`auto`).
 *
 * Zones, heatmaps and numbers are in the Footprints app: nothing is drawn on
 * the page. The panel runs in an extension iframe inside a closed shadow
 * root, so clicks on it do not reach the website's own analytics. Nothing on
 * the site is changed.
 */
(() => {
  if (window.__footprints) return;

  // ── Finding clicked elements ──────────────────────────────────────────────

  const HEADING = /^h[1-6]$/i;

  /** Possible readings of one recorded xpath segment, most likely first. */
  function readSegment(raw) {
    const seg = String(raw).trim();
    let m;
    if ((m = /^\/\/\*\[@id=\\?"(.+?)\\?"\]$/.exec(seg))) return [{ anyId: m[1] }];
    if ((m = /^([a-zA-Z][\w-]*?)\[@id=\\?"(.+?)\\?"\]$/.exec(seg))) return [{ tag: m[1], id: m[2] }];
    if ((m = /^([a-zA-Z][\w-]*?)@id=\\?"(.+?)\\?"$/.exec(seg))) return [{ tag: m[1], id: m[2] }];
    if ((m = /^([a-zA-Z][\w-]*)\[(\d+)\]$/.exec(seg))) return [{ tag: m[1], index: Number(m[2]) }];
    if (!HEADING.test(seg) && (m = /^([a-zA-Z](?:[\w-]*?[a-zA-Z-])?)(\d+)$/.exec(seg))) {
      // `div2` means the second div – but `app-offer2` may be a tag name.
      return [
        { tag: m[1], index: Number(m[2]) },
        { tag: seg, index: 1 },
      ];
    }
    if ((m = /^([a-zA-Z][\w-]*)/.exec(seg))) return [{ tag: m[1], index: 1 }];
    return [];
  }

  function childrenNamed(parent, tag) {
    const name = tag.toLowerCase();
    return Array.from(parent.children).filter((c) => c.localName === name);
  }

  /** Walks the recorded path from the top of the page; null if not found. */
  function findElement(path) {
    if (!Array.isArray(path) || path.length === 0) return null;
    let node = null;
    let start = 0;
    const first = readSegment(path[0])[0];
    if (first && first.anyId) {
      node = document.getElementById(first.anyId);
      start = 1;
    } else if (first && first.tag === "html") {
      node = document.documentElement;
      start = 1;
    } else {
      node = document.documentElement;
    }
    for (let i = start; node && i < path.length; i++) {
      let next = null;
      for (const r of readSegment(path[i])) {
        const kids = childrenNamed(node, r.tag || "*");
        if (r.id) {
          next = kids.find((k) => k.id === r.id) || null;
          if (!next) {
            const byId = document.getElementById(r.id);
            if (byId && byId.localName === r.tag.toLowerCase()) next = byId;
          }
        } else {
          next = kids[(r.index || 1) - 1] || null;
        }
        if (next) break;
      }
      node = next;
    }
    return node;
  }

  // ── Areas ─────────────────────────────────────────────────────────────────

  const LANDMARK_NAMES = {
    header: "Header",
    nav: "Navigation",
    footer: "Footer",
    aside: "Sidebar",
    main: "Main content",
    dialog: "Dialog",
  };
  const ROLE_NAMES = {
    banner: "Header",
    navigation: "Navigation",
    contentinfo: "Footer",
    complementary: "Sidebar",
    main: "Main content",
    dialog: "Dialog",
    search: "Search",
    form: "Form",
  };
  const SEMANTIC = new Set(["header", "nav", "footer", "aside", "main", "dialog", "section", "article", "form", "fieldset"]);

  function isComponent(el) {
    const n = el.localName;
    return n.includes("-") && !/-(icon|root)$/.test(n) && !n.startsWith("fa-");
  }

  function pageBox(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height };
  }

  function pageArea() {
    const d = document.documentElement;
    return Math.max(d.scrollWidth, window.innerWidth) * Math.max(d.scrollHeight, window.innerHeight);
  }

  function isTransparent(color) {
    return !color || color === "transparent" || /rgba\([^)]*,\s*0\)$/.test(color);
  }

  /** A block with its own background (a bar, a card, a banner) reads as an area. */
  function hasOwnBackground(el) {
    const s = getComputedStyle(el);
    if (s.backgroundImage && s.backgroundImage !== "none") return true;
    if (isTransparent(s.backgroundColor)) return false;
    const parent = el.parentElement ? getComputedStyle(el.parentElement).backgroundColor : "";
    return s.backgroundColor !== parent;
  }

  function isArea(el, total, cache) {
    if (cache.has(el)) return cache.get(el);
    let result = false;
    if (el !== document.body && el !== document.documentElement) {
      const b = pageBox(el);
      if (b.w >= 120 && b.h >= 32) {
        const size = b.w * b.h;
        const role = el.getAttribute("role");
        if (size <= 0.9 * total) {
          if (SEMANTIC.has(el.localName) || (role && ROLE_NAMES[role]) || isComponent(el)) result = true;
          else if (size >= 0.015 * total && (el.children.length >= 2 || hasOwnBackground(el))) result = true;
        }
      }
    }
    cache.set(el, result);
    return result;
  }

  function sameBox(a, b) {
    return Math.abs(a.x - b.x) < 6 && Math.abs(a.y - b.y) < 6 && Math.abs(a.w - b.w) < 6 && Math.abs(a.h - b.h) < 6;
  }

  /** The areas around an element, from the largest to the smallest. */
  function areaChain(el, total, cache) {
    const chain = [];
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      if (isArea(n, total, cache)) chain.unshift(n);
    }
    // A wrapper exactly the size of its child adds nothing: keep the outer one.
    const out = [];
    for (const n of chain) {
      if (out.length && sameBox(pageBox(out[out.length - 1]), pageBox(n))) continue;
      out.push(n);
    }
    return out;
  }

  function clip(text, max) {
    const t = (text || "").replace(/\s+/g, " ").trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  }

  function prettyTag(name) {
    const t = name.replace(/^(app|ng|my|x|ui)-/, "").replace(/[-_]+/g, " ").replace(/(\D)(\d+)$/, "$1 $2");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  const HEADINGS = "h1, h2, h3, h4, legend, [role=heading]";

  /** True if `node` sits inside a smaller area nested in `el`. */
  function insideNestedArea(node, el, ctx) {
    const box = pageBox(el);
    for (let n = node.parentElement; n && n !== el; n = n.parentElement) {
      if (isArea(n, ctx.total, ctx.cache) && !sameBox(pageBox(n), box)) return true;
    }
    return false;
  }

  /** The heading that belongs to this area itself, not to a box inside it. */
  function ownHeading(el, ctx) {
    for (const h of el.querySelectorAll(HEADINGS)) {
      if (h.textContent.trim() && !insideNestedArea(h, el, ctx)) return clip(h.textContent, 32);
    }
    return "";
  }

  /** A heading right before the element, e.g. "Hot products" above a product grid. */
  function headingBefore(el) {
    const prev = el.previousElementSibling;
    if (prev && prev.matches(HEADINGS) && prev.textContent.trim()) return clip(prev.textContent, 28);
    return "";
  }

  /** Three or more children that look alike: a list of products, cards, links… */
  function repeatedChildren(el) {
    // Only box-like children count (cards, tiles, rows): not lines of text.
    const kids = Array.from(el.children).filter((k) => {
      const r = k.getBoundingClientRect();
      return r.width >= 80 && r.height >= 40;
    });
    if (kids.length < 3) return 0;
    const sig = (k) => `${k.localName}.${k.className}`;
    const counts = new Map();
    kids.forEach((k) => counts.set(sig(k), (counts.get(sig(k)) || 0) + 1));
    const top = Math.max(...counts.values());
    return top >= 3 && top >= kids.length * 0.6 ? top : 0;
  }

  function firstLine(el) {
    const line = (el.innerText || "").split("\n").map((l) => l.trim()).find(Boolean);
    return line ? `“${clip(line, 26)}”` : "";
  }

  function childAreas(el, ctx) {
    const box = pageBox(el);
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (isArea(c, ctx.total, ctx.cache) && !sameBox(pageBox(c), box)) out.push(c);
        else walk(c);
      }
    };
    walk(el);
    return out;
  }

  /** A readable name for an area, taken from the page itself. */
  function areaName(el, ctx, nested) {
    const aria = el.getAttribute("aria-label");
    const role = el.getAttribute("role");
    const landmark = LANDMARK_NAMES[el.localName] || (role && ROLE_NAMES[role]);
    if (landmark) return aria ? `${landmark}: ${clip(aria, 24)}` : landmark;

    // Full-width bars at the very top or bottom of the page.
    const b = pageBox(el);
    const d = document.documentElement;
    const pageW = Math.max(d.scrollWidth, window.innerWidth);
    const pageH = Math.max(d.scrollHeight, window.innerHeight);
    if (b.w >= 0.9 * pageW && b.h <= 240) {
      if (b.y <= 4) return "Header";
      if (b.y + b.h >= pageH - 4) return "Footer";
    }

    if (aria) return clip(aria, 32);
    const heading = ownHeading(el, ctx);
    if (heading) return heading;
    const items = repeatedChildren(el);
    if (items) return `${headingBefore(el) || "List"} (${items} items)`;
    if (isComponent(el)) return prettyTag(el.localName);
    if (el.localName === "form") return "Form";
    if (!nested) {
      const kids = childAreas(el, ctx);
      if (kids.length >= 2) {
        const names = kids.slice(0, 2).map((k) => areaName(k, ctx, true));
        return clip(`${names.join(" + ")}${kids.length > 2 ? ` +${kids.length - 2}` : ""}`, 40);
      }
    }
    return firstLine(el) || "Area";
  }


  // ── State ─────────────────────────────────────────────────────────────────

  const state = {
    payload: null,
    detail: 2,
    collapsed: false,
    areas: [],
    found: [], // { el, row }
    saving: null, // { kind: "busy" | "done" | "pending" | "error", text }
  };

  // Drawing layer: a closed shadow root, never interactive (pointer-events: none),
  // so nothing drawn on the page can receive clicks.
  let host = null;
  let root = null;

  const LAYER_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    .layer { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none; }
    .panel-frame { position: fixed; top: 12px; right: 12px; width: 340px; height: 120px; max-height: calc(100vh - 24px);
      border: 0; border-radius: 14px; box-shadow: 0 8px 28px rgba(22,25,31,.22); background: #fff; pointer-events: auto;
      color-scheme: light; }
    .panel-inline { position: fixed; top: 12px; right: 12px; width: 340px; max-height: calc(100vh - 24px); overflow: auto;
      pointer-events: auto; border-radius: 14px; box-shadow: 0 8px 28px rgba(22,25,31,.22); background: #fff; }
  `;

  // Panel styles, shared by the isolated panel (panel.html) and the in-page fallback.
  const PANEL_CSS = `
    * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    .panel { background: #fff; color: #16191F; border: 1px solid #E2E5EA; border-radius: 14px; padding: 14px;
      font-size: 13px; line-height: 1.45; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .brand { font-weight: 800; font-size: 15px; }
    .muted { color: #5B6270; }
    .btn { min-height: 32px; padding: 0 10px; border-radius: 8px; border: 1px solid #CDD2DA; background: #fff;
      color: #16191F; font-size: 12px; font-weight: 600; cursor: pointer; }
    .primary { width: 100%; min-height: 40px; margin-top: 10px; border-radius: 10px; border: 1px solid #16191F;
      background: #16191F; color: #fff; font-size: 13px; font-weight: 700; cursor: pointer; }
    .primary[disabled] { opacity: .6; cursor: progress; }
    button:focus-visible, input:focus-visible { outline: 3px solid #2F4BD8; outline-offset: 2px; }
    .note { margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: #FBEFE6; color: #6B2A0E; }
    .ok { margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: #E7F4EC; color: #1D6B3F; font-weight: 600; }
    .busy { margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: #EEF1FD; color: #1E34A8; }
  `;

  function ensureHost() {
    if (host && document.documentElement.contains(host)) return;
    host = document.createElement("div");
    host.id = "footprints-overlay-host";
    host.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;";
    root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${LAYER_CSS}</style><div class="layer" id="fp-layer"></div><div id="fp-panel-slot"></div>`;
    document.documentElement.appendChild(host);
    panel.mount();
  }

  // ── The panel ─────────────────────────────────────────────────────────────
  //
  // Clicks on the panel must not end up in the website's own analytics (the
  // site's Dynatrace RUM records every click on its pages). The panel is
  // therefore an extension page in an iframe: what happens inside it is not
  // visible to the site's scripts. If the iframe cannot be used (outside the
  // extension, as in tests), the panel is drawn on the page instead.

  const EXTENSION = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id;

  const panel = {
    mode: null, // "frame" | "inline"
    frame: null,
    ready: false,
    token: "",
    last: null, // last rendered { html }
    mount() {
      const slot = root.getElementById("fp-panel-slot");
      if (EXTENSION) {
        this.mode = "frame";
        this.ready = false;
        this.token = crypto.getRandomValues(new Uint32Array(4)).join("-");
        this.frame = document.createElement("iframe");
        this.frame.className = "panel-frame";
        this.frame.title = "Footprints";
        this.frame.src = `${chrome.runtime.getURL("panel.html")}#${this.token}`;
        slot.appendChild(this.frame);
        // Some sites forbid frames: fall back to the in-page panel.
        setTimeout(() => {
          if (this.mode === "frame" && !this.ready) this.fallback();
        }, 3000);
      } else {
        this.inline(slot);
      }
    },
    inline(slot) {
      this.mode = "inline";
      this.frame = null;
      slot.innerHTML = `<div class="panel-inline"><style>${PANEL_CSS}</style><div id="fp-panel-body"></div></div>`;
      const body = root.getElementById("fp-panel-body");
      body.addEventListener("click", (e) => {
        const t = e.target.closest("[data-act]");
        if (t) onPanel(t.dataset.act);
      });
      if (this.last) this.render(this.last);
    },
    fallback() {
      const slot = root && root.getElementById("fp-panel-slot");
      if (!slot) return;
      slot.innerHTML = "";
      this.inline(slot);
      render();
    },
    post(message) {
      if (this.frame && this.frame.contentWindow) {
        this.frame.contentWindow.postMessage({ ...message, token: this.token }, chrome.runtime.getURL("").slice(0, -1));
      }
    },
    render(html) {
      this.last = html;
      if (this.mode === "frame") {
        if (this.ready) this.post({ type: "render", css: PANEL_CSS, html });
      } else if (this.mode === "inline") {
        const body = root.getElementById("fp-panel-body");
        if (body) body.innerHTML = html;
      }
    },
    resize(height) {
      if (this.frame) this.frame.style.height = `${Math.min(Math.max(60, height), window.innerHeight - 24)}px`;
    },
  };

  // Messages from the isolated panel. Only the panel's own window is trusted.
  window.addEventListener("message", (event) => {
    if (!panel.frame || event.source !== panel.frame.contentWindow) return;
    const m = event.data;
    if (!m || typeof m.act !== "string") return;
    if (m.act === "ready") {
      panel.ready = true;
      if (panel.last) panel.render(panel.last);
      return;
    }
    if (m.act === "height") {
      panel.resize(Number(m.value) || 0);
      return;
    }
    onPanel(m.act);
  });

  function onPanel(act) {
    switch (act) {
      case "collapse":
        state.collapsed = true;
        render();
        break;
      case "expand":
        state.collapsed = false;
        render();
        break;
      case "save":
        saveSnapshot();
        break;
      case "close":
        state.payload = null;
        if (host) host.remove();
        host = null;
        root = null;
        panel.frame = null;
        break;
      default:
    }
  }

  function locate() {
    state.found = [];
    for (const row of state.payload.elements) {
      const el = findElement(row.xpath);
      if (el && el.getClientRects().length > 0) state.found.push({ el, row });
    }
  }

  function buildAreas() {
    const total = pageArea();
    const cache = new Map();
    const byEl = new Map();
    for (const f of state.found) {
      const chain = areaChain(f.el, total, cache);
      const area = chain.length ? chain[Math.min(state.detail, chain.length) - 1] : null;
      if (!area) continue;
      if (!byEl.has(area)) byEl.set(area, { key: "", el: area, clicks: 0, items: [] });
      const a = byEl.get(area);
      a.clicks += f.row.clicks;
      a.items.push(f);
    }
    const areas = Array.from(byEl.values());
    const ctx = { total, cache };
    uniqueNames(areas.map((a) => [a, areaName(a.el, ctx, false)]));
    for (const a of areas) a.box = pageBox(a.el);
    areas.forEach((a, i) => (a.key = `a${i}`));
    state.areas = areas;
  }

  /** Gives each item its name, adding (2), (3)… to repeated names. */
  function uniqueNames(pairs) {
    const seen = new Map();
    for (const [item, base] of pairs) {
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      item.name = n > 1 ? `${base} (${n})` : base;
    }
  }

  // ── Small helpers ─────────────────────────────────────────────────────────

  function esc(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  const KINDS = { a: "link", button: "button", input: "field", select: "dropdown", textarea: "text box", img: "image", label: "label" };

  /** What the element says on screen: its label, alt text, or visible text. */
  function ownText(n) {
    return (
      n.getAttribute("aria-label") ||
      n.getAttribute("alt") ||
      n.getAttribute("title") ||
      (n.innerText || "").split("\n").map((s) => s.trim()).find(Boolean) ||
      n.getAttribute("placeholder") ||
      n.getAttribute("value") ||
      ""
    );
  }

  /**
   * A name for an element with no text of its own (typically a product
   * picture): the image's alt text, or the text of the small card around it.
   */
  function nearbyText(el) {
    const img = el.querySelector("img[alt]");
    if (img && img.alt.trim()) return img.alt;
    const b = pageBox(el);
    const pageW = Math.max(document.documentElement.scrollWidth, window.innerWidth);
    for (let a = el.parentElement, i = 0; a && a !== document.body && i < 5; a = a.parentElement, i++) {
      const ab = pageBox(a);
      if (ab.h > Math.max(700, b.h * 4) || ab.w > pageW * 0.6) break; // stop before whole sections
      const heading = a.querySelector(HEADINGS);
      const t = (heading && heading.textContent.trim()) || ownText(a);
      if (t) return t;
    }
    return "";
  }

  function elementName(el, fallback) {
    const own = ownText(el);
    const hasPicture = !!el.querySelector("img, picture, svg, video, canvas") || el.localName === "img";
    const kind =
      KINDS[el.localName] ||
      (el.closest("a") ? "link" : el.closest("button") ? "button" : hasPicture ? "image" : "element");
    // A plain text or box is named by its text alone; links, buttons and pictures say what they are.
    const label = (text) => (kind === "element" ? clip(text, 40) : `${clip(text, 40)} (${kind})`);
    if (own) return label(own);
    const near = nearbyText(el);
    if (near) return label(near);
    return fallback && fallback !== "Area" ? fallback : kind.charAt(0).toUpperCase() + kind.slice(1);
  }

  // ── The panel's content ───────────────────────────────────────────────────

  /**
   * The live page is where the snapshot is prepared: the visitor-like state of
   * the page (cookies accepted, a menu open, the window size) is set by hand,
   * then saved. Zones, heatmaps and numbers are read in the Footprints app.
   */
  function render() {
    if (state.auto) return;
    if (!state.payload) return;
    ensureHost();
    root.getElementById("fp-layer").innerHTML = "";
    panel.render(state.collapsed ? collapsedHtml() : panelHtml());
  }

  function collapsedHtml() {
    return `<div class="panel"><div class="row"><span class="brand">Footprints</span>
      <button type="button" class="btn" data-act="expand">Show panel</button></div></div>`;
  }

  function savingHtml() {
    const s = state.saving;
    if (!s) return "";
    const cls = s.kind === "done" ? "ok" : s.kind === "busy" ? "busy" : "note";
    return `<div class="${cls}" role="status">${esc(s.text)}</div>`;
  }

  function panelHtml() {
    const p = state.payload;
    const busy = state.saving && state.saving.kind === "busy";
    const w = window.innerWidth;
    const kind = w >= 1024 ? "desktop" : w >= 768 ? "tablet" : "mobile";
    return `<div class="panel" role="dialog" aria-label="Footprints">
      <div class="row"><span class="brand">Footprints</span>
        <span><button type="button" class="btn" data-act="collapse" aria-label="Minimise panel">–</button>
        <button type="button" class="btn" data-act="close" aria-label="Close">✕</button></span></div>
      <div class="muted">${esc(p.app || "")}</div>
      <p style="margin:8px 0">Get the page ready as visitors see it — close the cookie banner, open a menu, resize the window — then save it.</p>
      <button type="button" class="primary" data-act="save" ${busy ? "disabled" : ""}>${busy ? "Saving snapshot…" : "Save snapshot to Footprints"}</button>
      ${savingHtml()}
      <div class="muted" style="margin-top:8px">This window is ${w} px wide: the snapshot will be a ${kind} page. Zones, heatmaps and numbers are in the Footprints app.</div>
    </div>`;
  }

  // ── Snapshot: picture of the whole page + map of its areas and elements ───

  const CLICKABLE = "a[href], button, input, select, textarea, label, summary, img, [role=button], [role=link], [role=tab], [onclick], [tabindex]";
  const MAX_ELEMENTS = 8000;
  const MIN_BLOCK = 12; // px: smaller blocks are not worth pointing at
  const CONTENT_TAGS = new Set(["img", "svg", "picture", "video", "canvas", "h1", "h2", "h3", "h4", "h5", "h6", "p", "li"]);

  /** Something a visitor can see and point at: a picture, a heading, a line of text (a product title, a price). */
  function isContent(el) {
    if (CONTENT_TAGS.has(el.localName)) return true;
    for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim().length > 1) return true;
    return false;
  }
  const MAX_PAGE_HEIGHT = 16000;
  const OUTPUT_WIDTH = 1440;

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  function round(b) {
    return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) };
  }

  /** `div[@id="root"]` when the element has an id, otherwise `div[2]` (2nd div among its siblings). */
  function segmentOf(el) {
    if (el.id) return `${el.localName}[@id="${el.id}"]`;
    let n = 1;
    for (let s = el.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === el.localName) n++;
    return `${el.localName}[${n}]`;
  }

  /**
   * Keys the app can match recorded xpaths against: the full path from <html>,
   * and the path from every ancestor that has an id (Dynatrace sometimes starts
   * an xpath at the nearest id, e.g. //*[@id="cart"]/div/div).
   */
  function canonicalKeys(el) {
    const segs = [];
    const keys = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.id && segs.length) keys.push(`#${n.id}/${segs.slice().reverse().join("/")}`);
      if (n.id && !segs.length) keys.push(`#${n.id}`);
      segs.push(n === document.documentElement ? "html[1]" : segmentOf(n));
    }
    keys.unshift(segs.reverse().join("/"));
    return keys;
  }

  function pathOnly(url) {
    try {
      const u = new URL(url, location.href);
      return u.pathname + u.search;
    } catch {
      return "";
    }
  }

  /** What the element shows today: its link target, picture and text. */
  function contentOf(el) {
    const a = el.closest("a[href]");
    const img = el.localName === "img" ? el : el.querySelector("img");
    return {
      href: a ? pathOnly(a.getAttribute("href")) : "",
      src: img && img.currentSrc ? pathOnly(img.currentSrc) : "",
      text: clip(ownText(el), 80),
    };
  }

  /** A block that is itself a picture: role="img" (often a CSS background), or a background picture with no text on it. */
  function isPictureBlock(el) {
    if (el.getAttribute("role") === "img") return true;
    const bg = getComputedStyle(el).backgroundImage || "";
    return bg.includes("url(") && !el.textContent.trim();
  }

  /** A name for a block that is neither a text nor a picture: its heading, role or contents. */
  function blockName(el, ctx) {
    const picture = isPictureBlock(el);
    const name = areaName(el, ctx, false);
    if (name && name !== "Area") return picture ? `${clip(name, 40)} (picture)` : name;
    return picture || el.querySelector("img, picture, svg, video, canvas") ? "Picture block" : "Block";
  }

  /** DOM elements behind the last map, for measuring them again at other widths. */
  let lastMap = { els: [], rows: [] };

  function buildMap(pageHeight) {
    const total = pageArea();
    const cache = new Map();
    const ctx = { total, cache };
    const areaIds = new Map();
    const areas = [];
    const areaId = (el) => {
      if (!areaIds.has(el)) {
        const item = { id: `a${areas.length}`, key: canonicalKeys(el)[0], box: round(pageBox(el)) };
        areaIds.set(el, item.id);
        areas.push(item);
        item._el = el;
      }
      return areaIds.get(el);
    };
    const elements = [];
    const els = [];
    const rows = [];
    const byEl = new Map();
    const add = (el, rawKey, lean) => {
      if (el === document.body || el === document.documentElement || (host && host.contains(el))) return;
      const existing = byEl.get(el);
      if (existing) {
        if (rawKey && !existing.keys.includes(rawKey)) existing.keys.unshift(rawKey);
        return;
      }
      if (elements.length >= MAX_ELEMENTS) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const keys = canonicalKeys(el);
      const item = {
        // Plain blocks keep only their full path, to keep snapshots small.
        keys: rawKey ? [rawKey, ...keys] : lean ? keys.slice(0, 1) : keys,
        box: round(pageBox(el)),
        name: lean && !isContent(el) ? blockName(el, ctx) : elementName(el, ""),
        chain: areaChain(el, total, cache).map(areaId),
        ...(lean ? {} : { content: contentOf(el) }),
      };
      byEl.set(el, item);
      elements.push(item);
      els.push(el);
      rows.push(null);
    };
    for (const f of state.found) {
      add(f.el, JSON.stringify(f.row.xpath));
      const i = els.indexOf(f.el);
      if (i >= 0 && !rows[i]) rows[i] = f.row.xpath;
    }
    for (const el of document.querySelectorAll(CLICKABLE)) add(el, null);
    // Every visible block of the page — texts, pictures and the boxes around
    // them — clicked or not, so any of them can be turned into a zone in
    // Footprints. A wrapper exactly as big as the block around it adds
    // nothing: it is left out.
    for (const el of document.body.querySelectorAll("*")) {
      if (elements.length >= MAX_ELEMENTS) break;
      if (byEl.has(el)) continue;
      if (el.closest("svg") !== el && el.closest("svg")) continue; // parts of an icon
      if (host && host.contains(el)) continue;
      const r = el.getBoundingClientRect();
      const content = isContent(el);
      if (!content && (r.width < MIN_BLOCK || r.height < MIN_BLOCK)) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
      if (!content) {
        let a = el.parentElement;
        while (a && a !== document.body && !byEl.has(a)) a = a.parentElement;
        if (a && a !== document.body && sameBox(byEl.get(a).box, round(pageBox(el)))) continue;
      }
      add(el, null, true);
    }
    uniqueNames(areas.map((a) => [a, areaName(a._el, ctx, false)]));
    areas.forEach((a) => delete a._el);
    lastMap = { els, rows };
    return {
      areas,
      elements,
      page: { w: shownWidth(), h: pageHeight },
      detail: state.detail,
    };
  }

  /**
   * Width of the page as the screen shows it. A page wider than a phone screen
   * is shown zoomed out to fit, so the screen shows more than the layout
   * width: all of it is kept. Otherwise clientWidth, which leaves out the
   * scrollbar.
   */
  function shownWidth() {
    const doc = document.documentElement;
    const vv = window.visualViewport;
    const zoomedOut = !!vv && vv.scale < 0.99 && window.innerWidth > doc.clientWidth;
    return zoomedOut ? Math.min(window.innerWidth, Math.max(doc.scrollWidth, doc.clientWidth)) : doc.clientWidth;
  }

  function capture() {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: "footprints:capture" }, (res) => {
        const err = chrome.runtime.lastError ? chrome.runtime.lastError.message : res && res.error;
        if (err || !res || !res.dataUrl) reject(new Error(err || "The browser did not return a picture."));
        else resolve(res.dataUrl);
      });
    });
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not read the captured picture."));
      img.src = src;
    });
  }

  /** Elements that stay on screen while scrolling (sticky headers, cookie bars…). */
  function fixedElements() {
    const out = [];
    for (const el of document.body.querySelectorAll("*")) {
      if (host && (el === host || host.contains(el))) continue;
      const pos = getComputedStyle(el).position;
      if (pos === "fixed" || pos === "sticky") out.push(el);
    }
    return out;
  }

  /**
   * Scrolls through the page taking one picture per screen and stitches them.
   * The overlay is hidden meanwhile; sticky elements are hidden after the
   * first picture so they do not repeat down the page.
   */
  async function capturePage(onProgress) {
    const doc = document.documentElement;
    const startY = window.scrollY;
    const viewH = window.innerHeight;
    const viewW = window.innerWidth;
    const width = doc.clientWidth;
    host.style.display = "none";
    const hidden = [];
    try {
      // 1. Go through the page once so lazy content loads, then back to the top.
      const fullH = () => Math.min(Math.max(doc.scrollHeight, document.body.scrollHeight), MAX_PAGE_HEIGHT);
      for (let y = 0; y < fullH(); y += Math.round(viewH * 0.8)) {
        window.scrollTo(0, y);
        await wait(150);
      }
      window.scrollTo(0, 0);
      await wait(600);
      const height = fullH();
      const truncated = Math.max(doc.scrollHeight, document.body.scrollHeight) > MAX_PAGE_HEIGHT;
      const map = buildMap(height);

      // 2. One picture per screen. The browser allows about two pictures a second.
      const shots = [];
      const sticky = fixedElements();
      const hide = (el) => {
        hidden.push([el, el.style.getPropertyValue("visibility"), el.style.getPropertyPriority("visibility")]);
        el.style.setProperty("visibility", "hidden", "important");
      };
      // Bars and widgets stuck to the bottom or the sides (cookie banners, chat
      // buttons) would cover the page: hide them from the start. Headers stuck
      // to the top stay in the first picture only.
      const atTop = (el) => el.getBoundingClientRect().top < viewH * 0.25;
      for (const el of sticky) if (!atTop(el)) hide(el);
      for (let y = 0, i = 0; ; i++) {
        window.scrollTo(0, y);
        await wait(600);
        const actualY = Math.round(window.scrollY);
        onProgress(`Taking pictures of the page… ${Math.min(100, Math.round(((actualY + viewH) / height) * 100))}%`);
        shots.push({ y: actualY, dataUrl: await capture() });
        if (i === 0) for (const el of sticky) if (atTop(el)) hide(el);
        if (actualY + viewH >= height - 1 || y + viewH >= height) break;
        y += viewH;
        if (shots.length > 60) break;
      }

      // 3. Stitch.
      onProgress("Putting the pictures together…");
      const scale = Math.min(1, OUTPUT_WIDTH / width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const g = canvas.getContext("2d");
      g.fillStyle = "#fff";
      g.fillRect(0, 0, canvas.width, canvas.height);
      for (const shot of shots) {
        const img = await loadImage(shot.dataUrl);
        g.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 0, Math.round(shot.y * scale), Math.round(viewW * scale), Math.round(viewH * scale));
      }
      return {
        image: { dataUrl: canvas.toDataURL("image/jpeg", 0.82), width: canvas.width, height: canvas.height, scale },
        map,
        truncated,
      };
    } finally {
      for (const [el, value, priority] of hidden) {
        if (value) el.style.setProperty("visibility", value, priority);
        else el.style.removeProperty("visibility");
      }
      window.scrollTo(0, startY);
      host.style.display = "";
    }
  }

  function setSaving(saving) {
    state.saving = saving;
    render();
  }

  async function saveSnapshot() {
    if (!EXTENSION || (state.saving && state.saving.kind === "busy")) return;
    const p = state.payload;
    setSaving({ kind: "busy", text: "Preparing… please keep this tab open and do not scroll." });
    try {
      const shot = await capturePage((text) => setSaving({ kind: "busy", text }));
      setSaving({ kind: "busy", text: "Sending the snapshot to Footprints…" });
      const snapshot = {
        kind: "footprints-snapshot",
        v: 1,
        app: p.app,
        appId: p.appId || p.app,
        page: p.page,
        url: location.href,
        title: document.title,
        device: window.innerWidth >= 1024 ? "desktop" : window.innerWidth >= 768 ? "tablet" : "mobile",
        viewport: { w: window.innerWidth, h: window.innerHeight },
        capturedAt: new Date().toISOString(),
        truncated: shot.truncated,
        image: shot.image,
        map: shot.map,
        names: {},
      };
      const res = await new Promise((resolve) =>
        chrome.runtime.sendMessage({ type: "footprints:snapshot", snapshot }, (r) =>
          resolve(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : r || {}),
        ),
      );
      if (res.ok) {
        setSaving({ kind: "done", text: "Snapshot saved. Open it in Footprints to analyse the page." });
      } else if (res.pending) {
        setSaving({
          kind: "pending",
          text: "Footprints is not open any more: the snapshot is kept in this browser and will be added the next time you open Footprints.",
        });
      } else {
        setSaving({ kind: "error", text: `The snapshot could not be saved: ${res.error || "unknown error"}` });
      }
    } catch (err) {
      setSaving({ kind: "error", text: `The snapshot could not be taken: ${err && err.message ? err.message : err}` });
    }
  }

  // ── Keeping up with the page ──────────────────────────────────────────────

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!state.payload || state.auto || (state.saving && state.saving.kind === "busy")) return;
      locate();
      render();
    }, 600);
  }
  window.addEventListener("resize", schedule);
  new MutationObserver((records) => {
    if (records.every((r) => host && (r.target === host || host.contains(r.target)))) return;
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });

  /**
   * The first detail level where no single area takes more than 75% of the
   * clicks, so the page never opens as one big "Main content" block that says
   * nothing. If no level gets there, the level with the most areas.
   */
  function startingDetail() {
    let best = { detail: 2, count: -1 };
    for (let d = 1; d <= 5; d++) {
      state.detail = d;
      buildAreas();
      const total = state.areas.reduce((s, a) => s + a.clicks, 0);
      const top = Math.max(0, ...state.areas.map((a) => a.clicks));
      if (state.areas.length >= 2 && total > 0 && top / total <= 0.75) return d;
      if (state.areas.length > best.count) best = { detail: d, count: state.areas.length };
    }
    return best.detail;
  }

  function show(payload) {
    state.payload = payload;
    state.saving = null;
    locate();
    state.detail = startingDetail();
    render();
    // Content often keeps loading after the page is "complete".
    setTimeout(schedule, 1500);
  }

  // ── Automatic snapshots ───────────────────────────────────────────────────
  //
  // Driven by the extension's background worker, which loads the page in a
  // background tab at a chosen width and takes the picture itself. Here we
  // only find elements, build the map, hide floating bars, and measure where
  // the clicked elements are at other widths.

  const floating = [];
  let bgPictures = [];
  const auto = {
    prepare(payload) {
      state.auto = true; // nothing is drawn on the page
      state.payload = payload;
      locate();
      state.detail = startingDetail();
      return { found: state.found.length, missing: state.payload.elements.length - state.found.length };
    },
    async preload() {
      // Go through the page once so lazy content loads, then back to the top.
      const doc = document.documentElement;
      const fullH = () => Math.min(Math.max(doc.scrollHeight, document.body.scrollHeight), MAX_PAGE_HEIGHT);
      for (let y = 0; y < fullH(); y += Math.round(window.innerHeight * 0.8)) {
        window.scrollTo(0, y);
        await wait(120);
      }
      window.scrollTo(0, 0);
      await wait(500);
      return auto.size();
    },
    size() {
      const doc = document.documentElement;
      const full = Math.max(doc.scrollHeight, document.body.scrollHeight);
      return { w: shownWidth(), h: Math.min(full, MAX_PAGE_HEIGHT), truncated: full > MAX_PAGE_HEIGHT, viewW: window.innerWidth, viewH: window.innerHeight, title: document.title, url: location.href };
    },
    /**
     * Makes every picture load now: lazy pictures become eager, pictures a
     * script would load later (data-src…) get their address, and background
     * pictures from the page's styles are fetched.
     */
    forceImages() {
      let n = 0;
      for (const img of document.querySelectorAll("img, iframe")) {
        if (img.loading === "lazy") {
          img.loading = "eager";
          n++;
        }
        if (img.localName === "img") {
          img.decoding = "sync";
          const ds = img.dataset;
          const src = ds.src || ds.lazySrc || ds.original || ds.lazy;
          if (src && !img.getAttribute("src")?.includes(src)) {
            img.src = src;
            n++;
          }
          const set = ds.srcset || ds.lazySrcset;
          if (set && !img.srcset) img.srcset = set;
        }
      }
      for (const source of document.querySelectorAll("source[data-srcset]")) {
        source.srcset = source.dataset.srcset;
        n++;
      }
      // Background pictures: fetch them so they are ready when painted.
      const urls = new Set();
      for (const el of document.body.querySelectorAll("*")) {
        const bg = getComputedStyle(el).backgroundImage;
        if (bg && bg !== "none") for (const m of bg.matchAll(/url\(["']?([^"')]+)["']?\)/g)) urls.add(m[1]);
        if (urls.size > 200) break;
      }
      bgPictures = Array.from(urls).map((u) => {
        const i = new Image();
        i.src = u;
        return i;
      });
      return n + urls.size;
    },
    /**
     * Waits until the page stops adding pictures. Some sites fetch a picture
     * with a script and only then show it, as a background (the OpenTelemetry
     * demo does, and can delay it by seconds on purpose): until then the box
     * has an empty background, `url("")`. Done when no box is waiting like
     * that, every picture is loaded, and nothing new arrived for a moment;
     * at most `maxMs`.
     */
    async picturesSettled(maxMs = 15000) {
      const start = Date.now();
      const seen = new Map(bgPictures.map((i) => [i.src, i]));
      let lastChange = Date.now();
      let resources = performance.getEntriesByType("resource").length;
      let empty = 0;
      for (;;) {
        empty = 0;
        for (const el of document.body.querySelectorAll("*")) {
          const bg = getComputedStyle(el).backgroundImage;
          if (!bg || bg === "none") continue;
          for (const m of bg.matchAll(/url\(["']?([^"')]*)["']?\)/g)) {
            const u = m[1];
            if (!u) {
              const r = el.getBoundingClientRect();
              if (r.width > 20 && r.height > 20) empty++;
              continue;
            }
            if (!seen.has(u)) {
              const i = new Image();
              i.src = u;
              seen.set(u, i);
              lastChange = Date.now();
            }
          }
        }
        const now = performance.getEntriesByType("resource").length;
        if (now !== resources) {
          resources = now;
          lastChange = Date.now();
        }
        const pending = [...document.images, ...seen.values()].filter((i) => !i.complete).length;
        const quiet = Date.now() - lastChange;
        if ((empty === 0 && pending === 0 && quiet >= 1200) || Date.now() - start >= maxMs) {
          bgPictures = Array.from(seen.values());
          return { waitedMs: Date.now() - start, empty, pending };
        }
        await wait(300);
      }
    },
    /**
     * Waits until the pictures (all, or only those on screen) are loaded and
     * ready to be drawn — hidden tabs otherwise leave large pictures blank.
     */
    async imagesReady(onScreenOnly) {
      const all = [...document.images, ...bgPictures];
      const imgs = onScreenOnly
        ? Array.from(document.images).filter((img) => {
            const r = img.getBoundingClientRect();
            return r.bottom > -50 && r.top < window.innerHeight + 50 && r.width > 0;
          })
        : all;
      const loaded = (img) =>
        img.complete
          ? Promise.resolve()
          : new Promise((res) => {
              img.addEventListener("load", res, { once: true });
              img.addEventListener("error", res, { once: true });
            });
      const timeout = (ms) => new Promise((res) => setTimeout(res, ms));
      await Promise.race([Promise.all(imgs.map(loaded)), timeout(onScreenOnly ? 3000 : 8000)]);
      await Promise.race([Promise.all(imgs.map((img) => (img.decode ? img.decode().catch(() => {}) : null))), timeout(onScreenOnly ? 2000 : 4000)]);
      return { pictures: imgs.length, waiting: imgs.filter((i) => !i.complete).length };
    },
    /** Hides bars stuck to the bottom or the sides (cookie banners, chat buttons): they would cover the page. */
    hideFloating() {
      for (const el of fixedElements()) {
        const r = el.getBoundingClientRect();
        if (r.top < 120 && r.height < window.innerHeight * 0.5) continue; // a header at the top stays
        floating.push([el, el.style.getPropertyValue("visibility"), el.style.getPropertyPriority("visibility")]);
        el.style.setProperty("visibility", "hidden", "important");
      }
      return floating.length;
    },
    /** Scrolls the page; returns where it really is (the last screen stops at the bottom). */
    async scrollTo(y) {
      window.scrollTo(0, y);
      await wait(60);
      return { y: Math.round(window.scrollY), viewH: window.innerHeight, viewW: window.innerWidth };
    },
    /** After the first picture: headers stuck to the top would repeat on every screen. */
    hideTop() {
      for (const el of fixedElements()) {
        if (floating.some(([f]) => f === el)) continue;
        floating.push([el, el.style.getPropertyValue("visibility"), el.style.getPropertyPriority("visibility")]);
        el.style.setProperty("visibility", "hidden", "important");
      }
      return floating.length;
    },
    restoreFloating() {
      for (const [el, value, priority] of floating.splice(0)) {
        if (value) el.style.setProperty("visibility", value, priority);
        else el.style.removeProperty("visibility");
      }
    },
    map() {
      locate();
      return buildMap(auto.size().h);
    },
    /** Where each clicked element of the last map is at the current width. */
    measure() {
      const boxes = {};
      lastMap.rows.forEach((xpath, i) => {
        if (!xpath) return;
        let el = lastMap.els[i];
        if (!el || !el.isConnected) el = findElement(xpath);
        if (!el || el.getClientRects().length === 0) return;
        const b = round(pageBox(el));
        if (b.w >= 1 && b.h >= 1) boxes[i] = b;
      });
      const size = auto.size();
      return { width: size.viewW, height: size.viewH, page: { w: size.w, h: size.h }, boxes };
    },
  };

  window.__footprints = {
    show,
    auto,
    findElement,
    readSegment,
    canonicalKeys,
    // For tests: the closed shadow root and the in-page panel.
    debug: { root: () => root, panelMode: () => panel.mode, buildMap: () => buildMap(document.documentElement.scrollHeight) },
  };

  if (EXTENSION) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message && message.type === "footprints:render") {
        show(message.payload);
        sendResponse({ ok: true });
      }
    });
  }
})();
