import { describe, it, expect } from "vitest";
import {
  parseDocumentZones,
  parseZoneDirective,
} from "@/lib/document-zones";

describe("parseZoneDirective", () => {
  it("recognizes frontmatter, mainmatter, and backmatter directives with flexible spacing and casing", () => {
    expect(parseZoneDirective("<!-- frontmatter -->")).toBe("front");
    expect(parseZoneDirective("<!-- mainmatter -->")).toBe("main");
    expect(parseZoneDirective("<!-- backmatter -->")).toBe("back");
    expect(parseZoneDirective("<!--frontmatter-->")).toBe("front");
    expect(parseZoneDirective("   <!--\tMAINMATTER  -->  \t")).toBe("main");
    expect(parseZoneDirective("<!-- BackMatter -->")).toBe("back");
  });

  it("rejects indented code, inline text, blockquotes, and normal HTML comments", () => {
    expect(parseZoneDirective("    <!-- frontmatter -->")).toBeNull();
    expect(parseZoneDirective("\t<!-- mainmatter -->")).toBeNull();
    expect(parseZoneDirective("text <!-- frontmatter -->")).toBeNull();
    expect(parseZoneDirective("<!-- frontmatter --> text")).toBeNull();
    expect(parseZoneDirective("`<!-- frontmatter -->`")).toBeNull();
    expect(parseZoneDirective("> <!-- frontmatter -->")).toBeNull();
    expect(parseZoneDirective("<!-- /frontmatter -->")).toBeNull();
    expect(parseZoneDirective("<!-- frontmatter memo -->")).toBeNull();
    expect(parseZoneDirective("<!-- note: <!-- mainmatter --> -->")).toBeNull();
    expect(parseZoneDirective("<!-- pagebreak -->")).toBeNull();
    expect(parseZoneDirective("<!-- a --> <!-- backmatter -->")).toBeNull();
    expect(parseZoneDirective(null as unknown as string)).toBeNull();
  });
});

