import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The census save step picks releases again for repos an alert froze while the census ran.
const script = fileURLToPath(new URL("../../scripts/census-refrozen.sh", import.meta.url));

const advisories = (freeze: { repo: string; after: string }[]) => ({
  schemaVersion: 1,
  updatedAt: "2026-12-10T00:00:00Z",
  advisories: freeze.length ? [{ id: "ZPA-2026-001", freeze }] : [],
  past: [],
});

function refrozen(
  run: { repo: string; after: string }[],
  main: { repo: string; after: string }[],
  rows: { repo: string; latestReleaseAt: string | null }[],
): string {
  const dir = mkdtempSync(join(tmpdir(), "refrozen-"));
  const files = ["run.json", "main.json", "census.json"].map((f) => join(dir, f));
  writeFileSync(files[0] as string, JSON.stringify(advisories(run)));
  writeFileSync(files[1] as string, JSON.stringify(advisories(main)));
  writeFileSync(files[2] as string, JSON.stringify({ rows }));
  return execFileSync("bash", [script, ...files], { encoding: "utf8" }).trim();
}

describe("census-refrozen.sh", () => {
  const freeze = { repo: "owner/plugin", after: "2026-12-02T21:04:11Z" };

  it("lists a repo frozen during the run whose row has a release from after the freeze", () => {
    const rows = [
      { repo: "Owner/Plugin", latestReleaseAt: "2026-12-10T17:06:00.000Z" },
      { repo: "other/plugin", latestReleaseAt: "2026-12-10T17:06:00Z" },
    ];
    expect(refrozen([], [freeze], rows)).toBe("Owner/Plugin");
  });

  it("leaves a repo alone when its release is from before the freeze", () => {
    expect(
      refrozen([], [freeze], [{ repo: "owner/plugin", latestReleaseAt: "2026-12-02T21:04:11Z" }]),
    ).toBe("");
  });

  it("leaves a repo alone when the run already had the same freeze", () => {
    const rows = [{ repo: "owner/plugin", latestReleaseAt: "2026-12-10T17:06:00Z" }];
    expect(refrozen([freeze], [freeze], rows)).toBe("");
  });

  it("lists a repo whose freeze moved earlier during the run", () => {
    const later = { repo: "owner/plugin", after: "2026-12-09T00:00:00Z" };
    const rows = [{ repo: "owner/plugin", latestReleaseAt: "2026-12-05T00:00:00Z" }];
    expect(refrozen([later], [freeze], rows)).toBe("owner/plugin");
  });

  it("ignores rows without a release and repos with no row", () => {
    const rows = [{ repo: "owner/plugin", latestReleaseAt: null }];
    expect(refrozen([], [freeze, { repo: "gone/repo", after: freeze.after }], rows)).toBe("");
  });
});
