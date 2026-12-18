import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import { resolveDocxHeadingStyle, resolveDocxTheme } from "@/lib/docx/theme";
import {
  inferHeadingHighlightFromBadges,
  normalizeHeadingHighlightKind,
  parseCardsStartComment,
} from "@/lib/docx/convert-blocks";
import { parseMarkdownToMdast } from "@/lib/docx/convert-body";
import { DEFAULT_FRONTMATTER } from "@/types/document";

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
  return docXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? [];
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
      const chapterHeadingP = paragraphs.find((p) => p.includes("Part 1: Architecture")) ?? "";

      expect(chapterHeadingP).toContain("<w:pageBreakBefore/>");
      expect(chapterHeadingP).toContain('w:val="Heading1"');
      expect(chapterHeadingP).toContain('w:val="48"');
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
      const chapterHeadingP = paragraphs.find((p) => p.includes("Final Chapter")) ?? "";

      expect(chapterHeadingP).toContain("<w:pageBreakBefore/>");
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
});
