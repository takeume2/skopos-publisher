"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { delMany, get, getMany, keys, set, setMany } from "idb-keyval";
import { parseMarkdownDocument } from "@/lib/frontmatter";
import {
  detectBrowserLocale,
  getDictionary,
  isLocale,
  type Locale,
} from "@/lib/i18n";
import { resolveAssetSrc } from "@/lib/markdown";
import { getSampleMarkdown } from "@/lib/sample-markdown";
import { getDefaultLineHeight } from "@/types/document";

const KEY_PREFIX_DOC = "mdpub:doc:";
const KEY_PREFIX_DOC_ASSET = "mdpub:doc_asset:";
const KEY_PREFIX_SHARED_ASSET = "mdpub:shared_asset:";
const KEY_ACTIVE_DOC_ID = "mdpub:active_doc_id:v1";
const KEY_MIGRATED_V2 = "mdpub:migrated_v2:v1";
const KEY_PREFS = "mdpub:prefs:v1";
const KEY_SHARED_META = "mdpub:shared_meta:v1";
export const PENDING_DOC_BACKUP_STORAGE_KEY = "mdpub:pending_doc_backup:v1";

const LEGACY_KEY_MARKDOWN = "mdpub:markdown:v1";
const LEGACY_KEY_ASSETS = "mdpub:assets:v1";

export const SHARED_ASSET_IDS = new Set([
  "asset:logo_1",
  "asset:cover_bg_1",
  "asset:backcover_bg_1",
  "asset:back_cover_bg_1",
]);

export type RenameAssetError = "empty" | "invalid" | "duplicate" | "unchanged" | "not-found" | "storage";
export type RenameAssetResult = { ok: true; oldAssetId: string; newAssetId: string } | { ok: false; error: RenameAssetError };
const INVALID_DOC_ASSET_NAME_RE = /[\s\u0000-\u001f\u007f()[\]<>"'`\\:*?|#&;]/;

export function validateDocAssetRename(oldAssetId: string, rawInput: string, existingAssetIds: Iterable<string>): { ok: true; newAssetId: string } | { ok: false; error: RenameAssetError } {
  const trimmed = rawInput.trim();
  if (!trimmed) return { ok: false, error: "empty" };
  const prefix = oldAssetId.startsWith("asset:") ? "asset:" : oldAssetId.startsWith("rel:") ? "rel:" : "";
  const stripped = prefix && trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
  if (!stripped) return { ok: false, error: "empty" };
  const badPath = prefix === "rel:"
    ? stripped.startsWith("/") || stripped.endsWith("/") || stripped.includes("//") || stripped.split("/").some((s) => s === "." || s === "..")
    : stripped.includes("/") || stripped === "." || stripped === "..";
  if (INVALID_DOC_ASSET_NAME_RE.test(stripped) || badPath) return { ok: false, error: "invalid" };
  const newAssetId = `${prefix}${stripped}`;
  if (isSharedAssetId(newAssetId)) return { ok: false, error: "invalid" };
  if (newAssetId === oldAssetId) return { ok: false, error: "unchanged" };
  for (const id of existingAssetIds) if (id === newAssetId) return { ok: false, error: "duplicate" };
  return { ok: true, newAssetId };
}

function mapAssetRefTarget(dest: string, oldAssetId: string, newAssetId: string): string | null {
  if (dest === oldAssetId) return newAssetId;
  if (oldAssetId.startsWith("rel:") && newAssetId.startsWith("rel:")) {
    const oldRel = oldAssetId.slice(4), newRel = newAssetId.slice(4);
    if (dest === oldRel) return newRel;
    if (dest === `./${oldRel}`) return `./${newRel}`;
  }
  return null;
}

export function replaceAssetIdReferencesInMarkdown(markdown: string, oldAssetId: string, newAssetId: string): string {
  if (!markdown || !oldAssetId || !newAssetId || oldAssetId === newAssetId) return markdown;
  let frontmatterPart = "", bodyPart = markdown;
  const fmMatch = /^(---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(markdown);
  if (fmMatch && /^[A-Za-z0-9_-]+[ \t]*:/m.test(fmMatch[2])) {
    const updatedFm = fmMatch[2].replace(
      /^([ \t]*(?:logo|cover_image|back_cover_image)[ \t]*:[ \t]*)(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^#\r\n]+?))([ \t]*(?:#[^\r\n]*)?)(?=\r?$)/gm,
      (m, p: string, dq?: string, sq?: string, raw?: string, s?: string) => {
        const mapped = mapAssetRefTarget(dq ?? sq ?? raw?.trim() ?? "", oldAssetId, newAssetId);
        if (mapped === null) return m;
        if (dq !== undefined) return `${p}"${mapped}"${s ?? ""}`;
        if (sq !== undefined) return `${p}'${mapped}'${s ?? ""}`;
        return `${p}${mapped}${(raw ?? "").slice((raw ?? "").trim().length)}${s ?? ""}`;
      }
    );
    frontmatterPart = `${fmMatch[1]}${updatedFm}${fmMatch[3]}`;
    bodyPart = markdown.slice(fmMatch[0].length);
  }
  const replaceDest = (m: string, p: string, angle?: string, bare?: string) => {
    const mapped = mapAssetRefTarget(angle ?? bare ?? "", oldAssetId, newAssetId);
    return mapped === null ? m : angle !== undefined ? `${p}<${mapped}>` : `${p}${mapped}`;
  };
  return frontmatterPart + bodyPart
    .replace(/(\]\([ \t]*)(?:<([^>\r\n]+)>|([^\s)\r\n]+))(?=[ \t)])/g, replaceDest)
    .replace(/^([ \t]{0,3}\[[^\]\r\n]+\]:[ \t]*)(?:<([^>\r\n]+)>|([^\s\r\n]+))(?=[ \t]*(?:\r?$|["'(]))/gm, replaceDest);
}

export function isSharedAssetId(assetId: string): boolean {
  return SHARED_ASSET_IDS.has(assetId) || assetId.startsWith("asset:shared_");
}

export type SaveStatus = "saved" | "saving" | "loading";
export type LayoutMode = "single" | "spread";

export interface UiPreferences {
  locale: Locale;
  autoUpdate: boolean;
  showMarginGuides: boolean;
  layoutMode: LayoutMode;
  isSidebarOpen: boolean;
  skipPrintHeaderFooterNotice: boolean;
}

export interface StoredDocument {
  id: string;
  title: string;
  markdown: string;
  updatedAt: number;
  assetSizes: Record<string, number>;
}

export interface PendingDocumentSave {
  docId: string;
  doc: StoredDocument;
}

function isValidAssetSizes(value: unknown): value is Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every(
    (size) => typeof size === "number" && Number.isFinite(size) && size >= 0
  );
}

export function parsePendingDocumentBackup(
  raw: string | null
): PendingDocumentSave | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const candidate = parsed as Record<string, unknown>;
    if (typeof candidate.docId !== "string" || candidate.docId.length === 0) {
      return null;
    }
    const doc = candidate.doc;
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      return null;
    }
    const docRecord = doc as Record<string, unknown>;
    if (
      docRecord.id !== candidate.docId ||
      typeof docRecord.title !== "string" ||
      typeof docRecord.markdown !== "string" ||
      typeof docRecord.updatedAt !== "number" ||
      !Number.isFinite(docRecord.updatedAt)
    ) {
      return null;
    }
    const assetSizes = isValidAssetSizes(docRecord.assetSizes)
      ? { ...docRecord.assetSizes }
      : {};
    return {
      docId: candidate.docId,
      doc: {
        id: docRecord.id,
        title: docRecord.title,
        markdown: docRecord.markdown,
        updatedAt: docRecord.updatedAt,
        assetSizes,
      },
    };
  } catch {
    return null;
  }
}

