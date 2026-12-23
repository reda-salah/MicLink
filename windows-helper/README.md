# MicLink Setup (Windows Helper)

A tiny one-click Windows 10/11 setup launcher (`MicLinkSetup.exe`) built with built-in .NET Framework 4.8 (`csc.exe` — no Visual Studio or extra packages needed).

## What It Does
1. Saves your current Windows Default and Communications playback & recording devices before making any change.
2. Detects whether `CABLE Input` and `CABLE Output` are already installed.
3. If missing, installs VB-CABLE from the official source (`winget install -e --id VB-Audio.VirtualCable`, with fallback to downloading the official zip from `https://vb-audio.com/Cable/`, verifying the VB-Audio Authenticode signature, and running `VBCABLE_Setup_x64.exe -i -h`).
4. Restores your original laptop speakers/headphones as the Windows Default Playback Device so laptop audio never goes silent.
5. Sets `CABLE Output` as the Windows Default & Communications Recording Device (with a one-click **Restore my audio** button to revert anytime).
6. Optionally creates a branded `MicLink.lnk` Desktop shortcut using `MicLinkSetup.exe`'s green MicLink icon pointing to `?autoCable=1&autoStart=1`, and launches Chrome or Edge directly to MicLink with `?autoCable=1`.

## How to Build on Windows 10/11
1. Copy the `windows-helper` folder (including `app.ico`) to your Windows PC.
2. Double-click `build.bat` (or run `build.bat` from Command Prompt).
3. You will get `windows-helper\MicLinkSetup.exe` with the embedded MicLink icon and assembly metadata.
4. Optional: To point the launcher to a custom MicLink domain, place a `helper-config.txt` file next to `MicLinkSetup.exe` containing your URL (e.g. `https://your-domain.com/desktop`), or update `DefaultAppUrl` in `Program.cs` before building.

## Notes
- No VB-CABLE binaries are bundled in this repository.
- First run of an unsigned `.exe` triggers Windows SmartScreen (*More info → Run anyway*).
- Installing VB-CABLE requires one Windows Admin (UAC) approval and may ask for a PC restart.
