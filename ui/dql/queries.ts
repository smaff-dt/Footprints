/**
 * DQL query builders.
 *
 * Every query the app runs is built here from the user's filter choices.
 * Field names were checked against a tenant with the new RUM experience
 * and user-interaction capture enabled (see README → "Data requirements").
 */

/**
 * A period: from and to, each a relative time ("now()-7d", "now()") or an
 * exact moment (an ISO date, "2026-11-01T00:00:00.000Z").
 */
export interface Timeframe {
  from: string;
  to: string;
}

export const LAST_24_HOURS: Timeframe = { from: "now()-24h", to: "now()" };
export const LAST_7_DAYS: Timeframe = { from: "now()-7d", to: "now()" };
export const LAST_30_DAYS: Timeframe = { from: "now()-30d", to: "now()" };

const RELATIVE = /^now\(\)(-\d+[smhdwMy])?$/;
const EXACT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** A period read back from storage or from the timeframe selector; anything unreadable is the last 7 days. */
export function readTimeframe(value: unknown): Timeframe {
  // Before periods could be chosen freely, they were stored as "24h", "7d" or "30d".
  if (value === "24h" || value === "7d" || value === "30d") return { from: `now()-${value}`, to: "now()" };
  if (value && typeof value === "object") {
    const v = value as { from?: unknown; to?: unknown };
    const ok = (t: unknown): t is string => typeof t === "string" && (RELATIVE.test(t) || EXACT.test(t));
    if (ok(v.from) && ok(v.to)) return { from: v.from, to: v.to };
  }
  return LAST_7_DAYS;
}
export type Device = "all" | "desktop" | "tablet" | "mobile";

