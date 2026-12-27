"use client";

import React from "react";
import {
  ChevronRight,
  FileDown,
  LayoutTemplate,
  Settings2,
  ShieldAlert,
  X,
} from "lucide-react";
import { resolveAssetSrc } from "@/lib/markdown";
import type { SharedAssetSummary } from "@/hooks/useIndexedDbStorage";
import {
  getDefaultLineHeight,
  resolveDocumentLang,
} from "@/types/document";
import type {
  ConfidentialMode,
  CoverOverlayMode,
  DocumentFrontmatter,
  DocumentLang,
  LogoPosition,
  TocDepth,
} from "@/types/document";
import { useI18n } from "./I18nProvider";
import { ImageDropField } from "./settings/ImageDropField";
import { BasicSettingsSection } from "./settings/BasicSettingsSection";
import { ThemeSettingsSection } from "./settings/ThemeSettingsSection";

interface DocumentSettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  frontmatter: DocumentFrontmatter;
  assets: Record<string, string>;
  sharedAssets?: SharedAssetSummary[];
  skipPrintHeaderFooterNotice?: boolean;
  onChangeSkipPrintHeaderFooterNotice?: (skip: boolean) => void;
  onChangeFrontmatter: (next: DocumentFrontmatter) => void;
  onSaveAsset: (assetId: string, dataUrl: string, label?: string) => Promise<void>;
  onRemoveAsset: (assetId: string) => Promise<void>;
  onNotice?: (title: string, message: string) => void;
}

type SettingsSectionId =
  | "basic"
  | "pageStructure"
  | "theme"
  | "confidential"
  | "filename";

const SETTINGS_SECTION_ORDER: readonly SettingsSectionId[] = [
  "basic",
  "pageStructure",
  "theme",
  "confidential",
  "filename",
];

const DETAILS_CARD_CLASS =
  "mdpub-settings-details rounded-lg border border-slate-800 bg-slate-900 open:border-slate-700";

const SUMMARY_BAR_CLASS =
  "mdpub-settings-summary sticky top-0 z-10 flex cursor-pointer select-none items-center justify-between gap-2 rounded-lg border-b border-l-2 border-transparent bg-slate-800 px-3 py-2.5 font-semibold text-slate-100 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400";

const SECTION_ICON_CLASS = "mdpub-settings-icon h-3.5 w-3.5 shrink-0 text-slate-400";

const SUBGROUP_HEADING_CLASS = "text-[11px] font-medium text-slate-400";

const SUBGROUP_DIVIDER_HEADING_CLASS =
  "border-t border-slate-800 pt-2.5 text-[11px] font-medium text-slate-400";

interface SettingsSectionSummaryProps {
  icon: React.ReactNode;
  title: string;
  badge: string;
  badgeTone?: "neutral" | "amber";
  badgeTestId: string;
}

function SettingsSectionSummary({
  icon,
  title,
  badge,
  badgeTone = "neutral",
  badgeTestId,
}: SettingsSectionSummaryProps) {
  return (
    <summary className={SUMMARY_BAR_CLASS}>
      <span className="flex min-w-0 items-center gap-2">
        {icon}
        <span className="mdpub-settings-title truncate">{title}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <span
          data-testid={badgeTestId}
          className={`max-w-[110px] truncate rounded border px-1.5 py-0.5 text-[10px] font-medium ${
            badgeTone === "amber"
              ? "border-amber-600 bg-amber-950 text-amber-300"
              : "border-slate-700 bg-slate-900 text-slate-300"
          }`}
        >
          {badge}
        </span>
        <ChevronRight className="mdpub-details-chevron h-3.5 w-3.5 text-slate-400" />
      </span>
    </summary>
  );
}

const CONFIDENTIAL_LABEL_PRESETS_JA = [
  "CONFIDENTIAL",
  "社外秘",
  "取扱注意",
  "極秘",
] as const;

const CONFIDENTIAL_LABEL_PRESETS_EN = [
  "CONFIDENTIAL",
  "INTERNAL USE ONLY",
  "RESTRICTED",
  "DRAFT",
] as const;

