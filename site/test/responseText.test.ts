import { describe, expect, it } from "vitest";
import { blocks, foldMessage, inline } from "../src/lib/response-text.ts";

describe("developer response text", () => {
  it("escapes HTML before adding any tag", () => {
    expect(inline(`<script>alert("x")</script> **bold**`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; <strong>bold</strong>",
    );
    expect(inline("`<b>` and **`x`**")).toBe("<code>&lt;b&gt;</code> and **<code>x</code>**");
  });

  it("links only http and https addresses", () => {
    expect(inline("[docs](https://example.com/a) and javascript:alert(1)")).toBe(
      '<a href="https://example.com/a" rel="nofollow ugc noopener">docs</a> and javascript:alert(1)',
    );
    expect(inline("[x](javascript:alert(1))")).toBe("[x](javascript:alert(1))");
    expect(inline("See https://aka.ms/vs/17/release/vc_redist.x64.exe.")).toBe(
      'See <a href="https://aka.ms/vs/17/release/vc_redist.x64.exe" rel="nofollow ugc noopener">https://aka.ms/vs/17/release/vc_redist.x64.exe</a>.',
    );
  });

  it("renders headings, lists with continuation lines, and indented code", () => {
    const md = [
      "# Conditional download",
      "",
      " During initialization on Windows:",
      " 1. Zocrates provisions a local Python",
      "    environment.",
      " 2. It checks the runtime first.",
      "",
      " - wheelInstallTarget is a local file:",
      "   ```javascript",
      '     const res = await fetch(rootURI + "backend/zocrates.whl");',
      "   ```",
      "",
      " ---",
      "plain text",
    ].join("\n");
    expect(blocks(md)).toEqual([
      '<p class="rh"><strong>Conditional download</strong></p>',
      "<p>During initialization on Windows:</p>",
      "<ol><li>Zocrates provisions a local Python environment.</li><li>It checks the runtime first.</li></ol>",
      "<ul><li>wheelInstallTarget is a local file:</li></ul>",
      "<pre><code>const res = await fetch(rootURI + &quot;backend/zocrates.whl&quot;);</code></pre>",
      "<p>plain text</p>",
    ]);
  });

  it("keeps a message's line breaks, as GitHub shows them, and renders quotes", () => {
    expect(
      blocks(
        "Release: v1\nAsset: x.xpi\n\nUnderstood.\n\n> outside what\n> we can check.\n\nThanks",
      ),
    ).toEqual([
      "<p>Release: v1<br>Asset: x.xpi</p>",
      "<p>Understood.</p>",
      "<blockquote><p>outside what<br>we can check.</p></blockquote>",
      "<p>Thanks</p>",
    ]);
    expect(blocks("> a <b>\n>\n> b")).toEqual([
      "<blockquote><p>a &lt;b&gt;</p><p>b</p></blockquote>",
    ]);
  });

  it("folds after about 60 words, at a sentence end, with the same rule for every message", () => {
    const sentence = "We checked it in the release and it works as you describe it here. ";
    const long = `Thanks for explaining this.\n\n${sentence.repeat(12)}\n\nThe finding stays.`;
    const f = foldMessage(long);
    expect(f.shown[0]).toBe("<p>Thanks for explaining this.</p>");
    expect(f.shown[1]).toMatch(/^<p>We checked .*describe it here\.<\/p>$/);
    expect(f.shown.join("").replace(/<[^>]+>/g, "").length).toBeLessThanOrEqual(400);
    expect(f.more.at(-1)).toBe("<p>The finding stays.</p>");
    expect(f.moreWords).toBeGreaterThan(25);
    // nothing in the message is lost
    const text = (h: string[]) =>
      h
        .join(" ")
        .replace(/<[^>]+>/g, " ")
        .split(/\s+/)
        .filter(Boolean);
    expect([...text(f.shown), ...text(f.more)]).toEqual(text(blocks(long)));
  });

  it("keeps a message whole when little would fold", () => {
    expect(foldMessage("One paragraph.\n\nAnother one.").more).toEqual([]);
    const link = `${"word ".repeat(55)}.\n\nDetails: https://github.com/iliasbeshimov/zoteroplugins.org/blob/main/docs/methodology.md`;
    expect(foldMessage(link).more).toEqual([]); // a long link is under 25 words
    const one = `${"Sentence with words in it. ".repeat(40)}`;
    expect(foldMessage(one).shown).toHaveLength(1);
    expect(foldMessage(one).more).toHaveLength(1);
  });
});
