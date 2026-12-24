import { inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isConvertibleDocxImageDataUrl,
  rasterizeAssetToPngDataUrl,
} from "../docx/assets";
import { exportMarkdownToDocxBlob } from "../docx/export-docx";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const SAMPLE_WEBP_DATA_URL =
  "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";

function makeSvgBase64DataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

interface MockCanvasEnvOptions {
  naturalWidth?: number;
  naturalHeight?: number;
  failLoad?: boolean;
  nullContext?: boolean;
  toDataUrlResult?: string;
  toDataUrlError?: Error;
}

function setupMockCanvasEnv(options: MockCanvasEnvOptions = {}) {
  const drawImage = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => (options.nullContext ? null : { drawImage })),
    toDataURL: vi.fn(() => {
      if (options.toDataUrlError) {
        throw options.toDataUrlError;
      }
      return options.toDataUrlResult ?? SAMPLE_PNG_DATA_URL;
    }),
  };

  class MockImage {
    naturalWidth = options.naturalWidth ?? 300;
    naturalHeight = options.naturalHeight ?? 150;
    width = options.naturalWidth ?? 300;
    height = options.naturalHeight ?? 150;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;

    set src(_value: string) {
      queueMicrotask(() => {
        if (options.failLoad) {
          this.onerror?.();
        } else {
          this.onload?.();
        }
      });
    }
  }

  vi.stubGlobal("Image", MockImage);
  vi.stubGlobal("document", {
    createElement: vi.fn((tag: string) => (tag === "canvas" ? canvas : null)),
  });

  return { canvas, drawImage };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("isConvertibleDocxImageDataUrl", () => {
  it("returns true for data:image/svg+xml and data:image/webp URLs", () => {
    expect(
      isConvertibleDocxImageDataUrl(
        makeSvgBase64DataUrl('<svg width="100" height="50"></svg>')
      )
    ).toBe(true);
    expect(
      isConvertibleDocxImageDataUrl(
        "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E"
      )
    ).toBe(true);
    expect(
      isConvertibleDocxImageDataUrl("data:image/svg+xml,<svg></svg>")
    ).toBe(true);
    expect(isConvertibleDocxImageDataUrl(SAMPLE_WEBP_DATA_URL)).toBe(true);
    expect(
      isConvertibleDocxImageDataUrl("  DATA:IMAGE/WEBP;BASE64,UklGRg==  ")
    ).toBe(true);
  });

  it("returns false for png, jpg, gif, bmp, external URLs, and invalid strings", () => {
    expect(isConvertibleDocxImageDataUrl(SAMPLE_PNG_DATA_URL)).toBe(false);
    expect(
      isConvertibleDocxImageDataUrl("data:image/jpeg;base64,/9j/4AAQ")
    ).toBe(false);
    expect(
      isConvertibleDocxImageDataUrl("data:image/jpg;base64,/9j/4AAQ")
    ).toBe(false);
    expect(
      isConvertibleDocxImageDataUrl("data:image/gif;base64,R0lGODlh")
    ).toBe(false);
    expect(isConvertibleDocxImageDataUrl("data:image/bmp;base64,Qk0=")).toBe(
      false
    );
    expect(isConvertibleDocxImageDataUrl("https://example.com/a.svg")).toBe(
      false
    );
    expect(isConvertibleDocxImageDataUrl("http://example.com/a.webp")).toBe(
      false
    );
    expect(isConvertibleDocxImageDataUrl("")).toBe(false);
    expect(isConvertibleDocxImageDataUrl("data:image/svg+xml")).toBe(false);
  });
});

