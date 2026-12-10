import { describe, expect, it } from "vitest";

// The census-clock Worker (workers/census-clock/index.js): what it starts at each trigger's time.
type Job = { workflow: string; inputs: Record<string, string>; label: string };
const url = new URL("../../workers/census-clock/index.js", import.meta.url).href;
const { jobsAt } = (await import(url)) as { jobsAt: (t: number) => Job[] };
const at = (iso: string) =>
  jobsAt(Date.parse(iso)).map((j) => `${j.workflow} ${JSON.stringify(j.inputs)}`);

describe("census-clock", () => {
  it("starts the security watch every hour at :17, with if_due", () => {
    expect(at("2026-12-10T22:17:00Z")).toEqual(['security-watch.yml {"if_due":"true"}']);
    expect(at("2026-12-13T04:17:00Z")).toEqual(['security-watch.yml {"if_due":"true"}']);
  });

  it("adds the daily census refresh at 03:17", () => {
    expect(at("2026-12-10T03:17:00Z")).toEqual([
      'security-watch.yml {"if_due":"true"}',
      'census.yml {"mode":"refresh","if_due":"true"}',
    ]);
  });

  it("starts the full census on Sundays at 04:43, and nothing else then", () => {
    expect(at("2026-12-13T04:43:00Z")).toEqual(['census.yml {"mode":"full","if_due":"true"}']);
    expect(at("2026-12-10T04:43:00Z")).toEqual([]);
  });
});
