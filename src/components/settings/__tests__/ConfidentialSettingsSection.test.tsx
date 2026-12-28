import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ConfidentialSettingsSection } from "@/components/settings/ConfidentialSettingsSection";
import { I18nProvider } from "@/components/I18nProvider";
import { DEFAULT_FRONTMATTER } from "@/types/document";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ConfidentialSettingsSection (#313)", () => {
  it("renders collapsed by default in none mode with neutral badge and hides label input and presets", () => {
    const { container } = render(
      <ConfidentialSettingsSection
        frontmatter={{ ...DEFAULT_FRONTMATTER, confidential_mode: "none" }}
        onUpdateField={vi.fn()}
      />
    );

    const details = container.querySelector<HTMLDetailsElement>(
      "details.mdpub-settings-details"
    )!;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(details.getAttribute("data-confidential-active")).toBeNull();
    expect(
      details.querySelector("summary .mdpub-settings-title")?.textContent?.trim()
    ).toBe("機密表示・透かし設定");

    const badge = screen.getByTestId("settings-badge-confidential");
    expect(badge.textContent).toBe("なし");
    expect(badge.classList.contains("text-slate-300")).toBe(true);
    expect(container.querySelector('input[type="text"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "社外秘" })).toBeNull();
  });

  it("calls onUpdateField when switching confidential_mode radios", () => {
    const onUpdateField = vi.fn();

    render(
      <ConfidentialSettingsSection
        frontmatter={{ ...DEFAULT_FRONTMATTER, confidential_mode: "none" }}
        onUpdateField={onUpdateField}
      />
    );

    fireEvent.click(screen.getByLabelText(/2\. 標準モード/));
    expect(onUpdateField).toHaveBeenCalledWith("confidential_mode", "standard");

    fireEvent.click(screen.getByLabelText(/3\. 厳格モード/));
    expect(onUpdateField).toHaveBeenCalledWith("confidential_mode", "strict");
  });

  it("renders label input and Japanese presets in standard and strict modes and calls onUpdateField on edit and preset click", () => {
    const onUpdateField = vi.fn();

    const { container, rerender } = render(
      <ConfidentialSettingsSection
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          confidential_mode: "standard",
          confidential_label: "CONFIDENTIAL",
        }}
        onUpdateField={onUpdateField}
      />
    );

    const details = container.querySelector<HTMLDetailsElement>(
      "details.mdpub-settings-details"
    )!;
    expect(details.getAttribute("data-confidential-active")).toBe("true");
    const standardBadge = screen.getByTestId("settings-badge-confidential");
    expect(standardBadge.textContent).toBe("標準");
    expect(standardBadge.classList.contains("text-amber-300")).toBe(true);

    const labelInput = screen.getByDisplayValue(
      "CONFIDENTIAL"
    ) as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: "関係者限り" } });
    expect(onUpdateField).toHaveBeenCalledWith("confidential_label", "関係者限り");

    fireEvent.click(screen.getByRole("button", { name: "社外秘" }));
    expect(onUpdateField).toHaveBeenCalledWith("confidential_label", "社外秘");

    rerender(
      <ConfidentialSettingsSection
        frontmatter={{
          ...DEFAULT_FRONTMATTER,
          confidential_mode: "strict",
          confidential_label: "社外秘",
        }}
        onUpdateField={onUpdateField}
      />
    );

    expect(screen.getByTestId("settings-badge-confidential").textContent).toBe(
      "厳格"
    );
    fireEvent.click(screen.getByRole("button", { name: "極秘" }));
    expect(onUpdateField).toHaveBeenCalledWith("confidential_label", "極秘");
  });

  it("renders English badges and presets when locale is en", () => {
    const onUpdateField = vi.fn();

    const { container } = render(
      <I18nProvider locale="en">
        <ConfidentialSettingsSection
          frontmatter={{
            ...DEFAULT_FRONTMATTER,
            confidential_mode: "strict",
            confidential_label: "CONFIDENTIAL",
          }}
          onUpdateField={onUpdateField}
        />
      </I18nProvider>
    );

    expect(
      container
        .querySelector("summary .mdpub-settings-title")
        ?.textContent?.trim()
    ).toBe("Confidentiality & Watermark");
    expect(screen.getByTestId("settings-badge-confidential").textContent).toBe(
      "Strict"
    );

    fireEvent.click(screen.getByRole("button", { name: "INTERNAL USE ONLY" }));
    expect(onUpdateField).toHaveBeenCalledWith(
      "confidential_label",
      "INTERNAL USE ONLY"
    );
    expect(screen.getByRole("button", { name: "RESTRICTED" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "DRAFT" })).toBeTruthy();
  });
});
