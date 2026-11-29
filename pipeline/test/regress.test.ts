import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginProfile } from "@atlas/schema";
import { describe, expect, it } from "vitest";
import { paths } from "../src/paths.ts";
import { uncachedRelease } from "../src/profile/regress.ts";

describe("regress", () => {
  it("names a profile whose release file isn't cached instead of rebuilding it from another file", async () => {
    const p = JSON.parse(
      await readFile(join(paths.generated, "paper-mind", "profile.json"), "utf8"),
    ) as PluginProfile;
    const empty = await mkdtemp(join(tmpdir(), "regress-"));
    expect(await uncachedRelease(p, empty)).toMatch(/isn't in the local cache/);
    expect(await uncachedRelease({ ...p, install: null } as PluginProfile, empty)).toBeNull();
  });
});
