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

describe("BasicSettingsSection (#308, #309)", () => {
  it("renders content directly without details wrapper, includes auto-sizing title textarea, and integrates print notice checkbox", () => {
    const onChangeSkipPrintHeaderFooterNotice = vi.fn();
    const { container, rerender } = render(
      <BasicSettingsSection
        frontmatter={DEFAULT_FRONTMATTER}
        onUpdateField={vi.fn()}
        onChangeDocumentLang={vi.fn()}
        skipPrintHeaderFooterNotice={false}
        onChangeSkipPrintHeaderFooterNotice={
          onChangeSkipPrintHeaderFooterNotice
        }
      />
    );

    expect(container.querySelector("details")).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    expect(
      Array.from(container.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["文書メタデータ", "用紙・印刷設定"]);

    const titleTextarea = container.querySelector("textarea")!;
    expect(titleTextarea.classList.contains("mdpub-auto-textarea")).toBe(true);
    expect(titleTextarea.value).toBe(DEFAULT_FRONTMATTER.title);

    const printNoticeCheckbox = screen.getByLabelText(
      "印刷前にヘッダー／フッター無効化の注意喚起を表示する"
    ) as HTMLInputElement;
    expect(printNoticeCheckbox.checked).toBe(true);
    fireEvent.click(printNoticeCheckbox);
    expect(onChangeSkipPrintHeaderFooterNotice).toHaveBeenCalledWith(true);

    rerender(
      <BasicSettingsSection
        frontmatter={DEFAULT_FRONTMATTER}
        onUpdateField={vi.fn()}
        onChangeDocumentLang={vi.fn()}
        skipPrintHeaderFooterNotice={true}
        onChangeSkipPrintHeaderFooterNotice={
          onChangeSkipPrintHeaderFooterNotice
        }
      />
    );
    expect(
      (
        screen.getByLabelText(
          "印刷前にヘッダー／フッター無効化の注意喚起を表示する"
        ) as HTMLInputElement
      ).checked
    ).toBe(false);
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

    expect(
      screen.queryByLabelText(
        "印刷前にヘッダー／フッター無効化の注意喚起を表示する"
      )
    ).toBeNull();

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

  it("renders localized labels in ja and en locales", () => {
    const { container, rerender } = render(
      <I18nProvider locale="ja">
        <BasicSettingsSection
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            page_size: "B5",
            orientation: "landscape",
          }}
          onUpdateField={vi.fn()}
          onChangeDocumentLang={vi.fn()}
          skipPrintHeaderFooterNotice={false}
          onChangeSkipPrintHeaderFooterNotice={vi.fn()}
        />
      </I18nProvider>
    );
    expect(
      Array.from(container.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["文書メタデータ", "用紙・印刷設定"]);
    expect(screen.getByLabelText("文書言語")).toBeTruthy();
    expect(
      screen.getByLabelText(
        "印刷前にヘッダー／フッター無効化の注意喚起を表示する"
      )
    ).toBeTruthy();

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
          skipPrintHeaderFooterNotice={false}
          onChangeSkipPrintHeaderFooterNotice={vi.fn()}
        />
      </I18nProvider>
    );
    expect(
      Array.from(container.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["Document Metadata", "Page & Print Settings"]);
    expect(screen.getByLabelText("Document Language")).toBeTruthy();
    expect(
      screen.getByLabelText(
        "Show browser header/footer reminder before printing"
      )
    ).toBeTruthy();
  });
});
