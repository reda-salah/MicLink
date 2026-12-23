import { X } from 'lucide-react';
import { usePreferences } from '../lib/preferences.tsx';

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  ttlMinutes: number;
  onTtlChange: (minutes: number) => void;
  preferOpusLowLatency: boolean;
  onPreferOpusLowLatencyChange: (enabled: boolean) => void;
  hasActiveSession: boolean;
}

const TTL_OPTIONS = [15, 30, 60, 120];

export function SettingsDrawer({
  open,
  onClose,
  ttlMinutes,
  onTtlChange,
  preferOpusLowLatency,
  onPreferOpusLowLatencyChange,
  hasActiveSession,
}: SettingsDrawerProps) {
  const { t } = usePreferences();

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={t.settingsTitle}
    >
      <div
        className="absolute inset-0 bg-black/40 dark:bg-black/60 backdrop-blur-[2px]"
        onClick={onClose}
      />

      <aside className="relative z-10 w-full max-w-md h-full bg-[#F7F5F0] dark:bg-[#121416] border-s border-[#E5E2DA] dark:border-[#1E2226] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E2DA] dark:border-[#1E2226]">
          <h2 className="text-base font-semibold text-[#171B1E] dark:text-[#F1F5F9]">
            {t.settingsTitle}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeSettingsAria}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-[#525B63] hover:text-[#171B1E] hover:bg-[#ECE8DF] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] dark:hover:bg-[#181B1F] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-8">
          {/* Session timeout */}
          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-medium text-[#171B1E] dark:text-[#F1F5F9]">
                {t.sessionTimeout}
              </h3>
              <p className="text-xs text-[#525B63] dark:text-[#94A3B8] mt-1">
                {t.sessionTimeoutDesc}
              </p>
            </div>
            <div
              dir="ltr"
              className="grid grid-cols-4 gap-1.5 p-1 rounded-lg bg-[#ECE8DF] border border-[#E5E2DA] dark:bg-[#0A0B0C] dark:border-[#1E2226]"
            >
              {TTL_OPTIONS.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => onTtlChange(mins)}
                  className={`py-2 text-xs font-mono tabular-nums rounded-md transition-colors cursor-pointer ${
                    ttlMinutes === mins
                      ? 'bg-white text-[#15803D] shadow-sm dark:bg-[#181B1F] dark:text-[#22C55E] dark:shadow-none font-medium'
                      : 'text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                  }`}
                >
                  {mins}m
                </button>
              ))}
            </div>
            {hasActiveSession && (
              <p className="text-[11px] text-[#64748B]">{t.appliesToNewSessions}</p>
            )}
          </section>

          {/* Low-latency mode */}
          <section className="space-y-3 pt-6 border-t border-[#E5E2DA] dark:border-[#1E2226]">
            <label className="flex items-start justify-between gap-4 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-[#171B1E] dark:text-[#F1F5F9]">
                  {t.lowLatencyMode}
                </div>
                <p className="text-xs text-[#525B63] dark:text-[#94A3B8] mt-1 leading-relaxed">
                  {t.lowLatencyModeDesc}
                </p>
              </div>
              <input
                type="checkbox"
                checked={preferOpusLowLatency}
                onChange={(e) => onPreferOpusLowLatencyChange(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#16A34A] dark:accent-[#22C55E] shrink-0 cursor-pointer"
              />
            </label>
          </section>
        </div>
      </aside>
    </div>
  );
}
