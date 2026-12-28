import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import type { ChapoliData, LiveTelemetry } from '../../types/reservoir';
import type { ChainagePayload } from '../../types/chainage';
import type { ReleaseOutlet } from '../../types/osm';
import type { TributaryNetworkPayload } from '../../types/tributaries';
import { PimpalgaonLiveBoard } from './PimpalgaonLiveBoard';
import { formatChainage } from '../../utils/chainageProfile';

/** Chainage station stack under the top-right actions, Pimpalgaon only. */
export const TwinCenterLogo: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <div className="twin-center-stack">{children}</div>
);

interface TwinHudMarksProps {
  onOpen: () => void;
  markVisible?: boolean;
  etActive?: boolean;
  onEtToggle?: () => void;
  bankErosionActive?: boolean;
  bankErosionLoading?: boolean;
  onBankErosionToggle?: () => void;
}

/** Twin, ET and bank-erosion marks that sit beside the Depth Chart button. */
export const TwinHudMarks: React.FC<TwinHudMarksProps> = ({
  onOpen,
  markVisible = true,
  etActive = false,
  onEtToggle,
  bankErosionActive = false,
  bankErosionLoading = false,
  onBankErosionToggle
}) => (
  <div className="twin-hud-marks">
    {markVisible ? (
    <button
      type="button"
      className="twin-center-logo"
      onClick={onOpen}
      title="Open Pimpalgaon Joga Dam chainage twin"
      aria-label="Open Pimpalgaon Joga Dam chainage twin"
    >
      <svg viewBox="0 0 64 64" fill="none" aria-hidden>
        <path
          d="M8 34 H18 L22 22 L28 44 L34 28 L40 36 H56"
          stroke="rgba(248, 250, 252, 0.95)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
    ) : null}
    {onEtToggle ? (
    <button
      type="button"
      className={`twin-center-logo twin-et-logo${etActive ? ' on' : ''}`}
      onClick={onEtToggle}
      title="Evapotranspiration — AquaTerra GIS"
      aria-label="Evapotranspiration"
      aria-pressed={etActive}
    >
      <svg viewBox="0 0 64 64" fill="none" aria-hidden>
        <circle cx="32" cy="18" r="7" stroke="#ffe566" strokeWidth="2.6" />
        <path
          d="M32 28 C22 36 18 46 24 54 C28 50 32 46 32 40 C32 46 36 50 40 54 C46 46 42 36 32 28 Z"
          stroke="#7dd4d1"
          strokeWidth="2.6"
          strokeLinejoin="round"
        />
      </svg>
    </button>
    ) : null}
    {onBankErosionToggle ? (
    <button
      type="button"
      className={`twin-center-logo twin-bank-logo${bankErosionActive ? ' on' : ''}${bankErosionLoading ? ' busy' : ''}`}
      onClick={onBankErosionToggle}
      title="Bank erosion hotspots 2016–2026 (JalNetra)"
      aria-label="Bank erosion"
      aria-pressed={bankErosionActive}
    >
      <svg viewBox="0 0 64 64" fill="none" aria-hidden>
        <path
          d="M6 40 C16 34 24 44 34 38 C44 32 50 40 58 36"
          stroke="#38bdf8"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M8 24 L20 18 L26 26 L36 16 L46 24 L56 20"
          stroke="#f97316"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M26 26 L28 34 M36 16 L38 30 M46 24 L44 32" stroke="#ef4444" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    </button>
    ) : null}
  </div>
);

interface PimpalgaonTwinGlassBoxProps {
  open: boolean;
  onClose: () => void;
  loading: boolean;
  waterLevel: number;
  liveTelemetry?: LiveTelemetry;
  storageMCM: number;
  data?: ChapoliData | null;
  chainage?: ChainagePayload | null;
  outlets?: ReleaseOutlet[];
  totalQ: number;
  outletQ: Record<string, number>;
  chainageM?: number;
  onChainageChange?: (m: number) => void;
  tributaries?: TributaryNetworkPayload | null;
  streamNetworkVisible: boolean;
  onToggleStreamNetwork: (visible: boolean) => void;
}

export const PimpalgaonTwinGlassBox: React.FC<PimpalgaonTwinGlassBoxProps> = ({
  open,
  onClose,
  loading,
  waterLevel,
  liveTelemetry,
  storageMCM,
  data,
  chainage,
  outlets,
  totalQ,
  outletQ,
  chainageM = 0,
  onChainageChange,
  tributaries,
  streamNetworkVisible,
  onToggleStreamNetwork
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.nt-card-full')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="twin-glass-scrim" role="presentation">
      <div
        className="twin-glass-box twin-glass-box-charts nt-shell"
        role="dialog"
        aria-modal="true"
        aria-labelledby="twin-glass-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="nt-top">
          <h2 id="twin-glass-title">PIMPALGAON CHARTS</h2>
          <span className="nt-chip">DISCHARGE · STAGE · HYDRO</span>
          <span className="nt-chip nt-chip-ch">CH {formatChainage(chainageM)}</span>
          <button type="button" className="twin-glass-close nt-x" onClick={onClose} aria-label="Close">
            <X size={16} strokeWidth={2.2} />
          </button>
        </header>

        {data && chainage?.points?.length ? (
          <PimpalgaonLiveBoard
            loading={loading}
            waterLevel={waterLevel}
            liveTelemetry={liveTelemetry}
            storageMCM={storageMCM}
            data={data}
            chainage={chainage}
            outlets={outlets}
            totalQ={totalQ}
            outletQ={outletQ}
            chainageM={chainageM}
            onChainageChange={onChainageChange ?? (() => undefined)}
            tributaries={tributaries}
            streamNetworkVisible={streamNetworkVisible}
            onToggleStreamNetwork={onToggleStreamNetwork}
          />
        ) : (
          <p className="twin-glass-lead">
            {loading ? 'Opening the basin so the 10 m chainage can be read onto the DEM…' : 'Chainage is not loaded yet.'}
          </p>
        )}
      </div>
    </div>
  );
};