describe("rasterizeAssetToPngDataUrl", () => {
  it("uses customRasterizer when provided and handles success, null, and thrown errors", async () => {
    const svgUrl = makeSvgBase64DataUrl('<svg width="100" height="50"></svg>');

    const okRasterizer = vi.fn(async () => SAMPLE_PNG_DATA_URL);
    await expect(
      rasterizeAssetToPngDataUrl(svgUrl, okRasterizer)
    ).resolves.toBe(SAMPLE_PNG_DATA_URL);
    expect(okRasterizer).toHaveBeenCalledWith(svgUrl);

    const nullRasterizer = vi.fn(async () => null);
    await expect(
      rasterizeAssetToPngDataUrl(SAMPLE_WEBP_DATA_URL, nullRasterizer)
    ).resolves.toBeNull();

    const throwingRasterizer = vi.fn(async () => {
      throw new Error("rasterize failed");
    });
    await expect(
      rasterizeAssetToPngDataUrl(svgUrl, throwingRasterizer)
    ).resolves.toBeNull();

    const invalidResultRasterizer = vi.fn(async () => "not-a-png-data-url");
    await expect(
      rasterizeAssetToPngDataUrl(svgUrl, invalidResultRasterizer)
    ).resolves.toBeNull();
  });

  it("returns null without calling customRasterizer for non-convertible URLs", async () => {
    const customRasterizer = vi.fn(async () => SAMPLE_PNG_DATA_URL);

    await expect(
      rasterizeAssetToPngDataUrl("https://example.com/a.svg", customRasterizer)
    ).resolves.toBeNull();
    await expect(
      rasterizeAssetToPngDataUrl(SAMPLE_PNG_DATA_URL, customRasterizer)
    ).resolves.toBeNull();
    expect(customRasterizer).not.toHaveBeenCalled();
  });

  it("returns null safely without throwing when canvas/Image are unavailable", async () => {
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("Image", undefined);

    const svgUrl = makeSvgBase64DataUrl('<svg width="200" height="100"></svg>');
    await expect(rasterizeAssetToPngDataUrl(svgUrl)).resolves.toBeNull();
    await expect(
      rasterizeAssetToPngDataUrl(SAMPLE_WEBP_DATA_URL)
    ).resolves.toBeNull();
  });

  it("rasterizes SVG using width/height attributes, viewBox, and 420x240 fallback at 2x scale", async () => {
    const { canvas: c1, drawImage: d1 } = setupMockCanvasEnv();
    const svgWithAttrs = makeSvgBase64DataUrl(
      '<svg stroke-width="4" width="200px" height="100px"></svg>'
    );
    await expect(rasterizeAssetToPngDataUrl(svgWithAttrs)).resolves.toBe(
      SAMPLE_PNG_DATA_URL
    );
    expect(c1.width).toBe(400);
    expect(c1.height).toBe(200);
    expect(d1).toHaveBeenCalledWith(expect.anything(), 0, 0, 400, 200);

    const { canvas: c2 } = setupMockCanvasEnv();
    const svgWithViewBox =
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(
        '<svg width="100%" height="100%" viewBox="0 0 320 180"></svg>'
      );
    await expect(rasterizeAssetToPngDataUrl(svgWithViewBox)).resolves.toBe(
      SAMPLE_PNG_DATA_URL
    );
    expect(c2.width).toBe(640);
    expect(c2.height).toBe(360);

    const { canvas: c3 } = setupMockCanvasEnv();
    const svgNoDims = makeSvgBase64DataUrl("<svg><circle r='10'/></svg>");
    await expect(rasterizeAssetToPngDataUrl(svgNoDims)).resolves.toBe(
      SAMPLE_PNG_DATA_URL
    );
    expect(c3.width).toBe(840);
    expect(c3.height).toBe(480);
  });

  it("clamps oversized dimensions to the safe upper bound and rasterizes WebP", async () => {
    const { canvas: cLarge } = setupMockCanvasEnv();
    const hugeSvg = makeSvgBase64DataUrl(
      '<svg width="10000" height="5000"></svg>'
    );
    await expect(rasterizeAssetToPngDataUrl(hugeSvg)).resolves.toBe(
      SAMPLE_PNG_DATA_URL
    );
    expect(cLarge.width).toBe(4096);
    expect(cLarge.height).toBe(2048);

    const { canvas: cWebp } = setupMockCanvasEnv({
      naturalWidth: 250,
      naturalHeight: 125,
    });
    await expect(rasterizeAssetToPngDataUrl(SAMPLE_WEBP_DATA_URL)).resolves.toBe(
      SAMPLE_PNG_DATA_URL
    );
    expect(cWebp.width).toBe(500);
    expect(cWebp.height).toBe(250);
  });

  it("returns null safely on image load error, missing 2d context, or canvas taint error", async () => {
    setupMockCanvasEnv({ failLoad: true });
    await expect(
      rasterizeAssetToPngDataUrl(SAMPLE_WEBP_DATA_URL)
    ).resolves.toBeNull();

    setupMockCanvasEnv({ nullContext: true });
    await expect(
      rasterizeAssetToPngDataUrl(SAMPLE_WEBP_DATA_URL)
    ).resolves.toBeNull();

    setupMockCanvasEnv({
      toDataUrlError: new Error("SecurityError: The canvas has been tainted"),
    });
    await expect(
      rasterizeAssetToPngDataUrl(SAMPLE_WEBP_DATA_URL)
    ).resolves.toBeNull();
  });
});

