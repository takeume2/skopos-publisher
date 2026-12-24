import { createZipBytes, type ZipWriteEntry } from "./zip-bundle";

export interface BuildMarkdownZipPackageOptions { basename: string; mtime?: Date; }
export interface MarkdownZipImageRecord { assetKey: string; zipPath: string; mimeType: string; byteLength: number; }
export interface MarkdownZipPackageResult {
  markdownPath: string; markdown: string; images: MarkdownZipImageRecord[]; entries: ZipWriteEntry[]; zipBytes: Uint8Array;
}

const FRONTMATTER_RE = /^(\uFEFF)?(---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/;
const FRONTMATTER_IMAGE_LINE_RE = /^(logo|cover_image|back_cover_image)([ \t]*:[ \t]*)(.*)$/;
const EXTERNAL_SCHEME_RE = /^(?:https?:\/\/|\/\/|data:|blob:|mailto:|tel:|javascript:|#)/i;
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const UNSAFE_CHARS_RE = /[/\\:?#%&=+@!$'"`()[\]{}<>*|;,~^\s]+/g;
const REF_DEF_LINE_RE = /^([ ]{0,3}\[[^\]\r\n]+\]:[ \t]*)(<[^>\r\n]+>|[^\s\r\n]+)/;
const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp",
  "image/svg+xml": "svg", "image/bmp": "bmp", "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico", "image/avif": "avif",
};
const KNOWN_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "tif", "tiff"]);
const textEncoder = new TextEncoder();

const hasAsset = (assets: Readonly<Record<string, string>>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(assets, key) && typeof assets[key] === "string";
const safeDecodeUri = (value: string): string => { try { return decodeURIComponent(value); } catch { return value; } };
const normalizeRel = (ref: string): string => ref.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");

function resolveAssetKey(rawRef: string, assets: Readonly<Record<string, string>>): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed || EXTERNAL_SCHEME_RE.test(trimmed)) return null;
  if (hasAsset(assets, trimmed)) return trimmed;
  if (trimmed.startsWith("rel:")) {
    const inner = normalizeRel(trimmed.slice(4));
    for (const c of [`rel:${inner}`, `rel:${safeDecodeUri(inner)}`]) if (hasAsset(assets, c)) return c;
    return null;
  }
  if (trimmed.startsWith("asset:")) { const decoded = safeDecodeUri(trimmed); return decoded !== trimmed && hasAsset(assets, decoded) ? decoded : null; }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  const noQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  for (const v of new Set([trimmed, normalizeRel(trimmed), safeDecodeUri(trimmed), safeDecodeUri(normalizeRel(trimmed)), noQuery, normalizeRel(noQuery), safeDecodeUri(normalizeRel(noQuery))])) {
    if (v && hasAsset(assets, `rel:${v}`)) return `rel:${v}`;
    if (v && hasAsset(assets, v)) return v;
  }
  return null;
}

function decodeDataUrl(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const commaIdx = dataUrl.startsWith("data:") ? dataUrl.indexOf(",") : -1;
  if (commaIdx < 5) return null;
  const parts = dataUrl.slice(5, commaIdx).split(";").map((p) => p.trim()).filter(Boolean);
  const isBase64 = parts.some((p) => p.toLowerCase() === "base64");
  const mimeType = (parts.find((p) => !p.includes("=") && p.toLowerCase() !== "base64") || "application/octet-stream").toLowerCase();
  const payload = dataUrl.slice(commaIdx + 1);
  try {
    if (!isBase64) return { mimeType, bytes: textEncoder.encode(decodeURIComponent(payload)) };
    const cleaned = payload.replace(/\s+/g, "");
    if (typeof atob === "function") return { mimeType, bytes: Uint8Array.from(atob(cleaned), (c) => c.charCodeAt(0)) };
    return typeof Buffer !== "undefined" ? { mimeType, bytes: new Uint8Array(Buffer.from(cleaned, "base64")) } : null;
  } catch { return null; }
}

