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

describe("ConfidentialSettingsSection (#313, #309)", () => {
  it("renders content directly without details wrapper in none mode and hides label input and presets", () => {
    const { container } = render(
      <ConfidentialSettingsSection
        frontmatter={{ ...DEFAULT_FRONTMATTER, confidential_mode: "none" }}
        onUpdateField={vi.fn()}
      />
    );

    expect(container.querySelector("details")).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute("data-confidential-active")).toBeNull();

    const noneRadio = screen.getByLabelText(/1\. 機密表示なし/) as HTMLInputElement;
    expect(noneRadio.checked).toBe(true);
    expect(screen.getByLabelText(/2\. 標準モード/)).toBeTruthy();
    expect(screen.getByLabelText(/3\. 厳格モード/)).toBeTruthy();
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

    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute("data-confidential-active")).toBe("true");
    const standardRadio = screen.getByLabelText(
      /2\. 標準モード/
    ) as HTMLInputElement;
    expect(standardRadio.checked).toBe(true);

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

    expect(
      (screen.getByLabelText(/3\. 厳格モード/) as HTMLInputElement).checked
    ).toBe(true);
    expect(root.getAttribute("data-confidential-active")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "極秘" }));
    expect(onUpdateField).toHaveBeenCalledWith("confidential_label", "極秘");
  });

  it("renders English labels and presets when locale is en", () => {
    const onUpdateField = vi.fn();

    render(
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

    expect(screen.getByLabelText(/1\. None/)).toBeTruthy();
    expect(screen.getByLabelText(/2\. Standard/)).toBeTruthy();
    expect((screen.getByLabelText(/3\. Strict/) as HTMLInputElement).checked).toBe(
      true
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
