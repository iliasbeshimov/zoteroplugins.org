import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Advisories } from "@atlas/schema";
import { describe, expect, it } from "vitest";

// The hourly security watch is Python with no dependencies (scripts/security); its tests run
// here so the pre-push gate and CI run them too.
const dir = fileURLToPath(new URL("../../scripts/security/", import.meta.url));
const python = process.env.PYTHON ?? "python3";

describe("security watch", () => {
  it("passes its own tests", () => {
    const out = execFileSync(python, ["-m", "unittest", "discover", "-s", dir, "-p", "test_*.py"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GITHUB_ACTIONS: "" },
    });
    expect(out).toBe("");
  });

  it("writes data/advisories.json the schema accepts", () => {
    const docs = JSON.parse(
      execFileSync(python, [`${dir}test_watch.py`, "--samples"], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_ACTIONS: "" },
      }),
    ) as unknown[];
    expect(docs.length).toBeGreaterThanOrEqual(6);
    for (const doc of docs) {
      const parsed = Advisories.safeParse(doc);
      expect(parsed.error?.issues ?? []).toEqual([]);
    }
    const [warned, paused, whole, lifted, withdrawn] = docs.map((d) => Advisories.parse(d));
    expect(warned?.advisories[0]?.install).toBe("warned");
    expect(paused?.advisories[0]?.install).toBe("paused");
    expect(paused?.advisories[0]?.freeze).toHaveLength(1);
    expect(whole?.advisories[0]?.packages[0]?.versions).toEqual(["*"]);
    expect(lifted?.past[0]?.liftedAt).toBeTruthy();
    expect(withdrawn?.retired).toEqual(["ZPA-2026-001"]);
  });
});