export interface Filters {
  appId: string;
  timeframe: Timeframe;
  device: Device;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Escapes a value for use inside a double-quoted DQL string literal. */
export function dqlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The application a user event belongs to. Newer environments name it in
 * `frontend.name`; older ones only carry the entity id in
 * `dt.rum.application.entity`. Fields that do not exist evaluate to null,
 * so the same expression works on both.
 */
const APP_EXPR = "coalesce(frontend.name, dt.rum.application.entity)";

/**
 * Only the events of one application. Written on the stored field itself, not
 * through APP_EXPR: with coalesce() Grail reads every application's events and
 * drops them afterwards, while on the field it can skip them (measured on the
 * playground, 7 days: 89 GiB read instead of 135). The list of applications
 * shows the frontend name, or the entity id for those without one; filtering
 * on that one field picks the same events as APP_EXPR == the shown value.
 */
function appFilter(appId: string): string {
  if (!appId) throw new Error("No application selected");
  const field = /^APPLICATION-[0-9A-F]+$/i.test(appId) ? "dt.rum.application.entity" : "frontend.name";
  return `| filter ${field} == ${dqlString(appId)}`;
}

/**
 * A period from Dynatrace's timeframe selector: "now()-7d" stays relative,
 * anything else ("@d", "-1d@d", a typed or picked date) becomes the exact
 * moment it stands for.
 */
export function toTimeframe(value: { from?: { value: string; absoluteDate: string; type: string } | null; to?: { value: string; absoluteDate: string; type: string } | null } | null): Timeframe | null {
  if (!value || !value.from || !value.to) return null;
  const part = (t: { value: string; absoluteDate: string; type: string }) => (t.type === "expression" && RELATIVE.test(t.value) ? t.value : t.absoluteDate);
  return readTimeframe({ from: part(value.from), to: part(value.to) });
}

function timeExpr(t: string): string {
  if (RELATIVE.test(t)) return t;
  if (EXACT.test(t)) return dqlString(t);
  throw new Error(`Not a time: ${t}`);
}

function fromClause(timeframe: Timeframe): string {
  const from = `from:${timeExpr(timeframe.from)}`;
  return timeframe.to === "now()" ? from : `${from}, to:${timeExpr(timeframe.to)}`;
}

/**
 * Device is derived from the browser window width, which is present on every
 * web user event. Breakpoints follow common responsive-design defaults.
 */
function deviceFilter(device: Device): string {
  switch (device) {
    case "desktop":
      return "| filter browser.window.width >= 1024";
    case "tablet":
      return "| filter browser.window.width >= 768 and browser.window.width < 1024";
    case "mobile":
      return "| filter browser.window.width < 768";
    default:
      return "";
  }
}

/**
 * Page fields, added to every query that looks at pages:
 * - `fp_page`  the address without query string and fragment: one real page
 *              (each product page is its own page);
 * - `fp_host`, `fp_path`, `fp_query` and `fp_address` (the full address
 *   without fragment), used by the rules of page groups.
 *
 * `view.url.full` follows route changes in single-page apps; `page.url.full`
 * is the fallback for classic multi-page sites.
 */
const PAGE_FIELDS = lines(
  "| fieldsAdd fp_address = splitString(coalesce(view.url.full, page.url.full), \"#\")[0]",
  "| fieldsAdd fp_page = splitString(fp_address, \"?\")[0]",
  "| fieldsAdd fp_host = splitString(fp_page, \"/\")[2]",
  "| fieldsAdd fp_path_raw = substring(fp_page, from: stringLength(splitString(fp_page, \"/\")[0]) + 2 + stringLength(fp_host))",
  "| fieldsAdd fp_path = if(isNull(fp_path_raw) or fp_path_raw == \"\", \"/\", else: fp_path_raw)",
  "| fieldsAdd fp_query = if(fp_address != fp_page, substring(fp_address, from: stringLength(fp_page) + 1), else: \"\")",
);

/**
 * The same, for queries that also read events other than interactions
 * (errors, requests, page summaries): an event that carries no window width
 * is kept, so the filter cannot empty the answer where the field is missing.
 * Clicks always carry it.
 */
function deviceFilterLenient(device: Device): string {
  const strict = deviceFilter(device);
  return strict ? strict.replace("| filter ", "| filter isNull(browser.window.width) or (") + ")" : "";
}

/** Which part of the address a group rule looks at. */
export type UrlPart = "address" | "host" | "path" | "query";
export type RuleOp = "contains" | "not_contains" | "starts" | "ends" | "is";

export interface PageRule {
  part: UrlPart;
  op: RuleOp;
  value: string;
}

/** What the analysis covers: one page, or every page that matches all the rules of a group. */
export type PageScope = { kind: "page"; url: string } | { kind: "group"; rules: PageRule[] };

const PART_FIELD: Record<UrlPart, string> = { address: "fp_address", host: "fp_host", path: "fp_path", query: "fp_query" };

/**
 * The rule's text as compared: lower case; paths start with "/". "Is exactly"
 * and "ends with" match a path with or without its last slash, so theirs is
 * dropped here; "contains" and "starts with" keep it, so that `/product/`
 * does not also match `/products-list`.
 */
export function normaliseRuleValue(rule: PageRule): string {
  let v = rule.value.trim().toLowerCase();
  if (rule.part === "host") v = v.replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, "");
  if (rule.part === "query") v = v.replace(/^\?/, "");
  if (rule.part === "path" && (rule.op === "is" || rule.op === "starts") && !v.startsWith("/")) v = `/${v}`;
  if (rule.part === "path" && (rule.op === "is" || rule.op === "ends") && v.length > 1) v = v.replace(/\/+$/, "");
  return v;
}

function ruleExpr(rule: PageRule): string {
  const field = `lower(${PART_FIELD[rule.part]})`;
  const v = normaliseRuleValue(rule);
  switch (rule.op) {
    case "contains":
      return `contains(${field}, ${dqlString(v)})`;
    case "not_contains":
      return `not(contains(${field}, ${dqlString(v)}))`;
    case "starts":
      return `startsWith(${field}, ${dqlString(v)})`;
    case "ends":
      return rule.part === "path" ? `(endsWith(${field}, ${dqlString(v)}) or endsWith(${field}, ${dqlString(`${v}/`)}))` : `endsWith(${field}, ${dqlString(v)})`;
    case "is":
      return rule.part === "path" && v !== "/"
        ? `(${field} == ${dqlString(v)} or ${field} == ${dqlString(`${v}/`)})`
        : `${field} == ${dqlString(v)}`;
  }
}

export function validRules(rules: PageRule[]): PageRule[] {
  return rules.filter((r) => normaliseRuleValue(r) !== "" || (r.part === "query" && r.op === "is"));
}

/** True for events of the chosen page, or of every page of a group. */
function scopeExpr(scope: PageScope): string {
  if (scope.kind === "page") {
    if (!scope.url) throw new Error("No page selected");
    return `fp_page == ${dqlString(scope.url)}`;
  }
  const rules = validRules(scope.rules);
  if (rules.length === 0) throw new Error("This page group has no rule");
  return rules.length === 1 ? ruleExpr(rules[0]) : `(${rules.map(ruleExpr).join(" and ")})`;
}