function sanitizeRootMarkdownPath(basename: string): string {
  const last = basename.replace(CONTROL_CHARS_RE, "").replace(/\\/g, "/")
    .split("/").filter((s) => s && s !== "." && s !== "..").pop() ?? "";
  const safe = last.replace(/\.md$/i, "").replace(/[:*?"<>|]+/g, "_")
    .replace(/\.{2,}/g, ".").replace(/_{2,}/g, "_").replace(/^[._\s]+|[._\s]+$/g, "")
    .slice(0, 120).replace(/[._\s]+$/, "");
  const firstPart = safe.split(".", 1)[0] ?? "";
  return `${!safe || WINDOWS_RESERVED_RE.test(firstPart) ? "document" : safe}.md`;
}

function sanitizeImageBaseParts(assetKey: string, mimeType: string): { stem: string; ext: string } {
  const last = safeDecodeUri(assetKey.replace(/^(?:asset|rel):/, "")).replace(CONTROL_CHARS_RE, "")
    .replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  const dotIdx = last.lastIndexOf(".");
  const candidateExt = dotIdx > 0 && dotIdx < last.length - 1 ? last.slice(dotIdx + 1).toLowerCase() : "";
  const hasKnownExt = KNOWN_IMAGE_EXTS.has(candidateExt);
  const rawStem = hasKnownExt ? last.slice(0, dotIdx) : last;
  const ext = hasKnownExt ? candidateExt : (MIME_TO_EXT[mimeType] ?? "");
  let stem = rawStem.replace(UNSAFE_CHARS_RE, "_").replace(/\.{2,}/g, ".").replace(/_{2,}/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "").slice(0, 100).replace(/[._-]+$/, "") || "image";
  if (WINDOWS_RESERVED_RE.test(stem.split(".", 1)[0] ?? "")) stem = stem.includes(".") ? stem.replace(".", "_.") : `${stem}_`;
  return { stem, ext };
}

function rewriteFrontmatterLine(line: string, resolveRef: (rawRef: string) => string | null): string {
  const match = FRONTMATTER_IMAGE_LINE_RE.exec(line);
  if (!match || !match[3].trim()) return line;
  const [, key, sep, rawValue] = match;
  const dq = /^"((?:[^"\\]|\\.)*)"([ \t]*(?:#.*)?)$/.exec(rawValue);
  if (dq) { const next = resolveRef(dq[1].replace(/\\(["\\])/g, "$1")); return next ? `${key}${sep}"${next}"${dq[2]}` : line; }
  const sq = /^'((?:[^']|'')*)'([ \t]*(?:#.*)?)$/.exec(rawValue);
  if (sq) { const next = resolveRef(sq[1].replace(/''/g, "'")); return next ? `${key}${sep}'${next}'${sq[2]}` : line; }
  const uq = /^([^\r\n]*?)([ \t]+#.*|[ \t]*)$/.exec(rawValue);
  const next = uq ? resolveRef(uq[1].trim()) : null;
  return uq && next ? `${key}${sep}${next}${uq[2]}` : line;
}

function rewriteImgTagSrc(tag: string, resolveRef: (rawRef: string) => string | null): string {
  const limit = tag.length - 1;
  for (let p = 4; p < limit;) {
    while (p < limit && /\s/.test(tag[p])) p++;
    if (p >= limit || tag[p] === "/") { p++; continue; }
    const nameStart = p;
    while (p < limit && !/[\s=/>]/.test(tag[p])) p++;
    const name = tag.slice(nameStart, p).toLowerCase();
    if (!name) { p++; continue; }
    while (p < limit && /\s/.test(tag[p])) p++;
    if (tag[p] !== "=") continue;
    for (p++; p < limit && /\s/.test(tag[p]); p++);
    if (p >= limit) break;
    let valStart = p, valEnd = p;
    if (tag[p] === '"' || tag[p] === "'") {
      valStart = p + 1; valEnd = tag.indexOf(tag[p], valStart);
      if (valEnd < 0 || valEnd >= limit) break;
      p = valEnd + 1;
    } else { while (p < limit && !/[\s>]/.test(tag[p])) p++; valEnd = p; }
    if (name === "src") { const next = resolveRef(tag.slice(valStart, valEnd)); return next ? tag.slice(0, valStart) + next + tag.slice(valEnd) : tag; }
  }
  return tag;
}

function findInlineCodeEnd(text: string, start: number): number {
  let tickEnd = start;
  while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
  for (let pos = tickEnd, tickLen = tickEnd - start; pos < text.length && !(text[pos] === "\n" && text[pos + 1] === "\n");) {
    if (text[pos] !== "`") { pos++; continue; }
    let runEnd = pos;
    while (runEnd < text.length && text[runEnd] === "`") runEnd++;
    if (runEnd - pos === tickLen) return runEnd;
    pos = runEnd;
  }
  return tickEnd;
}

function rewriteNonFencedChunk(text: string, resolveRef: (rawRef: string) => string | null): string {
  let out = "";
  for (let i = 0; i < text.length;) {
    if (i === 0 || text[i - 1] === "\n") {
      const refMatch = REF_DEF_LINE_RE.exec(text.slice(i));
      const next = refMatch ? resolveRef(refMatch[2].startsWith("<") ? refMatch[2].slice(1, -1) : refMatch[2]) : null;
      if (refMatch && next) { out += `${refMatch[1]}${next}`; i += refMatch[0].length; continue; }
    }
    if (text[i] === "`") { const end = findInlineCodeEnd(text, i); out += text.slice(i, end); i = end; continue; }
    if (text[i] === "!" && text[i + 1] === "[") {
      let altEnd = i + 2, depth = 0;
      while (altEnd < text.length && !(text[altEnd] === "\n" && text[altEnd + 1] === "\n")) {
        if (text[altEnd] === "\\" && altEnd + 1 < text.length) { altEnd += 2; continue; }
        if (text[altEnd] === "[") depth++;
        else if (text[altEnd] === "]") { if (depth === 0) break; depth--; }
        altEnd++;
      }
      if (text[altEnd] === "]" && text[altEnd + 1] === "(") {
        let p = altEnd + 2;
        while (text[p] === " " || text[p] === "\t") p++;
        const destStart = p;
        let destEnd = p, rawTarget = "";
        if (text[p] === "<") {
          const gt = text.indexOf(">", p + 1);
          if (gt > p && !/[\r\n<]/.test(text.slice(p + 1, gt))) { rawTarget = text.slice(p + 1, gt); destEnd = gt + 1; }
        } else {
          for (let paren = 0; destEnd < text.length && !/[\s\r\n]/.test(text[destEnd]); destEnd++) {
            if (text[destEnd] === "(") paren++;
            else if (text[destEnd] === ")") { if (paren === 0) break; paren--; }
          }
          rawTarget = text.slice(destStart, destEnd);
        }
        let closeIdx = destEnd, quote: string | null = null;
        while (closeIdx < text.length && text[closeIdx] !== "\n") {
          const ch = text[closeIdx];
          if (quote) { if (ch === "\\" && closeIdx + 1 < text.length) { closeIdx += 2; continue; } if (ch === quote) quote = null; }
          else if (ch === '"' || ch === "'") quote = ch;
          else if (ch === ")") break;
          closeIdx++;
        }
        if (rawTarget && text[closeIdx] === ")") {
          const next = resolveRef(rawTarget);
          out += next ? text.slice(i, destStart) + next + text.slice(destEnd, closeIdx + 1) : text.slice(i, closeIdx + 1);
          i = closeIdx + 1; continue;
        }
      }
    }
    if (text[i] === "<" && /^<img(?=\s|\/|>)/i.test(text.slice(i, i + 5))) {
      let end = i + 4, quote: string | null = null;
      while (end < text.length && !(text[end] === "\n" && text[end + 1] === "\n")) {
        const ch = text[end++];
        if (quote) { if (ch === quote) quote = null; } else if (ch === '"' || ch === "'") quote = ch; else if (ch === ">") break;
      }
      if (text[end - 1] === ">") { out += rewriteImgTagSrc(text.slice(i, end), resolveRef); i = end; continue; }
    }
    out += text[i++];
  }
  return out;
}

function rewriteMarkdownBody(body: string, resolveRef: (rawRef: string) => string | null): string {
  let result = "", plainBuf = "", fence: { char: string; len: number } | null = null;
  for (const line of body.match(/[^\n]*\n|[^\n]+/g) ?? []) {
    const stripped = line.replace(/\r?\n$/, "");
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(stripped);
      if (open && (open[1][0] === "~" || !open[2].includes("`"))) {
        if (plainBuf) { result += rewriteNonFencedChunk(plainBuf, resolveRef); plainBuf = ""; }
        fence = { char: open[1][0], len: open[1].length }; result += line;
      } else plainBuf += line;
    } else {
      result += line;
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(stripped);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) fence = null;
    }
  }
  return plainBuf ? result + rewriteNonFencedChunk(plainBuf, resolveRef) : result;
}

