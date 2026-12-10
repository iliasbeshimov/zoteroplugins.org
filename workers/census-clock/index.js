// Starts scheduled workflows on time. GitHub runs a workflow's own schedule hours late (census.yml:
// 6 to 23 hours from 2026-10 to 2026-12, and not at all on 2026-12-02; security-watch.yml's first
// hourly slot never came), so this Worker asks for the same runs at the same times:
// - the census: refresh daily at 03:17 UTC, full on Sundays at 04:43. The workflow skips a run
//   (if_due) whose snapshot is already saved that day, so GitHub's late one then does nothing;
// - the security watch: every hour at :17. It skips itself (if_due) when a watch started in the
//   last 30 minutes, so GitHub's own run, late or on time, doesn't double it.
//
// Secret GITHUB_TOKEN: a fine-grained token with Actions read and write on
// iliasbeshimov/zoteroplugins.org only. Logs: `pnpm exec wrangler tail zoteroplugins-census-clock`.

const WORKFLOWS = "https://api.github.com/repos/iliasbeshimov/zoteroplugins.org/actions/workflows";
const TRIES = 3;

// What to start at a trigger's scheduled time. wrangler.toml has "17 * * * *" and "43 4 * * SUN";
// read the time, not event.cron, so it doesn't hang on how Cloudflare spells the cron.
export function jobsAt(scheduledTime) {
  const t = new Date(scheduledTime);
  if (t.getUTCMinutes() === 43) {
    return t.getUTCDay() === 0 && t.getUTCHours() === 4
      ? [{ workflow: "census.yml", inputs: { mode: "full", if_due: "true" }, label: "census full" }]
      : [];
  }
  const jobs = [
    { workflow: "security-watch.yml", inputs: { if_due: "true" }, label: "security watch" },
  ];
  if (t.getUTCHours() === 3)
    jobs.push({
      workflow: "census.yml",
      inputs: { mode: "refresh", if_due: "true" },
      label: "census refresh",
    });
  return jobs;
}

async function dispatch(token, job) {
  let last = "";
  for (let i = 1; i <= TRIES; i++) {
    try {
      const res = await fetch(`${WORKFLOWS}/${job.workflow}/dispatches`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "zoteroplugins-census-clock",
        },
        body: JSON.stringify({ ref: "main", inputs: job.inputs }),
      });
      // 204 until now; a 200 with the run's details is also a start.
      if (res.ok) {
        console.log(`census-clock: ${job.label} run requested`);
        return null;
      }
      last = `${res.status} ${(await res.text()).slice(0, 300)}`;
      // A bad token or a renamed workflow won't fix itself; anything else may.
      if (res.status === 401 || res.status === 403 || res.status === 404) break;
    } catch (err) {
      last = `network: ${err}`;
    }
    if (i < TRIES) await new Promise((r) => setTimeout(r, 20_000 * i));
  }
  return `GitHub refused the ${job.label} run: ${last}`;
}

export default {
  async scheduled(event, env) {
    if (!env.GITHUB_TOKEN) throw new Error("census-clock: the GITHUB_TOKEN secret isn't set");
    // each on its own: one refused doesn't hold up the other
    const errors = (
      await Promise.all(jobsAt(event.scheduledTime).map((j) => dispatch(env.GITHUB_TOKEN, j)))
    ).filter(Boolean);
    if (errors.length) throw new Error(`census-clock: ${errors.join("; ")}`);
  },
};
