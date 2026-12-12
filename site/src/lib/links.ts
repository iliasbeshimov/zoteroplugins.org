/** Where people respond to or report on a card: this project's GitHub repository. */
export const REPO = "https://github.com/iliasbeshimov/zoteroplugins.org";
export const REPORT_URL = `${REPO}/issues/new`;
export const RESPOND_URL = `${REPO}/issues/new?template=card-response.yml`;
/** Ideas sent with the suggestion box (components/IdeaBox.astro): public issues labelled `idea`. */
export const IDEAS_URL = `${REPO}/issues?q=label%3Aidea`;
export const SITE = "https://zoteroplugins.org";
/**
 * The census data archived on Zenodo, for citing: the concept DOI, which always resolves to the
 * latest snapshot (the first, of 2026-12-08, is 10.5281/zenodo.24989734).
 */
export const DATA_DOI = "https://doi.org/10.5281/zenodo.24989733";
export const DATA_TITLE = "Zotero plugins on GitHub: census data from zoteroplugins.org";
/** Our accounts elsewhere: in the footer and in the Organization sameAs (lib/meta.ts). */
export const BLUESKY = "https://bsky.app/profile/zoteroplugins.org";
export const LINKEDIN = "https://www.linkedin.com/company/zoteroplugins/";
/** The README badge's Markdown: the grade image, linked to the plugin's page. */
export const badgeMarkdown = (slug: string) =>
  `[![Zotero Plugins grade](${SITE}/badge/${slug}.svg)](${SITE}/p/${slug})`;
/** The same badge in HTML, for a documentation site or project page that isn't Markdown. */
export const badgeHtml = (slug: string) =>
  `<a href="${SITE}/p/${slug}"><img src="${SITE}/badge/${slug}.svg" alt="Zotero Plugins grade"></a>`;
/** The downloads badge's Markdown, linked to the plugin's page like the grade badge. */
export const downloadsBadgeMarkdown = (slug: string) =>
  `[![Downloads](${SITE}/badge/${slug}/downloads.svg)](${SITE}/p/${slug})`;
/** The plugin page offers the README badge at these grades; below them, the developer checklist. */
export const offersBadge = (grade: string) => grade === "A+" || grade === "A" || grade === "B";
/** Where librarians and readers write to us; forwards to the maintainer. */
export const CONTACT = "hello@zoteroplugins.org";
export const mailto = (subject: string) =>
  `mailto:${CONTACT}?subject=${encodeURIComponent(subject)}`;
/**
 * zoteroatlas.com, home of Zotero Atlas, our plugin that brings the catalogue into Zotero. The
 * utm_ parameters tell that site's analytics which spot here the visit came from.
 */
export const atlasLink = (
  medium:
    | "band"
    | "install-sheet"
    | "install-guide"
    | "home-hero"
    | "home-section"
    | "plugin-page"
    | "zotero-11"
    | "setup",
) =>
  `https://zoteroatlas.com/?utm_source=zoteroplugins.org&utm_medium=${medium}&utm_campaign=atlas`;
