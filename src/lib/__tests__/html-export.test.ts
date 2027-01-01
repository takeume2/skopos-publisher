import { describe, it, expect } from "vitest";
import { buildStandaloneHtmlDocument } from "@/lib/html-export";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("buildStandaloneHtmlDocument (#343)", () => {
  it("builds a self-contained HTML document with DOCTYPE, lang, escaped title, embedded CSS, and expanded data URL images", async () => {
    const markdown = [
      "---",
      'title: "Q1 <Report> & \\"Summary\\""',
      "lang: en",
      "theme: business",
      "---",
      "",
      "# Overview",
      "",
      "![Sample Chart](asset:chart_1)",
    ].join("\n");

    const { html, title } = await buildStandaloneHtmlDocument(
      markdown,
      { "asset:chart_1": SAMPLE_PNG_DATA_URL },
      { locale: "en" }
    );

    expect(title).toBe('Q1 <Report> & "Summary"');
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html.endsWith("</html>")).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain(
      "<title>Q1 &lt;Report&gt; &amp; &quot;Summary&quot;</title>"
    );
    expect(html).toContain("<style>");
    expect(html).toContain("</style>");
    expect(html).toContain("@media print");
    expect(html).toContain("print-color-adjust: exact");
    expect(html).toContain(SAMPLE_PNG_DATA_URL);
    expect(html).not.toMatch(/<script\b/i);
  });

  it("defaults document lang to locale when frontmatter lang is omitted", async () => {
    const markdown = "# 日本語ドキュメント\n\n本文テキスト。";

    const { html, title } = await buildStandaloneHtmlDocument(markdown, {}, {
      locale: "ja",
    });

    expect(title).toBe("日本語ドキュメント");
    expect(html).toContain('<html lang="ja">');
    expect(html).toContain("<title>日本語ドキュメント</title>");
    expect(html).toContain("本文テキスト。");
    expect(html).not.toMatch(/<script\b/i);
  });

  it("escapes </style sequences inside embedded CSS so the style tag cannot be broken", async () => {
    const markdown = [
      "---",
      'title: "Style Escape Test"',
      'header_left: "Before </style> Middle </STYLE> After"',
      "---",
      "",
      "# Section",
    ].join("\n");

    const { html } = await buildStandaloneHtmlDocument(markdown, {}, {
      locale: "ja",
    });

    const closingStyleTags = html.match(/<\/style>/gi) ?? [];
    expect(closingStyleTags).toHaveLength(1);
    expect(html).toContain("<\\/style>");
    expect(html).not.toMatch(/<script\b/i);
  });

  it("forces endnote footnote placement in standalone HTML export even when frontmatter uses footnote (#355)", async () => {
    const markdown = [
      "---",
      'title: "Standalone Footnote Test"',
      "cover: false",
      "toc: false",
      "back_cover: false",
      "footnote_placement: footnote",
      "---",
      "",
      "本文中の脚注参照[^1]です。",
      "",
      "[^1]: 単体HTMLでは文書末尾に配置される脚注。",
    ].join("\n");

    const { html } = await buildStandaloneHtmlDocument(markdown, {}, {
      locale: "ja",
    });

    expect(html).toContain("data-footnotes");
    expect(html).toContain('href="#user-content-fn-1"');
    expect(html).toContain("単体HTMLでは文書末尾に配置される脚注。");
    expect(html).not.toContain('class="doc-footnote"');
    expect(html).not.toContain("float: footnote");
    expect(html).not.toContain("@footnote");
  });
});
