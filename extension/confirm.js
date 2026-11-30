/**
 * Footprints – the small window that asks whether Footprints may open a site.
 *
 * Opened by the background worker with the id of the question in its address.
 * What is asked (the site, and which Dynatrace environment asked) is read
 * from the extension's own storage, never from the address, so nothing
 * outside the extension can change what this window says.
 */
(async () => {
  const id = location.hash.slice(1);
  const ASK = `ask:${id}`;
  const ANSWER = `approval:${id}`;
  const ALLOWED = "allowed-sites";
  const show = (name) => (document.getElementById(name).hidden = false);

  const stored = id ? await chrome.storage.session.get(ASK) : {};
  const ask = stored[ASK];
  if (!ask || typeof ask.site !== "string") {
    show("gone");
    return;
  }
  document.getElementById("site").textContent = new URL(ask.site).host;
  if (ask.askedBy) {
    document.getElementById("by").textContent = `Asked by the Footprints app on ${new URL(ask.askedBy).host}.`;
    show("by");
  }
  for (const name of ["ask", "what", "buttons", "once"]) show(name);

  async function answer(allowed) {
    if (allowed) {
      const current = (await chrome.storage.local.get(ALLOWED))[ALLOWED] || [];
      if (!current.includes(ask.site)) await chrome.storage.local.set({ [ALLOWED]: [...current, ask.site] });
    }
    // The question is removed first, so closing the window is not read as a "no".
    await chrome.storage.session.remove(ASK);
    await chrome.storage.local.set({ [ANSWER]: allowed ? "allowed" : "denied" });
    window.close();
  }
  document.getElementById("allow").addEventListener("click", () => answer(true));
  document.getElementById("deny").addEventListener("click", () => answer(false));
  document.getElementById("allow").focus();
})();
