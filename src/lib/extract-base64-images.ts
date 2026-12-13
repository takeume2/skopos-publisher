import { formatMessage, getDictionary, type Locale } from "./i18n";
import { processUploadedImageFile } from "./image-processing";

export interface EmbeddedBase64ImageMatch { alt: string; dataUri: string; urlStart: number; urlEnd: number; }
export interface Base64AssetReplacement { from: number; to: number; insert: string; }
export interface ExtractBase64ImagesResult {
  nextMarkdown: string;
  replacements: Base64AssetReplacement[];
  newAssets: Record<string, string>;
  replacedCount: number;
  registeredAssetCount: number;
  deduplicatedCount: number;
  errors: string[];
}
export interface ExtractBase64ImagesOptions { existingAssets?: Record<string, string>; locale?: Locale; processImage?: typeof processUploadedImageFile; }

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif",
  "image/webp": "webp", "image/svg+xml": "svg", "image/bmp": "bmp", "image/avif": "avif",
  "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico",
};
const DATA_IMAGE_BASE64_REGEX =
  /^data:(image\/[a-zA-Z0-9.+-]+)(?:;[a-zA-Z0-9._-]+=[a-zA-Z0-9._-]+)*;base64,([A-Za-z0-9+/=_\-\s]+)$/i;
const IMG_STICKY_REGEX =
  /!\[((?:\\.|[^\]\\])*)\]\([ \t]*(?:<(data:image\/[^>\s\r\n]+)>|(data:image\/[^\s)]+))(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))?[ \t]*\)/iy;
const RESERVED_SHARED_STEM_REGEX = /^(?:logo_1|cover_bg_1|back_?cover_bg_1|shared_)/i;
const IMAGE_EXT_SUFFIX_REGEX = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

export function findEmbeddedBase64Images(markdown: string): EmbeddedBase64ImageMatch[] {
  if (!markdown || !/data:image\//i.test(markdown)) return [];
  const matches: EmbeddedBase64ImageMatch[] = [];
  const len = markdown.length;
  const fm = markdown.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/);
  let i = fm ? fm[0].length : 0;

  while (i < len) {
    if (i === 0 || markdown[i - 1] === "\n") {
      const nl = markdown.indexOf("\n", i);
      const fence = markdown.slice(i, nl === -1 ? len : nl).replace(/\r$/, "").match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
      if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
        const [fChar, fLen] = [fence[1][0], fence[1].length];
        i = nl === -1 ? len : nl + 1;
        while (i < len) {
          const cNl = markdown.indexOf("\n", i);
          const close = markdown.slice(i, cNl === -1 ? len : cNl).replace(/\r$/, "").match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
          i = cNl === -1 ? len : cNl + 1;
          if (close && close[1][0] === fChar && close[1].length >= fLen) break;
        }
        continue;
      }
    }
    const ch = markdown[i];
    if (ch === "\\" && i + 1 < len) { i += 2; continue; }
    if (ch === "`") {
      let ticks = 0;
      while (markdown[i + ticks] === "`") ticks++;
      const closeRe = new RegExp(`(?<!\`)${"`".repeat(ticks)}(?!\`)`, "g");
      closeRe.lastIndex = i + ticks;
      const close = closeRe.exec(markdown);
      i = close ? close.index + ticks : i + ticks;
      continue;
    }
    if (ch === "!" && markdown[i + 1] === "[") {
      IMG_STICKY_REGEX.lastIndex = i;
      const m = IMG_STICKY_REGEX.exec(markdown);
      const dataUri = m?.[2] ?? m?.[3];
      if (m && dataUri && /;base64,/i.test(dataUri)) {
        const urlStart = markdown.indexOf(dataUri, i + m[1].length + 4);
        matches.push({ alt: m[1].replace(/\\([\]\\])/g, "$1"), dataUri, urlStart, urlEnd: urlStart + dataUri.length });
        i = IMG_STICKY_REGEX.lastIndex;
        continue;
      }
      i += 2;
      continue;
    }
    i++;
  }
  return matches;
}

