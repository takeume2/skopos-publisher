import {
  AlignmentType,
  BorderStyle,
  ImageRun,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import {
  getAssetDisplayName,
  normalizeRelativeAssetPath,
} from "@/lib/unresolved-assets";
import type { ResolvedDocxTheme } from "./theme";

export type SupportedDocxRasterType = "png" | "jpg" | "gif" | "bmp";

export interface DecodedDocxImage {
  type: SupportedDocxRasterType;
  data: Uint8Array;
  widthPx: number;
  heightPx: number;
}

const MAX_IMAGE_HEIGHT_PX = 520;
const DEFAULT_IMAGE_WIDTH_PX = 420;
const DEFAULT_IMAGE_HEIGHT_PX = 240;

const DATA_URL_HEADER_REGEX = /^data:image\/(png|jpe?g|gif|bmp)(;[^,]*)?$/i;

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  const cleaned = base64.replace(/\s+/g, "");
  if (!cleaned) return null;
  try {
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(cleaned, "base64"));
    }
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  );
}

function probePngDimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    return null;
  }
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function probeGifDimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (bytes.length < 10) return null;
  if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) return null;
  const width = readUint16LE(bytes, 6);
  const height = readUint16LE(bytes, 8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function probeBmpDimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (bytes.length < 26) return null;
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
  const width = Math.abs(readInt32LE(bytes, 18));
  const height = Math.abs(readInt32LE(bytes, 22));
  return width > 0 && height > 0 ? { width, height } : null;
}

function probeJpegDimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const segmentLength = readUint16BE(bytes, offset + 2);
    if (segmentLength < 2 || offset + 2 + segmentLength > bytes.length) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && offset + 9 <= bytes.length) {
      const height = readUint16BE(bytes, offset + 5);
      const width = readUint16BE(bytes, offset + 7);
      if (width > 0 && height > 0) {
        return { width, height };
      }
      break;
    }
    offset += 2 + segmentLength;
  }
  return null;
}

function probeRasterDimensions(
  type: SupportedDocxRasterType,
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (type === "png") return probePngDimensions(bytes);
  if (type === "jpg") return probeJpegDimensions(bytes);
  if (type === "gif") return probeGifDimensions(bytes);
  if (type === "bmp") return probeBmpDimensions(bytes);
  return null;
}

export function scaleImageDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxWidthPx: number,
  maxHeightPx = MAX_IMAGE_HEIGHT_PX
): { width: number; height: number } {
  const safeW = naturalWidth > 0 ? naturalWidth : DEFAULT_IMAGE_WIDTH_PX;
  const safeH = naturalHeight > 0 ? naturalHeight : DEFAULT_IMAGE_HEIGHT_PX;
  const ratio = Math.min(1, maxWidthPx / safeW, maxHeightPx / safeH);
  return {
    width: Math.max(1, Math.round(safeW * ratio)),
    height: Math.max(1, Math.round(safeH * ratio)),
  };
}

/**
 * Resolves a Markdown image source (`asset:...`, `rel:...`, relative path, or inline `data:image/...`)
 * against the client-side `assets` map. External HTTP(S) URLs are intentionally NOT fetched.
 */