/** Keeps the events of the chosen page, or of every page of a group. */
function scopeFilter(scope: PageScope): string {
  return `| filter ${scopeExpr(scope)}`;
}

/**
 * Events on Footprints' own panel are left out: older versions of the
 * extension could be recorded by the site's analytics.
 */
const NOT_OWN_UI = `| filter isNull(ui_element.xpath) or not(contains(toString(ui_element.xpath), "footprints-overlay-host"))`;

const CLICKS_ONLY = lines(`| filter characteristics.has_user_interaction == true and interaction.type == "click"`, NOT_OWN_UI);

function lines(...parts: string[]): string {
  return parts.filter(Boolean).join("\n");
}

// ── Queries ──────────────────────────────────────────────────────────────────

/**
 * Applications for the picker: those that received clicks in the last 7 days,
 * busiest first. Applications without clicks have nothing to show.
 */
export function applicationsQuery(): string {
  return lines(
    "fetch user.events, from:now()-7d",
    CLICKS_ONLY,
    `| fieldsAdd app = ${APP_EXPR}`,
    "| filter isNotNull(app)",
    "| summarize clicks = count(), by: {app}",
    "| sort clicks desc",
    "| limit 200",
  );
}

/**
 * Readable names for older environments, where `app` above is an entity id
 * (APPLICATION-…). This data object does not exist on newer environments;
 * callers treat a failure as "no names available".
 */
export function applicationNamesQuery(): string {
  return lines(
    "fetch dt.entity.application, from:now()-7d",
    "| fields id, entity.name",
    "| limit 500",
  );
}

/**
 * Pages of an application that received clicks, most visited first: every
 * real address (without query string), optionally only those containing
 * `search`, or only those matching a group's rules.
 */
export function pagesQuery(f: Filters, opts: { search?: string; scope?: PageScope; limit?: number } = {}): string {
  const search = opts.search?.trim().toLowerCase();
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    CLICKS_ONLY,
    deviceFilter(f.device),
    PAGE_FIELDS,
    "| filter isNotNull(fp_page)",
    search ? `| filter contains(lower(fp_page), ${dqlString(search)})` : "",
    opts.scope ? scopeFilter(opts.scope) : "",
    "| summarize clicks = count(), visits = countDistinct(dt.rum.session.id), by: {fp_page}",
    "| sort visits desc",
    `| limit ${opts.limit ?? PAGE_LIMIT}`,
  );
}

/** How many pages the page list loads; beyond that, searching asks Dynatrace. */
export const PAGE_LIMIT = 1000;

/** Visits to one page (or group): the denominator of every click rate. */
export function pageVisitsQuery(f: Filters, scope: PageScope): string {
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    deviceFilter(f.device),
    PAGE_FIELDS,
    scopeFilter(scope),
    "| summarize visits = countDistinct(dt.rum.session.id)",
  );
}

/**
 * Adds `pos_y`: the "y" of the event's first position.
 *
 * On a real environment `positions` is an array of JSON *strings*, e.g.
 * ["{\"x\":0,\"y\":1585,\"start_time\":520}"]: its first element is plain JSON,
 * read here first. Environments that store real records instead are covered
 * by reading the text form of the whole field.
 */
const POSITION_Y = lines(
  String.raw`| parse arrayFirst(positions), "LD '\"y\"' SPACE? ':' SPACE? '\"'? INT:pos_y_text"`,
  String.raw`| parse toString(positions), "LD '\"y\"' SPACE? ':' SPACE? '\"'? INT:pos_y_record"`,
  "| fieldsAdd pos_y = coalesce(pos_y_text, pos_y_record)",
);

/** Adds `pos_x` and `pos_y`: where on the page the event happened (page coordinates, px). */
const POSITION_XY = lines(
  POSITION_Y,
  String.raw`| parse arrayFirst(positions), "LD '\"x\"' SPACE? ':' SPACE? '\"'? INT:pos_x_text"`,
  String.raw`| parse toString(positions), "LD '\"x\"' SPACE? ':' SPACE? '\"'? INT:pos_x_record"`,
  "| fieldsAdd pos_x = coalesce(pos_x_text, pos_x_record)",
);

