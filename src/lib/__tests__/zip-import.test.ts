import { describe, expect, it, vi } from "vitest";
import { createZipBytes } from "@/lib/zip-bundle";
import { buildMarkdownZipPackage } from "@/lib/zip-export";
import {
  extractZipPackage,
  extractZipPackageFromFile,
  isZipFile,
} from "@/lib/zip-import";
import { normalizeRelativeAssetPath } from "@/lib/unresolved-assets";

const encoder = new TextEncoder();

// Minimal valid 1x1 PNG bytes
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString("base64");
const SVG_BYTES = encoder.encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');

function makeEncryptedZipBytes(): Uint8Array {
  const raw = createZipBytes([{ path: "doc.md", data: encoder.encode("# Secret") }]);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  // Set encrypted bit (0x0001) on Local File Header general purpose bit flag
  view.setUint16(6, view.getUint16(6, true) | 0x0001, true);
  // Find Central Directory Header signature (0x02014b50) and set its encrypted bit too
  for (let i = 0; i <= raw.byteLength - 46; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      view.setUint16(i + 8, view.getUint16(i + 8, true) | 0x0001, true);
      break;
    }
  }
  return raw;
}

describe("zip-import", () => {
  it("extracts a Skopos-exported ZIP package (root .md + images/) preserving relative paths", async () => {
    const sourceMd = [
      "---",
      "title: Quarterly Report",
      "logo: asset:logo_main",
      "---",
      "",
      "# Overview",
      "",
      "![Chart](asset:fig_chart)",
      "![Remote](https://example.com/remote.png)",
    ].join("\n");

    const assets: Record<string, string> = {
      "asset:logo_main": `data:image/svg+xml;base64,${Buffer.from(SVG_BYTES).toString("base64")}`,
      "asset:fig_chart": `data:image/png;base64,${PNG_BASE64}`,
    };

    const pkg = buildMarkdownZipPackage(sourceMd, assets, { basename: "2026-12-24_Report" });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const result = await extractZipPackage(pkg.zipBytes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.markdownFilename).toBe("2026-12-24_Report.md");
    expect(result.markdownPath).toBe("2026-12-24_Report.md");
    expect(result.markdown).toBe(pkg.markdown);
    expect(result.skippedCount).toBe(0);
    expect(result.images).toHaveLength(2);

    const byKey = new Map(result.images.map((img) => [img.assetKey, img]));
    const chartImg = byKey.get("rel:images/fig_chart.png");
    const logoImg = byKey.get("rel:images/logo_main.svg");
    expect(chartImg).toBeDefined();
    expect(logoImg).toBeDefined();
    expect(chartImg?.relativePath).toBe("images/fig_chart.png");
    expect(chartImg?.mimeType).toBe("image/png");
    expect(chartImg?.file).toBeInstanceOf(File);
    expect(chartImg?.file.type).toBe("image/png");
    expect(chartImg?.file.size).toBe(PNG_BYTES.byteLength);
    expect(chartImg?.data).toEqual(PNG_BYTES);
    expect(logoImg?.mimeType).toBe("image/svg+xml");
    expect(fetchSpy).not.toHaveBeenCalled();

    const zipFile = new File([pkg.zipBytes.buffer as ArrayBuffer], "2026-12-24_Report.zip", { type: "application/zip" });
    const fromFileRes = await extractZipPackageFromFile(zipFile);
    expect(fromFileRes.ok).toBe(true);
    if (fromFileRes.ok) {
      expect(fromFileRes.markdownFilename).toBe("2026-12-24_Report.md");
      expect(fromFileRes.images).toHaveLength(2);
    }

    fetchSpy.mockRestore();
  });

  it("extracts a Notion-style ZIP with single root folder, subfolder, and URL-encoded relative image paths", async () => {
    const notionMd = [
      "# Project Spec",
      "",
      "![Architecture](My%20Page%20abc123/image%201.png)",
      "![Japanese](My%20Page%20abc123/%E5%9B%B3%202.webp)",
    ].join("\n");

    const zipBytes = createZipBytes([
      { path: "Export-root/My Page abc123.md", data: encoder.encode(notionMd) },
      { path: "Export-root/My%20Page%20abc123/image%201.png", data: PNG_BYTES },
      { path: "Export-root/My Page abc123/図 2.webp", data: new Uint8Array([0x52, 0x49, 0x46, 0x46]) },
      { path: "Export-root/__MACOSX/._My Page abc123.md", data: encoder.encode("junk") },
      { path: "Export-root/.DS_Store", data: encoder.encode("junk") },
    ]);

    const result = await extractZipPackage(zipBytes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.strippedRootFolder).toBe("Export-root");
    expect(result.markdownFilename).toBe("My Page abc123.md");
    expect(result.skippedCount).toBe(0);
    expect(result.images).toHaveLength(2);

    const expectedRel1 = normalizeRelativeAssetPath("My%20Page%20abc123/image%201.png");
    const expectedRel2 = normalizeRelativeAssetPath("My%20Page%20abc123/%E5%9B%B3%202.webp");
    expect(expectedRel1).toBe("My Page abc123/image 1.png");
    expect(expectedRel2).toBe("My Page abc123/図 2.webp");

    const keys = result.images.map((img) => img.assetKey);
    expect(keys).toContain(`rel:${expectedRel1}`);
    expect(keys).toContain(`rel:${expectedRel2}`);

    const first = result.images.find((img) => img.assetKey === `rel:${expectedRel1}`);
    expect(first?.filename).toBe("image 1.png");
    expect(first?.file.name).toBe("image 1.png");
    expect(first?.file.type).toBe("image/png");
  });

  it("preserves image relative paths when .md is nested inside a subfolder alongside root disallowed files", async () => {
    const zipBytes = createZipBytes([
      { path: "notes/guide.markdown", data: encoder.encode("![Diagram](assets/diagram.jpg)") },
      { path: "notes/assets/diagram.jpg", data: new Uint8Array([0xff, 0xd8, 0xff]) },
      { path: "notes/assets/anim.gif", data: new Uint8Array([0x47, 0x49, 0x46]) },
      { path: "notes/assets/raw.bmp", data: new Uint8Array([0x42, 0x4d]) },
      { path: "README.txt", data: encoder.encode("extra") },
    ]);

    const result = await extractZipPackage(zipBytes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.markdownFilename).toBe("guide.markdown");
    expect(result.images.map((i) => i.assetKey)).toEqual([
      "rel:assets/diagram.jpg",
      "rel:assets/anim.gif",
      "rel:assets/raw.bmp",
    ]);
    expect(result.images.map((i) => i.mimeType)).toEqual([
      "image/jpeg",
      "image/gif",
      "image/bmp",
    ]);
    expect(result.skippedCount).toBe(1);
    expect(result.skippedEntries).toEqual([
      { path: "README.txt", reason: "disallowed_extension" },
    ]);
  });

  it("rejects nested ZIP archives with nested_zip error", async () => {
    const inner = createZipBytes([{ path: "inner.md", data: encoder.encode("# Inner") }]);
    const outer = createZipBytes([
      { path: "Export-123.zip", data: inner },
    ]);

    const result = await extractZipPackage(outer);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("nested_zip");
    expect(result.error.entryPath).toBe("Export-123.zip");

    const mixedOuter = createZipBytes([
      { path: "doc.md", data: encoder.encode("# Doc") },
      { path: "sub/NESTED.ZIP", data: inner },
    ]);
    const mixedResult = await extractZipPackage(mixedOuter);
    expect(mixedResult.ok).toBe(false);
    if (mixedResult.ok) return;
    expect(mixedResult.error.code).toBe("nested_zip");
    expect(mixedResult.error.entryPath).toBe("sub/NESTED.ZIP");
  });

  it("rejects ZIPs with multiple Markdown files", async () => {
    const zipBytes = createZipBytes([
      { path: "doc1.md", data: encoder.encode("# Doc 1") },
      { path: "sub/doc2.markdown", data: encoder.encode("# Doc 2") },
    ]);

    const result = await extractZipPackage(zipBytes);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("multiple_markdown");
    expect(result.error.markdownPaths).toEqual(["doc1.md", "sub/doc2.markdown"]);
  });

  it("rejects ZIPs with zero Markdown files", async () => {
    const imagesOnly = createZipBytes([
      { path: "images/a.png", data: PNG_BYTES },
    ]);
    const res1 = await extractZipPackage(imagesOnly);
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.error.code).toBe("no_markdown");

    const emptyZip = createZipBytes([]);
    const res2 = await extractZipPackage(emptyZip);
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.error.code).toBe("no_markdown");
  });

  it("rejects encrypted ZIP archives", async () => {
    const result = await extractZipPackage(makeEncryptedZipBytes());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("encrypted");
  });

  it("rejects ZIPs exceeding size, entry count, or uncompressed limits", async () => {
    const zipBytes = createZipBytes([
      { path: "doc.md", data: encoder.encode("# Hello world") },
      { path: "images/a.png", data: PNG_BYTES },
      { path: "images/b.png", data: PNG_BYTES },
    ]);

    const byZipBytes = await extractZipPackage(zipBytes, { maxZipBytes: 100 });
    expect(byZipBytes.ok).toBe(false);
    if (!byZipBytes.ok) expect(byZipBytes.error.code).toBe("limit_exceeded");

    const byEntries = await extractZipPackage(zipBytes, { maxEntries: 2 });
    expect(byEntries.ok).toBe(false);
    if (!byEntries.ok) expect(byEntries.error.code).toBe("limit_exceeded");

    const byUncompressed = await extractZipPackage(zipBytes, { maxTotalUncompressedBytes: 20 });
    expect(byUncompressed.ok).toBe(false);
    if (!byUncompressed.ok) expect(byUncompressed.error.code).toBe("limit_exceeded");

    const file = new File([zipBytes.buffer as ArrayBuffer], "large.zip", { type: "application/zip" });
    const byFileSize = await extractZipPackageFromFile(file, { maxZipBytes: 50 });
    expect(byFileSize.ok).toBe(false);
    if (!byFileSize.ok) expect(byFileSize.error.code).toBe("limit_exceeded");
  });

  it("rejects corrupted and invalid ZIP payloads", async () => {
    const valid = createZipBytes([{ path: "doc.md", data: encoder.encode("# Valid") }]);
    const corrupted = new Uint8Array(valid);
    // Flip a byte inside the local file payload ("# Valid" starts at offset 30 + 6 = 36)
    corrupted[36] ^= 0xff;
    const crcRes = await extractZipPackage(corrupted);
    expect(crcRes.ok).toBe(false);
    if (!crcRes.ok) expect(crcRes.error.code).toBe("corrupted_data");

    const invalidRes = await extractZipPackage(encoder.encode("not a zip file at all"));
    expect(invalidRes.ok).toBe(false);
    if (!invalidRes.ok) expect(invalidRes.error.code).toBe("invalid_zip");
  });

  it("ignores disallowed extensions (.html/.js/.exe etc.) and unsafe encoded paths while counting skipped entries", async () => {
    const zipBytes = createZipBytes([
      { path: "doc.md", data: encoder.encode("# Safe Doc\n![ok](images/ok.png)") },
      { path: "images/ok.png", data: PNG_BYTES },
      { path: "evil.html", data: encoder.encode("<script>alert(1)</script>") },
      { path: "payload.js", data: encoder.encode("console.log(1)") },
      { path: "installer.exe", data: new Uint8Array([0x4d, 0x5a]) },
      { path: "fake.png.exe", data: new Uint8Array([0x4d, 0x5a]) },
      { path: "images/%2e%2e/escape.png", data: PNG_BYTES },
      { path: "../outside.png", data: PNG_BYTES },
    ]);

    const result = await extractZipPackage(zipBytes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.images).toHaveLength(1);
    expect(result.images[0].assetKey).toBe("rel:images/ok.png");
    expect(result.skippedCount).toBe(6);

    const skippedMap = new Map(result.skippedEntries.map((e) => [e.path, e.reason]));
    expect(skippedMap.get("evil.html")).toBe("disallowed_extension");
    expect(skippedMap.get("payload.js")).toBe("disallowed_extension");
    expect(skippedMap.get("installer.exe")).toBe("disallowed_extension");
    expect(skippedMap.get("fake.png.exe")).toBe("disallowed_extension");
    expect(skippedMap.get("images/%2e%2e/escape.png")).toBe("invalid_path");
    expect(skippedMap.get("../outside.png")).toBe("unsafe_path");
  });

  it("detects ZIP files by filename or MIME type", () => {
    expect(isZipFile({ name: "report.zip", type: "" })).toBe(true);
    expect(isZipFile({ name: "ARCHIVE.ZIP", type: "" })).toBe(true);
    expect(isZipFile({ name: "bundle", type: "application/zip" })).toBe(true);
    expect(isZipFile({ name: "bundle", type: "application/x-zip-compressed" })).toBe(true);
    expect(isZipFile({ name: "doc.md", type: "text/markdown" })).toBe(false);
    expect(isZipFile({ name: "notes.markdown", type: "" })).toBe(false);
  });
});
