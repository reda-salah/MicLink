import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Download } from 'lucide-react';
import { usePreferences } from '../lib/preferences.tsx';

interface QrCodePlateProps {
  url: string;
  sessionId: string;
}

export function QrCodePlate({ url, sessionId }: QrCodePlateProps) {
  const { t } = usePreferences();
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setError(null);
    QRCode.toDataURL(url, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 480,
      color: {
        dark: '#0A0B0C',
        light: '#FFFFFF',
      },
    })
      .then((rendered) => {
        if (active) setDataUrl(rendered);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to generate QR code.');
        }
      });

    return () => {
      active = false;
    };
  }, [url]);

  const handleDownload = () => {
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `miclink-${sessionId}.png`;
    link.click();
  };

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="w-[228px] h-[228px] rounded-xl bg-white p-3 flex items-center justify-center border border-[#E5E2DA] dark:border-[#2A3036] shadow-sm dark:shadow-none">
        {error ? (
          <p className="text-xs text-[#DC2626] text-center px-3">{error}</p>
        ) : dataUrl ? (
          <img
            src={dataUrl}
            alt={`QR code to connect mobile microphone to session ${sessionId}`}
            className="w-full h-full object-contain rounded-sm"
            draggable={false}
          />
        ) : (
          <div className="w-full h-full rounded-sm bg-[#EFECE4] dark:bg-[#1E2226] animate-pulse" />
        )}
      </div>

      {dataUrl && (
        <button
          type="button"
          onClick={handleDownload}
          className="inline-flex items-center gap-1.5 text-xs text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          {t.saveQr}
        </button>
      )}
    </div>
  );
}
