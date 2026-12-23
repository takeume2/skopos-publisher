import { describe, it, expect } from "vitest";
import {
  parseDocumentZones,
  parseZoneDirective,
  resolveHeadingZoneBoundaryIds,
  toggleZoneDirectiveAtHeading,
} from "@/lib/document-zones";

describe("parseZoneDirective", () => {
  it("recognizes only mainmatter and backmatter directives with flexible spacing and casing, and ignores frontmatter", () => {
    expect(parseZoneDirective("<!-- frontmatter -->")).toBeNull();
    expect(parseZoneDirective("<!--frontmatter-->")).toBeNull();
    expect(parseZoneDirective("<!-- FRONTMATTER -->")).toBeNull();
    expect(parseZoneDirective("<!-- mainmatter -->")).toBe("main");
    expect(parseZoneDirective("<!-- backmatter -->")).toBe("back");
    expect(parseZoneDirective("<!--mainmatter-->")).toBe("main");
    expect(parseZoneDirective("   <!--\tMAINMATTER  -->  \t")).toBe("main");
    expect(parseZoneDirective("<!-- BackMatter -->")).toBe("back");
  });

  it("rejects indented code, inline text, blockquotes, and normal HTML comments", () => {
    expect(parseZoneDirective("    <!-- mainmatter -->")).toBeNull();
    expect(parseZoneDirective("\t<!-- backmatter -->")).toBeNull();
    expect(parseZoneDirective("text <!-- mainmatter -->")).toBeNull();
    expect(parseZoneDirective("<!-- mainmatter --> text")).toBeNull();
    expect(parseZoneDirective("`<!-- mainmatter -->`")).toBeNull();
    expect(parseZoneDirective("> <!-- backmatter -->")).toBeNull();
    expect(parseZoneDirective("<!-- /mainmatter -->")).toBeNull();
    expect(parseZoneDirective("<!-- mainmatter memo -->")).toBeNull();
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

  it("splits preceding text into front and following text into main when mainmatter is present, excluding the directive line", () => {
    const md = [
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
        startLine: 1,
        endLine: 2,
        directiveLine: null,
        content: "# まえがき\n前付けの本文です。",
      },
      {
        zone: "main",
        startLine: 4,
        endLine: 5,
        directiveLine: 3,
        content: "# 第1章 本編\n本編の本文です。",
      },
    ]);
    for (const z of zones) {
      expect(z.content).not.toContain("<!-- mainmatter -->");
    }
  });

  it("does not create an empty front zone when only blank lines precede mainmatter", () => {
    const md = [
      "",
      "   ",
      "<!-- mainmatter -->",
      "# 第1章 本編",
      "本文",
    ].join("\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "main",
        startLine: 4,
        endLine: 5,
        directiveLine: 3,
        content: "# 第1章 本編\n本文",
      },
    ]);
  });

  it("splits front, main, and back zones when both mainmatter and backmatter are present", () => {
    const md = [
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
        startLine: 1,
        endLine: 1,
        directiveLine: null,
        content: "はじめに",
      },
      {
        zone: "main",
        startLine: 3,
        endLine: 4,
        directiveLine: 2,
        content: "# 第1章\n本文",
      },
      {
        zone: "back",
        startLine: 6,
        endLine: 7,
        directiveLine: 5,
        content: "# 付録A\n参考文献",
      },
    ]);
  });

  it("supports implicit main zone followed by backmatter and skips leading blank lines before backmatter", () => {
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

    const leadingBlankBack = [
      "",
      "   ",
      "<!-- backmatter -->",
      "付録",
    ].join("\n");

    expect(parseDocumentZones(leadingBlankBack)).toEqual([
      {
        zone: "back",
        startLine: 4,
        endLine: 4,
        directiveLine: 3,
        content: "付録",
      },
    ]);
  });

  it("represents empty zones (consecutive directives or directive at EOF) with null line bounds", () => {
    const consecutive = [
      "序文",
      "<!-- mainmatter -->",
      "<!-- backmatter -->",
    ].join("\n");

    expect(parseDocumentZones(consecutive)).toEqual([
      {
        zone: "front",
        startLine: 1,
        endLine: 1,
        directiveLine: null,
        content: "序文",
      },
      {
        zone: "main",
        startLine: null,
        endLine: null,
        directiveLine: 2,
        content: "",
      },
      {
        zone: "back",
        startLine: null,
        endLine: null,
        directiveLine: 3,
        content: "",
      },
    ]);
  });

  it("normalizes CRLF line endings while preserving accurate 1-based line numbers", () => {
    const md = [
      "まえがき",
      "<!-- mainmatter -->",
      "本編",
    ].join("\r\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "front",
        startLine: 1,
        endLine: 1,
        directiveLine: null,
        content: "まえがき",
      },
      {
        zone: "main",
        startLine: 3,
        endLine: 3,
        directiveLine: 2,
        content: "本編",
      },
    ]);
  });

  it("ignores directives inside fenced code blocks, indented code blocks, and inline code", () => {
    const md = [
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
        startLine: 1,
        endLine: 15,
        directiveLine: null,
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
        startLine: 17,
        endLine: 19,
        directiveLine: 16,
        content: ["本編", "```", "<!-- backmatter -->"].join("\n"),
      },
    ]);
  });

  it("ignores directives inside single-line and multi-line HTML comments while recognizing directives after comments close", () => {
    const md = [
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
        startLine: 1,
        endLine: 10,
        directiveLine: null,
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
        startLine: 12,
        endLine: 14,
        directiveLine: 11,
        content: ["本編", "<!--", "コメント終了 -->"].join("\n"),
      },
      {
        zone: "back",
        startLine: 16,
        endLine: 16,
        directiveLine: 15,
        content: "付録",
      },
    ]);
  });

  it("treats legacy <!-- frontmatter --> as a plain HTML comment rather than a zone directive", () => {
    const md = [
      "<!-- frontmatter -->",
      "本文のみ",
    ].join("\n");

    expect(parseDocumentZones(md)).toEqual([
      {
        zone: "main",
        startLine: 1,
        endLine: 2,
        directiveLine: null,
        content: "<!-- frontmatter -->\n本文のみ",
      },
    ]);
  });

  it("ignores duplicate directives and keeps them as normal comments in the active zone", () => {
    const md = [
      "まえがき1",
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
        startLine: 1,
        endLine: 1,
        directiveLine: null,
        content: "まえがき1",
      },
      {
        zone: "main",
        startLine: 3,
        endLine: 5,
        directiveLine: 2,
        content: "本編1\n<!-- mainmatter -->\n本編2",
      },
      {
        zone: "back",
        startLine: 7,
        endLine: 9,
        directiveLine: 6,
        content: "付録1\n<!-- backmatter -->\n付録2",
      },
    ]);
  });

  it("ignores out-of-order directives (e.g. back -> main) as normal comments", () => {
    const backThenMain = [
      "<!-- backmatter -->",
      "付録",
      "<!-- mainmatter -->",
      "本編相当だが無視",
    ].join("\n");

    expect(parseDocumentZones(backThenMain)).toEqual([
      {
        zone: "back",
        startLine: 2,
        endLine: 4,
        directiveLine: 1,
        content: [
          "付録",
          "<!-- mainmatter -->",
          "本編相当だが無視",
        ].join("\n"),
      },
    ]);

    const implicitMainThenBackThenMain = [
      "冒頭本文",
      "<!-- backmatter -->",
      "付録1",
      "<!-- mainmatter -->",
      "付録2",
    ].join("\n");

    expect(parseDocumentZones(implicitMainThenBackThenMain)).toEqual([
      {
        zone: "main",
        startLine: 1,
        endLine: 1,
        directiveLine: null,
        content: "冒頭本文",
      },
      {
        zone: "back",
        startLine: 3,
        endLine: 5,
        directiveLine: 2,
        content: "付録1\n<!-- mainmatter -->\n付録2",
      },
    ]);
  });
});

