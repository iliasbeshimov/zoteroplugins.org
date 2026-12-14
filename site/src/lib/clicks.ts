/**
 * Counts which buttons, links and menus people use, for Google Analytics. ConsentBanner starts it
 * only when analytics loads, so nothing is collected otherwise. What is sent is fixed in the page:
 * a control's `data-track` name (else its label), where a link goes, a menu's chosen option and
 * whether a toggle is now on. The one thing typed that is sent is a search on the plugin list
 * (already in the page address), with how many plugins it found: PluginList fires `zp:search`
 * once typing pauses, and it goes to Google Analytics as `search` with `search_term` and
 * `results`. Nothing else typed into a field is read.
 *
 * Each use is pushed to the data layer as `zp_click`; the Tag Manager tag "GA4 event - zp_click"
 * sends it to Google Analytics under the name in `zp_event`. The steps of installing a plugin get
 * their own event names so funnels can use them; everything else is `ui_click`.
 *
 * Attributes read:
 * - `data-track` on a control: its name (otherwise its aria-label or visible text);
 * - `data-track-section` on an ancestor: where on the page it sits (otherwise the nearest
 *   header, nav, footer, aside or dialog, or `section[id]`, or "main");
 * - `data-track-plugin` and `data-track-grade` anywhere on the page: the plugin it is about;
 * - `data-track-quiet` on an ancestor: content built from what the visitor entered, so only the
 *   control's type (or data-track name) is sent; a menu or field there never sends its value.
 *
 * The literature review matrix page sends two events of its own by dispatching `zp:track` on the
 * window: matrix/track.ts holds the fixed list of names and values, and anything else is dropped.
 */
import { clickValue, TRACK_EVENTS, trackPayload } from "./matrix/track.ts";

const OWN_EVENT = new Set([
  ...TRACK_EVENTS,
  "install_open",
  "install_reveal",
  "install_download",
  "install_atlas",
  "install_atlas_open",
  "search",
]);
const CLICKABLE =
  "a[href], button, summary, [role='button'], input[type='submit'], input[type='button']";

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 100);

/**
 * What a person sees on the control, line by line, leaving out arrows and icons hidden from screen
 * readers. A card's first line is its title, so that is the name; the rest goes in link_text.
 */
function lines(el: HTMLElement) {
  const aria = el.getAttribute("aria-label");
  if (aria) return [clean(aria)];
  if (el instanceof HTMLInputElement) return [clean(el.value)];
  if (el instanceof HTMLSelectElement) {
    const lab = el.labels?.[0]?.cloneNode(true) as HTMLElement | undefined;
    for (const n of lab?.querySelectorAll("select, input, textarea") ?? []) n.remove();
    return [clean(lab?.textContent) || el.name];
  }
  let text = el.innerText || el.textContent || "";
  for (const n of el.querySelectorAll("[aria-hidden='true']"))
    if (n.textContent?.trim()) text = text.replace(n.textContent.trim(), "");
  return text.split("\n").map(clean).filter(Boolean);
}

function section(el: Element) {
  const named = el.closest<HTMLElement>("[data-track-section]")?.dataset.trackSection;
  if (named) return named;
  const land = el.closest("header, nav, footer, aside, dialog");
  if (land) return land.tagName.toLowerCase();
  return el.closest("section[id]")?.id || "main";
}

/** A link on this site as its path, anywhere else in full. */
function where(a: HTMLAnchorElement) {
  const u = new URL(a.href, location.href);
  return clean(u.origin === location.origin ? u.pathname + u.search + u.hash : u.href);
}

/** The state a toggle is left in by this click, or the track value set in the page. */
function state(el: HTMLElement) {
  if (el.dataset.trackValue) return el.dataset.trackValue;
  const on =
    el.getAttribute("aria-pressed") ??
    el.getAttribute("aria-checked") ??
    el.getAttribute("aria-expanded");
  if (on === "true" || on === "false") return on === "true" ? "on" : "off";
  // A summary's details opens or closes after this listener runs.
  if (el.tagName === "SUMMARY")
    return (el.parentElement as HTMLDetailsElement).open ? "close" : "open";
  return undefined;
}

export function trackClicks(dataLayer: unknown[]) {
  const page = document.querySelector<HTMLElement>("[data-track-plugin]")?.dataset;

  const push = (
    el: HTMLElement,
    type: string,
    value: string | undefined,
    search?: { q: string; results: number },
    before?: { quiet: boolean; section: string },
  ) => {
    // Inside data-track-quiet the page is built from what the visitor entered: count the click,
    // but not its label or address. A control no longer on the page has no ancestors to ask (a
    // handler re-drew its region), so it counts as quiet too.
    const quiet = before?.quiet || !el.isConnected || !!el.closest("[data-track-quiet]");
    const seen = quiet ? [] : lines(el);
    const link = !quiet && el instanceof HTMLAnchorElement ? el : undefined;
    const name = el.dataset.track || seen[0] || type;
    // Every key every time: the data layer keeps a key's last value until it is set again.
    dataLayer.push({
      event: "zp_click",
      zp_event: OWN_EVENT.has(name) ? name : "ui_click",
      control: name,
      control_type: type,
      control_value: clickValue(quiet, el.tagName, value),
      section: before?.section ?? section(el),
      link_url: link ? where(link) : undefined,
      link_text: link ? clean(seen.join(" · ")) : undefined,
      plugin: page?.trackPlugin,
      grade: page?.trackGrade,
      search_term: search?.q.slice(0, 100),
      results: search ? String(search.results) : undefined,
    });
  };

  // Where a click started, read before the page's own handlers run (this listener is on the
  // capture path): a handler may re-draw a quiet region and take the clicked control off the page.
  const before = new WeakMap<Event, { quiet: boolean; section: string; consent: boolean }>();
  document.addEventListener(
    "click",
    (e) => {
      const t = e.target as Element;
      if (t?.closest)
        before.set(e, {
          quiet: !!t.closest("[data-track-quiet]"),
          section: section(t),
          consent: !!t.closest(".consent"),
        });
    },
    true,
  );

  // After the page's own handlers (they are on the elements, this is on the document), so a
  // toggle's aria-pressed is already its new state.
  document.addEventListener("click", (e) => {
    const el = (e.target as Element).closest?.<HTMLElement>(CLICKABLE);
    // The analytics question itself is never counted: Decline must not send anything.
    const at = before.get(e);
    if (!el || at?.consent || el.closest(".consent")) return;
    const type =
      el instanceof HTMLAnchorElement ? "link" : el.tagName === "SUMMARY" ? "summary" : "button";
    push(el, type, state(el), undefined, at);
  });

  document.addEventListener("zp:search", (e) => {
    const input = document.querySelector<HTMLInputElement>("[data-q]");
    const d = (e as CustomEvent<{ q: string; results: number }>).detail;
    if (input) push(input, "search", undefined, d);
  });

  window.addEventListener("zp:track", (e) => {
    const p = trackPayload((e as CustomEvent).detail);
    if (!p) return;
    // Every key every time: the data layer keeps a key's last value until it is set again.
    dataLayer.push({
      event: "zp_click",
      zp_event: p.name,
      control: p.name,
      control_type: "event",
      control_value: p.controlValue,
      section: "matrix",
      link_url: undefined,
      link_text: undefined,
      plugin: undefined,
      grade: undefined,
      search_term: undefined,
      results: p.results,
    });
  });

  document.addEventListener("change", (e) => {
    const el = e.target;
    if (el instanceof HTMLSelectElement) push(el, "select", el.value || "(any)");
  });
}
