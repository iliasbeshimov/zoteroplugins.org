/*
 * zoteroplugins.org: sizes our chart frames to fit their chart.
 * https://zoteroplugins.org/state-of-zotero-plugins#use
 *
 * Each chart frame tells the page how tall it is; this sets the frame to that height, so nothing is
 * cut off on a phone and nothing is left blank on a wide screen. It sets no cookies, stores nothing
 * and loads nothing. Without it, the frames keep the height written in their code.
 */
(() => {
  if (window.__zoteropluginsFit) return;
  window.__zoteropluginsFit = true;
  addEventListener("message", (e) => {
    if (e.origin !== "https://zoteroplugins.org") return;
    const h = e.data?.zoteropluginsHeight;
    if (typeof h !== "number" || !(h > 0) || h > 4000) return;
    for (const f of document.querySelectorAll("iframe")) {
      if (f.contentWindow === e.source) f.style.height = `${Math.ceil(h)}px`;
    }
  });
})();