export function resolveDocxAssetDataUrl(
  src: string,
  assets: Record<string, string>
): { dataUrl: string | null; displayName: string; isExternalUrl: boolean } {
  const trimmed = src.trim();
  if (!trimmed) {
    return { dataUrl: null, displayName: "", isExternalUrl: false };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return { dataUrl: null, displayName: trimmed, isExternalUrl: true };
  }

  if (/^data:image\//i.test(trimmed)) {
    return { dataUrl: trimmed, displayName: "inline-image", isExternalUrl: false };
  }

  if (trimmed.startsWith("asset:") || trimmed.startsWith("rel:")) {
    const direct = assets[trimmed];
    return {
      dataUrl: typeof direct === "string" && direct.trim() ? direct : null,
      displayName: getAssetDisplayName(trimmed),
      isExternalUrl: false,
    };
  }

  const normalizedRel = normalizeRelativeAssetPath(trimmed);
  if (normalizedRel) {
    const relKey = `rel:${normalizedRel}`;
    if (typeof assets[relKey] === "string" && assets[relKey].trim()) {
      return {
        dataUrl: assets[relKey],
        displayName: getAssetDisplayName(relKey),
        isExternalUrl: false,
      };
    }
    const assetKey = `asset:${normalizedRel}`;
    if (typeof assets[assetKey] === "string" && assets[assetKey].trim()) {
      return {
        dataUrl: assets[assetKey],
        displayName: getAssetDisplayName(assetKey),
        isExternalUrl: false,
      };
    }
    const basename = normalizedRel.split("/").pop() ?? normalizedRel;
    const baseAssetKey = `asset:${basename}`;
    if (typeof assets[baseAssetKey] === "string" && assets[baseAssetKey].trim()) {
      return {
        dataUrl: assets[baseAssetKey],
        displayName: getAssetDisplayName(baseAssetKey),
        isExternalUrl: false,
      };
    }
    return {
      dataUrl: null,
      displayName: normalizedRel,
      isExternalUrl: false,
    };
  }

  return { dataUrl: null, displayName: trimmed, isExternalUrl: false };
}

export function decodeDocxRasterDataUrl(
  dataUrl: string
): DecodedDocxImage | null {
  const trimmed = dataUrl.trim();
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx === -1) return null;

  const header = trimmed.slice(0, commaIdx).trim();
  const payload = trimmed.slice(commaIdx + 1);
  const headerMatch = header.match(DATA_URL_HEADER_REGEX);
  if (!headerMatch) return null;

  const subtype = headerMatch[1].toLowerCase();
  const params = headerMatch[2] ?? "";
  const isBase64 = params
    .split(";")
    .some((part) => part.trim().toLowerCase() === "base64");
  if (!isBase64) return null;

  let rasterType: SupportedDocxRasterType;
  if (subtype === "png") rasterType = "png";
  else if (subtype === "jpeg" || subtype === "jpg") rasterType = "jpg";
  else if (subtype === "gif") rasterType = "gif";
  else rasterType = "bmp";

  const bytes = decodeBase64ToBytes(payload);
  if (!bytes || bytes.length === 0) return null;

  const dims = probeRasterDimensions(rasterType, bytes);
  if (!dims) return null;

  return {
    type: rasterType,
    data: bytes,
    widthPx: dims.width,
    heightPx: dims.height,
  };
}

/**
 * Builds an inline ImageRun when the asset is a supported raster data URL.
 */
export function buildDocxImageRun(
  decoded: DecodedDocxImage,
  maxWidthPx: number,
  altText?: string
): ImageRun {
  const scaled = scaleImageDimensions(decoded.widthPx, decoded.heightPx, maxWidthPx);
  const description = altText?.trim() || "Image";
  return new ImageRun({
    type: decoded.type,
    data: decoded.data,
    transformation: {
      width: scaled.width,
      height: scaled.height,
    },
    altText: {
      name: description,
      title: description,
      description,
    },
  });
}

/**
 * Builds a framed placeholder block displaying the missing/unsupported asset filename
 * (aligned with #25 unresolved image placeholder styling).
 */