/** Width of one step of the scroll-depth distribution, in pixels. */
export const SCROLL_STEP = 50;

/**
 * How far down the page each visit got: the distribution of the deepest
 * point seen, in steps of SCROLL_STEP pixels.
 *
 * - A scroll of the page records its scroll position in `positions` (y, in
 *   pixels from the top of the page). The deepest point seen is that
 *   position plus the browser window height. Scrolls inside an element
 *   (a carousel, a menu) are left out: only `html`/`body` count.
 * - A click records where it happened on the page, which was on screen.
 * - Any other event means the visit saw at least the first screen.
 *
 * `positions` is an array on some events and a single record on others, and
 * its numbers can arrive as text. Direct field access returned nothing on a
 * real environment, so the value of "y" is read from the field's text form,
 * which works for every one of these shapes.
 */
export function scrollDepthQuery(f: Filters, scope: PageScope): string {
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    deviceFilter(f.device),
    PAGE_FIELDS,
    scopeFilter(scope),
    NOT_OWN_UI,
    POSITION_Y,
    "| fieldsAdd window_h = toDouble(browser.window.height), pos_y = toDouble(pos_y)",
    "| fieldsAdd page_scroll = interaction.type == \"scroll\" and (isNull(ui_element.tag_name) or ui_element.tag_name == \"html\" or ui_element.tag_name == \"body\")",
    // Each kind of evidence on its own field, so a missing value never hides another.
    "| fieldsAdd scroll_seen = if(page_scroll == true, pos_y + window_h), click_seen = if(interaction.type == \"click\", pos_y)",
    "| summarize screen = max(window_h), scrolled = max(scroll_seen), clicked = max(click_seen), by: {dt.rum.session.id}",
    // The first screen is always seen; scrolling or clicking further down extends it.
    "| fieldsAdd seen = arrayMax(arrayRemoveNulls(array(screen, scrolled, clicked)))",
    "| filter isNotNull(seen) and seen > 0",
    `| summarize visits = count(), by: {depth = bin(seen, ${SCROLL_STEP})}`,
    "| sort depth asc",
    "| limit 2000",
  );
}

/**
 * Clicks and visits per clicked element of a page: one row per element (its
 * full xpath).
 *
 * At most ELEMENT_LIMIT rows come back, the most visited first. Dynatrace
 * counts every element either way, so the limit only trims the answer
 * (the least visited elements, beyond it, are left out of zones and table).
 */
export const ELEMENT_LIMIT = 3000;

export function elementsQuery(f: Filters, scope: PageScope): string {
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    CLICKS_ONLY,
    deviceFilter(f.device),
    PAGE_FIELDS,
    scopeFilter(scope),
    "| fieldsAdd section = toString(ui_element.xpath)",
    "| summarize clicks = count(), visits = countDistinct(dt.rum.session.id), " +
      "name = takeAny(coalesce(ui_element.custom_name, ui_element.name, ui_element.detected_name)), " +
      "tag = takeAny(ui_element.tag_name), node = takeAny(arrayLast(ui_element.xpath)), by: {section}",
    "| sort visits desc",
    `| limit ${ELEMENT_LIMIT}`,
  );
}

// ── Click heatmap ────────────────────────────────────────────────────────────

/** Window heights are grouped in steps of this many pixels. */
export const HEIGHT_STEP = 16;

/**
 * Clicks per browser window size. The layout a visitor saw depends on the
 * window's width and, on pages with blocks sized to the screen (a hero as
 * tall as the window), on its height too.
 */
export function clickWidthsQuery(f: Filters, scope: PageScope): string {
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    CLICKS_ONLY,
    deviceFilter(f.device),
    PAGE_FIELDS,
    scopeFilter(scope),
    // Exact heights here, so the picture is taken at a window size visitors really use.
    "| summarize clicks = count(), by: {width = browser.window.width, height = browser.window.height}",
    "| sort clicks desc",
    "| limit 500",
  );
}

/**
 * Size of a heatmap cell, in page pixels. The glow drawn around each click is
 * wider than this, so smaller cells would not show; they would only multiply
 * the rows asked to Dynatrace.
 */
export const HEAT_CELL = 16;

/**
 * Most rows of click positions asked for, the busiest spots first. It is what
 * one query may return (MAX_RESULT_RECORDS in client.ts; a test keeps the two
 * in step): on a very busy page the rarest spots, beyond it, are left out.
 */
