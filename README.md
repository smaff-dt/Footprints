# Footprints

**See which parts of a page your visitors see, click and ignore.**

Footprints is a Dynatrace app for business, marketing and CX teams. It shows a
picture of a page with its areas colored by what visitors do there — how many
scroll far enough to see each area, how many click it — for any period and
device. Nothing has to be configured, and nobody needs to write or read a
query.

It reads the user interactions captured by Dynatrace Real User Monitoring
(RUM) on Grail. It has two parts:

- the **app** (`ui/`), which runs on Dynatrace, reads the data with the user's
  own login and is where the analysis happens;
- the **browser extension** (`extension/`), which opens the page and takes the
  snapshot: a picture of it and a map of its blocks. It never needs Dynatrace
  credentials, and opens only the sites you allowed.

> **Community asset.** Footprints was built in the field. It is not an
> official Dynatrace product and is not covered by Dynatrace support. Try it
> on a demo or test environment first, and tell us what to improve.

## Get started (about 10 minutes)

You need a Dynatrace SaaS environment with the **new RUM web data** (user
interactions captured), Node.js (24 is the version `dt-app` supports), and
Chrome or Edge. Installing the app needs the right to install apps
(`app-engine:apps:install`, e.g. an admin); using it needs only the right to
run apps.

1. **Check the data.** In a Notebook on the environment, run:
   ```
   fetch user.events, from:now()-7d
   | filter interaction.type == "click"
   | summarize clicks = count(), by: {frontend.name}
   | sort clicks desc
   ```
   A list of frontends with clicks means Footprints has something to show.
   "No records": turn on the new RUM (with user interactions) for a frontend
   first.
2. **Run or install the app.** In a terminal, in this folder:
   ```bash
   npm install   # once, in this folder (about a minute); without it: "dt-app: command not found"
   # try it, running from your computer:
   npm start -- --environment-url https://<your-environment>.apps.dynatrace.com
   # or install it for everyone on the environment:
   npm run deploy -- --environment-url https://<your-environment>.apps.dynatrace.com
   ```
   The first time, a browser opens to sign in to Dynatrace. Before installing
   an updated version, raise `version` in `app.config.json`.
