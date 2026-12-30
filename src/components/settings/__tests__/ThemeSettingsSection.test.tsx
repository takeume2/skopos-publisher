import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ThemeSettingsSection } from "@/components/settings/ThemeSettingsSection";
import { I18nProvider } from "@/components/I18nProvider";
import { DEFAULT_FRONTMATTER } from "@/types/document";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ThemeSettingsSection (#312, #309)", () => {
  it("renders content directly without details wrapper, includes subgroup headings and theme cards", () => {
    const { container } = render(
      <ThemeSettingsSection
        frontmatter={DEFAULT_FRONTMATTER}
        onUpdateField={vi.fn()}
        onResetThemeCustomization={vi.fn()}
      />
    );

    expect(container.querySelector("details")).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    expect(
      Array.from(container.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["テーマ選択", "カラー・見出し", "タイポグラフィ"]);

    const businessButton = screen.getByRole("button", { name: /Business/ });
    expect(businessButton).toBeTruthy();
    expect(businessButton.classList.contains("border-sky-500")).toBe(true);
    expect(screen.getByRole("button", { name: /Technical/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Minimal/ })).toBeTruthy();
  });

  it("calls onUpdateField when clicking theme cards and calls onResetThemeCustomization on reset click", () => {
    const onUpdateField = vi.fn();
    const onResetThemeCustomization = vi.fn();

    render(
      <ThemeSettingsSection
        frontmatter={DEFAULT_FRONTMATTER}
        onUpdateField={onUpdateField}
        onResetThemeCustomization={onResetThemeCustomization}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Technical/ }));
    expect(onUpdateField).toHaveBeenCalledWith("theme", "technical");

    fireEvent.click(screen.getByRole("button", { name: /Minimal/ }));
    expect(onUpdateField).toHaveBeenCalledWith("theme", "minimal");

    fireEvent.click(screen.getByTitle("カラー・タイポグラフィを標準に戻す"));
    expect(onResetThemeCustomization).toHaveBeenCalledTimes(1);
  });

  it("calls onUpdateField for heading numbering and font size changes", () => {
    const onUpdateField = vi.fn();

    const { container } = render(
      <ThemeSettingsSection
        frontmatter={DEFAULT_FRONTMATTER}
        onUpdateField={onUpdateField}
        onResetThemeCustomization={vi.fn()}
      />
    );

    const headingNumberingSelect = screen.getByLabelText(
      "見出し自動番号付け"
    ) as HTMLSelectElement;
    fireEvent.change(headingNumberingSelect, { target: { value: "decimal" } });
    expect(onUpdateField).toHaveBeenCalledWith("heading_numbering", "decimal");

    fireEvent.change(headingNumberingSelect, {
      target: { value: "chapter-section" },
    });
    expect(onUpdateField).toHaveBeenCalledWith(
      "heading_numbering",
      "chapter-section"
    );

    const rangeInputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="range"]')
    );
    expect(rangeInputs).toHaveLength(2);

    fireEvent.change(rangeInputs[0], { target: { value: "11" } });
    expect(onUpdateField).toHaveBeenCalledWith("font_size", 11);

    fireEvent.change(rangeInputs[1], { target: { value: "1.8" } });
    expect(onUpdateField).toHaveBeenCalledWith("line_height", 1.8);
  });

  it("renders localized labels and selected theme highlight in en locale", () => {
    const { container } = render(
      <I18nProvider locale="en">
        <ThemeSettingsSection
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            theme: "technical",
          }}
          onUpdateField={vi.fn()}
          onResetThemeCustomization={vi.fn()}
        />
      </I18nProvider>
    );

    expect(
      Array.from(container.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["Theme Selection", "Colors & Headings", "Typography"]);
    expect(
      screen
        .getByRole("button", { name: /Technical/ })
        .classList.contains("border-sky-500")
    ).toBe(true);
    expect(screen.getByLabelText("Heading Numbering")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset" })).toBeTruthy();
  });
});
