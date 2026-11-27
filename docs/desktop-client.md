# CodeAI desktop client

The desktop client opens the existing CodeAI workspace in a native window on Linux, macOS, and
Windows. Start your CodeAI server separately using the [server setup](user-guide.md#start).
Bundling the server and adding native notifications are follow-ups.

## Connect to your server

1. Open **CodeAI**, enter your server's address, and choose **Connect**. Use
   `http://localhost:3023` for a server on this computer. For another machine, use its exact
   [paired HTTPS origin](user-guide.md#personal-devices) with a certificate trusted on this
   computer, then complete the existing pairing screen.
2. CodeAI remembers the address and shows it while connecting on startup. Choose **Cancel** to
   enter another address. If a connection stalls, the form becomes editable again after 10 seconds.
   To switch servers, use **Connection → Change server** or press **Ctrl+Shift+L** on Linux and
   Windows or **Command+Shift+L** on macOS. Press **Alt** on Linux or Windows to show the menu.

If the server is already running in paired mode on your own computer, enter its configured
HTTPS origin. The local HTTP default applies to a server running in local mode.

Use a server built from this version or newer for the integrated header. The native controls share
CodeAI's header when there is room. In narrower windows, the header moves below the controls so
project and session controls remain accessible.

## Build the installer

Use the target operating system, Node.js 22.13+ and npm. From the repository root, run:

```sh
npm --prefix desktop ci --include=dev
npm --prefix desktop run make
```

Forge writes the installers under `desktop/out/make/` for the build machine's architecture.
Use that architecture on the target machine, or select one with `npm --prefix desktop run make -- --arch=arm64`
or `--arch=x64`. To run the client from source, use `npm --prefix desktop start`.

On Linux, the Debian maker needs `fakeroot` and `dpkg-deb`. To build only the portable Linux
archive, use `npm --prefix desktop run make -- --targets=@electron-forge/maker-zip`.
The portable archive and source launch require a Linux desktop that permits Chromium's
unprivileged user-namespace sandbox. Use the DEB on Debian or Ubuntu systems that restrict it.
The default builds are unsigned. For distribution to other users, see
[Forge's macOS signing and notarization guide](https://www.electronforge.io/guides/code-signing/code-signing-macos)
and [Windows signing guide](https://www.electronforge.io/guides/code-signing/code-signing-windows).

## Install and uninstall

Quit CodeAI before uninstalling. Keep the profile directory in the table to retain your server
address, pairing, drafts and local preferences for a reinstall under the same OS account.

| Platform | Install | Uninstall while keeping your profile | Desktop profile |
| --- | --- | --- | --- |
| Debian/Ubuntu | Run `sudo apt install ./path/to/codeai-desktop_VERSION_ARCH.deb`, then launch **CodeAI** from the app menu. | Run `sudo apt remove codeai-desktop`. | `${XDG_CONFIG_HOME:-$HOME/.config}/CodeAI` |
| Other Linux distributions | Extract the Linux ZIP to a folder you own and run `CodeAI` inside it. | Remove the extracted app folder and any launcher you created for it. | `${XDG_CONFIG_HOME:-$HOME/.config}/CodeAI` |
| macOS 13 or later | Extract the ZIP and move **CodeAI.app** to **Applications**. | Move **CodeAI.app** to the Trash. | `~/Library/Application Support/CodeAI` |
| 64-bit Windows | Run **CodeAISetup.exe** and open **CodeAI** from the Start menu. For the portable ZIP, extract it and run **CodeAI.exe**. | Open **Settings → Apps → Installed apps** (or **Apps & features**) and uninstall **CodeAI**. For the portable ZIP, remove the extracted app folder. | `%APPDATA%\CodeAI` |

The server stores projects, conversations, canvases, and attachments in its `CODEAI_DATA_DIR`
(default `~/.code-ai/web2` on the server). Preserve that directory and your repository checkouts
when moving or removing a server installation. Desktop removal operates on the client installation
and leaves server data and provider credentials in place.
