import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type AppLanguage = 'en' | 'ar';
export type AppTheme = 'dark' | 'light';

const LANG_STORAGE_KEY = 'miclink:lang:v1';
const THEME_STORAGE_KEY = 'miclink:theme:v1';

interface PreferencesContextValue {
  lang: AppLanguage;
  theme: AppTheme;
  isRtl: boolean;
  setLang: (lang: AppLanguage) => void;
  toggleLang: () => void;
  setTheme: (theme: AppTheme) => void;
  toggleTheme: () => void;
  t: (typeof COPY)['en'];
}

const COPY = {
  en: {
    // Shared header / controls
    langToggle: 'عربي',
    langToggleAria: 'Switch language to Arabic',
    lightModeAria: 'Switch to light mode',
    darkModeAria: 'Switch to dark mode',
    sessionTab: 'Session',
    vbSetupTab: 'Setup',
    firstTimeSetup: 'First-time Setup',
    settings: 'Settings',
    startSession: 'Start Session',
    starting: 'Starting…',
    endSession: 'End Session',
    creatingSession: 'Creating session…',
    dismiss: 'Dismiss',
    reconnecting: 'Reconnecting…',
    expiresIn: 'Expires in',
    session: 'Session',
    saveQr: 'Save QR image',

    // Status labels
    statusIdle: 'Ready',
    statusWaiting: 'Waiting for phone',
    statusJoined: 'Phone joined',
    statusConnecting: 'Connecting',
    statusReconnecting: 'Reconnecting',
    statusConnected: 'Connected',
    statusConnectedTest: 'Connected (Test)',
    statusExpired: 'Expired',
    statusError: 'Connection error',

    // Hero & pairing
    heroTitle: 'Your Phone. Your Microphone. Wireless.',
    heroSubtitle:
      'Scan the QR code with your phone camera to use it as a microphone on Windows.',
    step1Title: 'Start session',
    step1Text: 'Create a private QR code.',
    step2Title: 'Scan on phone',
    step2Text: 'Open it in Chrome or Safari.',
    step3Title: 'Start speaking',
    step3Text: 'Route output to CABLE Input.',
    readyToPairTitle: 'Ready to pair',
    readyToPairText: 'Click Start Session to get a QR code for your phone.',
    mobileUrlLabel: 'Phone link',
    copyLink: 'Copy link',
    copied: 'Copied',
    qrHint: 'Scan with your phone camera. Keep both devices on the same Wi-Fi.',
    sessionIdLabel: 'Session ID',
    singleDeviceHint: 'One phone at a time',

    // Live connected view
    wirelessMic: 'Wireless microphone',
    testAudio: 'Test audio',
    connectedDeviceFallback: 'Connected phone',
    phoneMuted: 'Phone mic is muted',
    receivingLiveAudio: 'Receiving live audio',
    muteOutput: 'Mute output',
    outputMuted: 'Output muted',
    disconnectPhone: 'Disconnect phone',
    speakerLeakWarning: 'Audio is playing on laptop speakers',
    routeToCable: 'Route to CABLE Input',
    mute: 'Mute',
    enablePlaybackBanner: 'Audio playback was paused by your browser.',
    enablePlaybackBtn: 'Start audio',
    sinkUnsupportedLeakGuard:
      'Use Chrome or Edge to route audio to CABLE Input safely. Audio is paused so it will not play from your speakers.',
    sinkFailedLeakGuard:
      'Could not connect to CABLE Input. Audio is paused to prevent speaker sound — check your output device.',
    meterLiveMic: 'Microphone level',
    meterTestSound: 'Test sound output',
    meterIncomingTest: 'Incoming test audio',
    meterMuted: 'Muted',

    // Audio output controls
    audioOutputHeading: 'Audio output',
    outputDeviceLabel: 'Output device',
    refreshList: 'Refresh',
    systemDefaultOutput: 'System default output',
    detectedPrefix: 'Detected:',
    autoRoutedPrefix: 'Auto-routed to',
    selectCableHint: 'Choose CABLE Input for Zoom, Meet, or Teams.',
    outputVolumeLabel: 'Output volume',
    volumeHint: 'Slide above 100% to boost quiet mics.',
    muteOutputAria: 'Mute output',
    unmuteOutputAria: 'Unmute output',

    // Compact VB-CABLE strip
    vbCable: 'VB-CABLE',
    vbDetected: 'Detected',
    vbMissing: 'Missing',
    vbPermissionNeeded: 'Allow mic access to detect audio devices',
    vbPermissionDenied: 'Mic access blocked — allow it in browser settings to detect devices',
    downloadVbCable: 'Download VB-CABLE',
    recheck: 'Re-check',
    vbTip: 'No laptop sound after install? Set Windows default speaker back to your speakers.',

    // Advanced section
    advanced: 'Advanced',
    playTestSound: 'Play test sound',
    stopTestSound: 'Stop test sound',
    regenerateQr: 'Regenerate QR',
    connectionStats: 'Connection stats',
    pathPrefix: 'Path:',
    statRtt: 'Round-Trip Time',
    statRttSub: 'Measured RTT',
    statJitter: 'Jitter',
    statJitterSub: 'Inbound RTP',
    statLoss: 'Packet Loss',
    statLossSub: 'Delta interval',
    statBitrate: 'Audio Bitrate',
    statBitrateSub: 'Measured recv',
    statCodec: 'Codec',
    statCodecSub: 'Negotiated',
    statQuality: 'Link Quality',
    statQualitySampling: 'Sampling…',
    statQualityOffline: 'Not connected',
    phoneProcessing: 'Phone mic processing',
    syncedLive: 'Synced live',
    appliedOnConnect: 'Applied on connect',
    noiseSuppression: 'Noise suppression',
    noiseSuppressionDesc: 'Reduces background hum on the phone.',
    echoCancellation: 'Echo cancellation',
    echoCancellationDesc:
      'Helps prevent feedback near speakers. Leaving it off is recommended for laptop calls without headphones.',
    autoGainControl: 'Auto gain control',
    autoGainControlDesc: 'Balances quiet and loud speech.',
    echoGateTitle: 'Speaker echo gate',
    echoGateDesc: 'Gently lowers speaker bleed between sentences on the desktop.',
    echoGateOff: 'Off',
    echoGateLight: 'Light',
    echoGateMedium: 'Medium',
    echoGateStrong: 'Strong',
    echoGateOpen: 'Open',
    echoGateClosed: 'Closed',
    echoGateThreshold: 'Threshold',
    echoGateCalibrate: 'Measure echo (2s)',
    echoGateCalibrating: 'Measuring… (2s)',
    echoGateCalibrateHint: 'Stay silent for 2 seconds while call audio plays.',
    echoGateBackgroundNote: 'Runs on the audio thread so it stays active in background tabs.',
    browserOn: 'on',
    browserOff: 'off',
    browserPrefix: 'browser:',
    mobileInputGain: 'Phone mic gain',
    unsupported: '(unsupported)',

    // VB-CABLE Guide (Quick Setup + manual steps)
    vbGuideTitle: 'One-time PC Setup',
    vbGuideSubtitle:
      'To let apps like Zoom, WhatsApp, and Discord use your phone as a mic, this one-click setup installs the free VB-CABLE audio driver.',
    vbQuickTitle: 'Quick Setup (Recommended)',
    vbQuickSubtitle:
      'Installs VB-CABLE, keeps your laptop speakers working, and configures MicLink automatically.',
    vbQuickBtn: 'Download Windows Helper',
    vbQuickUnavailable:
      'Windows Helper download link is not published yet. Use the manual steps below.',
    vbManualToggle: 'Or set it up manually',
    vbStep1Title: 'Install VB-CABLE',
    vbStep1Text: 'Download and install VB-CABLE.',
    vbStep2Title: 'Select CABLE Input in MicLink',
    vbStep2Text: 'On the Session tab, pick "CABLE Input" as your Output device.',
    vbStep3Title: 'Select CABLE Output in your app',
    vbStep3Text: 'In Zoom, Meet, or Teams, pick "CABLE Output" as your Microphone.',
    vbTroubleshootTitle: 'No laptop sound after install?',
    vbTroubleshootBody:
      'Open Windows Sound settings and switch your default speaker back to your normal speakers or headphones.',
    autoCableUnlockText: 'Click Allow so MicLink can connect your phone audio to CABLE Input.',
    autoCableUnlockBtn: 'Allow',
    autoCableApplied: 'CABLE Input selected automatically.',

    // Settings Drawer
    settingsTitle: 'Settings',
    closeSettingsAria: 'Close settings',
    sessionTimeout: 'Session timeout',
    sessionTimeoutDesc: 'Expires the QR link automatically.',
    appliesToNewSessions: 'Applies to new sessions.',
    lowLatencyMode: 'Low-latency mode',
    lowLatencyModeDesc: 'Keeps voice delay low during calls. Applies on next connect.',

    // Mobile page
    mobileTestBanner: 'Test mode: sends a generated chime instead of your mic.',
    mobileValidating: 'Checking session link…',
    mobileInvalidTitle: 'Cannot join session',
    mobileExpiredTitle: 'Session expired',
    mobileOccupiedTitle: 'Another phone is connected',
    mobileOccupiedText: 'Another mobile microphone is already connected to this session.',
    mobileEndedTitle: 'Session ended',
    mobileDisconnectedTitle: 'Disconnected',
    mobileDisconnectedText:
      'Your microphone is off. Scan the QR code on your PC to connect again.',
    mobileReconnect: 'Reconnect',
    mobileWaitingPc: 'Waiting for PC',
    mobileReady: 'Ready',
    mobileConnecting: 'Connecting…',
    mobileAllowMic: 'Allow mic…',
    mobileLive: 'Live',
    mobileLiveMuted: 'Live · Muted',
    mobileLiveGood: 'Live · Good connection',
    mobileLiveFair: 'Live · Fair connection',
    mobileLiveWeak: 'Live · Weak connection',
    mobileUnavailable: 'Unavailable',
    mobileMicLevel: 'Microphone',
    mobileWaitingStart: 'Tap below to start',
    mobileTestOutput: 'Test audio',
    mobileInputMic: 'Microphone',
    mobileKeepAwakeLabel: 'Keep screen awake:',
    mobileAwakeActive: 'On',
    mobileAwakeInactive: 'Off',
    mobileAwakeUnavailable: 'Unavailable',
    mobileKeepAwakeBtn: 'Keep awake',
    mobileStayOpenNote:
      'Keep this page open while speaking. Locking your phone may pause the mic.',
    mobileActivateBtn: 'Start microphone',
    mobileStartTestBtn: 'Start test audio',
    mobileRequestingBtn: 'Allow microphone…',
    mobileMuteBtn: 'Mute',
    mobileUnmuteBtn: 'Unmute',
    mobileEndBtn: 'End',
    mobileEndAria: 'Disconnect microphone',
  },
  ar: {
    // Shared header / controls
    langToggle: 'EN',
    langToggleAria: 'تغيير اللغة إلى الإنجليزية',
    lightModeAria: 'التبديل للوضع الفاتح',
    darkModeAria: 'التبديل للوضع الداكن',
    sessionTab: 'الجلسة',
    vbSetupTab: 'الإعداد',
    firstTimeSetup: 'إعداد أول مرة',
    settings: 'الإعدادات',
    startSession: 'ابدأ الجلسة',
    starting: 'جاري البدء…',
    endSession: 'إنهاء الجلسة',
    creatingSession: 'جاري الإنشاء…',
    dismiss: 'إغلاق',
    reconnecting: 'جاري إعادة الاتصال…',
    expiresIn: 'تنتهي خلال',
    session: 'جلسة',
    saveQr: 'حفظ رمز QR',

    // Status labels
    statusIdle: 'جاهز',
    statusWaiting: 'بانتظار الهاتف',
    statusJoined: 'تم انضمام الهاتف',
    statusConnecting: 'جاري الاتصال',
    statusReconnecting: 'إعادة الاتصال',
    statusConnected: 'متصل',
    statusConnectedTest: 'متصل (تجربة)',
    statusExpired: 'انتهت الجلسة',
    statusError: 'خطأ في الاتصال',

    // Hero & pairing
    heroTitle: 'موبايلك هو المايك. لاسلكياً.',
    heroSubtitle: 'امسح رمز QR بكاميرا الهاتف لاستخدامه كـ مايكروفون على ويندوز.',
    step1Title: 'ابدأ الجلسة',
    step1Text: 'أنشئ رمز QR خاصاً بك.',
    step2Title: 'امسح بالهاتف',
    step2Text: 'افتح الرابط في كروم أو سفاري.',
    step3Title: 'ابدأ الكلام',
    step3Text: 'اختر CABLE Input كمخرج صوت.',
    readyToPairTitle: 'جاهز للربط',
    readyToPairText: 'اضغط "ابدأ الجلسة" لإنشاء رمز QR لهاتفك.',
    mobileUrlLabel: 'رابط الهاتف',
    copyLink: 'نسخ الرابط',
    copied: 'تم النسخ',
    qrHint: 'امسح الرمز بكاميرا الهاتف. يفضّل أن يكون الجهازان على نفس شبكة الواي فاي.',
    sessionIdLabel: 'رقم الجلسة',
    singleDeviceHint: 'هاتف واحد في كل مرة',

    // Live connected view
    wirelessMic: 'مايكروفون لاسلكي',
    testAudio: 'صوت تجريبي',
    connectedDeviceFallback: 'الهاتف المتصل',
    phoneMuted: 'مايك الهاتف مكتوم',
    receivingLiveAudio: 'يصل الصوت الآن',
    muteOutput: 'كتم الصوت',
    outputMuted: 'الصوت مكتوم',
    disconnectPhone: 'فصل الهاتف',
    speakerLeakWarning: 'الصوت يعمل حالياً من سماعة اللابتوب',
    routeToCable: 'تحويل إلى CABLE Input',
    mute: 'كتم',
    enablePlaybackBanner: 'المتصفح أوقف تشغيل الصوت مؤقتاً.',
    enablePlaybackBtn: 'ابدأ الصوت',
    sinkUnsupportedLeakGuard:
      'استخدم Chrome أو Edge لتوجيه الصوت إلى CABLE Input بأمان. أوقفنا الصوت مؤقتاً حتى لا يخرج من السماعة.',
    sinkFailedLeakGuard:
      'تعذّر التوصيل إلى CABLE Input. أوقفنا الصوت مؤقتاً لمنع خروجه من السماعة — تحقّق من جهاز الإخراج.',
    meterLiveMic: 'مستوى المايك',
    meterTestSound: 'صوت الاختبار',
    meterIncomingTest: 'صوت اختبار وارد',
    meterMuted: 'مكتوم',

    // Audio output controls
    audioOutputHeading: 'إخراج الصوت',
    outputDeviceLabel: 'جهاز الإخراج',
    refreshList: 'تحديث',
    systemDefaultOutput: 'سماعة النظام الافتراضية',
    detectedPrefix: 'موجود:',
    autoRoutedPrefix: 'تم التحويل تلقائياً إلى',
    selectCableHint: 'اختر CABLE Input للعمل مع Zoom أو Meet أو Teams.',
    outputVolumeLabel: 'مستوى الصوت',
    volumeHint: 'ارفع عن 100% لتقوية الصوت الهادئ.',
    muteOutputAria: 'كتم الصوت',
    unmuteOutputAria: 'إلغاء كتم الصوت',

    // Compact VB-CABLE strip
    vbCable: 'VB-CABLE',
    vbDetected: 'مثبّت',
    vbMissing: 'غير مثبّت',
    vbPermissionNeeded: 'اسمح بالوصول للمايك لاكتشاف أجهزة الصوت',
    vbPermissionDenied: 'تم رفض إذن المايك — اسمح به من إعدادات المتصفح لاكتشاف الأجهزة',
    downloadVbCable: 'تحميل VB-CABLE',
    recheck: 'إعادة فحص',
    vbTip: 'اختفى صوت اللابتوب بعد التثبيت؟ أعد سماعة ويندوز الافتراضية إلى سماعتك العادية.',

    // Advanced section
    advanced: 'خيارات متقدمة',
    playTestSound: 'تشغيل صوت اختبار',
    stopTestSound: 'إيقاف صوت الاختبار',
    regenerateQr: 'تغيير رمز QR',
    connectionStats: 'إحصائيات الاتصال',
    pathPrefix: 'المسار:',
    statRtt: 'زمن الاستجابة',
    statRttSub: 'القياس الفعلي',
    statJitter: 'التذبذب',
    statJitterSub: 'الاستقبال',
    statLoss: 'فقد الحزم',
    statLossSub: 'النسبة الحالية',
    statBitrate: 'معدل البت',
    statBitrateSub: 'الاستقبال',
    statCodec: 'الترميز',
    statCodecSub: 'المتفق عليه',
    statQuality: 'جودة الاتصال',
    statQualitySampling: 'جاري القياس…',
    statQualityOffline: 'غير متصل',
    phoneProcessing: 'معالجة صوت الهاتف',
    syncedLive: 'متزامن مباشرة',
    appliedOnConnect: 'يطبق عند الاتصال',
    noiseSuppression: 'تقليل الضوضاء',
    noiseSuppressionDesc: 'يخفف صوت المروحة والخلفية من الهاتف.',
    echoCancellation: 'إلغاء الصدى',
    echoCancellationDesc:
      'يساعد على منع تداخل الصوت قرب السماعات. يُنصح بإيقافه أثناء مكالمات اللابتوب بدون سماعة رأس.',
    autoGainControl: 'موازنة الصوت تلقائياً',
    autoGainControlDesc: 'يوازن بين الصوت المنخفض والمرتفع.',
    echoGateTitle: 'بوابة تقليل الصدى',
    echoGateDesc: 'يخفض تسرب صوت السبيكر بين الجمل تلقائياً من الكمبيوتر.',
    echoGateOff: 'إيقاف',
    echoGateLight: 'خفيف',
    echoGateMedium: 'متوسط',
    echoGateStrong: 'قوي',
    echoGateOpen: 'مفتوحة',
    echoGateClosed: 'مغلقة',
    echoGateThreshold: 'الحد (Threshold)',
    echoGateCalibrate: 'معايرة الصدى (ثانيتين)',
    echoGateCalibrating: 'جاري القياس… (ثانيتين)',
    echoGateCalibrateHint: 'ابقَ صامتاً لمدة ثانيتين أثناء تشغيل صوت المكالمة.',
    echoGateBackgroundNote: 'تعمل على مسار الصوت مباشرة لتظل فعّالة في الخلفية.',
    browserOn: 'يعمل',
    browserOff: 'متوقف',
    browserPrefix: 'المتصفح:',
    mobileInputGain: 'قوة مايك الهاتف',
    unsupported: '(غير مدعوم)',

    // VB-CABLE Guide (Quick Setup + manual steps)
    vbGuideTitle: 'تجهيز اللابتوب (مرة واحدة)',
    vbGuideSubtitle:
      'عشان برامج زي Zoom وWhatsApp وDiscord تقرأ موبايلك كمايك، الإعداد ده بيثبّت أداة VB-CABLE المجانية بضغطة واحدة.',
    vbQuickTitle: 'الإعداد السريع (مُوصى به)',
    vbQuickSubtitle:
      'يثبّت VB-CABLE تلقائياً، ويحافظ على صوت اللابتوب، ويجهّز MicLink بضغطة واحدة.',
    vbQuickBtn: 'تحميل مساعد ويندوز',
    vbQuickUnavailable:
      'رابط مساعد ويندوز غير متاح حالياً. يمكنك استخدام الخطوات اليدوية بالأسفل.',
    vbManualToggle: 'أو أعدّه يدوياً',
    vbStep1Title: 'ثبّت برنامج VB-CABLE',
    vbStep1Text: 'حمّل البرنامج وثبّته، ثم أعد تشغيل ويندوز.',
    vbStep2Title: 'اختر CABLE Input في MicLink',
    vbStep2Text: 'من تبويب الجلسة، اختر "CABLE Input" كجهاز إخراج.',
    vbStep3Title: 'اختر CABLE Output في برنامجك',
    vbStep3Text: 'في Zoom أو Meet أو Teams، اختر "CABLE Output" كـ مايكروفون.',
    vbTroubleshootTitle: 'اختفى صوت اللابتوب بعد التثبيت؟',
    vbTroubleshootBody:
      'افتح إعدادات الصوت في ويندوز وأعد السماعة الافتراضية إلى سماعتك العادية أو السماعات الرأسية.',
    autoCableUnlockText: 'اضغط Allow عشان نوصل صوت الموبايل على CABLE Input.',
    autoCableUnlockBtn: 'Allow',
    autoCableApplied: 'تم اختيار CABLE Input تلقائياً.',

    // Settings Drawer
    settingsTitle: 'الإعدادات',
    closeSettingsAria: 'إغلاق الإعدادات',
    sessionTimeout: 'مدة الجلسة',
    sessionTimeoutDesc: 'تُنهي رابط QR تلقائياً بعد هذه المدة.',
    appliesToNewSessions: 'يطبق على الجلسات الجديدة.',
    lowLatencyMode: 'وضع الاستجابة السريعة',
    lowLatencyModeDesc: 'يقلل تأخر الصوت أثناء المكالمات. يطبق عند الاتصال القادم.',

    // Mobile page
    mobileTestBanner: 'وضع الاختبار: يرسل نغمة تجريبية بدلاً من المايك.',
    mobileValidating: 'جاري التحقق من الرابط…',
    mobileInvalidTitle: 'تعذّر الانضمام للجلسة',
    mobileExpiredTitle: 'انتهت صلاحية الجلسة',
    mobileOccupiedTitle: 'يوجد هاتف آخر متصل',
    mobileOccupiedText: 'يوجد ميكروفون هاتف آخر متصل بهذه الجلسة بالفعل.',
    mobileEndedTitle: 'انتهت الجلسة',
    mobileDisconnectedTitle: 'تم فصل الاتصال',
    mobileDisconnectedText: 'تم إيقاف المايك. امسح رمز QR من الكمبيوتر للاتصال مجدداً.',
    mobileReconnect: 'إعادة الاتصال',
    mobileWaitingPc: 'بانتظار الكمبيوتر',
    mobileReady: 'جاهز',
    mobileConnecting: 'جاري الاتصال…',
    mobileAllowMic: 'اسمح بالمايك…',
    mobileLive: 'مباشر',
    mobileLiveMuted: 'مباشر · مكتوم',
    mobileLiveGood: 'مباشر · اتصال ممتاز',
    mobileLiveFair: 'مباشر · اتصال مقبول',
    mobileLiveWeak: 'مباشر · اتصال ضعيف',
    mobileUnavailable: 'غير متاح',
    mobileMicLevel: 'المايكروفون',
    mobileWaitingStart: 'اضغط بالأسفل للبدء',
    mobileTestOutput: 'صوت تجريبي',
    mobileInputMic: 'المايكروفون',
    mobileKeepAwakeLabel: 'إبقاء الشاشة مضاءة:',
    mobileAwakeActive: 'يعمل',
    mobileAwakeInactive: 'متوقف',
    mobileAwakeUnavailable: 'غير متاح',
    mobileKeepAwakeBtn: 'تفعيل',
    mobileStayOpenNote: 'اترك هذه الصفحة مفتوحة أثناء الكلام. قفل الشاشة قد يوقف المايك.',
    mobileActivateBtn: 'تشغيل المايك',
    mobileStartTestBtn: 'تشغيل صوت الاختبار',
    mobileRequestingBtn: 'بانتظار الإذن…',
    mobileMuteBtn: 'كتم',
    mobileUnmuteBtn: 'إلغاء الكتم',
    mobileEndBtn: 'إنهاء',
    mobileEndAria: 'فصل المايكروفون',
  },
};

