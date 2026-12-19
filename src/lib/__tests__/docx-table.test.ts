import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import { AlignmentType } from "docx";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import { resolveDocxTheme } from "@/lib/docx/theme";
import {
  computeAutoTableColumnWidthsDxa,
  extractColWidthsDirectiveSpec,
  measureDisplayWidth,
  resolveTableCellAlignment,
  resolveTableColumnWidthsDxa,
} from "@/lib/docx/convert-table";
import type { MdastNode } from "@/lib/docx/convert-body";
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
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLen)
      .toString("utf8");

    if (name === "word/document.xml") {
      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const rawData = buffer.subarray(dataStart, dataStart + compressedSize);
      return (
        compressionMethod === 0
          ? Buffer.from(rawData)
          : inflateRawSync(rawData)
      ).toString("utf8");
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

describe("docx table conversion (#98)", () => {
  describe("extractColWidthsDirectiveSpec", () => {
    it("extracts spec from pure col-widths HTML comments", () => {
      expect(
        extractColWidthsDirectiveSpec("<!-- col-widths: 20, 50, 30 -->")
      ).toBe("20, 50, 30");
      expect(
        extractColWidthsDirectiveSpec("  <!-- COL-WIDTHS: 1:2:1 -->  ")
      ).toBe("1:2:1");
      expect(
        extractColWidthsDirectiveSpec(
          "<!-- col-widths: 10, 90 --> <!-- col-widths: 25% 75% -->"
        )
      ).toBe("25% 75%");
    });

    it("returns null for non-col-widths comments, pagebreak, or mixed HTML", () => {
      expect(extractColWidthsDirectiveSpec("<!-- regular comment -->")).toBeNull();
      expect(
        extractColWidthsDirectiveSpec("<!-- col-widths: 20, 80 --><div>text</div>")
      ).toBeNull();
      expect(
        extractColWidthsDirectiveSpec(
          "<!-- col-widths: 20, 80 --><!-- pagebreak -->"
        )
      ).toBeNull();
    });
  });

  describe("resolveTableColumnWidthsDxa", () => {
    it("converts normalized percentage ratios to DXA summing exactly to totalWidthTwips", () => {
      expect(resolveTableColumnWidthsDxa("20, 50, 30", 3, 10000)).toEqual([
        2000, 5000, 3000,
      ]);
      expect(resolveTableColumnWidthsDxa("1:2:1", 3, 10000)).toEqual([
        2500, 5000, 2500,
      ]);

      const nonDivisible = resolveTableColumnWidthsDxa("1, 1, 1", 3, 9865);
      expect(nonDivisible).not.toBeNull();
      expect(nonDivisible!.reduce((a, b) => a + b, 0)).toBe(9865);
      expect(nonDivisible!.every((w) => w > 0)).toBe(true);
    });

    it("reuses table-col-widths normalization rules (min 5% clamp, mismatched counts)", () => {
      expect(resolveTableColumnWidthsDxa("1, 99", 2, 10000)).toEqual([
        500, 9500,
      ]);
      const extraValues = resolveTableColumnWidthsDxa("20, 30, 50, 40", 2, 10000);
      expect(extraValues).toEqual([4000, 6000]);
    });

    it("returns null for missing or invalid inputs", () => {
      expect(resolveTableColumnWidthsDxa(null, 3, 10000)).toBeNull();
      expect(resolveTableColumnWidthsDxa("", 3, 10000)).toBeNull();
      expect(resolveTableColumnWidthsDxa("invalid", 3, 10000)).toBeNull();
      expect(resolveTableColumnWidthsDxa("0, 100", 2, 10000)).toBeNull();
      expect(resolveTableColumnWidthsDxa("50, 50", 0, 10000)).toBeNull();
      expect(resolveTableColumnWidthsDxa("50, 50", 2, 0)).toBeNull();
    });
  });

  describe("resolveTableCellAlignment", () => {
    it("maps mdast column alignments to docx AlignmentType", () => {
      expect(resolveTableCellAlignment("left")).toBe(AlignmentType.LEFT);
      expect(resolveTableCellAlignment("center")).toBe(AlignmentType.CENTER);
      expect(resolveTableCellAlignment("right")).toBe(AlignmentType.RIGHT);
      expect(resolveTableCellAlignment(null)).toBe(AlignmentType.LEFT);
      expect(resolveTableCellAlignment(undefined)).toBe(AlignmentType.LEFT);
    });
  });

  it("applies fixed layout and DXA widths on table, grid, and cells when col-widths is specified", async () => {
    const md = `---
title: "固定幅テーブルテスト"
page_size: "A4"
orientation: "portrait"
---

<!-- col-widths: 20, 50, 30 -->
| 項目 | 内容 | 備考 |
| :--- | :---: | ---: |
| A | 説明テキスト | 100 |
| B | 補足テキスト | 200 |
`;

    const theme = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, page_size: "A4", orientation: "portrait" },
      "ja"
    );
    const expectedDxa = resolveTableColumnWidthsDxa(
      "20, 50, 30",
      3,
      theme.pageLayout.contentWidthTwips
    )!;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(1);

    const tblXml = tables[0];
    expect(tblXml).toContain('<w:tblLayout w:type="fixed"/>');
    expect(tblXml).toContain(
      `<w:tblW w:type="dxa" w:w="${theme.pageLayout.contentWidthTwips}"/>`
    );

    const gridCols = Array.from(
      tblXml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)
    ).map((m) => Number(m[1]));
    expect(gridCols).toEqual(expectedDxa);

    const cellWidths = Array.from(
      tblXml.matchAll(/<w:tcW w:type="dxa" w:w="(\d+)"\/>/g)
    ).map((m) => Number(m[1]));
    // 3 rows x 3 cols = 9 cells, repeating expectedDxa each row
    expect(cellWidths).toEqual([
      ...expectedDxa,
      ...expectedDxa,
      ...expectedDxa,
    ]);
  });

  it("computes automatic DXA column widths when col-widths is omitted or invalid", async () => {
    const md = `---
title: "自動幅テーブルテスト"
page_size: "A4"
orientation: "portrait"
---

| 項目 | 値 |
| --- | --- |
| A | 1 |

<!-- col-widths: not-a-number -->

| 項目 | 値 |
| --- | --- |
| B | 2 |
`;

    const theme = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, page_size: "A4", orientation: "portrait" },
      "ja"
    );
    const totalDxa = theme.pageLayout.contentWidthTwips;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(2);

    for (const tblXml of tables) {
      expect(tblXml).toContain('<w:tblLayout w:type="fixed"/>');
      expect(tblXml).toContain(`<w:tblW w:type="dxa" w:w="${totalDxa}"/>`);
      const gridCols = Array.from(tblXml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)).map(
        (m) => Number(m[1])
      );
      expect(gridCols.length).toBe(2);
      expect(gridCols.reduce((a, b) => a + b, 0)).toBe(totalDxa);
      expect(gridCols[0]).toBeGreaterThan(gridCols[1]);
      const cellWidths = Array.from(
        tblXml.matchAll(/<w:tcW w:type="dxa" w:w="(\d+)"\/>/g)
      ).map((m) => Number(m[1]));
      expect(cellWidths).toEqual([...gridCols, ...gridCols]);
    }
  });

  it("does not leak a dangling col-widths directive across a non-table block", async () => {
    const md = `---
title: "ディレクティブ非漏洩テスト"
page_size: "A4"
orientation: "portrait"
---

<!-- col-widths: 20, 80 -->

途中に挟まる通常の段落です。

| 列1 | 列2 |
| --- | --- |
| X | Y |
`;

    const theme = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, page_size: "A4", orientation: "portrait" },
      "ja"
    );
    const totalDxa = theme.pageLayout.contentWidthTwips;
    const leakedDxa = resolveTableColumnWidthsDxa("20, 80", 2, totalDxa)!;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(1);
    const gridCols = Array.from(tables[0].matchAll(/<w:gridCol w:w="(\d+)"\/>/g)).map(
      (m) => Number(m[1])
    );
    expect(gridCols.reduce((a, b) => a + b, 0)).toBe(totalDxa);
    expect(gridCols).not.toEqual(leakedDxa);
    expect(Math.abs(gridCols[0] - gridCols[1])).toBeLessThanOrEqual(1);
  });

  it("reflects left, center, and right column alignments and repeats only the header row", async () => {
    const md = `---
title: "揃えとヘッダー繰り返しテスト"
---

| 左揃え | 中央揃え | 右揃え | デフォルト |
| :--- | :---: | ---: | --- |
| L1 | C1 | R1 | D1 |
| L2 | C2 | R2 | D2 |
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(1);

    const rows = tables[0].match(/<w:tr>[\s\S]*?<\/w:tr>/g) ?? [];
    expect(rows.length).toBe(3);

    // Header row repeats across pages and stays attached to first data row
    expect(rows[0]).toContain("<w:tblHeader/>");
    expect(rows[0]).toContain("<w:cantSplit/>");
    expect(rows[0]).toContain("<w:keepNext/>");

    // Body rows do NOT repeat as header rows
    expect(rows[1]).not.toContain("<w:tblHeader");
    expect(rows[1]).toContain("<w:cantSplit/>");
    expect(rows[2]).not.toContain("<w:tblHeader");
    expect(rows[2]).toContain("<w:cantSplit/>");

    // Column alignments verified on header row and data rows
    for (const rowXml of rows) {
      const alignments = Array.from(
        rowXml.matchAll(/<w:jc w:val="(left|center|right)"\/>/g)
      ).map((m) => m[1]);
      expect(alignments).toEqual(["left", "center", "right", "left"]);
    }
  });

  it("supports col-widths directives inside blockquotes, lists, and landscape pages", async () => {
    const md = `---
title: "ネストと横向きテスト"
page_size: "A4"
orientation: "landscape"
---

> <!-- col-widths: 25, 75 -->
>
> | キー | 説明 |
> | --- | --- |
> | Q | 引用内テーブル |

- リスト項目

  <!-- col-widths: 40, 60 -->

  | 項目 | 値 |
  | --- | --- |
  | L | リスト内テーブル |
`;

    const landscapeTheme = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, page_size: "A4", orientation: "landscape" },
      "ja"
    );
    const totalDxa = landscapeTheme.pageLayout.contentWidthTwips;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(2);

    expect(tables[0]).toContain('<w:tblLayout w:type="fixed"/>');
    expect(
      Array.from(tables[0].matchAll(/<w:gridCol w:w="(\d+)"\/>/g)).map((m) =>
        Number(m[1])
      )
    ).toEqual(resolveTableColumnWidthsDxa("25, 75", 2, totalDxa));

    expect(tables[1]).toContain('<w:tblLayout w:type="fixed"/>');
    expect(
      Array.from(tables[1].matchAll(/<w:gridCol w:w="(\d+)"\/>/g)).map((m) =>
        Number(m[1])
      )
    ).toEqual(resolveTableColumnWidthsDxa("40, 60", 2, totalDxa));
  });
});

describe("docx table adversarial QA (#222)", () => {
  it("normalizes col-widths summing below 100%, above 100%, with fewer/more values than columns, and extreme ratios in real OOXML", async () => {
    const md = `---
title: "col-widths境界値テスト"
page_size: "A4"
orientation: "portrait"
---

<!-- col-widths: 10, 20, 10 -->

| A | B | C |
| --- | --- | --- |
| 1 | 2 | 3 |

<!-- col-widths: 80, 90, 70 -->

| A | B | C |
| --- | --- | --- |
| 1 | 2 | 3 |

<!-- col-widths: 15, 25 -->

| A | B | C |
| --- | --- | --- |
| 1 | 2 | 3 |

<!-- col-widths: 10, 20, 30, 40, 50 -->

| A | B | C |
| --- | --- | --- |
| 1 | 2 | 3 |

<!-- col-widths: 1, 99 -->

| Narrow | Wide |
| --- | --- |
| x | y |
`;

    const theme = resolveDocxTheme({ ...DEFAULT_FRONTMATTER }, "ja");
    const totalDxa = theme.pageLayout.contentWidthTwips;
    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(5);

    const expectedSpecs: Array<{ spec: string; cols: number }> = [
      { spec: "10, 20, 10", cols: 3 },
      { spec: "80, 90, 70", cols: 3 },
      { spec: "15, 25", cols: 3 },
      { spec: "10, 20, 30, 40, 50", cols: 3 },
      { spec: "1, 99", cols: 2 },
    ];

    expectedSpecs.forEach(({ spec, cols }, idx) => {
      const tblXml = tables[idx];
      const expected = resolveTableColumnWidthsDxa(spec, cols, totalDxa);
      expect(expected).not.toBeNull();

      expect(tblXml).toContain('<w:tblLayout w:type="fixed"/>');
      expect(tblXml).toContain(`<w:tblW w:type="dxa" w:w="${totalDxa}"/>`);

      const gridCols = Array.from(tblXml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)).map(
        (m) => Number(m[1])
      );
      expect(gridCols).toEqual(expected);
      expect(gridCols.reduce((a, b) => a + b, 0)).toBe(totalDxa);

      const cellWidths = Array.from(
        tblXml.matchAll(/<w:tcW w:type="dxa" w:w="(\d+)"\/>/g)
      ).map((m) => Number(m[1]));
      expect(cellWidths).toEqual([...expected!, ...expected!]);
    });

    // Extreme ratio (1, 99) clamps minimum column to 5% (>= 4% of totalDxa)
    const extremeGrid = Array.from(tables[4].matchAll(/<w:gridCol w:w="(\d+)"\/>/g)).map(
      (m) => Number(m[1])
    );
    expect(extremeGrid[0]).toBe(Math.round(totalDxa * 0.05));
  });

  it("escapes XML special characters (< > & \" ') in table cells and pads ragged rows cleanly", async () => {
    const md = `---
title: "特殊文字と欠損セル表テスト"
---

<!-- col-widths: 30, 30, 40 -->

| Header <1> & "A" | Header 'B' | Header > 2 |
| --- | --- | --- |
| Cell 1 < 2 & 'y' \`<x>\` |
| R2C1 | R2C2 & "quoted" | R2C3 > 0 |
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(1);

    // No unescaped '&' inside table XML
    expect(
      tables[0].match(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/)
    ).toBeNull();
    expect(tables[0]).toContain("Header &lt;1&gt; &amp; &quot;A&quot;");
    expect(tables[0]).toContain("Header &apos;B&apos;");
    expect(tables[0]).toContain("Cell 1 &lt; 2 &amp; &apos;y&apos;");
    expect(tables[0]).toContain("&lt;x&gt;");
    expect(tables[0]).toContain("R2C3 &gt; 0");

    // Ragged row with 1 cell is padded to 3 cells matching <w:tblGrid>
    const rows = tables[0].match(/<w:tr>[\s\S]*?<\/w:tr>/g) ?? [];
    expect(rows.length).toBe(3);
    for (const rowXml of rows) {
      const cells = rowXml.match(/<w:tc>/g) ?? [];
      expect(cells.length).toBe(3);
    }
  });

  it("invariant: every <w:tblGrid> across autofit, fixed, wide multi-column, and placeholder tables emits positive integer <w:gridCol> widths across all page sizes", async () => {
    const mdTemplate = (pageSize: string, orientation: string) => `---
title: "グリッド不変条件"
page_size: "${pageSize}"
orientation: "${orientation}"
---

| C1 | C2 |
| --- | --- |
| A | B |

<!-- col-widths: 10, 10, 10, 10, 10, 10, 10, 10, 10, 10 -->

| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | b | c | d | e | f | g | h | i | j |

![未解決画像プレースホルダー](asset:missing-for-grid.png)
`;

    const combos = [
      ["A4", "portrait"],
      ["A5", "portrait"],
      ["B5", "landscape"],
      ["Letter", "landscape"],
    ] as const;

    for (const [pageSize, orientation] of combos) {
      const buf = await exportMarkdownToDocxBuffer(
        mdTemplate(pageSize, orientation),
        {},
        { locale: "ja" }
      );
      const docXml = extractDocumentXml(buf);
      const tblGrids = docXml.match(/<w:tblGrid>[\s\S]*?<\/w:tblGrid>/g) ?? [];
      // cover frame + 2 markdown tables + 1 unresolved image placeholder table + back cover frame
      expect(tblGrids.length).toBe(5);

      for (const gridXml of tblGrids) {
        const colMatches = Array.from(
          gridXml.matchAll(/<w:gridCol\s+w:w="([^"]+)"\/>/g)
        );
        expect(colMatches.length).toBeGreaterThan(0);
        for (const match of colMatches) {
          const width = Number(match[1]);
          expect(Number.isInteger(width)).toBe(true);
          expect(width).toBeGreaterThan(0);
        }
      }

      // The 10-column fixed table sums exactly to contentWidthTwips
      const theme = resolveDocxTheme(
        { ...DEFAULT_FRONTMATTER, page_size: pageSize, orientation },
        "ja"
      );
      const fixedCols = Array.from(
        tblGrids[2].matchAll(/<w:gridCol\s+w:w="(\d+)"\/>/g)
      ).map((m) => Number(m[1]));
      expect(fixedCols.length).toBe(10);
      expect(fixedCols.reduce((a, b) => a + b, 0)).toBe(
        theme.pageLayout.contentWidthTwips
      );
    }
  });
});

function makeTableRows(matrix: string[][]): MdastNode[] {
  return matrix.map((cells) => ({
    type: "tableRow",
    children: cells.map((text) => ({
      type: "tableCell",
      children: text ? [{ type: "text", value: text }] : [],
    })),
  }));
}

describe("docx table theme styling, zebra rows, and auto column widths (#235)", () => {
  describe("measureDisplayWidth", () => {
    it("counts full-width chars as 2, half-width chars as 1, and uses widest line for multiline", () => {
      expect(measureDisplayWidth("")).toBe(0);
      expect(measureDisplayWidth("   ")).toBe(0);
      expect(measureDisplayWidth("ABC123")).toBe(6);
      expect(measureDisplayWidth("日本語")).toBe(6);
      expect(measureDisplayWidth("項目A1")).toBe(6);
      expect(measureDisplayWidth("ｱｲｳ")).toBe(3);
      expect(measureDisplayWidth("ＡＢ")).toBe(4);
      expect(measureDisplayWidth("短い\nとても長い説明文")).toBe(16);
    });
  });

  describe("computeAutoTableColumnWidthsDxa", () => {
    it("allocates unequal widths proportional to cell display width and clamps extremes", () => {
      const rows = makeTableRows([
        ["No", "項目", "詳細説明"],
        ["1", "認証機能", "OAuth2.0によるトークン検証とセッション管理を実施する詳細仕様テキストです。"],
        ["2", "監査ログ", "全ての重要操作を改ざん防止付きで記録し、定期アーカイブを行います。"],
      ]);
      const widths = computeAutoTableColumnWidthsDxa(rows, 3, 10000);
      expect(widths).not.toBeNull();
      expect(widths!.length).toBe(3);
      expect(widths!.reduce((a, b) => a + b, 0)).toBe(10000);
      expect(widths![2]).toBeGreaterThan(widths![1]);
      expect(widths![1]).toBeGreaterThan(widths![0]);
      // Clamped within [8%, 65%]
      expect(widths![0]).toBeGreaterThanOrEqual(800);
      expect(widths![2]).toBeLessThanOrEqual(6500);
    });

    it("clamps extreme 2-column disparity and handles single-column and invalid inputs", () => {
      const extremeRows = makeTableRows([
        ["#", "内容"],
        ["1", "あ".repeat(120)],
      ]);
      const twoCol = computeAutoTableColumnWidthsDxa(extremeRows, 2, 10000);
      expect(twoCol).not.toBeNull();
      expect(twoCol!.reduce((a, b) => a + b, 0)).toBe(10000);
      expect(twoCol![0]).toBeGreaterThanOrEqual(1999);
      expect(twoCol![1]).toBeLessThanOrEqual(8001);

      expect(computeAutoTableColumnWidthsDxa(makeTableRows([["Only"]]), 1, 9865)).toEqual([
        9865,
      ]);
      expect(computeAutoTableColumnWidthsDxa(extremeRows, 0, 10000)).toBeNull();
      expect(computeAutoTableColumnWidthsDxa(extremeRows, 2, 0)).toBeNull();
      expect(computeAutoTableColumnWidthsDxa(extremeRows, 2, Number.NaN)).toBeNull();
    });
  });

  it("preserves resolved themeName in resolveDocxTheme", () => {
    expect(resolveDocxTheme({ ...DEFAULT_FRONTMATTER, theme: "business" }).themeName).toBe(
      "business"
    );
    expect(resolveDocxTheme({ ...DEFAULT_FRONTMATTER, theme: "technical" }).themeName).toBe(
      "technical"
    );
    expect(resolveDocxTheme({ ...DEFAULT_FRONTMATTER, theme: "minimal" }).themeName).toBe(
      "minimal"
    );
  });

  it("renders business, technical, and custom primary_color headers with primary fill + white bold text and zebra striping", async () => {
    const cases = [
      { theme: "business", primaryColor: undefined, expectedFill: "1E3A5F", expectedZebra: "F9FAFB" },
      { theme: "technical", primaryColor: undefined, expectedFill: "0F172A", expectedZebra: "F8FAFC" },
      { theme: "business", primaryColor: "#2B6CB0", expectedFill: "2B6CB0", expectedZebra: "F9FAFB" },
    ] as const;

    for (const c of cases) {
      const primaryLine = c.primaryColor ? `primary_color: "${c.primaryColor}"\n` : "";
      const md = `---
title: "テーマ連動表テスト"
theme: "${c.theme}"
${primaryLine}---

| No | 項目 | 説明 |
| --- | --- | --- |
| 1 | 認証 | ユーザー認証基盤の設計と実装 |
| 2 | 認可 | ロールベースアクセス制御の定義 |
| 3 | 監査 | 操作ログの長期保全と定期検証 |
| 4 | 監視 | メトリクス収集とアラート通知 |
`;

      const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
      const docXml = extractDocumentXml(buf);
      const tables = extractTables(docXml);
      expect(tables.length).toBe(1);

      const rows = tables[0].match(/<w:tr>[\s\S]*?<\/w:tr>/g) ?? [];
      expect(rows.length).toBe(5);

      // Header row: repeats, primary background fill, white bold text
      expect(rows[0]).toContain("<w:tblHeader/>");
      expect(rows[0]).toContain(`w:fill="${c.expectedFill}"`);
      expect(rows[0]).toContain('<w:color w:val="FFFFFF"/>');
      expect(rows[0]).toContain("<w:b/>");

      // Odd data rows (1st, 3rd) have no zebra shading; even data rows (2nd, 4th) have bgSubtle shading
      expect(rows[1]).not.toContain("<w:shd ");
      expect(rows[2]).toContain(`w:fill="${c.expectedZebra}"`);
      expect(rows[3]).not.toContain("<w:shd ");
      expect(rows[4]).toContain(`w:fill="${c.expectedZebra}"`);
    }
  });

  it("renders minimal theme headers with bgSubtle fill, primary bold text, thick bottom border, and zebra rows", async () => {
    const md = `---
title: "ミニマル表テスト"
theme: "minimal"
---

| 項目 | 内容 |
| --- | --- |
| A | 1行目のデータ |
| B | 2行目のデータ |
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(1);

    const rows = tables[0].match(/<w:tr>[\s\S]*?<\/w:tr>/g) ?? [];
    expect(rows.length).toBe(3);

    expect(rows[0]).toContain("<w:tblHeader/>");
    expect(rows[0]).toContain('w:fill="FAFAFA"');
    expect(rows[0]).toContain('<w:color w:val="18181B"/>');
    expect(rows[0]).toContain("<w:b/>");
    expect(rows[0]).toContain('<w:bottom w:val="single" w:color="18181B" w:sz="10"/>');

    // Data row 1 (odd) has no shading, Data row 2 (even) has bgSubtle zebra fill
    expect(rows[1]).not.toContain("<w:shd ");
    expect(rows[2]).toContain('w:fill="FAFAFA"');
  });

  it("assigns unequal auto widths for short vs long columns following page orientation, while prioritizing explicit col-widths", async () => {
    const md = `---
title: "自動列幅と明示指定優先テスト"
page_size: "A4"
orientation: "landscape"
---

| No | 詳細説明 |
| --- | --- |
| 1 | これは自動列幅計算を検証するための十分に長い日本語とEnglish混在の説明テキストです。 |
| 2 | 短文列と長文列で不均等な実幅が自動配分されることを確認します。 |

<!-- col-widths: 40, 60 -->

| No | 詳細説明 |
| --- | --- |
| 1 | これは自動列幅計算を検証するための十分に長い日本語とEnglish混在の説明テキストです。 |
| 2 | 明示的なcol-widths指定が最優先されることを確認します。 |
`;

    const landscapeTheme = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, page_size: "A4", orientation: "landscape" },
      "ja"
    );
    const totalDxa = landscapeTheme.pageLayout.contentWidthTwips;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(2);

    // Table 1: auto-calculated unequal widths summing to landscape contentWidthTwips
    const autoGridCols = Array.from(
      tables[0].matchAll(/<w:gridCol w:w="(\d+)"\/>/g)
    ).map((m) => Number(m[1]));
    expect(autoGridCols.length).toBe(2);
    expect(autoGridCols.reduce((a, b) => a + b, 0)).toBe(totalDxa);
    expect(autoGridCols[1]).toBeGreaterThan(autoGridCols[0] * 2);

    // Table 2: explicit col-widths takes priority over auto widths
    const explicitGridCols = Array.from(
      tables[1].matchAll(/<w:gridCol w:w="(\d+)"\/>/g)
    ).map((m) => Number(m[1]));
    expect(explicitGridCols).toEqual(
      resolveTableColumnWidthsDxa("40, 60", 2, totalDxa)
    );
    expect(explicitGridCols).not.toEqual(autoGridCols);
  });
});