export const CLICK_CELL_LIMIT = 5000;

/** Window widths the page was not measured at are grouped in steps of this many pixels. */
export const UNMEASURED_STEP = 64;

/** A window width the snapshot was measured at, with its heights when it was measured at several. */
export interface MeasuredWidth {
  width: number;
  heights: number[];
}

/**
 * The window widths that count as each measured width: within 3% (or 16 px)
 * of it, and nearer to it than to the next measured width. The same rule as
 * `layoutBox` in snapshotMath.ts, which places the clicks.
 */
export function widthBands(measured: MeasuredWidth[]): { width: number; lo: number; hi: number }[] {
  const widths = Array.from(new Set(measured.map((m) => Math.round(m.width)).filter((w) => w > 0))).sort((a, b) => a - b);
  return widths.map((w, i) => {
    let lo = Math.min(w - 16, w / 1.03);
    let hi = Math.max(w + 16, w / 0.97);
    if (i > 0) lo = Math.max(lo, (widths[i - 1] + w) / 2);
    if (i < widths.length - 1) hi = Math.min(hi, (w + widths[i + 1]) / 2);
    return { width: w, lo: Math.ceil(lo), hi: Math.floor(hi) };
  });
}

/**
 * Where on the page clicks happened, per clicked element and window size, in
 * cells of HEAT_CELL pixels. Positions are page coordinates in the layout the
 * visitor saw; Footprints moves them onto the snapshot using where the element
 * is at that window size.
 *
 * Visitors use hundreds of slightly different window sizes; one row for each
 * would be far more rows than a query returns. So windows are grouped by what
 * the snapshot can tell apart:
 * - a width near one the page was measured at counts as that width
 *   (`measured` is true);
 * - any other width goes in a group of UNMEASURED_STEP pixels (`measured` is
 *   false): those clicks are placed within their element by estimate;
 * - the height is kept (in steps of HEIGHT_STEP) only for widths measured at
 *   several heights, where the layout depends on it.
 */
export function clickPositionsQuery(f: Filters, scope: PageScope, measured: MeasuredWidth[]): string {
  const bands = widthBands(measured);
  const layout = bands.reduceRight((rest, b) => `if(fp_w >= ${b.lo} and fp_w <= ${b.hi}, ${b.width}${rest ? `, else: ${rest}` : ""})`, "");
  const tall = bands.filter((b) => measured.some((m) => Math.round(m.width) === b.width && m.heights.length > 1));
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    CLICKS_ONLY,
    deviceFilter(f.device),
    PAGE_FIELDS,
    scopeFilter(scope),
    POSITION_XY,
    "| filter isNotNull(pos_x) and isNotNull(pos_y)",
    "| fieldsAdd fp_w = toDouble(browser.window.width)",
    layout ? `| fieldsAdd fp_layout = ${layout}` : "",
    layout
      ? `| fieldsAdd fp_width = coalesce(toDouble(fp_layout), bin(fp_w, ${UNMEASURED_STEP})), fp_measured = isNotNull(fp_layout)`
      : `| fieldsAdd fp_width = bin(fp_w, ${UNMEASURED_STEP}), fp_measured = false`,
    tall.length ? `| fieldsAdd fp_height = if(${tall.map((b) => `fp_layout == ${b.width}`).join(" or ")}, bin(toDouble(browser.window.height), ${HEIGHT_STEP}))` : "",
    `| summarize clicks = count(), by: {section = toString(ui_element.xpath), width = fp_width, measured = fp_measured, ${tall.length ? "height = fp_height, " : ""}x = bin(toDouble(pos_x), ${HEAT_CELL}), y = bin(toDouble(pos_y), ${HEAT_CELL})}`,
    "| sort clicks desc",
    `| limit ${CLICK_CELL_LIMIT}`,
  );
}

// ── Conversions ──────────────────────────────────────────────────────────────

/**
 * For each visit to the page (or group): when it first got there, when it
 * last reached the goal, and each element it clicked with the time of the
 * click. A visit converts when it reaches the goal after landing on the page
 * (or, for an element, after clicking it).
 */
