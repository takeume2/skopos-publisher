import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isConvertibleDocxImageDataUrl,
  rasterizeAssetToPngDataUrl,
} from "../docx/assets";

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
