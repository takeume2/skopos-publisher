import { describe, it, expect } from "vitest";
import { inflateRawSync, inflateSync } from "node:zlib";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import {
  encodeRgbaRowPng,
  resolveBackCoverPalette,
  resolveCoverFrameHeightTwips,
  resolveCoverPalette,
} from "@/lib/docx/cover";
import { decodeDocxRasterDataUrl } from "@/lib/docx/assets";
import { resolveDocxTheme } from "@/lib/docx/theme";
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
  if (eocdOffset === -1) throw new Error("Invalid ZIP archive");
  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < cdEntries; i++) {
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOff = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    const lNameLen = buffer.readUInt16LE(localOff + 26);
    const lExtraLen = buffer.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(start, start + compSize);
    entries.set(
      name,
      method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : Buffer.alloc(0)
    );
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function getZipText(entries: Map<string, Buffer>, path: string): string {
  return entries.get(path)?.toString("utf8") ?? "";
}

// Valid 1x1 PNG data URLs (distinct bytes for cover / logo / back cover)
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SAMPLE_LOGO_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("docx cover & back cover (#99)", () => {
  it("encodes valid RGBA PNG bytes decodable by zlib and decodeDocxRasterDataUrl", () => {
    const png = encodeRgbaRowPng([
      [255, 255, 255, 240],
      [15, 23, 42, 128],
    ]);
    // Verify signature & IHDR width=2, height=1, RGBA
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dataUrl = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
    const decoded = decodeDocxRasterDataUrl(dataUrl);
    expect(decoded).not.toBeNull();
    expect(decoded?.widthPx).toBe(2);
    expect(decoded?.heightPx).toBe(1);

    // Extract IDAT chunk and verify zlib payload inflates to exact RGBA scanline
    const idatStart = 8 + 25; // sig + IHDR
    const idatLen = Buffer.from(png).readUInt32BE(idatStart);
    const idatData = png.subarray(idatStart + 8, idatStart + 8 + idatLen);
    const inflated = inflateSync(idatData);
    expect(Array.from(inflated)).toEqual([0, 255, 255, 255, 240, 15, 23, 42, 128]);
  });

  it("resolves cover and back-cover palettes for themes, overrides, and overlay modes", () => {
    const businessTheme = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, theme: "business", primary_color: "#112233", accent_color: "#445566" },
      "ja"
    );
    const busCover = resolveCoverPalette(
      { ...DEFAULT_FRONTMATTER, theme: "business", primary_color: "#112233", accent_color: "#445566" },
      businessTheme,
      false
    );
    expect(busCover.bgColor).toBe("112233");
    expect(busCover.accentColor).toBe("445566");
    expect(busCover.titleColor).toBe("FFFFFF");

    const minTheme = resolveDocxTheme({ ...DEFAULT_FRONTMATTER, theme: "minimal" }, "ja");
    const minCover = resolveCoverPalette({ ...DEFAULT_FRONTMATTER, theme: "minimal" }, minTheme, false);
    expect(minCover.bgColor).toBeNull();
    expect(minCover.leftStripeColor).toBe("18181B");
    expect(minCover.titleColor).toBe("18181B");

    const lightImg = resolveCoverPalette({ ...DEFAULT_FRONTMATTER, cover_overlay: "light-fade" }, businessTheme, true);
    expect(lightImg.bgColor).toBeNull();
    expect(lightImg.titleColor).toBe("112233");

    const darkImg = resolveCoverPalette({ ...DEFAULT_FRONTMATTER, cover_overlay: "dark-fade" }, businessTheme, true);
    expect(darkImg.titleColor).toBe("FFFFFF");

    const backDark = resolveBackCoverPalette({ ...DEFAULT_FRONTMATTER, cover_overlay: "dark-fade" }, businessTheme, true);
    expect(backDark.titleColor).toBe("FFFFFF");
    expect(backDark.bgColor).toBeNull();

    const backPlain = resolveBackCoverPalette({ ...DEFAULT_FRONTMATTER }, businessTheme, false);
    expect(backPlain.bgColor).toBe(businessTheme.colors.bgSubtle);
  });

  it("generates an unnumbered theme-colored cover section with title, subtitle, recipient, author, and date", async () => {
    const md = `---
title: "システム提案書\\n2026年度版"
subtitle: "次世代プラットフォーム構想"
recipient: "株式会社サンプル 御中"
author: "スコポス株式会社"
date: "2026-12-19"
theme: "business"
cover: true
back_cover: false
---

# 第1章 概要

本文テキストです。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    // 3 sections: cover (unnumbered, 1x1 centered table) + standalone TOC (lowerRoman) + body (nextPage, starts at 1)
    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(3);
    expect(sectPrs[0]).toContain("<w:pgNumType/>");
    expect(sectPrs[0]).not.toContain("<w:vAlign");
    expect(sectPrs[1]).toContain('<w:type w:val="nextPage"/>');
    expect(sectPrs[1]).toContain('w:fmt="lowerRoman"');
    expect(sectPrs[2]).toContain('<w:type w:val="nextPage"/>');
    expect(sectPrs[2]).toContain('w:start="1"');
    // Cover uses a 1x1 borderless table with cell-level center vertical alignment and no trailing inline page break
    const coverTbl = docXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/)?.[0] ?? "";
    expect(coverTbl).toContain('<w:vAlign w:val="center"/>');
    expect(coverTbl).toContain('<w:trHeight ');
    expect(coverTbl).toContain('w:hRule="atLeast"');
    expect(coverTbl).toContain('<w:top w:val="none"');
    expect(docXml).not.toContain('<w:br w:type="page"/>');
    // Cover header/footer (header1/footer1) have no text or page fields
    expect(getZipText(entries, "word/header1.xml")).not.toContain("システム提案書");
    expect(getZipText(entries, "word/footer1.xml")).not.toContain("PAGE");

    // Cover fields & multi-line title break present
    expect(docXml).toContain("システム提案書");
    expect(docXml).toContain("2026年度版");
    expect(docXml).toContain("次世代プラットフォーム構想");
    expect(docXml).toContain("株式会社サンプル 御中");
    expect(docXml).toContain("スコポス株式会社");
    expect(docXml).toContain("2026-12-19");

    // Full-bleed theme color background anchored behind document relative to page
    expect(docXml).toContain('behindDoc="1"');
    expect(docXml).toContain('relativeFrom="page"');
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(mediaKeys.length).toBe(1);
  });

  it("places full-page cover_image and approximates light-fade, dark-fade, and none overlays", async () => {
    const buildWithOverlay = async (overlay: "light-fade" | "dark-fade" | "none") => {
      const md = `---
title: "画像表紙テスト"
subtitle: "オーバーレイ検証"
cover: true
back_cover: false
cover_image: "asset:hero.png"
cover_overlay: "${overlay}"
---

本文です。
`;
      const buf = await exportMarkdownToDocxBuffer(
        md,
        { "asset:hero.png": SAMPLE_PNG_DATA_URL },
        { locale: "ja" }
      );
      return readZipEntries(buf);
    };

    const lightEntries = await buildWithOverlay("light-fade");
    const lightDoc = getZipText(lightEntries, "word/document.xml");
    const lightMedia = Array.from(lightEntries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(lightMedia.length).toBe(2); // cover image + light-fade RGBA gradient overlay
    expect(lightDoc).toContain('relativeHeight="1"');
    expect(lightDoc).toContain('relativeHeight="2"');
    expect(lightDoc).toContain('w:val="1E3A5F"'); // dark primary title on light-fade

    const darkEntries = await buildWithOverlay("dark-fade");
    const darkDoc = getZipText(darkEntries, "word/document.xml");
    const darkMedia = Array.from(darkEntries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(darkMedia.length).toBe(2); // cover image + dark-fade RGBA gradient overlay
    expect(darkDoc).toContain('w:val="FFFFFF"'); // white title on dark-fade

    const noneEntries = await buildWithOverlay("none");
    const noneDoc = getZipText(noneEntries, "word/document.xml");
    const noneMedia = Array.from(noneEntries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(noneMedia.length).toBe(1); // cover image only, no overlay PNG
    expect(noneDoc).toContain('w:val="FFFFFF"');
  });

  it("places logo on cover and/or header according to logo_position", async () => {
    const runCase = async (logoPosition: "cover-only" | "cover-and-header" | "header-only") => {
      const md = `---
title: "ロゴ配置テスト"
cover: true
back_cover: false
logo: "asset:brand.png"
logo_position: "${logoPosition}"
---

本文です。
`;
      const buf = await exportMarkdownToDocxBuffer(
        md,
        { "asset:brand.png": SAMPLE_LOGO_PNG_DATA_URL },
        { locale: "ja" }
      );
      const entries = readZipEntries(buf);
      const docXml = getZipText(entries, "word/document.xml");
      const headerXmls = Array.from(entries.keys())
        .filter((k) => /^word\/header\d+\.xml$/.test(k))
        .map((k) => getZipText(entries, k));
      return {
        hasCoverLogo: docXml.includes('name="Logo"'),
        hasHeaderLogo: headerXmls.some((xml) => xml.includes('name="Logo"')),
      };
    };

    expect(await runCase("cover-only")).toEqual({ hasCoverLogo: true, hasHeaderLogo: false });
    expect(await runCase("cover-and-header")).toEqual({ hasCoverLogo: true, hasHeaderLogo: true });
    expect(await runCase("header-only")).toEqual({ hasCoverLogo: false, hasHeaderLogo: true });
  });

  it("generates an unnumbered back cover (colophon) with multiline back_cover_text and back_cover_image", async () => {
    const md = `---
title: "奥付テスト\\n文書"
author: "株式会社テスト"
date: "2026-12-19"
cover: false
back_cover: true
back_cover_image: "asset:back.png"
cover_overlay: "dark-fade"
back_cover_text: |
  発行: 株式会社テスト
  東京都千代田区1-1-1
  Copyright 2026 Test Inc.
---

# 本文

メインコンテンツです。
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:back.png": SAMPLE_PNG_DATA_URL },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(3); // standalone TOC + body + back cover
    expect(sectPrs[0]).toContain('w:fmt="lowerRoman"');
    expect(sectPrs[1]).toContain('w:start="1"');
    expect(sectPrs[2]).toContain('<w:type w:val="nextPage"/>');
    expect(sectPrs[2]).not.toContain("<w:vAlign");
    expect(sectPrs[2]).toContain("<w:pgNumType/>");
    expect(getZipText(entries, "word/footer3.xml")).not.toContain("PAGE");
    // Back cover uses a 1x1 borderless table with cell-level bottom vertical alignment
    const backTbl = docXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/)?.[0] ?? "";
    expect(backTbl).toContain('<w:vAlign w:val="bottom"/>');
    expect(backTbl).toContain('<w:trHeight ');

    // Single-line normalized title + all multiline back_cover_text lines + author/date
    expect(docXml).toContain("奥付テスト文書");
    expect(docXml).toContain("発行: 株式会社テスト");
    expect(docXml).toContain("東京都千代田区1-1-1");
    expect(docXml).toContain("Copyright 2026 Test Inc.");
    expect(docXml).toContain("株式会社テスト");
    expect(docXml).toContain("2026-12-19");

    // Back cover image + dark-fade overlay embedded
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(mediaKeys.length).toBe(2);
    expect(docXml).toContain('name="Back Cover Background"');
    expect(docXml).toContain('name="Back Cover Overlay"');
  });

  it("falls back safely without fetching external URLs or crashing on missing cover/logo/back_cover assets", async () => {
    const md = `---
title: "フォールバック検証"
cover: true
back_cover: true
cover_image: "https://example.com/blocked.png"
back_cover_image: "asset:missing-back.png"
logo: "asset:missing-logo.png"
logo_position: "cover-and-header"
back_cover_text: "連絡先テスト"
---

本文です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");

    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(4); // cover + standalone TOC + body + back cover
    expect(sectPrs[0]).toContain("<w:pgNumType/>");
    expect(sectPrs[1]).toContain('w:fmt="lowerRoman"');
    expect(sectPrs[2]).toContain('w:start="1"');
    expect(sectPrs[3]).toContain("<w:pgNumType/>");
    expect(relsXml).not.toContain("https://example.com/blocked.png");
    expect(docXml).toContain("フォールバック検証");
    expect(docXml).toContain("連絡先テスト");
  });
});

describe("docx cover & back cover adversarial QA (#222)", () => {
  it("falls back safely when cover_image is corrupted JPEG, back_cover_image has MIME mismatch, and logo is unregistered", async () => {
    const corruptedJpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0x00, 0x00]).toString("base64")}`;
    const gifBytes = Buffer.alloc(14);
    gifBytes.write("GIF89a", 0, "ascii");
    gifBytes.writeUInt16LE(10, 6);
    gifBytes.writeUInt16LE(10, 8);
    const mimeMismatchPng = `data:image/png;base64,${gifBytes.toString("base64")}`;

    const md = `---
title: "破損カバー異常系テスト"
author: "QA"
cover: true
back_cover: true
cover_image: "asset:corrupt-cover.jpg"
back_cover_image: "asset:mismatch-back.png"
logo: "asset:unregistered-logo.png"
logo_position: "cover-and-header"
back_cover_text: "奥付テキスト"
---

本文段落です。
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      {
        "asset:corrupt-cover.jpg": corruptedJpeg,
        "asset:mismatch-back.png": mimeMismatchPng,
      },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(4); // cover + standalone TOC + body + back_cover

    // Corrupted cover/back images fall back to solid theme backgrounds (not "Cover Background" / "Back Cover Background" / "Logo")
    expect(docXml).not.toContain('name="Cover Background"');
    expect(docXml).not.toContain('name="Back Cover Background"');
    expect(docXml).not.toContain('name="Logo"');
    expect(docXml).toContain('name="Cover Theme Background"');
    expect(docXml).toContain('name="Back Cover Theme Background"');
    expect(docXml).toContain("破損カバー異常系テスト");
    expect(docXml).toContain("奥付テキスト");

    // Header on body section does not embed any drawing for unregistered logo
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");
    const bodyHeaderRid = sectPrs[2].match(/<w:headerReference[^>]*r:id="([^"]+)"/)?.[1];
    const bodyHeaderTarget = bodyHeaderRid
      ? relsXml.match(new RegExp(`<Relationship[^>]*Id="${bodyHeaderRid}"[^>]*Target="([^"]+)"`))?.[1]
      : undefined;
    expect(bodyHeaderTarget).toBeDefined();
    expect(getZipText(entries, `word/${bodyHeaderTarget}`)).not.toContain("<w:drawing>");
  });

  it("never emits PAGE or SECTIONPAGES fields in cover or back_cover headers/footers even when all margin templates contain page tokens", async () => {
    const md = `---
title: "表紙ページ番号否定条件テスト"
author: "作成者"
cover: true
back_cover: true
header_left: "{page} / {pages}"
header_right: "{title} ({page})"
footer_left: "{author} {page}"
footer_right: "{page} / {pages}"
back_cover_text: "裏表紙テキスト"
---

<!-- frontmatter -->
前付

<!-- mainmatter -->
本論

<!-- backmatter -->
付録
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");

    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(5);

    const resolveTarget = (sectPr: string, tag: "headerReference" | "footerReference"): string => {
      const rid = sectPr.match(new RegExp(`<w:${tag}[^>]*r:id="([^"]+)"`))?.[1];
      if (!rid) return "";
      const target = relsXml.match(
        new RegExp(`<Relationship[^>]*Id="${rid}"[^>]*Target="([^"]+)"`)
      )?.[1];
      return target ? getZipText(entries, `word/${target}`) : "";
    };

    for (const unnumberedSect of [sectPrs[0], sectPrs[4]]) {
      expect(unnumberedSect).not.toContain("w:start=");
      expect(unnumberedSect).not.toContain("w:fmt=");

      const headerXml = resolveTarget(unnumberedSect, "headerReference");
      const footerXml = resolveTarget(unnumberedSect, "footerReference");
      for (const xml of [headerXml, footerXml]) {
        expect(xml).not.toContain("PAGE");
        expect(xml).not.toContain("SECTIONPAGES");
        expect(xml).not.toContain("<w:fldSimple");
        expect(xml).not.toContain("<w:instrText");
      }
    }

    // Contrast: mainmatter section DOES emit PAGE and SECTIONPAGES fields
    const mainFooterXml = resolveTarget(sectPrs[2], "footerReference");
    expect(mainFooterXml).toContain("PAGE");
    expect(mainFooterXml).toContain("SECTIONPAGES");
  });

  it("does not output a hardcoded date on cover, back cover, or headers when date is omitted (#227)", async () => {
    const md = `---
title: "日付省略Word文書"
author: "テスト作成者"
cover: true
back_cover: true
toc: false
---

# 本文

テスト内容です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    expect(docXml).toContain("日付省略Word文書");
    expect(docXml).toContain("テスト作成者");
    expect(docXml).not.toContain("2026-11-14");

    for (const [name] of entries) {
      if (name.startsWith("word/header") || name.startsWith("word/footer")) {
        expect(getZipText(entries, name)).not.toContain("2026-11-14");
      }
    }
  });

  it("computes cover/back-cover 1x1 frame heights strictly below printable page height across orientations and font sizes (#234)", () => {
    const a4Portrait = resolveDocxTheme({ ...DEFAULT_FRONTMATTER, page_size: "A4", orientation: "portrait" }, "ja");
    const a4PortraitPrintable =
      Number(a4Portrait.pageLayout.size.height) -
      Number(a4Portrait.pageLayout.margin.top) -
      Number(a4Portrait.pageLayout.margin.bottom);
    const a4PortraitFrame = resolveCoverFrameHeightTwips(a4Portrait);
    expect(a4PortraitFrame).toBeGreaterThanOrEqual(1440);
    expect(a4PortraitFrame).toBeLessThan(a4PortraitPrintable);

    const a5Landscape = resolveDocxTheme({ ...DEFAULT_FRONTMATTER, page_size: "A5", orientation: "landscape" }, "ja");
    const a5LandscapePrintable =
      Number(a5Landscape.pageLayout.size.width) -
      Number(a5Landscape.pageLayout.margin.top) -
      Number(a5Landscape.pageLayout.margin.bottom);
    const a5LandscapeFrame = resolveCoverFrameHeightTwips(a5Landscape);
    expect(a5LandscapeFrame).toBeGreaterThanOrEqual(1440);
    expect(a5LandscapeFrame).toBeLessThan(a5LandscapePrintable);
    expect(a5LandscapeFrame).toBeLessThan(a4PortraitFrame);

    const largeFont = resolveDocxTheme({ ...DEFAULT_FRONTMATTER, font_size: 20, line_height: 2.5 }, "ja");
    expect(resolveCoverFrameHeightTwips(largeFont)).toBeLessThan(a4PortraitFrame);
  });
});
