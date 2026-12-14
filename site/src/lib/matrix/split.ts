import { arxivId, doiReadings, stripLabel, yearsIn } from "./text.ts";

/** What one pasted entry is: an identifier alone, a reference, or (no author or year) a title. */
export type Kind = "doi" | "arxiv" | "ref" | "title";

export interface Entry {
  text: string;
  kind: Kind;
  /** The DOI read from the text (the likeliest first), lower case. */
  dois: string[];
  arxiv: string | null;
}

export const LIMITS = { bytes: 100 * 1024, lines: 300, entries: 100, rows: 200 } as const;

export interface Split {
  /** Set when the paste was refused before anything was read. */
  refused: "size" | "lines" | null;
  entries: Entry[];
  /** Entries past the cap of one paste. */
  over: number;
}

const HEADING =
  /^(?:references?|bibliography|works cited|reference list|sources|literature)\s*:?$/i;
const LABEL = /^\s*(?:\[\s*\d{1,3}\s*\]|\(\s*\d{1,3}\s*\)|\d{1,3}\s*[.)])\s+/;

/** What a bare identifier looks like once the address around it is taken off. */
function identifierOnly(s: string): { doi?: string; arxiv?: string } | null {
  const doi = doiReadings(s)[0];
  let rest = s;
  if (doi) {
    // A whole address holding the DOI counts as the identifier; so does "doi:" before it.
    rest = rest.replace(/\S*\b10\.\d{4,9}\/\S+/i, " ");
    rest = rest.replace(/\b(?:doi|url|link)\b\s*[:.]?/gi, " ");
    rest = rest.replace(/\s10\.\d{4,9}\/\S*/g, " ");
    return /[\p{L}\p{N}]/u.test(rest.replace(/\b(?:https?|www)\b/gi, "")) ? null : { doi };
  }
  const ax = arxivId(s);
  if (ax) {
    rest = rest.replace(/\S*arxiv\S*/gi, " ").replace(/\d{4}\.\d{4,5}(?:v\d+)?/g, " ");
    rest = rest.replace(/\b(?:abs|pdf|arxiv|preprint|eprint|cs\.[a-z]{2}|stat\.[a-z]{2})\b/gi, " ");
    return /[\p{L}\p{N}]/u.test(rest) ? null : { arxiv: ax };
  }
  return null;
}

