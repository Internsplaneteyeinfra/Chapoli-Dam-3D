import React from 'react';
import { Waves } from 'lucide-react';
import { ReleaseOutlet } from '../../types/osm';

/** Toggles and discharge for the tributary / outlet layers, passed down from App as one object. */
export interface HydroControls {
  tributariesVisible: boolean;
  setTributariesVisible: (v: boolean) => void;
  outletsVisible: boolean;
  setOutletsVisible: (v: boolean) => void;
  outlets: ReleaseOutlet[];
  discharge: Record<string, number>;
  setDischarge: (id: string, q: number) => void;
  drainageSource?: string | null;
}

const MAX_Q: Record<ReleaseOutlet['kind'], number> = { river_outlet: 60, canal_head: 15 };

/**
 * Release scenario per outlet. No measured or published discharge exists for these outlets,
 * so the value is a user-set scenario (SIMULATED) and starts at zero: no release is drawn.
 */
export const OutletDischargeControl: React.FC<{ hydro: HydroControls }> = ({ hydro }) => {
  if (!hydro.outlets.length) return null;
  const anyFlow = Object.values(hydro.discharge).some((q) => q > 0);
  return (
    <div className="glass-panel" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Waves size={16} color="var(--accent-water)" />
          <h3 style={{ fontSize: 13, fontWeight: 700 }}>Outlet release</h3>
        </div>
        <span className="badge badge-simulated" title="No measured discharge is available for these outlets">SIMULATED</span>
      </div>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: -4 }}>
        Set a release to see water leave the outlet. No measured discharge is published, so this is a scenario.
      </span>

      {hydro.outlets.map((o) => {
        const q = hydro.discharge[o.id] ?? 0;
        return (
          <div key={o.id} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
              <span style={{ color: 'var(--text-secondary)' }} title={o.evidence}>{o.name}</span>
              <strong style={{ fontFamily: 'var(--font-mono)', color: q > 0 ? 'var(--accent-cyan)' : 'var(--text-muted)' }}>
                {q > 0 ? `${q.toFixed(1)} m³/s` : 'Closed'}
              </strong>
            </div>
            <input
              type="range"
              min={0}
              max={MAX_Q[o.kind]}
              step={0.5}
              value={q}
              onChange={(e) => {
                hydro.setDischarge(o.id, parseFloat(e.target.value));
                if (!hydro.outletsVisible) hydro.setOutletsVisible(true);
              }}
              style={{ width: '100%', accentColor: 'var(--accent-cyan)' }}
            />
            <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>
              Location from OSM · sill level and capacity not published · {(o.channelLengthOnGridM / 1000).toFixed(2)} km of channel shown
            </span>
          </div>
        );
      })}

      {anyFlow && (
        <button
          onClick={() => hydro.outlets.forEach((o) => hydro.setDischarge(o.id, 0))}
          style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid var(--border-dim)', color: 'var(--text-secondary)', borderRadius: 6, padding: '5px 8px', fontSize: 11, cursor: 'pointer' }}
        >
          Close all outlets
        </button>
      )}
      <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>Flow particles are a time-lapse: speed grows with discharge.</span>
    </div>
  );
};