function conversionBase(f: Filters, scope: PageScope, goal: PageScope): string {
  return lines(
    // user.events carry their time in start_time; timestamp is the generic fallback.
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    deviceFilter(f.device),
    PAGE_FIELDS,
    `| fieldsAdd fp_in = ${scopeExpr(scope)}, fp_goal = ${scopeExpr(goal)}`,
    "| filter fp_in == true or fp_goal == true",
    "| fieldsAdd fp_at = coalesce(start_time, timestamp)",
    "| fieldsAdd fp_click = if(fp_in == true and characteristics.has_user_interaction == true and interaction.type == \"click\" " +
      "and not(contains(toString(ui_element.xpath), \"footprints-overlay-host\")), toString(ui_element.xpath))",
    "| summarize goal_at = max(if(fp_goal == true, fp_at)), landed_at = min(if(fp_in == true, fp_at)), " +
      "clicked = arrayRemoveNulls(collectArray(if(isNotNull(fp_click), record(section = fp_click, at = fp_at)))), " +
      "by: {session = dt.rum.session.id}",
    "| filter isNotNull(landed_at)",
  );
}

/** Visits to the page, and how many of them reached the goal afterwards. */
export function pageConversionQuery(f: Filters, scope: PageScope, goal: PageScope): string {
  return lines(
    conversionBase(f, scope, goal),
    "| summarize visits = count(), converted = countIf(isNotNull(goal_at) and goal_at > landed_at)",
  );
}

/** Per clicked element: visits that clicked it, and how many reached the goal afterwards. */
export function elementConversionQuery(f: Filters, scope: PageScope, goal: PageScope): string {
  return lines(
    conversionBase(f, scope, goal),
    "| expand clicked",
    "| summarize first_click = min(clicked[at]), goal_at = takeAny(goal_at), by: {section = clicked[section], session}",
    "| summarize visits = count(), converted = countIf(isNotNull(goal_at) and goal_at > first_click), by: {section}",
    "| sort visits desc",
    "| limit 3000",
  );
}

// ── Friction: where the page lets visitors down ─────────────────────────────
//
// Three signs that something went wrong after a click, per clicked element.
// Each is a number of visits, to set against the visits that clicked the
// element (elementsQuery). They are derived here: Dynatrace records clicks,
// errors and response times, not "rage clicks" or "errors after a click".

/** A rage click: at least this many clicks on the same element… */
export const RAGE_CLICKS = 3;
/** …within this many milliseconds. */
export const RAGE_WINDOW_MS = 2000;

/**
 * Rage clicks: visits that clicked the same element RAGE_CLICKS times or more
 * within RAGE_WINDOW_MS — what people do when something does not react.
 *
 * Time is cut in windows of RAGE_WINDOW_MS, twice: once from the start of the
 * second, once shifted by half a window. Every click is counted in both, so
 * clicks that fall across the edge of one window are still together in the
 * other. `most` is the largest number of clicks seen in one window.
 */
export function rageClicksQuery(f: Filters, scope: PageScope): string {
  const half = RAGE_WINDOW_MS / 2;
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    CLICKS_ONLY,
    deviceFilter(f.device),
    PAGE_FIELDS,
    scopeFilter(scope),
    "| fieldsAdd fp_ms = unixMillisFromTimestamp(coalesce(start_time, timestamp)), section = toString(ui_element.xpath)",
    `| fieldsAdd fp_window = array(bin(fp_ms, ${RAGE_WINDOW_MS}), bin(fp_ms + ${half}, ${RAGE_WINDOW_MS}) - ${half})`,
    "| expand fp_window",
    "| summarize in_window = count(), by: {session = dt.rum.session.id, section, fp_window}",
    `| filter in_window >= ${RAGE_CLICKS}`,
    "| summarize most = max(in_window), by: {session, section}",
    "| summarize visits = count(), most = max(most), by: {section}",
    "| sort visits desc",
    `| limit ${ELEMENT_LIMIT}`,
  );
}

/** An error counts for a click when it starts within this many seconds after it. */
export const ERROR_WINDOW_SECONDS = 3;

/**
 * Errors after a click: visits where a JavaScript error or a failed request
 * started within ERROR_WINDOW_SECONDS after a click on the element, on the
 * same page. Violations of the site's content security policy are left out:
 * they are reported as errors but are not something a visitor runs into.
 *
 * Per visit, the clicks and the errors on the page are collected (as the
 * conversion queries do), then each click is set against each error.
 * `exceptions` and `requests` count those pairs by kind; `what` is one of the
 * error messages, as an example.
 */
