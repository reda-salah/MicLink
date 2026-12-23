import { Bug, Github } from 'lucide-react';

const GITHUB_URL = 'https://github.com/reda-salah/MicLink';
const ISSUES_URL = 'https://github.com/reda-salah/MicLink/issues';
const WHATSAPP_URL =
  'https://wa.me/201203926206?text=Hi%20Reda%2C%20I%20would%20love%20to%20collaborate%20or%20build%20together!';

function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.86 9.86 0 0 0 4.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2Zm0 18.18h-.01a8.2 8.2 0 0 1-4.18-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.18 8.18 0 0 1-1.26-4.41c0-4.54 3.7-8.24 8.24-8.24 2.2 0 4.27.86 5.83 2.42a8.18 8.18 0 0 1 2.41 5.82c0 4.55-3.7 8.27-8.24 8.27Zm4.52-6.17c-.25-.12-1.47-.72-1.7-.8-.22-.09-.39-.12-.55.12-.17.25-.64.81-.78.98-.14.16-.29.18-.54.06-.25-.12-1.05-.39-2-1.23-.74-.66-1.24-1.47-1.38-1.72-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.13-.15.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.55-1.34-.76-1.84-.2-.48-.41-.41-.56-.42h-.47c-.17 0-.43.06-.66.31-.23.25-.86.85-.86 2.06 0 1.22.89 2.39 1.01 2.56.12.16 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.68-1.18.2-.58.2-1.07.14-1.18-.06-.1-.23-.16-.47-.29Z" />
    </svg>
  );
}

interface AppFooterProps {
  variant?: 'desktop' | 'mobile';
}

export function AppFooter({ variant = 'desktop' }: AppFooterProps) {
  if (variant === 'mobile') {
    return (
      <footer
        dir="ltr"
        className="w-full mt-6 border-t border-[#D8D3C8] dark:border-[#252A31] bg-[#EFECE4]/80 dark:bg-[#0E1013]"
      >
        <div className="w-full max-w-md mx-auto px-5 py-5 text-[11px] text-[#64748B] dark:text-[#94A3B8] space-y-3 text-center">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
              <span className="text-[#3E464D] dark:text-[#CBD5E1] font-medium">
                © 2026 MicLink — Built by Reda Salah
              </span>
              <span className="font-mono text-[10px] leading-none px-1.5 py-0.5 rounded border border-[#D8D3C8] bg-white/80 text-[#525B63] dark:border-[#2A3036] dark:bg-[#14171B] dark:text-[#94A3B8] tabular-nums">
                v1.0.0
              </span>
            </div>
            <p className="text-[#64748B]">Peer-to-peer audio • No server storage</p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors"
            >
              <Github className="w-3.5 h-3.5 shrink-0" />
              <span>GitHub</span>
            </a>
            <a
              href={ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors"
            >
              <Bug className="w-3.5 h-3.5 shrink-0" />
              <span>Report a Bug</span>
            </a>
          </div>

          <div>
            <a
              href={WHATSAPP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full border border-[#D8D3C8] bg-white/60 text-[#3E464D] hover:border-[#16A34A]/60 hover:bg-[#16A34A]/10 hover:text-[#15803D] dark:border-[#2A3036] dark:bg-[#12151A] dark:text-[#CBD5E1] dark:hover:border-[#22C55E]/50 dark:hover:bg-[#22C55E]/10 dark:hover:text-[#4ADE80] transition-colors"
            >
              <WhatsAppIcon className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E] shrink-0" />
              <span>Want to build something together? Chat on WhatsApp</span>
            </a>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <footer
      dir="ltr"
      className="w-full mt-auto border-t border-[#D8D3C8] dark:border-[#252A31] bg-[#EFECE4]/80 dark:bg-[#0E1013]"
    >
      <div className="w-full px-6 lg:px-10 py-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4 text-xs text-[#64748B] dark:text-[#94A3B8]">
        {/* Left side: Copyright + version + privacy note */}
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="text-[#3E464D] dark:text-[#CBD5E1] font-medium">
              © 2026 MicLink — Built by Reda Salah
            </span>
            <span className="font-mono text-[11px] leading-none px-1.5 py-0.5 rounded border border-[#D8D3C8] bg-white/80 text-[#525B63] dark:border-[#2A3036] dark:bg-[#14171B] dark:text-[#94A3B8] tabular-nums">
              v1.0.0
            </span>
          </div>
          <p className="text-[#64748B]">Peer-to-peer audio • No server storage</p>
        </div>

        {/* Right side: Links + subtle WhatsApp collaboration pill */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 shrink-0">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors whitespace-nowrap"
          >
            <Github className="w-3.5 h-3.5 shrink-0" />
            <span>GitHub</span>
          </a>
          <a
            href={ISSUES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors whitespace-nowrap"
          >
            <Bug className="w-3.5 h-3.5 shrink-0" />
            <span>Report a Bug</span>
          </a>
          <a
            href={WHATSAPP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-[#D8D3C8] bg-white/60 text-[#3E464D] hover:border-[#16A34A]/60 hover:bg-[#16A34A]/10 hover:text-[#15803D] dark:border-[#2A3036] dark:bg-[#12151A] dark:text-[#CBD5E1] dark:hover:border-[#22C55E]/50 dark:hover:bg-[#22C55E]/10 dark:hover:text-[#4ADE80] transition-colors whitespace-nowrap"
          >
            <WhatsAppIcon className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E] shrink-0" />
            <span>Want to build something together? Chat on WhatsApp</span>
          </a>
        </div>
      </div>
    </footer>
  );
}
