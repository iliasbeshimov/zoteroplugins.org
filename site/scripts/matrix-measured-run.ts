/**
 * A measured run of the real lookup code against the live services: 40 messy references from the
 * test set, pasted as one block, split and resolved one request at a time, then one OpenAlex pass
 * for abstracts. Prints the time and the states. Run by hand: node scripts/matrix-measured-run.ts
 */
import { readFileSync } from "node:fs";
import { browserNet, Client } from "../src/lib/matrix/net.ts";
import { fetchAbstracts, resolveEntry } from "../src/lib/matrix/resolve.ts";
import { splitPaste } from "../src/lib/matrix/split.ts";
import { normalize } from "../src/lib/matrix/text.ts";

const DIR = new URL("../test/fixtures/matrix/", import.meta.url);
type Case = { text: string; truth?: string | null; alt?: string[] };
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
let judged = 0;
for (const e of split.entries) {
  const out = await resolveEntry(e, client);
  states[out.state] = (states[out.state] ?? 0) + 1;
  if (out.state === "found") {
    dois.push(out.rec.doi);
    // Each entry is matched to its case by its own text, so the count holds when the split differs from the list.
    const key = normalize(e.text).slice(0, 60);
    const c = picked.find(
      (p) => normalize(p.text).includes(key) || key.includes(normalize(p.text).slice(0, 60)),
    );
    if (c) {
      judged++;
      const okDois = [c.truth, ...(c.alt ?? [])]
        .filter(Boolean)
        .map((d) => String(d).toLowerCase());
      if (!okDois.includes(out.rec.doi.toLowerCase())) wrongFound++;
    }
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
      foundJudgedAgainstACase: judged,
      wrongFound,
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
// "0 wrong" must mean something: most Found rows have to have been judged, and none wrong.
if (judged < Math.floor(dois.length * 0.8) || wrongFound > 0) {
  console.error(`FAILED: ${judged} of ${dois.length} Found rows judged, ${wrongFound} wrong`);
  process.exit(1);
}
