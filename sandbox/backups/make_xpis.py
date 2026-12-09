# Two versions of a test plugin with declared settings (prefs.js), as .xpi files.
import json, sys, zipfile
out = sys.argv[1]
# 2.0 is the "bad" plugin: the driver asks it to damage the library, so Zotero Atlas has a plugin
# (packed, from a .xpi) to name for each change.
BOOT = r"""function install() {}
function uninstall() {}
function startup() {
  Services.prefs.setStringPref("extensions.plugtest.ran", "VERSION");
  Zotero.PlugTest = {
    async damage({ itemA, parentB, tagged, annotation, trashBySave }) {
      const a = await Zotero.Items.getAsync(itemA);
      a.setField("title", "Changed by a bad plugin");
      await a.saveTx();
      await (await Zotero.Items.getAsync(parentB)).eraseTx();
      const c = new Zotero.Item("book");
      c.setField("title", "Added since");
      await c.saveTx();
      const t = new Zotero.Item("book");
      t.setField("title", "Trashed by a plugin");
      await t.saveTx();
      await Zotero.Items.trashTx([t.id]);
      await Zotero.DB.queryAsync("UPDATE items SET synced=0 WHERE itemID=?", a.id);
      // Kept by Zotero as new values only (_changedData): tags, a highlight's comment, the trash.
      const g = await Zotero.Items.getAsync(tagged);
      g.setTags(["read"]);
      await g.saveTx();
      const n = await Zotero.Items.getAsync(annotation);
      n.annotationComment = "rewritten by a plugin";
      await n.saveTx();
      const e = await Zotero.Items.getAsync(trashBySave);
      e.deleted = true;
      await e.saveTx();
      return { keyC: c.key, keyT: t.key };
    },
  };
}
function shutdown() {
  delete Zotero.PlugTest;
}
"""
for v in ("1.0", "2.0"):
    with zipfile.ZipFile(f"{out}/plugtest-{v}.xpi", "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps({
            "manifest_version": 2, "name": "Plug Test", "version": v,
            "applications": {"zotero": {"id": "plugtest@bt.invalid", "update_url": "https://example.invalid/u.json",
                                        "strict_min_version": "6.999", "strict_max_version": "11.*"}}}))
        z.writestr("prefs.js", 'pref("extensions.plugtest.mode", "default");\npref("extensions.plugtest.apiKey", "");\n')
        z.writestr("bootstrap.js", BOOT.replace("VERSION", v))
print("ok")
