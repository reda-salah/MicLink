import type { WebRTCMetrics } from '../types/miclink.ts';

interface PrevStatsSample {
  timestamp: number;
  bytesReceived: number;
  packetsReceived: number;
  packetsLost: number;
}

export class WebRTCStatsMonitor {
  private prev: PrevStatsSample | null = null;

  public reset(): void {
    this.prev = null;
  }

  public async sample(
    pc: RTCPeerConnection,
    direction: 'inbound' | 'outbound' = 'inbound'
  ): Promise<WebRTCMetrics> {
    const report = await pc.getStats();

    let rttMs: number | null = null;
    let jitterMs: number | null = null;
    let packetLossPct: number | null = null;
    let bitrateKbps: number | null = null;
    let codec: string | null = null;
    let sampleRate: number | null = null;
    let candidateType: string | null = null;

    const codecsById = new Map<string, { mimeType?: string; clockRate?: number }>();
    const localCandidates = new Map<string, { candidateType?: string }>();
    let selectedPairLocalId: string | null = null;

    report.forEach((stat) => {
      if (stat.type === 'codec') {
        const s = stat as { id: string; mimeType?: string; clockRate?: number };
        codecsById.set(s.id, { mimeType: s.mimeType, clockRate: s.clockRate });
      } else if (stat.type === 'local-candidate') {
        const s = stat as { id: string; candidateType?: string };
        localCandidates.set(s.id, { candidateType: s.candidateType });
      } else if (stat.type === 'transport') {
        const s = stat as { selectedCandidatePairId?: string };
        if (s.selectedCandidatePairId) {
          const pair = report.get(s.selectedCandidatePairId) as
            | { currentRoundTripTime?: number; localCandidateId?: string }
            | undefined;
          if (pair) {
            if (typeof pair.currentRoundTripTime === 'number') {
              rttMs = Math.round(pair.currentRoundTripTime * 1000);
            }
            if (pair.localCandidateId) {
              selectedPairLocalId = pair.localCandidateId;
            }
          }
        }
      }
    });

    // Fallback candidate pair scan if transport didn't expose selectedCandidatePairId
    if (rttMs === null) {
      report.forEach((stat) => {
        if (stat.type === 'candidate-pair') {
          const pair = stat as {
            state?: string;
            nominated?: boolean;
            currentRoundTripTime?: number;
            localCandidateId?: string;
          };
          if (pair.state === 'succeeded' && pair.nominated) {
            if (typeof pair.currentRoundTripTime === 'number') {
              rttMs = Math.round(pair.currentRoundTripTime * 1000);
            }
            if (pair.localCandidateId && !selectedPairLocalId) {
              selectedPairLocalId = pair.localCandidateId;
            }
          }
        }
      });
    }

    if (selectedPairLocalId) {
      candidateType = localCandidates.get(selectedPairLocalId)?.candidateType ?? null;
    }

    const targetType = direction === 'inbound' ? 'inbound-rtp' : 'outbound-rtp';
    report.forEach((stat) => {
      if (stat.type !== targetType) return;
      const rtp = stat as {
        kind?: string;
        mediaType?: string;
        codecId?: string;
        jitter?: number;
        packetsLost?: number;
        packetsReceived?: number;
        bytesReceived?: number;
        bytesSent?: number;
        timestamp: number;
      };
      if ((rtp.kind || rtp.mediaType) !== 'audio') return;

      if (rtp.codecId) {
        const c = codecsById.get(rtp.codecId);
        if (c?.mimeType) {
          const shortName = c.mimeType.replace(/^audio\//i, '').toLowerCase();
          codec = c.clockRate ? `${shortName}/${c.clockRate}` : shortName;
          sampleRate = c.clockRate ?? null;
        }
      }

      if (direction === 'inbound') {
        if (typeof rtp.jitter === 'number') {
          jitterMs = Math.round(rtp.jitter * 1000 * 10) / 10;
        }
        const bytesNow = rtp.bytesReceived ?? 0;
        const pktsRecv = rtp.packetsReceived ?? 0;
        const pktsLost = rtp.packetsLost ?? 0;

        if (this.prev && rtp.timestamp > this.prev.timestamp) {
          const dtSec = (rtp.timestamp - this.prev.timestamp) / 1000;
          const dBytes = Math.max(0, bytesNow - this.prev.bytesReceived);
          bitrateKbps = Math.round((dBytes * 8) / dtSec / 1000);

          const dRecv = Math.max(0, pktsRecv - this.prev.packetsReceived);
          const dLost = Math.max(0, pktsLost - this.prev.packetsLost);
          if (dRecv + dLost > 0) {
            packetLossPct = Math.round((dLost / (dRecv + dLost)) * 1000) / 10;
          } else {
            packetLossPct = 0;
          }
        }
        this.prev = {
          timestamp: rtp.timestamp,
          bytesReceived: bytesNow,
          packetsReceived: pktsRecv,
          packetsLost: pktsLost,
        };
      } else {
        const bytesNow = rtp.bytesSent ?? 0;
        if (this.prev && rtp.timestamp > this.prev.timestamp) {
          const dtSec = (rtp.timestamp - this.prev.timestamp) / 1000;
          const dBytes = Math.max(0, bytesNow - this.prev.bytesReceived);
          bitrateKbps = Math.round((dBytes * 8) / dtSec / 1000);
        }
        this.prev = {
          timestamp: rtp.timestamp,
          bytesReceived: bytesNow,
          packetsReceived: 0,
          packetsLost: 0,
        };
      }
    });

    // Also inspect remote-inbound-rtp for outbound sender RTT
    if (rttMs === null) {
      report.forEach((stat) => {
        if (stat.type === 'remote-inbound-rtp') {
          const s = stat as { kind?: string; roundTripTime?: number; jitter?: number };
          if (s.kind === 'audio') {
            if (typeof s.roundTripTime === 'number') {
              rttMs = Math.round(s.roundTripTime * 1000);
            }
            if (jitterMs === null && typeof s.jitter === 'number') {
              jitterMs = Math.round(s.jitter * 1000 * 10) / 10;
            }
          }
        }
      });
    }

    let qualityLabel: WebRTCMetrics['qualityLabel'] = 'Measuring';
    if (rttMs !== null || packetLossPct !== null) {
      const rtt = rttMs ?? 0;
      const loss = packetLossPct ?? 0;
      if (rtt <= 50 && loss < 1) qualityLabel = 'Excellent';
      else if (rtt <= 120 && loss < 3) qualityLabel = 'Good';
      else if (rtt <= 250 && loss < 6) qualityLabel = 'Fair';
      else qualityLabel = 'Poor';
    }

    return {
      rttMs,
      jitterMs,
      packetLossPct,
      bitrateKbps,
      codec,
      sampleRate,
      candidateType,
      qualityLabel,
      lastUpdated: Date.now(),
    };
  }
}
