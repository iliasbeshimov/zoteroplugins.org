/**
 * A measured run of the real lookup code against the live services: 40 messy references from the
 * test set, pasted as one block, split and resolved one request at a time, then one OpenAlex pass
 * for abstracts. Prints the time and the states. Run by hand: node scripts/matrix-measured-run.ts
 */
import { readFileSync } from "node:fs";
import { browserNet, Client } from "../src/lib/matrix/net.ts";
import { fetchAbstracts, resolveEntry } from "../src/lib/matrix/resolve.ts";
import { splitPaste } from "../src/lib/matrix/split.ts";

const DIR = new URL("../test/fixtures/matrix/", import.meta.url);
type Case = { text: string; truth?: string | null };
const all = [
  ...(JSON.parse(readFileSync(new URL("cases.json", DIR), "utf8")) as Case[]),
  ...(JSON.parse(readFileSync(new URL("cases-manual.json", DIR), "utf8")) as Case[]),
];
// Every third case, so the list mixes the six reference lists and the hand-written ones.
const picked = all.filter((_, i) => i % 3 === 0).slice(0, 40);
const paste = picked.map((c) => c.text).join("\n");

const split = splitPaste(paste);
console.log(`pasted ${picked.length} references; split into ${split.entries.length} entries`);
const client = new Client(browserNet());
const t0 = Date.now();
const states: Record<string, number> = {};
const dois: string[] = [];
let wrongFound = 0;
for (const [i, e] of split.entries.entries()) {
  const out = await resolveEntry(e, client);
  states[out.state] = (states[out.state] ?? 0) + 1;
  if (out.state === "found") {
    dois.push(out.rec.doi);
    const truth = split.entries.length === picked.length ? picked[i].truth : null;
    if (truth && truth.toLowerCase() !== out.rec.doi.toLowerCase()) wrongFound++;
  }
}
const lookupMs = Date.now() - t0;
const t1 = Date.now();
const abs = await fetchAbstracts(dois, client);
const absMs = Date.now() - t1;
console.log(
  JSON.stringify(
    {
      entries: split.entries.length,
      states,
      wrongFoundAgainstKnownTruth: wrongFound,
      lookupSeconds: +(lookupMs / 1000).toFixed(1),
      abstractSeconds: +(absMs / 1000).toFixed(1),
      totalSeconds: +((lookupMs + absMs) / 1000).toFixed(1),
      foundWithAbstract: [...abs.values()].filter(Boolean).length,
      found: dois.length,
      health: client.health,
    },
    null,
    2,
  ),
);
