import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { BasicSettingsSection } from "@/components/settings/BasicSettingsSection";
import { I18nProvider } from "@/components/I18nProvider";
import { DEFAULT_FRONTMATTER } from "@/types/document";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BasicSettingsSection (#308)", () => {
  it("renders expanded by default with summary title, badge, and auto-sizing title textarea", () => {
    const { container } = render(
      <BasicSettingsSection
        frontmatter={DEFAULT_FRONTMATTER}
        onUpdateField={vi.fn()}
        onChangeDocumentLang={vi.fn()}
      />
    );

    const details = container.querySelector<HTMLDetailsElement>(
      "details.mdpub-settings-details"
    )!;
    expect(details).toBeTruthy();
    expect(details.open).toBe(true);
    expect(
      details.querySelector("summary .mdpub-settings-title")?.textContent?.trim()
    ).toBe("基本・用紙設定");
    expect(screen.getByTestId("settings-badge-basic").textContent).toBe("A4");

    const titleTextarea = container.querySelector("textarea")!;
    expect(titleTextarea.classList.contains("mdpub-auto-textarea")).toBe(true);
    expect(titleTextarea.value).toBe(DEFAULT_FRONTMATTER.title);
  });

  it("calls onUpdateField for title, page_size, and orientation changes and onChangeDocumentLang for lang change", () => {
    const onUpdateField = vi.fn();
    const onChangeDocumentLang = vi.fn();

    const { container } = render(
      <BasicSettingsSection
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          title: "初期タイトル",
          page_size: "A4",
          orientation: "portrait",
        }}
        onUpdateField={onUpdateField}
        onChangeDocumentLang={onChangeDocumentLang}
      />
    );

    fireEvent.change(screen.getByDisplayValue("初期タイトル"), {
      target: { value: "更新後タイトル" },
    });
    expect(onUpdateField).toHaveBeenCalledWith("title", "更新後タイトル");

    const selects = Array.from(container.querySelectorAll("select"));
    expect(selects).toHaveLength(3);

    fireEvent.change(selects[0], { target: { value: "B5" } });
    expect(onUpdateField).toHaveBeenCalledWith("page_size", "B5");

    fireEvent.change(selects[1], { target: { value: "landscape" } });
    expect(onUpdateField).toHaveBeenCalledWith("orientation", "landscape");

    const langSelect = screen.getByLabelText("文書言語") as HTMLSelectElement;
    fireEvent.change(langSelect, { target: { value: "en" } });
    expect(onChangeDocumentLang).toHaveBeenCalledWith("en");
  });

  it("renders landscape badge in ja and en locales", () => {
    const { rerender } = render(
      <I18nProvider locale="ja">
        <BasicSettingsSection
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            page_size: "B5",
            orientation: "landscape",
          }}
          onUpdateField={vi.fn()}
          onChangeDocumentLang={vi.fn()}
        />
      </I18nProvider>
    );
    expect(screen.getByTestId("settings-badge-basic").textContent).toBe(
      "B5 横"
    );

    rerender(
      <I18nProvider locale="en">
        <BasicSettingsSection
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            page_size: "B5",
            orientation: "landscape",
          }}
          onUpdateField={vi.fn()}
          onChangeDocumentLang={vi.fn()}
        />
      </I18nProvider>
    );
    expect(screen.getByTestId("settings-badge-basic").textContent).toBe(
      "B5 Landscape"
    );
    expect(screen.getByLabelText("Document Language")).toBeTruthy();
  });
});
