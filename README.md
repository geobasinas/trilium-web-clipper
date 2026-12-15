# Trilium Web Clipper

A no-build browser extension for saving web content directly to a self-hosted [Trilium Notes](https://triliumnotes.org) instance.

## Install

Download or clone this repository and keep the folder on your computer.

- **Chrome:** Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select this folder.
- **Edge:** Open `edge://extensions`, enable **Developer mode**, choose **Load unpacked**, and select this folder.
- **Firefox 142+:** Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `manifest.json`. A temporary add-on is removed when you restart Firefox.

Pin **Trilium Web Clipper** to your toolbar for easy access.

## Connect to Trilium

1. Open the clipper and choose **Connect to Trilium**. Enter the same base URL you use to open Trilium, including any reverse-proxy path. Use HTTPS for non-local servers.
2. In Trilium, go to **Options → ETAPI** and create an ETAPI token. Copy it into the clipper, choose **Test connection**, and then **Save**. Alternatively, select **Log in with password** to create a token directly. Enter your two-factor or recovery code if your server requires one.
3. Allow access to the server when your browser prompts you. The clipper stores the ETAPI token in local extension storage, not your password. Revoke the token in Trilium when you no longer need it.

## Clip something

Open a web page, then click the toolbar icon (or press **Alt+Shift+Y**, if available). Pick a clip type, adjust the title, destination, tags and note, then choose **Save to Trilium** (**Ctrl+Enter**). Picking a type does not save by itself.

| Action | Saves |
| --- | --- |
| **Article** | The main article with simplified HTML and supported images. |
| **Selection** | The text you selected on the page, with basic formatting. |
| **Bookmark** | The title, link, and an optional note. |
| **Screenshot** | The **Visible** part of the tab, an **Area** you drag on the page, or the **Full page** stitched while scrolling (cut off at about 16,000 px). |
| **Highlights** | The passages you marked in highlight mode, grouped in one note. |

**Save to** switches between **New note** (under today's day note or a parent you search for) and **Append**, which adds the clip to the top or bottom of an existing note, optionally under a date and source heading. New notes receive `#clipType` and `#pageUrl` labels plus your tags; hyphens become underscores to match Trilium label names. Appending does not add labels. When the page was clipped before, the popup offers to append to that note.

**Highlight mode** (popup, right-click menu, or **Alt+Shift+H**) adds a toolbar to the page. Select text to highlight it in one of four colours or attach a note to it, click a highlight to remove it, then save them together. Highlights are remembered per page until you clear them.

Right-click a page, selection, link, or image for a quick clip, or use **Alt+Shift+S** for an area screenshot. The result appears as a toast on the page with **Open note**, **Undo**, or **Retry**.

The **side panel** (the panel button in the popup) lists recent clips, lets you browse and search the note tree, and create, tag, rename, move, pin, and delete notes, or clip the current page into the selected note.

**Settings** cover the connection, clipping defaults, screenshots, highlights, shortcuts, and the **System**, **Light**, or **Dark** theme.

Clipped page images are attached when the browser can read them. Images blocked by cross-origin rules, over 5 MiB, in unsupported formats, or after the first eight distinct image URLs are left as remote links where possible. Browser-internal pages and some protected tabs cannot be clipped. Clips and credentials are sent to your configured server, not to a clipper service; the browser may also fetch images from their original URLs.

## Development

No dependencies are needed to load the extension. The API integration follows the official [Trilium ETAPI OpenAPI spec](https://github.com/TriliumNext/Trilium/blob/main/apps/server/src/assets/etapi.openapi.yaml). Mozilla [Readability 0.6.0](https://github.com/mozilla/readability) and its Apache-2.0 license are in `vendor/`.

For Firefox manifest and extension validation:

```sh
npx web-ext lint --ignore-files 'tests/**'
```

The integration test uses a disposable, password-protected Trilium server on localhost and a Chromium installation. It creates notes and a token, checks them over ETAPI, then deletes them. Run the following in a graphical Linux session with `xdotool`; click **Allow** when Chromium prompts for the server permission:

```sh
npm install --prefix ../clipper-test-tools playwright
../clipper-test-tools/node_modules/.bin/playwright install chromium
NODE_PATH=../clipper-test-tools/node_modules CLIPPER_APPROVE_PERMISSION=1 \
  TRILIUM_URL=http://127.0.0.1:39871 TRILIUM_PASSWORD='<local test password>' node tests/e2e.cjs
```

Use `CHROME_PATH` to point the test to an existing Chrome for Testing binary, or set `CLIPPER_SCREENSHOTS` to an existing output directory to capture the popup and settings.

The extension code is MIT-licensed; see [LICENSE](LICENSE). The icon and its PNGs are based on the [official Trilium Notes monochrome mark](https://github.com/TriliumNext/Trilium/blob/bef6e2437aa28817b68b6ee85b9c257539a1fb0a/apps/server/src/assets/images/icon-black.svg), recolored in gray and distributed under the [GNU AGPL v3](icons/TRILIUM-LICENSE). The editable icon source is [`icons/icon.svg`](icons/icon.svg). This extension is an independent project and is not affiliated with TriliumNext.
