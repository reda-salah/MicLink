import { useEffect, useRef, useState } from 'react';
import { computeAudioLevels } from '../lib/audioUtils.ts';
import { usePreferences } from '../lib/preferences.tsx';
import type { AudioLevelSnapshot } from '../types/miclink.ts';

interface AudioMeterProps {
  stream: MediaStream | null;
  muted?: boolean;
  label?: string;
  compact?: boolean;
  showWaveform?: boolean;
}

const SEGMENTS = 32;

export function AudioMeter({
  stream,
  muted = false,
  label = 'Input Signal',
  compact = false,
  showWaveform = true,
}: AudioMeterProps) {
  const { theme, t } = usePreferences();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [levels, setLevels] = useState<AudioLevelSnapshot>({
    rms: 0,
    peak: 0,
    dbfs: -60,
    clipping: false,
  });
  const [peakHold, setPeakHold] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    const idleLineColor = theme === 'dark' ? '#252A30' : '#D8D4C9';
    const zeroLineColor =
      theme === 'dark' ? 'rgba(148, 163, 184, 0.14)' : 'rgba(82, 91, 99, 0.18)';
    const activeStroke = theme === 'dark' ? '#22C55E' : '#15803D';
    const mutedStroke = theme === 'dark' ? '#475569' : '#94A3B8';

    if (!stream || stream.getAudioTracks().length === 0) {
      setLevels({ rms: 0, peak: 0, dbfs: -60, clipping: false });
      setPeakHold(0);
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.strokeStyle = idleLineColor;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(0, canvas.height / 2);
          ctx.lineTo(canvas.width, canvas.height / 2);
          ctx.stroke();
        }
      }
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let lastUiUpdate = 0;
    let heldPeak = 0;
    let heldAt = 0;

    const audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.65;
    source.connect(analyser);

    const buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));

    const resumeIfSuspended = () => {
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => {});
      }
    };
    resumeIfSuspended();
    window.addEventListener('pointerdown', resumeIfSuspended, { passive: true });
    window.addEventListener('click', resumeIfSuspended, { passive: true });

    const draw = (now: number) => {
      if (cancelled) return;
      resumeIfSuspended();

      const snap = muted
        ? { rms: 0, peak: 0, dbfs: -60, clipping: false }
        : computeAudioLevels(analyser, buffer);

      if (snap.peak >= heldPeak || now - heldAt > 1400) {
        heldPeak = snap.peak;
        heldAt = now;
      }

      if (now - lastUiUpdate > 50) {
        setLevels(snap);
        setPeakHold(heldPeak);
        lastUiUpdate = now;
      }

      if (showWaveform && canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(100, Math.floor(rect.width * dpr));
        const height = Math.max(40, Math.floor(rect.height * dpr));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, width, height);

          ctx.strokeStyle = zeroLineColor;
          ctx.lineWidth = Math.max(1, dpr * 0.75);
          ctx.beginPath();
          ctx.moveTo(0, height / 2);
          ctx.lineTo(width, height / 2);
          ctx.stroke();

          ctx.strokeStyle = muted
            ? mutedStroke
            : snap.clipping
              ? '#DC2626'
              : activeStroke;
          ctx.lineWidth = Math.max(1.5, dpr * 1.5);
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.beginPath();

          const step = Math.max(1, Math.floor(buffer.length / Math.min(width, 220)));
          const midY = height / 2;
          const amp = height * 0.42;

          let xIndex = 0;
          const totalPoints = Math.ceil(buffer.length / step);
          for (let i = 0; i < buffer.length; i += step) {
            const val = muted ? 0 : buffer[i];
            const x = (xIndex / Math.max(1, totalPoints - 1)) * width;
            const y = midY - val * amp;
            if (xIndex === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
            xIndex += 1;
          }
          ctx.stroke();
        }
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointerdown', resumeIfSuspended);
      window.removeEventListener('click', resumeIfSuspended);
      source.disconnect();
      analyser.disconnect();
      void audioCtx.close().catch(() => {});
    };
  }, [stream, muted, showWaveform, theme]);

  const normalizedDb = Math.max(0, Math.min(1, (levels.dbfs + 60) / 60));
  const activeSegments = Math.round(normalizedDb * SEGMENTS);
  const peakHoldSegment = Math.min(
    SEGMENTS - 1,
    Math.round(
      Math.max(
        0,
        Math.min(1, (peakHold > 0.0001 ? 20 * Math.log10(peakHold) + 60 : 0) / 60)
      ) *
        (SEGMENTS - 1)
    )
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-4 text-xs">
        <span className="text-[#525B63] dark:text-[#94A3B8] font-medium">{label}</span>
        <div className="flex items-center gap-3 font-mono tabular-nums" dir="ltr">
          {levels.clipping && !muted && (
            <span className="text-[#DC2626] dark:text-[#EF4444] font-medium">CLIP</span>
          )}
          <span
            className={
              muted
                ? 'text-[#64748B]'
                : 'text-[#171B1E] dark:text-[#E2E8F0]'
            }
          >
            {muted ? t.meterMuted : `${levels.dbfs.toFixed(1)} dBFS`}
          </span>
        </div>
      </div>

      {showWaveform && (
        <div
          className={`w-full rounded-lg bg-[#F2EFE8] border border-[#E5E2DA] dark:bg-[#0D0F11] dark:border-[#1E2226] overflow-hidden ${
            compact ? 'h-16' : 'h-24'
          }`}
        >
          <canvas
            ref={canvasRef}
            className="w-full h-full block"
            aria-label="Live audio waveform"
          />
        </div>
      )}

      {/* Segmented studio level meter */}
      <div
        dir="ltr"
        className="grid gap-[3px]"
        style={{ gridTemplateColumns: `repeat(${SEGMENTS}, minmax(0, 1fr))` }}
        role="meter"
        aria-label={label}
        aria-valuemin={-60}
        aria-valuemax={0}
        aria-valuenow={Math.round(levels.dbfs)}
      >
        {Array.from({ length: SEGMENTS }).map((_, index) => {
          const isLit = !muted && index < activeSegments;
          const isPeak = !muted && peakHold > 0.005 && index === peakHoldSegment;
          const color =
            index >= SEGMENTS - 4
              ? '#DC2626'
              : index >= SEGMENTS - 9
                ? '#D97706'
                : theme === 'dark'
                  ? '#22C55E'
                  : '#16A34A';

          return (
            <span
              key={index}
              className={`h-2.5 rounded-[2px] transition-opacity duration-75 ${
                isLit || isPeak ? '' : 'bg-[#E5E2DA] dark:bg-[#1B1F24]'
              }`}
              style={
                isLit || isPeak
                  ? { backgroundColor: color, opacity: isLit ? 1 : 0.85 }
                  : undefined
              }
            />
          );
        })}
      </div>

      <div
        dir="ltr"
        className="flex justify-between text-[10px] font-mono tabular-nums text-[#64748B] select-none"
      >
        <span>-60</span>
        <span>-42</span>
        <span>-24</span>
        <span>-12</span>
        <span>-6</span>
        <span>0 dB</span>
      </div>
    </div>
  );
}
