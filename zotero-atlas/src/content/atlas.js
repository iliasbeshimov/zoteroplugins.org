/* global Zotero, window, document */
// The Zotero Atlas window: the catalogue, and the plugins installed here. Everything it knows
// comes from Zotero.ZoteroAtlas (bootstrap.js); this file only draws it.
(() => {
  const A = Zotero.ZoteroAtlas;
  const CHIP = {
    blocked: ["Blocked by Zotero", "red"],
    advisory: ["Known security problem", "red"],
    held: ["Update held", "amber"],
    "worse-update": ["Worse update offered", "amber"],
    "grade-drop": ["Grade dropped", "amber"],
    "disabled-fix": ["Turned off by Zotero", "amber"],
    stuck: ["Not updated", "amber"],
  };

  const zv = Zotero.version;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const link = (text, url) => {
    const a = el("a", "", text);
    a.href = "#";
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      A.openPage(url);
    });
    return a;
  };
  const button = (text, cls, fn) => {
    const b = el("button", cls || "", text);
    b.type = "button";
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await fn(b);
      } finally {
        if (b.isConnected) b.disabled = false;
      }
    });
    return b;
  };
  /** A switch: on or off, saved as it's flipped. `fn(on)` returning false puts it back. */
  const toggle = (label, on, fn) => {
    const s = el("input", "sw");
    s.type = "checkbox";
    s.setAttribute("role", "switch");
    if (label) s.setAttribute("aria-label", label);
    s.checked = on;
    s.addEventListener("change", async () => {
      const want = s.checked;
      let ok = false;
      try {
        ok = (await fn(want)) !== false;
      } catch (e) {
        Zotero.logError(e);
      }
      if (!ok && s.checked === want) s.checked = !want;
    });
    return s;
  };
  /** The bin: says "Remove…" beside it when pointed at or focused. */
  const bin = (label, fn) => {
    const b = button("", "bin", fn);
    b.setAttribute("aria-label", label);
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", "M2.5 4h11M6 4V2.5h4V4M4 4l.6 9.5h6.8L12 4M6.6 6.7v4.2M9.4 6.7v4.2");
    svg.append(p);
    b.append(svg);
    return b;
  };
  /** The lists are drawn again after every change: put the keyboard back where it was. */
  const focusKey = () => document.activeElement?.dataset?.focus || "";
  const refocus = (key) => {
    if (!key || focusKey() === key) return;
    [...document.querySelectorAll("[data-focus]")]
      .find((x) => x.dataset.focus === key && x.getClientRects().length)
      ?.focus({ preventScroll: true });
  };
  const num = (n) =>
    n === null || n === undefined
      ? ""
      : n >= 1000
        ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`
        : String(n);
  const date = (iso) => (iso ? new Date(iso).toLocaleDateString() : "");
  const ago = (t) => {
    if (!t) return "";
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 2) return "just now";
    if (m < 60) return `${m} minutes ago`;
    const h = Math.round(m / 60);
    if (h < 36) return `${h} hour${h === 1 ? "" : "s"} ago`;
    return `${Math.round(h / 24)} days ago`;
  };

  let data = null; // the catalogue
  let rv = null; // the latest review of installed plugins
  let byId = new Map(); // addon ID → review item
  let tab = "find";
  let backups = null; // the Backups tab (backups.js)

  function status(text) {
    $("status").textContent = text;
  }

  /** A grade. With `slug`, a click opens the plugin's page in Find plugins (Your plugins). */
  function gradePill(g, listed = true, slug = null) {
    if (!listed) {
      const p = el("span", "grade g-none", "Not listed");
      p.title = "Not on zoteroplugins.org, so Zotero Atlas can't check it or hold its updates";
      return p;
    }
    const cls = `grade g-${g === "–" ? "none" : g}`;
    const text = g === "–" ? "?" : g;
    if (slug) {
      const a = pageLink(text, slug);
      a.className = cls;
      a.title =
        g === "–"
          ? "Not graded yet. Open its page"
          : `Zotero Plugins grade ${g}. Open its page for the findings`;
      return a;
    }
    const pill = el("span", cls, text);
    if (g !== "–") pill.title = `Zotero Plugins grade ${g}`;
    return pill;
  }

  function installedFor(entry) {
    return entry.id ? byId.get(entry.id) : undefined;
  }

  /** Find plugins: Discover, results, a plugin's page, packs (find.js). */
  let find = null;
  const renderFind = () => find?.render();

  /** A plugin's name that opens its page in Find plugins. */
  function pageLink(text, slug) {
    const a = el("a", "", text);
    a.href = "#";
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      showTab("find");
      find?.showPlugin(slug);
    });
    return a;
  }

  // -------------------------------------------------------------------------------------------
  // Your plugins

  const SENT =
    "Sent to zoteroatlas.com when you click Post: the plugin and version, your stars and review, " +
    "your Zotero version and operating system, and a scrambled ID for this Zotero, so rating " +
    "again replaces your rating. Never your library, your Zotero account or your email. We never " +
    "store your IP address: a scrambled code made from it is kept for 30 days to catch fake reviews.";

  /**
   * Five star buttons, as a radio group. `onPick(n)` runs on a click; `stars` is how many show
   * filled. Returns the group and a way to repaint it.
   */
  function starGroup(target, stars, onPick) {
    const group = el("div", "stars");
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", `Your rating of ${target.name} ${target.version}`);
    const buttons = [];
    const paint = (n) =>
      buttons.forEach((b, i) => {
        b.classList.toggle("on", i < n);
        b.textContent = i < n ? "★" : "☆";
        b.setAttribute("aria-checked", String(i + 1 === n));
      });
    for (let n = 1; n <= 5; n++) {
      const b = el("button", "star", "★");
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-label", `${n} star${n === 1 ? "" : "s"}`);
      b.addEventListener("click", () => onPick(n));
      buttons.push(b);
      group.append(b);
    }
    paint(stars);
    return { group, paint };
  }

  /**
   * Stars and an optional review for one installed (or recently removed) version. Closed, it's a
   * "Rate 1.2.0" link; with `ask`, it's five stars, and a click on one opens the review with that
   * many chosen.
   */
  function rateBox(target, ask = false) {
    const box = el("div", "rate");
    const closed = () => {
      box.textContent = "";
      if (ask) {
        const row = el("div", "ask-stars");
        row.append(
          starGroup(target, 0, (n) => form(n)).group,
          el("span", "note", "Click a star to rate it. Nothing is sent until you click Post."),
        );
        box.append(row);
        return;
      }
      const mine = A.ratings.rated(target.slug, target.version);
      const open = el(
        "button",
        "linkish",
        mine
          ? `You rated ${target.version} ${"★".repeat(mine.stars)}. Change your rating`
          : `Rate ${target.version}`,
      );
      open.type = "button";
      open.addEventListener("click", () => form(mine?.stars ?? 0));
      box.append(open);
    };
    const form = (start) => {
      box.textContent = "";
      let stars = start;
      const sg = starGroup(target, stars, (n) => {
        stars = n;
        sg.paint(n);
      });
      const text = document.createElement("textarea");
      text.rows = 3;
      text.maxLength = 1000;
      text.placeholder = "A review, if you'd like: what you used it for, what worked, what didn't";
      text.setAttribute("aria-label", "Your review (optional)");
      const msg = el("p", "note");
      const post = el("button", "primary", "Post");
      post.type = "button";
      const cancel = el("button", "", "Cancel");
      cancel.type = "button";
      cancel.addEventListener("click", closed);
      post.addEventListener("click", async () => {
        if (!stars) {
          msg.textContent = "Choose from one to five stars first.";
          return;
        }
        post.disabled = true;
        msg.textContent = "Sending…";
        const r = await A.ratings.rate({ ...target, stars, text: text.value }, window);
        if (!r.ok) {
          post.disabled = false;
          msg.textContent = r.message;
          return;
        }
        if (ask) {
          box.textContent = "";
          box.append(el("p", "note done", r.message));
          return;
        }
        closed();
        box.prepend(el("p", "note", r.message));
      });
      const act = el("div", "rate-actions");
      act.append(post, cancel);
      box.append(
        sg.group,
        text,
        el(
          "p",
          "note",
          "Public, shown as “Zotero Atlas user” with your Zotero version. Links are removed.",
        ),
        act,
        msg,
        el("p", "note fine", SENT),
      );
      if (ask) text.focus();
    };
    closed();
    return box;
  }

  /** "in use for 3 weeks", or "3 weeks or more" for one that was there before Atlas. */
  function inUse(i) {
    const days = (Date.now() - i.since) / 86400000;
    const span =
      days < 60
        ? `${Math.max(1, Math.floor(days / 7))} weeks`
        : `${Math.floor(days / 30.4)} months`;
    return `in use for ${span}${i.early ? " or more" : ""}`;
  }

  /** How is it working? Five stars on the card; "Not now" and Atlas doesn't ask again. */
  function askCard(i) {
    const card = el("div", "card ask");
    const head = el("div", "card-head");
    const name = pageLink(i.entry.name, i.entry.slug);
    name.className = "card-name";
    head.append(
      name,
      el("span", "card-ver", `${i.addon.version} · ${inUse(i)}`),
      el("span", "spacer"),
    );
    const later = el("button", "linkish", "Not now");
    later.type = "button";
    later.addEventListener("click", () => A.ratings.later(i.entry.slug));
    head.append(later);
    card.append(
      head,
      rateBox(
        {
          slug: i.entry.slug,
          addon: i.addon.id,
          version: i.addon.version,
          name: i.entry.name,
        },
        true,
      ),
    );
    return card;
  }

  const nameOf = (i) => i.entry?.name || i.addon.name;

  /** One thing that needs you: a card with what happened and what you can do. */
  function needCard(i, al) {
    const card = el("div", `card level-${al.level}`);
    const head = el("div", "card-head");
    head.append(el("b", "card-name", nameOf(i)));
    if (al.flag === "held" && al.held)
      head.append(
        el("span", "card-ver", `${al.held.from || i.addon.version} → ${al.held.version}`),
      );
    else head.append(el("span", "card-ver", i.addon.version));
    const chip = CHIP[al.flag];
    if (chip) head.append(el("span", `chip ${chip[1]}`, chip[0]));
    head.append(el("span", "spacer"));
    if (i.entry && al.flag === "held") head.append(link("Releases", `${i.entry.repo}/releases`));
    card.append(head, el("p", "card-text", al.text));
    const act = el("div", "card-actions");
    const done = (r) => {
      if (r && r.ok === false && r.message) Zotero.alert(window, "Zotero Atlas", r.message);
    };
    if (al.off) act.append(button("Turn it off", "danger", () => A.decide.off(i.addon.id)));
    if (al.off && i.addon.canRemove) act.append(button("Remove…", "", (b) => removeSheet(i, b)));
    if (al.url) act.append(button("What we know", "", () => A.openPage(al.url)));
    if (al.flag === "held") {
      // An update whose file is itself a known security problem: nothing to let through.
      if (!al.paused) act.append(button("Update anyway", "", () => A.decide.update(i.addon.id)));
      act.append(
        button(`Keep ${al.held?.from || i.addon.version}`, "primary", () =>
          A.decide.keep(i.addon.id),
        ),
      );
      act.prepend(
        el(
          "span",
          "card-note",
          `Held since ${new Date(al.held?.at || Date.now()).toLocaleDateString()}. Without Atlas, Zotero would have installed it.`,
        ),
      );
    }
    if (al.flag === "worse-update")
      act.append(
        button("Hold updates until they're checked", "primary", () => A.updates.set("hold")),
      );
    if (al.flag === "grade-drop" && i.entry)
      act.append(button("See why", "", () => A.openPage(i.entry.page)));
    if (al.install)
      act.append(
        button(`Install ${al.install.entry.version}`, "primary", async () => {
          done(await A.install(al.install.entry, al.install.build, window));
        }),
      );
    if (act.childNodes.length) card.append(act);
    return card;
  }

  /** "Go back to 9.0.76?" asked in place, then done. */
  function goBack(i, rowEl) {
    const ask = el("div", "confirm");
    ask.append(
      el(
        "span",
        "",
        `Go back to ${i.back.version}? Atlas installs the ${i.back.version} file we checked, and holds updates for it until you say so.`,
      ),
      button("Cancel", "", () => ask.remove()),
      button("Go back", "primary", async () => {
        const r = await A.decide.back(i, window);
        if (!r.ok) {
          if (r.message) Zotero.alert(window, "Zotero Atlas", r.message);
          return;
        }
        ask.replaceWith(el("div", "confirm done", `${nameOf(i)} ${i.back.version} is installed.`));
      }),
    );
    rowEl.after(ask);
  }

  /** An update's state, listed under "Updates": a held one too when it doesn't need you (the
   * plugin is turned off), with the same choices as its card would have. */
  const isUpdate = (a) =>
    ["updated", "waiting", "kept", "pinned"].includes(a.flag) ||
    (a.flag === "held" && a.level === "info");

  function updateRow(i, al) {
    const r = el("div", "urow");
    r.append(i.entry ? pageLink(nameOf(i), i.entry.slug) : el("b", "", nameOf(i)));
    const ver =
      al.flag === "updated"
        ? `${i.updated.from} → ${i.updated.to}`
        : al.held?.version
          ? `${al.held.from || i.addon.version} → ${al.held.version}`
          : i.addon.version;
    // The version opens the plugin's releases on GitHub, where its developer says what's new.
    if (i.entry?.repo) {
      const v = link(ver, `${i.entry.repo}/releases`);
      v.className = "uver";
      v.title = "What's new, on the plugin's releases page on GitHub";
      r.append(v);
    } else r.append(el("span", "uver", ver));
    if (i.entry) r.append(gradePill(i.entry.grade, true, i.entry.slug));
    else r.append(el("span", ""));
    r.append(el("span", "utext", al.text));
    const act = el("span", "uact");
    if (al.flag === "updated" && i.back) {
      const b = el("button", "linkish", `Go back to ${i.back.version}`);
      b.type = "button";
      b.addEventListener("click", () => {
        if (r.nextSibling?.classList?.contains("confirm")) return;
        goBack(i, r);
      });
      act.append(b);
    }
    if (al.flag === "kept" || al.flag === "held")
      act.append(button("Update anyway", "", () => A.decide.update(i.addon.id)));
    if (al.flag === "held")
      act.append(
        button(`Keep ${al.held?.from || i.addon.version}`, "", () => A.decide.keep(i.addon.id)),
      );
    if (al.flag === "pinned") act.append(button("Update", "", () => A.decide.unpin(i.addon.id)));
    r.append(act);
    return r;
  }

  function section(title, count) {
    const s = el("div", "block");
    const h = el("h2", "h", title);
    if (count !== undefined) h.append(el("span", "h-count", ` ${count}`));
    s.append(h);
    return s;
  }

  /** Why Zotero itself keeps a plugin off, when it does. */
  const whyOff = (i) =>
    i.alerts.some((a) => a.flag === "blocked")
      ? "Zotero blocked it."
      : `Zotero turned it off: ${i.addon.version} isn't for Zotero ${zv}.`;

  /** The bin and the on/off switch, at the end of a plugin's line and on its own page. Once it's
   * removed, Undo instead. */
  function rowActions(i) {
    const a = i.addon;
    const box = el("span", "pacts");
    const name = nameOf(i);
    if (a.removing) {
      const undo = button("Undo", "linkish", () => A.decide.undoRemove(a.id));
      undo.dataset.focus = `bin:${a.id}`;
      box.append(undo);
    } else {
      if (a.canRemove) {
        const b = bin(`Remove ${name}…`, (x) => removeSheet(i, x));
        b.dataset.focus = `bin:${a.id}`;
        box.append(b);
      }
      const can = a.enabled ? a.canOff : a.canOn && !a.appDisabled;
      const s = toggle(name, a.enabled, (on) => (on ? A.decide.on(a.id) : A.decide.off(a.id)));
      s.dataset.focus = `sw:${a.id}`;
      if (!can) {
        s.disabled = true;
        if (a.appDisabled) s.title = whyOff(i);
      }
      box.append(s);
    }
    return box.childNodes.length ? box : null;
  }

  // -------------------------------------------------------------------------------------------
  // Removing a plugin: asked first; then Undo, and a rating if you'd like, until you're done

  let closeRemove = null; // while the remove sheet is open: close it, finishing the removal

  function removeSheet(i, opener) {
    const name = nameOf(i);
    const id = i.addon.id;
    const back = el("div", "sheet-back");
    const box = el("div", "sheet");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "remove-h");
    back.append(box);
    $("sheet").after(back);
    let removed = false;
    // Closing never deletes: the plugin's line keeps Undo until the window closes.
    const close = () => {
      back.remove();
      closeRemove = null;
      if (opener?.isConnected) opener.focus();
      else refocus(`bin:${id}`);
      if (removed) status(`Removed ${name}.`);
    };
    closeRemove = close;
    const head = (title, sub) => {
      const h = el("h2", "", title);
      h.id = "remove-h";
      const t = el("div", "");
      t.append(h, el("span", "muted", sub));
      const hd = el("div", "sheet-head");
      if (i.entry && find) hd.append(find.icon(i.entry, 44));
      hd.append(t);
      return hd;
    };
    const acts = (...buttons) => {
      const a = el("div", "sheet-act");
      a.append(...buttons);
      return a;
    };

    // First: are you sure? Turning it off keeps everything.
    const msg = el("p", "note bad");
    const cancel = button("Cancel", "", close);
    const off =
      i.addon.enabled && i.addon.canOff
        ? button("Turn off instead", "", async () => {
            await A.decide.off(id);
            close();
            status(`Turned ${name} off.`);
          })
        : null;
    const go = button("Remove", "danger", async () => {
      const r = await A.decide.remove(id);
      if (!r.ok) {
        msg.textContent = r.message;
        return;
      }
      removed = true;
      showRemoved();
    });
    box.append(
      head(`Remove ${name}?`, `Version ${i.addon.version}`),
      el(
        "p",
        "",
        "Zotero stops it now and deletes it when you close this window. Until then, Undo brings it back.",
      ),
      el(
        "p",
        "muted",
        "Some plugins delete their settings as soon as they're removed, and Undo doesn't bring those back. Turning it off keeps them.",
      ),
      msg,
      acts(...[cancel, off, go].filter(Boolean)),
    );

    // Then: removed. Undo, and how was it? (not asked about a blocked or unsafe plugin)
    const showRemoved = () => {
      box.textContent = "";
      box.append(
        head(
          `${name} is removed`,
          `Version ${i.addon.version} · deleted when you close this window`,
        ),
      );
      const flagged = i.alerts.some((a) => a.flag === "blocked" || a.flag === "advisory");
      if (i.entry && !flagged) {
        const target = {
          slug: i.entry.slug,
          addon: id,
          version: i.addon.version,
          name: i.entry.name,
        };
        box.append(
          el(
            "p",
            "ask-lead",
            "How was it? A rating helps other Zotero users choose, and tells the developer what didn't work.",
          ),
          rateBox(target, !A.ratings.rated(target.slug, target.version)),
        );
      }
      const undo = button("Undo", "", async () => {
        await A.decide.undoRemove(id);
        removed = false;
        close();
        status(`${name} is back.`);
      });
      const done = button("Done", "primary", close);
      box.append(acts(undo, done));
      done.focus();
    };

    // Backdrop: Cancel before removing; after, only Done or Undo close it (a review may be open).
    back.addEventListener("click", (ev) => {
      if (ev.target === back && !removed) close();
    });
    // Tab stays inside the sheet.
    box.addEventListener("keydown", (ev) => {
      if (ev.key !== "Tab") return;
      const f = [...box.querySelectorAll("button:not(:disabled), a[href], textarea")];
      const k = f.indexOf(document.activeElement);
      const j = ev.shiftKey ? (k <= 0 ? f.length - 1 : k - 1) : k === f.length - 1 ? 0 : k + 1;
      ev.preventDefault();
      f[j]?.focus();
    });
    cancel.focus();
  }

  function renderMine() {
    const items = rv?.items || [];
    const attention = items.flatMap((i) =>
      i.alerts.filter((a) => a.level !== "info").map((a) => [i, a]),
    );
    const order = { critical: 0, important: 1 };
    attention.sort((a, b) => order[a[1].level] - order[b[1].level]);
    $("mine-count").textContent = attention.length ? String(attention.length) : "";
    $("mine-lead").textContent = !rv
      ? "Loading…"
      : items.length
        ? `${items.length} plugin${items.length === 1 ? "" : "s"}. ${
            attention.length
              ? `${attention.length} need${attention.length === 1 ? "s" : ""} you; the rest are fine.`
              : "Nothing needs you."
          }`
        : "No other plugins are installed.";

    // Holding updates, offered once to people who used Atlas before it could.
    const offer = $("offer");
    offer.textContent = "";
    if (A.updates.choice() === "") {
      const o = el("div", "offer");
      o.append(
        el("span", "", "New: Zotero Atlas can hold plugin updates until they're checked. "),
        button("Turn on", "linkish", () => A.updates.set("hold")),
        el("span", "", " · "),
        button("No thanks", "linkish", () => A.updates.set("off")),
      );
      offer.append(o);
    }

    const needs = $("needs");
    needs.textContent = "";
    if (attention.length) {
      const s = section("Needs you");
      for (const [i, al] of attention) s.append(needCard(i, al));
      needs.append(s);
    }

    // Plugins you've had a couple of weeks: how are they working?
    const ask = $("ask");
    ask.textContent = "";
    const asking = A.ratings.asking();
    ask.hidden = !asking.length; // empty, it would still add a gap to the page
    if (asking.length) {
      const s = section("How are they working?");
      s.append(
        el(
          "p",
          "ask-lead",
          `You've had ${asking.length === 1 ? "this one" : "these"} a couple of weeks. A rating helps other Zotero users choose, and the developer see what works.`,
        ),
      );
      for (const i of asking) s.append(askCard(i));
      ask.append(s);
    }

    const updates = $("updates");
    updates.textContent = "";
    const ups = items.flatMap((i) => i.alerts.filter(isUpdate).map((a) => [i, a]));
    if (ups.length) {
      const s = section("Updates");
      const box = el("div", "box");
      for (const [i, al] of ups) box.append(updateRow(i, al));
      s.append(box);
      updates.append(s);
    }

    const all = $("all");
    all.textContent = "";
    if (items.length) {
      const det = el("details", "block");
      det.open = attention.length + ups.length === 0 || items.length <= 12;
      const sum = el("summary", "h", `All your plugins `);
      sum.append(el("span", "h-count", String(items.length)));
      det.append(sum);
      const box = el("div", "box");
      for (const i of [...items].sort((a, b) => nameOf(a).localeCompare(nameOf(b)))) {
        const r = el("div", "prow");
        const top = el("div", "ptop");
        if (i.entry && find) top.append(find.icon(i.entry, 20));
        top.append(gradePill(i.entry?.grade ?? "–", Boolean(i.entry), i.entry?.slug));
        top.append(i.entry ? pageLink(nameOf(i), i.entry.slug) : el("b", "", nameOf(i)));
        const state = i.addon.removing ? " · removed" : i.addon.enabled ? "" : " · turned off";
        top.append(el("span", "ver", i.addon.version + state));
        const acts = rowActions(i);
        if (acts) top.append(acts);
        r.append(top);
        // A listed plugin's alerts already say it.
        if (i.addon.appDisabled && !i.addon.removing && !i.alerts.length)
          r.append(el("div", "pline", whyOff(i)));
        const quiet = i.alerts.filter((a) => a.level === "info" && !isUpdate(a));
        for (const a of quiet) r.append(el("div", "pline", a.text));
        if (!i.entry) {
          const l = el("div", "pline");
          l.append(
            el(
              "span",
              "",
              "Not on zoteroplugins.org, so Atlas can't check it or hold its updates. ",
            ),
            link("Submit it", `${A.SITE}/submit`),
          );
          r.append(l);
        } else if (i.entry.grade !== "–" && !quiet.length && !i.same) {
          r.append(el("div", "pline", `The grade is for version ${i.entry.version}.`));
        }
        if (i.entry)
          r.append(
            rateBox({
              slug: i.entry.slug,
              addon: i.addon.id,
              version: i.addon.version,
              name: i.entry.name,
            }),
          );
        box.append(r);
      }
      det.append(box);
      all.append(det);
    }

    // Removed in the last month: still worth a rating, above all from someone who removed it fast.
    const gone = $("gone");
    gone.textContent = "";
    const removed = A.ratings.removed().sort((a, b) => b.at - a.at);
    if (removed.length) {
      const s = section("Removed in the last 30 days");
      const box = el("div", "box");
      for (const g of removed) {
        const r = el("div", "prow");
        const top = el("div", "ptop");
        top.append(
          el("b", "", g.name),
          el("span", "ver", `${g.version} · removed ${new Date(g.at).toLocaleDateString()}`),
        );
        r.append(top, rateBox({ slug: g.slug, addon: g.id, version: g.version, name: g.name }));
        box.append(r);
      }
      s.append(box);
      gone.append(s);
    }

    // Holding updates, here as well as in About.
    const hold = A.updates.choice() === "hold";
    const set = $("mine-hold");
    set.textContent = "";
    const row = el("label", "setrow");
    const words = el("span", "");
    const title = el("span", "share-t", "Hold plugin updates until they're checked");
    words.append(
      title,
      el(
        "span",
        "share-d",
        hold
          ? "An update we've checked that isn't graded lower installs as usual. Anything else waits here for you."
          : "Off: Zotero installs plugin updates by itself, without looking at what changed.",
      ),
    );
    const sw = toggle(title.textContent, hold, (on) => A.updates.set(on ? "hold" : "off"));
    sw.dataset.focus = "hold";
    row.append(words, sw);
    set.append(row);

    const foot = $("mine-foot");
    foot.textContent = "";
    foot.append(
      el(
        "span",
        "",
        `Checked against Zotero's blocklist and our list of known security problems${rv?.fetchedAt ? `, ${ago(Math.max(rv.fetchedAt, rv.advisoriesAt || 0))}` : ""} · Sharing your plugin list: ${A.usage.choice() === "yes" ? "on" : "off"} · `,
      ),
      button("Change", "linkish", () => showTab("about")),
    );
  }

  // -------------------------------------------------------------------------------------------
  // Move to another computer: save a list here, open it there

  let movePlan = null; // { plan, settings, exportedAt } from the file opened

  function say(id, text, bad) {
    const o = $(id);
    o.textContent = text || "";
    o.hidden = !text;
    o.classList.toggle("bad", Boolean(bad));
  }

  function syncSecrets() {
    const on = $("move-settings").checked;
    $("move-secrets").disabled = !on;
    if (!on) $("move-secrets").checked = false;
  }

  async function exportTo(path) {
    const opts = { settings: $("move-settings").checked, secrets: $("move-secrets").checked };
    try {
      const r = await A.move.write(path, opts);
      let t = `Saved ${r.plugins} plugin${r.plugins === 1 ? "" : "s"} to ${r.path}.`;
      if (opts.settings) t += ` ${r.settings} setting${r.settings === 1 ? "" : "s"} included.`;
      if (r.leftOut)
        t += ` ${r.leftOut} that look${r.leftOut === 1 ? "s" : ""} like a key or password left out.`;
      say("move-export-out", t);
      return r;
    } catch (e) {
      say("move-export-out", `The file couldn't be saved: ${e.message || e}`, true);
      return null;
    }
  }

  async function importFrom(path) {
    const r = await A.move.read(path);
    if (r.error) {
      movePlan = null;
      say("move-import-out", r.error, true);
    } else {
      movePlan = r;
      say("move-import-out", `${path}${r.exportedAt ? `, saved ${date(r.exportedAt)}` : ""}`);
    }
    renderPlan();
    return r;
  }

  function renderPlan() {
    const box = $("move-plan");
    box.textContent = "";
    if (!movePlan) return;
    const plan = movePlan.plan;
    const go = plan.filter((p) => p.action === "install" || p.action === "newer");
    const s = el("div", "block plan");
    const list = el("div", "box");
    const rows = new Map();
    for (const p of plan) {
      const r = el("div", `prow${go.includes(p) ? " go" : ""}`);
      const top = el("div", "ptop");
      top.append(gradePill(p.grade ?? p.currentGrade ?? "–", Boolean(p.page)));
      top.append(p.page ? link(p.name, p.page) : el("b", "", p.name));
      if (p.wanted) top.append(el("span", "ver", p.wanted));
      top.append(el("span", "ptext", p.text));
      r.append(top);
      rows.set(p.id, r);
      list.append(r);
    }
    s.append(list);
    const act = el("div", "plan-act");
    const note = el("span", "mnote");
    if (go.length) {
      const withSettings = go.some((p) => Object.keys(movePlan.settings?.[p.id] || {}).length);
      note.textContent = withSettings ? "Then it sets their settings from the file." : "";
      const b = button(
        `Install ${go.length} plugin${go.length === 1 ? "" : "s"}`,
        "primary",
        async () => {
          for (const p of go) rows.get(p.id).querySelector(".ptext").textContent = "Waiting…";
          note.textContent = "Installing…";
          const r = await A.move.install(plan, movePlan.settings, (item, res) => {
            const row = rows.get(item.id);
            row.classList.remove("go");
            row.classList.add(res.ok ? "ok" : "bad");
            row.querySelector(".ptext").textContent = res.ok
              ? `Installed ${item.version}`
              : res.message;
          });
          b.remove();
          let t = `${r.installed} installed.`;
          if (r.failed.length) t += ` ${r.failed.length} couldn't be installed.`;
          t += r.applied
            ? ` ${r.applied} setting${r.applied === 1 ? "" : "s"} set: restart Zotero so the plugins start with them.`
            : " No restart needed.";
          note.textContent = t;
          await refreshInstalled();
        },
      );
      act.append(b, note);
    } else {
      note.textContent = "Nothing to install here.";
      act.append(note);
    }
    s.append(act);
    box.append(s);
  }

  async function refreshInstalled(force) {
    rv = await A.review(Boolean(force));
    show();
  }

  function show() {
    rv = A.last() || rv;
    byId = new Map((rv?.items || []).filter((i) => i.entry).map((i) => [i.addon.id, i]));
    const key = focusKey();
    renderMine();
    renderFind();
    refocus(key);
    if (tab === "mine") A.ack();
  }

  async function load(force) {
    status(force ? "Fetching the catalogue…" : "Loading…");
    $("refresh").disabled = true;
    try {
      data = await A.catalog(Boolean(force));
      await refreshInstalled(force);
      status("");
    } catch (e) {
      status(String(e.message || e));
    }
    $("refresh").disabled = false;
  }

  // -------------------------------------------------------------------------------------------
  // About: what Zotero Atlas does, and its two settings: holding updates, sharing the plugin list

  function renderAbout() {
    $("about-version").textContent = A.version;
    $("hold").checked = A.updates.choice() === "hold";
    const on = A.usage.choice() === "yes";
    $("share").checked = on;
    const id = A.usage.id();
    const sent = A.usage.lastSent();
    $("share-status").textContent = on
      ? id && sent
        ? `Last sent ${ago(sent)}, under the random ID ${id}.`
        : "Nothing sent yet: the first report goes with Zotero Atlas's next check."
      : "Off: nothing is sent.";
  }

  async function showSent() {
    const out = $("share-json");
    if (!out.hidden) {
      out.hidden = true;
      return;
    }
    try {
      out.textContent = JSON.stringify(await A.usage.payload("weekly"), null, 2);
    } catch (_e) {
      out.textContent = "The list couldn't be read.";
    }
    out.hidden = false;
  }

  function showTab(which) {
    tab = ["mine", "backups", "move", "about"].includes(which) ? which : "find";
    if (tab === "about") renderAbout();
    if (tab === "backups") backups?.show();
    else backups?.hide();
    for (const t of ["find", "mine", "backups", "move", "about"]) {
      $(t).hidden = tab !== t;
      $(`tab-${t}`).classList.toggle("on", tab === t);
    }
    if (tab === "mine" && rv) A.ack();
  }
  window.zoteroAtlasShow = showTab;
  window.zoteroAtlasMove = { exportTo, importFrom };

  window.addEventListener("load", () => {
    find = window.ZoteroAtlasFind({
      A,
      zv,
      el,
      link,
      gradePill,
      status,
      getData: () => data,
      installedFor,
      controls: rowActions,
      refreshInstalled,
      alert: (msg) => Zotero.alert(window, "Zotero Atlas", msg),
    });
    window.zoteroAtlasFind = find;
    renderFind();
    // The Find plugins tab, clicked again, goes back to Discover.
    $("tab-find").addEventListener("click", () => (tab === "find" ? find.home() : showTab("find")));
    $("tab-mine").addEventListener("click", () => showTab("mine"));
    $("tab-move").addEventListener("click", () => showTab("move"));
    $("tab-backups").addEventListener("click", () => showTab("backups"));
    backups = window.ZoteroAtlasBackups({ A, el, button, status });
    backups.init();
    $("tab-about").addEventListener("click", () => showTab("about"));
    $("hold").addEventListener("change", () => A.updates.set($("hold").checked ? "hold" : "off"));
    $("share").addEventListener("change", () => A.usage.set($("share").checked ? "yes" : "no"));
    $("share-show").addEventListener("click", showSent);
    for (const a of document.querySelectorAll("#about a[data-url]"))
      a.addEventListener("click", (ev) => {
        ev.preventDefault();
        A.openPage(a.dataset.url);
      });
    $("move-settings").addEventListener("change", syncSecrets);
    $("move-export").addEventListener("click", async () => {
      const b = $("move-export");
      b.disabled = true;
      try {
        const path = await A.move.pickSave(window);
        if (path) await exportTo(path);
      } catch (e) {
        say("move-export-out", String(e.message || e), true);
      } finally {
        b.disabled = false;
      }
    });
    $("move-import").addEventListener("click", async () => {
      const b = $("move-import");
      b.disabled = true;
      try {
        const path = await A.move.pickOpen(window);
        if (path) await importFrom(path);
      } catch (e) {
        say("move-import-out", String(e.message || e), true);
      } finally {
        b.disabled = false;
      }
    });
    $("refresh").addEventListener("click", () => load(true));
    // Zotero places the window after this load event; then make sure its title bar is on screen.
    window.setTimeout(() => A.keepOnScreen(window));
    A.closeOnEscape(window, (ev) => {
      const t = ev.target;
      const writing = t?.localName === "textarea" && t.value.trim() !== "";
      // The remove sheet, on whichever tab: Escape is Cancel, or Done once removed (Undo stays).
      const sheet = closeRemove;
      if (sheet) {
        if (!writing) sheet();
        return true;
      }
      // In Find plugins, Escape closes the install sheet, empties the search box or goes back
      // before it closes the window; it never throws away a review being written.
      if (tab === "find" && find?.escape(ev)) return true;
      if (tab === "backups" && backups?.escape()) return true;
      return writing;
    });
    const args = window.arguments?.[0]?.wrappedJSObject ?? window.arguments?.[0];
    showTab(args?.tab || "find");
    if (args?.plugin) find.showPlugin(args.plugin);
    else if (args?.pack) find.openPack(args.pack);
    const off = A.subscribe(() => {
      if (tab === "about") renderAbout();
      if (data) show();
    });
    window.addEventListener("unload", off, { once: true });
    // Plugins removed here, Undo no longer possible: Zotero deletes them now.
    window.addEventListener("unload", () => A.decide.finishRemove(), { once: true });
    load(false);
  });
})();
