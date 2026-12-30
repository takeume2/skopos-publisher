"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  LayoutTemplate, Palette, ShieldAlert, Type,
  Settings2,
  X,
} from "lucide-react";
import type { SharedAssetSummary } from "@/hooks/useIndexedDbStorage";
import { formatMessage } from "@/lib/i18n";
import {
  getDefaultLineHeight,
  resolveDocumentLang,
} from "@/types/document";
import type {
  DocumentFrontmatter,
  DocumentLang,
  DocumentTheme,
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
  | "confidential";

const SETTINGS_SECTION_ORDER: readonly SettingsSectionId[] = [
  "basic",
  "pageStructure",
  "theme",
  "confidential",
];

const TAB_ICONS = { basic: Type, pageStructure: LayoutTemplate, theme: Palette, confidential: ShieldAlert } as const;
const THEME_LABELS: Record<DocumentTheme, string> = { business: "Business", technical: "Technical", minimal: "Minimal" };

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
  const [activeTab, setActiveTab] = useState<SettingsSectionId>("basic");
  const tabRefs = useRef<Partial<Record<SettingsSectionId, HTMLButtonElement | null>>>({});
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollPositionsRef = useRef<Partial<Record<SettingsSectionId, number>>>({});
  useEffect(() => { if (isOpen && scrollContainerRef.current) scrollContainerRef.current.scrollTop = scrollPositionsRef.current[activeTab] ?? 0; }, [activeTab, isOpen]);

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

  const selectTab = (next: SettingsSectionId) => {
    if (next === activeTab) return;
    if (scrollContainerRef.current) scrollPositionsRef.current[activeTab] = scrollContainerRef.current.scrollTop;
    setActiveTab(next);
  };
  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = SETTINGS_SECTION_ORDER.length;
    const next = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    selectTab(SETTINGS_SECTION_ORDER[next]);
    tabRefs.current[SETTINGS_SECTION_ORDER[next]]?.focus();
  };
  const tabLabels: Record<SettingsSectionId, string> = { basic: st.tabBasic, pageStructure: st.tabPageStructure, theme: st.tabTheme, confidential: st.tabConfidential };
  const isConfidentialActive = frontmatter.confidential_mode !== "none";
  const confLabelText = frontmatter.confidential_label.trim() || "CONFIDENTIAL";
  const confStatusText =
    frontmatter.confidential_mode === "strict"
      ? formatMessage(st.statusConfStrict, { label: confLabelText })
      : frontmatter.confidential_mode === "standard"
        ? formatMessage(st.statusConfStandard, { label: confLabelText })
        : st.statusConfNone;
  const activePageParts = [
    frontmatter.cover ? st.statusPageCover : null,
    frontmatter.toc ? st.statusPageToc : null,
    frontmatter.back_cover ? st.statusPageBackCover : null,
  ].filter((part): part is string => part !== null);
  const statusChips: Array<{ id: string; tab: SettingsSectionId; text: string; highlighted?: boolean }> = [
    { id: "confidential", tab: "confidential", text: confStatusText, highlighted: isConfidentialActive },
    { id: "pageStructure", tab: "pageStructure", text: activePageParts.length > 0 ? activePageParts.join(st.statusPageSeparator) : st.statusPageNone },
    { id: "theme", tab: "theme", text: THEME_LABELS[frontmatter.theme] ?? frontmatter.theme },
    {
      id: "paper",
      tab: "basic",
      text: formatMessage(st.statusPaperFormat, {
        size: frontmatter.page_size,
        orientation: frontmatter.orientation === "landscape" ? st.statusOrientationLandscape : st.statusOrientationPortrait,
      }),
    },
  ];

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

      <div role="tablist" aria-label={st.tabListAria} className="grid grid-cols-4 border-b border-slate-800 bg-slate-900 text-[11px]">
        {SETTINGS_SECTION_ORDER.map((tabId, i) => {
          const isActive = activeTab === tabId, Icon = TAB_ICONS[tabId];
          return (
            <button key={tabId} ref={(el) => { tabRefs.current[tabId] = el; }} id={`settings-tab-${tabId}`} type="button" role="tab" aria-selected={isActive} aria-controls={`settings-tabpanel-${tabId}`} tabIndex={isActive ? 0 : -1} onClick={() => selectTab(tabId)} onKeyDown={(e) => handleTabKeyDown(e, i)} className={`flex flex-col items-center justify-center gap-0.5 border-b-2 px-1 py-2 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 ${isActive ? "border-sky-400 bg-slate-800 text-white" : "border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"}`}>
              <Icon aria-hidden={true} className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-sky-400" : "text-slate-400"}`} />
              <span className="whitespace-nowrap">{tabLabels[tabId]}</span>
            </button>
          );
        })}
      </div>

      <div
        role="group"
        aria-label={st.statusBarAria}
        className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800 bg-slate-900/90 px-3 py-2"
      >
        {statusChips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            data-status-chip={chip.id}
            data-confidential-active={
              chip.id === "confidential" && chip.highlighted ? "true" : undefined
            }
            title={formatMessage(st.statusChipJumpTitle, { tab: tabLabels[chip.tab] })}
            onClick={() => selectTab(chip.tab)}
            className={`max-w-full truncate rounded border px-1.5 py-0.5 text-[10px] leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
              chip.highlighted
                ? "border-amber-500/60 bg-amber-500/15 font-medium text-amber-300 hover:border-amber-400 hover:bg-amber-500/25"
                : chip.id === "confidential"
                  ? "border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                  : "border-slate-700/80 bg-slate-800/80 text-slate-300 hover:border-sky-500/60 hover:bg-slate-800 hover:text-white"
            }`}
          >
            {chip.text}
          </button>
        ))}
      </div>

      <div ref={scrollContainerRef} id={`settings-tabpanel-${activeTab}`} role="tabpanel" aria-labelledby={`settings-tab-${activeTab}`} onScroll={(e) => { scrollPositionsRef.current[activeTab] = e.currentTarget.scrollTop; }} className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] bg-slate-950 p-3 text-xs">
        {(() => {
          const sections: Record<SettingsSectionId, React.ReactNode> = {
            // 1. 基本・用紙設定
            basic: (
              <BasicSettingsSection
                frontmatter={frontmatter}
                skipPrintHeaderFooterNotice={skipPrintHeaderFooterNotice} onChangeSkipPrintHeaderFooterNotice={onChangeSkipPrintHeaderFooterNotice}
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
          return sections[activeTab];
        })()}
      </div>
    </aside>
  );
});
