import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import { AlignmentType } from "docx";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import { resolveDocxTheme } from "@/lib/docx/theme";
import {
  extractColWidthsDirectiveSpec,
  resolveTableCellAlignment,
  resolveTableColumnWidthsDxa,
} from "@/lib/docx/convert-table";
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
  return docXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? [];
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

  it("delegates column sizing to Word autofit when col-widths is omitted or invalid", async () => {
    const md = `---
title: "自動幅テーブルテスト"
---

| 項目 | 値 |
| --- | --- |
| A | 1 |

<!-- col-widths: not-a-number -->

| 項目 | 値 |
| --- | --- |
| B | 2 |
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(2);

    for (const tblXml of tables) {
      expect(tblXml).toContain('<w:tblLayout w:type="autofit"/>');
      expect(tblXml).toContain('<w:tblW w:type="pct" w:w="5000"/>');
      expect(tblXml).not.toContain("<w:tcW ");
    }
  });

  it("does not leak a dangling col-widths directive across a non-table block", async () => {
    const md = `---
title: "ディレクティブ非漏洩テスト"
---

<!-- col-widths: 20, 80 -->

途中に挟まる通常の段落です。

| 列1 | 列2 |
| --- | --- |
| X | Y |
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = extractDocumentXml(buf);
    const tables = extractTables(docXml);
    expect(tables.length).toBe(1);
    expect(tables[0]).toContain('<w:tblLayout w:type="autofit"/>');
    expect(tables[0]).not.toContain("<w:tcW ");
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
