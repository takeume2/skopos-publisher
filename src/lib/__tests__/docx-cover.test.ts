import { describe, it, expect, vi, afterEach } from "vitest";
import { inflateRawSync, inflateSync } from "node:zlib";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import {
  compositeCoverBackgroundInBrowser,
  encodeRgbaRowPng,
  preRenderCoverBackgrounds,
  resolveBackCoverPalette,
  resolveCoverFrameHeightTwips,
  resolveCoverPalette,
  type CoverBackgroundCompositeInput,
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
    const sectPrs: string[] = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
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

    const sectPrs: string[] = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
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

    const sectPrs: string[] = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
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

    const sectPrs: string[] = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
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

    const sectPrs: string[] = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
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

describe("docx cover & back cover fade overlay pre-compositing (#254)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const COMPOSITED_COVER_PNG = encodeRgbaRowPng([
    [245, 245, 245, 255],
    [180, 190, 200, 255],
    [40, 60, 80, 255],
  ]);
  const COMPOSITED_BACK_PNG = encodeRgbaRowPng([
    [30, 41, 59, 255],
    [51, 65, 85, 255],
  ]);

  it("embeds a single pre-composited floating background image for cover and back cover on light-fade and dark-fade", async () => {
    for (const overlay of ["light-fade", "dark-fade"] as const) {
      const md = `---
title: "合成オーバーレイ検証"
cover: true
back_cover: true
toc: false
cover_image: "asset:hero.png"
back_cover_image: "asset:back.png"
cover_overlay: "${overlay}"
back_cover_text: "裏表紙テスト"
---

本文です。
`;
      const compositor = vi.fn(async (input: CoverBackgroundCompositeInput) =>
        input.kind === "cover" ? COMPOSITED_COVER_PNG : COMPOSITED_BACK_PNG
      );

      const buf = await exportMarkdownToDocxBuffer(
        md,
        {
          "asset:hero.png": SAMPLE_PNG_DATA_URL,
          "asset:back.png": SAMPLE_LOGO_PNG_DATA_URL,
        },
        { locale: "ja", compositeCoverBackground: compositor }
      );
      const entries = readZipEntries(buf);
      const docXml = getZipText(entries, "word/document.xml");
      const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));

      expect(compositor).toHaveBeenCalledTimes(2);
      expect(compositor).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "cover",
          dataUrl: SAMPLE_PNG_DATA_URL,
          overlayMode: overlay,
        })
      );
      expect(compositor).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "back-cover",
          dataUrl: SAMPLE_LOGO_PNG_DATA_URL,
          overlayMode: overlay,
        })
      );

      // Exactly 2 media files total (1 composited cover + 1 composited back cover), no separate overlay layers
      expect(mediaKeys).toHaveLength(2);
      expect(docXml).toContain('name="Cover Background"');
      expect(docXml).toContain('name="Back Cover Background"');
      expect(docXml).not.toContain('name="Cover Overlay"');
      expect(docXml).not.toContain('name="Back Cover Overlay"');
      expect(docXml).toContain('relativeHeight="1"');
      expect(docXml).not.toContain('relativeHeight="2"');

      const mediaPayloads = mediaKeys.map((k) => new Uint8Array(entries.get(k)!));
      expect(mediaPayloads.some((b) => Buffer.compare(b, COMPOSITED_COVER_PNG) === 0)).toBe(true);
      expect(mediaPayloads.some((b) => Buffer.compare(b, COMPOSITED_BACK_PNG) === 0)).toBe(true);
    }
  });

  it("does not invoke compositor and embeds original cover image untouched when cover_overlay is none", async () => {
    const md = `---
title: "オーバーレイなし検証"
cover: true
back_cover: false
toc: false
cover_image: "asset:hero.png"
cover_overlay: "none"
---

本文です。
`;
    const compositor = vi.fn(async () => COMPOSITED_COVER_PNG);
    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:hero.png": SAMPLE_PNG_DATA_URL },
      { locale: "ja", compositeCoverBackground: compositor }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));

    expect(compositor).not.toHaveBeenCalled();
    expect(mediaKeys).toHaveLength(1);
    expect(docXml).toContain('name="Cover Background"');
    expect(docXml).not.toContain('name="Cover Overlay"');

    const originalBytes = decodeDocxRasterDataUrl(SAMPLE_PNG_DATA_URL)!.data;
    expect(Buffer.compare(entries.get(mediaKeys[0])!, originalBytes)).toBe(0);
  });

  it("falls back safely to the two-layer overlay when compositor returns null, invalid bytes, or throws", async () => {
    const md = `---
title: "フォールバック安全検証"
cover: true
back_cover: false
toc: false
cover_image: "asset:hero.png"
cover_overlay: "light-fade"
---

本文です。
`;
    const failureModes = [
      vi.fn(async () => null),
      vi.fn(async () => new Uint8Array([1, 2, 3, 4])),
      vi.fn(async () => {
        throw new Error("canvas failed");
      }),
    ];

    for (const compositor of failureModes) {
      const buf = await exportMarkdownToDocxBuffer(
        md,
        { "asset:hero.png": SAMPLE_PNG_DATA_URL },
        { locale: "ja", compositeCoverBackground: compositor }
      );
      const entries = readZipEntries(buf);
      const docXml = getZipText(entries, "word/document.xml");
      const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));

      expect(compositor).toHaveBeenCalledTimes(1);
      expect(mediaKeys).toHaveLength(2);
      expect(docXml).toContain('name="Cover Background"');
      expect(docXml).toContain('name="Cover Overlay"');
    }
  });

  it("skips compositor for missing or corrupted cover assets", async () => {
    const compositor = vi.fn(async () => COMPOSITED_COVER_PNG);
    const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");
    const res = await preRenderCoverBackgrounds(
      {
        ...DEFAULT_FRONTMATTER,
        cover: true,
        back_cover: true,
        cover_image: "asset:missing.png",
        back_cover_image: "asset:corrupt.png",
        cover_overlay: "dark-fade",
      },
      theme,
      { "asset:corrupt.png": "data:image/png;base64,AAAA" },
      compositor
    );
    expect(compositor).not.toHaveBeenCalled();
    expect(res).toEqual({});
  });

  it("renders fade gradient and opaque base onto browser canvas in compositeCoverBackgroundInBrowser", async () => {
    const gradientStops: Array<[number, string]> = [];
    const fillStyles: unknown[] = [];
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const fakeGradient = {
      addColorStop: vi.fn((offset: number, color: string) => {
        gradientStops.push([offset, color]);
      }),
    };
    const fakeCtx = {
      _fillStyle: "" as unknown,
      get fillStyle() {
        return this._fillStyle;
      },
      set fillStyle(val: unknown) {
        this._fillStyle = val;
        fillStyles.push(val);
      },
      fillRect,
      drawImage,
      createLinearGradient: vi.fn(() => fakeGradient),
    };
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => fakeCtx),
      toBlob: vi.fn((cb: (b: Blob | null) => void) => {
        cb({
          arrayBuffer: async () => COMPOSITED_COVER_PNG.buffer.slice(
            COMPOSITED_COVER_PNG.byteOffset,
            COMPOSITED_COVER_PNG.byteOffset + COMPOSITED_COVER_PNG.byteLength
          ),
        } as unknown as Blob);
      }),
    };

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
      if (tagName === "canvas") return fakeCanvas as unknown as HTMLCanvasElement;
      return origCreateElement(tagName);
    }) as typeof document.createElement);

    class MockImage {
      naturalWidth = 1600;
      naturalHeight = 900;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", MockImage);

    const coverResult = await compositeCoverBackgroundInBrowser({
      kind: "cover",
      dataUrl: SAMPLE_PNG_DATA_URL,
      overlayMode: "light-fade",
      widthPx: 794,
      heightPx: 1123,
    });
    expect(coverResult).not.toBeNull();
    expect(coverResult?.type).toBe("png");
    expect(Buffer.compare(coverResult!.data, COMPOSITED_COVER_PNG)).toBe(0);
    expect(fakeCtx.createLinearGradient).toHaveBeenCalledWith(0, 0, fakeCanvas.width, 0);
    expect(gradientStops).toEqual([
      [0, "rgba(255,255,255,0.94)"],
      [0.46, "rgba(255,255,255,0.84)"],
      [0.76, "rgba(255,255,255,0.22)"],
      [1, "rgba(255,255,255,0)"],
    ]);
    expect(fillStyles[0]).toBe("#ffffff");
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(fillRect).toHaveBeenCalledTimes(2);

    // Back cover uses uniform translucent overlay instead of linear gradient
    const backResult = await compositeCoverBackgroundInBrowser({
      kind: "back-cover",
      dataUrl: SAMPLE_PNG_DATA_URL,
      overlayMode: "dark-fade",
      widthPx: 794,
      heightPx: 1123,
    });
    expect(backResult).not.toBeNull();
    expect(fillStyles).toContain("#0f172a");
    expect(fillStyles).toContain("rgba(15,23,42,0.82)");

    // Invalid dimensions return null safely
    expect(
      await compositeCoverBackgroundInBrowser({
        kind: "cover",
        dataUrl: SAMPLE_PNG_DATA_URL,
        overlayMode: "light-fade",
        widthPx: 0,
        heightPx: 100,
      })
    ).toBeNull();
  });

  it("rejects non-raster, external, internal, and script URIs in compositeCoverBackgroundInBrowser without loading Image", async () => {
    const srcSpy = vi.fn();
    class GuardedImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(val: string) {
        srcSpy(val);
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", GuardedImage);

    const rejectedUris = [
      "https://attacker.example/track",
      "http://127.0.0.1/internal.png",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "blob:https://example.com/1234",
      "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "data:image/png;base64,AAAA",
      "",
    ];

    for (const dataUrl of rejectedUris) {
      const res = await compositeCoverBackgroundInBrowser({
        kind: "cover",
        dataUrl,
        overlayMode: "light-fade",
        widthPx: 794,
        heightPx: 1123,
      });
      expect(res).toBeNull();
    }
    expect(srcSpy).not.toHaveBeenCalled();
  });

  it("supports cover_overlay: none-dark with dark text palette and skipped overlay compositing (#292)", async () => {
    const businessTheme = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, theme: "business", primary_color: "#112233", accent_color: "#445566" },
      "ja"
    );

    const lightCover = resolveCoverPalette(
      { ...DEFAULT_FRONTMATTER, cover_overlay: "light-fade" },
      businessTheme,
      true
    );
    const noneDarkCover = resolveCoverPalette(
      { ...DEFAULT_FRONTMATTER, cover_overlay: "none-dark" },
      businessTheme,
      true
    );
    expect(noneDarkCover).toEqual({ ...lightCover, overlayMode: "none-dark" });
    expect(noneDarkCover.titleColor).toBe("112233");
    expect(noneDarkCover.subtitleColor).toBe("334155");
    expect(noneDarkCover.recipientColor).toBe("0F172A");

    const noneCover = resolveCoverPalette(
      { ...DEFAULT_FRONTMATTER, cover_overlay: "none" },
      businessTheme,
      true
    );
    expect(noneCover.titleColor).toBe("FFFFFF");

    const lightBack = resolveBackCoverPalette(
      { ...DEFAULT_FRONTMATTER, cover_overlay: "light-fade" },
      businessTheme,
      true
    );
    const noneDarkBack = resolveBackCoverPalette(
      { ...DEFAULT_FRONTMATTER, cover_overlay: "none-dark" },
      businessTheme,
      true
    );
    expect(noneDarkBack).toEqual({ ...lightBack, overlayMode: "none-dark" });
    expect(noneDarkBack.titleColor).toBe("112233");
    expect(noneDarkBack.bgColor).toBeNull();

    const noneBack = resolveBackCoverPalette(
      { ...DEFAULT_FRONTMATTER, cover_overlay: "none" },
      businessTheme,
      true
    );
    expect(noneBack.titleColor).toBe("FFFFFF");

    // preRenderCoverBackgrounds skips compositor on none-dark
    const preRenderCompositor = vi.fn(async () => COMPOSITED_COVER_PNG);
    const preRendered = await preRenderCoverBackgrounds(
      {
        ...DEFAULT_FRONTMATTER,
        cover: true,
        back_cover: true,
        cover_image: "asset:hero.png",
        back_cover_image: "asset:back.png",
        cover_overlay: "none-dark",
      },
      businessTheme,
      {
        "asset:hero.png": SAMPLE_PNG_DATA_URL,
        "asset:back.png": SAMPLE_LOGO_PNG_DATA_URL,
      },
      preRenderCompositor
    );
    expect(preRenderCompositor).not.toHaveBeenCalled();
    expect(preRendered).toEqual({});

    // End-to-end export skips compositor, omits overlay layers, and applies dark primary title color
    const md = `---
title: "濃色オーバーレイなし検証"
subtitle: "サブタイトル"
cover: true
back_cover: true
toc: false
cover_image: "asset:hero.png"
back_cover_image: "asset:back.png"
cover_overlay: "none-dark"
back_cover_text: "裏表紙テスト"
---

本文です。
`;
    const exportCompositor = vi.fn(async () => COMPOSITED_COVER_PNG);
    const buf = await exportMarkdownToDocxBuffer(
      md,
      {
        "asset:hero.png": SAMPLE_PNG_DATA_URL,
        "asset:back.png": SAMPLE_LOGO_PNG_DATA_URL,
      },
      { locale: "ja", compositeCoverBackground: exportCompositor }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));

    expect(exportCompositor).not.toHaveBeenCalled();
    expect(mediaKeys).toHaveLength(2); // original cover + original back cover only (no overlays)
    expect(docXml).toContain('name="Cover Background"');
    expect(docXml).toContain('name="Back Cover Background"');
    expect(docXml).not.toContain('name="Cover Overlay"');
    expect(docXml).not.toContain('name="Back Cover Overlay"');
    expect(docXml).toContain('w:val="1E3A5F"');
    expect(docXml).not.toContain('w:val="FFFFFF"');
  });

  it("renders cover confidential label as plain text with characterSpacing 24 and top-aligned logo row (#320)", async () => {
    const md = `---
title: "機密表紙テスト"
cover: true
back_cover: false
toc: false
confidential_mode: "standard"
confidential_label: "社外秘"
logo: "asset:brand.png"
logo_position: "cover-only"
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

    expect(docXml).toContain("社外秘");
    expect(docXml).toContain('<w:spacing w:val="24"/>');
    expect(docXml).not.toContain('<w:spacing w:val="16"/>');
    const topAlignMatches = docXml.match(/<w:vAlign w:val="top"\/>/g) ?? [];
    expect(topAlignMatches.length).toBeGreaterThanOrEqual(2);
    const confidentialParagraph =
      docXml.match(/<w:p\b[^>]*>(?:(?!<\/w:p>)[\s\S])*?社外秘[\s\S]*?<\/w:p>/)?.[0] ?? "";
    expect(confidentialParagraph).toContain('<w:sz w:val="22"/>');
    expect(confidentialParagraph).toContain('<w:spacing w:val="24"/>');
    expect(confidentialParagraph).not.toContain("<w:shd");
    expect(confidentialParagraph).not.toContain("<w:pBdr");
  });
});
