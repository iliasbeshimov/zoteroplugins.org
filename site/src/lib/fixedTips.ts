/**
 * Tooltip texts that are the same on every page they appear on (what "Stars" or "Low concern"
 * means). Tip.astro leaves them out of the HTML and marks the label with data-tip; Base.astro's
 * script puts the text in from here when the label is hovered, tapped or focused. Each plugin page
 * then carries only what's particular to that plugin, and the texts load once, with the script.
 *
 * No imports: the browser bundle includes this file.
 */
export const FIXED_TIPS = {
  use: "An estimate of how many copies of Zotero have it: Zotero downloads each new version once for every copy that has the plugin, so we count the downloads of its most-downloaded recent release. Rounded. Plugins that update from outside GitHub count low.",
  downloads:
    "All-time downloads of its release files from GitHub, counting every update. Installs from elsewhere aren't counted.",
  releases:
    "Versions published on GitHub. Everyone who has the plugin downloads each one again, which adds up in Downloads.",
  thisVersion:
    "Downloads of its latest release since it came out. A new release starts from zero; Downloads counts every release.",
  age: "Time since its GitHub repository was created. The plugin can be younger than its repository.",
  stars: "People who starred the repository on GitHub: a rough measure of interest.",
  contributors:
    "People who have committed code to this plugin. Bots don't count, nor do the authors of a template or project it was copied from.",
  licence: "The licence the code is published under, as GitHub reports it.",
  size: "The size of its .xpi file.",
  current: "The newest stable Zotero release.",
  low: "Low concern: normal for plugins that do this job. Listed so you know.",
  medium: "Medium concern: worth reading before you install. One medium finding makes the grade B.",
  high: "High concern: a serious problem. One high finding makes the grade C.",
  unknown: "We couldn't check this yet.",
  named:
    "The address is in its code, but we didn't trace a request to it. It may be a link or unused.",
  unencrypted:
    "Reached over plain http://, so anyone on the network in between can read what's sent.",
  seen: "It contacted this address when we ran it in Zotero.",
  found: "The worst finding in these three areas sets the grade.",
  before: "Facts to help you decide. They don't change the grade.",
} as const;

export type FixedTip = keyof typeof FIXED_TIPS;

const byText = new Map<string, FixedTip>(
  (Object.entries(FIXED_TIPS) as [FixedTip, string][]).map(([k, v]) => [v, k]),
);

/** The key of a fixed tooltip text, or null for one that's particular to a page. */
export const fixedTipKey = (text: string): FixedTip | null => byText.get(text) ?? null;
