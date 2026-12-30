# Get Started — Build a PDF Report in 3 Minutes

This quickstart shows how to generate your first PDF with a cover page, table of contents, body pages, and back cover using the built-in sample document.
No account or installation is required — just open it in a desktop Chromium browser such as Chrome or Edge.

- **Open the demo**: [Skopos Publisher (GitHub Pages)](https://takeume2.github.io/skopos-publisher/)

> [!NOTE]
> **Where your data is stored**
>
> Your documents and images are never sent to external servers; everything stays in your browser's **IndexedDB**.
> Clearing browser data or switching devices removes local data, so back up important work with **`Save .md`** or **`Save ZIP`** in the top bar.

## 1. Open the Demo and Edit the Sample Document

When you open the app for the first time, it starts with a **sample document already loaded** (Left: Editor, Center: Preview, Right: **`Document Settings`** drawer). Check the center preview to see the cover, table of contents, body, and back cover already typeset.

![First-launch layout](../images/get-started-layout-en.png)

1. In the **`Document Settings`** drawer on the right, change **`Title`** under the **`Basic`** tab or switch themes under the **`Theme`** tab (if closed, click **`Settings`** in the top bar to reopen it).
2. Changes are **written back to the YAML frontmatter** at the top of the editor automatically, and the preview updates in roughly 0.8–2 seconds depending on document size.

> [!NOTE]
> **Starting fresh & other Settings tabs**
>
> - **`New Document`** (`Docs` tab in the left sidebar): Create a new blank document and start writing.
> - **`Restore Sample (Overwrite)`** (`Docs` tab in the left sidebar): Overwrite the current document with the initial sample Markdown (confirmation dialog shown).
> - **Two-way YAML sync**: Edits made across **`Basic` / `Pages` / `Theme` / `Security`** (page size, cover, TOC, back cover, logo, colors, confidentiality) sync directly to the YAML frontmatter in the editor. Once comfortable, you can edit YAML directly while keeping settings and Markdown in sync for `.md` / `ZIP` export.

## 2. Save as PDF

1. Click **`PDF / Print`** in the top bar.
2. When the pre-print check dialog appears, proceed to the browser's print dialog.
3. Choose **Save as PDF** as the destination, open **More settings**, and verify these two options:

| Option | Recommended | Why |
| :--- | :--- | :--- |
| **Background graphics** | **On** | Outputs cover backgrounds, heading highlights, and colored bars |
| **Headers and footers** | **Off** | Prevents browser URLs and print dates from appearing in margins |

> [!TIP]
> If placeholders or missing fields are listed in the pre-print dialog, click any item to jump straight to that line in the editor.

## Next Steps & Related Docs

- **Import existing files**: Use **`Folder`** (Markdown + image folder) or **`Load .md/ZIP`** in the top bar.
- **Export Word (`.docx`)**: Click **`Export Word`** in the top bar to generate a `.docx` file client-side.
- Full YAML & Markdown directive reference: [markdown-guide.md](../markdown-guide.md) (Japanese)
- Self-hosting & access control guide: [deployment-access-control.md](../deployment-access-control.md) (Japanese)
