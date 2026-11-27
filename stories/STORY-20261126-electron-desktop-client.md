# Story 155 — Connect the native desktop client to an existing CodeAI server

**Status:** In progress · **Type:** Frontend-only · **Depends on:** [Story 73](STORY-20261003-title-bar-tabs.md)

## Motivation

Open the same CodeAI workspace in a native Linux, macOS, or Windows window and retain the server
and desktop profile across client reinstalls.

## Where the code is

- [Desktop main process](../desktop/main.cjs#L1) owns the server address, native window, and loading recovery.
- [Shared header styles](../src/app/globals.css#L22) use the native overlay geometry reported by Electron and Chrome.
- [Forge configuration](../desktop/forge.config.cjs#L1) builds Linux DEB and ZIP, macOS ZIP, and Windows Setup and ZIP artifacts.
- [Desktop guide](../docs/desktop-client.md#install-and-uninstall) documents installation, data locations and removal.

## Desired behavior

The user enters a loopback HTTP or trusted HTTPS server origin on the first launch. Existing device
pairing, same-origin API requests and workspace navigation run in the sandboxed renderer. The
client stores its selected address and Chromium profile in the OS's application-data location.
Canonical projects, sessions, canvases and attachments stay on the server. A failed load returns
to the connection form with the address filled in for retry. The workspace can also reopen that
form from the native menu.

Native controls and the existing header share a row when the available title-bar rectangle is
wide enough. A narrow window places the workspace header below the controls. Header links, tabs
and buttons remain clickable, including in the existing Chrome-installed application.

## Acceptance criteria

- [x] The native client opens the existing workspace, remembers a server and browser preferences, and recovers from an unavailable server.
- [x] Native window controls and the workspace header fit at normal and narrow widths in the Linux client. Chrome keeps its existing geometry behavior.
- [ ] Forge creates the documented artifacts, and installation and removal preserve server data and the desktop profile on each platform.
- [x] The isolated web build and focused browser regression checks pass.

## November 27 connection recovery

An address can accept a connection and leave the document request pending. The initial desktop
client could sit on **Connecting…** indefinitely and show an empty window when it retried the
saved address on startup. The [desktop main process](../desktop/main.cjs#L40) owns each attempt
and gives the initial server document 10 seconds to become ready. The
[connection form](../desktop/connection.js#L1) displays the saved address while it retries.

- [x] A stalled manual or startup attempt returns to an editable form after 10 seconds, with the address filled in.
- [x] The user can cancel while the connection form is visible or use **Change server** from the native menu to return to the form.
- [x] The Linux update reuses the desktop profile and connects to the existing server. A normal connection and HTTPS pairing still work.

The stall regression reproduced the indefinite wait on 0.1.0 and passed on 0.1.1. Five desktop
and HTTPS browser cases, five unit tests, and TypeScript passed. Independent packaged checks
covered native Cancel and Reload, a parsed document with a stalled image, and retaining the
saved address, device cookie, and web storage across the Linux upgrade. The extracted 0.1.1
DEB opened the configured live HTTPS pairing screen using a temporary 0.1.0 profile.

## Ubuntu launcher icon

The 0.1.1 DEB installs the CodeAI PNG and a launcher named `codeai-desktop.desktop`. On Wayland,
Electron used the window ID `codeai`, so Ubuntu could not match the running window to the
launcher. The [desktop package metadata](../desktop/package.json#L2) sets Electron's Linux
desktop name to the installed launcher. The [launcher template](../desktop/codeai.desktop.ejs#L8)
uses the same name for X11 window matching.

- [x] The running Ubuntu Wayland window reports the DEB launcher's ID, and the launcher resolves to the CodeAI PNG.
- [x] The launcher also matches the running window on X11.
- [x] The DEB retains the existing launcher filename, package name and application profile.

The packaged 0.1.2 window reported `codeai-desktop` for both Wayland `app_id` and X11 `WM_CLASS`.
The DEB's launcher passed `desktop-file-validate` and GTK resolved its icon to the packaged PNG.
The app still stores its profile in the existing `CodeAI` directory.

## Follow-ups

- Bundle and manage a local server.
- Add native notifications.

## How to verify

Run `npm --prefix desktop test`, build with `npm --prefix desktop run make`, and use the
[desktop guide](../docs/desktop-client.md) to install, connect, remove and reinstall on the target OS.
Test both the loopback server and paired HTTPS. Resize through the narrow-header threshold and
use the project picker after each resize. Force a failed connection and retry from the same form.

For the Linux Electron smoke checks, build the Linux package and run:

```sh
CODEAI_DIST_DIR=.next-e2e/electron-desktop npm run build
CODEAI_DIST_DIR=.next-e2e/electron-desktop \
  CODEAI_E2E_ELECTRON_PATH="$PWD/desktop/out/CodeAI-linux-x64/CodeAI" \
  xvfb-run -a npx playwright test e2e/electron-desktop.spec.ts e2e/remote-origins.spec.ts e2e/title-bar-tabs.spec.ts
```

Five unit tests, TypeScript, the isolated production build and 26 distinct browser cases passed.
The packaged Linux journeys covered server entry and retry, wide and narrow geometry, themes,
profile persistence, certificate rejection, HTTPS pairing, and reopening a paired connection.
Tests used fake microphone and camera devices and checked that only microphone access can be granted.
An independent review checked packaging, navigation, profile handling, and the real Linux native
menu shortcut.

Forge produced the Linux x64 DEB and ZIP, macOS Apple Silicon ZIP, and Windows x64 ZIP.
The DEB contains the launcher and root-owned Chromium sandbox helper. The macOS app bundle
contains the branded icon and microphone usage string. Native macOS and Windows launch and
uninstall/reinstall checks and the Windows Setup build remain pending.
