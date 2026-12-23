using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("MicLink Setup — First-time PC Audio Setup")]
[assembly: AssemblyDescription("MicLink Setup — First-time PC Audio Setup")]
[assembly: AssemblyProduct("MicLink")]
[assembly: AssemblyCompany("MicLink")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace MicLinkHelper
{
    internal static class AppConfig
    {
        // Replaced at build time by build.bat if MICLINK_APP_URL is set.
        public const string DefaultAppUrl = "https://miclink-app.pages.dev";
    }

    internal sealed class AudioSnapshot
    {
        public string PlaybackConsoleId { get; set; }
        public string PlaybackMultimediaId { get; set; }
        public string PlaybackCommunicationsId { get; set; }
        public string RecordingConsoleId { get; set; }
        public string RecordingMultimediaId { get; set; }
        public string RecordingCommunicationsId { get; set; }

        public bool HasAnyPlayback()
        {
            return !string.IsNullOrEmpty(PlaybackConsoleId) ||
                   !string.IsNullOrEmpty(PlaybackMultimediaId) ||
                   !string.IsNullOrEmpty(PlaybackCommunicationsId);
        }

        public bool HasAnyRecording()
        {
            return !string.IsNullOrEmpty(RecordingConsoleId) ||
                   !string.IsNullOrEmpty(RecordingMultimediaId) ||
                   !string.IsNullOrEmpty(RecordingCommunicationsId);
        }
    }

    internal static class AuthenticodeVerifier
    {
        private const uint WTD_UI_NONE = 2;
        private const uint WTD_REVOKE_WHOLECHAIN = 1;
        private const uint WTD_CHOICE_FILE = 1;
        private const uint WTD_STATEACTION_VERIFY = 1;
        private const uint WTD_STATEACTION_CLOSE = 2;
        private const uint WTD_CACHE_ONLY_URL_RETRIEVAL = 0x00001000;
        private const uint ERROR_SUCCESS = 0;

        private static readonly Guid WINTRUST_ACTION_GENERIC_VERIFY_V2 =
            new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WINTRUST_FILE_INFO
        {
            public uint cbStruct;
            public IntPtr pcwszFilePath;
            public IntPtr hFile;
            public IntPtr pgKnownSubject;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WINTRUST_DATA
        {
            public uint cbStruct;
            public IntPtr pPolicyCallbackData;
            public IntPtr pSIPClientData;
            public uint dwUIChoice;
            public uint fdwRevocationChecks;
            public uint dwUnionChoice;
            public IntPtr pInfoStruct;
            public uint dwStateAction;
            public IntPtr hWVTStateData;
            public IntPtr pwszURLReference;
            public uint dwProvFlags;
            public uint dwUIContext;
        }

        [DllImport("wintrust.dll", ExactSpelling = true, SetLastError = false, CharSet = CharSet.Unicode)]
        private static extern uint WinVerifyTrust(
            IntPtr hwnd,
            [MarshalAs(UnmanagedType.LPStruct)] Guid pgActionID,
            IntPtr pWVTData
        );

        public static bool VerifyVbAudioInstaller(string filePath, out string failureReason)
        {
            failureReason = null;

            if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath))
            {
                failureReason = "missing";
                return false;
            }

            // 1. Verify Authenticode chain and file integrity via Windows WinVerifyTrust.
            uint trustResult = RunWinVerifyTrust(filePath, false);
            if (trustResult != ERROR_SUCCESS)
            {
                // Retry once with cached revocation info only if online revocation check timed out.
                if (trustResult == 0x800B010E)
                {
                    trustResult = RunWinVerifyTrust(filePath, true);
                }
            }

            if (trustResult != ERROR_SUCCESS)
            {
                failureReason = "untrusted";
                return false;
            }

            // 2. Verify signer publisher matches VB-Audio / Vincent Burel.
            try
            {
                using (X509Certificate cert = X509Certificate.CreateFromSignedFile(filePath))
                {
                    using (X509Certificate2 cert2 = new X509Certificate2(cert))
                    {
                        string subject = (cert2.Subject ?? string.Empty).ToLowerInvariant();
                        string simpleName = (cert2.GetNameInfo(X509NameType.SimpleName, false) ?? string.Empty).ToLowerInvariant();

                        bool isVbAudio =
                            subject.Contains("vb-audio") ||
                            subject.Contains("vincent burel") ||
                            subject.Contains("burel vincent") ||
                            simpleName.Contains("vb-audio") ||
                            simpleName.Contains("vincent burel") ||
                            simpleName.Contains("burel vincent");

                        if (!isVbAudio)
                        {
                            failureReason = "publisher";
                            return false;
                        }
                    }
                }
            }
            catch
            {
                failureReason = "cert";
                return false;
            }

            return true;
        }

        private static uint RunWinVerifyTrust(string filePath, bool cacheOnlyRevocation)
        {
            IntPtr filePathPtr = IntPtr.Zero;
            IntPtr fileInfoPtr = IntPtr.Zero;
            IntPtr trustDataPtr = IntPtr.Zero;

            try
            {
                filePathPtr = Marshal.StringToCoTaskMemUni(filePath);

                WINTRUST_FILE_INFO fileInfo = new WINTRUST_FILE_INFO();
                fileInfo.cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_FILE_INFO));
                fileInfo.pcwszFilePath = filePathPtr;
                fileInfo.hFile = IntPtr.Zero;
                fileInfo.pgKnownSubject = IntPtr.Zero;

                fileInfoPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WINTRUST_FILE_INFO)));
                Marshal.StructureToPtr(fileInfo, fileInfoPtr, false);

                WINTRUST_DATA trustData = new WINTRUST_DATA();
                trustData.cbStruct = (uint)Marshal.SizeOf(typeof(WINTRUST_DATA));
                trustData.pPolicyCallbackData = IntPtr.Zero;
                trustData.pSIPClientData = IntPtr.Zero;
                trustData.dwUIChoice = WTD_UI_NONE;
                trustData.fdwRevocationChecks = WTD_REVOKE_WHOLECHAIN;
                trustData.dwUnionChoice = WTD_CHOICE_FILE;
                trustData.pInfoStruct = fileInfoPtr;
                trustData.dwStateAction = WTD_STATEACTION_VERIFY;
                trustData.hWVTStateData = IntPtr.Zero;
                trustData.pwszURLReference = IntPtr.Zero;
                trustData.dwProvFlags = cacheOnlyRevocation ? WTD_CACHE_ONLY_URL_RETRIEVAL : 0;
                trustData.dwUIContext = 0;

                trustDataPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WINTRUST_DATA)));
                Marshal.StructureToPtr(trustData, trustDataPtr, false);

                uint result = WinVerifyTrust(IntPtr.Zero, WINTRUST_ACTION_GENERIC_VERIFY_V2, trustDataPtr);

                // Always close WVT state handle to prevent resource leaks.
                WINTRUST_DATA closeData = (WINTRUST_DATA)Marshal.PtrToStructure(trustDataPtr, typeof(WINTRUST_DATA));
                closeData.dwStateAction = WTD_STATEACTION_CLOSE;
                Marshal.StructureToPtr(closeData, trustDataPtr, false);
                WinVerifyTrust(IntPtr.Zero, WINTRUST_ACTION_GENERIC_VERIFY_V2, trustDataPtr);

                return result;
            }
            catch
            {
                return 0x800B0100; // TRUST_E_NOSIGNATURE
            }
            finally
            {
                if (trustDataPtr != IntPtr.Zero) Marshal.FreeHGlobal(trustDataPtr);
                if (fileInfoPtr != IntPtr.Zero) Marshal.FreeHGlobal(fileInfoPtr);
                if (filePathPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(filePathPtr);
            }
        }
    }

    internal sealed class MainForm : Form
    {
        private readonly Label _titleLabel;
        private readonly Button _langButton;
        private readonly Label _statusLabel;
        private readonly CheckBox _shortcutCheckBox;
        private readonly Button _actionButton;
        private readonly Button _restoreButton;

        private bool _isBusy;
        private bool _rebootRequired;
        private bool _isArabic;
        private bool _createShortcut = true;
        private string _lastStatusKey = "ready";

        private static readonly string SnapshotDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "MicLinkHelper"
        );
        private static readonly string SnapshotFile = Path.Combine(SnapshotDir, "audio-snapshot.txt");
        private static readonly string LegacySnapshotFile = Path.Combine(SnapshotDir, "playback-device.id");

        public MainForm()
        {
            ServicePointManager.SecurityProtocol =
                SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;

            Text = "MicLink Setup";
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(460, 272);
            BackColor = Color.FromArgb(10, 11, 12);
            ForeColor = Color.FromArgb(241, 245, 249);
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);
            try
            {
                Icon embeddedIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (embeddedIcon != null) Icon = embeddedIcon;
            }
            catch
            {
                // Keep default icon if extraction fails
            }

            _titleLabel = new Label();
            _titleLabel.Font = new Font("Segoe UI", 13.5f, FontStyle.Bold);
            _titleLabel.ForeColor = Color.FromArgb(241, 245, 249);
            _titleLabel.AutoSize = false;
            _titleLabel.SetBounds(28, 22, 324, 30);

            _langButton = new Button();
            _langButton.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold);
            _langButton.BackColor = Color.FromArgb(18, 20, 22);
            _langButton.ForeColor = Color.FromArgb(226, 232, 240);
            _langButton.FlatStyle = FlatStyle.Flat;
            _langButton.FlatAppearance.BorderSize = 1;
            _langButton.FlatAppearance.BorderColor = Color.FromArgb(42, 48, 54);
            _langButton.Cursor = Cursors.Hand;
            _langButton.SetBounds(368, 23, 64, 28);
            _langButton.Click += OnLangButtonClick;

            _statusLabel = new Label();
            _statusLabel.Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);
            _statusLabel.ForeColor = Color.FromArgb(148, 163, 184);
            _statusLabel.AutoSize = false;
            _statusLabel.SetBounds(28, 62, 404, 46);

            _shortcutCheckBox = new CheckBox();
            _shortcutCheckBox.Checked = true;
            _shortcutCheckBox.ForeColor = Color.FromArgb(203, 213, 225);
            _shortcutCheckBox.Font = new Font("Segoe UI", 8.8f, FontStyle.Regular);
            _shortcutCheckBox.AutoSize = false;
            _shortcutCheckBox.SetBounds(28, 112, 404, 24);
            _shortcutCheckBox.Cursor = Cursors.Hand;

            _actionButton = new Button();
            _actionButton.Font = new Font("Segoe UI", 10f, FontStyle.Bold);
            _actionButton.BackColor = Color.FromArgb(34, 197, 94);
            _actionButton.ForeColor = Color.FromArgb(5, 20, 10);
            _actionButton.FlatStyle = FlatStyle.Flat;
            _actionButton.FlatAppearance.BorderSize = 0;
            _actionButton.Cursor = Cursors.Hand;
            _actionButton.SetBounds(28, 148, 404, 44);
            _actionButton.Click += OnActionButtonClick;

            _restoreButton = new Button();
            _restoreButton.Font = new Font("Segoe UI", 9.2f, FontStyle.Regular);
            _restoreButton.BackColor = Color.FromArgb(18, 20, 22);
            _restoreButton.ForeColor = Color.FromArgb(226, 232, 240);
            _restoreButton.FlatStyle = FlatStyle.Flat;
            _restoreButton.FlatAppearance.BorderSize = 1;
            _restoreButton.FlatAppearance.BorderColor = Color.FromArgb(42, 48, 54);
            _restoreButton.Cursor = Cursors.Hand;
            _restoreButton.SetBounds(28, 204, 404, 38);
            _restoreButton.Click += OnRestoreButtonClick;

            Controls.Add(_titleLabel);
            Controls.Add(_langButton);
            Controls.Add(_statusLabel);
            Controls.Add(_shortcutCheckBox);
            Controls.Add(_actionButton);
            Controls.Add(_restoreButton);

            ApplyLanguage();
        }

        private string GetText(string key)
        {
            if (_isArabic)
            {
                if (key == "windowTitle") return "إعداد MicLink";
                if (key == "langToggle") return "EN";
                if (key == "ready") return "جاهز لتجهيز VB-CABLE وحفظ صوتك الأصلي قبل فتح MicLink.";
                if (key == "btnSetup") return "تجهيز وتشغيل MicLink";
                if (key == "btnOpenAgain") return "افتح MicLink مرة أخرى";
                if (key == "btnRetry") return "إعادة المحاولة";
                if (key == "btnRestart") return "إعادة تشغيل ويندوز الآن";
                if (key == "btnRestore") return "رجّع صوتي";
                if (key == "chkShortcut") return "إنشاء اختصار على سطح المكتب (MicLink)";
                if (key == "checking") return "جاري فحص أجهزة الصوت...";
                if (key == "installing") return "جاري تثبيت VB-CABLE (وافق على نافذة ويندوز)...";
                if (key == "finishing") return "جاري إنهاء إعداد الصوت...";
                if (key == "protecting") return "جاري حماية السماعات وحفظ المايك الأصلي...";
                if (key == "opening") return "جاري فتح MicLink...";
                if (key == "restoring") return "جاري استعادة السماعة والمايك الأصليين...";
                if (key == "okInstalled") return "تم التجهيز! VB-CABLE جاهز وتم فتح MicLink.";
                if (key == "okInstalledShortcut") return "تم التجهيز! أضفنا اختصار MicLink وفتحنا المتصفح.";
                if (key == "okReady") return "جاهز! سماعتك محمية وتم فتح MicLink.";
                if (key == "okReadyShortcut") return "جاهز! تم تحديث اختصار MicLink وفتح المتصفح.";
                if (key == "okShortcutSkipped") return "جاهز! تم فتح MicLink (تعذّر إنشاء الاختصار).";
                if (key == "okRestored") return "تمت استعادة السماعة والمايك الأصليين بنجاح.";
                if (key == "errRestore") return "لم نجد أجهزة صوت أصلية نشطة لاستعادتها.";
                if (key == "errNoSnapshot") return "لا يوجد حفظ سابق. تم ضبط أول سماعة ومايك متاحين.";
                if (key == "errInstall") return "تم إلغاء التثبيت أو فشل. اضغط إعادة المحاولة.";
                if (key == "errSig") return "تم إلغاء التثبيت للأمان: التوقيع الرقمي لـ VB-Audio غير صالح.";
                if (key == "errReboot") return "أعد تشغيل ويندوز لإنهاء إعداد VB-CABLE، ثم افتح الأداة مرة أخرى.";
                if (key == "errUac") return "تم إلغاء صلاحية المسؤول. اضغط إعادة المحاولة.";
                if (key == "errGeneral") return "حدث خطأ. تحقّق من الاتصال بالإنترنت وحاول مجدداً.";
                if (key == "confirmRestart") return "هل تريد إعادة تشغيل الجهاز الآن لإنهاء إعداد VB-CABLE؟";
                return key;
            }

            if (key == "windowTitle") return "MicLink Setup";
            if (key == "langToggle") return "عربي";
            if (key == "ready") return "Saves your speakers & mic, sets up VB-CABLE, and opens MicLink.";
            if (key == "btnSetup") return "Setup && Launch MicLink";
            if (key == "btnOpenAgain") return "Open MicLink Again";
            if (key == "btnRetry") return "Retry Setup";
            if (key == "btnRestart") return "Restart Windows Now";
            if (key == "btnRestore") return "Restore my audio";
            if (key == "chkShortcut") return "Create Desktop shortcut (MicLink)";
            if (key == "checking") return "Checking audio devices...";
            if (key == "installing") return "Installing VB-CABLE (approve the Windows prompt)...";
            if (key == "finishing") return "Finishing audio setup...";
            if (key == "protecting") return "Protecting speakers & configuring CABLE Output...";
            if (key == "opening") return "Opening MicLink...";
            if (key == "restoring") return "Restoring your original speakers & microphone...";
            if (key == "okInstalled") return "All set! VB-CABLE is ready and MicLink is open.";
            if (key == "okInstalledShortcut") return "All set! Desktop shortcut added and MicLink is open.";
            if (key == "okReady") return "Ready! Speakers protected and MicLink is open.";
            if (key == "okReadyShortcut") return "Ready! Desktop shortcut updated and MicLink is open.";
            if (key == "okShortcutSkipped") return "Ready! MicLink is open (shortcut skipped).";
            if (key == "okRestored") return "Original speakers and microphone restored.";
            if (key == "errRestore") return "Could not find active non-VB-CABLE devices to restore.";
            if (key == "errNoSnapshot") return "No saved audio snapshot found. Reset to active speakers & mic.";
            if (key == "errInstall") return "Installation cancelled or failed. Click Retry to try again.";
            if (key == "errSig") return "Aborted for safety: VB-Audio installer signature check failed.";
            if (key == "errReboot") return "Restart Windows to finish VB-CABLE setup, then run this helper once more.";
            if (key == "errUac") return "Admin prompt cancelled. Click Retry to finish setup.";
            if (key == "errGeneral") return "Something went wrong. Check your internet and try again.";
            if (key == "confirmRestart") return "Restart your PC now to finish VB-CABLE setup?";
            return key;
        }

        private void ApplyLanguage()
        {
            Text = GetText("windowTitle");
            RightToLeft = _isArabic ? RightToLeft.Yes : RightToLeft.No;
            RightToLeftLayout = _isArabic;

            _titleLabel.Text = GetText("windowTitle");
            _langButton.Text = GetText("langToggle");
            _statusLabel.Text = GetText(_lastStatusKey);
            _shortcutCheckBox.Text = GetText("chkShortcut");
            _restoreButton.Text = GetText("btnRestore");

            if (_rebootRequired)
            {
                _actionButton.Text = GetText("btnRestart");
            }
            else if (_lastStatusKey == "okInstalled" || _lastStatusKey == "okReady" ||
                     _lastStatusKey == "okInstalledShortcut" || _lastStatusKey == "okReadyShortcut" ||
                     _lastStatusKey == "okShortcutSkipped")
            {
                _actionButton.Text = GetText("btnOpenAgain");
            }
            else if (_lastStatusKey == "errInstall" || _lastStatusKey == "errSig" || _lastStatusKey == "errUac" || _lastStatusKey == "errGeneral")
            {
                _actionButton.Text = GetText("btnRetry");
            }
            else
            {
                _actionButton.Text = GetText("btnSetup");
            }
        }

        private void OnLangButtonClick(object sender, EventArgs e)
        {
            _isArabic = !_isArabic;
            ApplyLanguage();
        }

        private void OnActionButtonClick(object sender, EventArgs e)
        {
            if (_isBusy) return;

            if (_rebootRequired)
            {
                RestartWindows();
                return;
            }

            _createShortcut = _shortcutCheckBox.Checked;
            SetBusy(true);
            _statusLabel.ForeColor = Color.FromArgb(148, 163, 184);
            SetStatusKey("checking");

            Thread worker = new Thread(RunSetupWorkflow);
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
        }

        private void OnRestoreButtonClick(object sender, EventArgs e)
        {
            if (_isBusy) return;

            SetBusy(true);
            _statusLabel.ForeColor = Color.FromArgb(148, 163, 184);
            SetStatusKey("restoring");

            Thread worker = new Thread(RunRestoreWorkflow);
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
        }

        private void SetBusy(bool busy)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<bool>(SetBusy), busy);
                return;
            }
            _isBusy = busy;
            _actionButton.Enabled = !busy;
            _restoreButton.Enabled = !busy;
        }

        private void SetStatusKey(string key)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(SetStatusKey), key);
                return;
            }
            _lastStatusKey = key;
            _statusLabel.Text = GetText(key);
        }

        private void ShowRebootState(string statusKey)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(ShowRebootState), statusKey);
                return;
            }
            _isBusy = false;
            _rebootRequired = true;
            _lastStatusKey = statusKey;
            _statusLabel.Text = GetText(statusKey);
            _statusLabel.ForeColor = Color.FromArgb(252, 211, 77);
            _actionButton.Text = GetText("btnRestart");
            _actionButton.BackColor = Color.FromArgb(217, 119, 6);
            _actionButton.ForeColor = Color.White;
            _actionButton.Enabled = true;
            _restoreButton.Enabled = true;
        }

        private void FinishWithError(string statusKey)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(FinishWithError), statusKey);
                return;
            }
            _isBusy = false;
            _lastStatusKey = statusKey;
            _statusLabel.Text = GetText(statusKey);
            _statusLabel.ForeColor = Color.FromArgb(252, 165, 165);
            _actionButton.Text = GetText("btnRetry");
            _actionButton.BackColor = Color.FromArgb(34, 197, 94);
            _actionButton.ForeColor = Color.FromArgb(5, 20, 10);
            _actionButton.Enabled = true;
            _restoreButton.Enabled = true;
        }

        private void FinishSuccess(string statusKey)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(FinishSuccess), statusKey);
                return;
            }
            _isBusy = false;
            _rebootRequired = false;
            _lastStatusKey = statusKey;
            _statusLabel.Text = GetText(statusKey);
            _statusLabel.ForeColor = Color.FromArgb(74, 222, 128);
            _actionButton.Text = GetText("btnOpenAgain");
            _actionButton.BackColor = Color.FromArgb(34, 197, 94);
            _actionButton.ForeColor = Color.FromArgb(5, 20, 10);
            _actionButton.Enabled = true;
            _restoreButton.Enabled = true;
        }

        private void RunSetupWorkflow()
        {
            try
            {
                // 1. Snapshot original Default & Communications playback and recording devices before any change.
                AudioSnapshot snapshot = CaptureAndSaveSnapshot();

                // 2. Check if VB-CABLE endpoints are already active.
                AudioEndpointInfo cableInput;
                AudioEndpointInfo cableOutput;
                FindVbCableEndpoints(out cableInput, out cableOutput);

                bool installedNow = false;
                if (cableInput == null || cableOutput == null)
                {
                    SetStatusKey("installing");
                    int exitCode;
                    bool signatureFailed;
                    bool installOk = TryInstallVbCable(out exitCode, out signatureFailed);

                    if (signatureFailed)
                    {
                        FinishWithError("errSig");
                        return;
                    }

                    if (!installOk)
                    {
                        FinishWithError("errInstall");
                        return;
                    }

                    installedNow = true;
                    SetStatusKey("finishing");

                    // Give Windows a few seconds to register the virtual audio endpoints.
                    for (int i = 0; i < 12; i++)
                    {
                        Thread.Sleep(750);
                        FindVbCableEndpoints(out cableInput, out cableOutput);
                        if (cableInput != null && cableOutput != null) break;
                    }

                    // Exit codes 3010 / 1641 indicate a Windows restart is required.
                    if (exitCode == 3010 || exitCode == 1641 || cableInput == null || cableOutput == null)
                    {
                        RestoreSpeakersIfNeeded(snapshot);
                        ShowRebootState("errReboot");
                        return;
                    }
                }

                // 3. Restore original laptop speakers/headphones so playback audio never goes silent.
                SetStatusKey("protecting");
                RestoreSpeakersIfNeeded(snapshot);

                // 4. Set CABLE Output as both Default and Default Communications recording device.
                if (cableOutput != null)
                {
                    CoreAudioHelper.SetDefaultEndpoint(cableOutput.Id, ERole.eConsole);
                    CoreAudioHelper.SetDefaultEndpoint(cableOutput.Id, ERole.eMultimedia);
                    CoreAudioHelper.SetDefaultEndpoint(cableOutput.Id, ERole.eCommunications);
                }

                // 5. Optionally create/update Desktop shortcut pointing to ?autoCable=1&autoStart=1.
                bool shortcutAttempted = _createShortcut;
                bool shortcutOk = false;
                if (shortcutAttempted)
                {
                    string shortcutUrl = ResolveTargetUrl(true);
                    shortcutOk = CreateDesktopShortcut(shortcutUrl);
                }

                // 6. Launch MicLink in Chrome/Edge (or default browser) with ?autoCable=1.
                SetStatusKey("opening");
                LaunchMicLinkBrowser();

                if (shortcutAttempted && !shortcutOk)
                {
                    FinishSuccess("okShortcutSkipped");
                }
                else if (shortcutAttempted && shortcutOk)
                {
                    FinishSuccess(installedNow ? "okInstalledShortcut" : "okReadyShortcut");
                }
                else
                {
                    FinishSuccess(installedNow ? "okInstalled" : "okReady");
                }
            }
            catch (Win32Exception ex)
            {
                if (ex.NativeErrorCode == 1223)
                {
                    FinishWithError("errUac");
                }
                else
                {
                    FinishWithError("errGeneral");
                }
            }
            catch
            {
                FinishWithError("errGeneral");
            }
        }

        private void RunRestoreWorkflow()
        {
            try
            {
                bool hadSnapshotFile = File.Exists(SnapshotFile) || File.Exists(LegacySnapshotFile);
                AudioSnapshot snapshot = LoadSnapshot();

                bool restoredSpeaker = RestorePlaybackFromSnapshot(snapshot, true);
                bool restoredMic = RestoreRecordingFromSnapshot(snapshot);

                if (restoredSpeaker || restoredMic)
                {
                    FinishSuccess(hadSnapshotFile ? "okRestored" : "errNoSnapshot");
                }
                else
                {
                    FinishWithError("errRestore");
                }
            }
            catch
            {
                FinishWithError("errRestore");
            }
        }

        private static AudioSnapshot CaptureAndSaveSnapshot()
        {
            AudioSnapshot saved = LoadSnapshot();

            // Capture playback endpoints only when not currently VB-CABLE.
            AudioEndpointInfo renderConsole = CoreAudioHelper.GetDefaultEndpoint(EDataFlow.eRender, ERole.eConsole);
            if (renderConsole != null && !CoreAudioHelper.IsVbCableName(renderConsole.Name))
            {
                saved.PlaybackConsoleId = renderConsole.Id;
            }
            AudioEndpointInfo renderMedia = CoreAudioHelper.GetDefaultEndpoint(EDataFlow.eRender, ERole.eMultimedia);
            if (renderMedia != null && !CoreAudioHelper.IsVbCableName(renderMedia.Name))
            {
                saved.PlaybackMultimediaId = renderMedia.Id;
            }
            AudioEndpointInfo renderComm = CoreAudioHelper.GetDefaultEndpoint(EDataFlow.eRender, ERole.eCommunications);
            if (renderComm != null && !CoreAudioHelper.IsVbCableName(renderComm.Name))
            {
                saved.PlaybackCommunicationsId = renderComm.Id;
            }

            // Capture recording endpoints only when not currently VB-CABLE so we never overwrite the user's real mic.
            AudioEndpointInfo capConsole = CoreAudioHelper.GetDefaultEndpoint(EDataFlow.eCapture, ERole.eConsole);
            if (capConsole != null && !CoreAudioHelper.IsVbCableName(capConsole.Name))
            {
                saved.RecordingConsoleId = capConsole.Id;
            }
            AudioEndpointInfo capMedia = CoreAudioHelper.GetDefaultEndpoint(EDataFlow.eCapture, ERole.eMultimedia);
            if (capMedia != null && !CoreAudioHelper.IsVbCableName(capMedia.Name))
            {
                saved.RecordingMultimediaId = capMedia.Id;
            }
            AudioEndpointInfo capComm = CoreAudioHelper.GetDefaultEndpoint(EDataFlow.eCapture, ERole.eCommunications);
            if (capComm != null && !CoreAudioHelper.IsVbCableName(capComm.Name))
            {
                saved.RecordingCommunicationsId = capComm.Id;
            }

            SaveSnapshot(saved);
            return saved;
        }

        private static AudioSnapshot LoadSnapshot()
        {
            AudioSnapshot snap = new AudioSnapshot();
            try
            {
                if (File.Exists(SnapshotFile))
                {
                    string[] lines = File.ReadAllLines(SnapshotFile, Encoding.UTF8);
                    for (int i = 0; i < lines.Length; i++)
                    {
                        string line = lines[i].Trim();
                        int sep = line.IndexOf('=');
                        if (sep <= 0) continue;
                        string key = line.Substring(0, sep).Trim();
                        string val = line.Substring(sep + 1).Trim();
                        if (val.Length == 0) continue;

                        if (key == "playbackConsoleId") snap.PlaybackConsoleId = val;
                        else if (key == "playbackMultimediaId") snap.PlaybackMultimediaId = val;
                        else if (key == "playbackCommunicationsId") snap.PlaybackCommunicationsId = val;
                        else if (key == "recordingConsoleId") snap.RecordingConsoleId = val;
                        else if (key == "recordingMultimediaId") snap.RecordingMultimediaId = val;
                        else if (key == "recordingCommunicationsId") snap.RecordingCommunicationsId = val;
                    }
                }
                else if (File.Exists(LegacySnapshotFile))
                {
                    string legacyId = File.ReadAllText(LegacySnapshotFile, Encoding.UTF8).Trim();
                    if (!string.IsNullOrEmpty(legacyId))
                    {
                        snap.PlaybackConsoleId = legacyId;
                        snap.PlaybackMultimediaId = legacyId;
                        snap.PlaybackCommunicationsId = legacyId;
                    }
                }
            }
            catch
            {
                // Ignore read errors
            }
            return snap;
        }

        private static void SaveSnapshot(AudioSnapshot snap)
        {
            try
            {
                Directory.CreateDirectory(SnapshotDir);
                StringBuilder sb = new StringBuilder();
                sb.AppendLine("playbackConsoleId=" + (snap.PlaybackConsoleId ?? string.Empty));
                sb.AppendLine("playbackMultimediaId=" + (snap.PlaybackMultimediaId ?? string.Empty));
                sb.AppendLine("playbackCommunicationsId=" + (snap.PlaybackCommunicationsId ?? string.Empty));
                sb.AppendLine("recordingConsoleId=" + (snap.RecordingConsoleId ?? string.Empty));
                sb.AppendLine("recordingMultimediaId=" + (snap.RecordingMultimediaId ?? string.Empty));
                sb.AppendLine("recordingCommunicationsId=" + (snap.RecordingCommunicationsId ?? string.Empty));
                File.WriteAllText(SnapshotFile, sb.ToString(), Encoding.UTF8);
            }
            catch
            {
                // Ignore write errors
            }
        }

        private static void RestoreSpeakersIfNeeded(AudioSnapshot snapshot)
        {
            AudioEndpointInfo current = CoreAudioHelper.GetDefaultEndpoint(EDataFlow.eRender, ERole.eConsole);
            if (current != null && !CoreAudioHelper.IsVbCableName(current.Name))
            {
                // Already on a real speaker/headphone device — leave user's choice untouched.
                return;
            }
            RestorePlaybackFromSnapshot(snapshot, false);
        }

        private static bool RestorePlaybackFromSnapshot(AudioSnapshot snapshot, bool forceRestore)
        {
            List<AudioEndpointInfo> activeOutputs = CoreAudioHelper.GetActiveEndpoints(EDataFlow.eRender);
            string fallbackId = FindFirstRealEndpointId(activeOutputs);

            bool any = false;
            string consoleId = PickActiveRealId(activeOutputs, snapshot != null ? snapshot.PlaybackConsoleId : null, fallbackId);
            string mediaId = PickActiveRealId(activeOutputs, snapshot != null ? snapshot.PlaybackMultimediaId : null, consoleId ?? fallbackId);
            string commId = PickActiveRealId(activeOutputs, snapshot != null ? snapshot.PlaybackCommunicationsId : null, consoleId ?? fallbackId);

            if (!forceRestore)
            {
                AudioEndpointInfo cur = CoreAudioHelper.GetDefaultEndpoint(EDataFlow.eRender, ERole.eConsole);
                if (cur != null && !CoreAudioHelper.IsVbCableName(cur.Name)) return true;
            }

            if (!string.IsNullOrEmpty(consoleId)) any |= CoreAudioHelper.SetDefaultEndpoint(consoleId, ERole.eConsole);
            if (!string.IsNullOrEmpty(mediaId)) any |= CoreAudioHelper.SetDefaultEndpoint(mediaId, ERole.eMultimedia);
            if (!string.IsNullOrEmpty(commId)) any |= CoreAudioHelper.SetDefaultEndpoint(commId, ERole.eCommunications);
            return any;
        }

        private static bool RestoreRecordingFromSnapshot(AudioSnapshot snapshot)
        {
            List<AudioEndpointInfo> activeInputs = CoreAudioHelper.GetActiveEndpoints(EDataFlow.eCapture);
            string fallbackId = FindFirstRealEndpointId(activeInputs);

            bool any = false;
            string consoleId = PickActiveRealId(activeInputs, snapshot != null ? snapshot.RecordingConsoleId : null, fallbackId);
            string mediaId = PickActiveRealId(activeInputs, snapshot != null ? snapshot.RecordingMultimediaId : null, consoleId ?? fallbackId);
            string commId = PickActiveRealId(activeInputs, snapshot != null ? snapshot.RecordingCommunicationsId : null, consoleId ?? fallbackId);

            if (!string.IsNullOrEmpty(consoleId)) any |= CoreAudioHelper.SetDefaultEndpoint(consoleId, ERole.eConsole);
            if (!string.IsNullOrEmpty(mediaId)) any |= CoreAudioHelper.SetDefaultEndpoint(mediaId, ERole.eMultimedia);
            if (!string.IsNullOrEmpty(commId)) any |= CoreAudioHelper.SetDefaultEndpoint(commId, ERole.eCommunications);
            return any;
        }

        private static string PickActiveRealId(List<AudioEndpointInfo> endpoints, string preferredId, string fallbackId)
        {
            if (!string.IsNullOrEmpty(preferredId))
            {
                for (int i = 0; i < endpoints.Count; i++)
                {
                    if (string.Equals(endpoints[i].Id, preferredId, StringComparison.OrdinalIgnoreCase) &&
                        !CoreAudioHelper.IsVbCableName(endpoints[i].Name))
                    {
                        return endpoints[i].Id;
                    }
                }
            }
            return fallbackId;
        }

        private static string FindFirstRealEndpointId(List<AudioEndpointInfo> endpoints)
        {
            for (int i = 0; i < endpoints.Count; i++)
            {
                if (!CoreAudioHelper.IsVbCableName(endpoints[i].Name))
                {
                    return endpoints[i].Id;
                }
            }
            return null;
        }

        private static void FindVbCableEndpoints(out AudioEndpointInfo cableInput, out AudioEndpointInfo cableOutput)
        {
            cableInput = null;
            cableOutput = null;

            List<AudioEndpointInfo> renders = CoreAudioHelper.GetActiveEndpoints(EDataFlow.eRender);
            for (int i = 0; i < renders.Count; i++)
            {
                if (CoreAudioHelper.IsCableInputName(renders[i].Name))
                {
                    cableInput = renders[i];
                    break;
                }
            }

            List<AudioEndpointInfo> captures = CoreAudioHelper.GetActiveEndpoints(EDataFlow.eCapture);
            for (int i = 0; i < captures.Count; i++)
            {
                if (CoreAudioHelper.IsCableOutputName(captures[i].Name))
                {
                    cableOutput = captures[i];
                    break;
                }
            }
        }

        private static bool TryInstallVbCable(out int exitCode, out bool signatureFailed)
        {
            exitCode = -1;
            signatureFailed = false;

            // Preferred official path: verify winget works first, then run silent install.
            if (TryRunWinget(out exitCode))
            {
                return true;
            }

            // Fallback official path: download official VB-Audio zip, verify Authenticode signature, and install.
            return TryDownloadAndRunOfficialZip(out exitCode, out signatureFailed);
        }

        private static bool IsWingetResponsive(string wingetPath)
        {
            try
            {
                ProcessStartInfo probe = new ProcessStartInfo();
                probe.FileName = wingetPath;
                probe.Arguments = "--version";
                probe.UseShellExecute = false;
                probe.CreateNoWindow = true;
                probe.RedirectStandardOutput = true;
                probe.RedirectStandardError = true;

                using (Process p = Process.Start(probe))
                {
                    if (p == null) return false;
                    if (!p.WaitForExit(5000))
                    {
                        try { p.Kill(); } catch { }
                        return false;
                    }
                    return p.ExitCode == 0;
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool TryRunWinget(out int exitCode)
        {
            exitCode = -1;
            try
            {
                string wingetPath = FindOnPath("winget.exe");
                if (string.IsNullOrEmpty(wingetPath))
                {
                    string localWinget = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                        "Microsoft",
                        "WindowsApps",
                        "winget.exe"
                    );
                    if (File.Exists(localWinget)) wingetPath = localWinget;
                }

                if (string.IsNullOrEmpty(wingetPath) || !IsWingetResponsive(wingetPath))
                {
                    return false;
                }

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = wingetPath;
                psi.Arguments = "install -e --id VB-Audio.VirtualCable --accept-package-agreements --accept-source-agreements --silent";
                psi.UseShellExecute = true;
                psi.Verb = "runas";
                psi.WindowStyle = ProcessWindowStyle.Hidden;

                using (Process proc = Process.Start(psi))
                {
                    if (proc == null) return false;
                    proc.WaitForExit();
                    exitCode = proc.ExitCode;
                    // 0 = OK, 3010/1641 = reboot needed, -1978335189 = already installed/no update available
                    return exitCode == 0 || exitCode == 3010 || exitCode == 1641 || exitCode == -1978335189;
                }
            }
            catch (Win32Exception ex)
            {
                if (ex.NativeErrorCode == 1223) throw;
                return false;
            }
            catch
            {
                return false;
            }
        }

        private static bool TryDownloadAndRunOfficialZip(out int exitCode, out bool signatureFailed)
        {
            exitCode = -1;
            signatureFailed = false;
            string tempDir = Path.Combine(Path.GetTempPath(), "MicLink-VBCable-" + Guid.NewGuid().ToString("N"));
            string zipPath = Path.Combine(tempDir, "vbcable.zip");
            string extractDir = Path.Combine(tempDir, "extract");

            try
            {
                Directory.CreateDirectory(tempDir);
                Directory.CreateDirectory(extractDir);

                List<string> candidateUrls = DiscoverOfficialZipUrls();
                bool downloaded = false;

                using (WebClient wc = new WebClient())
                {
                    wc.Headers.Add("User-Agent", "MicLinkHelper/1.0");
                    for (int i = 0; i < candidateUrls.Count; i++)
                    {
                        try
                        {
                            wc.DownloadFile(candidateUrls[i], zipPath);
                            FileInfo fi = new FileInfo(zipPath);
                            if (fi.Exists && fi.Length > 100000)
                            {
                                downloaded = true;
                                break;
                            }
                        }
                        catch
                        {
                            // Try next official candidate URL
                        }
                    }
                }

                if (!downloaded) return false;

                ZipFile.ExtractToDirectory(zipPath, extractDir);

                string setupExeName = Environment.Is64BitOperatingSystem
                    ? "VBCABLE_Setup_x64.exe"
                    : "VBCABLE_Setup.exe";
                string setupExePath = FindFileRecursive(extractDir, setupExeName);
                if (string.IsNullOrEmpty(setupExePath)) return false;

                // Strictly verify Authenticode signature & VB-Audio publisher before running.
                string failureReason;
                if (!AuthenticodeVerifier.VerifyVbAudioInstaller(setupExePath, out failureReason))
                {
                    signatureFailed = true;
                    return false;
                }

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = setupExePath;
                psi.Arguments = "-i -h";
                psi.WorkingDirectory = Path.GetDirectoryName(setupExePath);
                psi.UseShellExecute = true;
                psi.Verb = "runas";
                psi.WindowStyle = ProcessWindowStyle.Hidden;

                using (Process proc = Process.Start(psi))
                {
                    if (proc == null) return false;
                    proc.WaitForExit();
                    exitCode = proc.ExitCode;
                    return exitCode == 0 || exitCode == 3010 || exitCode == 1641;
                }
            }
            catch (Win32Exception ex)
            {
                if (ex.NativeErrorCode == 1223) throw;
                return false;
            }
            catch
            {
                return false;
            }
            finally
            {
                try
                {
                    if (Directory.Exists(tempDir))
                    {
                        Directory.Delete(tempDir, true);
                    }
                }
                catch
                {
                    // Best effort cleanup
                }
            }
        }

        private static List<string> DiscoverOfficialZipUrls()
        {
            List<string> urls = new List<string>();
            try
            {
                using (WebClient wc = new WebClient())
                {
                    wc.Headers.Add("User-Agent", "MicLinkHelper/1.0");
                    string html = wc.DownloadString("https://vb-audio.com/Cable/");
                    Match match = Regex.Match(
                        html,
                        @"https://download\.vb-audio\.com/Download_CABLE/VBCABLE_Driver_Pack\d+\.zip",
                        RegexOptions.IgnoreCase
                    );
                    if (match.Success)
                    {
                        urls.Add(match.Value);
                    }
                }
            }
            catch
            {
                // Fall back to known official URLs below
            }

            string[] fallbacks = new string[]
            {
                "https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack45.zip",
                "https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack43.zip"
            };
            for (int i = 0; i < fallbacks.Length; i++)
            {
                if (!urls.Contains(fallbacks[i]))
                {
                    urls.Add(fallbacks[i]);
                }
            }
            return urls;
        }

        private static string ResolveBaseUrl()
        {
            string baseUrl = null;

            try
            {
                string configPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "helper-config.txt");
                if (File.Exists(configPath))
                {
                    string fileUrl = File.ReadAllText(configPath).Trim();
                    if (fileUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                        fileUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
                    {
                        baseUrl = fileUrl;
                    }
                }
            }
            catch
            {
                // Ignore config read error
            }

            if (string.IsNullOrEmpty(baseUrl))
            {
                string envUrl = Environment.GetEnvironmentVariable("MICLINK_URL");
                if (!string.IsNullOrEmpty(envUrl))
                {
                    string trimmed = envUrl.Trim();
                    if (trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                        trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
                    {
                        baseUrl = trimmed;
                    }
                }
            }

            if (string.IsNullOrEmpty(baseUrl))
            {
                baseUrl = AppConfig.DefaultAppUrl;
            }

            return baseUrl;
        }

        private static string AppendQueryParam(string url, string key, string value)
        {
            string fragment = string.Empty;
            int hashIdx = url.IndexOf('#');
            if (hashIdx >= 0)
            {
                fragment = url.Substring(hashIdx);
                url = url.Substring(0, hashIdx);
            }

            int qIdx = url.IndexOf('?');
            string pathPart = qIdx >= 0 ? url.Substring(0, qIdx) : url;
            string queryPart = qIdx >= 0 ? url.Substring(qIdx + 1) : string.Empty;

            List<string> pairs = new List<string>();
            bool found = false;
            if (queryPart.Length > 0)
            {
                string[] parts = queryPart.Split('&');
                for (int i = 0; i < parts.Length; i++)
                {
                    string part = parts[i];
                    if (part.Length == 0) continue;
                    int eq = part.IndexOf('=');
                    string k = eq >= 0 ? part.Substring(0, eq) : part;
                    if (string.Equals(k, key, StringComparison.OrdinalIgnoreCase))
                    {
                        pairs.Add(key + "=" + value);
                        found = true;
                    }
                    else
                    {
                        pairs.Add(part);
                    }
                }
            }

            if (!found)
            {
                pairs.Add(key + "=" + value);
            }

            return pathPart + "?" + string.Join("&", pairs.ToArray()) + fragment;
        }

        private static string ResolveTargetUrl(bool includeAutoStart)
        {
            string url = ResolveBaseUrl();
            url = AppendQueryParam(url, "autoCable", "1");
            if (includeAutoStart)
            {
                url = AppendQueryParam(url, "autoStart", "1");
            }
            return url;
        }

        private static string FindPreferredBrowser()
        {
            // Prefer Chrome or Edge because they support audio output device selection (setSinkId).
            string[] browserCandidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe")
            };

            for (int i = 0; i < browserCandidates.Length; i++)
            {
                if (File.Exists(browserCandidates[i])) return browserCandidates[i];
            }
            return null;
        }

        private bool CreateDesktopShortcut(string shortcutUrl)
        {
            try
            {
                string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                if (string.IsNullOrEmpty(desktopDir) || !Directory.Exists(desktopDir)) return false;

                string shortcutPath = Path.Combine(desktopDir, "MicLink.lnk");
                string browserPath = FindPreferredBrowser();
                string targetPath = !string.IsNullOrEmpty(browserPath) ? browserPath : "explorer.exe";
                string args = "\"" + shortcutUrl + "\"";
                string iconLocation = string.Empty;
                string exePath = Application.ExecutablePath;
                if (!string.IsNullOrEmpty(exePath) && File.Exists(exePath))
                {
                    iconLocation = exePath + ",0";
                }
                else
                {
                    string icoPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app.ico");
                    if (File.Exists(icoPath))
                    {
                        iconLocation = icoPath;
                    }
                    else if (!string.IsNullOrEmpty(browserPath))
                    {
                        iconLocation = browserPath + ",0";
                    }
                }
                string description = "MicLink - Wireless Phone Microphone";

                if (TryCreateShortcutViaCom(shortcutPath, targetPath, args, iconLocation, description))
                {
                    return true;
                }

                return TryCreateShortcutViaPowerShell(shortcutPath, targetPath, args, iconLocation, description);
            }
            catch
            {
                return false;
            }
        }

        private static bool TryCreateShortcutViaCom(
            string shortcutPath,
            string targetPath,
            string arguments,
            string iconLocation,
            string description
        )
        {
            object shell = null;
            object shortcut = null;
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return false;

                shell = Activator.CreateInstance(shellType);
                if (shell == null) return false;

                shortcut = shellType.InvokeMember(
                    "CreateShortcut",
                    BindingFlags.InvokeMethod,
                    null,
                    shell,
                    new object[] { shortcutPath }
                );
                if (shortcut == null) return false;

                Type shortcutType = shortcut.GetType();
                shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                shortcutType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
                shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                if (!string.IsNullOrEmpty(iconLocation))
                {
                    shortcutType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconLocation });
                }
                shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
                return File.Exists(shortcutPath);
            }
            catch
            {
                return false;
            }
            finally
            {
                if (shortcut != null) Marshal.ReleaseComObject(shortcut);
                if (shell != null) Marshal.ReleaseComObject(shell);
            }
        }

        private static bool TryCreateShortcutViaPowerShell(
            string shortcutPath,
            string targetPath,
            string arguments,
            string iconLocation,
            string description
        )
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "powershell.exe";
                psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:MICLINK_LNK_PATH);$s.TargetPath=$env:MICLINK_LNK_TARGET;$s.Arguments=$env:MICLINK_LNK_ARGS;$s.Description=$env:MICLINK_LNK_DESC;if($env:MICLINK_LNK_ICON){$s.IconLocation=$env:MICLINK_LNK_ICON};$s.Save()\"";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.EnvironmentVariables["MICLINK_LNK_PATH"] = shortcutPath;
                psi.EnvironmentVariables["MICLINK_LNK_TARGET"] = targetPath;
                psi.EnvironmentVariables["MICLINK_LNK_ARGS"] = arguments;
                psi.EnvironmentVariables["MICLINK_LNK_DESC"] = description;
                psi.EnvironmentVariables["MICLINK_LNK_ICON"] = iconLocation ?? string.Empty;

                using (Process p = Process.Start(psi))
                {
                    if (p == null) return false;
                    if (!p.WaitForExit(8000))
                    {
                        try { p.Kill(); } catch { }
                        return false;
                    }
                    return p.ExitCode == 0 && File.Exists(shortcutPath);
                }
            }
            catch
            {
                return false;
            }
        }

        private static void LaunchMicLinkBrowser()
        {
            string targetUrl = ResolveTargetUrl(false);
            string browserPath = FindPreferredBrowser();

            if (!string.IsNullOrEmpty(browserPath))
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = browserPath;
                psi.Arguments = "\"" + targetUrl + "\"";
                psi.UseShellExecute = true;
                Process.Start(psi);
                return;
            }

            ProcessStartInfo fallback = new ProcessStartInfo();
            fallback.FileName = targetUrl;
            fallback.UseShellExecute = true;
            Process.Start(fallback);
        }

        private void RestartWindows()
        {
            DialogResult confirm = MessageBox.Show(
                GetText("confirmRestart"),
                GetText("windowTitle"),
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question
            );
            if (confirm != DialogResult.Yes) return;

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "shutdown.exe";
            psi.Arguments = "/r /t 3";
            psi.UseShellExecute = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            Process.Start(psi);
        }

        private static string FindOnPath(string exeName)
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH");
            if (string.IsNullOrEmpty(pathEnv)) return null;
            string[] parts = pathEnv.Split(';');
            for (int i = 0; i < parts.Length; i++)
            {
                string dir = parts[i].Trim();
                if (dir.Length == 0) continue;
                string candidate = Path.Combine(dir, exeName);
                if (File.Exists(candidate)) return candidate;
            }
            return null;
        }

        private static string FindFileRecursive(string dir, string targetFileName)
        {
            try
            {
                string[] files = Directory.GetFiles(dir, targetFileName, SearchOption.AllDirectories);
                if (files.Length > 0) return files[0];
            }
            catch
            {
                // Ignore directory traversal errors
            }
            return null;
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
