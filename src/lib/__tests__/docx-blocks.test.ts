import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import { resolveDocxHeadingStyle, resolveDocxTheme } from "@/lib/docx/theme";
import {
  inferHeadingHighlightFromBadges,
  normalizeHeadingHighlightKind,
  parseCardsStartComment,
  parseCodeBlockHeader,
  resolveCodeBlockFontSizeHalfPt,
} from "@/lib/docx/convert-blocks";
import { parseMarkdownToMdast } from "@/lib/docx/convert-body";
import { DEFAULT_FRONTMATTER } from "@/types/document";

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: EOCD signature not found");
  }
  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < cdEntries; i++) {
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, compressionMethod === 0 ? Buffer.from(rawData) : inflateRawSync(rawData));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function assertWellFormedXml(xml: string, label: string): Document {
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  const err = parsed.querySelector("parsererror");
  expect(err, `Invalid XML in ${label}: ${err?.textContent ?? ""}`).toBeNull();
  return parsed;
}

function extractDocumentXml(buffer: Buffer): string {
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: EOCD signature not found");
  }
  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < cdEntries; i++) {
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    if (name === "word/document.xml") {
      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const rawData = buffer.subarray(dataStart, dataStart + compressedSize);
      return (compressionMethod === 0 ? Buffer.from(rawData) : inflateRawSync(rawData)).toString("utf8");
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return "";
}

function extractTables(docXml: string): string[] {
  return (docXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? []).filter(
    (tbl) => !tbl.includes("<w:trHeight")
  );
}

function extractParagraphs(docXml: string): string[] {
  const withoutTocSdt = docXml.replace(/<w:sdt>[\s\S]*?<\/w:sdt>/g, "");
  return withoutTocSdt.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
}

describe("docx Phase 2 block conversions (#100)", () => {
  describe("pure helpers", () => {
    it("parses cards start comments with optional explicit column count", () => {
      expect(parseCardsStartComment("<!-- cards -->")).toEqual({ cols: null });
      expect(parseCardsStartComment("<!-- cards: 3 -->")).toEqual({ cols: 3 });
      expect(parseCardsStartComment("<!-- cards cols=4 -->")).toEqual({ cols: 4 });
      expect(parseCardsStartComment("<!-- cards: 9 -->")).toEqual({ cols: null });
      expect(parseCardsStartComment("<!-- not-cards -->")).toBeNull();
    });

    it("normalizes heading highlight aliases including scoping, primary, accent, and none", () => {
      expect(normalizeHeadingHighlightKind("danger")).toBe("critical");
      expect(normalizeHeadingHighlightKind("WARNING")).toBe("medium");
      expect(normalizeHeadingHighlightKind("success")).toBe("low");
      expect(normalizeHeadingHighlightKind("scoping")).toBe("scoping");
      expect(normalizeHeadingHighlightKind("primary")).toBe("primary");
      expect(normalizeHeadingHighlightKind("accent")).toBe("accent");
      expect(normalizeHeadingHighlightKind("none")).toBe("none");
      expect(normalizeHeadingHighlightKind("unknown")).toBeNull();
    });

    it("infers heading highlight kind from badges while skipping inline code", () => {
      const heading = parseMarkdownToMdast("## `:Critical:` :High: Alert").children?.[0];
      expect(inferHeadingHighlightFromBadges(heading?.children ?? [])).toBe("high");

      const codeOnly = parseMarkdownToMdast("## `:Critical:` Only").children?.[0];
      expect(inferHeadingHighlightFromBadges(codeOnly?.children ?? [])).toBeNull();
    });

    it("resolves theme heading styles for scoping, primary, and accent highlights", () => {
      const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");
      expect(resolveDocxHeadingStyle(2, theme, "scoping").shading?.fill).toBe("F5F3FF");
      expect(resolveDocxHeadingStyle(2, theme, "primary").leftBorder?.color).toBe(theme.colors.primary);
      expect(resolveDocxHeadingStyle(2, theme, "accent").leftBorder?.color).toBe(theme.colors.accent);
    });
  });

  describe("cards conversion", () => {
    it("converts <!-- cards --> into a grid table matching resolveCardColumns with left accent border and shading", async () => {
      const md = [
        "<!-- cards -->",
        "- Critical | 2 | Immediate action | critical",
        "- High | 5 | Fix soon | high",
        "- Medium | 8 | Planned | medium",
        "- Custom | 99% | SLA | #0ea5e9",
        "- Plain | 10 | None | none",
        "<!-- /cards -->",
      ].join("\n");

      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      const tables = extractTables(xml);
      expect(tables).toHaveLength(1);

      const tbl = tables[0];
      // 5 items -> resolveCardColumns(5) === 3 columns -> 2 rows x 3 cells
      const gridCols = tbl.match(/<w:gridCol\b/g) ?? [];
      expect(gridCols).toHaveLength(3);
      const rows = tbl.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) ?? [];
      expect(rows).toHaveLength(2);
      expect(rows[0]?.match(/<w:tc\b/g) ?? []).toHaveLength(3);
      expect(rows[1]?.match(/<w:tc\b/g) ?? []).toHaveLength(3);

      // Accent left borders and shading fills
      expect(tbl).toContain('w:fill="FFF1F2"');
      expect(tbl).toContain('w:color="9F1239"');
      expect(tbl).toContain('w:fill="FFF7ED"');
      expect(tbl).toContain('w:color="EA580C"');
      expect(tbl).toContain('w:color="0EA5E9"');
      expect(tbl).toContain("Immediate action");
      expect(tbl).toContain("99%");
    });

    it("respects explicit column count and implicit end without <!-- /cards -->", async () => {
      const md = [
        "<!-- cards: 2 -->",
        "- Info | 3 | Notes | info",
        "- Low | 7 | Minor | low",
        "- Neutral | 4 | Ref | neutral",
        "",
        "Paragraph after implicit cards.",
      ].join("\n");

      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      const tables = extractTables(xml);
      expect(tables).toHaveLength(1);
      expect(tables[0].match(/<w:gridCol\b/g) ?? []).toHaveLength(2);
      expect(tables[0].match(/<w:tr\b/g) ?? []).toHaveLength(2);
      expect(xml).toContain("Paragraph after implicit cards.");
    });

    it("ignores empty <!-- cards --> without swallowing following content", async () => {
      const md = "<!-- cards -->\n\nNormal paragraph.";
      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      expect(extractTables(xml)).toHaveLength(0);
      expect(xml).toContain("Normal paragraph.");
    });
  });

  describe("callout conversion", () => {
    it("converts all 7 callout types (plus ABSTRACT alias) to 1-column shaded tables with thick left border", async () => {
      const md = [
        "> [!NOTE]",
        "> Note body",
        "",
        "> [!WARNING] Custom Warning",
        "> Warning body",
        "",
        "> [!TIP]",
        "> Tip body",
        "",
        "> [!IMPORTANT]",
        "> Important body",
        "",
        "> [!CAUTION]",
        "> Caution body",
        "",
        "> [!ABSTRACT] Executive Summary",
        "> Summary body",
        "",
        "> [!SUCCESS]",
        "> Success body",
      ].join("\n");

      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      const tables = extractTables(xml);
      expect(tables).toHaveLength(7);

      const expected: Array<[string, string, string]> = [
        ["NOTE", "EFF6FF", "3B82F6"],
        ["Custom Warning", "FFFBEB", "D97706"],
        ["TIP", "F0FDFA", "0D9488"],
        ["IMPORTANT", "F5F3FF", "7C3AED"],
        ["CAUTION", "FEF2F2", "DC2626"],
        ["Executive Summary", "ECFEFF", "0891B2"],
        ["SUCCESS", "F0FDF4", "16A34A"],
      ];

      expected.forEach(([title, fill, border], idx) => {
        const tbl = tables[idx];
        expect(tbl.match(/<w:gridCol\b/g) ?? []).toHaveLength(1);
        expect(tbl).toContain(title);
        expect(tbl).toContain(`w:fill="${fill}"`);
        expect(tbl).toContain(`w:color="${border}"`);
        expect(tbl).toContain('w:sz="24"');
      });
    });

    it("preserves regular blockquotes as paragraphs and supports nested lists/tables inside callouts", async () => {
      const md = [
        "> Regular quote",
        "",
        "> [!NOTE] Checklist",
        "> - First item",
        "> - Second item",
      ].join("\n");

      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      const tables = extractTables(xml);
      expect(tables).toHaveLength(1);
      expect(tables[0]).toContain("Checklist");
      expect(tables[0]).toContain("First item");
      expect(tables[0]).toContain("Second item");
      expect(xml).toContain("Regular quote");
    });
  });

  describe("badge conversion", () => {
    it("renders known, Japanese, and generic badges as shaded runs while leaving code untouched", async () => {
      const md = [
        "Risk is :High: and :緊急: with ::Phase 2:: and ::   ::.",
        "",
        "Inline code `:Critical:` stays literal.",
        "",
        "```",
        ":High: in code block",
        "```",
      ].join("\n");

      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      expect(xml).toContain('w:fill="EA580C"');
      expect(xml).toContain(" High ");
      expect(xml).toContain('w:fill="9F1239"');
      expect(xml).toContain(" 緊急 ");
      expect(xml).toContain('w:fill="E2E8F0"');
      expect(xml).toContain(" Phase 2 ");
      expect(xml).toContain("::   ::");
      // Literal code markers should remain with colons
      expect(xml).toContain(":Critical:");
      expect(xml).toContain(":High: in code block");
    });
  });

  describe("heading highlights", () => {
    it("applies explicit <!-- hl: ... --> and badge-derived heading shading with explicit override precedence", async () => {
      const md = [
        "<!-- hl: scoping -->",
        "## Scoping Section",
        "",
        "## :Critical: Critical Finding",
        "",
        "## :Critical: Overridden <!-- hl: info -->",
        "",
        "## :High: Disabled <!-- hl: none -->",
        "",
        "#### :Critical: Level 4 Heading",
      ].join("\n");

      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      const paragraphs = extractParagraphs(xml);

      const scopingP = paragraphs.find((p) => p.includes("Scoping Section")) ?? "";
      expect(scopingP).toContain('w:fill="F5F3FF"');

      const criticalP = paragraphs.find((p) => p.includes("Critical Finding")) ?? "";
      expect(criticalP).toContain('w:fill="FFF1F2"');

      const overriddenP = paragraphs.find((p) => p.includes("Overridden")) ?? "";
      expect(overriddenP).toContain('w:fill="EFF6FF"');

      const disabledP = paragraphs.find((p) => p.includes("Disabled")) ?? "";
      expect(disabledP).not.toContain('w:fill="FFF7ED"');

      const level4P = paragraphs.find((p) => p.includes("Level 4 Heading")) ?? "";
      expect(level4P).not.toContain('w:fill="FFF1F2"');
      // Badge inside H4 still renders with badge shading
      expect(level4P).toContain('w:fill="9F1239"');
    });
  });

  describe("chapter cover conversion", () => {
    it("converts <!-- chapter --> into a page-broken large heading cover with lead and trailing page break", async () => {
      const md = [
        "# Intro",
        "",
        "<!-- chapter -->",
        "# Part 1: Architecture",
        "Overview of the core system.",
        "Second lead paragraph.",
        "<!-- /chapter -->",
        "",
        "## Section 1.1",
      ].join("\n");

      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      const paragraphs = extractParagraphs(xml);
      const chapterHeadingIdx = paragraphs.findIndex((p) => p.includes("Part 1: Architecture"));
      expect(chapterHeadingIdx).toBeGreaterThan(0);
      const spacerP = paragraphs[chapterHeadingIdx - 1] ?? "";
      const chapterHeadingP = paragraphs[chapterHeadingIdx] ?? "";

      expect(spacerP).toContain("<w:pageBreakBefore/>");
      expect(spacerP).toContain("<w:keepNext/>");
      expect(spacerP).toContain('w:after="2400"');
      expect(spacerP).toContain('w:line="20"');
      expect(spacerP).toContain('w:lineRule="exact"');
      expect(spacerP).not.toContain("<w:pBdr>");
      expect(spacerP).not.toContain('w:val="Heading1"');

      expect(chapterHeadingP).not.toContain("<w:pageBreakBefore/>");
      expect(chapterHeadingP).toContain('w:val="Heading1"');
      expect(chapterHeadingP).toContain('w:val="48"');
      expect(chapterHeadingP).toContain("<w:pBdr>");
      expect(chapterHeadingP).toContain("<w:left ");
      expect(chapterHeadingP).toContain('w:before="0"');
      expect(xml).toContain("Overview of the core system.");
      expect(xml).toContain("Second lead paragraph.");
      expect(xml).toContain('<w:br w:type="page"/>');
      expect(xml).toContain("Section 1.1");
    });

    it("supports implicit chapter end without <!-- /chapter --> and omits trailing break at EOF", async () => {
      const md = [
        "<!-- chapter -->",
        "# Final Chapter",
        "Closing summary paragraph.",
      ].join("\n");

      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      const paragraphs = extractParagraphs(xml);
      const chapterHeadingIdx = paragraphs.findIndex((p) => p.includes("Final Chapter"));
      expect(chapterHeadingIdx).toBeGreaterThan(0);
      const spacerP = paragraphs[chapterHeadingIdx - 1] ?? "";
      const chapterHeadingP = paragraphs[chapterHeadingIdx] ?? "";

      expect(spacerP).toContain("<w:pageBreakBefore/>");
      expect(spacerP).toContain("<w:keepNext/>");
      expect(spacerP).toContain('w:after="2400"');
      expect(spacerP).not.toContain("<w:pBdr>");
      expect(chapterHeadingP).not.toContain("<w:pageBreakBefore/>");
      expect(chapterHeadingP).toContain('w:val="Heading1"');
      expect(chapterHeadingP).toContain("<w:left ");
      expect(chapterHeadingP).toContain('w:before="0"');
      expect(xml).toContain("Closing summary paragraph.");
      expect(xml).not.toContain('<w:br w:type="page"/>');
    });

    it("ignores orphan <!-- chapter --> not followed by H1 without dropping following blocks", async () => {
      const md = "<!-- chapter -->\n\n## Not an H1\n\nBody text.";
      const xml = extractDocumentXml(await exportMarkdownToDocxBuffer(md));
      expect(xml).toContain("Not an H1");
      expect(xml).toContain("Body text.");
    });
  });

  describe("adversarial QA (#223)", () => {
    it("[composite] renders callouts with badges, inline/display math, safe vs unsafe links, <br>, and trailing nested table", async () => {
      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        "> [!IMPORTANT] :High: SLA $t < 5$ [Spec](https://example.com/spec)<br>Body :未対応: and ::v1:beta:: with [Bad](javascript:alert(1))",
        ">",
        "> $$",
        "> \\frac{a}{b} + c",
        "> $$",
        ">",
        "> | Key | Val |",
        "> | --- | --- |",
        "> | K1 | 100 |",
      ].join("\n");

      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const docXml = entries.get("word/document.xml")!.toString("utf8");
      const relsXml = entries.get("word/_rels/document.xml.rels")!.toString("utf8");
      const doc = assertWellFormedXml(docXml, "word/document.xml");
      assertWellFormedXml(relsXml, "word/_rels/document.xml.rels");

      // Callout outer table contains badges, OMML math, safe hyperlink, and nested table
      expect(docXml).toContain('w:fill="F5F3FF"');
      expect(docXml).toContain('w:fill="EA580C"');
      expect(docXml).toContain('w:fill="DC2626"');
      expect(docXml).toContain(" v1:beta ");
      expect(docXml).toContain("<m:oMath>");
      expect(docXml).toContain("<m:oMathPara>");
      expect(docXml).toContain("<w:hyperlink");
      expect(relsXml).toContain("https://example.com/spec");
      expect(relsXml).not.toContain("javascript:");
      expect(docXml).toContain("K1");

      // OOXML invariant: outer callout <w:tc> ending in a nested <w:tbl> MUST append a trailing <w:p>
      const outerCell = doc.getElementsByTagName("w:tc")[0];
      expect(outerCell).toBeTruthy();
      expect(outerCell.lastElementChild?.tagName).toBe("w:p");
    });

    it("[boundary] handles empty callouts, explicitly closed empty cards, blank pipe-only items, and primary/accent cards", async () => {
      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        "<!-- cards -->",
        "<!-- /cards -->",
        "",
        "<!-- cards -->",
        "- | | |",
        "<!-- /cards -->",
        "",
        "<!-- cards: 2 -->",
        "- OnlyLabel",
        "- | 42 | | primary",
        "- AccentCard | 99 | note | accent",
        "<!-- /cards -->",
        "",
        "> [!NOTE]",
        "",
        "> [!WARNING]   ",
      ].join("\n");

      const docXml = extractDocumentXml(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      assertWellFormedXml(docXml, "word/document.xml");
      const tables = extractTables(docXml);
      // 1 non-empty cards table + 2 empty callout tables = 3 tables total
      expect(tables).toHaveLength(3);
      expect(tables[0]).toContain("OnlyLabel");
      expect(tables[0]).toContain("42");
      expect(tables[0]).toContain("AccentCard");
      expect(tables[1]).toContain("NOTE");
      expect(tables[1]).toContain('w:fill="EFF6FF"');
      expect(tables[2]).toContain("WARNING");
      expect(tables[2]).toContain('w:fill="FFFBEB"');
    });

    it("[error] safely recovers from unclosed cards/chapter directives, orphan end tags, and malformed callout markers", async () => {
      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        "<!-- /cards -->",
        "<!-- /chapter -->",
        "",
        "<!-- cards -->",
        "- FirstCard | 1 | ok | info",
        "<!-- cards -->",
        "- SecondCard | 2 | ok | low",
        "",
        "<!-- chapter -->",
        "# Chapter One",
        "Lead one",
        "<!-- chapter -->",
        "# Chapter Two",
        "Lead two",
        "",
        "> [!UNKNOWN] Not a callout",
        "",
        "> [!NOTE unclosed bracket",
        "",
        "> [!NOTE]NoSpaceAfterMarker",
        "",
        "After malformed blocks.",
      ].join("\n");

      const docXml = extractDocumentXml(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      assertWellFormedXml(docXml, "word/document.xml");

      // Only the 2 card grids become tables; malformed callouts stay regular blockquotes (not tables)
      const tables = extractTables(docXml);
      expect(tables).toHaveLength(2);
      expect(tables[0]).toContain("FirstCard");
      expect(tables[1]).toContain("SecondCard");
      expect(docXml).toContain("Chapter One");
      expect(docXml).toContain("Chapter Two");
      expect(docXml).toContain("[!UNKNOWN] Not a callout");
      expect(docXml).toContain("[!NOTE unclosed bracket");
      expect(docXml).toContain("[!NOTE]NoSpaceAfterMarker");
      expect(docXml).toContain("After malformed blocks.");
    });

    it("[security] escapes XML/XSS breakout payloads in badges, cards, callouts, and strips unsafe link schemes", async () => {
      const payload = `"><script>alert(1)</script><w:t>&'`;
      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        `Inline badge ::${payload}:: and :Open: with [Evil](javascript:alert(1)).`,
        "",
        "<!-- cards -->",
        `- ${payload} | <tag>"&' | <script>x</script> | #zzzzzz`,
        "<!-- /cards -->",
        "",
        `> [!CAUTION] ${payload}`,
        `> Body ${payload}`,
      ].join("\n");

      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const docXml = entries.get("word/document.xml")!.toString("utf8");
      const relsXml = entries.get("word/_rels/document.xml.rels")!.toString("utf8");
      const doc = assertWellFormedXml(docXml, "word/document.xml");
      assertWellFormedXml(relsXml, "word/_rels/document.xml.rels");

      expect(doc.getElementsByTagName("script")).toHaveLength(0);
      expect(docXml).not.toContain("<script>");
      expect(docXml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(relsXml).not.toContain("javascript:");
      expect(docXml).not.toContain("<w:hyperlink");
      expect(extractTables(docXml)).toHaveLength(2);
    });

    it("[idempotency] produces deterministic XML across repeated exports with multiple cards, callouts, and badges", async () => {
      const md = [
        "---",
        'title: "冪等性検証"',
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        "<!-- cards: 2 -->",
        "- A | 10 | note A | critical",
        "- B | 20 | note B | high",
        "<!-- /cards -->",
        "",
        "> [!TIP] Tip 1",
        "> Body :Low: and ::Tag-1::",
        "",
        "<!-- cards: 3 -->",
        "- C | 30 | note C | info",
        "- D | 40 | note D | low",
        "- E | 50 | note E | neutral",
        "<!-- /cards -->",
        "",
        "> [!SUMMARY] Summary 2",
        "> Body :High: and ::Tag-2::",
      ].join("\n");

      const firstXml = extractDocumentXml(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const secondXml = extractDocumentXml(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));

      assertWellFormedXml(firstXml, "first word/document.xml");
      assertWellFormedXml(secondXml, "second word/document.xml");
      expect(extractTables(firstXml)).toHaveLength(4);
      expect(secondXml).toBe(firstXml);
    });
  });

  describe("code block language label and font_size scaling (#236)", () => {
    it("parses code fence language/filename headers and scales code font size from bodySizeHalfPt", () => {
      expect(parseCodeBlockHeader("ts")).toEqual({ langLabel: "TS", filename: null });
      expect(parseCodeBlockHeader("bash")).toEqual({ langLabel: "BASH", filename: null });
      expect(parseCodeBlockHeader("ts:src/app.ts")).toEqual({
        langLabel: "TS",
        filename: "src/app.ts",
      });
      expect(parseCodeBlockHeader(":README.md")).toEqual({
        langLabel: null,
        filename: "README.md",
      });
      expect(parseCodeBlockHeader("")).toEqual({ langLabel: null, filename: null });
      expect(parseCodeBlockHeader("   ")).toEqual({ langLabel: null, filename: null });
      expect(parseCodeBlockHeader(null)).toEqual({ langLabel: null, filename: null });

      expect(resolveCodeBlockFontSizeHalfPt(16)).toBe(14); // 8pt body -> 7pt code
      expect(resolveCodeBlockFontSizeHalfPt(20)).toBe(17); // 10pt body -> 8.5pt code
      expect(resolveCodeBlockFontSizeHalfPt(24)).toBe(20); // 12pt body -> 10pt code
      expect(resolveCodeBlockFontSizeHalfPt(10)).toBe(12); // minimum clamp
      expect(resolveCodeBlockFontSizeHalfPt(Number.NaN)).toBe(17); // fallback 10pt body
    });

    it("renders uppercase language header bar with divider border and scales code font size with font_size", async () => {
      const buildMd = (fontSize: number) =>
        [
          "---",
          'title: "コードブロックテスト"',
          "cover: false",
          "back_cover: false",
          "toc: false",
          `font_size: ${fontSize}`,
          "---",
          "",
          "```ts:src/demo.ts",
          "const x = 1;",
          "console.log(x);",
          "```",
          "",
          "```bash",
          "echo hello",
          "```",
          "",
          "```",
          "plain code without lang",
          "```",
        ].join("\n");

      const xmlSmall = extractDocumentXml(
        await exportMarkdownToDocxBuffer(buildMd(9), {}, { locale: "ja" })
      );
      const xmlLarge = extractDocumentXml(
        await exportMarkdownToDocxBuffer(buildMd(12), {}, { locale: "ja" })
      );
      assertWellFormedXml(xmlSmall, "font_size=9 word/document.xml");
      assertWellFormedXml(xmlLarge, "font_size=12 word/document.xml");

      const smallParagraphs = xmlSmall.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
      const tsHeader = smallParagraphs.find((p) => p.includes(">TS<"));
      expect(tsHeader).toBeDefined();
      expect(tsHeader).toContain("src/demo.ts");
      expect(tsHeader).toContain('w:fill="E2E8F0"');
      expect(tsHeader).toContain("<w:keepNext/>");
      expect(tsHeader).toContain("<w:bottom ");

      const bashHeader = smallParagraphs.find((p) => p.includes(">BASH<"));
      expect(bashHeader).toBeDefined();
      expect(bashHeader).toContain('w:fill="E2E8F0"');

      // Code body preserves line breaks and uses font_size * 0.85 * 2 half-pt (9pt -> 15, 12pt -> 20)
      const smallCodePara = smallParagraphs.find((p) => p.includes("const x = 1;"));
      expect(smallCodePara).toBeDefined();
      expect(smallCodePara).toContain("<w:br/>");
      expect(smallCodePara).toContain('<w:sz w:val="15"/>');

      const largeParagraphs = xmlLarge.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
      const largeCodePara = largeParagraphs.find((p) => p.includes("const x = 1;"));
      expect(largeCodePara).toBeDefined();
      expect(largeCodePara).toContain('<w:sz w:val="20"/>');

      // Plain code block without language emits no extra E2E8F0 header bar (only 2 headers: TS + BASH)
      const headerBars = smallParagraphs.filter((p) => p.includes('w:fill="E2E8F0"'));
      expect(headerBars).toHaveLength(2);
      expect(xmlSmall).toContain("plain code without lang");
    });
  });
});
