# Workspace & Top Toolbar

The main Skopos Publisher screen consists of the **Top Toolbar**, the **Left Sidebar** (Docs, Outline, Images), the **Editor / Preview area**, and the **Document Settings drawer** on the right.  
This page explains every control in the top toolbar, including how the center zone changes when the preview is detached into a separate window.

![Skopos Publisher Top Toolbar schematic (Normal mode and Detached mode)](../images/top-toolbar-layout.png)

## 1. Left Zone (Sidebar Toggle & Document Status)

| Control | Description |
| --- | --- |
| Sidebar toggle button | Shows or hides the left sidebar (Documents, Outline, Images). |
| Skopos logo | Application identifier. |
| Active document title | Displays the current document title, falling back to `Untitled Document` when unset. |
| Save status badge | Reflects automatic saving to your browser's IndexedDB (`Saving...` / `Saved`). |

## 2. Center Zone (View Mode & Pop-out Preview)

### Normal Mode

- **View mode toggle**: Switch the workspace layout across three modes.
  - `Editor`: Expands the Markdown editor across the full width.
  - `Split`: Shows the editor and live preview side by side.
  - `Preview`: Displays the typeset preview only.
- **Pop-out button** (external-link icon): Detaches the preview into a separate browser window, useful on multi-monitor setups.

> On narrower viewports, the view mode buttons collapse to icons only.

### Detached Mode (Preview Popped Out)

While the preview is open in a separate window, the center zone switches to detached controls:

| Control | Description |
| --- | --- |
| `Detached` | Status label indicating the preview is running in a separate window. |
| `Focus` | Brings the detached preview window to the front. |
| `Dock` | Returns the preview back into the main workspace window. |

## 3. Right Zone (File I/O, Language, Settings & Export)

| Control | Description |
| --- | --- |
| `Folder` | Imports a local document folder (`.md` files plus associated images). |
| `Load .md/ZIP` | Imports a single Markdown file (`.md`, `.markdown`, `.txt`) or a `.zip` package. |
| `Save .md` | Downloads the active document as a `.md` file. |
| `Save ZIP` | Saves the active document together with its images as a `.zip` package. |
| `JA` / `EN` | Switches the UI language between Japanese and English. |
| `Settings` | Toggles the right-hand `Document Settings` drawer (`Basic` / `Pages` / `Theme` / `Security`). |
| `Export Word` | Generates and downloads a Word (`.docx`) file client-side. |
| `PDF / Print` | Opens the pre-print check dialog before invoking the browser's print / Save as PDF dialog (shows `Preparing...` while typesetting). |

> On narrower viewports, text labels for `Folder`, `Load .md/ZIP`, `Save .md`, `Save ZIP`, `Settings`, and `Export Word` collapse to icons only.

## Related Docs

- [Get Started — Build a PDF Report in 3 Minutes](./getting-started.md)
- [Markdown & YAML Guide (Japanese)](../markdown-guide.md)
- [Deployment & Access Control Guide (Japanese)](../deployment-access-control.md)