export function decodeBase64ImageDataUri(dataUri: string): { mimeType: string; ext: string; bytes: Uint8Array<ArrayBuffer> } | null {
  const match = dataUri.trim().match(DATA_IMAGE_BASE64_REGEX);
  const mimeType = match?.[1].toLowerCase();
  const ext = mimeType ? MIME_TO_EXT[mimeType] : undefined;
  if (!match || !mimeType || !ext) return null;
  const normalized = match[2].replace(/\s+/g, "").replaceAll("-", "+").replaceAll("_", "/");
  if (!normalized || normalized.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null;
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
  try {
    const bytes = typeof atob === "function"
      ? (() => { const bin = atob(padded); const b = new Uint8Array(new ArrayBuffer(bin.length)); for (let k = 0; k < bin.length; k++) b[k] = bin.charCodeAt(k); return b; })()
      : (() => { const buf = Buffer.from(padded, "base64"); const b = new Uint8Array(new ArrayBuffer(buf.length)); b.set(buf); return b; })();
    return { mimeType, ext, bytes };
  } catch { return null; }
}

async function computeContentHash(mimeType: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    try {
      const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
      return `${mimeType}:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    } catch { /* fallback below */ }
  }
  let h1 = 0x811c9dc5, h2 = 0x811c9dc5 ^ bytes.byteLength;
  for (let k = 0; k < bytes.byteLength; k++) {
    h1 = Math.imul(h1 ^ bytes[k], 0x01000193);
    h2 = Math.imul(h2 ^ (bytes[k] + (k & 0xff)), 0x01000193);
  }
  return `${mimeType}:${bytes.byteLength}:${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function buildUniqueAssetKey(alt: string, ext: string, usedKeys: Set<string>, seqRef: { value: number }): string {
  const stem = alt.trim().replace(IMAGE_EXT_SUFFIX_REGEX, "").replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 40).replace(/[-_]+$/, "");
  let key: string;
  if (stem) {
    const safe = RESERVED_SHARED_STEM_REGEX.test(stem) ? `img_${stem}` : stem;
    key = `asset:${safe}.${ext}`;
    for (let n = 2; usedKeys.has(key); n++) key = `asset:${safe}_${n}.${ext}`;
  } else {
    do { key = `asset:image_${++seqRef.value}.${ext}`; } while (usedKeys.has(key));
  }
  usedKeys.add(key);
  return key;
}

export async function extractBase64Images(
  markdown: string,
  options: ExtractBase64ImagesOptions = {}
): Promise<ExtractBase64ImagesResult> {
  const matches = findEmbeddedBase64Images(markdown);
  if (matches.length === 0) {
    return { nextMarkdown: markdown, replacements: [], newAssets: {}, replacedCount: 0, registeredAssetCount: 0, deduplicatedCount: 0, errors: [] };
  }
  const locale = options.locale ?? "ja";
  const processImage = options.processImage ?? processUploadedImageFile;
  const errDict = getDictionary(locale).imageError;
  const usedKeys = new Set<string>(Object.keys(options.existingAssets ?? {}));
  const hashToKey = new Map<string, string>();
  const seqRef = { value: 0 };
  const newAssets: Record<string, string> = {};
  const replacements: Base64AssetReplacement[] = [];
  const errors: string[] = [];
  let deduplicatedCount = 0;

  for (const item of matches) {
    const decoded = decodeBase64ImageDataUri(item.dataUri);
    if (!decoded) { errors.push(formatMessage(errDict.readFailed, { name: item.alt.trim() || "base64" })); continue; }
    const hashKey = await computeContentHash(decoded.mimeType, decoded.bytes);
    const existing = hashToKey.get(hashKey);
    if (existing) {
      deduplicatedCount += 1;
      replacements.push({ from: item.urlStart, to: item.urlEnd, insert: existing });
      continue;
    }
    const assetKey = buildUniqueAssetKey(item.alt, decoded.ext, usedKeys, seqRef);
    const fileName = assetKey.slice(6);
    try {
      const processed = await processImage(new File([decoded.bytes], fileName, { type: decoded.mimeType }), "inline", { locale });
      newAssets[assetKey] = processed.dataUrl;
      hashToKey.set(hashKey, assetKey);
      replacements.push({ from: item.urlStart, to: item.urlEnd, insert: assetKey });
    } catch (err) {
      usedKeys.delete(assetKey);
      errors.push(err instanceof Error ? err.message : formatMessage(errDict.readFailed, { name: fileName }));
    }
  }

  let nextMarkdown = markdown;
  if (replacements.length > 0) {
    const parts: string[] = [];
    let cursor = 0;
    for (const r of replacements) { parts.push(markdown.slice(cursor, r.from), r.insert); cursor = r.to; }
    parts.push(markdown.slice(cursor));
    nextMarkdown = parts.join("");
  }
  return { nextMarkdown, replacements, newAssets, replacedCount: replacements.length, registeredAssetCount: Object.keys(newAssets).length, deduplicatedCount, errors };
}
