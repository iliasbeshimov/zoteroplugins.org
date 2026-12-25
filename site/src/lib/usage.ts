// The estimates are computed in the schema package (schema/src/usage.ts), so the catalogue Zotero
// Atlas reads carries the same numbers as the site.

import { FIXED_TIPS } from "./fixedTips.ts";

export type { Growth } from "@atlas/schema";
export { fmtUse, loadGrowth, loadUsage } from "@atlas/schema/usage";

/** The tooltip that explains the number wherever it's shown. */
export const USE_TIP = FIXED_TIPS.use;