export const DocumentSettingsDrawer = React.memo(
  function DocumentSettingsDrawer({
  isOpen,
  onClose,
  frontmatter,
  assets,
  sharedAssets = [],
  skipPrintHeaderFooterNotice = false,
  onChangeSkipPrintHeaderFooterNotice,
  onChangeFrontmatter,
  onSaveAsset,
  onNotice,
}: DocumentSettingsDrawerProps) {
  const { locale, dict } = useI18n();
  const st = dict.settings;

  if (!isOpen) return null;

  const resolvedDocLang = resolveDocumentLang(frontmatter.lang, locale);
  const confidentialPresets =
    resolvedDocLang === "en"
      ? CONFIDENTIAL_LABEL_PRESETS_EN
      : CONFIDENTIAL_LABEL_PRESETS_JA;

  const updateField = <K extends keyof DocumentFrontmatter>(
    key: K,
    value: DocumentFrontmatter[K]
  ) => {
    onChangeFrontmatter({ ...frontmatter, [key]: value });
  };

  const handleChangeDocumentLang = (rawValue: string) => {
    const nextLang: DocumentLang | undefined =
      rawValue === "ja" || rawValue === "en" ? rawValue : undefined;
    const prevResolved = resolveDocumentLang(frontmatter.lang, locale);
    const nextResolved = resolveDocumentLang(nextLang, locale);
    const nextFrontmatter: DocumentFrontmatter = { ...frontmatter };
    if (nextLang) {
      nextFrontmatter.lang = nextLang;
    } else {
      delete nextFrontmatter.lang;
    }
    if (
      prevResolved !== nextResolved &&
      frontmatter.line_height === getDefaultLineHeight(prevResolved)
    ) {
      nextFrontmatter.line_height = getDefaultLineHeight(nextResolved);
    }
    onChangeFrontmatter(nextFrontmatter);
  };

  const resetThemeCustomization = () => {
    onChangeFrontmatter({
      ...frontmatter,
      primary_color: "",
      accent_color: "",
      heading_highlight: "tinted",
      heading_numbering: "none",
      font_family: "theme",
      font_size: 10,
      line_height: getDefaultLineHeight(resolvedDocLang),
    });
  };

  const resolvedLogoSrc = frontmatter.logo
    ? resolveAssetSrc(frontmatter.logo, assets)
    : "";
  const resolvedCoverImageSrc = frontmatter.cover_image
    ? resolveAssetSrc(frontmatter.cover_image, assets)
    : "";
  const resolvedBackCoverImageSrc = frontmatter.back_cover_image
    ? resolveAssetSrc(frontmatter.back_cover_image, assets)
    : "";

  const isJa = locale !== "en";
  const isConfidentialActive = frontmatter.confidential_mode !== "none";
  const confidentialBadge =
    frontmatter.confidential_mode === "strict"
      ? isJa
        ? "厳格"
        : "Strict"
      : frontmatter.confidential_mode === "standard"
        ? isJa
          ? "標準"
          : "Standard"
        : isJa
          ? "なし"
          : "None";
  const filenameBadge = skipPrintHeaderFooterNotice
    ? isJa
      ? "注意スキップ"
      : "Notice Off"
    : isJa
      ? "注意喚起 ON"
      : "Notice On";
  const pageStructureItems: string[] = [];
  if (frontmatter.cover) pageStructureItems.push(isJa ? "表紙" : "Cover");
  if (frontmatter.toc) pageStructureItems.push(isJa ? "目次" : "TOC");
  if (frontmatter.back_cover)
    pageStructureItems.push(isJa ? "裏表紙" : "Back");
  if (frontmatter.logo) pageStructureItems.push(isJa ? "ロゴ" : "Logo");
  const pageStructureBadge =
    pageStructureItems.length > 0
      ? pageStructureItems.join(isJa ? "・" : " / ")
      : isJa
        ? "なし"
        : "None";

  return (
    <aside className="no-print flex h-full w-[320px] shrink-0 flex-col border-l border-slate-800 bg-slate-900 text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-white">
          <Settings2 className="h-4 w-4 text-sky-400" />
          <span>{st.title}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={st.closeAria}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] space-y-2.5 bg-slate-950 p-2.5 scroll-pt-12 text-xs">
        {(() => {
          const sections: Record<SettingsSectionId, React.ReactNode> = {
            // 1. 基本・用紙設定
            basic: (
              <BasicSettingsSection
                frontmatter={frontmatter}
                onUpdateField={updateField}
                onChangeDocumentLang={handleChangeDocumentLang}
              />
            ),

            // 4. 機密表示・透かし設定
            confidential: (
        <details
          className={DETAILS_CARD_CLASS}
          data-confidential-active={isConfidentialActive ? "true" : undefined}
        >
          <SettingsSectionSummary
            icon={<ShieldAlert className={SECTION_ICON_CLASS} />}
            title={st.sectionConfidential}
            badge={confidentialBadge}
            badgeTone={isConfidentialActive ? "amber" : "neutral"}
            badgeTestId="settings-badge-confidential"
          />

          <div className="space-y-3 px-3 pb-3.5 pt-3">
            <div className="space-y-1.5">
              {(
                [
                  {
                    value: "none",
                    label: st.confNoneLabel,
                    desc: st.confNoneDesc,
                  },
                  {
                    value: "standard",
                    label: st.confStandardLabel,
                    desc: st.confStandardDesc,
                  },
                  {
                    value: "strict",
                    label: st.confStrictLabel,
                    desc: st.confStrictDesc,
                  },
                ] as Array<{
                  value: ConfidentialMode;
                  label: string;
                  desc: string;
                }>
              ).map((opt) => {
                const active = frontmatter.confidential_mode === opt.value;
                return (
                  <label
                    key={opt.value}
                    className={`flex cursor-pointer items-start gap-2 rounded border p-2 transition ${
                      active
                        ? "border-amber-500/70 bg-amber-500/10"
                        : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                    }`}
                  >
                    <input
                      type="radio"
                      name="confidential_mode"
                      value={opt.value}
                      checked={active}
                      onChange={() =>
                        updateField("confidential_mode", opt.value)
                      }
                      className="mt-0.5 accent-amber-500"
                    />
                    <div className="min-w-0">
                      <div className="font-medium text-white">{opt.label}</div>
                      <div className="text-[10px] text-slate-400">
                        {opt.desc}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>

            {frontmatter.confidential_mode !== "none" && (
              <div className="space-y-2 rounded border border-slate-800 bg-slate-950/60 p-2.5">
                <div>
                  <label className="mb-1 block text-[10px] text-slate-400">
                    {st.confLabelField}
                  </label>
                  <input
                    type="text"
                    value={frontmatter.confidential_label}
                    onChange={(e) =>
                      updateField("confidential_label", e.target.value)
                    }
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  />
                </div>
                <div className="flex flex-wrap gap-1">
                  {confidentialPresets.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => updateField("confidential_label", preset)}
                      className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-slate-700"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </details>
            ),

            // 5. 出力ファイル名規則・ガイド
            filename: (
        <details className={DETAILS_CARD_CLASS}>
          <SettingsSectionSummary
            icon={<FileDown className={SECTION_ICON_CLASS} />}
            title={st.sectionFilename}
            badge={filenameBadge}
            badgeTestId="settings-badge-filename"
          />

          <div className="space-y-3 px-3 pb-3.5 pt-3">
            {onChangeSkipPrintHeaderFooterNotice && (
              <div className="space-y-2.5 pt-1">
                <label className="flex cursor-pointer items-start gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={!skipPrintHeaderFooterNotice}
                    onChange={(e) =>
                      onChangeSkipPrintHeaderFooterNotice(!e.target.checked)
                    }
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-600 bg-slate-900 accent-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  />
                  <span className="leading-relaxed">
                    {st.togglePrintNotice}
                  </span>
                </label>
              </div>
            )}
          </div>
        </details>
            ),

            // 3. デザインテーマ & カスタマイズ
            theme: (
              <ThemeSettingsSection
                frontmatter={frontmatter}
                onUpdateField={updateField}
                onResetThemeCustomization={resetThemeCustomization}
              />
            ),

            // 2. ページ構成（表紙・目次・奥付）
            pageStructure: (
        <details open className={DETAILS_CARD_CLASS}>
          <SettingsSectionSummary
            icon={<LayoutTemplate className={SECTION_ICON_CLASS} />}
            title={st.sectionPageStructure}
            badge={pageStructureBadge}
            badgeTestId="settings-badge-pageStructure"
          />

          <div className="space-y-3 px-3 pb-3.5 pt-3">
            <div className="space-y-2">
              <h4 className={SUBGROUP_HEADING_CLASS}>
                {isJa ? "表紙" : "Cover"}
              </h4>
              <label className="flex cursor-pointer items-center justify-between">
                <span>{st.enableCover}</span>
                <input
                  type="checkbox"
                  checked={frontmatter.cover}
                  onChange={(e) => updateField("cover", e.target.checked)}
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
                    onChangeValue={(val) => updateField("cover_image", val)}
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
                          updateField(
                            "cover_overlay",
                            e.target.value as CoverOverlayMode
                          )
                        }
                        className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                      >
                        <option value="light-fade">
                          {st.coverOverlayLight}
                        </option>
                        <option value="dark-fade">{st.coverOverlayDark}</option>
                        <option value="none">{st.coverOverlayNone}</option>
                        <option value="none-dark">
                          {st.coverOverlayNoneDark}
                        </option>
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h4 className={SUBGROUP_DIVIDER_HEADING_CLASS}>
                {isJa ? "目次" : "TOC"}
              </h4>
              <label className="flex cursor-pointer items-center justify-between">
                <span>{st.enableToc}</span>
                <input
                  type="checkbox"
                  checked={frontmatter.toc}
                  onChange={(e) => updateField("toc", e.target.checked)}
                  className="h-4 w-4 accent-sky-500"
                />
              </label>

              {frontmatter.toc && (
                <div className="flex items-center justify-between pl-2">
                  <span className="text-[11px] text-slate-400">
                    {st.tocDepth}
                  </span>
                  <select
                    value={frontmatter.toc_depth}
                    onChange={(e) =>
                      updateField(
                        "toc_depth",
                        Number(e.target.value) as TocDepth
                      )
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
              <h4 className={SUBGROUP_DIVIDER_HEADING_CLASS}>
                {isJa ? "裏表紙" : "Back Cover"}
              </h4>
              <label className="flex cursor-pointer items-center justify-between">
                <span>{st.enableBackCover}</span>
                <input
                  type="checkbox"
                  checked={frontmatter.back_cover}
                  onChange={(e) => updateField("back_cover", e.target.checked)}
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
                      onChange={(e) =>
                        updateField("back_cover_text", e.target.value)
                      }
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
                    onChangeValue={(val) =>
                      updateField("back_cover_image", val)
                    }
                    onError={onNotice}
                  />
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-slate-800 pt-2.5">
              <h4 className={SUBGROUP_HEADING_CLASS}>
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
                onChangeValue={(val) => updateField("logo", val)}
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
                    updateField("logo_position", e.target.value as LogoPosition)
                  }
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                >
                  <option value="cover-and-header">
                    {st.logoPosCoverAndHeader}
                  </option>
                  <option value="cover-only">{st.logoPosCoverOnly}</option>
                  <option value="header-only">{st.logoPosHeaderOnly}</option>
                </select>
              </div>
            </div>
          </div>
        </details>
            ),
          };
          return SETTINGS_SECTION_ORDER.map((sectionId) => (
            <React.Fragment key={sectionId}>
              {sections[sectionId]}
            </React.Fragment>
          ));
        })()}
      </div>
    </aside>
  );
});
