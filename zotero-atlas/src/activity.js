/*
 * Zotero Atlas: what plugins change in the library.
 *
 * Zotero's own ways of writing to the library (saving, deleting and trashing items, notes and
 * collections, transactions, SQL run directly) are wrapped. Each write looks at who called it:
 * when a plugin's code is on the call stack, the change is written down with the plugin's name,
 * the item and, for a changed field, what it was before and what it is now. Changes no plugin
 * made (yours, Zotero's, sync's) are only counted. Before a plugin deletes an attachment for
 * good, its file is copied aside. The record and the copies stay on this computer, in Zotero
 * Atlas's own folder in the Zotero data folder (never in a restore point, so a restore keeps
 * them), for 30 days.
 *
 * A plugin that deletes items for good, or changes many in a short time, raises an alert.
 * Loaded into bootstrap.js's scope by Services.scriptloader.loadSubScript.
 */

// eslint-disable-next-line no-unused-vars
function makeActivity(deps) {
  const { Zotero, IOUtils, PathUtils, atlasId, setTimeout, clearTimeout } = deps;
  const KEEP_DAYS = 30;
  const KEEP_RECORDS = 50000;
  const BURST = 20; // items one plugin changes within WINDOW: an alert
  const WINDOW = 2 * 60 * 1000;
  const SETTLE = deps.settle ?? 3000; // an alert waits this long for the rest of a burst
  const MAX_VALUE = 300; // characters kept of a field's value
  const RESCUE_CAP = 2e9; // bytes of deleted files copied aside per session
  const WRITE = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;

  let roots = []; // [prefix, { id, name }]
  let atlasRoots = []; // Atlas's own files: its hooks' frames
  const urlInfo = new Map(); // a stack frame's URL → { owner, ours, db }
  const hooks = []; // [object, name, original, hook, own]
  let on = false;
  let pending = []; // records not yet written to the file
  let flushTimer = null;
  const recent = new Map(); // plugin ID → [{ t, key, op }] within WINDOW, for alerts
  const alerted = new Map(); // plugin ID → when its last alert was raised
  const listeners = new Set();
  const seen = new Map(); // "plugin|op|key" → when: one record per change, however it's reached
  const claimed = new Map(); // object key → { who, t }: a plugin's bulk call, for its inner writes
  let txOwner = null; // the plugin whose transaction is running
  // saveTx() and eraseTx() decide for the save() and erase() they call: a plugin that wraps
  // saveTx is then on the stack of save() without having asked for it.
  const decided = new WeakMap(); // object → { w, t }
  let rescuedBytes = 0;
  const counts = { other: 0, since: Date.now() };

  const folder = () => PathUtils.join(Zotero.DataDirectory.dir, "zotero-atlas");
  const file = () => PathUtils.join(folder(), "activity.jsonl");

  // -------------------------------------------------------------------------------------------
  // Who called: a stack frame's file, matched to an installed plugin's folder or .xpi

  async function loadRoots() {
    const out = [];
    const mine = [];
    try {
      for (const a of await deps.addons()) {
        let spec;
        try {
          spec = a.getResourceURI().spec;
        } catch (_e) {
          continue; // no files of its own
        }
        if (a.id === atlasId) mine.push(spec);
        else if (a.type === "extension" && !a.isBuiltin && !a.isSystem)
          out.push([spec, { id: a.id, name: a.name || a.id }]);
      }
    } catch (e) {
      Zotero.debug(`Zotero Atlas: plugins' folders unknown: ${e}`);
    }
    roots = out;
    atlasRoots = mine;
    urlInfo.clear();
  }

  function info(rawUrl) {
    let i = urlInfo.get(rawUrl);
    if (i) return i;
    // "a.js -> b.js": a script another loaded; the code is in the last one.
    const u = rawUrl.split(" -> ").pop();
    const r = deps.resolve ? deps.resolve(u) : u;
    i = { owner: null, ours: false, db: false };
    if (atlasRoots.some((p) => r.startsWith(p) || u.startsWith(p))) i.ours = true;
    else if (u === "chrome://zotero/content/xpcom/db.js") i.db = true;
    else if (!/^(chrome|resource):\/\/(zotero|gre|global)\//.test(u)) {
      for (const [prefix, who] of roots) {
        if (r.startsWith(prefix) || u.startsWith(prefix)) {
          i.owner = who;
          break;
        }
      }
    }
    if (urlInfo.size > 5000) urlInfo.clear();
    urlInfo.set(rawUrl, i);
    return i;
  }

  function frames(stack) {
    const out = [];
    for (const line of String(stack).split("\n")) {
      const m = line.match(/^(?:async\*)?.*?@(.*):\d+:\d+$/);
      if (m) out.push(info(m[1]));
    }
    return out;
  }

  /** Past Atlas's own frames and, when another plugin wrapped the method over Atlas, its wrapper. */
  function start(f, wrapped) {
    let i = 0;
    while (i < f.length && f[i].ours) i++;
    if (wrapped && f[i]?.owner) {
      const w = f[i].owner.id;
      while (i < f.length && f[i].owner?.id === w) i++;
    }
    return i;
  }

  /** The plugin responsible for a write: the first plugin on the stack. */
  function blame(stack, wrapped) {
    const f = frames(stack);
    for (let i = start(f, wrapped); i < f.length; i++) if (f[i].owner) return f[i].owner;
    return null;
  }

  /** SQL: only the code that ran it counts (Zotero runs SQL for every save a plugin asks for). */
  function caller(stack, wrapped) {
    const f = frames(stack);
    let i = start(f, wrapped);
    while (i < f.length && f[i].db) i++;
    return f[i]?.owner || null;
  }

  // -------------------------------------------------------------------------------------------
  // What changed

  const clip = (v) => {
    if (v === undefined || v === null) return "";
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE)}…` : s;
  };
  const plain = (html) =>
    String(html || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
  const tagList = (tags) =>
    (tags || [])
      .map((t) => (typeof t === "string" ? t : t?.tag))
      .filter(Boolean)
      .sort()
      .join(", ");
  const creatorList = (cs) =>
    (cs || [])
      .map((c) => c?.name || [c?.lastName, c?.firstName].filter(Boolean).join(", "))
      .filter(Boolean)
      .join("; ");
  const collectionList = (ids) =>
    (ids || [])
      .map((id) => {
        try {
          return Zotero.Collections.get(id)?.name || String(id);
        } catch (_e) {
          return String(id);
        }
      })
      .sort()
      .join(", ");

  function describe(obj) {
    const d = { type: obj._objectType || "object", key: obj.key, lib: obj.libraryID };
    try {
      if (obj._objectType === "item") {
        d.itemType = Zotero.ItemTypes.getName(obj.itemTypeID);
        if (obj.isNote?.()) d.title = clip(obj.getNoteTitle());
        else if (obj.isAnnotation?.())
          d.title = clip(obj.annotationText || obj.annotationComment || "");
        else d.title = clip(obj.getDisplayTitle?.() || obj.getField("title"));
        if (obj.parentKey) d.parent = obj.parentKey;
      } else if (obj.name !== undefined) d.title = clip(obj.name);
    } catch (_e) {
      // a half-made object
    }
    return d;
  }

  /** Field → [before, now] (before is null where Zotero didn't keep it). */
  function fieldChanges(obj) {
    const out = {};
    const prev = obj._previousData || {};
    const changed = obj._changed || {};
    const pair = (before, now) => [before === undefined ? null : clip(before), clip(now)];
    try {
      // Zotero keeps the new value of 'deleted', 'tags' and 'annotation…' fields in
      // _changedData (the stored value is still on the object); other fields keep the old
      // value in _previousData.
      const cd = obj._changedData || {};
      const trash = (v) => [null, v ? "moved to the trash" : "taken out of the trash"];
      if (obj._objectType !== "item") {
        for (const [k, v] of Object.entries(changed)) {
          if (v && typeof v === "object") {
            for (const s of Object.keys(v)) out[s] = pair(prev[s], obj[s]);
          } else out[k] = pair(prev[k], obj[k]);
        }
        if (cd.deleted !== undefined) out.trash = trash(cd.deleted);
        return out;
      }
      for (const id of Object.keys(changed.itemData || {})) {
        const name = Zotero.ItemFields.getName(id) || String(id);
        let now = "";
        try {
          now = obj.getField(name);
        } catch (_e) {
          // a field this item type doesn't have any more
        }
        if (prev[name] === undefined || clip(prev[name]) !== clip(now))
          out[name] = pair(prev[name], now);
      }
      if (changed.primaryData?.itemTypeID)
        out.itemType = [null, Zotero.ItemTypes.getName(obj.itemTypeID)];
      if (changed.note)
        out.note = pair(
          prev.note === undefined ? undefined : plain(prev.note),
          plain(obj.getNote()),
        );
      if (cd.tags !== undefined) out.tags = pair(tagList(obj._tags), tagList(cd.tags));
      else if (changed.tags)
        out.tags = pair(
          prev.tags === undefined ? undefined : tagList(prev.tags),
          tagList(obj.getTags()),
        );
      if (changed.creators)
        out.creators = pair(
          prev.creators === undefined ? undefined : creatorList(prev.creators),
          creatorList(obj.getCreators()),
        );
      if (changed.collections)
        out.collections = pair(
          prev.collections === undefined ? undefined : collectionList(prev.collections),
          collectionList(obj.getCollections()),
        );
      if (cd.deleted !== undefined) out.trash = trash(cd.deleted);
      else if (changed.deleted) out.trash = trash(obj.deleted);
      if (changed.relations) out.related = [null, "changed"];
      if (changed.parentKey || changed.primaryData?.parentKey || changed.primaryData?.parentID)
        out.parent = [null, obj.parentKey ? "moved under another item" : "made a top-level item"];
      if (changed.attachmentData) out.attachment = [null, "changed"];
      for (const k of [
        "annotationText",
        "annotationComment",
        "annotationColor",
        "annotationPageLabel",
      ]) {
        if (cd[k] !== undefined) {
          if (clip(obj[`_${k}`] ?? "") !== clip(cd[k] ?? "")) out[k] = pair(obj[`_${k}`], cd[k]);
        } else if (prev[k] !== undefined) out[k] = pair(prev[k], obj[k]);
      }
      const annotationChanged =
        changed.annotation || Object.keys(cd).some((k) => k.startsWith("annotation"));
      if (annotationChanged && !Object.keys(out).some((k) => k.startsWith("annotation")))
        out.annotation = [null, "changed"];
    } catch (_e) {
      // a field Zotero won't read back
    }
    return out;
  }

  // -------------------------------------------------------------------------------------------
  // Writing it down

  /** Already written down (a delete or trash reached two ways). */
  const recorded = (w, op, key) => {
    const t = seen.get(`${w.id}|${op}|${key}`);
    return Boolean(t && Date.now() - t < 10000);
  };

  function record(r) {
    if (r.op !== "save" && r.op !== "sql" && recorded({ id: r.plugin }, r.op, r.key)) return;
    seen.set(`${r.plugin}|${r.op}|${r.key}`, r.t);
    if (seen.size > 5000) {
      for (const [x, at] of seen) if (r.t - at > 10000) seen.delete(x);
    }
    pending.push(r);
    if (!flushTimer) flushTimer = setTimeout(flush, 5000);
    burst(r);
  }

  async function flush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    if (!pending.length) return;
    const lines = pending.map((r) => `${JSON.stringify(r)}\n`).join("");
    pending = [];
    try {
      await IOUtils.makeDirectory(folder(), { ignoreExisting: true });
      await IOUtils.writeUTF8(file(), lines, { mode: "appendOrCreate" });
    } catch (e) {
      Zotero.debug(`Zotero Atlas: couldn't write what plugins changed: ${e}`);
    }
  }

  /** Records from `from` to `until` (all kept, by default), oldest first. */
  async function since(from = 0, until = Number.POSITIVE_INFINITY) {
    await flush();
    let text = "";
    try {
      text = await IOUtils.readUTF8(file());
    } catch (_e) {
      return [];
    }
    const out = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const r = JSON.parse(line);
        if (r.t >= from && r.t <= until) out.push(r);
      } catch (_e) {
        // a line cut off
      }
    }
    return out;
  }

  /** Older than 30 days, or past the newest 50,000: dropped (at startup), with their files. */
  async function prune(now = Date.now()) {
    const cutoff = now - KEEP_DAYS * 86400e3;
    try {
      if (await IOUtils.exists(file())) {
        const all = await since();
        const keep = all.filter((r) => r.t >= cutoff).slice(-KEEP_RECORDS);
        if (keep.length < all.length) {
          await IOUtils.writeUTF8(file(), keep.map((r) => `${JSON.stringify(r)}\n`).join(""), {
            tmpPath: `${file()}.tmp`,
          });
        }
      }
      const kept = PathUtils.join(folder(), "deleted");
      if (await IOUtils.exists(kept)) {
        for (const day of await IOUtils.getChildren(kept)) {
          const t = Date.parse(PathUtils.filename(day));
          if (t && t < cutoff - 86400e3) await IOUtils.remove(day, { recursive: true });
        }
      }
    } catch (e) {
      Zotero.debug(`Zotero Atlas: couldn't tidy what plugins changed: ${e}`);
    }
  }

  // -------------------------------------------------------------------------------------------
  // Alerts: a plugin deleting for good, or changing many items at once

  function burst(r) {
    const del = r.op === "delete" || (r.op === "sql" && r.verb === "DELETE" && r.core);
    if (r.op === "sql" && !del) return;
    const now = r.t;
    const list = (recent.get(r.plugin) || []).filter((x) => now - x.t < WINDOW);
    list.push({ t: now, key: r.key, del });
    recent.set(r.plugin, list);
    const deleted = list.some((x) => x.del);
    if (!deleted && new Set(list.map((x) => x.key)).size < BURST) return;
    if (now - (alerted.get(r.plugin) || 0) < WINDOW) return; // once per plugin per window
    alerted.set(r.plugin, now);
    const from = list[0].t;
    // Let the rest of the burst land, so the alert counts it.
    setTimeout(async () => {
      const all = (await since(from)).filter((x) => x.plugin === r.plugin);
      const s = summarize(all)[0];
      if (!s) return;
      s.kind = s.deleted || s.sqlDeletes ? "delete" : "bulk";
      for (const fn of listeners) {
        try {
          fn(s);
        } catch (_e) {
          listeners.delete(fn);
        }
      }
    }, SETTLE);
  }

  /**
   * Records grouped by plugin, deletes and then most changes first: { plugin, name, from, to,
   * changes, items, added, changed, deleted, trashed, sql, sqlDeletes, files, rescued,
   * fields: { name: { n, emptied } }, keys, records, text }.
   */
  function summarize(records) {
    const by = new Map();
    for (const r of records) {
      if (!r.plugin) continue;
      let g = by.get(r.plugin);
      if (!g) {
        g = {
          plugin: r.plugin,
          name: r.name,
          from: r.t,
          to: r.t,
          changes: 0,
          keys: new Set(),
          added: new Set(),
          changed: new Set(),
          deleted: new Set(),
          trashed: new Set(),
          sql: 0,
          sqlDeletes: 0,
          rescued: 0,
          files: 0,
          fields: {},
          records: [],
        };
        by.set(r.plugin, g);
      }
      g.name = r.name || g.name;
      g.from = Math.min(g.from, r.t);
      g.to = Math.max(g.to, r.t);
      g.changes++;
      g.records.push(r);
      if (r.op === "sql") {
        g.sql++;
        if (r.verb === "DELETE" && r.core) g.sqlDeletes++;
        continue;
      }
      g.keys.add(r.key);
      if (r.op === "add") g.added.add(r.key);
      else if (r.op === "delete") {
        if (!g.deleted.has(r.key)) {
          if (r.file) g.files++;
          if (r.rescued) g.rescued++;
        }
        g.deleted.add(r.key);
      } else if (r.op === "trash") g.trashed.add(r.key);
      else {
        let only = true;
        for (const [f, [, now]] of Object.entries(r.fields || {})) {
          if (f === "trash") {
            if (now === "moved to the trash") g.trashed.add(r.key);
            continue;
          }
          only = false;
          const x = g.fields[f] || { n: 0, emptied: 0, keys: new Set() };
          if (!x.keys.has(r.key)) {
            x.keys.add(r.key);
            x.n++;
            if (now === "") x.emptied++;
          }
          g.fields[f] = x;
        }
        if (!only) g.changed.add(r.key);
      }
    }
    const out = [];
    for (const g of by.values()) {
      for (const k of g.deleted) {
        g.changed.delete(k);
        g.trashed.delete(k);
        g.added.delete(k);
      }
      for (const k of g.added) g.changed.delete(k);
      const fields = {};
      for (const [f, x] of Object.entries(g.fields)) fields[f] = { n: x.n, emptied: x.emptied };
      const s = {
        plugin: g.plugin,
        name: g.name,
        from: g.from,
        to: g.to,
        changes: g.changes,
        items: g.keys.size,
        added: g.added.size,
        changed: g.changed.size,
        deleted: g.deleted.size,
        trashed: g.trashed.size,
        sql: g.sql,
        sqlDeletes: g.sqlDeletes,
        files: g.files,
        rescued: g.rescued,
        fields,
        keys: [...g.keys],
        records: g.records,
      };
      s.text = sentence(s);
      out.push(s);
    }
    return out.sort((a, b) => b.deleted - a.deleted || b.changes - a.changes);
  }

  const n = (k, one, many) => `${k.toLocaleString()} ${k === 1 ? one : many}`;
  const FIELD_NAMES = {
    note: "note",
    tags: "tags",
    creators: "authors",
    collections: "collections",
    related: "related items",
    parent: "parent item",
    itemType: "item type",
    attachment: "attachment",
    annotation: "annotation",
    annotationText: "highlighted text",
    annotationComment: "comment",
    annotationColor: "colour",
    annotationPageLabel: "page",
  };
  function fieldName(f) {
    if (FIELD_NAMES[f]) return FIELD_NAMES[f];
    try {
      const l = Zotero.ItemFields.getLocalizedString(f);
      if (l) return l;
    } catch (_e) {
      // not an item field
    }
    return f;
  }

  /** "emptied the Extra field on 240 items, deleted 1 item for good" */
  function sentence(s) {
    const parts = [];
    const fields = Object.entries(s.fields).sort((a, b) => b[1].n - a[1].n);
    if (s.changed) {
      if (fields.length && fields.length <= 2) {
        for (const [f, x] of fields) {
          const name = fieldName(f);
          const verb = x.emptied === x.n ? "emptied" : "changed";
          const what = /^[A-Z]/.test(name) ? `the ${name} field` : `the ${name}`;
          parts.push(`${verb} ${what} on ${n(x.n, "item", "items")}`);
        }
      } else parts.push(`changed ${n(s.changed, "item", "items")}`);
    }
    if (s.added) parts.push(`added ${n(s.added, "item", "items")}`);
    if (s.trashed) parts.push(`moved ${n(s.trashed, "item", "items")} to the trash`);
    if (s.deleted) {
      parts.push(
        s.files === s.deleted
          ? `deleted ${n(s.files, "file", "files")} for good`
          : `deleted ${n(s.deleted, "item", "items")} for good`,
      );
    }
    if (s.sqlDeletes) parts.push(`deleted from Zotero's database directly`);
    else if (s.sql) parts.push(`wrote to Zotero's database directly`);
    return parts.join(", ");
  }

  // -------------------------------------------------------------------------------------------
  // The hooks

  /** Who to name for a write to `obj`: the stack, else the plugin's transaction or bulk call. */
  function who(obj, wrapped) {
    const d = obj && typeof obj === "object" ? decided.get(obj) : null;
    if (d) decided.delete(obj);
    const claim = () => {
      const c = obj?.key && claimed.get(obj.key);
      return c && Date.now() - c.t < 60000 ? c.who : null;
    };
    // Through saveTx() or eraseTx(): decided as it was called. They open their own transaction,
    // which Zotero runs after the one running now, so a plugin's running transaction isn't theirs
    // (your edit while a plugin syncs stays yours).
    if (d && Date.now() - d.t < 5000) return d.w || claim();
    let w = null;
    try {
      w = blame(new Error().stack, wrapped);
    } catch (_e) {
      w = null;
    }
    if (w) return w;
    try {
      if (txOwner && Zotero.DB.inTransaction()) return txOwner;
    } catch (_e) {
      // no database
    }
    return claim();
  }

  function capture(obj, wrapped) {
    const w = who(obj, wrapped);
    if (!w) {
      counts.other++;
      return;
    }
    const r = { t: Date.now(), plugin: w.id, name: w.name, op: "save" };
    try {
      Object.assign(r, describe(obj));
      if (!obj.id) {
        // New: Zotero gives it its key and library as it saves it, so it's noted after.
        r.op = "add";
        return {
          after() {
            Object.assign(r, describe(obj));
            if (r.key) record(r);
          },
        };
      }
      const f = fieldChanges(obj);
      if (!Object.keys(f).length) return; // saved with nothing changed
      r.fields = f;
    } catch (e) {
      r.error = String(e);
    }
    record(r);
  }

  /** Copy an attachment's file aside before a plugin deletes it for good. */
  async function rescue(item) {
    try {
      if (!item.isAttachment?.() || !item.isFileAttachment?.()) return null;
      const p = await item.getFilePathAsync();
      if (!p) return null;
      const size = (await IOUtils.stat(p)).size;
      if (rescuedBytes + size > RESCUE_CAP) return { path: p, kept: null };
      const day = new Date().toISOString().slice(0, 10);
      const dir = PathUtils.join(folder(), "deleted", day, item.key);
      await IOUtils.makeDirectory(dir, { ignoreExisting: true });
      const dst = PathUtils.join(dir, PathUtils.filename(p));
      await IOUtils.copy(p, dst);
      rescuedBytes += size;
      return { path: p, kept: dst };
    } catch (e) {
      Zotero.debug(`Zotero Atlas: couldn't keep a copy of a deleted file: ${e}`);
      return null;
    }
  }

  async function deleting(obj, w) {
    const one = async (o) => {
      if (recorded(w, "delete", o.key)) return;
      const r = { t: Date.now(), plugin: w.id, name: w.name, op: "delete", ...describe(o) };
      const kept = await rescue(o);
      if (kept) {
        r.file = PathUtils.filename(kept.path);
        if (kept.kept) r.rescued = kept.kept;
      }
      record(r);
    };
    // A regular item takes its attachments and notes with it: each named, each file kept.
    const children = [];
    try {
      if (obj._objectType === "item" && obj.isRegularItem?.()) {
        for (const id of [...(obj.getAttachments?.() || []), ...(obj.getNotes?.() || [])]) {
          const c = Zotero.Items.get(id);
          if (c) children.push(c);
        }
      }
    } catch (_e) {
      // children unknown
    }
    await one(obj);
    for (const c of children) {
      claimed.set(c.key, { who: w, t: Date.now() });
      await one(c);
    }
  }

  function hook(target, name, around) {
    const orig = target?.[name];
    if (typeof orig !== "function") return;
    const own = Object.hasOwn(target, name);
    const h = function (...args) {
      if (!on) return orig.apply(this, args);
      let first;
      try {
        // Wrapped: another plugin put its function in front of Atlas's, over it here or on the
        // object's own class (Zotero.Item.prototype over Zotero.DataObject.prototype).
        const front = this && typeof this === "object" ? this[name] : target[name];
        first = around.call(this, args, target[name] !== h || front !== h);
      } catch (_e) {
        first = undefined; // never in Zotero's way
      }
      if (first && typeof first.then === "function") {
        // Something to do first (a file to copy), then the write, whatever happened to it.
        const go = () => orig.apply(this, args);
        return first.then(go, go);
      }
      const result = orig.apply(this, args);
      if (typeof first?.after === "function" || typeof first?.settled === "function") {
        // Something to note once the write is done (after: it worked; settled: either way);
        // the caller gets Zotero's own result.
        const then = (ok) => () => {
          try {
            if (ok) first.after?.();
            first.settled?.();
          } catch (_e) {
            // never in Zotero's way
          }
        };
        Promise.resolve(result).then(then(true), then(false));
      }
      return result;
    };
    target[name] = h;
    hooks.push([target, name, orig, h, own]);
  }

  const CORE =
    /^(items|itemData|itemDataValues|itemNotes|itemAttachments|itemAnnotations|itemCreators|itemTags|tags|collections|collectionItems|deletedItems|itemRelations)$/i;

  function install() {
    const DO = Zotero.DataObject?.prototype;
    const DB = Zotero.DBConnection?.prototype;
    const watched = new Set(["item", "collection", "search"]);

    // A plugin's transaction: writes inside it are the plugin's, even after an await.
    hook(DB, "executeTransaction", (args, wrapped) => {
      const fn = args[0];
      if (typeof fn !== "function" || fn.constructor?.name === "GeneratorFunction") return;
      const w = blame(new Error().stack, wrapped);
      if (!w) return;
      args[0] = async function (...a) {
        const before = txOwner;
        txOwner = w;
        try {
          return await fn.apply(this, a);
        } finally {
          txOwner = before;
        }
      };
    });

    // save() and erase() are where every save and delete ends up (saveTx and eraseTx call them).
    const decide = function (_a, wrapped) {
      if (!watched.has(this._objectType)) return;
      decided.set(this, { w: blame(new Error().stack, wrapped), t: Date.now() });
    };
    hook(DO, "saveTx", decide);
    hook(DO, "eraseTx", decide);
    hook(DO, "save", function (_a, wrapped) {
      if (!watched.has(this._objectType)) return;
      if (this.id && !this.hasChanged?.()) return;
      return capture(this, wrapped);
    });
    hook(DO, "erase", function (_a, wrapped) {
      if (!watched.has(this._objectType)) return;
      const w = who(this, wrapped);
      if (!w) {
        counts.other++;
        return;
      }
      if (recorded(w, "delete", this.key)) return;
      return deleting(this, w);
    });
    // Bulk: Zotero.Items.erase(ids) and trash(ids) reach each item after awaits, where the
    // plugin isn't on the stack any more. Only trash() runs inside the caller's transaction:
    // erase() and trashTx() open their own, which Zotero runs after the one running now, so a
    // call while a plugin's transaction runs is someone else's (yours, emptying the trash).
    const bulk = (op, inside) => (args, wrapped) => {
      const w =
        blame(new Error().stack, wrapped) ||
        (inside && Zotero.DB.inTransaction() && txOwner) ||
        (op === "delete" && emptying?.who) ||
        null;
      const ids = [].concat(args[0] || []).flat();
      if (!w) {
        if (op === "trash") counts.other += ids.length;
        return;
      }
      const mine = [];
      for (const id of ids.slice(0, 10000)) {
        const it = Zotero.Items.get(id);
        if (!it) continue;
        const c = { who: w, t: Date.now() };
        claimed.set(it.key, c);
        mine.push([it.key, c]);
        if (op === "trash")
          record({ t: Date.now(), plugin: w.id, name: w.name, op: "trash", ...describe(it) });
      }
      // Done: what happens to these items next (you taking them out of the trash) is not its.
      return {
        settled: () => {
          for (const [k, c] of mine) if (claimed.get(k) === c) claimed.delete(k);
        },
      };
    };
    // Zotero.Items.emptyTrash(libraryID) looks up what's in the trash (an await) and erases it:
    // a plugin's call names the plugin for those erases while it runs. Yours, and Zotero's own
    // 30-day clean-up, name no one.
    let emptying = null;
    hook(Zotero.Items, "emptyTrash", (_a, wrapped) => {
      const w = blame(new Error().stack, wrapped);
      if (!w) return;
      const e = { who: w };
      emptying = e;
      return {
        settled: () => {
          if (emptying === e) emptying = null;
        },
      };
    });
    hook(Zotero.Items, "erase", bulk("delete", false));
    hook(Zotero.Items, "trashTx", bulk("trash", false));
    hook(Zotero.Items, "trash", bulk("trash", true));

    // SQL a plugin runs itself: no object to describe, only the table.
    hook(DB, "queryAsync", (args, wrapped) => {
      const sql = String(args[0] || "");
      const m = sql.match(WRITE);
      if (!m) return;
      const w = caller(new Error().stack, wrapped);
      if (!w) return;
      const table = sql.match(/\b(?:INTO|UPDATE|FROM)\s+([\w.]+)/i)?.[1] || "";
      const r = { t: Date.now(), plugin: w.id, name: w.name, op: "sql", table };
      r.verb = m[1].toUpperCase();
      r.key = `sql:${table}`;
      if (CORE.test(table.replace(/^main\./i, ""))) r.core = true;
      record(r);
    });
  }

  function uninstall() {
    while (hooks.length) {
      const [target, name, orig, h, own] = hooks.pop();
      // Wrapped over Atlas's since by another plugin: left in place, doing nothing (`on` is false).
      if (target[name] !== h) continue;
      if (own) target[name] = orig;
      else delete target[name];
    }
  }

  // Plugins installed, updated or removed: their folders change.
  let rootsTimer = null;
  function refreshSoon() {
    clearTimeout(rootsTimer);
    rootsTimer = setTimeout(() => {
      rootsTimer = null;
      loadRoots();
    }, 1000);
  }

  return {
    async start() {
      if (on) return;
      await loadRoots();
      if (!hooks.length) install();
      on = true;
      prune();
    },
    async stop() {
      on = false;
      txOwner = null;
      await flush();
    },
    /** At shutdown: the hooks taken out, the record written. */
    async close() {
      on = false;
      uninstall();
      clearTimeout(rootsTimer);
      await flush();
    },
    on: () => on,
    refresh: refreshSoon,
    since,
    flush,
    summarize,
    fieldName,
    folder,
    counts: () => ({ ...counts }),
    onAlert(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    // for tests
    _blame: blame,
    _caller: caller,
    _setRoots: (r, mine = []) => {
      roots = r;
      atlasRoots = mine;
      urlInfo.clear();
    },
    _fieldChanges: fieldChanges,
    _prune: prune,
  };
}
