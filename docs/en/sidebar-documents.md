# Left Sidebar 1: Docs Tab

The left sidebar contains three tabs—`Docs`, `Outline`, and `Images`—each showing the current item count. When focused on a tab, use the Left/Right arrow keys, `Home`, or `End` to switch tabs.
This page covers the `Docs` tab for creating, switching, exporting, deleting, and resetting documents stored in your browser.

![Skopos Publisher Left Sidebar Docs tab schematic](../images/sidebar-documents-layout.png)

## 1. Create and Switch Documents

- Click `New Document` at the top to add a new document and switch to it.
- Click any document card to open it. The active document is highlighted with a blue border.
- Each card displays the title, last updated timestamp (`YYYY/MM/DD HH:MM`), and total size (`B` / `KB` / `MB`).

## 2. Per-Document Actions

The bottom row of each card provides three actions:

| Control | Description |
| --- | --- |
| `{count} image(s)` / `No images` | Switches to the `Images` tab filtered to that document's assets. |
| Download icon | Exports that document as a `.md` file to your computer. |
| Trash icon | Deletes that document. Disabled when only one document remains. |

To reset when only one document remains, use `Delete & Reset All Documents` at the bottom.

## 3. Totals and Reset Controls

The footer displays the total document count (`Total ({count} docs)`) and combined size across all documents, followed by two reset buttons:

| Control | Description |
| --- | --- |
| `Restore Sample (Overwrite)` | Overwrites the active document with the initial sample Markdown. |
| `Delete & Reset All Documents` | Deletes all documents from your browser's IndexedDB and resets the workspace. |

## Related Docs

- [Get Started — Build a PDF Report in 3 Minutes](./getting-started.md)
- [Workspace & Top Toolbar](./ui-overview.md)