describe("resolveHeadingZoneBoundaryIds & toggleZoneDirectiveAtHeading", () => {
  it("inserts, moves without duplication, switches, and removes zone directives before headings while preserving YAML frontmatter and code blocks", () => {
    const base = [
      "---",
      'title: "テスト"',
      "---",
      "",
      "# まえがき",
      "",
      "```md",
      "<!-- mainmatter -->",
      "```",
      "",
      "# 第1章",
      "",
      "# 第2章",
      "",
      "# 付録A",
    ].join("\n");

    // 1. Insert mainmatter before # 第1章 (line 11)
    const withMain = toggleZoneDirectiveAtHeading(base, 11, "main");
    expect(withMain).toContain("<!-- mainmatter -->\n# 第1章");
    expect(withMain).toContain("```md\n<!-- mainmatter -->\n```");
    expect(
      resolveHeadingZoneBoundaryIds(withMain, [
        { id: "h-preface", line: 5 },
        { id: "h-ch1", line: 12 },
        { id: "h-ch2", line: 14 },
        { id: "h-app", line: 16 },
      ])
    ).toEqual({ main: "h-ch1", back: null });

    // 2. Move mainmatter to # 第2章 (line 14) without duplicating
    const movedMain = toggleZoneDirectiveAtHeading(withMain, 14, "main");
    expect(movedMain).not.toContain("<!-- mainmatter -->\n# 第1章");
    expect(movedMain).toContain("<!-- mainmatter -->\n# 第2章");
    expect(movedMain.match(/<!-- mainmatter -->/g)).toHaveLength(2); // 1 in code block + 1 moved

    // 3. Insert backmatter before # 付録A (line 16)
    const withBoth = toggleZoneDirectiveAtHeading(movedMain, 16, "back");
    expect(withBoth).toContain("<!-- mainmatter -->\n# 第2章");
    expect(withBoth).toContain("<!-- backmatter -->\n# 付録A");
    expect(
      resolveHeadingZoneBoundaryIds(withBoth, [
        { id: "h-preface", line: 5 },
        { id: "h-ch1", line: 11 },
        { id: "h-ch2", line: 14 },
        { id: "h-app", line: 17 },
      ])
    ).toEqual({ main: "h-ch2", back: "h-app" });

    // 4. Remove backmatter from # 付録A (line 17)
    const removedBack = toggleZoneDirectiveAtHeading(withBoth, 17, "back");
    expect(removedBack).not.toContain("<!-- backmatter -->");
    expect(removedBack).toContain("<!-- mainmatter -->\n# 第2章");

    // 5. Remove mainmatter from # 第2章 (line 14) -> returns to base
    const removedAll = toggleZoneDirectiveAtHeading(removedBack, 14, "main");
    expect(removedAll).toBe(base);
  });
});
