import React, { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import type { BankErosionPayload } from '../../utils/bankErosion';

interface BankErosionPanelProps {
  payload: BankErosionPayload | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onClose: () => void;
}

function useElapsed(running: boolean): number {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!running) return;
    const start = Date.now();
    setSecs(0);
    const id = window.setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [running]);
  return secs;
}

export const BankErosionPanel: React.FC<BankErosionPanelProps> = ({ payload, loading, error, onRefresh, onClose }) => {
  const elapsed = useElapsed(loading);
  const mmss = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;

  return (
    <div className="bank-erosion-panel hud-glass" role="region" aria-label="Bank erosion hotspots">
      <header className="bank-erosion-head">
        <div>
          <strong>Bank Erosion</strong>
          <span>
            {payload
              ? `${payload.satellite} · ${payload.start_year}–${payload.end_year} · ${payload.resolution_m} m`
              : 'Landsat 8/9 · 2016–2026 · JalNetra'}
          </span>
        </div>
        <button type="button" onClick={onRefresh} disabled={loading} title="Reload the analysis" aria-label="Refresh">
          <RefreshCw size={13} className={loading ? 'spin' : undefined} />
        </button>
        <button type="button" onClick={onClose} title="Hide bank erosion" aria-label="Close">
          <X size={14} />
        </button>
      </header>

      {loading ? (
        <p className="bank-erosion-status">
          Running the 10-year Landsat analysis on JalNetra… {mmss}
          <br />
          <small>This usually takes several minutes.</small>
        </p>
      ) : null}
      {error && !loading ? <p className="bank-erosion-status bank-erosion-error">{error}</p> : null}

      {payload ? (
        <>
          <ul className="bank-erosion-legend">
            {payload.categories.map((c) => (
              <li key={c.id}>
                <span className="bank-erosion-swatch" style={{ background: c.color }} />
                <span className="bank-erosion-name">
                  {c.name}
                  <small>{c.erosion_years_range} yrs</small>
                </span>
                <b>{c.area_ha.toFixed(2)} ha</b>
                <em>{c.percent.toFixed(1)}%</em>
              </li>
            ))}
          </ul>
          <p className="bank-erosion-foot">
            Analysis area {payload.analysis_area_ha.toFixed(1)} ha · {payload.data_through ? 'data to' : 'analysed'}{' '}
            {new Date(payload.data_through ?? payload.fetchedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} ·
            hover the map for class values
          </p>
        </>
      ) : null}
    </div>
  );
};
