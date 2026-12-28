"use client";

import React from "react";
import { ChevronRight, LayoutTemplate } from "lucide-react";
import { resolveAssetSrc } from "@/lib/markdown";
import type { SharedAssetSummary } from "@/hooks/useIndexedDbStorage";
import type {
  CoverOverlayMode,
  DocumentFrontmatter,
  LogoPosition,
  TocDepth,
} from "@/types/document";
import { useI18n } from "../I18nProvider";
import { ImageDropField } from "./ImageDropField";

export interface PageStructureSettingsSectionProps {
  frontmatter: DocumentFrontmatter;
  assets: Record<string, string>;
  sharedAssets?: SharedAssetSummary[];
  onUpdateField: <K extends keyof DocumentFrontmatter>(
    key: K,
    value: DocumentFrontmatter[K]
  ) => void;
  onSaveAsset: (assetId: string, dataUrl: string, label?: string) => Promise<void>;
  onNotice?: (title: string, message: string) => void;
}

export function PageStructureSettingsSection({
  frontmatter,
  assets,
  sharedAssets = [],
  onUpdateField,
  onSaveAsset,
  onNotice,
}: PageStructureSettingsSectionProps) {
  const { locale, dict } = useI18n();
  const st = dict.settings;
  const isJa = locale !== "en";

  const resolvedLogoSrc = frontmatter.logo
    ? resolveAssetSrc(frontmatter.logo, assets)
    : "";
  const resolvedCoverImageSrc = frontmatter.cover_image
    ? resolveAssetSrc(frontmatter.cover_image, assets)
    : "";
  const resolvedBackCoverImageSrc = frontmatter.back_cover_image
    ? resolveAssetSrc(frontmatter.back_cover_image, assets)
    : "";

  const pageStructureItems: string[] = [];
  if (frontmatter.cover) pageStructureItems.push(isJa ? "表紙" : "Cover");
  if (frontmatter.toc) pageStructureItems.push(isJa ? "目次" : "TOC");
  if (frontmatter.back_cover) pageStructureItems.push(isJa ? "裏表紙" : "Back");
  if (frontmatter.logo) pageStructureItems.push(isJa ? "ロゴ" : "Logo");
  const pageStructureBadge =
    pageStructureItems.length > 0
      ? pageStructureItems.join(isJa ? "・" : " / ")
      : isJa
        ? "なし"
        : "None";

  return (
    <details
      open
      className="mdpub-settings-details rounded-lg border border-slate-800 bg-slate-900 open:border-slate-700"
    >
      <summary className="mdpub-settings-summary sticky top-0 z-10 flex cursor-pointer select-none items-center justify-between gap-2 rounded-lg border-b border-l-2 border-transparent bg-slate-800 px-3 py-2.5 font-semibold text-slate-100 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400">
        <span className="flex min-w-0 items-center gap-2">
          <LayoutTemplate className="mdpub-settings-icon h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="mdpub-settings-title truncate">
            {st.sectionPageStructure}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            data-testid="settings-badge-pageStructure"
            className="max-w-[110px] truncate rounded border px-1.5 py-0.5 text-[10px] font-medium border-slate-700 bg-slate-900 text-slate-300"
          >
            {pageStructureBadge}
          </span>
          <ChevronRight className="mdpub-details-chevron h-3.5 w-3.5 text-slate-400" />
        </span>
      </summary>

      <div className="space-y-3 px-3 pb-3.5 pt-3">
        <div className="space-y-2">
          <h4 className="text-[11px] font-medium text-slate-400">
            {isJa ? "表紙" : "Cover"}
          </h4>
          <label className="flex cursor-pointer items-center justify-between">
            <span>{st.enableCover}</span>
            <input
              type="checkbox"
              checked={frontmatter.cover}
              onChange={(e) => onUpdateField("cover", e.target.checked)}
              className="h-4 w-4 accent-sky-500"
            />
          </label>

          {frontmatter.cover && (
            <div className="space-y-2 pl-2">
              <ImageDropField
                label={st.coverBgImage}
                value={frontmatter.cover_image}
                resolvedSrc={resolvedCoverImageSrc}
                assetPrefix="asset:shared_cover_"
                uploadPurpose="cover"
                sharedAssets={sharedAssets}
                onSave={onSaveAsset}
                onChangeValue={(val) => onUpdateField("cover_image", val)}
                onError={onNotice}
              />
              {frontmatter.cover_image && (
                <div>
                  <label className="mb-1 block text-[10px] text-slate-400">
                    {st.coverOverlayMode}
                  </label>
                  <select
                    value={frontmatter.cover_overlay}
                    onChange={(e) =>
                      onUpdateField("cover_overlay", e.target.value as CoverOverlayMode)
                    }
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <option value="light-fade">{st.coverOverlayLight}</option>
                    <option value="dark-fade">{st.coverOverlayDark}</option>
                    <option value="none">{st.coverOverlayNone}</option>
                    <option value="none-dark">{st.coverOverlayNoneDark}</option>
                  </select>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <h4 className="border-t border-slate-800 pt-2.5 text-[11px] font-medium text-slate-400">
            {isJa ? "目次" : "TOC"}
          </h4>
          <label className="flex cursor-pointer items-center justify-between">
            <span>{st.enableToc}</span>
            <input
              type="checkbox"
              checked={frontmatter.toc}
              onChange={(e) => onUpdateField("toc", e.target.checked)}
              className="h-4 w-4 accent-sky-500"
            />
          </label>

          {frontmatter.toc && (
            <div className="flex items-center justify-between pl-2">
              <span className="text-[11px] text-slate-400">{st.tocDepth}</span>
              <select
                value={frontmatter.toc_depth}
                onChange={(e) =>
                  onUpdateField("toc_depth", Number(e.target.value) as TocDepth)
                }
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white"
              >
                <option value={1}>{st.tocDepth1}</option>
                <option value={2}>{st.tocDepth2}</option>
                <option value={3}>{st.tocDepth3}</option>
              </select>
            </div>
          )}
        </div>

        <div className="space-y-2">
          <h4 className="border-t border-slate-800 pt-2.5 text-[11px] font-medium text-slate-400">
            {isJa ? "裏表紙" : "Back Cover"}
          </h4>
          <label className="flex cursor-pointer items-center justify-between">
            <span>{st.enableBackCover}</span>
            <input
              type="checkbox"
              checked={frontmatter.back_cover}
              onChange={(e) => onUpdateField("back_cover", e.target.checked)}
              className="h-4 w-4 accent-sky-500"
            />
          </label>

          {frontmatter.back_cover && (
            <div className="space-y-2.5 pl-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">
                  {st.backCoverText}
                </label>
                <textarea
                  rows={3}
                  value={frontmatter.back_cover_text}
                  onChange={(e) => onUpdateField("back_cover_text", e.target.value)}
                  className="mdpub-auto-textarea w-full resize-y rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                />
              </div>

              <ImageDropField
                label={st.backCoverBgImage}
                value={frontmatter.back_cover_image}
                resolvedSrc={resolvedBackCoverImageSrc}
                assetPrefix="asset:shared_backcover_"
                uploadPurpose="cover"
                sharedAssets={sharedAssets}
                onSave={onSaveAsset}
                onChangeValue={(val) => onUpdateField("back_cover_image", val)}
                onError={onNotice}
              />
            </div>
          )}
        </div>

        <div className="space-y-2 border-t border-slate-800 pt-2.5">
          <h4 className="text-[11px] font-medium text-slate-400">
            {isJa ? "ロゴ" : "Logo"}
          </h4>
          <ImageDropField
            label={st.logoImageLabel}
            value={frontmatter.logo}
            resolvedSrc={resolvedLogoSrc}
            assetPrefix="asset:shared_logo_"
            uploadPurpose="logo"
            sharedAssets={sharedAssets}
            onSave={onSaveAsset}
            onChangeValue={(val) => onUpdateField("logo", val)}
            onError={onNotice}
          />

          <div>
            <label
              htmlFor="logo-position-select"
              className="mb-1 block text-[11px] text-slate-400"
            >
              {st.logoPosition}
            </label>
            <select
              id="logo-position-select"
              value={frontmatter.logo_position}
              onChange={(e) =>
                onUpdateField("logo_position", e.target.value as LogoPosition)
              }
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <option value="cover-and-header">{st.logoPosCoverAndHeader}</option>
              <option value="cover-only">{st.logoPosCoverOnly}</option>
              <option value="header-only">{st.logoPosHeaderOnly}</option>
            </select>
          </div>
        </div>
      </div>
    </details>
  );
}