export function errorsAfterClickQuery(f: Filters, scope: PageScope): string {
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    deviceFilterLenient(f.device),
    PAGE_FIELDS,
    scopeFilter(scope),
    "| fieldsAdd fp_at = coalesce(start_time, timestamp)",
    "| fieldsAdd fp_click = if(characteristics.has_user_interaction == true and interaction.type == \"click\" " +
      "and not(contains(toString(ui_element.xpath), \"footprints-overlay-host\")), toString(ui_element.xpath))",
    "| fieldsAdd fp_error = if(coalesce(characteristics.has_exception, false), \"exception\", else: if(coalesce(characteristics.has_failed_request, false), \"request\"))",
    "| filter isNotNull(fp_click) or isNotNull(fp_error)",
    "| summarize clicked = arrayRemoveNulls(collectArray(if(isNotNull(fp_click), record(section = fp_click, at = fp_at)))), " +
      "errors = arrayRemoveNulls(collectArray(if(isNotNull(fp_error), record(kind = fp_error, at = fp_at, what = coalesce(exception.message, error.name, url.path, url.full))))), " +
      "by: {session = dt.rum.session.id}",
    "| filter arraySize(clicked) > 0 and arraySize(errors) > 0",
    "| expand clicked",
    "| expand errors",
    `| filter errors[at] >= clicked[at] and errors[at] <= clicked[at] + ${ERROR_WINDOW_SECONDS}s`,
    "| summarize visits = countDistinct(session), exceptions = countIf(errors[kind] == \"exception\"), requests = countIf(errors[kind] == \"request\"), " +
      "what = takeAny(errors[what]), by: {section = clicked[section]}",
    "| sort visits desc",
    `| limit ${ELEMENT_LIMIT}`,
  );
}

/** A response slower than this (milliseconds) "needs improvement" by the Core Web Vitals. */
export const SLOW_RESPONSE_MS = 200;

/**
 * Slow responses: how long the page took to react to an interaction with the
 * element (Interaction to Next Paint). For each page view Dynatrace keeps the
 * slowest interaction, with the element it was on (`inp.ui_element.xpath`)
 * and how long it took (`inp.duration`, in milliseconds).
 *
 * Per element: the visits where it was that slowest interaction (`visits`),
 * how many of them took more than SLOW_RESPONSE_MS (`slow`), and the time
 * three visits in four stay under (`p75`). The same value can be reported
 * more than once for a page view, so the slowest per visit is taken first.
 */
export function slowResponsesQuery(f: Filters, scope: PageScope): string {
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    deviceFilterLenient(f.device),
    "| filter isNotNull(inp.ui_element.xpath) and isNotNull(inp.duration)",
    PAGE_FIELDS,
    scopeFilter(scope),
    "| summarize ms = max(toDouble(inp.duration)), by: {session = dt.rum.session.id, section = toString(inp.ui_element.xpath)}",
    `| summarize visits = count(), slow = countIf(ms > ${SLOW_RESPONSE_MS}), p75 = percentile(ms, 75), by: {section}`,
    "| sort slow desc",
    `| limit ${ELEMENT_LIMIT}`,
  );
}

// ── One zone ─────────────────────────────────────────────────────────────────

/** Most recorded elements a zone question carries; beyond that the numbers are estimated. */
export const ZONE_MAX_ELEMENTS = 400;

/**
 * Visits that clicked anywhere in a zone (any of the recorded elements in
 * `sections`, as Dynatrace prints them), and — with a goal — how many of them
 * reached it after their first click there.
 */
export function zoneQuery(f: Filters, scope: PageScope, goal: PageScope | null, sections: string[]): string {
  const list = `array(${sections.map(dqlString).join(", ")})`;
  if (!goal) {
    return lines(
      `fetch user.events, ${fromClause(f.timeframe)}`,
      appFilter(f.appId),
      CLICKS_ONLY,
      deviceFilter(f.device),
      PAGE_FIELDS,
      scopeFilter(scope),
      `| filter in(toString(ui_element.xpath), ${list})`,
      "| summarize visits = countDistinct(dt.rum.session.id)",
    );
  }
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    deviceFilter(f.device),
    PAGE_FIELDS,
    `| fieldsAdd fp_in = ${scopeExpr(scope)}, fp_goal = ${scopeExpr(goal)}`,
    "| filter fp_in == true or fp_goal == true",
    "| fieldsAdd fp_at = coalesce(start_time, timestamp)",
    `| fieldsAdd fp_click_at = if(fp_in == true and interaction.type == "click" and in(toString(ui_element.xpath), ${list}), fp_at)`,
    "| summarize goal_at = max(if(fp_goal == true, fp_at)), first_click = min(fp_click_at), by: {session = dt.rum.session.id}",
    "| filter isNotNull(first_click)",
    "| summarize visits = count(), converted = countIf(isNotNull(goal_at) and goal_at > first_click)",
  );
}

