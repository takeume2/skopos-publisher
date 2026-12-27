import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { ImageDropField } from "@/components/settings/ImageDropField";
import { I18nProvider } from "@/components/I18nProvider";

const mockProcessUploadedImageFile = vi.fn();

vi.mock("@/lib/image-processing", async () => {
  const actual = await vi.importActual<typeof import("@/lib/image-processing")>(
    "@/lib/image-processing"
  );
  return {
    ...actual,
    processUploadedImageFile: (...args: unknown[]) =>
      mockProcessUploadedImageFile(...args),
  };
});

afterEach(() => {
  cleanup();
  mockProcessUploadedImageFile.mockReset();
  vi.restoreAllMocks();
});

describe("ImageDropField (#308)", () => {
  const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
  const sharedAssets = [
    {
      assetId: "asset:shared_logo_existing",
      label: "corp-logo.png",
      dataUrl,
      bytes: 128,
    },
  ];

  it("renders preview image and invokes onChangeValue('') when remove button is clicked", () => {
    const onChangeValue = vi.fn();

    render(
      <ImageDropField
        label="ロゴ画像"
        value="asset:shared_logo_1"
        resolvedSrc={dataUrl}
        assetPrefix="asset:shared_logo_"
        uploadPurpose="logo"
        sharedAssets={sharedAssets}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onChangeValue={onChangeValue}
      />
    );

    const previewImg = screen.getByAltText("ロゴ画像") as HTMLImageElement;
    expect(previewImg.src).toBe(dataUrl);
    expect(
      screen.queryByLabelText("ロゴ画像を共通画像から選択")
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "ロゴ画像をこの文書から解除" })
    );
    expect(onChangeValue).toHaveBeenCalledWith("");
  });

  it("renders dropzone and shared-asset select when empty, and selects a shared asset", () => {
    const onChangeValue = vi.fn();

    render(
      <ImageDropField
        label="表紙背景画像"
        value=""
        resolvedSrc=""
        assetPrefix="asset:shared_cover_"
        uploadPurpose="cover"
        sharedAssets={sharedAssets}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onChangeValue={onChangeValue}
      />
    );

    expect(
      screen.getByRole("button", {
        name: "表紙背景画像を選択またはドラッグ＆ドロップ",
      })
    ).toBeTruthy();

    const sharedSelect = screen.getByLabelText(
      "表紙背景画像を共通画像から選択"
    ) as HTMLSelectElement;
    fireEvent.change(sharedSelect, {
      target: { value: "asset:shared_logo_existing" },
    });
    expect(onChangeValue).toHaveBeenCalledWith("asset:shared_logo_existing");
  });

  it("uploads dropped file via processUploadedImageFile and calls onSave and onChangeValue", async () => {
    mockProcessUploadedImageFile.mockResolvedValue({
      dataUrl,
      resized: false,
      originalBytes: 128,
      finalBytes: 128,
    });
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onChangeValue = vi.fn();

    render(
      <I18nProvider locale="ja">
        <ImageDropField
          label="ロゴ画像"
          value=""
          resolvedSrc=""
          assetPrefix="asset:shared_logo_"
          uploadPurpose="logo"
          onSave={onSave}
          onChangeValue={onChangeValue}
        />
      </I18nProvider>
    );

    const dropZone = screen.getByRole("button", {
      name: "ロゴ画像を選択またはドラッグ＆ドロップ",
    });
    const file = new File(["png"], "brand.png", { type: "image/png" });
    fireEvent.drop(dropZone, { dataTransfer: { files: [file] } });

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    const [savedId, savedUrl, savedLabel] = onSave.mock.calls[0];
    expect(savedId).toMatch(/^asset:shared_logo_/);
    expect(savedUrl).toBe(dataUrl);
    expect(savedLabel).toBe("brand.png");
    expect(onChangeValue).toHaveBeenCalledWith(savedId);
  });

  it("displays an error alert and notifies onError when image processing fails", async () => {
    mockProcessUploadedImageFile.mockRejectedValue(
      new Error("対応していない形式です")
    );
    const onError = vi.fn();

    render(
      <ImageDropField
        label="ロゴ画像"
        value=""
        resolvedSrc=""
        assetPrefix="asset:shared_logo_"
        uploadPurpose="logo"
        onSave={vi.fn().mockResolvedValue(undefined)}
        onChangeValue={vi.fn()}
        onError={onError}
      />
    );

    const dropZone = screen.getByRole("button", {
      name: "ロゴ画像を選択またはドラッグ＆ドロップ",
    });
    const file = new File(["bad"], "bad.txt", { type: "text/plain" });
    fireEvent.drop(dropZone, { dataTransfer: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(
        "対応していない形式です"
      );
    });
    expect(onError).toHaveBeenCalledWith(
      "画像読み込みエラー",
      "対応していない形式です"
    );
  });
});