function readStoredLang(): AppLanguage {
  if (typeof window === 'undefined') return 'en';
  try {
    return window.localStorage.getItem(LANG_STORAGE_KEY) === 'ar' ? 'ar' : 'en';
  } catch {
    return 'en';
  }
}

function readStoredTheme(): AppTheme {
  if (typeof window === 'undefined') return 'dark';
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<AppLanguage>(() => readStoredLang());
  const [theme, setThemeState] = useState<AppTheme>(() => readStoredTheme());

  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang;
    root.dir = lang === 'ar' ? 'rtl' : 'ltr';
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // ignore
    }
  }, [lang]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', theme === 'dark' ? '#0A0B0C' : '#F7F5F0');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const setLang = useCallback((next: AppLanguage) => setLangState(next), []);
  const toggleLang = useCallback(
    () => setLangState((prev) => (prev === 'en' ? 'ar' : 'en')),
    []
  );
  const setTheme = useCallback((next: AppTheme) => setThemeState(next), []);
  const toggleTheme = useCallback(
    () => setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark')),
    []
  );

  const value = useMemo<PreferencesContextValue>(
    () => ({
      lang,
      theme,
      isRtl: lang === 'ar',
      setLang,
      toggleLang,
      setTheme,
      toggleTheme,
      t: COPY[lang],
    }),
    [lang, theme, setLang, toggleLang, setTheme, toggleTheme]
  );

  return (
    <PreferencesContext.Provider value={value}>
      {children}
    </PreferencesContext.Provider>
  );
}

export function usePreferences() {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    throw new Error('usePreferences must be used within PreferencesProvider');
  }
  return ctx;
}