export function shouldApplyPendingDocumentBackup(
  backup: PendingDocumentSave,
  existingDoc: StoredDocument | undefined
): boolean {
  if (!existingDoc) return false;
  if (backup.doc.updatedAt < existingDoc.updatedAt) return false;
  if (
    backup.doc.updatedAt === existingDoc.updatedAt &&
    backup.doc.markdown === existingDoc.markdown &&
    backup.doc.title === existingDoc.title
  ) {
    return false;
  }
  return true;
}

function readPendingDocumentBackup(): PendingDocumentSave | null {
  if (typeof window === "undefined") return null;
  try {
    return parsePendingDocumentBackup(
      window.localStorage.getItem(PENDING_DOC_BACKUP_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

function writePendingDocumentBackup(pending: PendingDocumentSave): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(
      PENDING_DOC_BACKUP_STORAGE_KEY,
      JSON.stringify(pending)
    );
    return true;
  } catch {
    return false;
  }
}

function clearPendingDocumentBackup(filter?: {
  docId: string;
  doc?: StoredDocument;
}): void {
  if (typeof window === "undefined") return;
  try {
    if (!filter) {
      window.localStorage.removeItem(PENDING_DOC_BACKUP_STORAGE_KEY);
      return;
    }
    const existing = readPendingDocumentBackup();
    if (!existing) {
      window.localStorage.removeItem(PENDING_DOC_BACKUP_STORAGE_KEY);
      return;
    }
    if (existing.docId !== filter.docId) return;
    if (!filter.doc) {
      window.localStorage.removeItem(PENDING_DOC_BACKUP_STORAGE_KEY);
      return;
    }
    const isSuperseded =
      existing.doc.updatedAt < filter.doc.updatedAt ||
      (existing.doc.updatedAt === filter.doc.updatedAt &&
        existing.doc.markdown === filter.doc.markdown &&
        existing.doc.title === filter.doc.title);
    if (isSuperseded) {
      window.localStorage.removeItem(PENDING_DOC_BACKUP_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors (e.g. restricted storage policy)
  }
}

export interface DocumentSummary {
  id: string;
  title: string;
  updatedAt: number;
  markdownBytes: number;
  assetsBytes: number;
  totalBytes: number;
  assetCount: number;
}

export interface SharedAssetSummary {
  assetId: string;
  label: string;
  dataUrl: string;
  bytes: number;
}

export type DocumentAssetSummary = SharedAssetSummary;

const DEFAULT_PREFS: UiPreferences = {
  locale: "ja",
  autoUpdate: true,
  showMarginGuides: false,
  layoutMode: "single",
  isSidebarOpen: true,
  skipPrintHeaderFooterNotice: false,
};

function createDocId(): string {
  return `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function getByteSize(value: unknown): number {
  const str = typeof value === "string" ? value : JSON.stringify(value);
  return new Blob([str]).size;
}

function estimateDocByteSize(doc: StoredDocument): number {
  return doc.markdown.length + doc.title.length + doc.id.length + 64;
}

function extractFrontmatterHeader(markdown: string): string | null {
  if (!markdown.startsWith("---")) return null;
  let pos = 3;
  if (markdown[pos] === "\r") pos += 1;
  if (markdown[pos] !== "\n") return null;
  const start = pos + 1;
  let idx = start;
  while (idx <= markdown.length) {
    const lineEnd = markdown.indexOf("\n", idx);
    const rawEnd = lineEnd === -1 ? markdown.length : lineEnd;
    const end =
      rawEnd > idx && markdown[rawEnd - 1] === "\r" ? rawEnd - 1 : rawEnd;
    if (idx > start && end - idx === 3 && markdown.slice(idx, end) === "---") {
      return markdown.slice(start, idx);
    }
    if (lineEnd === -1) break;
    idx = lineEnd + 1;
  }
  return null;
}

function extractTitle(markdown: string, locale: Locale = "ja"): string {
  const title = parseMarkdownDocument(markdown).frontmatter.title.trim();
  return title || getDictionary(locale).common.untitledDocument;
}

export function formatLocalIsoDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildBlankMarkdown(
  title?: string,
  locale: Locale = "ja"
): string {
  const dict = getDictionary(locale);
  const resolvedTitle = title ?? dict.common.newDocument;
  const today = formatLocalIsoDate();
  const defaultLineHeight = getDefaultLineHeight(locale);
  return `---
title: "${resolvedTitle}"
subtitle: ""
author: ""
recipient: ""
date: "${today}"
lang: "${locale}"
page_size: "A4"
orientation: "portrait"
cover: true
cover_image: ""
cover_overlay: "light-fade"
back_cover: false
back_cover_image: ""
back_cover_text: ""
toc: true
toc_depth: 3
theme: "business"
primary_color: ""
accent_color: ""
heading_highlight: "tinted"
heading_numbering: "none"
font_family: "theme"
font_size: 10
line_height: ${defaultLineHeight}
confidential_mode: "none"
confidential_label: "CONFIDENTIAL"
logo: ""
logo_position: "cover-and-header"
header_left: "{title}"
header_right: "{date}"
footer_left: "{author}"
footer_right: "{page} / {pages}"
---

${dict.storage.blankHeading}

${dict.storage.blankBody}
`;
}

function getDocumentAssetLabel(assetId: string): string {
  if (assetId.startsWith("asset:")) return assetId.slice(6);
  if (assetId.startsWith("rel:")) return assetId.slice(4);
  return assetId;
}

function getSharedAssetDefaultLabel(assetId: string, locale: Locale): string {
  const st = getDictionary(locale).storage;
  if (assetId === "asset:logo_1" || assetId.startsWith("asset:shared_logo")) {
    return st.sharedLogoLabel;
  }
  if (
    assetId === "asset:cover_bg_1" ||
    assetId.startsWith("asset:shared_cover")
  ) {
    return st.sharedCoverLabel;
  }
  if (
    assetId === "asset:backcover_bg_1" ||
    assetId === "asset:back_cover_bg_1" ||
    assetId.startsWith("asset:shared_backcover")
  ) {
    return st.sharedBackCoverLabel;
  }
  return st.sharedGenericLabel;
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name || "";
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED"
  );
}

/**
 * Loads merged shared assets and document-specific assets for a given document ID
 * directly from IndexedDB. Used by the detached `/preview` window.
 */
export async function loadMergedAssetsForDoc(
  docId: string
): Promise<Record<string, string>> {
  const allKeys = await keys();
  const sharedKeys = allKeys.filter(
    (k): k is string =>
      typeof k === "string" && k.startsWith(KEY_PREFIX_SHARED_ASSET)
  );
  const docPrefix = docId ? `${KEY_PREFIX_DOC_ASSET}${docId}:` : "";
  const docKeys = docPrefix
    ? allKeys.filter(
        (k): k is string => typeof k === "string" && k.startsWith(docPrefix)
      )
    : [];

  const result: Record<string, string> = {};

  if (sharedKeys.length > 0) {
    const sharedVals = await getMany<string>(sharedKeys);
    sharedKeys.forEach((key, idx) => {
      const val = sharedVals[idx];
      if (typeof val === "string") {
        result[key.slice(KEY_PREFIX_SHARED_ASSET.length)] = val;
      }
    });
  }

  if (docKeys.length > 0) {
    const docVals = await getMany<string>(docKeys);
    docKeys.forEach((key, idx) => {
      const val = docVals[idx];
      if (typeof val === "string") {
        result[key.slice(docPrefix.length)] = val;
      }
    });
  }

  return result;
}

export function useIndexedDbStorage() {
  const [documents, setDocuments] = useState<Record<string, StoredDocument>>({});
  const documentsRef = useRef<Record<string, StoredDocument>>({});
  const commitDocuments = useCallback(
    (
      nextOrUpdater:
        | Record<string, StoredDocument>
        | ((
            prev: Record<string, StoredDocument>
          ) => Record<string, StoredDocument>)
    ) => {
      const next =
        typeof nextOrUpdater === "function"
          ? nextOrUpdater(documentsRef.current)
          : nextOrUpdater;
      documentsRef.current = next;
      setDocuments(next);
    },
    []
  );
  const [activeDocId, setActiveDocId] = useState<string>("");
  const [activeDocAssets, setActiveDocAssets] = useState<
    Record<string, string>
  >({});
  const [sharedAssets, setSharedAssets] = useState<Record<string, string>>({});
  const [sharedMeta, setSharedMeta] = useState<Record<string, string>>({});
  const [prefs, setPrefsState] = useState<UiPreferences>(DEFAULT_PREFS);
  const localeRef = useRef<Locale>(prefs.locale);
  localeRef.current = prefs.locale;
  const [isLoaded, setIsLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("loading");
  const [storageError, setStorageError] = useState<string | null>(null);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<PendingDocumentSave | null>(null);
  const inFlightSaveRef = useRef<PendingDocumentSave | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const docByteSizeCacheRef = useRef<
    Map<string, { doc: StoredDocument; bytes: number }>
  >(new Map());
  const [persistedByteSizes, setPersistedByteSizes] = useState<
    Record<string, number>
  >({});
  const titleCacheRef = useRef<{
    docId: string;
    locale: Locale;
    header: string | null;
    title: string;
  } | null>(null);

  const handleStorageError = useCallback((err: unknown, context: string) => {
    console.error(`${context}:`, err);
    if (isQuotaError(err)) {
      setStorageError(getDictionary(localeRef.current).storage.quotaExceededError);
    }
  }, []);

  const loadDocAssetsFromDb = useCallback(
    async (docId: string): Promise<Record<string, string>> => {
      const prefix = `${KEY_PREFIX_DOC_ASSET}${docId}:`;
      const allKeys = await keys();
      const targetKeys = allKeys.filter(
        (k): k is string => typeof k === "string" && k.startsWith(prefix)
      );
      if (targetKeys.length === 0) return {};

      const values = await getMany<string>(targetKeys);
      const result: Record<string, string> = {};
      targetKeys.forEach((key, idx) => {
        const val = values[idx];
        if (typeof val === "string") {
          result[key.slice(prefix.length)] = val;
        }
      });
      return result;
    },
    []
  );

  useEffect(() => {
    let active = true;

    async function hydrate() {
      try {
        const [allKeys, migratedV2, savedActiveId, savedPrefs, savedSharedMeta] =
          await Promise.all([
            keys(),
            get<boolean>(KEY_MIGRATED_V2),
            get<string>(KEY_ACTIVE_DOC_ID),
            get<Partial<UiPreferences>>(KEY_PREFS),
            get<Record<string, string>>(KEY_SHARED_META),
          ]);

        if (!active) return;

        const resolvedLocale: Locale =
          savedPrefs && isLocale(savedPrefs.locale)
            ? savedPrefs.locale
            : detectBrowserLocale();
        localeRef.current = resolvedLocale;

        if (savedPrefs && typeof savedPrefs === "object") {
          const savedRecord = savedPrefs as Record<string, unknown>;
          const nextPrefs: UiPreferences = { ...DEFAULT_PREFS, locale: resolvedLocale };
          if (typeof savedRecord.autoUpdate === "boolean") nextPrefs.autoUpdate = savedRecord.autoUpdate;
          if (typeof savedRecord.showMarginGuides === "boolean") nextPrefs.showMarginGuides = savedRecord.showMarginGuides;
          if (savedRecord.layoutMode === "single" || savedRecord.layoutMode === "spread") nextPrefs.layoutMode = savedRecord.layoutMode;
          if (typeof savedRecord.isSidebarOpen === "boolean") nextPrefs.isSidebarOpen = savedRecord.isSidebarOpen;
          if (typeof savedRecord.skipPrintHeaderFooterNotice === "boolean") nextPrefs.skipPrintHeaderFooterNotice = savedRecord.skipPrintHeaderFooterNotice;
          setPrefsState(nextPrefs);
        } else {
          setPrefsState({
            ...DEFAULT_PREFS,
            locale: resolvedLocale,
          });
        }
        if (savedSharedMeta && typeof savedSharedMeta === "object") {
          setSharedMeta(savedSharedMeta);
        }

        const docKeys = allKeys.filter(
          (k): k is string =>
            typeof k === "string" && k.startsWith(KEY_PREFIX_DOC)
        );
        const sharedKeys = allKeys.filter(
          (k): k is string =>
            typeof k === "string" && k.startsWith(KEY_PREFIX_SHARED_ASSET)
        );

        const loadedDocs: Record<string, StoredDocument> = {};
        const loadedShared: Record<string, string> = {};

        if (sharedKeys.length > 0) {
          const sharedVals = await getMany<string>(sharedKeys);
          sharedKeys.forEach((key, idx) => {
            const val = sharedVals[idx];
            if (typeof val === "string") {
              loadedShared[key.slice(KEY_PREFIX_SHARED_ASSET.length)] = val;
            }
          });
        }

        // 旧形式からの冪等マイグレーション
        if (!migratedV2 && docKeys.length === 0) {
          const [legacyMd, legacyAssets] = await Promise.all([
            get<string>(LEGACY_KEY_MARKDOWN),
            get<Record<string, string>>(LEGACY_KEY_ASSETS),
          ]);

          const initialMd =
            typeof legacyMd === "string" && legacyMd.length > 0
              ? legacyMd
              : getSampleMarkdown(resolvedLocale);
          const initialId = createDocId();
          const assetSizes: Record<string, number> = {};

          if (legacyAssets && typeof legacyAssets === "object") {
            const writes: Array<Promise<void>> = [];
            for (const [assetId, dataUrl] of Object.entries(legacyAssets)) {
              if (typeof dataUrl !== "string") continue;
              if (isSharedAssetId(assetId)) {
                loadedShared[assetId] = dataUrl;
                writes.push(
                  set(`${KEY_PREFIX_SHARED_ASSET}${assetId}`, dataUrl)
                );
              } else {
                assetSizes[assetId] = getByteSize(dataUrl);
                writes.push(
                  set(
                    `${KEY_PREFIX_DOC_ASSET}${initialId}:${assetId}`,
                    dataUrl
                  )
                );
              }
            }
            await Promise.all(writes);
          }

          const newDoc: StoredDocument = {
            id: initialId,
            title: extractTitle(initialMd, resolvedLocale),
            markdown: initialMd,
            updatedAt: Date.now(),
            assetSizes,
          };

          await set(`${KEY_PREFIX_DOC}${initialId}`, newDoc);
          await set(KEY_ACTIVE_DOC_ID, initialId);
          await set(KEY_MIGRATED_V2, true);

          if (legacyMd !== undefined || legacyAssets !== undefined) {
            await delMany([LEGACY_KEY_MARKDOWN, LEGACY_KEY_ASSETS]);
          }

          loadedDocs[initialId] = newDoc;
        } else {
          if (docKeys.length > 0) {
            const docVals = await getMany<StoredDocument>(docKeys);
            docKeys.forEach((key, idx) => {
              const doc = docVals[idx];
              if (doc && typeof doc === "object" && typeof doc.id === "string") {
                loadedDocs[doc.id] = {
                  ...doc,
                  assetSizes: doc.assetSizes || {},
                };
              }
            });
          }

          if (Object.keys(loadedDocs).length === 0) {
            const fallbackId = createDocId();
            const fallbackSample = getSampleMarkdown(resolvedLocale);
            const fallbackDoc: StoredDocument = {
              id: fallbackId,
              title: extractTitle(fallbackSample, resolvedLocale),
              markdown: fallbackSample,
              updatedAt: Date.now(),
              assetSizes: {},
            };
            await set(`${KEY_PREFIX_DOC}${fallbackId}`, fallbackDoc);
            await set(KEY_ACTIVE_DOC_ID, fallbackId);
            await set(KEY_MIGRATED_V2, true);
            loadedDocs[fallbackId] = fallbackDoc;
          } else if (!migratedV2) {
            await set(KEY_MIGRATED_V2, true);
          }
        }

        if (!active) return;

        const pendingBackup = readPendingDocumentBackup();
        if (pendingBackup) {
          const existingDoc = loadedDocs[pendingBackup.docId];
          if (shouldApplyPendingDocumentBackup(pendingBackup, existingDoc)) {
            const restoredDoc: StoredDocument = {
              ...pendingBackup.doc,
              assetSizes: pendingBackup.doc.assetSizes,
            };
            loadedDocs[pendingBackup.docId] = restoredDoc;
            await set(`${KEY_PREFIX_DOC}${pendingBackup.docId}`, restoredDoc);
          }
          clearPendingDocumentBackup({
            docId: pendingBackup.docId,
            doc: pendingBackup.doc,
          });
        }

        if (!active) return;

        const sortedIds = Object.values(loadedDocs)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((d) => d.id);

        const resolvedActiveId =
          savedActiveId && loadedDocs[savedActiveId]
            ? savedActiveId
            : sortedIds[0];

        if (resolvedActiveId !== savedActiveId) {
          await set(KEY_ACTIVE_DOC_ID, resolvedActiveId);
        }

        const initialDocAssets = await loadDocAssetsFromDb(resolvedActiveId);
        if (!active) return;

        commitDocuments(loadedDocs);
        setSharedAssets(loadedShared);
        setActiveDocId(resolvedActiveId);
        setActiveDocAssets(initialDocAssets);
      } catch (err) {
        handleStorageError(err, "Failed to load from IndexedDB");
      } finally {
        if (active) {
          setIsLoaded(true);
          setSaveStatus("saved");
        }
      }
    }

    hydrate();
    return () => {
      active = false;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [commitDocuments, handleStorageError, loadDocAssetsFromDb]);

  const persistDocument = useCallback(
    async (pending: PendingDocumentSave, errorContext: string) => {
      inFlightSaveRef.current = pending;
      try {
        await set(`${KEY_PREFIX_DOC}${pending.docId}`, pending.doc);
        clearPendingDocumentBackup({ docId: pending.docId, doc: pending.doc });
        if (
          isMountedRef.current &&
          !pendingSaveRef.current &&
          inFlightSaveRef.current === pending
        ) {
          setSaveStatus("saved");
        }
      } catch (err) {
        if (isMountedRef.current) {
          handleStorageError(err, errorContext);
        }
      } finally {
        if (inFlightSaveRef.current === pending) {
          inFlightSaveRef.current = null;
        }
      }
    },
    [handleStorageError]
  );

  const resolvePendingDocument = useCallback(
    (pending: PendingDocumentSave): PendingDocumentSave => {
      const currentLocale = localeRef.current;
      const nextHeader = extractFrontmatterHeader(pending.doc.markdown);
      const cachedTitle = titleCacheRef.current;
      const resolvedTitle =
        cachedTitle &&
        cachedTitle.docId === pending.docId &&
        cachedTitle.locale === currentLocale &&
        cachedTitle.header === nextHeader
          ? cachedTitle.title
          : extractTitle(pending.doc.markdown, currentLocale);
      titleCacheRef.current = {
        docId: pending.docId,
        locale: currentLocale,
        header: nextHeader,
        title: resolvedTitle,
      };

      const finalDoc =
        resolvedTitle === pending.doc.title
          ? pending.doc
          : { ...pending.doc, title: resolvedTitle };

      const prevCached = docByteSizeCacheRef.current.get(pending.docId);
      const exactBytes =
        prevCached && prevCached.doc === finalDoc
          ? prevCached.bytes
          : getByteSize(finalDoc);
      const bytesChanged = !prevCached || prevCached.bytes !== exactBytes;
      docByteSizeCacheRef.current.set(pending.docId, {
        doc: finalDoc,
        bytes: exactBytes,
      });

      const currentInState = documentsRef.current[pending.docId];
      if (currentInState === pending.doc) {
        if (finalDoc !== pending.doc) {
          const nextDocs = {
            ...documentsRef.current,
            [pending.docId]: finalDoc,
          };
          if (isMountedRef.current) {
            commitDocuments(nextDocs);
          } else {
            documentsRef.current = nextDocs;
          }
        }
        if (bytesChanged && isMountedRef.current) {
          setPersistedByteSizes((prev) =>
            prev[pending.docId] === exactBytes
              ? prev
              : { ...prev, [pending.docId]: exactBytes }
          );
        }
      }

      return { docId: pending.docId, doc: finalDoc };
    },
    [commitDocuments]
  );

  const flushPendingSave = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (!pending) return;

    const finalized = resolvePendingDocument(pending);
    await persistDocument(finalized, "Failed to flush pending document save");
  }, [persistDocument, resolvePendingDocument]);

  const flushPendingSaveForLifecycle = useCallback((): boolean => {
    if (pendingSaveRef.current) {
      const finalized = resolvePendingDocument(pendingSaveRef.current);
      pendingSaveRef.current = finalized;
      const backedUp = writePendingDocumentBackup(finalized);
      void flushPendingSave();
      return backedUp;
    }
    const inFlight = inFlightSaveRef.current;
    if (!inFlight) return true;
    return writePendingDocumentBackup(inFlight);
  }, [flushPendingSave, resolvePendingDocument]);

  useEffect(() => {
    isMountedRef.current = true;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushPendingSaveForLifecycle();
      }
    };
    const handlePageHide = () => {
      flushPendingSaveForLifecycle();
    };
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const hasUnsaved = Boolean(
        pendingSaveRef.current ?? inFlightSaveRef.current
      );
      if (!hasUnsaved) return;

      const backedUp = flushPendingSaveForLifecycle();
      if (!backedUp) {
        event.preventDefault();
        event.returnValue = "";
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      isMountedRef.current = false;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      flushPendingSaveForLifecycle();
    };
  }, [flushPendingSaveForLifecycle]);

  const activeDocument = documents[activeDocId];
  const markdown = activeDocument?.markdown ?? getSampleMarkdown(prefs.locale);

  const assets = useMemo(
    () => ({ ...sharedAssets, ...activeDocAssets }),
    [sharedAssets, activeDocAssets]
  );

  const documentList: DocumentSummary[] = useMemo(() => {
    const fallbackTitle = getDictionary(prefs.locale).common.untitledDocument;
    const byteCache = docByteSizeCacheRef.current;
    const pendingDoc = pendingSaveRef.current?.doc;
    return Object.values(documents)
      .map((doc) => {
        const cached = byteCache.get(doc.id);
        let markdownBytes: number;
        if (cached && cached.doc === doc) {
          markdownBytes = cached.bytes;
        } else if (pendingDoc === doc) {
          markdownBytes =
            persistedByteSizes[doc.id] ??
            cached?.bytes ??
            estimateDocByteSize(doc);
        } else {
          markdownBytes = getByteSize(doc);
          byteCache.set(doc.id, { doc, bytes: markdownBytes });
        }
        const sizeEntries = Object.values(doc.assetSizes || {});
        const assetsBytes = sizeEntries.reduce((sum, n) => sum + n, 0);
        return {
          id: doc.id,
          title: doc.title || fallbackTitle,
          updatedAt: doc.updatedAt,
          markdownBytes,
          assetsBytes,
          totalBytes: markdownBytes + assetsBytes,
          assetCount: sizeEntries.length,
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [documents, persistedByteSizes, prefs.locale]);

  const sharedAssetList: SharedAssetSummary[] = useMemo(() => {
    return Object.entries(sharedAssets).map(([assetId, dataUrl]) => ({
      assetId,
      label:
        sharedMeta[assetId] ||
        getSharedAssetDefaultLabel(assetId, prefs.locale),
      dataUrl,
      bytes: getByteSize(dataUrl),
    }));
  }, [prefs.locale, sharedAssets, sharedMeta]);

  const docAssetList: DocumentAssetSummary[] = useMemo(() => {
    const sizeMap = activeDocument?.assetSizes;
    return Object.entries(activeDocAssets)
      .map(([assetId, dataUrl]) => ({
        assetId,
        label: getDocumentAssetLabel(assetId),
        dataUrl,
        bytes: typeof sizeMap?.[assetId] === "number" ? sizeMap[assetId] : getByteSize(dataUrl),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [activeDocAssets, activeDocument?.assetSizes]);

  const setMarkdown = useCallback(
    (nextValue: string) => {
      if (!activeDocId) return;
      const current = documentsRef.current[activeDocId];
      if (!current) return;

      const now = Date.now();
      const updatedDoc: StoredDocument = {
        ...current,
        markdown: nextValue,
        updatedAt: now,
      };
      pendingSaveRef.current = { docId: activeDocId, doc: updatedDoc };
      commitDocuments({ ...documentsRef.current, [activeDocId]: updatedDoc });

      setSaveStatus("saving");
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }

      saveTimerRef.current = setTimeout(() => {
        const pending = pendingSaveRef.current;
        pendingSaveRef.current = null;
        saveTimerRef.current = null;
        if (!pending) return;
        const finalized = resolvePendingDocument(pending);
        void persistDocument(finalized, "Failed to save document to IndexedDB");
      }, 500);
    },
    [activeDocId, commitDocuments, persistDocument, resolvePendingDocument]
  );

  const switchDocument = useCallback(
    async (targetDocId: string) => {
      if (targetDocId === activeDocId || !documentsRef.current[targetDocId]) {
        return;
      }
      await flushPendingSave();
      try {
        await set(KEY_ACTIVE_DOC_ID, targetDocId);
        const nextAssets = await loadDocAssetsFromDb(targetDocId);
        setActiveDocId(targetDocId);
        setActiveDocAssets(nextAssets);
        setSaveStatus("saved");
      } catch (err) {
        handleStorageError(err, "Failed to switch document");
      }
    },
    [
      activeDocId,
      flushPendingSave,
      handleStorageError,
      loadDocAssetsFromDb,
    ]
  );

  const createDocument = useCallback(
    async (initialMarkdown?: string) => {
      await flushPendingSave();
      const currentLocale = localeRef.current;
      const newId = createDocId();
      const md = initialMarkdown ?? buildBlankMarkdown(undefined, currentLocale);
      const newDoc: StoredDocument = {
        id: newId,
        title: extractTitle(md, currentLocale),
        markdown: md,
        updatedAt: Date.now(),
        assetSizes: {},
      };

      try {
        await set(`${KEY_PREFIX_DOC}${newId}`, newDoc);
        await set(KEY_ACTIVE_DOC_ID, newId);
        commitDocuments((prev) => ({ ...prev, [newId]: newDoc }));
        setActiveDocId(newId);
        setActiveDocAssets({});
        setSaveStatus("saved");
        return newId;
      } catch (err) {
        handleStorageError(err, "Failed to create document");
        return "";
      }
    },
    [commitDocuments, flushPendingSave, handleStorageError]
  );

  const saveSharedAsset = useCallback(
    async (assetId: string, dataUrl: string, label?: string) => {
      try {
        await set(`${KEY_PREFIX_SHARED_ASSET}${assetId}`, dataUrl);
        setSharedAssets((prev) => ({ ...prev, [assetId]: dataUrl }));
        if (label) {
          setSharedMeta((prev) => {
            const next = { ...prev, [assetId]: label };
            void set(KEY_SHARED_META, next).catch((err) =>
              handleStorageError(err, "Failed to save shared asset metadata")
            );
            return next;
          });
        }
      } catch (err) {
        handleStorageError(err, "Failed to save shared asset");
      }
    },
    [handleStorageError]
  );

  const removeSharedAsset = useCallback(
    async (assetId: string) => {
      try {
        await delMany([`${KEY_PREFIX_SHARED_ASSET}${assetId}`]);
        setSharedAssets((prev) => {
          const next = { ...prev };
          delete next[assetId];
          return next;
        });
        setSharedMeta((prev) => {
          if (!(assetId in prev)) return prev;
          const next = { ...prev };
          delete next[assetId];
          void set(KEY_SHARED_META, next).catch((err) =>
            handleStorageError(err, "Failed to update shared asset metadata")
          );
          return next;
        });
      } catch (err) {
        handleStorageError(err, "Failed to remove shared asset");
      }
    },
    [handleStorageError]
  );

  const clearSharedAssets = useCallback(async () => {
    try {
      const allKeys = await keys();
      const sharedKeys = allKeys.filter(
        (k): k is string =>
          typeof k === "string" && k.startsWith(KEY_PREFIX_SHARED_ASSET)
      );
      await delMany([...sharedKeys, KEY_SHARED_META]);
      setSharedAssets({});
      setSharedMeta({});
    } catch (err) {
      handleStorageError(err, "Failed to clear shared assets");
    }
  }, [handleStorageError]);

  const saveDocAssetsBatch = useCallback(
    async (entries: Record<string, string>) => {
      if (!activeDocId || Object.keys(entries).length === 0) return;

      try {
        await setMany(
          Object.entries(entries).map(([assetId, dataUrl]) => [
            `${KEY_PREFIX_DOC_ASSET}${activeDocId}:${assetId}`,
            dataUrl,
          ])
        );

        setActiveDocAssets((prev) => ({ ...prev, ...entries }));
        const current = documentsRef.current[activeDocId];
        if (current) {
          const nextSizes = { ...current.assetSizes };
          for (const [assetId, dataUrl] of Object.entries(entries)) {
            nextSizes[assetId] = getByteSize(dataUrl);
          }
          const updated: StoredDocument = {
            ...current,
            updatedAt: Date.now(),
            assetSizes: nextSizes,
          };
          if (pendingSaveRef.current?.docId === activeDocId) {
            pendingSaveRef.current = { docId: activeDocId, doc: updated };
          }
          commitDocuments({ ...documentsRef.current, [activeDocId]: updated });
          void set(`${KEY_PREFIX_DOC}${activeDocId}`, updated).catch((err) =>
            handleStorageError(err, "Failed to update assetSizes")
          );
        }
      } catch (err) {
        handleStorageError(err, "Failed to save document assets");
      }
    },
    [activeDocId, commitDocuments, handleStorageError]
  );

  const saveAsset = useCallback(
    async (assetId: string, dataUrl: string, label?: string) => {
      if (isSharedAssetId(assetId)) {
        await saveSharedAsset(assetId, dataUrl, label);
      } else {
        await saveDocAssetsBatch({ [assetId]: dataUrl });
      }
    },
    [saveDocAssetsBatch, saveSharedAsset]
  );

  const removeAsset = useCallback(
    async (assetId: string) => {
      if (isSharedAssetId(assetId)) {
        await removeSharedAsset(assetId);
        return;
      }
      if (!activeDocId) return;
      try {
        await delMany([`${KEY_PREFIX_DOC_ASSET}${activeDocId}:${assetId}`]);
        setActiveDocAssets((prev) => {
          const next = { ...prev };
          delete next[assetId];
          return next;
        });
        const current = documentsRef.current[activeDocId];
        if (current) {
          const nextSizes = { ...current.assetSizes };
          delete nextSizes[assetId];
          const updated: StoredDocument = {
            ...current,
            updatedAt: Date.now(),
            assetSizes: nextSizes,
          };
          if (pendingSaveRef.current?.docId === activeDocId) {
            pendingSaveRef.current = { docId: activeDocId, doc: updated };
          }
          commitDocuments({ ...documentsRef.current, [activeDocId]: updated });
          void set(`${KEY_PREFIX_DOC}${activeDocId}`, updated).catch((err) =>
            handleStorageError(err, "Failed to update assetSizes")
          );
        }
      } catch (err) {
        handleStorageError(err, "Failed to remove document asset");
      }
    },
    [activeDocId, commitDocuments, handleStorageError, removeSharedAsset]
  );

  const renameAsset = useCallback(async (oldAssetId: string, newNameOrId: string): Promise<RenameAssetResult> => {
    if (!activeDocId || isSharedAssetId(oldAssetId) || !Object.prototype.hasOwnProperty.call(activeDocAssets, oldAssetId)) return { ok: false, error: "not-found" };
    const validation = validateDocAssetRename(oldAssetId, newNameOrId, [...Object.keys(activeDocAssets), ...Object.keys(sharedAssets)]);
    if (!validation.ok) return validation;
    const { newAssetId } = validation;
    const dataUrl = activeDocAssets[oldAssetId];
    try {
      await set(`${KEY_PREFIX_DOC_ASSET}${activeDocId}:${newAssetId}`, dataUrl);
      await delMany([`${KEY_PREFIX_DOC_ASSET}${activeDocId}:${oldAssetId}`]);
      setActiveDocAssets((prev) => { const next = { ...prev }; delete next[oldAssetId]; next[newAssetId] = dataUrl; return next; });
      const current = documentsRef.current[activeDocId];
      if (current) {
        const nextSizes = { ...current.assetSizes };
        const size = nextSizes[oldAssetId] ?? getByteSize(dataUrl);
        delete nextSizes[oldAssetId];
        nextSizes[newAssetId] = size;
        const updated: StoredDocument = { ...current, updatedAt: Date.now(), assetSizes: nextSizes };
        if (pendingSaveRef.current?.docId === activeDocId) pendingSaveRef.current = { docId: activeDocId, doc: updated };
        commitDocuments({ ...documentsRef.current, [activeDocId]: updated });
        void set(`${KEY_PREFIX_DOC}${activeDocId}`, updated).catch((err) => handleStorageError(err, "Failed to update assetSizes"));
      }
      return { ok: true, oldAssetId, newAssetId };
    } catch (err) {
      handleStorageError(err, "Failed to rename document asset");
      return { ok: false, error: "storage" };
    }
  }, [activeDocAssets, activeDocId, commitDocuments, handleStorageError, sharedAssets]);

  const deleteDocument = useCallback(
    async (targetDocId: string) => {
      if (pendingSaveRef.current?.docId === targetDocId) {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        pendingSaveRef.current = null;
      } else {
        await flushPendingSave();
      }
      clearPendingDocumentBackup({ docId: targetDocId });

      try {
        const allKeys = await keys();
        const assetPrefix = `${KEY_PREFIX_DOC_ASSET}${targetDocId}:`;
        const keysToDelete = [
          `${KEY_PREFIX_DOC}${targetDocId}`,
          ...allKeys.filter(
            (k): k is string =>
              typeof k === "string" && k.startsWith(assetPrefix)
          ),
        ];
        await delMany(keysToDelete);

        const remaining = { ...documentsRef.current };
        delete remaining[targetDocId];
        docByteSizeCacheRef.current.delete(targetDocId);
        setPersistedByteSizes((prev) => {
          if (!(targetDocId in prev)) return prev;
          const next = { ...prev };
          delete next[targetDocId];
          return next;
        });
        const remainingSorted = Object.values(remaining).sort(
          (a, b) => b.updatedAt - a.updatedAt
        );

        if (remainingSorted.length === 0) {
          const currentLocale = localeRef.current;
          const freshId = createDocId();
          const freshSample = getSampleMarkdown(currentLocale);
          const freshDoc: StoredDocument = {
            id: freshId,
            title: extractTitle(freshSample, currentLocale),
            markdown: freshSample,
            updatedAt: Date.now(),
            assetSizes: {},
          };
          await set(`${KEY_PREFIX_DOC}${freshId}`, freshDoc);
          await set(KEY_ACTIVE_DOC_ID, freshId);
          docByteSizeCacheRef.current.clear();
      setPersistedByteSizes({});
      commitDocuments({ [freshId]: freshDoc });
          setActiveDocId(freshId);
          setActiveDocAssets({});
        } else if (targetDocId === activeDocId) {
          const nextId = remainingSorted[0].id;
          await set(KEY_ACTIVE_DOC_ID, nextId);
          const nextAssets = await loadDocAssetsFromDb(nextId);
          commitDocuments(remaining);
          setActiveDocId(nextId);
          setActiveDocAssets(nextAssets);
        } else {
          commitDocuments(remaining);
        }
        setSaveStatus("saved");
      } catch (err) {
        handleStorageError(err, "Failed to delete document");
      }
    },
    [
      activeDocId,
      commitDocuments,
      flushPendingSave,
      handleStorageError,
      loadDocAssetsFromDb,
    ]
  );

  const deleteAllDocuments = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = null;
    clearPendingDocumentBackup();

    try {
      const allKeys = await keys();
      const keysToDelete = allKeys.filter(
        (k): k is string =>
          typeof k === "string" &&
          (k.startsWith(KEY_PREFIX_DOC) || k.startsWith(KEY_PREFIX_DOC_ASSET))
      );
      if (keysToDelete.length > 0) {
        await delMany(keysToDelete);
      }

      const currentLocale = localeRef.current;
      const untitledTitle = getDictionary(currentLocale).common.untitledDocument;
      const freshId = createDocId();
      const freshDoc: StoredDocument = {
        id: freshId,
        title: untitledTitle,
        markdown: buildBlankMarkdown(untitledTitle, currentLocale),
        updatedAt: Date.now(),
        assetSizes: {},
      };
      await set(`${KEY_PREFIX_DOC}${freshId}`, freshDoc);
      await set(KEY_ACTIVE_DOC_ID, freshId);

      docByteSizeCacheRef.current.clear();
      setPersistedByteSizes({});
      commitDocuments({ [freshId]: freshDoc });
      setActiveDocId(freshId);
      setActiveDocAssets({});
      setSaveStatus("saved");
    } catch (err) {
      handleStorageError(err, "Failed to delete all documents");
    }
  }, [commitDocuments, handleStorageError]);

  const getExpandedMarkdownForDoc = useCallback(
    async (docId: string): Promise<{ title: string; content: string } | null> => {
      const target = documentsRef.current[docId] ?? documents[docId];
      if (!target) return null;

      const docAssets =
        docId === activeDocId
          ? activeDocAssets
          : await loadDocAssetsFromDb(docId);
      const mergedAssets = { ...sharedAssets, ...docAssets };

      const expanded = target.markdown.replace(
        /(!\[[^\]]*\]\()([^)\s]+)(\))/g,
        (match, prefix: string, rawSrc: string, suffix: string) => {
          if (
            rawSrc.startsWith("http://") ||
            rawSrc.startsWith("https://") ||
            rawSrc.startsWith("data:")
          ) {
            return match;
          }
          const resolved = resolveAssetSrc(rawSrc, mergedAssets);
          return resolved && resolved !== rawSrc
            ? `${prefix}${resolved}${suffix}`
            : match;
        }
      );

      const resolvedTitle =
        pendingSaveRef.current?.docId === docId
          ? extractTitle(target.markdown, localeRef.current)
          : target.title;
      return { title: resolvedTitle || "document", content: expanded };
    },
    [activeDocAssets, activeDocId, documents, loadDocAssetsFromDb, sharedAssets]
  );

  const updatePrefs = useCallback(
    async (patch: Partial<UiPreferences>) => {
      const nextPrefs = { ...prefs, ...patch };
      setPrefsState(nextPrefs);
      try {
        await set(KEY_PREFS, nextPrefs);
      } catch (err) {
        handleStorageError(err, "Failed to save preferences");
      }
    },
    [handleStorageError, prefs]
  );

  const resetToSample = useCallback(async () => {
    setMarkdown(getSampleMarkdown(localeRef.current));
  }, [setMarkdown]);

  return {
    markdown,
    setMarkdown,
    flushPendingSave,
    activeDocId,
    documentList,
    sharedAssetList,
    docAssetList,
    assets,
    saveAsset,
    saveAssetsBatch: saveDocAssetsBatch,
    renameAsset,
    removeAsset,
    clearSharedAssets,
    switchDocument,
    createDocument,
    deleteDocument,
    deleteAllDocuments,
    getExpandedMarkdownForDoc,
    prefs,
    updatePrefs,
    resetToSample,
    isLoaded,
    saveStatus,
    storageError,
    clearStorageError: () => setStorageError(null),
  };
}