export function buildUnresolvedImagePlaceholder(
  displayName: string,
  altText: string | undefined,
  theme: ResolvedDocxTheme
): Table {
  const label = displayName || altText?.trim() || "image";
  const subtitle =
    altText && altText.trim() && altText.trim() !== label
      ? `${label} (${altText.trim()})`
      : label;

  const borderStyle = {
    style: BorderStyle.DASHED,
    size: 8,
    color: theme.colors.border,
  };

  return new Table({
    width: {
      size: 100,
      type: WidthType.PERCENTAGE,
    },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            shading: {
              type: ShadingType.CLEAR,
              color: "auto",
              fill: theme.colors.bgSubtle,
            },
            borders: {
              top: borderStyle,
              bottom: borderStyle,
              left: borderStyle,
              right: borderStyle,
            },
            margins: {
              top: 240,
              bottom: 240,
              left: 240,
              right: 240,
            },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    text: `[Image: ${subtitle}]`,
                    font: theme.fonts.mono,
                    size: Math.max(16, theme.bodySizeHalfPt - 2),
                    color: theme.colors.muted,
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

const CONVERTIBLE_DATA_URL_HEADER_REGEX = /^data:image\/(svg\+xml|webp)(;[^,]*)?$/i;
const SVG_DATA_URL_PREFIX_REGEX = /^data:image\/svg\+xml(?:;[^,]*)?,/i;
const PNG_BASE64_DATA_URL_REGEX = /^data:image\/png;base64,\S/i;

const MAX_RASTERIZE_SCALE = 2;
const MAX_RASTERIZE_DIMENSION_PX = 4096;
const MAX_RASTERIZE_PIXELS = 4096 * 4096;

const SVG_LENGTH_UNIT_FACTORS: Record<string, number> = {
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
};

/**
 * Returns true when `dataUrl` is a client-side `data:image/svg+xml` or `data:image/webp`
 * data URL that should be rasterized to PNG before embedding into a `.docx` file.
 */
export function isConvertibleDocxImageDataUrl(dataUrl: string): boolean {
  if (typeof dataUrl !== "string") return false;
  const trimmed = dataUrl.trim();
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx === -1) return false;
  return CONVERTIBLE_DATA_URL_HEADER_REGEX.test(trimmed.slice(0, commaIdx).trim());
}

function decodeSvgDataUrlText(dataUrl: string): string | null {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx).trim();
  const payload = dataUrl.slice(commaIdx + 1);
  if (!payload) return null;

  const isBase64 = header
    .split(";")
    .slice(1)
    .some((part) => part.trim().toLowerCase() === "base64");

  if (isBase64) {
    const bytes = decodeBase64ToBytes(payload);
    if (!bytes || bytes.length === 0) return null;
    try {
      if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes);
      if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("utf8");
      return Array.from(bytes, (b) => String.fromCharCode(b)).join("");
    } catch {
      return null;
    }
  }

  try {
    return decodeURIComponent(payload);
  } catch {
    return payload;
  }
}

function parseSvgLengthPx(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = raw.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*(px|pt|pc|in|cm|mm)?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const px = value * (SVG_LENGTH_UNIT_FACTORS[(match[2] ?? "px").toLowerCase()] ?? 1);
  return Number.isFinite(px) && px > 0 ? px : null;
}

