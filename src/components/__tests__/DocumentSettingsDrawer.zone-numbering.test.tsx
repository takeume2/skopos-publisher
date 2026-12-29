import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { DocumentSettingsDrawer } from "@/components/DocumentSettingsDrawer";
import { I18nProvider } from "@/components/I18nProvider";
import {
  parseMarkdownDocument,
  updateMarkdownFrontmatter,
} from "@/lib/frontmatter";
import { DEFAULT_FRONTMATTER, type DocumentFrontmatter } from "@/types/document";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderDrawer(
  frontmatter: DocumentFrontmatter,
  onChangeFrontmatter = vi.fn()
) {
  return {
    onChangeFrontmatter,
    ...render(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={frontmatter}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    ),
  };
}

describe("DocumentSettingsDrawer zone page numbering removal and YAML preservation (#261)", () => {
  it("does not render zone or legacy page numbering controls in settings drawer (ja)", () => {
    const { container } = renderDrawer({
      ...DEFAULT_FRONTMATTER,
      zone_page_numbering: {
        front: { style: "decimal", prefix: "F-" },
        main: { startMode: "continue" },
        back: { style: "lower-roman", startMode: "restart", prefix: "A-" },
      },
    });

    expect(container.querySelector("#zone-front-style")).toBeNull();
    expect(container.querySelector("#zone-front-start-mode")).toBeNull();
    expect(container.querySelector("#zone-front-prefix")).toBeNull();
    expect(container.querySelector("#zone-main-style")).toBeNull();
    expect(container.querySelector("#zone-main-start-mode")).toBeNull();
    expect(container.querySelector("#zone-main-prefix")).toBeNull();
    expect(container.querySelector("#zone-back-style")).toBeNull();
    expect(container.querySelector("#zone-back-start-mode")).toBeNull();
    expect(container.querySelector("#zone-back-prefix")).toBeNull();

    expect(container.querySelector("#frontmatter-page-number-select")).toBeNull();
    expect(container.querySelector("#page-number-mode-select")).toBeNull();
    expect(container.querySelector("#body-page-start-input")).toBeNull();

    expect(screen.queryByText("ゾーン別ページ番号")).toBeNull();
    expect(screen.queryByText("ページ番号制御（表紙は非表示）")).toBeNull();
    expect(screen.queryByLabelText("前付けのページ番号形式")).toBeNull();
    expect(screen.queryByLabelText("本文の番号開始方法")).toBeNull();
    expect(screen.queryByLabelText("後付けのプレフィックス")).toBeNull();

    expect(screen.queryByText("ヘッダー・フッター・ロゴ")).toBeNull();
    expect(screen.queryByRole("button", { name: "{page}" })).toBeNull();
    expect(screen.queryByRole("button", { name: "{pages}" })).toBeNull();
    expect(screen.queryByText("左ヘッダー")).toBeNull();
    expect(screen.queryByText("右フッター")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "構成" }));
    const pageStructureSection = screen.getByRole("tabpanel", { name: "構成" });
    expect(pageStructureSection).toBeTruthy();
    expect(
      within(pageStructureSection).getByText("ロゴ画像（ブラウザ内保存）")
    ).toBeTruthy();
    expect(
      within(pageStructureSection).getByText("ロゴの配置位置")
    ).toBeTruthy();
  });

  it("does not render zone page numbering controls when locale is en", () => {
    const { container } = render(
      <I18nProvider locale="en">
        <DocumentSettingsDrawer
          isOpen={true}
          onClose={vi.fn()}
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            zone_page_numbering: {
              front: { style: "none" },
              back: { startMode: "restart", prefix: "A-" },
            },
          }}
          assets={{}}
          onChangeFrontmatter={vi.fn()}
          onSaveAsset={vi.fn().mockResolvedValue(undefined)}
          onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
        />
      </I18nProvider>
    );

    expect(screen.queryByText("Header, Footer & Logo")).toBeNull();
    const pagesTab = screen.getByRole("tab", { name: "Pages" });
    expect(pagesTab).toBeTruthy();
    fireEvent.click(pagesTab);
    expect(screen.getByText("Logo Position")).toBeTruthy();
    expect(screen.queryByText("Zone Page Numbering")).toBeNull();
    expect(screen.queryByText("Page Numbering (Cover Unnumbered)")).toBeNull();
    expect(screen.queryByLabelText("Frontmatter page number style")).toBeNull();
    expect(screen.queryByLabelText("Mainmatter numbering start")).toBeNull();
    expect(screen.queryByLabelText("Backmatter prefix")).toBeNull();
    expect(container.querySelector('[id^="zone-"]')).toBeNull();
  });

  it("preserves YAML zone_page_numbering without mutation across drawer edits and YAML round-trip", () => {
    const sourceMd = `---
title: "仕様書"
primary_color: "#1e3a8a"
header_left: "{title} - Custom"
footer_right: "P.{page} / {pages}"
zone_page_numbering:
  front:
    style: decimal
    prefix: "F-"
  main:
    startMode: continue
  back:
    style: lower-roman
    startMode: restart
    prefix: "A-"
---

# 本文
`;
    const parsed = parseMarkdownDocument(sourceMd);
    const expectedZoneNumbering = {
      front: { style: "decimal" as const, prefix: "F-" },
      main: { startMode: "continue" as const },
      back: {
        style: "lower-roman" as const,
        startMode: "restart" as const,
        prefix: "A-",
      },
    };
    expect(parsed.frontmatter.zone_page_numbering).toEqual(expectedZoneNumbering);

    const onChangeFrontmatter = vi.fn();
    const { rerender } = renderDrawer(parsed.frontmatter, onChangeFrontmatter);
    fireEvent.click(screen.getByRole("tab", { name: "構成" }));
    const pageStructureSection = screen.getByRole("tabpanel", { name: "構成" });

    fireEvent.change(
      within(pageStructureSection).getByLabelText("ロゴの配置位置"),
      { target: { value: "cover-only" } }
    );
    const afterLogoPosEdit = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterLogoPosEdit.logo_position).toBe("cover-only");
    expect(afterLogoPosEdit.header_left).toBe("{title} - Custom");
    expect(afterLogoPosEdit.footer_right).toBe("P.{page} / {pages}");
    expect(afterLogoPosEdit.zone_page_numbering).toEqual(expectedZoneNumbering);
    expect(afterLogoPosEdit.frontmatter_page_number).toBe("lower-roman");
    expect(afterLogoPosEdit.page_number_mode).toBe("body-reset");
    expect(afterLogoPosEdit.body_page_start).toBe(1);

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={afterLogoPosEdit}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("tab", { name: "基本" }));
    fireEvent.change(screen.getByDisplayValue("仕様書"), {
      target: { value: "仕様書 Rev2" },
    });
    const afterTitleEdit = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterTitleEdit.title).toBe("仕様書 Rev2");
    expect(afterTitleEdit.zone_page_numbering).toEqual(expectedZoneNumbering);

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={afterTitleEdit}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.change(screen.getByLabelText("文書言語"), {
      target: { value: "en" },
    });
    const afterLangChange = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterLangChange.lang).toBe("en");
    expect(afterLangChange.zone_page_numbering).toEqual(expectedZoneNumbering);

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={afterLangChange}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("tab", { name: "テーマ" }));
    fireEvent.click(screen.getByTitle("カラー・タイポグラフィを標準に戻す"));
    const afterThemeReset = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterThemeReset.primary_color).toBe("");
    expect(afterThemeReset.zone_page_numbering).toEqual(expectedZoneNumbering);

    const serialized = updateMarkdownFrontmatter(parsed.body, afterThemeReset);
    expect(serialized).toContain("zone_page_numbering:");
    const reparsed = parseMarkdownDocument(serialized);
    expect(reparsed.frontmatter.zone_page_numbering).toEqual(expectedZoneNumbering);
    expect(reparsed.frontmatter.logo_position).toBe("cover-only");
    expect(reparsed.frontmatter.header_left).toBe("{title} - Custom");
    expect(reparsed.frontmatter.footer_right).toBe("P.{page} / {pages}");
  });

  it("preserves legacy page numbering frontmatter fields without synthesizing zone_page_numbering", () => {
    const onChangeFrontmatter = vi.fn();
    renderDrawer(
      {
        ...DEFAULT_FRONTMATTER,
        frontmatter_page_number: "none",
        page_number_mode: "continuous",
        body_page_start: 4,
      },
      onChangeFrontmatter
    );

    fireEvent.click(screen.getByRole("tab", { name: "テーマ" }));
    fireEvent.change(screen.getByLabelText("見出し自動番号付け"), {
      target: { value: "decimal" },
    });
    const nextFm = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(nextFm.heading_numbering).toBe("decimal");
    expect(nextFm.frontmatter_page_number).toBe("none");
    expect(nextFm.page_number_mode).toBe("continuous");
    expect(nextFm.body_page_start).toBe(4);
    expect(nextFm.zone_page_numbering).toBeUndefined();
    expect("zone_page_numbering" in nextFm).toBe(false);
  });

  it("keeps zone controls hidden and isolates zone_page_numbering when switching between documents", () => {
    const docA: DocumentFrontmatter = {
      ...DEFAULT_FRONTMATTER,
      title: "Doc A",
      zone_page_numbering: {
        front: { style: "decimal", prefix: "F-" },
        back: { startMode: "restart", prefix: "A-" },
      },
    };
    const docB: DocumentFrontmatter = {
      ...DEFAULT_FRONTMATTER,
      title: "Doc B (legacy)",
    };

    const onChangeFrontmatter = vi.fn();
    const { container, rerender } = renderDrawer(docA, onChangeFrontmatter);
    expect(container.querySelector('[id^="zone-"]')).toBeNull();

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={docB}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );
    fireEvent.click(screen.getByRole("tab", { name: "構成" }));
    const pageStructureSection = screen.getByRole("tabpanel", { name: "構成" });
    fireEvent.change(
      within(pageStructureSection).getByLabelText("ロゴの配置位置"),
      { target: { value: "cover-only" } }
    );
    const afterDocBEdit = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterDocBEdit.logo_position).toBe("cover-only");
    expect(afterDocBEdit.footer_right).toBe("{page} / {pages}");
    expect(afterDocBEdit.zone_page_numbering).toBeUndefined();
    expect("zone_page_numbering" in afterDocBEdit).toBe(false);

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={docA}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );
    fireEvent.change(
      within(pageStructureSection).getByLabelText("ロゴの配置位置"),
      { target: { value: "header-only" } }
    );
    const afterDocAEdit = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterDocAEdit.logo_position).toBe("header-only");
    expect(afterDocAEdit.zone_page_numbering).toEqual(docA.zone_page_numbering);
  });
});
