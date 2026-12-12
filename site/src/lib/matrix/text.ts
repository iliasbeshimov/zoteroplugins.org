/**
 * Text helpers for reading references: folding, DOI and arXiv extraction, years, a title guess.
 * Adapted from Source Finder (MIT, same owner), content/match.js: fold, stripLabel, doiReadings,
 * arxivId, yearsIn, titleGuess.
 */

// Letters with no accent to take off, spelt out as a reader writes them without it.
const PLAIN: Record<string, string> = {
  ø: "o",
  Ø: "O",
  ł: "l",
  Ł: "L",
  æ: "ae",
  Æ: "AE",
  œ: "oe",
  Œ: "OE",
  ß: "ss",
  đ: "d",
  Đ: "D",
  ð: "d",
  Ð: "D",
  þ: "th",
  Þ: "Th",
  ı: "i",
};

/** Lower case, accents and ligatures folded, curly quotes straightened. */
export function fold(s: unknown): string {
  return String(s ?? "")
    .replace(/[øØłŁæÆœŒßđĐðÐþÞı]/g, (c) => PLAIN[c] ?? c)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .toLowerCase();
}

/** Words of any script: letters and digits, single spaces. Tags and entities are dropped first. */
export function normalize(s: unknown): string {
  return fold(String(s ?? "").replace(/<[^>]+>/g, " "))
    .replace(/&(?:amp|lt|gt|quot|apos|#\d+);/g, " ")
    .replace(/(\p{L})-\s+(\p{L})/gu, "$1$2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The words that count when comparing titles: three characters or more. */
export const words = (s: unknown): string[] =>
  normalize(s)
    .split(" ")
    .filter((w) => w.length >= 3);

/** "12. Smith J..." or "[12] Smith J..." becomes "Smith J...": the printed label is no part of it. */
export function stripLabel(text: unknown): string {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(
      /^(?:\[\s*\d{1,4}\s*\]|\(\s*\d{1,4}\s*\)|\d{1,3}[.)](?=\s)|\d{1,3}\s+(?=\p{Lu}))\s*/u,
      "",
    );
}

const DOI_AT = /\b10\.\d{4,9}\/[^\s"<>]+/i;
const TAIL = /[.,;:\]'"’”]+$/;
const PAGE_WORD =
  /\/(?:full|abstract|pdf|epdf|pdfdirect|fulltext|full-text|html|meta|summary|references|figures)\/?$/i;

function trimDOI(d: string): string {
  let v = d.replace(TAIL, "");
  // A closing bracket belongs to the DOI only when the DOI opened it.
  while (v.endsWith(")") && (v.match(/\(/g) || []).length < (v.match(/\)/g) || []).length) {
    v = v.slice(0, -1).replace(TAIL, "");
  }
  return v.toLowerCase();
}

/**
 * Readings of the DOI a reference prints, most likely first, lower case. Only the first DOI is read.
 * A reference list set in narrow columns breaks a long DOI across lines ("10.1038/s41467- 023-41217-6"):
 * the mended reading comes first, the reading as written second.
 */
export function doiReadings(text: unknown): string[] {
  const out: string[] = [];
  const add = (d: string) => {
    const v = trimDOI(d);
    let core = v;
    while (PAGE_WORD.test(core)) core = core.replace(PAGE_WORD, "");
    for (const x of [core, v]) if (/^10\.\d{4,9}\/\S+$/.test(x) && !out.includes(x)) out.push(x);
  };
  const s = String(text ?? "");
  const m = DOI_AT.exec(s);
  if (!m) return out;
  const raw = m[0];
  const rest = s.slice(m.index + raw.length);
  const next = /^\s+([^\s"<>]+)/.exec(rest)?.[1] ?? "";
  const isYear = (w: string) => /^(?:1[5-9]|20)\d\d[.,;]?$/.test(w);
  const remainder =
    next &&
    /^[-./_]?[\w()./-]*\d[\w()./-]*[.,;]?$/.test(next) &&
    !isYear(next) &&
    !/^pmid/i.test(next);
  if (remainder && (/[-./_(]$/.test(raw) || /^[-./_]/.test(next))) {
    add(raw + next);
    if (raw.endsWith("-")) add(raw.slice(0, -1) + next);
  }
  add(raw);
  return out;
}

/** The arXiv number a reference prints ("arXiv:1706.03762", "arxiv.org/abs/1706.03762v2"), or null. */
export function arxivId(text: unknown): string | null {
  const s = String(text ?? "");
  const m = /arxiv[:\s./a-z]*?(\d{4}\.\d{4,5})(?:v\d+)?/i.exec(s);
  if (m) return m[1];
  const corr = /\bCoRR\b[,\s]*(?:abs\/)?(\d{4}\.\d{4,5})/i.exec(s);
  if (corr) return corr[1];
  const old = /arxiv[:\s]+([a-z-]+(?:\.[a-z]{2})?\/\d{7})/i.exec(s);
  return old ? old[1].toLowerCase() : null;
}

/** Years printed in a reference, outside its DOI and web addresses. */
export function yearsIn(text: unknown, now = new Date().getFullYear()): number[] {
  const s = String(text ?? "")
    .replace(/\b10\.\d{4,9}\/\S+/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
  const out: number[] = [];
  for (const m of s.matchAll(
    /(?:(?<![\d/.])|(?<=\p{L}{2}\.)(?<!\bpp\.))(1[89]\d\d|20\d\d)(?![\d/])/gu,
  )) {
    const y = Number(m[1]);
    if (y >= 1800 && y <= now + 1 && !out.includes(y)) out.push(y);
  }
  return out;
}

const NAME_WORD =
  /^(?:\p{Lu}[\p{L}'’-]*\.?|and|&|et|al\.?|van|von|de|der|den|da|dos|del|la|le|di)$/u;
const VENUE =
  /^In\s+\p{Lu}|\b(?:Proceedings|Proc\.|Conference|Workshop|Symposium|Advances in|Transactions|arXiv|CoRR|preprint)\b/u;
const DESCRIPTOR =
  /\s*[([](?:doctoral dissertation|ph\.?\s?d\.? (?:thesis|dissertation)|master'?s thesis|thesis|data ?set|computer software|software|computer program)[^)\]]*[)\]]/gi;
const YEAR_ALONE = /(?:^|\()(?:1[5-9]|20)\d\d[a-z]?\)?$|\(n\.d\.\)$/;

/**
 * The likeliest title in a reference: the sentence with the most words, counting against commas
 * and initials (author lists are full of both). Null when nothing reads like a title.
 */
export function titleGuess(text: unknown): string | null {
  const s = stripLabel(text)
    .replace(/\b10\.\d{4,9}\/\S+/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(DESCRIPTOR, "");
  let best: { t: string; score: number } | null = null;
  let index = 0;
  let afterYear = false;
  for (const seg of s.split(/(?<=[.?!])\s+(?=[A-Z0-9"“'‘(\p{Lu}])|[“”"]/u)) {
    const raw = seg.trim().replace(/[.,;:]+$/, "");
    const t = raw.replace(/,\s*(?:19|20)\d\d$/, "");
    if (!t) continue;
    const titleSlot = afterYear;
    afterYear = YEAR_ALONE.test(raw);
    const n = t.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
    const commas = (t.match(/,/g) || []).length;
    const initials = (t.match(/\b[A-Z]{1,3}\b(?![a-z])/g) || []).length;
    let score = n - 2 * commas - 2 * initials;
    const tokens = t.split(/\s+/).map((w) => w.replace(/[,;]$/, ""));
    const names =
      tokens.length >= 2 &&
      tokens.every((w) => NAME_WORD.test(w)) &&
      (/\s(?:and|&)\s/.test(t) || commas >= 1);
    if (names && (index === 0 || commas >= 2)) score -= index === 0 ? 100 : 6;
    if (VENUE.test(t)) score -= 4;
    if (titleSlot && !names) score += 3;
    if ((n >= 3 || (titleSlot && n >= 2)) && (!best || score > best.score)) best = { t, score };
    index++;
  }
  return best && best.score >= 3 ? best.t.slice(0, 250) : null;
}

/** Whether a surname occurs in the text as a word (accents ignored; "van der Berg" as a run). */
export function hasName(textNorm: string, family: string): boolean {
  const f = normalize(family);
  if (!f || f.length < 2) return false;
  return ` ${textNorm} `.includes(` ${f} `);
}

/**
 * Whether a surname is the reference's first author: in the name before the first comma, "and" or
 * "&" ("Pandy MG,", "Jimmy Lei Ba,", "Hochreiter, S.", "Diederik Kingma and"). Adapted from Source
 * Finder's leadsWith.
 */
export function leadsWith(text: string, family: string): boolean {
  const f = normalize(family);
  if (!f || f.length < 2) return false;
  const chunk = stripLabel(text).split(/[,;]|\s(?:and|&)\s/)[0];
  const head = normalize(chunk)
    .split(" ")
    .slice(0, 3 + f.split(" ").length)
    .join(" ");
  return ` ${head} `.includes(` ${f} `);
}