function parseSvgDimensionsFromDataUrl(
  dataUrl: string
): { width: number; height: number } | null {
  const svgText = decodeSvgDataUrlText(dataUrl);
  const svgTagMatch = svgText?.match(/<svg\b([^>]*)>/i);
  if (!svgTagMatch) return null;
  const attrs = svgTagMatch[1];

  const widthMatch = attrs.match(/(?:^|\s)width\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const heightMatch = attrs.match(/(?:^|\s)height\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const viewBoxMatch = attrs.match(/(?:^|\s)viewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i);

  const widthPx = parseSvgLengthPx(widthMatch?.[1] ?? widthMatch?.[2]);
  const heightPx = parseSvgLengthPx(heightMatch?.[1] ?? heightMatch?.[2]);

  let viewBox: { width: number; height: number } | null = null;
  const rawViewBox = viewBoxMatch?.[1] ?? viewBoxMatch?.[2];
  if (rawViewBox) {
    const parts = rawViewBox.trim().split(/[\s,]+/);
    if (parts.length === 4) {
      const vbW = Number(parts[2]);
      const vbH = Number(parts[3]);
      if (Number.isFinite(vbW) && Number.isFinite(vbH) && vbW > 0 && vbH > 0) {
        viewBox = { width: vbW, height: vbH };
      }
    }
  }

  if (widthPx !== null && heightPx !== null) return { width: widthPx, height: heightPx };
  if (widthPx !== null && viewBox) return { width: widthPx, height: widthPx * (viewBox.height / viewBox.width) };
  if (heightPx !== null && viewBox) return { width: heightPx * (viewBox.width / viewBox.height), height: heightPx };
  if (viewBox) return viewBox;
  if (widthPx !== null || heightPx !== null) {
    return { width: widthPx ?? DEFAULT_IMAGE_WIDTH_PX, height: heightPx ?? DEFAULT_IMAGE_HEIGHT_PX };
  }
  return null;
}

function computeRasterizedCanvasSize(
  naturalWidth: number,
  naturalHeight: number
): { width: number; height: number } {
  const safeW = Number.isFinite(naturalWidth) && naturalWidth > 0 ? naturalWidth : DEFAULT_IMAGE_WIDTH_PX;
  const safeH = Number.isFinite(naturalHeight) && naturalHeight > 0 ? naturalHeight : DEFAULT_IMAGE_HEIGHT_PX;
  const maxScaleByDim = Math.min(MAX_RASTERIZE_DIMENSION_PX / safeW, MAX_RASTERIZE_DIMENSION_PX / safeH);
  const maxScaleByArea = Math.sqrt(MAX_RASTERIZE_PIXELS / (safeW * safeH));
  const scale = Math.min(MAX_RASTERIZE_SCALE, maxScaleByDim, maxScaleByArea);
  return {
    width: Math.max(1, Math.min(MAX_RASTERIZE_DIMENSION_PX, Math.floor(safeW * scale))),
    height: Math.max(1, Math.min(MAX_RASTERIZE_DIMENSION_PX, Math.floor(safeH * scale))),
  };
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      let settled = false;
      const finish = (result: HTMLImageElement | null) => {
        if (settled) return;
        settled = true;
        img.onload = null;
        img.onerror = null;
        resolve(result);
      };
      img.onload = () => finish(img);
      img.onerror = () => finish(null);
      img.src = src;
    } catch {
      resolve(null);
    }
  });
}

/**
 * Rasterizes a `data:image/svg+xml` or `data:image/webp` data URL into a high-resolution
 * PNG data URL (`data:image/png;base64,...`) using an offscreen browser `<canvas>`.
 * Returns `null` safely when unsupported, in non-DOM environments, or on decode/taint error.
 */
export async function rasterizeAssetToPngDataUrl(
  dataUrl: string,
  customRasterizer?: (dataUrl: string) => Promise<string | null>
): Promise<string | null> {
  if (typeof dataUrl !== "string") return null;
  const trimmed = dataUrl.trim();
  if (!isConvertibleDocxImageDataUrl(trimmed)) return null;

  if (customRasterizer) {
    try {
      const result = await customRasterizer(trimmed);
      if (typeof result !== "string") return null;
      const normalized = result.trim();
      return PNG_BASE64_DATA_URL_REGEX.test(normalized) ? normalized : null;
    } catch {
      return null;
    }
  }

  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function" ||
    typeof Image === "undefined"
  ) {
    return null;
  }

  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    canvas = document.createElement("canvas");
    if (!canvas || typeof canvas.getContext !== "function") return null;
    ctx = canvas.getContext("2d");
    if (!ctx) return null;
  } catch {
    return null;
  }

  const img = await loadImageElement(trimmed);
  if (!img) return null;

  const baseDims = SVG_DATA_URL_PREFIX_REGEX.test(trimmed)
    ? (parseSvgDimensionsFromDataUrl(trimmed) ?? {
        width: DEFAULT_IMAGE_WIDTH_PX,
        height: DEFAULT_IMAGE_HEIGHT_PX,
      })
    : {
        width: img.naturalWidth || img.width || DEFAULT_IMAGE_WIDTH_PX,
        height: img.naturalHeight || img.height || DEFAULT_IMAGE_HEIGHT_PX,
      };

  const target = computeRasterizedCanvasSize(baseDims.width, baseDims.height);

  try {
    canvas.width = target.width;
    canvas.height = target.height;
    ctx.drawImage(img, 0, 0, target.width, target.height);
    const pngDataUrl = canvas.toDataURL("image/png");
    return typeof pngDataUrl === "string" && PNG_BASE64_DATA_URL_REGEX.test(pngDataUrl)
      ? pngDataUrl
      : null;
  } catch {
    return null;
  }
}
