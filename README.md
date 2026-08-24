# Spicy Scripts

Spicy Scripts is an unofficial Chrome MV3 extension for saving reusable messages, using Smart Paste, and scheduling messages in Fansly chats. All extension data stays in the local Chrome profile.

---

**RU:** [Читать по-русски → README.ru.md](README.ru.md)

---

## Features

- Organize message scripts into folders.
- Use Normal Paste or Smart Paste, which types text progressively.
- Copy scripts, send them immediately, or insert them without sending.
- Schedule a message after a delay or for an exact local time.
- Build a message chain that sends the next item immediately or after a chosen delay.
- Export and import scripts locally.
- Use light or dark appearance, typing-speed controls, context-menu actions, and hotkeys.

## Controls

| Gesture | Action |
| --- | --- |
| Left click on a script | Insert and send |
| Shift + left click | Copy only |
| Right click | Smart Paste and send |
| Shift + right click | Smart Paste without sending |
| `Alt + V` | Smart Paste clipboard text and send |
| `Alt + B` | Smart Paste clipboard text without sending |

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome or the required browser profile.
3. Enable Developer mode.
4. Select **Load unpacked** and choose this repository folder.
5. Pin Spicy Scripts, then open a Fansly chat in the same browser profile.

Reload the extension from `chrome://extensions` after changing source files. Chrome keeps local data while the same unpacked extension remains installed; removing the extension clears its local storage.

## Development

```powershell
npm test
npm run check
npm run release:zip
```

`release:zip` creates a Chrome Web Store upload archive in `releases/`, which is ignored by Git.

## Privacy

The canonical privacy policy is published at [hqvdvn-cmd.github.io/Spicy-Scripts-Privacy-Policy](https://hqvdvn-cmd.github.io/Spicy-Scripts-Privacy-Policy/). A versioned copy is included in [PRIVACY_POLICY.md](PRIVACY_POLICY.md).

The extension has no remote backend, analytics, advertising SDKs, or tracking pixels. It processes saved scripts, settings, scheduled messages, clipboard text, and active Fansly composer content only on the local device to perform user-requested actions.

## Project Scope

This project is not affiliated with or endorsed by Fansly. Use it only with accounts and conversations you are authorized to manage.