export function buildMarkdownZipPackage(markdown: string, assets: Readonly<Record<string, string>>, options: BuildMarkdownZipPackageOptions): MarkdownZipPackageResult {
  const markdownPath = sanitizeRootMarkdownPath(options.basename);
  const assignedPaths = new Map<string, string>(), usedNamesLower = new Set<string>();
  const images: MarkdownZipImageRecord[] = [], imageEntries: ZipWriteEntry[] = [];
  const mtimeOpt = options.mtime ? { mtime: options.mtime } : {};

  const registerRef = (rawRef: string): string | null => {
    const assetKey = resolveAssetKey(rawRef, assets);
    if (!assetKey) return null;
    const existing = assignedPaths.get(assetKey);
    if (existing) return existing;
    const decoded = decodeDataUrl(assets[assetKey]);
    if (!decoded) return null;
    const { stem, ext } = sanitizeImageBaseParts(assetKey, decoded.mimeType);
    const suffixExt = ext ? `.${ext}` : "";
    let filename = `${stem}${suffixExt}`;
    for (let counter = 2; usedNamesLower.has(filename.toLowerCase()); counter++) filename = `${stem}_${counter}${suffixExt}`;
    usedNamesLower.add(filename.toLowerCase());
    const zipPath = `images/${filename}`;
    assignedPaths.set(assetKey, zipPath);
    images.push({ assetKey, zipPath, mimeType: decoded.mimeType, byteLength: decoded.bytes.byteLength });
    imageEntries.push({ path: zipPath, data: decoded.bytes, ...mtimeOpt });
    return zipPath;
  };

  let rewrittenFrontmatter = "", body = markdown;
  const fmMatch = FRONTMATTER_RE.exec(markdown);
  if (fmMatch && /^[A-Za-z0-9_-]+[ \t]*:/m.test(fmMatch[3])) {
    const [, bom = "", openDelim, fmBody, closeDelim] = fmMatch;
    const fmLines = fmBody.split(/(\r?\n)/);
    for (let idx = 0; idx < fmLines.length; idx += 2) fmLines[idx] = rewriteFrontmatterLine(fmLines[idx], registerRef);
    rewrittenFrontmatter = `${bom}${openDelim}${fmLines.join("")}${closeDelim}`;
    body = markdown.slice(fmMatch[0].length);
  }

  const rewrittenMarkdown = `${rewrittenFrontmatter}${rewriteMarkdownBody(body, registerRef)}`;
  const entries: ZipWriteEntry[] = [{ path: markdownPath, data: textEncoder.encode(rewrittenMarkdown), ...mtimeOpt }, ...imageEntries];
  return { markdownPath, markdown: rewrittenMarkdown, images, entries, zipBytes: createZipBytes(entries) };
}

export function createMarkdownZipBlob(markdown: string, assets: Readonly<Record<string, string>>, options: BuildMarkdownZipPackageOptions): { blob: Blob; result: MarkdownZipPackageResult } {
  const result = buildMarkdownZipPackage(markdown, assets, options);
  return { blob: new Blob([result.zipBytes.buffer as ArrayBuffer], { type: "application/zip" }), result };
}
