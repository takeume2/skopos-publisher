"use client";

import React from "react";
import {
  ChevronRight,
  FileDown,
  Settings2,
  X,
} from "lucide-react";
import type { SharedAssetSummary } from "@/hooks/useIndexedDbStorage";
import {
  getDefaultLineHeight,
  resolveDocumentLang,
} from "@/types/document";
import type {
  DocumentFrontmatter,
  DocumentLang,
} from "@/types/document";
import { useI18n } from "./I18nProvider";
import { BasicSettingsSection } from "./settings/BasicSettingsSection";
import { ConfidentialSettingsSection } from "./settings/ConfidentialSettingsSection";
import { PageStructureSettingsSection } from "./settings/PageStructureSettingsSection";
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

  const isJa = locale !== "en";
  const filenameBadge = skipPrintHeaderFooterNotice
    ? isJa
      ? "注意スキップ"
      : "Notice Off"
    : isJa
      ? "注意喚起 ON"
      : "Notice On";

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
              <ConfidentialSettingsSection
                frontmatter={frontmatter}
                onUpdateField={updateField}
              />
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
              <PageStructureSettingsSection
                frontmatter={frontmatter}
                assets={assets}
                sharedAssets={sharedAssets}
                onUpdateField={updateField}
                onSaveAsset={onSaveAsset}
                onNotice={onNotice}
              />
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