const AUTHORISH =
  /(?:^|[\s(])\p{Lu}[\p{L}'’-]+,?\s+(?:\p{Lu}{1,3}\b[,.]?|\p{Lu}\.\s?(?:\p{Lu}\.)?)|(?:^|\s)\p{Lu}\.\s?(?:\p{Lu}\.\s?)?\p{Lu}[\p{L}'’-]+,|\bet al\b/u;

export function classify(raw: string): Entry {
  const text = stripLabel(raw);
  const dois = doiReadings(text);
  const arxiv = arxivId(text);
  const bare = dois.length || arxiv ? identifierOnly(text) : null;
  let kind: Kind;
  if (bare?.doi) kind = "doi";
  else if (bare?.arxiv) kind = "arxiv";
  else if (dois.length || arxiv || yearsIn(text).length || AUTHORISH.test(text)) kind = "ref";
  else kind = "title";
  return { text, kind, dois, arxiv };
}

const isIdentifierWord = (w: string) =>
  /^(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/\S+$/i.test(w) ||
  /^(?:arxiv:)?\d{4}\.\d{4,5}(?:v\d+)?$/i.test(w);

/** A line of identifiers only, separated by spaces, commas or semicolons, is one entry each. */
function expandIdentifiers(line: string): string[] {
  const parts = line.split(/[\s,;]+/).filter(Boolean);
  return parts.length > 1 && parts.every(isIdentifierWord) ? parts : [line];
}

const startsEntry = (line: string) =>
  LABEL.test(line) || AUTHORISH.test(line.slice(0, 60)) || /^\p{Lu}[^.]{0,60}\(\d{4}/u.test(line);

/** Lines of one reference wrapped over several: a PDF's line breaks, a hanging indent. */
function joinWrapped(lines: string[]): string[] {
  const indented = lines.filter((l) => /^(?:\t|\s{2,})\S/.test(l)).length;
  const hanging = indented > 0 && indented < lines.length && !/^\s/.test(lines[0]);
  const out: string[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    // Identifier lines stand alone, unless one follows a reference that was cut short.
    const idPrev = prev !== undefined && !!identifierOnly(prev);
    const cont =
      prev !== undefined &&
      !idPrev &&
      !(identifierOnly(line) && idPrev) &&
      !LABEL.test(line) &&
      ((hanging && /^\s/.test(line)) ||
        (!hanging &&
          !/^\s*10\.\d{4,9}\//.test(line) &&
          (/^\s*[\p{Ll}\d]/u.test(line) || /[,\-&:;]$|\band$/.test(prev)) &&
          !startsEntry(line.trim())));
    if (cont) out[out.length - 1] = `${prev} ${line.trim()}`;
    else out.push(line.trim());
  }
  return out;
}

/** Splits a paste into entries. The limits are checked first, before anything is read. */
export function splitPaste(input: string): Split {
  if (new Blob([input]).size > LIMITS.bytes) return { refused: "size", entries: [], over: 0 };
  const text = input.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  if (lines.length > LIMITS.lines) return { refused: "lines", entries: [], over: 0 };

  const blocks = text
    .split(/\n[ \t]*\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  let raws: string[];
  const labelled = lines.filter((l) => LABEL.test(l)).length;
  if (blocks.length > 1 && blocks.some((b) => b.includes("\n")) && labelled < 2) {
    // Blank-line separated: the lines inside a block belong to one reference.
    raws = blocks.flatMap((b) => {
      const ls = b
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !HEADING.test(l));
      // A block of several lines that each start a reference is a list; otherwise it is one wrapped reference.
      return ls.filter((l) => startsEntry(l)).length >= 2 ? joinWrapped(ls) : [ls.join(" ")];
    });
  } else if (labelled >= 2) {
    // Numbered: a label starts an entry; lines without one continue it.
    raws = [];
    for (const l of lines) {
      if (!l.trim()) continue;
      if (LABEL.test(l) || !raws.length) raws.push(l.trim());
      else raws[raws.length - 1] = `${raws[raws.length - 1]} ${l.trim()}`;
    }
  } else {
    raws = joinWrapped(lines.filter((l) => l.trim()));
  }
  const entries = raws
    .flatMap((r) => expandIdentifiers(r.trim()))
    .map((r) => stripLabel(r))
    .filter((r) => r.length >= 4 && !HEADING.test(r))
    .map(classify);
  return {
    refused: null,
    entries: entries.slice(0, LIMITS.entries),
    over: Math.max(0, entries.length - LIMITS.entries),
  };
}

/** Seconds the lookups will take: identifiers about two a second, references about one a second. */
export function estimateSeconds(entries: Entry[]): number {
  const ids = entries.filter((e) => e.kind === "doi" || e.kind === "arxiv").length;
  const refs = entries.length - ids;
  return Math.ceil(ids * 0.5 + refs * 1.1 + Math.ceil(entries.length / 50));
}

const secondsText = (s: number) =>
  s < 60 ? `${Math.max(5, Math.round(s / 5) * 5)} seconds` : `${Math.round(s / 60)} minutes`;

/** "23 entries: 9 identifiers, 14 references to look up · about 25 seconds". */
export function previewLine(entries: Entry[]): string {
  const ids = entries.filter((e) => e.kind === "doi" || e.kind === "arxiv").length;
  const refs = entries.length - ids;
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const parts = [
    ids ? n(ids, "identifier") : "",
    refs ? `${n(refs, "reference")} to look up` : "",
  ].filter(Boolean);
  return `${n(entries.length, "entry", "entries")}: ${parts.join(", ")} · about ${secondsText(estimateSeconds(entries))}`;
}
