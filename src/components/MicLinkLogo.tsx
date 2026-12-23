interface MicLinkLogoProps {
  size?: 'sm' | 'md';
}

export function MicLinkLogo({ size = 'md' }: MicLinkLogoProps) {
  const iconSize = size === 'sm' ? 20 : 22;
  const textClass = size === 'sm' ? 'text-base' : 'text-[17px]';
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 select-none">
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          x="1"
          y="1"
          width="22"
          height="22"
          rx="6"
          className="fill-white stroke-[#16A34A] dark:fill-[#121416] dark:stroke-[#22C55E]"
          strokeWidth="1.5"
        />
        <rect
          x="6.5"
          y="9"
          width="2.2"
          height="6"
          rx="1.1"
          className="fill-[#64748B] dark:fill-[#94A3B8]"
        />
        <rect
          x="10.9"
          y="5.5"
          width="2.2"
          height="13"
          rx="1.1"
          className="fill-[#16A34A] dark:fill-[#22C55E]"
        />
        <rect
          x="15.3"
          y="8"
          width="2.2"
          height="8"
          rx="1.1"
          className="fill-[#64748B] dark:fill-[#94A3B8]"
        />
      </svg>
      <span
        className={`${textClass} font-semibold tracking-tight text-[#171B1E] dark:text-[#F1F5F9]`}
        dir="ltr"
      >
        MicLink
      </span>
    </span>
  );
}
