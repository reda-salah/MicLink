import { useState } from 'react';
import { ChevronDown, Download, ExternalLink, Sparkles } from 'lucide-react';
import { usePreferences } from '../lib/preferences.tsx';

function getSafeHelperUrl(): string | null {
  const raw = (import.meta.env.VITE_WINDOWS_HELPER_URL as string | undefined)?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function VbCableGuide() {
  const { t } = usePreferences();
  const [manualOpen, setManualOpen] = useState(false);
  const [troubleshootOpen, setTroubleshootOpen] = useState(false);

  const helperUrl = getSafeHelperUrl();

  const steps = [
    {
      num: '1',
      title: t.vbStep1Title,
      text: t.vbStep1Text,
      link: { label: t.downloadVbCable, href: 'https://vb-audio.com/Cable/' },
    },
    {
      num: '2',
      title: t.vbStep2Title,
      text: t.vbStep2Text,
    },
    {
      num: '3',
      title: t.vbStep3Title,
      text: t.vbStep3Text,
    },
  ];

  return (
    <div className="w-full space-y-6 py-2">
      <div className="space-y-1.5">
        <h2 className="text-xl font-semibold text-[#171B1E] dark:text-[#F1F5F9] tracking-tight">
          {t.vbGuideTitle}
        </h2>
        <p className="text-sm text-[#525B63] dark:text-[#94A3B8] leading-relaxed max-w-4xl">
          {t.vbGuideSubtitle}
        </p>
      </div>

      {/* Highlighted Quick Setup Card */}
      <div className="p-6 rounded-xl bg-white border border-[#86EFAC] dark:bg-[#101814] dark:border-[#22C55E]/40 space-y-4 shadow-sm dark:shadow-none">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-base font-semibold text-[#171B1E] dark:text-[#F1F5F9]">
            <Sparkles className="w-4 h-4 text-[#16A34A] dark:text-[#22C55E] shrink-0" />
            <span>{t.vbQuickTitle}</span>
          </div>
          <p className="text-sm text-[#525B63] dark:text-[#94A3B8] leading-relaxed">
            {t.vbQuickSubtitle}
          </p>
        </div>

        {helperUrl ? (
          <a
            href={helperUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#16A34A] text-white hover:bg-[#15803D] dark:bg-[#22C55E] dark:text-[#05140A] dark:hover:bg-[#16A34A] text-sm font-semibold transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            {t.vbQuickBtn}
          </a>
        ) : (
          <div className="space-y-2.5">
            <button
              type="button"
              disabled
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#ECE8DF] text-[#64748B] dark:bg-[#181B1F] dark:text-[#64748B] text-sm font-semibold cursor-not-allowed whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              {t.vbQuickBtn}
            </button>
            <p className="text-xs text-[#64748B]">{t.vbQuickUnavailable}</p>
          </div>
        )}
      </div>

      {/* Subtle collapsible manual steps */}
      <div className="border-t border-[#E5E2DA] dark:border-[#1E2226] pt-2">
        <button
          type="button"
          onClick={() => setManualOpen((prev) => !prev)}
          aria-expanded={manualOpen}
          className="w-full py-3 flex items-center justify-between gap-4 text-start text-sm font-medium text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
        >
          <span>{t.vbManualToggle}</span>
          <ChevronDown
            className={`w-4 h-4 shrink-0 transition-transform duration-200 ${
              manualOpen ? 'rotate-180 text-[#16A34A] dark:text-[#22C55E]' : ''
            }`}
          />
        </button>

        {manualOpen && (
          <div className="pt-2 pb-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
            {steps.map((step) => (
              <div
                key={step.num}
                className="flex items-start gap-4 p-4 rounded-xl bg-white border border-[#E5E2DA] dark:bg-[#121416] dark:border-[#1E2226]"
              >
                <div className="w-7 h-7 rounded-lg bg-[#DCFCE7] text-[#15803D] dark:bg-[#122619] dark:text-[#22C55E] font-mono text-xs font-semibold tabular-nums flex items-center justify-center shrink-0">
                  {step.num}
                </div>
                <div className="space-y-1 min-w-0">
                  <div className="text-sm font-semibold text-[#171B1E] dark:text-[#F1F5F9]">
                    {step.title}
                  </div>
                  <p className="text-xs text-[#525B63] dark:text-[#94A3B8] leading-relaxed">
                    {step.text}
                  </p>
                  {step.link && (
                    <a
                      href={step.link.href}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1.5 pt-1 text-xs font-semibold text-[#15803D] hover:text-[#166534] dark:text-[#22C55E] dark:hover:text-[#4ADE80] transition-colors"
                    >
                      {step.link.label}
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Single compact troubleshooting note (collapsed by default) */}
      <div className="border-t border-[#E5E2DA] dark:border-[#1E2226] pt-2">
        <button
          type="button"
          onClick={() => setTroubleshootOpen((prev) => !prev)}
          aria-expanded={troubleshootOpen}
          className="w-full py-3 flex items-center justify-between gap-4 text-start text-sm font-medium text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
        >
          <span>{t.vbTroubleshootTitle}</span>
          <ChevronDown
            className={`w-4 h-4 shrink-0 transition-transform duration-200 ${
              troubleshootOpen ? 'rotate-180 text-[#16A34A] dark:text-[#22C55E]' : ''
            }`}
          />
        </button>
        {troubleshootOpen && (
          <p className="pb-3 text-xs text-[#525B63] dark:text-[#94A3B8] leading-relaxed max-w-4xl">
            {t.vbTroubleshootBody}
          </p>
        )}
      </div>
    </div>
  );
}