describe("parseDocumentZones", () => {
  it("returns the entire document as a single main zone when no directives exist", () => {
    const md = ["# 第1章 はじめに", "", "本文テキスト1", "本文テキスト2"].join("\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "main",
        startLine: 1,
        endLine: 4,
        directiveLine: null,
        content: md,
      },
    ]);
  });

  it("handles empty string, whitespace-only input, and non-string input safely", () => {
    expect(parseDocumentZones("")).toEqual([
      {
        zone: "main",
        startLine: 1,
        endLine: 1,
        directiveLine: null,
        content: "",
      },
    ]);

    expect(parseDocumentZones("   \n  ")).toEqual([
      {
        zone: "main",
        startLine: 1,
        endLine: 2,
        directiveLine: null,
        content: "   \n  ",
      },
    ]);

    expect(parseDocumentZones(undefined as unknown as string)).toEqual([
      {
        zone: "main",
        startLine: 1,
        endLine: 1,
        directiveLine: null,
        content: "",
      },
    ]);
  });

  it("splits front and main zones and excludes directive lines from every zone body", () => {
    const md = [
      "<!-- frontmatter -->",
      "# まえがき",
      "前付けの本文です。",
      "<!-- mainmatter -->",
      "# 第1章 本編",
      "本編の本文です。",
    ].join("\n");

    const zones = parseDocumentZones(md);

    expect(zones).toEqual([
      {
        zone: "front",
        startLine: 2,
        endLine: 3,
        directiveLine: 1,
        content: "# まえがき\n前付けの本文です。",
      },
      {
        zone: "main",
        startLine: 5,
        endLine: 6,
        directiveLine: 4,
        content: "# 第1章 本編\n本編の本文です。",
      },
    ]);
    for (const z of zones) {
      expect(z.content).not.toContain("<!-- frontmatter -->");
      expect(z.content).not.toContain("<!-- mainmatter -->");
    }
  });

  it("splits front, main, and back zones in order of appearance", () => {
    const md = [
      "<!-- frontmatter -->",
      "はじめに",
      "<!-- mainmatter -->",
      "# 第1章",
      "本文",
      "<!-- backmatter -->",
      "# 付録A",
      "参考文献",
    ].join("\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "front",
        startLine: 2,
        endLine: 2,
        directiveLine: 1,
        content: "はじめに",
      },
      {
        zone: "main",
        startLine: 4,
        endLine: 5,
        directiveLine: 3,
        content: "# 第1章\n本文",
      },
      {
        zone: "back",
        startLine: 7,
        endLine: 8,
        directiveLine: 6,
        content: "# 付録A\n参考文献",
      },
    ]);
  });

  it("supports implicit main zone followed by backmatter and skips leading blank lines before frontmatter", () => {
    const mainAndBack = [
      "# 第1章",
      "本文",
      "<!-- backmatter -->",
      "# あとがき",
    ].join("\n");

    expect(parseDocumentZones(mainAndBack)).toEqual([
      {
        zone: "main",
        startLine: 1,
        endLine: 2,
        directiveLine: null,
        content: "# 第1章\n本文",
      },
      {
        zone: "back",
        startLine: 4,
        endLine: 4,
        directiveLine: 3,
        content: "# あとがき",
      },
    ]);

    const leadingBlankFront = [
      "",
      "   ",
      "<!-- frontmatter -->",
      "まえがき",
      "<!-- backmatter -->",
      "付録",
    ].join("\n");

    expect(parseDocumentZones(leadingBlankFront)).toEqual([
      {
        zone: "front",
        startLine: 4,
        endLine: 4,
        directiveLine: 3,
        content: "まえがき",
      },
      {
        zone: "back",
        startLine: 6,
        endLine: 6,
        directiveLine: 5,
        content: "付録",
      },
    ]);
  });

  it("represents empty zones (consecutive directives or directive at EOF) with null line bounds", () => {
    const consecutive = [
      "<!-- frontmatter -->",
      "<!-- mainmatter -->",
      "本文",
      "<!-- backmatter -->",
    ].join("\n");

    expect(parseDocumentZones(consecutive)).toEqual([
      {
        zone: "front",
        startLine: null,
        endLine: null,
        directiveLine: 1,
        content: "",
      },
      {
        zone: "main",
        startLine: 3,
        endLine: 3,
        directiveLine: 2,
        content: "本文",
      },
      {
        zone: "back",
        startLine: null,
        endLine: null,
        directiveLine: 4,
        content: "",
      },
    ]);
  });

  it("normalizes CRLF line endings while preserving accurate 1-based line numbers", () => {
    const md = [
      "<!-- frontmatter -->",
      "まえがき",
      "<!-- mainmatter -->",
      "本編",
    ].join("\r\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "front",
        startLine: 2,
        endLine: 2,
        directiveLine: 1,
        content: "まえがき",
      },
      {
        zone: "main",
        startLine: 4,
        endLine: 4,
        directiveLine: 3,
        content: "本編",
      },
    ]);
  });

  it("ignores directives inside fenced code blocks, indented code blocks, and inline code", () => {
    const md = [
      "<!-- frontmatter -->",
      "```markdown",
      "<!-- mainmatter -->",
      "~~~",
      "```",
      "````markdown",
      "```",
      "<!-- mainmatter -->",
      "````",
      "~~~html",
      "```",
      "<!-- backmatter -->",
      "~~~",
      "    <!-- mainmatter -->",
      "\t<!-- backmatter -->",
      "インラインコード `<!-- mainmatter -->` と `<!--` の説明",
      "<!-- mainmatter -->",
      "本編",
      "```",
      "<!-- backmatter -->",
    ].join("\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "front",
        startLine: 2,
        endLine: 16,
        directiveLine: 1,
        content: [
          "```markdown",
          "<!-- mainmatter -->",
          "~~~",
          "```",
          "````markdown",
          "```",
          "<!-- mainmatter -->",
          "````",
          "~~~html",
          "```",
          "<!-- backmatter -->",
          "~~~",
          "    <!-- mainmatter -->",
          "\t<!-- backmatter -->",
          "インラインコード `<!-- mainmatter -->` と `<!--` の説明",
        ].join("\n"),
      },
      {
        zone: "main",
        startLine: 18,
        endLine: 20,
        directiveLine: 17,
        content: ["本編", "```", "<!-- backmatter -->"].join("\n"),
      },
    ]);
  });

  it("ignores directives inside single-line and multi-line HTML comments while recognizing directives after comments close", () => {
    const md = [
      "<!-- frontmatter -->",
      "<!-- note: <!-- mainmatter --> -->",
      "<!--",
      "<!-- mainmatter -->",
      "-->",
      "本文テキスト <!-- コメント開始",
      "<!-- mainmatter -->",
      "コメント終了 --> <!-- 再オープン",
      "<!-- mainmatter -->",
      "-->",
      "    <!-- インデントされたコードはHTMLコメント開始ではない",
      "<!-- mainmatter -->",
      "本編",
      "<!--",
      "コメント終了 -->",
      "<!-- backmatter -->",
      "付録",
    ].join("\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "front",
        startLine: 2,
        endLine: 11,
        directiveLine: 1,
        content: [
          "<!-- note: <!-- mainmatter --> -->",
          "<!--",
          "<!-- mainmatter -->",
          "-->",
          "本文テキスト <!-- コメント開始",
          "<!-- mainmatter -->",
          "コメント終了 --> <!-- 再オープン",
          "<!-- mainmatter -->",
          "-->",
          "    <!-- インデントされたコードはHTMLコメント開始ではない",
        ].join("\n"),
      },
      {
        zone: "main",
        startLine: 13,
        endLine: 15,
        directiveLine: 12,
        content: ["本編", "<!--", "コメント終了 -->"].join("\n"),
      },
      {
        zone: "back",
        startLine: 17,
        endLine: 17,
        directiveLine: 16,
        content: "付録",
      },
    ]);
  });

  it("ignores duplicate directives and keeps them as normal comments in the active zone", () => {
    const md = [
      "<!-- frontmatter -->",
      "まえがき1",
      "<!-- frontmatter -->",
      "まえがき2",
      "<!-- mainmatter -->",
      "本編1",
      "<!-- mainmatter -->",
      "本編2",
      "<!-- backmatter -->",
      "付録1",
      "<!-- backmatter -->",
      "付録2",
    ].join("\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "front",
        startLine: 2,
        endLine: 4,
        directiveLine: 1,
        content: "まえがき1\n<!-- frontmatter -->\nまえがき2",
      },
      {
        zone: "main",
        startLine: 6,
        endLine: 8,
        directiveLine: 5,
        content: "本編1\n<!-- mainmatter -->\n本編2",
      },
      {
        zone: "back",
        startLine: 10,
        endLine: 12,
        directiveLine: 9,
        content: "付録1\n<!-- backmatter -->\n付録2",
      },
    ]);
  });

  it("ignores out-of-order directives (e.g. back -> front, back -> main, main -> front) as normal comments", () => {
    const backThenFrontAndMain = [
      "<!-- backmatter -->",
      "付録",
      "<!-- frontmatter -->",
      "前付け相当だが無視",
      "<!-- mainmatter -->",
      "本編相当だが無視",
    ].join("\n");

    expect(parseDocumentZones(backThenFrontAndMain)).toEqual([
      {
        zone: "back",
        startLine: 2,
        endLine: 6,
        directiveLine: 1,
        content: [
          "付録",
          "<!-- frontmatter -->",
          "前付け相当だが無視",
          "<!-- mainmatter -->",
          "本編相当だが無視",
        ].join("\n"),
      },
    ]);

    const mainThenFront = [
      "<!-- mainmatter -->",
      "本編",
      "<!-- frontmatter -->",
      "本編の続き",
    ].join("\n");

    expect(parseDocumentZones(mainThenFront)).toEqual([
      {
        zone: "main",
        startLine: 2,
        endLine: 4,
        directiveLine: 1,
        content: "本編\n<!-- frontmatter -->\n本編の続き",
      },
    ]);

    const implicitMainThenFrontThenBack = [
      "冒頭本文",
      "<!-- frontmatter -->",
      "本文続き",
      "<!-- backmatter -->",
      "付録",
    ].join("\n");

    expect(parseDocumentZones(implicitMainThenFrontThenBack)).toEqual([
      {
        zone: "main",
        startLine: 1,
        endLine: 3,
        directiveLine: null,
        content: "冒頭本文\n<!-- frontmatter -->\n本文続き",
      },
      {
        zone: "back",
        startLine: 5,
        endLine: 5,
        directiveLine: 4,
        content: "付録",
      },
    ]);
  });
});
