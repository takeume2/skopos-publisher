"use client";

import React from "react";
import { resolveDocumentLang } from "@/types/document";
import type { ConfidentialMode, DocumentFrontmatter } from "@/types/document";
import { useI18n } from "../I18nProvider";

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

export interface ConfidentialSettingsSectionProps {
  frontmatter: DocumentFrontmatter;
  onUpdateField: <K extends keyof DocumentFrontmatter>(
    key: K,
    value: DocumentFrontmatter[K]
  ) => void;
}

export function ConfidentialSettingsSection({
  frontmatter,
  onUpdateField,
}: ConfidentialSettingsSectionProps) {
  const { locale, dict } = useI18n();
  const st = dict.settings;

  const resolvedDocLang = resolveDocumentLang(frontmatter.lang, locale);
  const confidentialPresets =
    resolvedDocLang === "en"
      ? CONFIDENTIAL_LABEL_PRESETS_EN
      : CONFIDENTIAL_LABEL_PRESETS_JA;

  const isConfidentialActive = frontmatter.confidential_mode !== "none";

  const modeOptions: Array<{
    value: ConfidentialMode;
    label: string;
    desc: string;
  }> = [
    { value: "none", label: st.confNoneLabel, desc: st.confNoneDesc },
    { value: "standard", label: st.confStandardLabel, desc: st.confStandardDesc },
    { value: "strict", label: st.confStrictLabel, desc: st.confStrictDesc },
  ];

  return (
    <div className="space-y-3"
      data-confidential-active={isConfidentialActive ? "true" : undefined}
    >
        <div className="space-y-1.5">
          {modeOptions.map((opt) => {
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
                  onChange={() => onUpdateField("confidential_mode", opt.value)}
                  className="mt-0.5 accent-amber-500"
                />
                <div className="min-w-0">
                  <div className="font-medium text-white">{opt.label}</div>
                  <div className="text-[10px] text-slate-400">{opt.desc}</div>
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
                onChange={(e) => onUpdateField("confidential_label", e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {confidentialPresets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onUpdateField("confidential_label", preset)}
                  className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-slate-700"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
  );
}
