import { copyText, h, saveBlob } from "./dom.ts";
import { exampleTable } from "./example.ts";
import {
  csvText,
  doiList,
  type ExportOptions,
  filename,
  htmlTable,
  LEAVE_OUT_ABSTRACTS_DEFAULT,
  risText,
  tsvText,
} from "./export.ts";
import { matchText } from "./match.ts";
import { browserNet, Client } from "./net.ts";
import { byDoi, fetchAbstracts, resolveEntry, searchCandidates } from "./resolve.ts";
import { classify, estimateSeconds, LIMITS, previewLine, splitPaste } from "./split.ts";
import { dropSaved, importCsv, loadSaved, PREV_KEY, revive, saveTable, snapshot } from "./store.ts";
import {
  appendRows,
  applyOutcome,
  BIB,
  BIB_LABEL,
  type Bib,
  emptyTable,
  keepMine,
  mergeDuplicates,
  newRow,
  PRESETS,
  type PresetKey,
  parseHeadings,
  type Row,
  STATE_LABEL,
  setColumns,
  setRec,
  type Table,
  uid,
} from "./table.ts";
import { entryBucket, type FORMATS, foundBucket } from "./track.ts";
import { xlsxBlob } from "./xlsx.ts";

type Format = (typeof FORMATS)[number];
const today = () => new Date().toISOString().slice(0, 10);
const q = <T extends HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;

/**
 * The matrix tool: wires the page's markup to the lookups, the table, saving and exports. All the
 * page's text from outside (records, pasted text, a re-opened file) is put in with textContent.
 */
