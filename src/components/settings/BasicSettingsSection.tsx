"use client";

import React from "react";
import type {
  DocumentFrontmatter,
  PageOrientation,
  PageSize,
} from "@/types/document";
import { useI18n } from "../I18nProvider";

export interface BasicSettingsSectionProps {
  frontmatter: DocumentFrontmatter;
  onUpdateField: <K extends keyof DocumentFrontmatter>(
    key: K,
    value: DocumentFrontmatter[K]
  ) => void;
  onChangeDocumentLang: (rawValue: string) => void;
  skipPrintHeaderFooterNotice?: boolean;
  onChangeSkipPrintHeaderFooterNotice?: (skip: boolean) => void;
}

export function BasicSettingsSection({
  frontmatter,
  onUpdateField,
  onChangeDocumentLang,
  skipPrintHeaderFooterNotice = false, onChangeSkipPrintHeaderFooterNotice,
}: BasicSettingsSectionProps) {
  const { dict } = useI18n();
  const st = dict.settings;

  return (
    <div className="space-y-3">
        <h4 className="text-[11px] font-medium text-slate-400">
          {st.subheadingDocMetadata}
        </h4>
        <div>
          <label className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
            <span>{st.fieldTitle}</span>
            <span className="text-[10px] text-slate-500">
              {st.fieldTitleHint}
            </span>
          </label>
          <textarea
            rows={2}
            value={frontmatter.title}
            onChange={(e) => onUpdateField("title", e.target.value)}
            className="mdpub-auto-textarea w-full resize-y rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs leading-relaxed text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] text-slate-400">
            {st.fieldSubtitle}
          </label>
          <input
            type="text"
            value={frontmatter.subtitle}
            onChange={(e) => onUpdateField("subtitle", e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              {st.fieldAuthor}
            </label>
            <input
              type="text"
              value={frontmatter.author}
              onChange={(e) => onUpdateField("author", e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              {st.fieldDate}
            </label>
            <input
              type="text"
              value={frontmatter.date}
              onChange={(e) => onUpdateField("date", e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[11px] text-slate-400">
            {st.fieldRecipient}
          </label>
          <input
            type="text"
            placeholder={st.fieldRecipientPlaceholder}
            value={frontmatter.recipient}
            onChange={(e) => onUpdateField("recipient", e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          />
        </div>

        <h4 className="border-t border-slate-800 pt-2.5 text-[11px] font-medium text-slate-400">
          {st.subheadingPaperPrint}
        </h4>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              {st.fieldPageSize}
            </label>
            <select
              value={frontmatter.page_size}
              onChange={(e) =>
                onUpdateField("page_size", e.target.value as PageSize)
              }
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <option value="A4">A4 (210×297mm)</option>
              <option value="A5">A5 (148×210mm)</option>
              <option value="B5">B5 (182×257mm)</option>
              <option value="Letter">Letter</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              {st.fieldOrientation}
            </label>
            <select
              value={frontmatter.orientation}
              onChange={(e) =>
                onUpdateField(
                  "orientation",
                  e.target.value as PageOrientation
                )
              }
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <option value="portrait">{st.orientationPortrait}</option>
              <option value="landscape">{st.orientationLandscape}</option>
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="doc-lang-select"
            className="mb-1 block text-[11px] text-slate-400"
          >
            {st.fieldDocumentLang}
          </label>
          <select
            id="doc-lang-select"
            value={frontmatter.lang ?? ""}
            onChange={(e) => onChangeDocumentLang(e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <option value="">{st.documentLangAuto}</option>
            <option value="ja">{st.documentLangJa}</option>
            <option value="en">{st.documentLangEn}</option>
          </select>
        </div>

        {onChangeSkipPrintHeaderFooterNotice && (
          <label className="flex cursor-pointer items-start gap-2 border-t border-slate-800 pt-3 text-[11px] text-slate-300">
            <input type="checkbox" checked={!skipPrintHeaderFooterNotice} onChange={(e) => onChangeSkipPrintHeaderFooterNotice(!e.target.checked)} className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-600 bg-slate-900 accent-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400" />
            <span className="leading-relaxed">{st.togglePrintNotice}</span>
          </label>
        )}
      </div>
  );
}
