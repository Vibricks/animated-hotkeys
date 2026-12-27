# Animated Hotkeys

[![Platform: Linux](https://img.shields.io/badge/platform-Linux-FCC624?logo=linux&logoColor=black)](#install-dependencies)
[![Plugin for OpenDeck](https://img.shields.io/badge/plugin-OpenDeck-2563EB)](#install-the-plugin)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white)](#build-from-source)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Give each OpenDeck button an animated GIF, a keyboard shortcut, or both. Tap a button to send a shortcut once, or hold it to keep the keys pressed.

**Linux only for now.** Shortcut playback is unavailable on Windows and macOS. Tap and Hold were tested with Tacto on niri (Wayland) using native OpenDeck 2.14.3. X11, physical decks and page switching remain unverified.

## Install dependencies

Install [OpenDeck for Linux](https://github.com/nekename/OpenDeck#installation) and native Node.js 20+. Follow OpenDeck’s device permissions instructions if you use a physical deck.

On **CachyOS or Arch Linux**, run the lines you need.

```sh
sudo pacman -S --needed nodejs    # Required to run the plugin
sudo pacman -S --needed ydotool   # Send shortcuts
sudo pacman -S --needed zenity    # Browse for GIFs (or install kdialog)
```

You can paste GIF paths without a file picker. GIF playback and shortcut recording work without ydotool.

## Install the plugin

1. Download `Animated-Hotkeys-0.1.0.streamDeckPlugin` from the release.
2. In OpenDeck, choose **Plugin Manager → Install from file** and select the download.
3. Drag **Animated Hotkeys** onto a spare button.

## Configure a button

- **GIF** — Choose **Browse** or paste an absolute path and press Enter. Set playback speed from 0.25× to 4×.
- **Shortcut** — Click **Record Shortcut** and press one key, optionally with Ctrl, Alt, Shift or Super. To record a modifier alone, press and release it. Moving focus cancels recording.
- **Press mode** — **Tap** (default) sends the shortcut once per press. **Hold** keeps it pressed until release.

**If a key stays down**, press and release the same deck button again. Hold has no timeout. A missed release can leave keys pressed, and a duplicate press can end a Hold early.

To check playback, record K and then Shift + K. Test each in a blank editor with Caps Lock off. On a US layout, expect `k` then `K`. Playback uses physical key positions, and desktop shortcuts can intercept input.

## If shortcuts don’t play

Playback needs `/usr/bin/ydotool` and a running `ydotoold`. The plugin tries to start the [Arch user service](https://archlinux.org/packages/extra/x86_64/ydotool/files/) when you record a shortcut or load a configured button. To start it manually and check for errors, run these commands as your normal user.

```sh
systemctl --user start ydotool.service
systemctl --user status ydotool.service
```

- The daemon needs access to `/dev/uinput`. OpenDeck needs access to the daemon’s socket. Keep the socket private because anyone with access can send keystrokes. Run OpenDeck as your normal user.
- If your distribution lacks the user service or you set `YDOTOOL_SOCKET`, start `ydotoold` separately and make sure OpenDeck uses the same socket.
- The service can keep running after OpenDeck exits. Stop it with `systemctl --user stop ydotool.service`.

## Build from source

Install npm (`sudo pacman -S --needed npm` on Arch or CachyOS). From the repository root, run

```sh
npm ci
npm run build
```

Open the configuration directory from **OpenDeck Settings**. Copy the entire `dev.animatedhotkeys.sdPlugin` folder into `plugins/`, then fully quit OpenDeck from the tray and reopen it.

<details>
<summary>Developer tests and Tacto diagnostics</summary>

Run `node --experimental-strip-types tests/tap.mjs` with Node.js 22.6+ for mock playback tests.

For a Hold test, record Shift alone. Hold the Tacto button while typing K, release it, then type K again. Expect `Kk` with Caps Lock off on a US layout. Using Tacto on a second device keeps the editor focused.

To trace missed releases, quit OpenDeck from the tray and run `ANIMATED_HOTKEYS_TRACE=1 opendeck`. This disables plugin input. Search the plugin’s `logs` folder for `Tacto probe`. Each `keyDown` should have a matching `keyUp` or a cleanup event (`willDisappear` or `deviceDidDisconnect`). Restart normally to resume playback.

</details>

Based on [GifDeck](https://github.com/GitFlowLink/gifdeck) by Vladimir (GitFlowLink). [MIT license](LICENSE).