const SAMPLE_PNG_BYTES = Buffer.from(
  SAMPLE_PNG_DATA_URL.slice(SAMPLE_PNG_DATA_URL.indexOf(",") + 1),
  "base64"
);
const SAMPLE_GIF_DATA_URL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const SAMPLE_JPG_DATA_URL =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

function makeSampleBmpDataUrl(): string {
  const buf = Buffer.alloc(58);
  buf[0] = 0x42;
  buf[1] = 0x4d;
  buf.writeUInt32LE(58, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(1, 18);
  buf.writeInt32LE(1, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  return `data:image/bmp;base64,${buf.toString("base64")}`;
}

async function blobToBuffer(blob: Blob): Promise<Buffer> {
  if (typeof blob.arrayBuffer === "function") {
    return Buffer.from(await blob.arrayBuffer());
  }
  return new Promise<Buffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(Buffer.from(reader.result));
      } else {
        reject(new Error("Unexpected FileReader result"));
      }
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsArrayBuffer(blob);
  });
}

function extractZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let eocdOffset = -1;
  const minEocdOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minEocdOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: EOCD not found");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let pos = buffer.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries; idx++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("Invalid ZIP archive: central directory signature mismatch");
    }
    const compressionMethod = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");

    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error("Invalid ZIP archive: local header signature mismatch");
    }
    const lfhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const rawData = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = compressionMethod === 8 ? inflateRawSync(rawData) : rawData;
    entries.set(name, data);

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