// ── Several blocks at once ───────────────────────────────────────────────────

/** Most blocks one question counts; the table asks for the most clicked ones first. */
export const BLOCKS_MAX = 60;
/** Most recorded elements, all blocks together, one question carries. */
export const BLOCKS_SECTIONS_MAX = 600;

/**
 * Like zoneQuery, for several blocks in one pass over the data (the table's
 * cards and lists): for each block, the visits that clicked anywhere in it
 * (`v0`, `v1`, …) and, with a goal, how many of them reached it after their
 * first click there (`c0`, `c1`, …). A visit that clicked two parts of one
 * card counts once for that card.
 *
 * Blocks nest (a card is inside its list), so the recorded elements are first
 * grouped by the blocks they belong to: each element is written once, and a
 * block is the union of its groups.
 */
export function blocksQuery(f: Filters, scope: PageScope, goal: PageScope | null, blocks: string[][]): string {
  const memberOf = new Map<string, number[]>();
  blocks.forEach((b, i) => new Set(b).forEach((s) => memberOf.set(s, [...(memberOf.get(s) ?? []), i])));
  const groups = new Map<string, string[]>();
  for (const [s, of] of memberOf) groups.set(of.join(","), [...(groups.get(of.join(",")) ?? []), s]);
  const sections = Array.from(groups.values());
  const owners = Array.from(groups.keys()).map((k) => k.split(",").map(Number));
  const groupsOf = blocks.map((_, i) => owners.flatMap((of, g) => (of.includes(i) ? [g] : [])));
  const list = (s: string[]) => `array(${s.map(dqlString).join(", ")})`;
  const all = list(Array.from(memberOf.keys()));
  const any = (i: number, test: (g: number) => string) => (groupsOf[i].length ? groupsOf[i].map(test).join(" or ") : "false");
  if (!goal) {
    return lines(
      `fetch user.events, ${fromClause(f.timeframe)}`,
      appFilter(f.appId),
      CLICKS_ONLY,
      deviceFilter(f.device),
      PAGE_FIELDS,
      scopeFilter(scope),
      "| fieldsAdd fp_s = toString(ui_element.xpath)",
      `| filter in(fp_s, ${all})`,
      `| summarize ${sections.map((s, g) => `g${g} = countIf(in(fp_s, ${list(s)}))`).join(", ")}, by: {session = dt.rum.session.id}`,
      `| summarize ${blocks.map((_, i) => `v${i} = countIf(${any(i, (g) => `g${g} > 0`)})`).join(", ")}`,
    );
  }
  // The goal reached after the first click in a block: after the first click in any of its groups.
  return lines(
    `fetch user.events, ${fromClause(f.timeframe)}`,
    appFilter(f.appId),
    deviceFilter(f.device),
    PAGE_FIELDS,
    `| fieldsAdd fp_in = ${scopeExpr(scope)}, fp_goal = ${scopeExpr(goal)}`,
    "| filter fp_in == true or fp_goal == true",
    "| fieldsAdd fp_at = coalesce(start_time, timestamp)",
    `| fieldsAdd fp_s = if(fp_in == true and interaction.type == "click", toString(ui_element.xpath))`,
    `| filter fp_goal == true or in(fp_s, ${all})`,
    `| summarize goal_at = max(if(fp_goal == true, fp_at)), ${sections.map((s, g) => `g${g} = min(if(in(fp_s, ${list(s)}), fp_at))`).join(", ")}, by: {session = dt.rum.session.id}`,
    `| summarize ${blocks
      .map((_, i) => `v${i} = countIf(${any(i, (g) => `isNotNull(g${g})`)}), c${i} = countIf(isNotNull(goal_at) and (${any(i, (g) => `goal_at > g${g}`)}))`)
      .join(", ")}`,
  );
}