export function mountMatrix(root: HTMLElement): void {
  const client = new Client(browserNet());
  let table: Table = exampleTable(today());
  let restorePending: Table | null = null;
  let running = false;
  let cancelled = false;
  /** Bumped when the table is cleared, swapped or restored: a run that started before it stops. */
  let runId = 0;
  /** The saved table's text while the restore banner is unanswered. */
  let restoreRaw = "";
  /** DOIs OpenAlex has been asked about this visit, so a row isn't asked again and again. */
  const asked = new Set<string>();
  let chain: Promise<unknown> = Promise.resolve();
  let undoSnap: string | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const phone = matchMedia("(max-width: 720px)");

  const el = {
    paste: q<HTMLTextAreaElement>(root, "#mx-paste"),
    fill: q<HTMLButtonElement>(root, "#mx-fill"),
    cancel: q<HTMLButtonElement>(root, "#mx-cancel"),
    cont: q<HTMLButtonElement>(root, "#mx-continue"),
    preview: q<HTMLElement>(root, "#mx-preview"),
    progress: q<HTMLElement>(root, "#mx-progress"),
    bar: q<HTMLProgressElement>(root, "#mx-bar"),
    progressText: q<HTMLElement>(root, "#mx-progress-text"),
    status: q<HTMLElement>(root, "#mx-status"),
    alerts: q<HTMLElement>(root, "#mx-alerts"),
    restore: q<HTMLElement>(root, "#mx-restore"),
    example: q<HTMLElement>(root, "#mx-example"),
    presets: q<HTMLElement>(root, "#mx-presets"),
    ownBox: q<HTMLElement>(root, "#mx-own-box"),
    ownInput: q<HTMLInputElement>(root, "#mx-own-input"),
    body: q<HTMLElement>(root, "#mx-body"),
    risNote: q<HTMLElement>(root, "#mx-ris-note"),
    saved: q<HTMLElement>(root, "#mx-saved"),
    toast: q<HTMLElement>(root, "#mx-toast"),
    file: q<HTMLInputElement>(root, "#mx-file"),
    noAbs: q<HTMLInputElement>(root, "#mx-noabs"),
    extra: q<HTMLInputElement>(root, "#mx-extra"),
    noSrc: q<HTMLInputElement>(root, "#mx-nosrc"),
  };
  el.noAbs.checked = LEAVE_OUT_ABSTRACTS_DEFAULT;

  // ---- small helpers

  const track = (detail: Record<string, string>) =>
    window.dispatchEvent(new CustomEvent("zp:track", { detail }));
  const exampleWord = () => (table.example ? "example" : "own");
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
  const say = (text: string) => {
    el.status.textContent = text;
  };
  const alertText = (lines: string[]) => {
    el.alerts.replaceChildren(...lines.map((l) => h("p", {}, l)));
  };
  const opts = (): ExportOptions => ({
    leaveOutAbstracts: el.noAbs.checked,
    columnsInExtra: el.extra.checked,
    leaveOutSources: el.noSrc.checked,
  });
  const label = (r: Row) =>
    r.bib.citation || r.bib.title.slice(0, 40) || r.input.slice(0, 40) || "this row";

  function toast(text: string, undo = false) {
    clearTimeout(toastTimer);
    const kids: (Node | string)[] = [h("span", {}, text)];
    if (undo) kids.push(h("button", { type: "button", class: "mx-btn", onclick: doUndo }, "Undo"));
    kids.push(
      h(
        "button",
        {
          type: "button",
          class: "mx-btn",
          "aria-label": "Dismiss",
          onclick: () => {
            el.toast.hidden = true;
          },
        },
        "Dismiss",
      ),
    );
    el.toast.replaceChildren(...kids);
    el.toast.hidden = false;
    // An Undo stays until the next action or Dismiss; a plain message goes after a while.
    if (!undo)
      toastTimer = setTimeout(() => {
        el.toast.hidden = true;
      }, 12_000);
  }
  const snap = () => {
    undoSnap = snapshot(table);
  };
  /** Ends a lookup that is running: the table it was filling is gone or swapped. */
  function stopRun() {
    runId++;
    if (running) {
      cancelled = true;
      client.cancel();
    }
  }
  function doUndo() {
    if (!undoSnap) return;
    const back = revive(JSON.parse(undoSnap));
    undoSnap = null;
    el.toast.hidden = true;
    if (back) {
      stopRun();
      table = back;
      renderAll();
      changed();
    }
  }

  // ---- saving

  function changed() {
    updateExportNote();
    el.example.hidden = !table.example;
    el.cont.hidden = running || !table.rows.some((r) => r.state === "pending");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  }
  function save() {
    // The example isn't the visitor's: it is never saved.
    if (table.example) {
      el.saved.hidden = !restorePending;
      if (restorePending)
        el.saved.textContent = "Your earlier table is still saved. Restore it or start fresh.";
      return;
    }
    el.saved.replaceChildren();
    try {
      // The earlier table, still unanswered, moves to a second key before this one is saved over it.
      saveTable(localStorage, table, restorePending ? restoreRaw : "");
      restoreRaw = "";
      el.saved.append(
        "Saved on this computer. Using a shared computer? Clear it when you finish. ",
        h("button", { type: "button", class: "mx-link", onclick: clearSaved }, "Clear it now"),
      );
    } catch {
      el.saved.textContent = "Not saved on this computer: download to keep it.";
    }
    el.saved.hidden = false;
  }
  function clearSaved() {
    stopRun();
    try {
      dropSaved(localStorage);
    } catch {
      /* nothing was saved */
    }
    snap();
    table = emptyTable("general");
    renderAll();
    el.saved.hidden = true;
    updateExportNote();
    el.example.hidden = true;
    toast("Cleared the table and the saved copy.", true);
  }

  // ---- exports

  function updateExportNote() {
    if (!table.rows.length) {
      el.risNote.textContent = "";
      return;
    }
    const r = risText(table, opts());
    el.risNote.textContent = `For Zotero: ${r.included} ${r.included === 1 ? "paper goes" : "papers go"} in the file${r.left ? `; ${r.left} left out (not matched yet, or kept as your own text)` : ""}. Importing the file twice adds the papers twice; Zotero's Duplicate Items merges them.`;
  }

  async function doExport(fmt: Format) {
    if (!table.rows.length) return toast("There's nothing in the table to export yet.");
    const o = opts();
    const name = (ext: string) => filename(ext);
    try {
      if (fmt === "xlsx") saveBlob(await xlsxBlob(table, o), name("xlsx"));
      else if (fmt === "csv")
        saveBlob(new Blob([csvText(table, o)], { type: "text/csv;charset=utf-8" }), name("csv"));
      else if (fmt === "ris") {
        const r = risText(table, o);
        if (!r.included)
          return toast("No paper is matched yet, so there's nothing to send to Zotero.");
        saveBlob(new Blob([r.text], { type: "application/x-research-info-systems" }), name("ris"));
      } else if (fmt === "dois") {
        const d = doiList(table);
        if (!d.count) return toast("No matched paper has a DOI yet.");
        if (!(await copyText(d.text, root)))
          return toast("Couldn't copy. Select the DOIs and copy by hand.");
        toast(`Copied ${d.count} ${d.count === 1 ? "DOI" : "DOIs"}, one per line.`);
      } else {
        const html = htmlTable(table, o);
        const tsv = tsvText(table, o);
        let done = false;
        try {
          await navigator.clipboard.write([
            new ClipboardItem({
              "text/html": new Blob([html], { type: "text/html" }),
              "text/plain": new Blob([tsv], { type: "text/plain" }),
            }),
          ]);
          done = true;
        } catch {
          done = await copyText(tsv, root);
        }
        if (!done) return toast("Couldn't copy. Download the CSV instead.");
        toast("Copied the table. Paste it into Word, Google Sheets, Excel or Notion.");
      }
    } catch {
      return toast("That file couldn't be made. Try the CSV.");
    }
    track({
      event: "matrix_export",
      format: fmt,
      example: exampleWord(),
      rows: entryBucket(Math.max(1, table.rows.length)),
    });
  }

  // ---- the lookup

  const healthWord = () => {
    const h2 = client.health;
    if (h2.OpenAlex === "budget") return "budget";
    const all = Object.values(h2);
    return all.includes("down") ? "down" : all.includes("limited") ? "limited" : "ok";
  };

  /** One OpenAlex request per fifty DOIs for rows with a record and no abstract; a DOI is asked once. */
  async function abstractsFor(rows: Row[]) {
    const need = rows.filter(
      (r) => r.rec && !r.abstract && r.abstractFrom !== "you" && !asked.has(r.rec.doi),
    );
    if (!need.length) return;
    const got = await serial(() =>
      fetchAbstracts(
        need.map((r) => r.rec?.doi ?? ""),
        client,
      ),
    );
    // A DOI is only marked asked when OpenAlex answered; a refusal leaves it for another time.
    if (client.health.OpenAlex === "ok") for (const r of need) asked.add(r.rec?.doi ?? "");
    for (const r of need) {
      const text = got.get(r.rec?.doi ?? "");
      if (text && table.rows.includes(r)) {
        r.abstract = text;
        r.abstractFrom = "OpenAlex";
        updateRow(r);
      }
    }
    changed();
  }

  async function lookup(rows: Row[]) {
    if (running || !rows.length) return;
    running = true;
    cancelled = false;
    const run = runId;
    client.reset();
    el.fill.disabled = true;
    el.cancel.hidden = false;
    el.cont.hidden = true;
    el.progress.hidden = false;
    alertText([]);
    const todo = [...rows].sort(
      (a, b) =>
        Number(classify(a.input).kind !== "doi" && classify(a.input).kind !== "arxiv") -
        Number(classify(b.input).kind !== "doi" && classify(b.input).kind !== "arxiv"),
    );
    const total = todo.length;
    el.bar.max = total;
    el.bar.value = 0;
    say(`Looking up ${total} ${total === 1 ? "entry" : "entries"}.`);
    let done = 0;
    let found = 0;
    let check = 0;
    let none = 0;
    let failed = 0;
    let downRun = 0;
    const marks = new Set<number>();
    for (const row of todo) {
      if (cancelled || run !== runId) break;
      // A row deleted or swapped out while this ran is skipped.
      if (!table.rows.includes(row)) continue;
      const entry = classify(row.input);
      const out = await serial(() => resolveEntry(entry, client));
      if (out.state === "cancelled") break;
      if (run !== runId || !table.rows.includes(row)) continue;
      applyOutcome(row, out, today());
      updateRow(row);
      // Saved as it goes: a reload partway keeps what is done.
      if (done % 10 === 9) changed();
      done++;
      if (out.state === "found") found++;
      else if (out.state === "check") check++;
      else if (out.state === "notfound") none++;
      else failed++;
      downRun = out.state === "error" && out.down ? downRun + 1 : 0;
      el.bar.value = done;
      const left = estimateSeconds(todo.slice(done).map((r) => classify(r.input)));
      el.progressText.textContent = `Found ${found} of ${total}${done < total ? `, about ${left} seconds left` : ""}`;
      const pct = Math.floor((done / total) * 4);
      if (pct > 0 && pct < 4 && !marks.has(pct)) {
        marks.add(pct);
        say(`${done} of ${total} looked up.`);
      }
      if (downRun >= 3) break;
    }
    const stopped = cancelled || run !== runId || downRun >= 3;
    const doneRows = todo.filter((r) => r.state !== "pending");
    // Abstracts Crossref didn't have: one OpenAlex request for each fifty DOIs.
    if ((!stopped || doneRows.length) && !cancelled && run === runId) {
      el.progressText.textContent = "Looking for abstracts";
      await abstractsFor(table.rows);
    }
    let merged = 0;
    if (run === runId) {
      snap();
      merged = mergeDuplicates(table);
      if (merged) renderAll();
    }
    running = false;
    // The stop is over: a picker or a DOI box used now goes out again.
    client.resume();
    el.fill.disabled = false;
    el.cancel.hidden = true;
    el.progress.hidden = true;
    const lines: string[] = [];
    const h2 = client.health;
    if (downRun >= 3 || (h2.Crossref === "down" && failed))
      lines.push(
        "Crossref isn't answering right now. What's done is kept. Press Continue to try the rest later.",
      );
    else if (h2.Crossref === "limited")
      lines.push(
        "Crossref slowed us down. Rows that say Couldn't check can be tried again in a minute.",
      );
    if (h2.OpenAlex === "budget") lines.push("Abstracts can't be fetched on this network today.");
    else if (h2.OpenAlex === "down" || h2.OpenAlex === "limited")
      lines.push("Abstracts couldn't be fetched this time. Try again later.");
    alertText(lines);
    if (merged) toast(`${merged} duplicate${merged === 1 ? "" : "s"} merged.`, true);
    say(
      `${stopped ? "Stopped. " : "Done. "}Found ${found}, check ${check}, not found ${none}${failed ? `, couldn't check ${failed}` : ""}.${merged ? ` ${merged} duplicate${merged === 1 ? "" : "s"} merged.` : ""}`,
    );
    changed();
    if (done > 0) {
      track({
        event: "matrix_lookup",
        entries: entryBucket(Math.max(1, total)),
        service: healthWord(),
        example: "own",
        found: foundBucket(Math.round((found / total) * 100)),
      });
    }
  }

  // ---- fill from the paste box

  const refusedText = (why: "size" | "lines") =>
    why === "lines"
      ? `That's more than ${LIMITS.lines} lines. Paste a part of it, up to ${LIMITS.entries} references at a time.`
      : "That's more text than we can read at once. Paste a part of it, up to 100 references at a time.";

  function readPaste() {
    return splitPaste(el.paste.value);
  }
  function showPreview() {
    if (!el.paste.value.trim()) {
      el.preview.textContent = "";
      return;
    }
    const s = readPaste();
    if (s.refused) {
      el.preview.textContent = refusedText(s.refused);
      return;
    }
    el.preview.textContent = s.entries.length
      ? previewLine(s.entries)
      : "Nothing here looks like a reference yet.";
  }
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  el.paste.addEventListener("input", () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(showPreview, 400);
  });

  async function fillFromPaste() {
    if (running) return;
    const s = readPaste();
    if (s.refused) {
      alertText([refusedText(s.refused)]);
      return;
    }
    if (!s.entries.length) {
      alertText(["Paste DOIs, links or references first."]);
      return;
    }
    if (table.example) {
      table.rows = [];
      table.example = false;
    }
    const rows = s.entries.map((e) => newRow(e.text));
    const r = appendRows(table, rows);
    const lines: string[] = [];
    if (s.over)
      lines.push(
        `We took the first ${LIMITS.entries} entries. Paste the other ${s.over} after these finish.`,
      );
    if (r.full) lines.push(`The table holds ${LIMITS.rows} rows, so ${r.full} weren't added.`);
    if (r.merged) lines.push(`${r.merged} already in the table, so not added again.`);
    alertText(lines);
    el.paste.value = "";
    el.preview.textContent = "";
    renderAll();
    changed();
    await lookup(rows.filter((x) => table.rows.includes(x)));
  }
  el.fill.addEventListener("click", fillFromPaste);
  el.cancel.addEventListener("click", () => {
    cancelled = true;
    client.cancel();
    say("Stopping.");
  });
  el.cont.addEventListener("click", () => lookup(table.rows.filter((r) => r.state === "pending")));

  // ---- table rendering

  const COL_LABEL = (name: string, r: Row) => `${name}, ${label(r)}`;

  /** Who, in a few words: the first three family names, then "et al.". */
  function shortAuthors(r: Row): string {
    const parts = r.bib.authors
      .split(";")
      .map((x) => x.trim())
      .filter(Boolean);
    if (!parts.length) return "";
    const names = parts.slice(0, 3).map((x) => x.split(",")[0].trim());
    return names.join(", ") + (parts.length > 3 ? " et al." : "");
  }

  const clip = (t: string) => (t.length > 120 ? `${t.slice(0, 117)}...` : t) || "Untitled";

  const moreOpen = new Set<string>();

  /**
   * A paper as text, the same on a computer and a phone: citation, title, authors, source and
   * year, DOI, the state, then the one action that fits the state, the abstract and "More".
   */
  function paperView(r: Row, abs: () => HTMLElement | null, skip?: HTMLElement): HTMLElement {
    const box = h("div", { class: "mx-paper" });
    const holder = h("div", { class: "mx-holder" });
    const word =
      r.confirmed && r.state === "found"
        ? "Found (you confirmed it)"
        : r.confirmed
          ? "Kept as you wrote it"
          : STATE_LABEL[r.state];
    const meta = [
      shortAuthors(r).replace(/\.$/, ""),
      [r.bib.source, r.bib.year].filter(Boolean).join(" · "),
    ]
      .filter(Boolean)
      .join(". ");
    box.append(
      h("strong", { class: "mx-cite" }, r.bib.citation || clip(r.input)),
      r.bib.title ? h("span", { class: "mx-title" }, r.bib.title) : "",
      h("span", { class: "mx-muted" }, meta),
      doiCell(r),
      h(
        "div",
        { class: "mx-badge-row" },
        h("span", { class: `mx-state mx-state-${r.state}` }, word),
      ),
    );
    if (r.why && !r.confirmed && ["check", "notfound", "error"].includes(r.state))
      box.append(h("span", { class: "mx-why" }, r.why));
    if (r.state === "check" && !r.candidates.length)
      box.append(h("span", { class: "mx-why" }, "No candidate to offer."));
    if (r.state === "check") for (const c of r.candidates) box.append(candidateCard(r, c));

    const acts = h("div", { class: "mx-acts" });
    const add = (text: string, fn: () => void, extra = "") =>
      acts.append(
        h("button", { type: "button", class: `mx-btn mx-small ${extra}`, onclick: fn }, text),
      );
    if (r.state === "found") add("Wrong paper?", () => openPicker(r, holder));
    if (r.state === "notfound") add("Look again", () => openPicker(r, holder));
    if (r.state === "error") add("Try again", () => retry(r));
    if (r.state === "pending") add("Continue", () => lookup([r]));
    acts.append(abstractToggle(r, abs));

    const more = h("div", { class: "mx-more", role: "group", "aria-label": "More choices" });
    more.hidden = !moreOpen.has(r.id);
    const addMore = (text: string, fn: () => void, extra = "") =>
      more.append(
        h(
          "button",
          {
            type: "button",
            class: `mx-btn mx-small ${extra}`,
            onclick: () => {
              moreOpen.delete(r.id);
              more.hidden = true;
              toggle.setAttribute("aria-expanded", "false");
              fn();
            },
          },
          text,
        ),
      );
    const toggle = h(
      "button",
      {
        type: "button",
        class: "mx-btn mx-small mx-more-toggle",
        "aria-expanded": String(!more.hidden),
        onclick: () => {
          const on = more.hidden;
          more.hidden = !on;
          if (on) moreOpen.add(r.id);
          else moreOpen.delete(r.id);
          toggle.setAttribute("aria-expanded", String(on));
        },
      },
      "More",
    );
    acts.append(toggle);
    addMore("Edit details", () => openEdit(r, holder));
    if (r.state === "check") addMore("Look again", () => openPicker(r, holder));
    addMore("Paste a DOI", () => openDoiBox(r, holder));
    addMore("Keep my text, no match", () => {
      snap();
      keepMine(r);
      updateRow(r);
      changed();
      toast("Kept your text for this row.", true);
    });
    addMore("Delete row", () => deleteRow(r), "mx-danger");
    box.append(acts, more, holder);
    if (skip) box.append(skip);
    return box;
  }

  /** Edit details: the record's fields as text boxes in a panel; typed-over fields are marked. */
  function openEdit(r: Row, holder: HTMLElement) {
    holder.querySelector(".mx-panel")?.remove();
    const panel = h("div", {
      class: "mx-panel",
      role: "group",
      "aria-label": "Edit details",
      tabindex: "-1",
    });
    for (const k of BIB)
      panel.append(
        h(
          "div",
          { class: "mx-field" },
          h("span", { class: "mx-field-l" }, BIB_LABEL[k]),
          bibBox(r, k),
        ),
      );
    panel.append(
      h(
        "div",
        { class: "mx-acts" },
        h(
          "button",
          {
            type: "button",
            class: "mx-btn mx-small mx-primary",
            onclick: () => {
              updateRow(r);
              changed();
            },
          },
          "Done",
        ),
      ),
    );
    holder.append(panel);
    panel.focus();
  }

  function candidateCard(r: Row, c: NonNullable<Row["rec"]>): HTMLElement {
    const who =
      c.authors
        .slice(0, 3)
        .map((a) => a.family)
        .join(", ") || "No author listed";
    return h(
      "div",
      { class: "mx-cand" },
      h("span", { class: "mx-cand-title" }, c.title || "(no title)"),
      h(
        "span",
        { class: "mx-cand-meta" },
        `${who} · ${c.year ?? "n.d."} · ${c.container || c.publisher || c.type}`,
      ),
      h("span", { class: "mx-cand-doi" }, c.doi),
      h(
        "button",
        {
          type: "button",
          class: "mx-btn mx-small",
          onclick: () => {
            snap();
            setRec(r, c, today(), true);
            updateRow(r);
            changed();
            toast("Matched. Your notes stayed.", true);
            void abstractsFor([r]);
          },
        },
        "This is it",
      ),
    );
  }

  function closePanel(box: HTMLElement, back?: HTMLElement | null) {
    box.querySelector(".mx-panel")?.remove();
    // The button that opened the panel may be hidden by now (the More list closes): go to More.
    const target = back?.isConnected && back.offsetParent ? back : moreOf(box);
    target?.focus();
  }
  const moreOf = (inside: Element) =>
    inside.closest("[data-row]")?.querySelector<HTMLElement>(".mx-more-toggle") ?? null;

  /** What to search for a row: its pasted reference, or its title when it was pasted as a bare DOI. */
  function searchText(r: Row): string {
    const kind = classify(r.input).kind;
    const own = kind === "doi" || kind === "arxiv" || matchText(r.input).trim().length < 8;
    return own ? r.bib.title || r.input : r.input;
  }

  /** The candidate picker: a fresh search for this row, every choice a button. It takes focus and gives it back. */
  function openPicker(r: Row, box: HTMLElement) {
    const trigger = document.activeElement as HTMLElement | null;
    box.querySelector(".mx-panel")?.remove();
    const panel = h("div", {
      class: "mx-panel",
      role: "group",
      "aria-label": "Choose the right paper",
      tabindex: "-1",
    });
    const list = h(
      "div",
      { class: "mx-cands", role: "status" },
      h("p", { class: "mx-why" }, "Looking…"),
    );
    panel.append(
      list,
      h(
        "div",
        { class: "mx-acts" },
        h(
          "button",
          { type: "button", class: "mx-btn mx-small", onclick: () => closePanel(box, trigger) },
          "Close",
        ),
      ),
    );
    box.append(panel);
    panel.focus();
    serial(() => searchCandidates(searchText(r), client)).then((res) => {
      if (!panel.isConnected) return;
      list.replaceChildren();
      if ("cancelled" in res) {
        list.append(h("p", { class: "mx-why" }, "Stopped. Try again."));
        return;
      }
      if ("fail" in res) {
        list.append(h("p", { class: "mx-why" }, "Couldn't check. Try again in a moment."));
        return;
      }
      const seen = new Set<string>();
      const recs = res.recs
        .filter((c) => c.title && c.doi !== r.rec?.doi && !seen.has(c.doi) && seen.add(c.doi))
        .slice(0, 3);
      if (!recs.length) list.append(h("p", { class: "mx-why" }, "Nothing else close came back."));
      for (const c of recs) {
        const card = candidateCard(r, c);
        card.querySelector("button")?.addEventListener("click", () => panel.remove());
        list.append(card);
      }
    });
  }

  function openDoiBox(r: Row, box: HTMLElement) {
    const trigger = document.activeElement as HTMLElement | null;
    box.querySelector(".mx-panel")?.remove();
    const input = h("input", {
      type: "text",
      class: "mx-input",
      "aria-label": "DOI",
      placeholder: "10.1000/xyz123",
      autocomplete: "off",
      spellcheck: "false",
    });
    const msg = h("p", { class: "mx-why", role: "status" });
    const go = async () => {
      const e = classify(input.value);
      const doi = e.dois[0];
      if (!doi) {
        msg.textContent = "That doesn't look like a DOI.";
        return;
      }
      msg.textContent = "Looking…";
      const got = await serial(() => byDoi(doi, client));
      if ("cancelled" in got) {
        msg.textContent = "Stopped. Try again.";
        return;
      }
      if ("fail" in got) {
        msg.textContent = "Couldn't check. Try again in a moment.";
      } else if ("none" in got) {
        msg.textContent = "No record for that DOI in Crossref or DataCite.";
      } else {
        snap();
        setRec(r, got.rec, today(), true);
        updateRow(r);
        changed();
        toast("Matched. Your notes stayed.", true);
        void abstractsFor([r]);
      }
    };
    const panel = h(
      "div",
      { class: "mx-panel", role: "group", "aria-label": "Paste a DOI", tabindex: "-1" },
      h("label", { class: "mx-label" }, "DOI or doi.org link", input),
      h(
        "div",
        { class: "mx-acts" },
        h("button", { type: "button", class: "mx-btn mx-small", onclick: go }, "Look it up"),
        h(
          "button",
          { type: "button", class: "mx-btn mx-small", onclick: () => closePanel(box, trigger) },
          "Close",
        ),
      ),
      msg,
    );
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        go();
      }
      if (ev.key === "Escape") closePanel(box, trigger);
    });
    box.append(panel);
    input.focus();
  }

  async function retry(r: Row) {
    r.state = "pending";
    updateRow(r);
    await lookup([r]);
  }

  function deleteRow(r: Row) {
    snap();
    table.rows = table.rows.filter((x) => x !== r);
    renderAll();
    changed();
    toast("Row deleted.", true);
  }

  /** A bibliographic cell: a text box the visitor can type over; typed-over cells are marked. */
  function bibBox(r: Row, k: Bib, cls = ""): HTMLElement {
    const wrap = h("div", { class: "mx-cellwrap" });
    const t = h("textarea", {
      class: `mx-cell ${cls}`,
      rows: k === "year" ? 1 : 2,
      "aria-label": `${BIB_LABEL[k]}, ${label(r)}${r.edited[k] ? ", edited by you" : ""}`,
    });
    t.value = r.bib[k];
    const mark = h("span", { class: "mx-edited" }, "edited");
    mark.hidden = !r.edited[k];
    t.addEventListener("input", () => {
      r.bib[k] = t.value;
      r.edited[k] = true;
      mark.hidden = false;
      changed();
    });
    wrap.append(t, mark);
    return wrap;
  }

  function doiCell(r: Row): HTMLElement {
    const wrap = h("div", { class: "mx-doi" });
    if (!r.bib.doi) {
      wrap.append(h("span", { class: "mx-muted" }, "No DOI"));
      return wrap;
    }
    const msg = h("span", { class: "mx-copied", role: "status" });
    wrap.append(
      h("span", { class: "mx-doi-text" }, r.bib.doi),
      h(
        "button",
        {
          type: "button",
          class: "mx-btn mx-small",
          "aria-label": `Copy the DOI, ${label(r)}`,
          onclick: async () => {
            msg.textContent = (await copyText(r.bib.doi, root)) ? "Copied" : "Couldn't copy";
            setTimeout(() => {
              msg.textContent = "";
            }, 2500);
          },
        },
        "Copy",
      ),
      msg,
    );
    return wrap;
  }

  function abstractArea(r: Row): HTMLElement {
    const box = h("div", { class: "mx-abstract" });
    const mine = r.abstractFrom === "you" || !r.abstract;
    if (r.abstract && !mine) {
      box.append(
        h("p", { class: "mx-abs-text" }, r.abstract),
        h("p", { class: "mx-muted" }, `From ${r.abstractFrom}.`),
      );
      return box;
    }
    if (!r.abstract)
      box.append(
        h(
          "p",
          { class: "mx-muted" },
          "No abstract in the open catalogues. Paste one if you have it.",
        ),
      );
    const t = h("textarea", {
      class: "mx-cell mx-abs-edit",
      rows: 5,
      "aria-label": `Abstract, ${label(r)}`,
    });
    t.value = r.abstract;
    t.addEventListener("input", () => {
      r.abstract = t.value;
      r.abstractFrom = t.value ? "you" : "";
      changed();
    });
    box.append(t);
    return box;
  }

  const open = new Set<string>();
  function abstractToggle(r: Row, area: () => HTMLElement | null): HTMLElement {
    const b = h(
      "button",
      {
        type: "button",
        class: "mx-btn mx-small",
        "aria-expanded": open.has(r.id) ? "true" : "false",
      },
      "Abstract",
    );
    b.addEventListener("click", () => {
      const on = !open.has(r.id);
      if (on) open.add(r.id);
      else open.delete(r.id);
      b.setAttribute("aria-expanded", String(on));
      const a = area();
      if (a) {
        a.hidden = !on;
        if (on) a.replaceChildren(abstractArea(r));
      }
    });
    return b;
  }

  // Desktop: one real table.
  function tableView(): HTMLElement {
    const wrap = h("div", {
      class: "mx-scroll",
      role: "region",
      tabindex: "0",
      "aria-label": "Your literature review matrix. Scrolls sideways.",
    });
    const head = h("tr", {});
    head.append(h("th", { scope: "col", class: "mx-sticky" }, "Paper"));
    for (const c of table.cols) {
      const name = h("input", {
        type: "text",
        class: "mx-colname",
        "aria-label": "Column name",
        value: c.name,
      });
      name.addEventListener("input", () => {
        c.name = name.value;
        table.preset = "own";
        changed();
      });
      head.append(
        h(
          "th",
          { scope: "col", class: "mx-userhead" },
          h(
            "div",
            { class: "mx-headrow" },
            name,
            h(
              "button",
              {
                type: "button",
                class: "mx-x",
                "aria-label": `Remove the column ${c.name}`,
                title: "Remove this column",
                onclick: () => {
                  snap();
                  table.cols = table.cols.filter((x) => x !== c);
                  for (const r of table.rows) delete r.notes[c.id];
                  table.preset = "own";
                  renderAll();
                  changed();
                  toast(`Removed the column ${c.name}.`, true);
                },
              },
              "\u00d7",
            ),
          ),
        ),
      );
    }
    head.append(
      h(
        "th",
        { scope: "col", class: "mx-addcol" },
        h(
          "button",
          {
            type: "button",
            class: "mx-btn mx-small",
            onclick: () => {
              table.cols.push({ id: uid("c"), name: "New column" });
              table.preset = "own";
              renderAll();
              changed();
            },
          },
          "Add a column",
        ),
      ),
    );
    const tbody = h("tbody", {});
    table.rows.forEach((r, i) => {
      tbody.append(...rowViews(r, i));
    });
    wrap.append(
      h(
        "table",
        { class: "mx-table" },
        h("caption", { class: "mx-sr" }, "Literature review matrix, one row for each paper"),
        h("thead", {}, head),
        tbody,
      ),
    );
    return wrap;
  }

  /** A paper's two table rows: its cells, and the abstract's reading area under it. */
  function rowViews(r: Row, i: number): HTMLElement[] {
    const abs = h("tr", { class: "mx-abs-row", "data-abs": r.id });
    const absCell = h("td", { colspan: String(table.cols.length + 2) });
    abs.append(absCell);
    abs.hidden = !open.has(r.id);
    if (open.has(r.id)) absCell.append(abstractArea(r));
    const tr = h("tr", { "data-row": r.id });
    const first = h("th", { scope: "row", class: "mx-sticky" });
    // Visually hidden until it has focus: a keyboard user can jump to the next paper's first box.
    const next = h(
      "button",
      {
        type: "button",
        class: "mx-skip",
        "aria-label": `Next paper after ${label(r)}`,
        onclick: () => {
          const nextRow = body().querySelector<HTMLElement>(
            `tr[data-row="${table.rows[i + 1]?.id}"] textarea.mx-note`,
          );
          (nextRow ?? body().querySelector<HTMLElement>("textarea.mx-note"))?.focus();
        },
      },
      "Next paper",
    );
    first.append(paperView(r, () => abs.querySelector("td"), next));
    tr.append(first);
    for (const c of table.cols) tr.append(h("td", {}, noteBox(r, c.id, c.name)));
    tr.append(h("td", {}));
    return [tr, abs];
  }

  /** Where the browser can't size a text box to its text (no field-sizing), do it by hand. */
  const AUTOSIZE = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");
  function grow(t: HTMLTextAreaElement) {
    if (AUTOSIZE || !t.isConnected) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight + 2}px`;
  }

  function noteBox(r: Row, id: string, name: string): HTMLElement {
    const t = h("textarea", {
      class: "mx-cell mx-note",
      rows: 3,
      "aria-label": COL_LABEL(name, r),
    });
    t.value = r.notes[id] ?? "";
    t.addEventListener("input", () => {
      r.notes[id] = t.value;
      grow(t);
      changed();
    });
    requestAnimationFrame(() => grow(t));
    return t;
  }

  // Phone: separate card markup, no table.
  function cardsView(): HTMLElement {
    const wrap = h("div", {
      class: "mx-cards",
      role: "list",
      "aria-label": "Your papers",
      tabindex: "-1",
    });
    for (const r of table.rows) wrap.append(card(r));
    return wrap;
  }
  function card(r: Row): HTMLElement {
    const abs = h("div", { class: "mx-card-abs" });
    abs.hidden = !open.has(r.id);
    if (open.has(r.id)) abs.append(abstractArea(r));
    const c = h("article", { class: "mx-card", role: "listitem", "data-row": r.id });
    c.append(
      paperView(r, () => abs),
      abs,
    );
    for (const col of table.cols) {
      c.append(h("label", { class: "mx-label" }, col.name, noteBox(r, col.id, col.name)));
    }
    return c;
  }

  const body = () => el.body;
  function renderAll() {
    const keep = document.activeElement;
    const lostFocusIn = !!keep && el.body.contains(keep);
    const scroll = el.body.querySelector<HTMLElement>(".mx-scroll");
    const left = scroll?.scrollLeft ?? 0;
    el.body.replaceChildren(
      table.rows.length || table.cols.length
        ? phone.matches
          ? cardsView()
          : tableView()
        : h("p", {}),
    );
    const sc = el.body.querySelector<HTMLElement>(".mx-scroll");
    if (sc) sc.scrollLeft = left;
    if (keep && keep !== document.body && keep.isConnected) (keep as HTMLElement).focus?.();
    else if (keep && keep !== document.body && lostFocusIn) {
      // The control that had focus was rebuilt: the table's region takes it.
      el.body.querySelector<HTMLElement>(".mx-scroll, .mx-cards")?.focus?.();
    }
    for (const b of el.presets.querySelectorAll<HTMLButtonElement>("button[data-preset]"))
      b.setAttribute("aria-pressed", String(b.dataset.preset === table.preset));
    el.example.hidden = !table.example;
    if (!table.rows.length) {
      el.body.replaceChildren(
        h("p", { class: "mx-empty" }, "No papers yet. Paste your references above."),
      );
    }
  }

  /** One row's state, choices and cells refreshed; other rows, and any text being typed, are left alone. */
  function updateRow(r: Row) {
    const sel = `[data-row="${r.id}"]`;
    const spot = el.body.querySelector(`${sel}`);
    if (!spot) return;
    const fresh = phone.matches ? [card(r)] : rowViews(r, table.rows.indexOf(r));
    // Keep the notes boxes as they are (focus, cursor, selection): swap everything else.
    const oldNotes = [...el.body.querySelectorAll<HTMLTextAreaElement>(`${sel} textarea.mx-note`)];
    const newNotes = fresh.flatMap((n) => [
      ...n.querySelectorAll<HTMLTextAreaElement>("textarea.mx-note"),
    ]);
    const active = document.activeElement;
    const typing = oldNotes.find((n) => n === active);
    const sel0 = typing ? [typing.selectionStart, typing.selectionEnd] : null;
    const inPaper = !typing && !!active && spot.contains(active) && active !== document.body;
    oldNotes.forEach((old, i) => {
      if (!newNotes[i]) return;
      // The fresh box has the row's current name ("Purpose, Braun & Clarke, 2006").
      old.setAttribute("aria-label", newNotes[i].getAttribute("aria-label") ?? "");
      newNotes[i].replaceWith(old);
    });
    if (phone.matches) {
      spot.replaceWith(fresh[0]);
    } else {
      const absOld = el.body.querySelector(`[data-abs="${r.id}"]`);
      spot.replaceWith(fresh[0]);
      absOld?.replaceWith(fresh[1]);
    }
    // Moving a box blurs it: put the cursor back where it was. A button that was in the old cell is gone: go to More.
    if (typing) {
      typing.focus({ preventScroll: true });
      if (sel0?.[0] != null && sel0[1] != null) typing.setSelectionRange(sel0[0], sel0[1]);
    } else if (inPaper) {
      moreOf(fresh[0])?.focus();
    }
  }
  phone.addEventListener("change", renderAll);

  // ---- presets, own headings, open a saved file

  for (const b of el.presets.querySelectorAll<HTMLButtonElement>("button[data-preset]")) {
    b.addEventListener("click", () => {
      setColumns(
        table,
        PRESETS[b.dataset.preset as Exclude<PresetKey, "own">].cols,
        b.dataset.preset as PresetKey,
      );
      el.ownBox.hidden = true;
      renderAll();
      changed();
    });
  }
  q<HTMLButtonElement>(root, "#mx-own").addEventListener("click", () => {
    el.ownBox.hidden = !el.ownBox.hidden;
    if (!el.ownBox.hidden) el.ownInput.focus();
  });
  const applyOwn = () => {
    const names = parseHeadings(el.ownInput.value);
    if (!names.length) return;
    setColumns(table, names, "own");
    el.ownInput.value = "";
    el.ownBox.hidden = true;
    renderAll();
    changed();
  };
  q<HTMLButtonElement>(root, "#mx-own-apply").addEventListener("click", applyOwn);
  el.ownInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      applyOwn();
    }
  });
  q<HTMLButtonElement>(root, "#mx-add-row").addEventListener("click", () => {
    if (table.example) {
      table.rows = [];
      table.example = false;
    }
    if (table.rows.length >= LIMITS.rows) return toast(`The table holds ${LIMITS.rows} rows.`);
    const r = newRow("");
    r.state = "notfound";
    r.confirmed = true;
    table.rows.push(r);
    renderAll();
    changed();
    body().querySelector<HTMLElement>(`[data-row="${r.id}"] textarea`)?.focus();
  });
  q<HTMLButtonElement>(root, "#mx-clear-table").addEventListener("click", () => {
    snap();
    stopRun();
    table.rows = [];
    table.example = false;
    renderAll();
    changed();
    toast("Cleared the table.", true);
  });
  q<HTMLButtonElement>(root, "#mx-clear-example").addEventListener("click", () => {
    stopRun();
    table.rows = [];
    table.example = false;
    renderAll();
    changed();
    el.paste.focus();
  });
  q<HTMLButtonElement>(root, "#mx-open").addEventListener("click", () => el.file.click());
  el.file.addEventListener("change", async () => {
    const f = el.file.files?.[0];
    el.file.value = "";
    if (!f) return;
    if (f.size > 5_000_000) return alertText(["That file is too big to be a matrix saved here."]);
    const t = importCsv(await f.text());
    if (!t)
      return alertText([
        "That doesn't look like a matrix this page saved. Open the CSV it gave you.",
      ]);
    snap();
    stopRun();
    table = t;
    alertText([]);
    renderAll();
    changed();
    toast(`Opened ${t.rows.length} ${t.rows.length === 1 ? "paper" : "papers"}.`, true);
  });

  for (const b of root.querySelectorAll<HTMLButtonElement>("button[data-export]"))
    b.addEventListener("click", () => doExport(b.dataset.export as Format));
  for (const c of [el.noAbs, el.extra, el.noSrc]) c.addEventListener("change", updateExportNote);

  // ---- start

  try {
    const saved = loadSaved(localStorage);
    if (saved) {
      restorePending = saved.table;
      restoreRaw = saved.raw;
      el.restore.hidden = false;
      q<HTMLButtonElement>(root, "#mx-restore-yes").addEventListener("click", () => {
        // The table on screen goes to the Undo snapshot: restoring is never a one-way door.
        snap();
        stopRun();
        table = restorePending as Table;
        restorePending = null;
        restoreRaw = "";
        el.restore.hidden = true;
        try {
          localStorage.removeItem(PREV_KEY);
        } catch {
          /* nothing to remove */
        }
        renderAll();
        changed();
        save();
        toast("Restored your last table.", true);
      });
      q<HTMLButtonElement>(root, "#mx-restore-no").addEventListener("click", () => {
        restorePending = null;
        restoreRaw = "";
        el.restore.hidden = true;
        try {
          dropSaved(localStorage);
        } catch {
          /* nothing to remove */
        }
        el.saved.hidden = true;
        // What is on screen now, if it is the visitor's, is saved from here on.
        changed();
      });
    }
  } catch {
    // Storage blocked: nothing to restore, and nothing will be saved.
  }
  renderAll();
  updateExportNote();
  root.dataset.ready = "true";
}
