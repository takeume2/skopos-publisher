# Left Sidebar 2: Outline & Images Tabs

Use the `Outline` tab to inspect, reorganize, and partition document sections, and the `Images` tab to manage shared and document-specific assets.

![Skopos Publisher Left Sidebar Outline and Images tabs schematic](../images/sidebar-outline-assets-layout.png)

## 1. Outline Tab

All headings (`#` – `######`) are listed in hierarchy with their level badge (`H1`–`H6`), title, and line number (`L{line}`).

| Action | How it works |
| --- | --- |
| Jump to heading | Click a heading row to move the editor cursor to that line. |
| Multi-select | Hold `Ctrl` / `Cmd` or `Shift` while clicking. Press `Clear` or `Esc` to deselect. |
| Move sections | Drag and drop a heading row to move that section and its subheadings. Works with multi-selection as well. |
| Shift heading levels | Use `−1` / `+1` at the top to shift selected heading(s) and subheadings, clamped to levels 1–6. |

### Zone Boundaries

Two draggable dividers control front/main/back matter boundaries: `Main Matter` (`<!-- mainmatter -->`) and `Back Matter` (`<!-- backmatter -->`).

- Drag a divider onto a heading to place or move the boundary before that heading.
- Click `×` on the divider or drag it back to the top/bottom edge to clear it.

## 2. Images Tab

Use the top scope toggle to switch between `Shared ({count})` and `Document ({count})`. In both scopes, click any thumbnail to open the preview dialog showing pixel dimensions, file size, and the `Asset key`.

### Shared Images

A reusable library shared across all documents. Add images via `Add Shared Image` or from the Settings panel.

| Control | Description |
| --- | --- |
| `Logo` / `✓ Logo` | Applies the image as the active document's logo. |
| `Cover` / `✓ Cover` | Applies the image as the active document's cover image. |
| `Back` / `✓ Back` | Applies the image as the active document's back cover image. |
| Trash icon | Removes the image from the shared library. |
| `Delete All Shared Images` | Deletes all shared images from the footer. |

### Document Images

Images registered in the current document via editor insert/drop or folder import.

| Control | Description |
| --- | --- |
| `Insert` | Inserts an image reference at the current editor cursor position. |
| `Rename` | Renames the image and updates references in both body and frontmatter. |
| `Delete` | Deletes the image from the current document. |

The footer displays `Document total ({count})` and combined size.

## Related Docs

- [Workspace & Top Toolbar](./ui-overview.md)
- [Left Sidebar 1: Docs Tab](./sidebar-documents.md)
