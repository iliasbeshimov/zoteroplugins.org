// Starts the census on time. GitHub runs census.yml's own schedule hours late (6 to 23 hours
// from 2026-10 to 2026-12, and not at all on 2026-12-02), so this Worker asks for the same runs
// at the same times: refresh daily at 03:17 UTC, full on Sundays at 04:43. The workflow skips a
// run (if_due) whose snapshot is already saved that day, so GitHub's late one then does nothing.
//
// Secret GITHUB_TOKEN: a fine-grained token with Actions read and write on
// iliasbeshimov/zoteroplugins.org only. Logs: `pnpm exec wrangler tail zoteroplugins-census-clock`.

const DISPATCH =
  "https://api.github.com/repos/iliasbeshimov/zoteroplugins.org/actions/workflows/census.yml/dispatches";
const TRIES = 3;

// The Sunday trigger in wrangler.toml ("43 4 * * SUN") is the only one in the 04:00 UTC hour. Read
// from the scheduled time, not event.cron, so it doesn't hang on how Cloudflare spells the cron.
function modeAt(scheduledTime) {
  const t = new Date(scheduledTime);
  return t.getUTCDay() === 0 && t.getUTCHours() === 4 ? "full" : "refresh";
}

export default {
  async scheduled(event, env) {
    const mode = modeAt(event.scheduledTime);
    if (!env.GITHUB_TOKEN) throw new Error("census-clock: the GITHUB_TOKEN secret isn't set");
    let last = "";
    for (let i = 1; i <= TRIES; i++) {
      try {
        const res = await fetch(DISPATCH, {
          method: "POST",
          headers: {
            authorization: `Bearer ${env.GITHUB_TOKEN}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "zoteroplugins-census-clock",
          },
          body: JSON.stringify({ ref: "main", inputs: { mode, if_due: "true" } }),
        });
        // 204 until now; a 200 with the run's details is also a start.
        if (res.ok) {
          console.log(`census-clock: ${mode} run requested`);
          return;
        }
        last = `${res.status} ${(await res.text()).slice(0, 300)}`;
        // A bad token or a renamed workflow won't fix itself; anything else may.
        if (res.status === 401 || res.status === 403 || res.status === 404) break;
      } catch (err) {
        last = `network: ${err}`;
      }
      if (i < TRIES) await new Promise((r) => setTimeout(r, 20_000 * i));
    }
    throw new Error(`census-clock: GitHub refused the ${mode} run: ${last}`);
  },
};