3. **Install the extension** (it takes the pictures of the pages): unzip
   `footprints-extension-<version>.zip`, open `chrome://extensions`, turn on
   **Developer mode**, click **Load unpacked** and choose the unzipped folder
   (details in [Install the extension](#install-the-extension-chrome-or-edge)).
   Keep **one** Footprints extension on: with two copies on, both answer the
   app and snapshots take minutes instead of seconds. The first snapshot of a
   site opens a small Footprints window asking to allow that site.
4. **First analysis.** In Footprints: **New snapshot** → the application →
   a page (the most visited come first) → take it automatically. When the
   picture is saved, the analysis opens: **Zones**, **Click heatmap**,
   **Scroll heatmap**, **Table**; set the **Period** and the device.
5. **Share it.** **⋮ → Share…**: with everyone on the environment, or with
   chosen people. They open it read-only.

**What it costs.** Each analysis runs Grail queries on the RUM data, and
queries from custom apps count as DEM query consumption, by the data scanned.
A 7-day analysis of a busy site scans tens of GiB (about 90 GiB for the
Astroshop demo site); the last 24 hours scan about a seventh of that. Prefer
short periods on busy sites, and open the Table and conversion goals only when
needed: they add queries.

## How it works

Footprints has two screens:

1. **Snapshots** — the snapshots you saved, as cards with a small picture of
   the page, its device, date and number of zones, grouped by application:
   the latest snapshot of each page comes first, older ones are behind
   **Show N older snapshots**. Search by page or application, filter by
   application or device. **New snapshot** opens a side panel: choose the
   application and the page (or a page group), then how to take it. The list
   of pages is loaded only when you open the page picker.
2. **Analysis** — opens when a snapshot is saved or picked from the list. The
   title row holds the page, one line of context (application, device, date,
   visits, conversion to the goal), the **Period** (Dynatrace's own
   timeframe selector: the last 24 hours, 7, 14 or 30 days, exact dates and
   times, and arrows to move back or forward by one period) and
   **Conversion goal** filters and a **⋮** menu (Share…, Delete snapshot). Below, one
   toolbar: the view (Zones, Click heatmap, Scroll heatmap, Table), the
   metric and its colors, **Suggest zones**, **Scroll lines** and the size of
   the page (**Fit**, **75%**, **50%**). The page sits on a grey ground with a
   side panel next to it that never moves the picture: zone details and the
   zones that are on, or what the heatmap shows. The numbers come from visits
   on the snapshot's kind of device.

The list of snapshots downloads no snapshot: each one has a second, tiny
document (`footprints-thumbnail`, the top of the page as a JPEG of about
10–30 KB, its name holding the zone count), made when the snapshot is saved —
or, for snapshots saved before thumbnails existed, the first time it is
opened. Thumbnails are downloaded only for the cards on screen, four at a
time, once per session.

### Taking a snapshot

| Option | How |
|---|---|
| **Desktop** | Automatic. The extension loads the page in a background tab in the window size (width and height) most desktop visitors use, pictures it screen by screen at that window size (so the picture matches the measured map exactly; bars stuck to the bottom, such as cookie banners, are hidden), and measures where every clicked element is at the other common widths (up to 5, covering about 90% of clicks), each at the height its visitors use. Pages with blocks sized to the screen (a hero as tall as the window) move with the window height, so while there is room (8 window sizes in all) the busiest widths are also measured in a short and a tall window (10th and 90th percentile of their visitors' heights). |
| **Mobile** | The same, with the page loaded as a phone shows it (phone width and browser identity), using mobile visits only. |
| **By hand** | Manual. The live page opens with a small Footprints panel; resize the window, accept cookies, open menus, then click **Save snapshot to Footprints**. |

While an automatic snapshot is taken (a few seconds), Chrome shows a bar
saying Footprints is debugging the browser: the extension uses Chrome's
debugging interface to load the page at a given width without touching your
window. Before the picture, every picture of the page is asked for and the
extension waits until they are loaded and ready to draw (a hidden tab
otherwise leaves pictures blank). Some sites fetch a picture with a script
and show it later as a background, sometimes seconds later (the
OpenTelemetry demo does): the extension waits until no box is still empty
and nothing new arrives, at most 20 seconds. The background tab closes by itself. It is shown at 100% zoom even
if you zoomed the site in Chrome (your own zoom is left as it is).

**By hand** opens the live page with a small Footprints panel: get the
page ready as visitors see it (close the cookie banner, open a menu, resize
the window), then click **Save snapshot to Footprints**. The live page only
prepares the snapshot; zones, heatmaps and numbers are in the app.

The first time Footprints opens a website — automatically or by hand — the
extension shows a small window: **Allow Footprints to open `<site>`?** Answer
once per site; the app waits for the answer. The sites you allowed are listed
in the extension's own window (its icon in the browser toolbar), where each
can be removed. Without your answer the extension opens nothing: a page that
only pretends to be Footprints cannot make it open or picture a site.

A snapshot stores the picture and a map of the page (where every visible
block is — texts, pictures, links and the boxes around them — and which
contains which), not the numbers: those are recomputed for whatever
period and device you choose. A snapshot taken today stays useful until the
page changes.

Snapshots are Dynatrace documents, private to you by default. The zones you
turn on and their names are saved in the snapshot. A snapshot shows one kind of page — desktop,
tablet or mobile, from the window width when it was taken — and its numbers
always come from visits on that kind of device.

### Choosing pages

The page picker lists every page with clicks in the period — each real
address without its query string, so every product page is its own entry —
most visited first. Scroll the list, or type to filter it; when there are more
than 1,000 pages, typing searches all of them in Dynatrace.

To analyse several pages together, create a **page group** with dropdowns:
choose the part of the address (path, query parameters, host or full
address), a rule (contains, is exactly, starts with, ends with, does not
contain) and type the text. Rules can be combined; a page belongs to the group
when it matches all of them. Examples: *Path is exactly `/`* for the home
page, *Path contains `/product/`* for every product page, *Query parameters
contain `utm_source=newsletter`* for visits from the newsletter. A preview
shows which pages match before saving. Groups are saved privately in
Dynatrace and follow you across browsers. The text is used as typed: *contains
`/product/`* does not match `/products-list`. Only *is exactly* and *ends
with* on the path ignore a slash at the end, so `/cart` and `/cart/` are the
same page.

### Views on the page map

| View | What it shows |
|---|---|
| **Zones** | The page opens with no zone. Point at it: the block under the pointer is outlined — any block of the page, clicked or not. Click it to turn it into a zone: it stays on and shows the metric chosen in **Show**, colored by rank among the zones on: red for the highest, blue for the lowest, the others evenly in between in order (values within 10% of each other share a color; zones with nothing, 0%, are grey); a click anywhere in a zone that is on turns it off. Pointing at a zone shows an **i**, which shows its details in the side panel. Zones never overlap: turning on a zone inside, around or across another turns the other one off. The details list the blocks around it, from the smallest to the largest (wrappers exactly as big as the block they hold are skipped), to pick the right one; pointing at a level outlines it first. **Suggest zones** replaces the zones that are on with the 3 zones with the highest click rate, and switches the metric to click rate, whatever metric was on. The side panel ranks the zones that are on, to rename or turn off |
| **Click heatmap** | Where visitors click, from the click positions recorded by Dynatrace (page coordinates). A position belongs to the layout the visitor saw, which depends on the window width and, on pages with blocks sized to the screen, its height; each click is moved onto the same element of the snapshot, at the same spot within it (30% from its left, 60% from its top…), using where the element was at the visitor's width and height (in proportion between two measured heights). Dynatrace counts the clicks in cells of 16 px, grouped by the snapshot's measured window widths (a visitor's window within about 3% of one counts as that width), and returns the 5,000 busiest cells. When the page was not measured at that width, or the click falls well outside where its element was (the page was different for that visitor), its spot is estimated from how the element's clicks are spread instead of being pinned to an edge. How many clicks were placed exactly, and how many of the page's clicks are on elements of the snapshot, are kept out of sight (`data-placement` and `data-coverage` attributes, for checks); users are not told about them, as clicks on cookie banners, menus and pop-ups would make every page look wrong |
| **Scroll heatmap** | The page colored by the share of visits that get down to each height (red: everyone, blue: few); point anywhere to read the share |
| **Share** | ⋯ → Share…: with everyone on the environment, or with chosen people (found by name or email). They open the snapshot with its numbers and can try zones; only the owner's changes are saved |
| **Table** | The clicked elements, grouped by block: what is inside a card under the card, cards under their list (▸ opens a row, **Open all** opens them all). Sortable by clicks, click share, visits, click rate, exposure, conversion, rage clicks, errors after click or slow response; **Show** turns a row into a zone on the picture |

Heatmaps are read through their colors: nothing to select on them.

### Conversions

Choose a **Conversion goal** in the filters — a page or a page group, for
example a group *Path contains `/checkout/`*. A visit converts when it
reaches the goal **after** landing on the page (page average) or **after
clicking** in a zone. Each zone then shows the share of visits that clicked
in it and went on to reach the goal, next to the page average.

### Metrics

| Metric | Meaning |
|---|---|
| **Click rate** | Of the visits that saw the zone, the share that clicked in it (the default) |
| **Click share** | Of all the clicks on the page, the share that happens in the zone |
| **Clicks** | How many clicks happened in the zone, as a number |
| **Exposure** | The share of visits that saw the zone: they scrolled far enough, or clicked in it |
| **Conversion** | Of the visits that clicked in the zone, the share that then reached the conversion goal |
| **Rage clicks** | Of the visits that clicked in the zone, the share that clicked the same element 3 times or more within 2 seconds |
| **Errors after click** | Of the visits that clicked in the zone, the share where a JavaScript error or a failed request followed within 3 seconds |
| **Slow response** | Of all the visits of the page, the share whose slowest moment was in the zone and took more than 0.2 seconds (the page reacting to a click, or to a key typed in a field). Dynatrace keeps one interaction per page view, the slowest, so zones add up to at most 100% |

The visits that clicked in a zone are counted by Dynatrace when the zone is
turned on (one small query per zone), so a visit that clicks several elements
of a zone counts once. Until the answer arrives, or for zones holding more
than 400 different clicked elements, the details show an estimate (≈). The
**i** next to the metric explains it. Dashed lines mark where 75%, 50% and 25%
of visits stop scrolling.

### Friction: rage clicks, errors after a click, slow responses

The last three metrics show where the page gets in the visitors' way. They
answer "where do visitors struggle?" for a CX team and "what should we fix
first?" for the team that runs the site. Choose one as the metric to color
the zones that are on by it; a zone's details show the three of them next to
the page average, with an example of the error.

They are three more questions to Dynatrace, asked only when needed: when one
of them is chosen as the metric, when the Table is opened, or with **Look for
rage clicks, errors and slow responses** in a zone's details. Each has its own
message while it loads, when it finds nothing and when it fails, so one
failing does not hide the others.

- **Rage clicks.** Dynatrace has no field for them: Footprints counts, for
  each visit and element, the clicks falling in the same 2 seconds (two sets
  of 2-second windows, one shifted by a second, so a burst across a boundary
  is still caught) and keeps the visits with 3 or more. Controls made to be
  clicked again and again — a carousel arrow, a quantity button — show up too.
- **Errors after click.** JavaScript exceptions and failed requests that start
  within 3 seconds after a click, in the same visit and on the same page.
  Blocked content (CSP violations) is left out. An error that happens all the
  time on a page lands on whatever was clicked just before: compare with the
  page average.
- **Slow response.** Interaction to Next Paint, the time the page takes to
  react to a click. Dynatrace records, for each page view, its slowest
  interaction and the element it was on; Footprints counts the visits where
  that was over 0.2 seconds (the web's "good" limit) and shows the time 75% of
  visits stay under. As only the slowest interaction is kept, the real share
  can be higher, and an element shows "–" when nothing was recorded for it.

A zone's share adds up its elements, so a visit with trouble on two elements
of one zone counts twice. Errors and response times are read on every device
when Dynatrace did not record the window width of those events.

### How exposure is measured

For every visit to the page, Footprints takes the deepest point seen: the
page's scroll position plus the browser window height, for each scroll of the
page itself (scrolls inside a carousel or a menu are left out); the position
of each click; at least the first screen for any visit. An area counts as seen
when half of it — or its first 300 px, if it is taller — came into view.

Page lengths differ a lot between desktop and mobile, so choose one device for
exact numbers. Only vertical scrolling is measured: slides hidden inside a
horizontal carousel count as seen when the carousel is.

### Keeping the website's analytics clean

The website's own RUM records every click on its pages. On the live page the
Footprints panel runs inside an extension frame, so clicks on it are not
visible to the website and are not recorded. Drawings on the page never
receive clicks. Your visit itself (the page view and scrolling) is recorded
like any other visit.

## Install the extension (Chrome or Edge)

Without the repository: download `footprints-extension-<version>.zip` (made
with `npm run package:extension`) and unzip it into a folder you keep (Chrome
reads the extension from there; if the folder is deleted, the extension
stops). With the repository, the folder is `extension`.

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped folder (or the `extension`
   folder of this repository).
4. Optional: pin Footprints to the toolbar (puzzle icon → pin).

After updating the repository, click the reload icon on the Footprints card,
then reload the Footprints tab. The first snapshot on each website asks you to
allow that site (see *Taking a snapshot*).

## Roadmap

| Step | What it adds |
|---|---|
| ✅ | Snapshots saved in Dynatrace, automatic (desktop, mobile) or by hand; gallery with thumbnails |
| ✅ | Zones on the page map with click rate, click share, exposure; Suggest zones; renaming |
| ✅ | Click heatmap, scroll heatmap, table |
| ✅ | Conversion ("of the visits that clicked here, how many booked?") |
| ✅ | Friction on zones: rage clicks, errors after a click, slow responses |
| ✅ | Automatic tests at every push; the extension opens only sites the user allowed |
| ✅ | Any period: exact dates, moving back by one period |
| next | Comparison with a previous period (before and after a release); what changed most |
| next | Clicks that are not on the snapshot (menus, pop-ups) and content that changes in one position |
| ✅ | Sharing snapshots with everyone on the environment or with chosen people |
| next | Sensitive content hidden in shared snapshots |
| later | Less waiting and lower query cost (results kept between visits); the extension from the browser's store, with access only to the sites allowed |

## Look and feel

The app is built with Strato, the Dynatrace design system (components,
icons, colors and type from `@dynatrace/strato-*`), so it looks like the
other Dynatrace apps and follows the platform's light or dark theme. Only the
picture of the page — zones, heatmaps, scroll lines — is drawn by Footprints,
with its own warm colors for zones and a cold-to-hot scale for heatmaps.

## Data requirements

- A Dynatrace environment on the latest platform (Grail, AppEngine).
- The new RUM experience for web, with **user interaction capture turned on**
  for the applications you want to analyse.
- Fields used: `characteristics.has_user_interaction`, `interaction.type`,
  `ui_element.xpath`, `ui_element.name`, `ui_element.tag_name`, `positions`,
  `view.url.full`, `page.url.full`, `browser.window.width`,
  `browser.window.height`, `frontend.name` (or `dt.rum.application.entity` on
  older environments), `dt.rum.session.id`. Several are marked *experimental*
  in the Semantic Dictionary and may change.
- For the friction metrics: `start_time`, `characteristics.has_exception`,
  `characteristics.has_failed_request`, `exception.message`, `error.name`,
  `url.path`, `url.full`, `inp.ui_element.xpath`, `inp.duration`. A metric
  whose fields are missing on an environment says so in the app; the others
  keep working.

## Permissions

| Scope | Why |
|---|---|
| `storage:user.events:read` | Clicks, scrolls and page views |
| `storage:buckets:read` | Required with the table permission to read Grail |
| `storage:entities:read` | Application names on older environments |
| `document:documents:read` | Read your page snapshots |
| `document:documents:write` | Save page snapshots, area names and page groups |
| `document:documents:delete` | Delete a snapshot and its thumbnail |
| `document:direct-shares:read`, `:write`, `:delete` | Share a snapshot with chosen people, see with whom, stop sharing |
| `iam:users:read` | Find the person to share with, by name or email |

The browser extension asks for: access to web pages (to read and picture the
page you analyse), `scripting`, `storage`, and `debugger` (automatic
snapshots at a chosen width, in a background tab). The browser grants access
to every website when the extension is installed; the extension itself opens
and pictures only the sites you allowed, one by one. Asking the browser for
each site instead is planned with the store version.

## Develop and deploy

Requires Node.js; version 24 is the one officially supported by `dt-app`.

```bash
npm install
# your environment: add -- --environment-url https://<your-environment>.apps.dynatrace.com
# to start and deploy, or set "environmentUrl" in app.config.json
npm start          # local development, opens the app against your environment
npm run typecheck  # TypeScript checks
npm run deploy     # build and install the app on the environment
npm run package:extension   # footprints-extension-<version>.zip, to hand out
npm run export     # footprints-<version>.zip: the code to share, without working notes
```

The first `start` or `deploy` opens a browser to sign in to Dynatrace.

## Project layout

```
extension/
  manifest.json           Chrome extension (Manifest V3)
  bridge.js               runs in the app's frame; relays requests and snapshots
  background.js           asks before opening a site, opens pages, takes pictures, delivers snapshots (kept if the app is closed)
  overlay.js              on the website: finds the clicked elements, maps the page, captures snapshots
  panel.html/js           the panel on the live page, isolated from the website
  confirm.html/js         the small window "Allow Footprints to open <site>?"
  popup.html/js           the sites allowed (with Remove) and the "Show copied data on this tab" fallback
ui/
  App.tsx                 the two screens, page groups, receives snapshots from the extension
  screens/SnapshotsScreen  new snapshot (application, page, capture options) and the list of saved snapshots
  screens/AnalysisScreen   one snapshot: period, goal, page map or list, rename, delete
  components/SnapshotView   the page map: metric dropdown, colored areas, any element selectable, sidebar
  components/PagePicker   searchable page list and the page group editor (also used for the goal)
  components/Heatmaps     click and scroll heatmap layers
  lib/pages.ts            pages and page groups (rules, storage)
  components/ShowOnPage   the "Show on the page" button and its fallback
  lib/snapshots.ts        snapshots as Dynatrace documents
  lib/snapshotMath.ts     matching recorded clicks to the map; metrics; exposure; friction
  lib/extension.ts        messages between the app and the extension
  dql/queries.ts          every DQL query, built from the filter choices
  hooks/data.ts           query rows → applications, pages, elements, scroll depth, friction
```

## Known limitations

- Clicks are matched to the snapshot by the element's position in the page
  structure. If the content in a position changes (a banner with a new
  campaign, products in another order), the clicks are still counted
  together. So blocks in a list of three or more alike cards (at least
  80 × 80 px: products, slides, results) are named by position — "Bestsellers
  · position 3", "Bestsellers · position 3 · button" — and the zone's details
  say what the snapshot shows there. Lines of text (menus, footer links) and
  anything outside such a list keep their own name. Attribution by content is
  a next step.
- Elements not on screen when the snapshot is taken (closed menus, pop-ups)
  are not on the map: their clicks, and their rage clicks, errors and slow
  responses, are not shown. Take a snapshot **By hand** with the menu open to
  see them.
- The friction metrics are new and their queries were written from the
  documentation: check them on your environment (see *Tests*). Synthetic
  traffic rarely rage-clicks, so a test environment can show none.
- Pages longer than 16,000 pixels are cut at that height.
- Automatic snapshots do not accept cookie banners or open menus: use
  **By hand** for that. Pages behind a login work if your browser is
  logged in.
- Opening a page (automatically or by hand) counts as a visit in the site's
  own analytics.
- "Visits" are RUM sessions.
- Pages are opened at an address seen in the data: pages that need a login or
  the company network open only if your browser can reach them.

## Tests

Every push to GitHub runs all of them (the **Actions** tab; a green tick next
to a commit means they passed).

```bash
npm run typecheck      # TypeScript checks
npm test               # the logic and every DQL query (no Dynatrace, no browser; a second)
npm run test:browser   # the extension and the app in a real Chromium (about two minutes)
npm run test:all       # the three above
```

- **`npm test`** (`tests/unit/`): matching recorded xpaths to the page map,
  exposure from scroll depth, zone metrics, suggested zones, placing clicks,
  the window sizes of an automatic snapshot, reading Dynatrace rows, and a
  check that the extension and the app read xpaths alike. The text of every
  query is kept in `tests/unit/__snapshots__`: it was checked by hand on a
  real environment, so a change there is deliberate — test it on the
  environment, then save the new text with `npm test -- -u`.
- **`npm run test:browser`** (`tests/run_browser.py`): the real extension on
  small test pages — snapshots by hand and automatic (desktop, mobile, other
  widths and heights, lazy pictures, sticky header, cookie bar), the page map
  with known data, the question "allow this site?" (allowed, refused, a
  page pretending to be Footprints), and the whole app with a stand-in for
  Dynatrace. Needs
  once: `pip install -r tests/requirements.txt` and
  `python3 -m playwright install chromium`. One test only:
  `python3 tests/run_browser.py auto` (any part of its name).

Not covered by automatic tests: the queries against real data, and the
extension on real websites. For real data with a known answer, the
[demo shop](https://github.com/smaff-dt/footprints-demo-shop) sends simulated
visitors to a test environment and logs everything they do. Those are checked by hand on a Dynatrace
environment.

The automatic snapshot can also be tried in a real browser window with the
site zoomed to 90% (the picture must still match the map):

```bash
ZOOM=0.9 HEADED=1 xvfb-run -a -s "-screen 0 1400x900x24" python3 tests/overlay/auto_test.py
```
