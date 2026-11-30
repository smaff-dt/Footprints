/**
 * Footprints – bridge between the Footprints Dynatrace app and the extension.
 *
 * Runs inside the Dynatrace app's frame. The app talks to it with
 * window.postMessage; the bridge forwards requests to the extension's
 * background worker, and delivers snapshots from the extension to the app.
 * The extension never needs Dynatrace credentials: the app reads and saves
 * data with the user's own login.
 *
 * The first time a site is asked for, the background worker asks the user in
 * a small window; the bridge waits for the answer (it is in a page, so it
 * can wait longer than the worker) and then asks again.
 */
(() => {
  const VERSION = chrome.runtime.getManifest().version;
  const SNAPSHOT_TIMEOUT = 120000;
  const APPROVAL_TIMEOUT = 180000;

  function reply(message) {
    window.postMessage({ source: "footprints-extension", version: VERSION, ...message }, "*");
  }

  function background(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(response || { ok: false, error: "No answer from the extension." });
        });
      } catch (err) {
        // After the extension is updated or reloaded, bridges in tabs that were
        // already open are cut off from it until the tab is reloaded. Any other
        // error is passed on as it is.
        const text = String((err && err.message) || err);
        resolve({
          ok: false,
          error: /context invalidated/i.test(text)
            ? "The Footprints extension was updated. Reload this page (Cmd/Ctrl + R) and try again."
            : `The Footprints extension could not take the request: ${text}`,
        });
      }
    });
  }

  /** The user's answer to "may Footprints open this site?": "allowed", "denied" or "timeout". */
  function waitForApproval(id) {
    const key = `approval:${id}`;
    return new Promise((resolve) => {
      let done = false;
      let timer = 0;
      const onChange = (changes, area) => {
        if (area === "local" && changes[key] && changes[key].newValue) finish(changes[key].newValue);
      };
      function finish(answer) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          chrome.storage.onChanged.removeListener(onChange);
          chrome.storage.local.remove(key);
        } catch {
          // Extension context gone.
        }
        resolve(answer);
      }
      timer = setTimeout(() => finish("timeout"), APPROVAL_TIMEOUT);
      try {
        chrome.storage.onChanged.addListener(onChange);
        chrome.storage.local.get(key, (stored) => stored && stored[key] && finish(stored[key]));
      } catch {
        finish("timeout");
      }
    });
  }

  /** Sends a request to open a site; when the user must allow the site first, waits for the answer and sends it again. */
  async function openSite(message, requestId, automatic) {
    let res = await background(message);
    if (!res.ok && res.approval) {
      const waiting = `Waiting for your permission to open ${res.site}: answer in the small Footprints window that opened…`;
      reply({ type: "approval", requestId, site: res.site, text: waiting });
      if (automatic) reply({ type: "auto-progress", text: waiting, pct: 1 }); // apps that do not know "approval" yet
      const answer = await waitForApproval(res.approval);
      if (answer !== "allowed") {
        return { ok: false, error: answer === "denied" ? `Footprints was not allowed to open ${res.site}.` : `Nobody answered whether Footprints may open ${res.site}. Try again.` };
      }
      res = await background(message);
    }
    return res;
  }

  // Snapshots waiting for the app to confirm they are saved: deliveryId -> callback
  const waiting = new Map();

  /** Hands a snapshot to the app and waits until the app has saved it. */
  function handToApp(snapshot, deliveryId) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(deliveryId);
        resolve({ ok: false, error: "Footprints did not answer." });
      }, SNAPSHOT_TIMEOUT);
      waiting.set(deliveryId, (result) => {
        clearTimeout(timer);
        waiting.delete(deliveryId);
        resolve(result);
      });
      reply({ type: "snapshot", deliveryId, snapshot });
    });
  }

  let pendingChecked = false;
  async function deliverPending() {
    if (pendingChecked) return;
    pendingChecked = true;
    const res = await background({ type: "footprints:pending" });
    for (const entry of (res && res.pending) || []) {
      const result = await handToApp(entry.snapshot, entry.deliveryId);
      if (result.ok) await background({ type: "footprints:pending-done", deliveryId: entry.deliveryId });
    }
  }

  window.addEventListener("message", async (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "footprints-app") return;

    if (data.type === "ping") {
      reply({ type: "pong" });
      deliverPending();
      return;
    }

    if (data.type === "show") {
      const res = await openSite({ type: "footprints:open", payload: data.payload }, data.requestId, false);
      reply({ type: "shown", requestId: data.requestId, ok: !!res.ok, error: res.ok ? null : res.error || null });
      return;
    }

    if (data.type === "auto-snapshot") {
      const res = await openSite({ type: "footprints:auto", payload: data.payload }, data.requestId, true);
      reply({ type: "auto-done", requestId: data.requestId, ok: !!res.ok, pending: !!res.pending, error: res.ok ? null : res.error || null });
      return;
    }

    if (data.type === "snapshot-saved" && waiting.has(data.deliveryId)) {
      waiting.get(data.deliveryId)({ ok: !!data.ok, error: data.error || null, documentId: data.documentId || null });
    }
  });

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message && message.type === "footprints:auto-progress") {
        reply({ type: "auto-progress", text: message.text, pct: message.pct });
        return false;
      }
      if (!message || message.type !== "footprints:deliver-snapshot") return false;
      handToApp(message.snapshot, message.deliveryId).then(sendResponse);
      return true;
    });
  } catch {
    // Extension context gone; nothing to listen to.
  }

  // Announce ourselves in case the app pinged before we were ready.
  reply({ type: "pong" });
})();
