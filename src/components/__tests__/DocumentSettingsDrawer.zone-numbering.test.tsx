import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { DocumentSettingsDrawer } from "@/components/DocumentSettingsDrawer";
import { I18nProvider } from "@/components/I18nProvider";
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

describe("DocumentSettingsDrawer zone page numbering (#161)", () => {
  it("displays Part 2 defaults for legacy documents without zone_page_numbering", () => {
    renderDrawer(DEFAULT_FRONTMATTER);

    expect(
      (screen.getByLabelText("前付けのページ番号形式") as HTMLSelectElement).value
    ).toBe("lower-roman");
    expect(
      (screen.getByLabelText("前付けの番号開始方法") as HTMLSelectElement).value
    ).toBe("restart");
    expect(
      (screen.getByLabelText("前付けのプレフィックス") as HTMLInputElement).value
    ).toBe("");

    expect(
      (screen.getByLabelText("本文のページ番号形式") as HTMLSelectElement).value
    ).toBe("decimal");
    expect(
      (screen.getByLabelText("本文の番号開始方法") as HTMLSelectElement).value
    ).toBe("restart");
    expect(
      (screen.getByLabelText("本文のプレフィックス") as HTMLInputElement).value
    ).toBe("");

    expect(
      (screen.getByLabelText("後付けのページ番号形式") as HTMLSelectElement).value
    ).toBe("decimal");
    expect(
      (screen.getByLabelText("後付けの番号開始方法") as HTMLSelectElement).value
    ).toBe("continue");
    expect(
      (screen.getByLabelText("後付けのプレフィックス") as HTMLInputElement).value
    ).toBe("");
  });

  it("updates style, startMode, and prefix per zone and omits zone_page_numbering when restored to defaults", () => {
    const onChangeFrontmatter = vi.fn();
    const { rerender } = renderDrawer(DEFAULT_FRONTMATTER, onChangeFrontmatter);

    fireEvent.change(screen.getByLabelText("前付けのページ番号形式"), {
      target: { value: "none" },
    });
    expect(onChangeFrontmatter).toHaveBeenLastCalledWith(
      expect.objectContaining({
        zone_page_numbering: { front: { style: "none" } },
      })
    );

    const afterFrontStyle = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={afterFrontStyle}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.change(screen.getByLabelText("後付けの番号開始方法"), {
      target: { value: "restart" },
    });
    const afterBackRestart = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterBackRestart.zone_page_numbering).toEqual({
      front: { style: "none" },
      back: { startMode: "restart" },
    });

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={afterBackRestart}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.change(screen.getByLabelText("後付けのプレフィックス"), {
      target: { value: "A-" },
    });
    const afterBackPrefix = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(afterBackPrefix.zone_page_numbering).toEqual({
      front: { style: "none" },
      back: { startMode: "restart", prefix: "A-" },
    });

    // Reverting single override back to default removes zone_page_numbering cleanly
    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          zone_page_numbering: { front: { style: "none" } },
        }}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );
    fireEvent.change(screen.getByLabelText("前付けのページ番号形式"), {
      target: { value: "lower-roman" },
    });
    const reverted = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(reverted.zone_page_numbering).toBeUndefined();
    expect("zone_page_numbering" in reverted).toBe(false);
  });

  it("reflects the active document settings when switching between documents without stale values", () => {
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

    const { rerender } = renderDrawer(docA);
    expect(
      (screen.getByLabelText("前付けのページ番号形式") as HTMLSelectElement).value
    ).toBe("decimal");
    expect(
      (screen.getByLabelText("前付けのプレフィックス") as HTMLInputElement).value
    ).toBe("F-");
    expect(
      (screen.getByLabelText("後付けの番号開始方法") as HTMLSelectElement).value
    ).toBe("restart");
    expect(
      (screen.getByLabelText("後付けのプレフィックス") as HTMLInputElement).value
    ).toBe("A-");

    // Switch to Doc B (no zone_page_numbering)
    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={docB}
        assets={{}}
        onChangeFrontmatter={vi.fn()}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(
      (screen.getByLabelText("前付けのページ番号形式") as HTMLSelectElement).value
    ).toBe("lower-roman");
    expect(
      (screen.getByLabelText("前付けのプレフィックス") as HTMLInputElement).value
    ).toBe("");
    expect(
      (screen.getByLabelText("後付けの番号開始方法") as HTMLSelectElement).value
    ).toBe("continue");
    expect(
      (screen.getByLabelText("後付けのプレフィックス") as HTMLInputElement).value
    ).toBe("");
  });

  it("renders English labels when locale is en", () => {
    render(
      <I18nProvider locale="en">
        <DocumentSettingsDrawer
          isOpen={true}
          onClose={vi.fn()}
          frontmatter={DEFAULT_FRONTMATTER}
          assets={{}}
          onChangeFrontmatter={vi.fn()}
          onSaveAsset={vi.fn().mockResolvedValue(undefined)}
          onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
        />
      </I18nProvider>
    );

    expect(screen.getByText("Zone Page Numbering")).toBeTruthy();
    expect(screen.getByLabelText("Frontmatter page number style")).toBeTruthy();
    expect(screen.getByLabelText("Mainmatter numbering start")).toBeTruthy();
    expect(screen.getByLabelText("Backmatter prefix")).toBeTruthy();
  });

  it("renders only the unified zone page numbering controls without legacy controls (#175)", () => {
    const { container } = renderDrawer(DEFAULT_FRONTMATTER);

    expect(container.querySelector("#frontmatter-page-number-select")).toBeNull();
    expect(container.querySelector("#page-number-mode-select")).toBeNull();
    expect(container.querySelector("#body-page-start-input")).toBeNull();
    expect(screen.queryByText("ページ番号制御（表紙は非表示）")).toBeNull();
    expect(screen.getByText("ゾーン別ページ番号")).toBeTruthy();
  });

  it("migrates legacy frontmatter props on display and syncs legacy fields when updated (#175)", () => {
    const onChangeFrontmatter = vi.fn();
    const { rerender } = renderDrawer(
      {
        ...DEFAULT_FRONTMATTER,
        frontmatter_page_number: "none",
        page_number_mode: "continuous",
        body_page_start: 4,
      },
      onChangeFrontmatter
    );

    expect(
      (screen.getByLabelText("前付けのページ番号形式") as HTMLSelectElement).value
    ).toBe("none");
    expect(
      (screen.getByLabelText("本文の番号開始方法") as HTMLSelectElement).value
    ).toBe("continue");

    fireEvent.change(screen.getByLabelText("前付けのページ番号形式"), {
      target: { value: "lower-roman" },
    });
    const nextFm = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(nextFm.frontmatter_page_number).toBe("lower-roman");
    expect(nextFm.page_number_mode).toBe("continuous");
    expect(nextFm.body_page_start).toBe(4);
    expect(nextFm.zone_page_numbering).toEqual({
      front: { start: 4 },
      main: { startMode: "continue", start: 4 },
    });

    rerender(
      <DocumentSettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          frontmatter_page_number: "none",
          page_number_mode: "body-reset",
          body_page_start: 1,
        }}
        assets={{}}
        onChangeFrontmatter={onChangeFrontmatter}
        onSaveAsset={vi.fn().mockResolvedValue(undefined)}
        onRemoveAsset={vi.fn().mockResolvedValue(undefined)}
      />
    );
    fireEvent.change(screen.getByLabelText("前付けのページ番号形式"), {
      target: { value: "lower-roman" },
    });
    const revertedToDefault = onChangeFrontmatter.mock.calls.at(-1)![0] as DocumentFrontmatter;
    expect(revertedToDefault.zone_page_numbering).toBeUndefined();
    expect(revertedToDefault.frontmatter_page_number).toBe("lower-roman");
    expect(revertedToDefault.page_number_mode).toBe("body-reset");
    expect(revertedToDefault.body_page_start).toBe(1);
  });
});
