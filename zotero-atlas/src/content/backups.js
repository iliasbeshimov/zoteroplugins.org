/* global Zotero, window, document */
// The Backups tab of the Atlas window: the restore points, what changed since one, restoring,
// and where they're kept. Everything comes from Zotero.ZoteroAtlas.backups (bootstrap.js and
// backup.js); this file only draws it.
window.ZoteroAtlasBackups = ({ A, el, button, status }) => {
  const B = A.backups;
  const AC = A.activity; // what plugins change
  const $ = (id) => document.getElementById(id);
  let points = [];
  let job = null;
  let usage = null;
  let shown = false;
  let unwatch = null;
  let closeSheet = null;

  const size = (n) =>
    n >= 1e9
      ? `${(n / 1e9).toFixed(1)} GB`
      : n >= 1e6
        ? `${Math.round(n / 1e6)} MB`
        : `${Math.max(1, Math.round((n || 0) / 1e3))} KB`;
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || `${one}s`}`;

  function when(t) {
    const d = new Date(t);
    const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const day = new Date(d).setHours(0, 0, 0, 0);
    const today = new Date().setHours(0, 0, 0, 0);
    if (day === today) return `Today ${hm}`;
    if (today - day === 86400e3) return `Yesterday ${hm}`;
    return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${hm}`;
  }
  const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);

  function why(r) {
    const p = r?.plugin;
    switch (r?.kind) {
      case "first":
        return "first full backup";
      case "daily":
        return "daily";
      case "manual":
        return "made by you";
      case "install":
        return `before installing ${p?.name || "a plugin"}${p?.version ? ` ${p.version}` : ""}`;
      case "update":
        return `before updating ${p?.name || "a plugin"}${p?.from ? ` ${p.from} →` : ""}${p?.version ? ` ${p.version}` : ""}`;
      case "before-restore":
        return "just before a restore";
      default:
        return "";
    }
  }

  /** "Google Drive › Zotero Atlas Backups", or the path with the home folder as ~. */
  function where(path, clouds) {
    for (const c of clouds || []) {
      if (path.startsWith(c.path)) return `${c.name} › ${path.slice(c.path.length + 1)}`;
    }
    const home = B.homeDir();
    return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
  }

  // -------------------------------------------------------------------------------------------
  // The status card

  function bar(done, total) {
    const b = el("div", "bk-bar");
    const f = el("div", "bk-fill");
    f.style.width = `${total ? Math.min(100, Math.round((100 * done) / total)) : 0}%`;
    b.append(f);
    return b;
  }

  function jobLine(j) {
    const bits = [j.phase || ""];
    if (j.bytesTotal > 50e6) bits.push(`${size(j.bytes || 0)} of ${size(j.bytesTotal)}`);
    else if (j.total > 1)
      bits.push(`${(j.done || 0).toLocaleString()} of ${plural(j.total, "file")}`);
    return bits.filter(Boolean).join(" · ");
  }

  async function renderStatus() {
    const box = $("bk-status");
    box.textContent = "";
    const card = el("div", "box bk-card");
    box.append(card);
    const head = el("div", "bk-head");
    const text = el("div", "bk-text");
    head.append(text);
    card.append(head);
    if (!B.available()) {
      text.append(
        el("h2", "bk-title", "Restore points aren't available here"),
        el("p", "mnote", "This version of Zotero doesn't let Zotero Atlas make them."),
      );
      return;
    }
    if (!B.on()) {
      text.append(
        el("h2", "bk-title bad", "Restore points are off"),
        el(
          "p",
          "mnote",
          "Nothing is saved before plugins install or update. The restore points you have stay until they're 30 days old.",
        ),
      );
      const acts = el("div", "bk-acts");
      acts.append(button("Turn them on", "primary", () => setOn(true)));
      head.append(acts);
      return;
    }
    const st = B.status();
    const acts = el("div", "bk-acts");
    if (job) {
      text.append(el("h2", "bk-title", job.text));
      text.append(el("p", "mnote", jobLine(job)));
      card.append(bar(job.bytesTotal ? job.bytes : job.done, job.bytesTotal || job.total));
      text.append(el("p", "mnote", "You can keep working. Zotero Atlas tells you when it's done."));
      return;
    }
    const clouds = await B.cloudFolders().catch(() => []);
    const root = B.root();
    if (st.ok === false && st.code === "space") {
      text.append(
        el("h2", "bk-title bad", "Your PDFs aren't backed up yet"),
        el(
          "p",
          "mnote",
          `A backup needs ${size(st.need)} and there's ${size(st.free)} free in ${where(root, clouds)}. Choose a folder with more room, such as a cloud folder or another drive.`,
        ),
      );
      acts.append(button("Change folder…", "primary", openFolder));
    } else if (st.ok === false && points.length) {
      text.append(
        el("h2", "bk-title bad", "The last restore point couldn't be made"),
        el(
          "p",
          "mnote",
          `Zotero Atlas tries again later. Last good one: ${lower(when(points[0].made))}.`,
        ),
      );
      acts.append(
        button("Back up now", "primary", backUp),
        button("Change folder…", "", openFolder),
      );
    } else if (points.length) {
      const fell = points[0].fallback;
      text.append(
        el("h2", "bk-title good", "Your library is backed up"),
        el(
          "p",
          "mnote",
          `Last restore point ${lower(when(points[0].made))} · Kept in ${where(root, clouds)}${usage ? ` · ${size(usage)}` : ""}`,
        ),
      );
      if (fell) {
        text.append(
          el(
            "p",
            "mnote warn",
            "Your backup folder isn't available right now, so the newest restore points are on this computer. Zotero Atlas moves them there when it's back.",
          ),
        );
      }
      acts.append(
        button("Back up now", "primary", backUp),
        button("Change folder…", "", openFolder),
      );
    } else {
      text.append(
        el("h2", "bk-title", "No restore point yet"),
        el(
          "p",
          "mnote",
          "Zotero Atlas makes your first full backup a minute after Zotero starts, and one before any plugin installs or updates.",
        ),
      );
      acts.append(
        button("Back up now", "primary", backUp),
        button("Change folder…", "", openFolder),
      );
    }
    head.append(acts);
  }

  async function backUp() {
    const r = await B.make();
    if (r) status(`Restore point made: ${lower(when(r.made))}.`);
    await refresh();
  }

  async function setOn(on) {
    B.set(on);
    await refresh();
  }

  // -------------------------------------------------------------------------------------------
  // The list

  function renderList() {
    const box = $("bk-list");
    box.textContent = "";
    if (!points.length) {
      box.append(el("p", "mnote", "None yet."));
      return;
    }
    for (const p of points) {
      const row = el("div", "bk-row");
      const t = el("div", "bk-when");
      t.append(el("strong", "", when(p.made)), el("span", "muted", ` · ${why(p.reason)}`));
      if (p.fallback) t.append(el("span", "muted", " · on this computer for now"));
      const acts = el("div", "bk-row-acts");
      acts.append(
        button("See what changed", "linkish", () => showChanges(p)),
        button("Restore…", "", () => confirmRestore(p)),
      );
      row.append(t, acts);
      box.append(row);
    }
  }

  // -------------------------------------------------------------------------------------------
  // What plugins changed

  const MONTH = 30 * 86400e3;

  async function renderActivity() {
    const box = $("bk-activity");
    box.textContent = "";
    $("bk-act-onoff").hidden = !AC?.available();
    if (!AC?.available()) {
      box.append(el("p", "mnote", "This version of Zotero doesn't let Zotero Atlas see this."));
      return;
    }
    $("bk-act-onoff").textContent = AC.on()
      ? "Stop noting what plugins change"
      : "Note what plugins change";
    if (!AC.on()) {
      box.append(el("p", "mnote", "Off: Zotero Atlas isn't noting what plugins change."));
      return;
    }
    const sums = AC.summarize(await AC.since(Date.now() - MONTH));
    if (!sums.length) {
      box.append(el("p", "mnote", "No plugin has changed your library in the last 30 days."));
      return;
    }
    const quiet = AC.quiet();
    for (const sum of sums) {
      const row = el("div", "bk-row");
      const t = el("div", "bk-when");
      t.append(el("strong", "", sum.name), el("span", "muted", ` · ${sum.text}`));
      const sub = el("div", "mnote", `Last ${lower(when(sum.to))}`);
      if (quiet[sum.plugin]) {
        sub.append(" · alerts off · ");
        const on = el("a", "", "Turn them back on");
        on.href = "#";
        on.addEventListener("click", (ev) => {
          ev.preventDefault();
          AC.unquiet(sum.plugin);
          renderActivity();
        });
        sub.append(on);
      }
      t.append(sub);
      const acts = el("div", "bk-row-acts");
      acts.append(button("See the changes", "linkish", () => showPlugin(sum)));
      row.append(t, acts);
      box.append(row);
    }
  }

  const field = (f) => {
    const n = AC.fieldName(f);
    return n.charAt(0).toUpperCase() + n.slice(1);
  };

  /** Item · Field · Before · Now, a row per change (the newest first), `limit` at first. */
  function changeTable(records, limit = 8) {
    const rows = [];
    for (const r of [...records].reverse()) {
      const item = r.op === "sql" ? `Zotero's database (${r.table || "?"})` : r.title || r.key;
      // Before: null where there's no field (or Zotero didn't keep it), shown blank.
      if (r.op === "save") {
        for (const [f, [before, now]] of Object.entries(r.fields || {}))
          rows.push([item, field(f), before, now, now === "" ? "bad" : "", r]);
      } else if (r.op === "add") rows.push([item, "", null, "added", "", r]);
      else if (r.op === "trash") rows.push([item, "", null, "moved to the trash", "", r]);
      else if (r.op === "delete")
        rows.push([item, r.file ? "File" : "", r.file || null, "deleted for good", "bad", r]);
      else
        rows.push([
          item,
          "",
          null,
          r.verb === "DELETE" ? "deleted rows directly" : "written directly",
          r.verb === "DELETE" ? "bad" : "",
          r,
        ]);
    }
    // What can't be got back without a restore first (deleted for good, emptied), then newest first.
    rows.sort((a, b) => (b[4] === "bad") - (a[4] === "bad"));
    const wrap = el("div", "bk-changes");
    const grid = el("div", "bk-table");
    const head = ["Item", "Field", "Before", "Now"];
    const draw = (n) => {
      grid.textContent = "";
      for (const h of head) grid.append(el("div", "bk-th", h));
      for (const [item, f, before, now, cls, r] of rows.slice(0, n)) {
        grid.append(
          el("div", "", item),
          el("div", "", f),
          el("div", "muted", before === null ? "" : before === "" ? "(empty)" : before),
        );
        const cell = el("div", cls, now === "" ? "(empty)" : now);
        if (r.rescued) {
          cell.append(" · ");
          const a = el("a", "", "Show the kept copy");
          a.href = "#";
          a.addEventListener("click", (ev) => {
            ev.preventDefault();
            AC.reveal(r.rescued);
          });
          cell.append(a);
        }
        grid.append(cell);
      }
    };
    draw(limit);
    wrap.append(grid);
    if (rows.length > limit) {
      const more = el("p", "mnote", `and ${(rows.length - limit).toLocaleString()} more · `);
      const a = el("a", "", "Show all");
      a.href = "#";
      a.addEventListener("click", (ev) => {
        ev.preventDefault();
        draw(Math.min(rows.length, 2000));
        more.textContent =
          rows.length > 2000 ? `and ${(rows.length - 2000).toLocaleString()} more` : "";
      });
      more.append(a);
      wrap.append(more);
    }
    return wrap;
  }

  /** One plugin's changes, in a card: red when it deleted something for good. */
  function pluginCard(sum, open) {
    const d = el("details", `bk-plugin${sum.deleted || sum.sqlDeletes ? " bad" : ""}`);
    if (open) d.open = true;
    const span =
      sum.from === sum.to
        ? lower(when(sum.from))
        : `${lower(when(sum.from))} – ${lower(when(sum.to)).replace(/^today |^yesterday /, "")}`;
    const s = el("summary", "");
    s.append(
      el("strong", "", `${sum.name} · ${plural(sum.changes, "change")} · ${span}`),
      el("span", "", sum.text),
    );
    d.append(s, changeTable(sum.records));
    return d;
  }

  /** A plugin's changes over the last 30 days, and the restore point from before them. */
  async function showPlugin(sum) {
    const s = sheet(`What ${sum.name} changed`);
    s.box.classList.add("wide");
    s.box.append(
      el("h2", "", `What ${sum.name} changed`),
      el(
        "p",
        "muted",
        `${sum.text.charAt(0).toUpperCase()}${sum.text.slice(1)}, from ${lower(when(sum.from))} to ${lower(when(sum.to))}.`,
      ),
      changeTable(sum.records, 50),
    );
    const before = points.find((p) => p.made <= sum.from);
    s.box.append(
      el(
        "p",
        "muted",
        before
          ? `To undo all of it, restore to ${lower(when(before.made))}, the last restore point before it. That also undoes everything else since then: see what changed first.`
          : "There's no restore point from before these changes.",
      ),
      acts(
        button("Close", before ? "" : "primary", s.close),
        before &&
          button(`See what changed since ${lower(when(before.made))}`, "primary", () =>
            showChanges(before, sum.plugin),
          ),
      ),
    );
  }

  /** "See what changed" in a plugin's alert. */
  async function wanted() {
    const w = AC?.takeWanted?.();
    if (!w) return;
    if (!points.length) points = await B.points().catch(() => []);
    const before = points.find((p) => p.made <= w.from);
    if (before) return showChanges(before, w.plugin);
    const sum = AC.summarize((await AC.since(w.from)).filter((r) => r.plugin === w.plugin))[0];
    if (sum) showPlugin(sum);
  }

  // -------------------------------------------------------------------------------------------
  // Sheets

  function sheet(label) {
    closeSheet?.();
    const back = el("div", "sheet-back");
    const box = el("div", "sheet bk-sheet");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", label);
    back.append(box);
    $("sheet").after(back);
    let closable = true;
    const close = () => {
      if (!closable) return false;
      back.remove();
      closeSheet = null;
      return true;
    };
    closeSheet = close;
    back.addEventListener("click", (ev) => {
      if (ev.target === back) close();
    });
    box.addEventListener("keydown", (ev) => {
      if (ev.key !== "Tab") return;
      const f = [...box.querySelectorAll("button:not(:disabled), a[href], input")];
      const k = f.indexOf(document.activeElement);
      const j = ev.shiftKey ? (k <= 0 ? f.length - 1 : k - 1) : k === f.length - 1 ? 0 : k + 1;
      ev.preventDefault();
      f[j]?.focus();
    });
    return {
      box,
      close,
      lock: (v) => {
        closable = !v;
      },
    };
  }
  const acts = (...b) => {
    const a = el("div", "sheet-act");
    a.append(...b.filter(Boolean));
    return a;
  };

  // What changed since a point: each plugin's changes first, then everything else.
  async function showChanges(p, focus) {
    const s = sheet("What changed");
    s.box.classList.add("wide");
    s.box.append(
      el("h2", "", `What changed since ${lower(when(p.made))}`),
      el("p", "muted", "Comparing with the restore point…"),
    );
    let c;
    try {
      c = await B.changesSince(p.path);
    } catch (e) {
      s.box.lastChild.textContent = `It couldn't be compared: ${e.message || e}`;
      s.box.append(acts(button("Close", "primary", s.close)));
      return;
    }
    s.box.lastChild.remove();
    s.box.append(el("p", "muted", `Compared with the restore point made ${why(p.reason)}.`));
    const files = c.files || { missing: [], changed: [], added: [] };
    const pdfs = files.missing.length + files.changed.length;
    const tiles = el("div", "bk-tiles");
    for (const [n, label] of [
      [c.changed.length, c.changed.length === 1 ? "item changed" : "items changed"],
      [c.deleted.length, c.deleted.length === 1 ? "item deleted" : "items deleted"],
      [c.added.length, c.added.length === 1 ? "item added" : "items added"],
      [pdfs, "files changed or missing"],
    ]) {
      const t = el("div", "bk-tile");
      t.append(el("strong", "", n.toLocaleString()), el("span", "", label));
      tiles.append(t);
    }
    s.box.append(tiles);
    const sums = AC?.available() ? AC.summarize(await AC.since(p.made)) : [];
    const theirs = new Set(sums.flatMap((x) => x.keys));
    for (const x of sums)
      s.box.append(pluginCard(x, focus ? x.plugin === focus : sums.length === 1));
    const others = (keys) => keys.filter((k) => !theirs.has(k));
    // storage/<key>/…: the files of an attachment a plugin deleted are that plugin's doing.
    const otherFiles = (paths) => paths.filter((f) => !theirs.has(f.split("/")[1]));
    const otherCount =
      others(c.deleted).length +
      others(c.trashed).length +
      others(c.changed).length +
      others(c.added).length +
      otherFiles(files.missing).length +
      otherFiles(files.changed).length +
      otherFiles(files.added).length;
    if (sums.length && otherCount) {
      const h = el("div", "bk-other-h");
      h.append(
        el("strong", "", `Other changes · ${otherCount.toLocaleString()}`),
        el(
          "span",
          "muted",
          "made by you, by Zotero or sync, or by a plugin Zotero Atlas couldn't trace",
        ),
      );
      s.box.append(h);
    }
    const title = (k) => c.titles?.[k] || k;
    const base = (r) => r.split("/").pop();
    const group = (head, all, render) => {
      const keys = render === base ? otherFiles(all) : others(all);
      if (!keys.length) return;
      const d = el("details", "bk-group");
      d.append(el("summary", "", `${head} · ${keys.length.toLocaleString()}`));
      const ul = el("ul", "bk-items");
      for (const k of keys.slice(0, 200)) ul.append(el("li", "", render(k)));
      if (keys.length > 200)
        ul.append(el("li", "muted", `and ${(keys.length - 200).toLocaleString()} more`));
      d.append(ul);
      s.box.append(d);
    };
    group("Deleted", c.deleted, title);
    group("Moved to the trash", c.trashed, title);
    group("Changed", c.changed, title);
    group("Added", c.added, title);
    group("Files changed", files.changed, base);
    group("Files missing", files.missing, base);
    group("Files added", files.added, base);
    if (!c.changed.length && !c.deleted.length && !c.added.length && !pdfs && !files.added.length) {
      s.box.append(el("p", "", "Nothing in your library has changed since then."));
    } else {
      s.box.append(
        el(
          "p",
          "muted",
          "Restoring undoes all of this, including your own edits since then. Zotero Atlas keeps your library as it is now, so you can undo the restore.",
        ),
      );
    }
    s.box.append(
      acts(
        button("Close", "", s.close),
        // From a plugin's changes: that plugin stays off after the restart, so it can't do it
        // again (the bar after the restart has "Turn it back on").
        button(`Restore to ${lower(when(p.made))}…`, "primary", () =>
          confirmRestore(p, focus ? { culprit: focus } : {}),
        ),
      ),
    );
  }

  // Asked first, with what it will do.
  async function confirmRestore(p, opts = {}) {
    const s = sheet("Restore");
    const plan = await B.plan(p.path, opts).catch(() => null);
    const at = lower(when(p.made));
    s.box.append(el("h2", "", `Put Zotero back to ${at}?`));
    if (plan?.tooNew) {
      s.box.append(
        el(
          "p",
          "note bad",
          `This restore point was made with Zotero ${plan.zotero}. Update Zotero first, then restore.`,
        ),
        acts(button("Close", "primary", s.close)),
      );
      return;
    }
    const ul = el("ul", "bk-plan");
    const li = (t) => ul.append(el("li", "", t));
    li(
      `Everything added or changed after ${at.replace(/^(today|yesterday) /, "")} is undone: items, notes, highlights, PDFs, plugins and their settings.`,
    );
    if (plan?.newer.length) {
      li(
        `${plan.newer.join(", ")}, installed since, ${plan.newer.length === 1 ? "is" : "are"} turned off.`,
      );
    }
    for (const v of plan?.versions || []) li(`${v.name} goes back to ${v.to} (now ${v.from}).`);
    if (plan?.culprit) {
      li(
        `${plan.culprit} stays turned off after the restart, so it can't make these changes again. You can turn it back on afterwards.`,
      );
    }
    if (plan?.back.length)
      li(`${plan.back.join(", ")} ${plan.back.length === 1 ? "comes" : "come"} back.`);
    li("Zotero restarts. It takes about a minute, longer with many PDFs to put back.");
    if (plan?.sync) {
      li(
        "Your online library is updated to match. Changes made on your other computers since then are undone too.",
      );
    }
    s.box.append(
      ul,
      el("p", "muted", "Your library as it is right now is kept, so you can undo this."),
    );
    const go = button("Restore", "primary", () => runRestore(s, p, opts));
    s.box.append(acts(button("Cancel", "", s.close), go));
    go.focus();
  }

  const STEPS = [
    ["Stopping sync", /^Stopping sync/],
    ["Keeping your library as it is now, so you can undo", /^Keeping/],
    ["Turning plugins off", /^Turning plugins off/],
    ["Putting back files", /^Putting back \d/],
    ["Putting back settings and plugins", /^Putting back (settings|plugins)/],
    ["Putting back items, notes and highlights", /^Putting back items/],
    ["Restarting Zotero", /^Restarting/],
  ];

  async function runRestore(s, p, opts) {
    s.lock(true);
    s.box.textContent = "";
    s.box.append(
      el("h2", "", `Restoring Zotero to ${lower(when(p.made))}`),
      el(
        "p",
        "muted",
        "Please don't quit Zotero. If the computer turns off, Zotero Atlas finishes the job when Zotero next starts.",
      ),
    );
    const ol = el("ol", "bk-steps");
    const lis = STEPS.map(([t]) => {
      const l = el("li", "", t);
      ol.append(l);
      return l;
    });
    const detail = el("p", "mnote");
    const meter = bar(0, 1);
    s.box.append(ol, meter, detail);
    let at = 0;
    const off = B.watch((j) => {
      if (j?.kind !== "restore") return;
      const i = STEPS.findIndex(([, re]) => re.test(j.phase || ""));
      if (i >= 0) at = Math.max(at, i);
      lis.forEach((l, k) => {
        l.className = k < at ? "done" : k === at ? "now" : "";
      });
      if (at === 3) {
        meter.firstChild.style.width = `${j.bytesTotal ? Math.round((100 * j.bytes) / j.bytesTotal) : j.total ? Math.round((100 * j.done) / j.total) : 0}%`;
        detail.textContent = jobLine(j);
      } else {
        meter.firstChild.style.width = `${Math.round((100 * at) / (STEPS.length - 1))}%`;
        detail.textContent = "";
      }
    });
    try {
      await B.restore(p.path, opts);
    } catch (e) {
      off?.();
      s.lock(false);
      const msg =
        e?.atlas?.code === "space"
          ? `There isn't room to keep your library as it is now (needs ${size(e.atlas.need)}, ${size(e.atlas.free)} free), so nothing was changed.`
          : e?.atlas?.code === "newer"
            ? `This restore point was made with Zotero ${e.atlas.zotero}. Update Zotero first.`
            : e?.atlas?.code === "incomplete"
              ? `Part of this restore point isn't on this computer yet (${e.atlas.missing} file${e.atlas.missing === 1 ? "" : "s"}). If your backups are in a cloud folder, let it finish syncing, then try again. Nothing was changed.`
              : `The restore stopped: ${e?.message || e}. If anything was changed, Zotero Atlas finishes or undoes it when Zotero next starts.`;
      s.box.append(el("p", "note bad", msg), acts(button("Close", "primary", s.close)));
    }
  }

  // Where restore points are kept.
  async function openFolder() {
    const s = sheet("Where to keep backups");
    s.box.append(el("h2", "", "Where should Zotero Atlas keep your backups?"));
    const clouds = await B.cloudFolders().catch(() => []);
    const need = usage || 0;
    let pick = null;
    const opts = el("div", "bk-opts");
    const go = button("Use this folder", "primary", async () => {
      if (!pick) return;
      s.close();
      try {
        await B.moveTo(pick.path);
        status(`Your backups are now in ${pick.label}.`);
      } catch (e) {
        status(
          e?.atlas?.code === "space"
            ? `Not moved: there's ${size(e.atlas.free)} free there and the backups need ${size(e.atlas.need)}.`
            : e?.atlas?.code === "inside"
              ? "Not moved: that folder is inside the Zotero data folder or the backups themselves."
              : `Not moved: ${e?.message || e}`,
        );
      }
      await refresh();
    });
    go.disabled = true;
    const option = (label, sub, path, extra) => {
      const b = el("button", "bk-opt");
      b.type = "button";
      b.append(el("strong", "", label), el("span", "muted", sub));
      if (extra) b.append(el("span", "mnote warn", extra));
      b.addEventListener("click", () => {
        for (const o of opts.children) o.classList.remove("on");
        b.classList.add("on");
        pick = { path, label };
        go.disabled = false;
        go.textContent = `Use ${label}`;
      });
      opts.append(b);
      return b;
    };
    const root = B.root();
    option(
      "On this computer",
      // A Mac copies files as clones: no space used until one of them changes.
      `${Zotero.isMac ? "Fastest, and takes no extra space until files change." : "Fastest."} Doesn't help if the computer breaks or is lost.`,
      B.defaultRoot(),
    );
    opts.append(el("p", "bk-group-h", "In a cloud folder: survives the computer breaking"));
    for (const c of clouds) {
      const free = B.freeSpace(c.path);
      option(
        c.name,
        `${c.path}${Number.isFinite(free) ? ` · ${size(free)} free on this disk` : ""}`,
        `${c.path}${c.path.includes("\\") ? "\\" : "/"}Zotero Atlas Backups`,
        c.name.startsWith("Google Drive")
          ? 'If Google Drive is set to "Mirror files", it also keeps a copy on this computer. To free space here, choose "Stream files" in its settings.'
          : c.name === "OneDrive" || c.name === "iCloud Drive"
            ? "To free space here, let it keep files online only (it downloads them when Zotero Atlas needs them)."
            : null,
      );
    }
    if (!clouds.length)
      opts.append(
        el(
          "p",
          "mnote",
          "No Google Drive, iCloud Drive, OneDrive or Dropbox folder found on this computer.",
        ),
      );
    opts.append(el("p", "bk-group-h", "Somewhere else"));
    const other = option(
      "Another folder…",
      "An external disk, a network drive or any other folder. If it isn't there when Zotero Atlas needs it, restore points go on this computer until it's back.",
      null,
    );
    other.addEventListener("click", async () => {
      const f = await B.pickFolder(window, "Keep backups in this folder");
      if (!f) return;
      if (B.insideData(f)) {
        status("That folder is inside the Zotero data folder. Choose another.");
        return;
      }
      pick = {
        path: `${f}${f.includes("\\") ? "\\" : "/"}Zotero Atlas Backups`,
        label: f.split(/[\\/]/).pop() || f,
      };
      go.disabled = false;
      go.textContent = `Use ${pick.label}`;
    });
    s.box.append(
      el("p", "muted", `Now: ${where(root, clouds)}`),
      opts,
      el(
        "p",
        "mnote",
        `Your backups need about ${size(need)} now, plus a little for each restore point (only changed files are added). Free plans: Google Drive 15 GB shared with Gmail and Photos, OneDrive 5 GB, iCloud 5 GB, Dropbox 2 GB.`,
      ),
      el(
        "p",
        "mnote",
        "Your backups go only to the folder you pick. Zotero Atlas never uploads your library anywhere itself.",
      ),
      acts(button("Cancel", "", s.close), go),
    );
  }

  // A new computer: restore from the backup folder another computer used.
  async function fromFolder() {
    const f = await B.pickFolder(
      window,
      "The Zotero Atlas Backups folder from your other computer",
    );
    if (!f) return;
    const comps = await B.computersIn(f).catch(() => []);
    const s = sheet("Restore from a backup folder");
    s.box.append(el("h2", "", "Restore from a backup folder"));
    if (!comps.length) {
      s.box.append(
        el(
          "p",
          "",
          "There are no restore points in that folder. Choose the folder called Zotero Atlas Backups (in a cloud folder it may still be downloading).",
        ),
        acts(button("Close", "primary", s.close)),
      );
      return;
    }
    s.box.append(
      el(
        "p",
        "muted",
        "Puts this Zotero back to one of them: items, notes, PDFs, plugins and their settings. What's in this Zotero now is kept as a restore point first.",
      ),
    );
    for (const c of comps) {
      s.box.append(el("p", "bk-group-h", c.name));
      for (const p of c.points.slice(0, 5)) {
        const row = el("div", "bk-row");
        const t = el("div", "bk-when");
        t.append(
          el("strong", "", when(p.made)),
          el(
            "span",
            "muted",
            ` · ${why(p.reason)}${p.counts?.items ? ` · ${plural(p.counts.items, "item")}` : ""}`,
          ),
        );
        row.append(
          t,
          button("Restore…", "", () => {
            s.close();
            confirmRestore(p, { newComputer: true });
          }),
        );
        s.box.append(row);
      }
    }
    s.box.append(acts(button("Close", "", s.close)));
  }

  // -------------------------------------------------------------------------------------------

  async function refresh() {
    if (!shown) return;
    job = B.status().busy;
    points = await B.points().catch(() => []);
    usage = await Promise.resolve(B.usage?.()).catch(() => null);
    await renderStatus();
    renderList();
    $("bk-onoff").textContent = B.on() ? "Turn restore points off" : "Turn restore points on";
    await renderActivity().catch(() => {});
  }

  let painting = null;
  function onJob(j) {
    job = j && j.kind !== "restore" ? j : null;
    // Repaint the card while a job runs (cheap), the whole tab once it ends.
    if (painting) return;
    painting = window.setTimeout(() => {
      painting = null;
      if (!shown) return;
      if (job) renderStatus();
      else refresh();
    }, 200);
  }

  function init() {
    $("bk-onoff").addEventListener("click", (ev) => {
      ev.preventDefault();
      setOn(!B.on());
    });
    $("bk-new").addEventListener("click", (ev) => {
      ev.preventDefault();
      fromFolder();
    });
    $("bk-act-onoff").addEventListener("click", async (ev) => {
      ev.preventDefault();
      await AC.set(!AC.on());
      renderActivity();
    });
    window.zoteroAtlasBackups = { wanted: () => shown && wanted() };
    unwatch = B.watch(onJob) || null;
    window.addEventListener("unload", () => unwatch?.(), { once: true });
  }

  return {
    init,
    show() {
      shown = true;
      refresh().then(wanted);
    },
    hide() {
      shown = false;
    },
    escape() {
      return closeSheet ? closeSheet() !== false : false;
    },
  };
};
