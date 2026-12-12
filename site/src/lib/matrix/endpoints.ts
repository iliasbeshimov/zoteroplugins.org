/** The addresses the matrix page asks. Pure: the page and the fixture recorder both build them here. */
export const CROSSREF = "https://api.crossref.org";
export const DATACITE = "https://api.datacite.org";
export const OPENALEX = "https://api.openalex.org";

/** What a search asks Crossref for. The abstract stays in: it comes free with the match. */
export const SEARCH_SELECT =
  "DOI,title,author,issued,type,container-title,abstract,volume,issue,page,publisher,ISBN,URL";

export const crossrefWork = (doi: string) => `${CROSSREF}/works/${encodeURIComponent(doi)}`;

export const crossrefSearch = (text: string) =>
  `${CROSSREF}/works?query.bibliographic=${encodeURIComponent(text)}&rows=3&select=${SEARCH_SELECT}`;

export const dataciteWork = (doi: string) => `${DATACITE}/dois/${encodeURIComponent(doi)}`;

/** A DOI with a comma or bar in it can't ride in OpenAlex's `filter`; the page skips it. */
export const batchable = (doi: string) => !/[,|]/.test(doi);

export const openAlexBatch = (dois: string[]) =>
  `${OPENALEX}/works?filter=doi:${dois.map(encodeURIComponent).join("|")}&per-page=${Math.max(dois.length, 1)}&select=doi,abstract_inverted_index`;

/** Where Crossref's JATS abstracts and OpenAlex's inverted index both end up: the same shape. */
export const OPENALEX_BATCH = 50;