describe("exportMarkdownToDocxBlob SVG/WebP integration", () => {
  it("rasterizes SVG and WebP assets via custom rasterizeImageToPng and embeds word/media/*.png without mutating assets", async () => {
    const bodySvgUrl = makeSvgBase64DataUrl('<svg width="120" height="60"></svg>');
    const coverSvgUrl = makeSvgBase64DataUrl('<svg width="240" height="120"></svg>');
    const logoSvgUrl = makeSvgBase64DataUrl('<svg width="80" height="30"></svg>');
    const assets = {
      "asset:body.svg": bodySvgUrl,
      "rel:images/photo.webp": SAMPLE_WEBP_DATA_URL,
      "asset:cover.svg": coverSvgUrl,
      "asset:back.webp": SAMPLE_WEBP_DATA_URL,
      "asset:logo.svg": logoSvgUrl,
    };
    const snapshot = { ...assets };

    const markdown = [
      "---",
      "title: SVG and WebP Export",
      "cover: true",
      "cover_overlay: none",
      "cover_image: asset:cover.svg",
      "back_cover: true",
      "back_cover_image: asset:back.webp",
      "logo: asset:logo.svg",
      "logo_position: cover-and-header",
      "---",
      "",
      "# Section",
      "",
      "![Body SVG](asset:body.svg)",
      "",
      "![Body WebP](images/photo.webp)",
    ].join("\n");

    const rasterizeImageToPng = vi.fn(async () => SAMPLE_PNG_DATA_URL);
    const blob = await exportMarkdownToDocxBlob(markdown, assets, {
      rasterizeImageToPng,
    });

    expect(rasterizeImageToPng).toHaveBeenCalledWith(bodySvgUrl);
    expect(rasterizeImageToPng).toHaveBeenCalledWith(coverSvgUrl);
    expect(rasterizeImageToPng).toHaveBeenCalledWith(logoSvgUrl);
    expect(rasterizeImageToPng).toHaveBeenCalledWith(SAMPLE_WEBP_DATA_URL);
    expect(assets).toEqual(snapshot);

    const entries = extractZipEntries(await blobToBuffer(blob));
    const pngMediaPaths = Array.from(entries.keys()).filter((path) =>
      /^word\/media\/.+\.png$/i.test(path)
    );
    expect(pngMediaPaths.length).toBeGreaterThanOrEqual(1);
    expect(
      pngMediaPaths.some((path) => entries.get(path)?.equals(SAMPLE_PNG_BYTES))
    ).toBe(true);

    const documentXml = entries.get("word/document.xml")?.toString("utf8") ?? "";
    expect(documentXml).toContain("a:blip");
    expect(documentXml).not.toContain("[Image:");

    const headerXml = Array.from(entries.entries())
      .filter(([path]) => /^word\/header\d*\.xml$/i.test(path))
      .map(([, buf]) => buf.toString("utf8"))
      .join("\n");
    expect(headerXml).toContain("a:blip");
  });

  it("rasterizes inline data:image/svg+xml and data:image/webp images in markdown body", async () => {
    const inlineSvgUrl = makeSvgBase64DataUrl('<svg width="100" height="50"></svg>');
    const htmlSvgUrl = makeSvgBase64DataUrl('<svg width="60" height="40"></svg>');
    const markdown = [
      "---",
      "title: Inline SVG and WebP",
      "cover: false",
      "back_cover: false",
      "---",
      "",
      `![Inline SVG](${inlineSvgUrl})`,
      "",
      `![Inline WebP](${SAMPLE_WEBP_DATA_URL})`,
      "",
      `<img src="${htmlSvgUrl}" alt="HTML SVG" />`,
    ].join("\n");

    const rasterizeImageToPng = vi.fn(async () => SAMPLE_PNG_DATA_URL);
    const blob = await exportMarkdownToDocxBlob(markdown, {}, {
      rasterizeImageToPng,
    });

    expect(rasterizeImageToPng).toHaveBeenCalledWith(inlineSvgUrl);
    expect(rasterizeImageToPng).toHaveBeenCalledWith(htmlSvgUrl);
    expect(rasterizeImageToPng).toHaveBeenCalledWith(SAMPLE_WEBP_DATA_URL);

    const entries = extractZipEntries(await blobToBuffer(blob));
    const pngMediaPaths = Array.from(entries.keys()).filter((path) =>
      /^word\/media\/.+\.png$/i.test(path)
    );
    expect(pngMediaPaths.length).toBeGreaterThanOrEqual(1);
    for (const path of pngMediaPaths) {
      expect(entries.get(path)).toEqual(SAMPLE_PNG_BYTES);
    }
    const documentXml = entries.get("word/document.xml")?.toString("utf8") ?? "";
    expect(documentXml).not.toContain("[Image:");
  });

  it("does not invoke rasterizeImageToPng for png, jpg, gif, or bmp assets and never mutates original assets", async () => {
    const bmpUrl = makeSampleBmpDataUrl();
    const svgUrl = makeSvgBase64DataUrl('<svg width="64" height="64"></svg>');
    const assets = Object.freeze({
      "asset:pic.png": SAMPLE_PNG_DATA_URL,
      "asset:pic.jpg": SAMPLE_JPG_DATA_URL,
      "asset:pic.gif": SAMPLE_GIF_DATA_URL,
      "asset:pic.bmp": bmpUrl,
      "asset:icon.svg": svgUrl,
    });

    const markdown = [
      "---",
      "cover: false",
      "back_cover: false",
      "---",
      "",
      "![PNG](asset:pic.png)",
      "",
      "![JPG](asset:pic.jpg)",
      "",
      "![GIF](asset:pic.gif)",
      "",
      "![BMP](asset:pic.bmp)",
      "",
      "![SVG](asset:icon.svg)",
    ].join("\n");

    const rasterizeImageToPng = vi.fn(async () => SAMPLE_PNG_DATA_URL);
    const blob = await exportMarkdownToDocxBlob(markdown, assets, {
      rasterizeImageToPng,
    });

    expect(rasterizeImageToPng).toHaveBeenCalledTimes(1);
    expect(rasterizeImageToPng).toHaveBeenCalledWith(svgUrl);
    expect(rasterizeImageToPng).not.toHaveBeenCalledWith(SAMPLE_PNG_DATA_URL);
    expect(rasterizeImageToPng).not.toHaveBeenCalledWith(SAMPLE_JPG_DATA_URL);
    expect(rasterizeImageToPng).not.toHaveBeenCalledWith(SAMPLE_GIF_DATA_URL);
    expect(rasterizeImageToPng).not.toHaveBeenCalledWith(bmpUrl);
    expect(assets["asset:icon.svg"]).toBe(svgUrl);

    const entries = extractZipEntries(await blobToBuffer(blob));
    expect(entries.has("word/document.xml")).toBe(true);
  });

  it("does not crash when rasterizeImageToPng returns null or throws, keeping fallback placeholders", async () => {
    const svgUrl = makeSvgBase64DataUrl('<svg width="90" height="45"></svg>');
    const assets = {
      "asset:fail.svg": svgUrl,
      "asset:fail.webp": SAMPLE_WEBP_DATA_URL,
    };
    const markdown = [
      "---",
      "cover: false",
      "back_cover: false",
      "---",
      "",
      "![Failed SVG](asset:fail.svg)",
      "",
      "![Failed WebP](asset:fail.webp)",
    ].join("\n");

    const nullRasterizer = vi.fn(async () => null);
    const nullBlob = await exportMarkdownToDocxBlob(markdown, assets, {
      rasterizeImageToPng: nullRasterizer,
    });
    expect(assets["asset:fail.svg"]).toBe(svgUrl);
    expect(assets["asset:fail.webp"]).toBe(SAMPLE_WEBP_DATA_URL);
    const nullEntries = extractZipEntries(await blobToBuffer(nullBlob));
    const nullPngMedia = Array.from(nullEntries.keys()).filter((path) =>
      /^word\/media\/.+\.png$/i.test(path)
    );
    expect(nullPngMedia).toHaveLength(0);
    expect(nullEntries.get("word/document.xml")?.toString("utf8") ?? "").toContain(
      "[Image:"
    );

    const throwingRasterizer = vi.fn(async () => {
      throw new Error("rasterizer boom");
    });
    const throwBlob = await exportMarkdownToDocxBlob(markdown, assets, {
      rasterizeImageToPng: throwingRasterizer,
    });
    expect(assets["asset:fail.svg"]).toBe(svgUrl);
    expect(assets["asset:fail.webp"]).toBe(SAMPLE_WEBP_DATA_URL);
    const throwEntries = extractZipEntries(await blobToBuffer(throwBlob));
    const throwPngMedia = Array.from(throwEntries.keys()).filter((path) =>
      /^word\/media\/.+\.png$/i.test(path)
    );
    expect(throwPngMedia).toHaveLength(0);
    expect(throwEntries.get("word/document.xml")?.toString("utf8") ?? "").toContain(
      "[Image:"
    );
  });

  it("falls back promptly without hanging when canvas 2D context is unavailable (e.g. default jsdom)", async () => {
    const svgUrl = makeSvgBase64DataUrl('<svg width="40" height="40"></svg>');
    const markdown = [
      "---",
      "cover: false",
      "back_cover: false",
      "---",
      "",
      `![Inline SVG](${svgUrl})`,
    ].join("\n");

    await expect(rasterizeAssetToPngDataUrl(svgUrl)).resolves.toBeNull();

    const blob = await exportMarkdownToDocxBlob(markdown, {
      "asset:pic.webp": SAMPLE_WEBP_DATA_URL,
    });
    const entries = extractZipEntries(await blobToBuffer(blob));
    const pngMedia = Array.from(entries.keys()).filter((path) =>
      /^word\/media\/.+\.png$/i.test(path)
    );
    expect(pngMedia).toHaveLength(0);
    expect(entries.get("word/document.xml")?.toString("utf8") ?? "").toContain(
      "[Image:"
    );
  });
});
