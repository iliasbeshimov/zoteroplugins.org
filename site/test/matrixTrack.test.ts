import { describe, expect, it } from "vitest";
import {
  clickValue,
  entryBucket,
  foundBucket,
  TRACK_EVENTS,
  trackPayload,
} from "../src/lib/matrix/track.ts";

describe("zp:track allow-list", () => {
  it("passes a lookup with fixed values and packs them", () => {
    expect(
      trackPayload({
        event: "matrix_lookup",
        entries: "11-25",
        service: "ok",
        example: "own",
        found: "76-100",
      }),
    ).toEqual({
      name: "matrix_lookup",
      controlValue: "11-25|ok|own",
      results: "76-100",
    });
  });

  it("passes an export", () => {
    expect(
      trackPayload({ event: "matrix_export", format: "ris", example: "example", rows: "1-10" }),
    ).toEqual({
      name: "matrix_export",
      controlValue: "ris|example",
      results: "1-10",
    });
  });

  it("names only the two events", () => {
    expect(TRACK_EVENTS.sort()).toEqual(["matrix_export", "matrix_lookup"]);
  });

  it("rejects anything not on the list", () => {
    const ok = { event: "matrix_export", format: "csv", example: "own", rows: "26-50" };
    expect(trackPayload(ok)).not.toBeNull();
    const bad: unknown[] = [
      null,
      undefined,
      "matrix_export",
      [],
      {},
      { ...ok, event: "ui_click" },
      { ...ok, event: "__proto__" },
      { ...ok, event: "constructor" },
      { ...ok, format: "markdown" },
      { ...ok, format: "csv|own" },
      { ...ok, format: "CSV" },
      { ...ok, format: 1 },
      { ...ok, rows: "7" },
      { ...ok, rows: "1-10 " },
      { ...ok, extra: "Braun & Clarke (2006)" },
      { event: "matrix_export", format: "csv", example: "own" },
      { event: "matrix_lookup", entries: "1-10", service: "ok", example: "own" },
      {
        event: "matrix_lookup",
        entries: "1-10",
        service: "ok",
        example: "own",
        found: "Using thematic analysis in psychology",
      },
      { event: "matrix_lookup", entries: "1-10", service: "fine", example: "own", found: "0-25" },
    ];
    for (const b of bad) expect(trackPayload(b)).toBeNull();
  });

  it("a value can't carry text from the table: an object that stringifies to a bucket is refused", () => {
    expect(
      trackPayload({
        event: "matrix_export",
        format: { toString: () => "csv" },
        example: "own",
        rows: "1-10",
      }),
    ).toBeNull();
  });

  it("buckets", () => {
    expect([1, 10, 11, 25, 26, 50, 51, 100].map(entryBucket)).toEqual([
      "1-10",
      "1-10",
      "11-25",
      "11-25",
      "26-50",
      "26-50",
      "51-100",
      "51-100",
    ]);
    expect([0, 25, 26, 50, 51, 75, 76, 100].map(foundBucket)).toEqual([
      "0-25",
      "0-25",
      "26-50",
      "26-50",
      "51-75",
      "51-75",
      "76-100",
      "76-100",
    ]);
  });
});

describe("quiet region guard", () => {
  it("a menu or field inside a quiet region sends no value", () => {
    expect(clickValue(true, "SELECT", "Braun")).toBeUndefined();
    expect(clickValue(true, "input", "10.1/abc")).toBeUndefined();
    expect(clickValue(true, "TEXTAREA", "notes")).toBeUndefined();
  });
  it("buttons keep their fixed value, and outside a quiet region nothing changes", () => {
    expect(clickValue(true, "BUTTON", "on")).toBe("on");
    expect(clickValue(false, "SELECT", "Zotero 7")).toBe("Zotero 7");
  });
});
