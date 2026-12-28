import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { PageStructureSettingsSection } from "@/components/settings/PageStructureSettingsSection";
import { I18nProvider } from "@/components/I18nProvider";
import { DEFAULT_FRONTMATTER } from "@/types/document";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PageStructureSettingsSection (#313)", () => {
  it("renders expanded by default with summary title, badge, subgroup headings, and auto-sizing back cover textarea", () => {
    const { container } = render(
      <PageStructureSettingsSection
        frontmatter={DEFAULT_FRONTMATTER}
        assets={{}}
        onUpdateField={vi.fn()}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const details = container.querySelector<HTMLDetailsElement>(
      "details.mdpub-settings-details"
    )!;
    expect(details).toBeTruthy();
    expect(details.open).toBe(true);
    expect(
      details.querySelector("summary .mdpub-settings-title")?.textContent?.trim()
    ).toBe("ページ構成（表紙・目次・奥付）");
    expect(
      screen.getByTestId("settings-badge-pageStructure").textContent
    ).toBe("表紙・目次・裏表紙");
    expect(
      Array.from(details.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["表紙", "目次", "裏表紙", "ロゴ"]);

    const backCoverTextarea = container.querySelector("textarea")!;
    expect(backCoverTextarea).toBeTruthy();
    expect(backCoverTextarea.classList.contains("mdpub-auto-textarea")).toBe(
      true
    );
  });

  it("calls onUpdateField when toggling cover, toc, and back_cover checkboxes", () => {
    const onUpdateField = vi.fn();

    render(
      <PageStructureSettingsSection
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          cover: true,
          toc: true,
          back_cover: true,
        }}
        assets={{}}
        onUpdateField={onUpdateField}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const coverCheckbox = screen.getByLabelText("表紙を生成") as HTMLInputElement;
    const tocCheckbox = screen.getByLabelText("目次を自動生成") as HTMLInputElement;
    const backCoverCheckbox = screen.getByLabelText(
      "裏表紙（奥付）を生成"
    ) as HTMLInputElement;

    fireEvent.click(coverCheckbox);
    expect(onUpdateField).toHaveBeenCalledWith("cover", false);

    fireEvent.click(tocCheckbox);
    expect(onUpdateField).toHaveBeenCalledWith("toc", false);

    fireEvent.click(backCoverCheckbox);
    expect(onUpdateField).toHaveBeenCalledWith("back_cover", false);
  });

  it("calls onUpdateField for back_cover_text input, toc_depth, cover_overlay, and logo_position changes", () => {
    const onUpdateField = vi.fn();

    const { container } = render(
      <PageStructureSettingsSection
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          cover: true,
          cover_image: "asset:shared_cover_1",
          cover_overlay: "light-fade",
          toc: true,
          toc_depth: 2,
          back_cover: true,
          back_cover_text: "初期奥付テキスト",
          logo_position: "cover-and-header",
        }}
        assets={{ "asset:shared_cover_1": "data:image/png;base64,AAA=" }}
        onUpdateField={onUpdateField}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.change(screen.getByDisplayValue("初期奥付テキスト"), {
      target: { value: "更新後奥付テキスト" },
    });
    expect(onUpdateField).toHaveBeenCalledWith(
      "back_cover_text",
      "更新後奥付テキスト"
    );

    const logoPositionSelect = screen.getByLabelText(
      "ロゴの配置位置"
    ) as HTMLSelectElement;
    fireEvent.change(logoPositionSelect, { target: { value: "header-only" } });
    expect(onUpdateField).toHaveBeenCalledWith("logo_position", "header-only");

    const selects = Array.from(container.querySelectorAll("select"));
    const overlaySelect = selects.find((s) => s.value === "light-fade")!;
    fireEvent.change(overlaySelect, { target: { value: "dark-fade" } });
    expect(onUpdateField).toHaveBeenCalledWith("cover_overlay", "dark-fade");

    const tocDepthSelect = selects.find((s) => s.value === "2")!;
    fireEvent.change(tocDepthSelect, { target: { value: "3" } });
    expect(onUpdateField).toHaveBeenCalledWith("toc_depth", 3);
  });

  it("renders localized labels and badges in en locale", () => {
    const { container, rerender } = render(
      <I18nProvider locale="en">
        <PageStructureSettingsSection
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            cover: true,
            toc: false,
            back_cover: true,
            logo: "asset:shared_logo_1",
          }}
          assets={{}}
          onUpdateField={vi.fn()}
          onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        />
      </I18nProvider>
    );

    expect(
      container
        .querySelector("summary .mdpub-settings-title")
        ?.textContent?.trim()
    ).toBe("Page Structure (Cover, TOC, Back Cover)");
    expect(
      screen.getByTestId("settings-badge-pageStructure").textContent
    ).toBe("Cover / Back / Logo");
    expect(
      Array.from(container.querySelectorAll("h4")).map((el) =>
        el.textContent?.trim()
      )
    ).toEqual(["Cover", "TOC", "Back Cover", "Logo"]);
    expect(screen.getByLabelText("Logo Position")).toBeTruthy();

    rerender(
      <I18nProvider locale="en">
        <PageStructureSettingsSection
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            cover: false,
            toc: false,
            back_cover: false,
            logo: "",
          }}
          assets={{}}
          onUpdateField={vi.fn()}
          onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        />
      </I18nProvider>
    );

    expect(
      screen.getByTestId("settings-badge-pageStructure").textContent
    ).toBe("None");
  });
});
