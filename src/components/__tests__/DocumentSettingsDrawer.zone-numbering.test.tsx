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
  it("does not render zone or legacy page numbering controls in headerFooter section (ja)", () => {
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

    const headerFooterSection = screen
      .getByText("ヘッダー・フッター・ロゴ")
      .closest("details");
    expect(headerFooterSection).toBeTruthy();
    expect(
      within(headerFooterSection!).getByRole("button", { name: "{page}" })
    ).toBeTruthy();
    expect(
      within(headerFooterSection!).getByRole("button", { name: "{pages}" })
    ).toBeTruthy();
    expect(within(headerFooterSection!).getByText("左ヘッダー")).toBeTruthy();
    expect(within(headerFooterSection!).getByText("右フッター")).toBeTruthy();
    expect(
      within(headerFooterSection!).getByText("ロゴの配置位置")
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

    expect(screen.getByText("Header, Footer & Logo")).toBeTruthy();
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
    const headerFooterSection = screen
      .getByText("ヘッダー・フッター・ロゴ")
      .closest("details")!;

    fireEvent.change(within(headerFooterSection).getByDisplayValue("{title}"), {
      target: { value: "{title} - Rev2" },
    });
    const afterHeaderEdit = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterHeaderEdit.header_left).toBe("{title} - Rev2");
    expect(afterHeaderEdit.zone_page_numbering).toEqual(expectedZoneNumbering);
    expect(afterHeaderEdit.frontmatter_page_number).toBe("lower-roman");
    expect(afterHeaderEdit.page_number_mode).toBe("body-reset");
    expect(afterHeaderEdit.body_page_start).toBe(1);

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={afterHeaderEdit}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(
      within(headerFooterSection).getByRole("button", { name: "{page}" })
    );
    const afterChipInsert = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterChipInsert.header_left).toBe("{title} - Rev2 {page}");
    expect(afterChipInsert.zone_page_numbering).toEqual(expectedZoneNumbering);

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={afterChipInsert}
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

    fireEvent.click(screen.getByTitle("カラー・タイポグラフィを標準に戻す"));
    const afterThemeReset = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterThemeReset.primary_color).toBe("");
    expect(afterThemeReset.zone_page_numbering).toEqual(expectedZoneNumbering);

    const serialized = updateMarkdownFrontmatter(parsed.body, afterThemeReset);
    expect(serialized).toContain("zone_page_numbering:");
    const reparsed = parseMarkdownDocument(serialized);
    expect(reparsed.frontmatter.zone_page_numbering).toEqual(expectedZoneNumbering);
    expect(reparsed.frontmatter.header_left).toBe("{title} - Rev2 {page}");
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
    const headerFooterSection = screen
      .getByText("ヘッダー・フッター・ロゴ")
      .closest("details")!;
    fireEvent.change(
      within(headerFooterSection).getByDisplayValue("{page} / {pages}"),
      { target: { value: "{page}" } }
    );
    const afterDocBEdit = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterDocBEdit.footer_right).toBe("{page}");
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
      within(headerFooterSection).getByDisplayValue("{page} / {pages}"),
      { target: { value: "P.{page}" } }
    );
    const afterDocAEdit = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterDocAEdit.footer_right).toBe("P.{page}");
    expect(afterDocAEdit.zone_page_numbering).toEqual(docA.zone_page_numbering);
  });
});
