# MicLink Windows Desktop Companion (`MicLink-Setup.exe`)

This folder wraps the existing **MicLink** web app into a **single Windows installer (`MicLink-Setup.exe`)** so end users **do not download VB-CABLE or any external tools separately**.

The mobile phone experience stays **zero-install** (phone scans QR code in Chrome/Safari).

## Why a Virtual Audio Driver Must Be Bundled Inside `MicLink-Setup.exe`

Windows and web browsers strictly forbid webpages from creating virtual microphone endpoints. To appear as a selectable microphone inside **Zoom, Google Meet, Microsoft Teams, and Discord**, `MicLink-Setup.exe` installs a **signed Windows kernel audio driver** silently during setup (`build/installer.nsh`).

> **Important:** This repository does **not** include a pre-compiled `.sys` driver binary because Windows kernel-mode audio drivers must be signed with an **EV Code Signing Certificate / Microsoft WHQL attestation** (or distributed under a commercial OEM license).

## Two Supported Ways to Bundle the Driver in `desktop/driver/`

### Option A — Fastest to Ship (Licensed OEM Driver)
1. Obtain OEM redistribution rights for a pre-signed virtual audio cable driver (e.g., VB-Audio OEM licensing or Virtual Audio Cable OEM).
2. Place the licensed silent installer in `desktop/driver/driver_setup.exe` (or adjust the silent flags in `build/installer.nsh`).
3. Build `MicLink-Setup.exe` — users run **one installer only**, zero external downloads.

### Option B — Fully Branded `"MicLink Virtual Microphone"` Driver
1. Clone Microsoft's official open-source sample: `microsoft/Windows-driver-samples` → `audio/sysvad`.
2. Customize the endpoint friendly name to **`MicLink Virtual Microphone`** and remove unused endpoints.
3. Build with Windows Driver Kit (WDK) in Visual Studio.
4. Sign the `.sys` / `.cat` / `.inf` via Microsoft Partner Center (Hardware Dev Center attestation signing with an EV Code Signing Certificate).
5. Place `miclink_vac.inf`, `.sys`, and `.cat` inside `desktop/driver/`.

## Building the Single Windows Installer

On a **Windows 10/11** build machine with Node.js 20+:

```bash
cd desktop
npm install
set MICLINK_SERVER_URL=https://YOUR_DEPLOYED_MICLINK_DOMAIN/desktop
npm run dist:win
```

Output:

```
desktop/release/MicLink-Setup-1.0.0.exe
```

When a user launches the installed **MicLink** app:
- `autoplay-policy=no-user-gesture-required` ensures audio never stalls.
- `window.miclinkDesktop` detects the bundled virtual audio driver via PowerShell `Get-PnpDevice`.
- MicLink automatically selects the virtual microphone output device so **audio never leaks from laptop speakers**.
- Closing the window minimizes cleanly to the Windows system tray (when `desktop/build/icon.ico` is provided).
