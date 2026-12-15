import { describe, expect, it } from "vitest";
import { unsigned } from "../src/profile/updates.ts";

describe("the update file's final address", () => {
  it("drops the signature GitHub adds to a release file's address", () => {
    expect(
      unsigned(
        "https://release-assets.githubusercontent.com/github-production-release-asset/1/abc?sp=r&sig=x&jwt=a.b.c",
      ),
    ).toBe("https://release-assets.githubusercontent.com/github-production-release-asset/1/abc");
    expect(unsigned("https://objects.githubusercontent.com/x/y?X-Amz-Signature=z")).toBe(
      "https://objects.githubusercontent.com/x/y",
    );
  });
  it("leaves every other address as it is", () => {
    for (const u of [
      "https://raw.githubusercontent.com/o/r/main/update.json",
      "https://example.org/updates.json?channel=beta",
      "https://release-assets.githubusercontent.com/a/b",
      "not a url",
    ])
      expect(unsigned(u)).toBe(u);
  });
});
