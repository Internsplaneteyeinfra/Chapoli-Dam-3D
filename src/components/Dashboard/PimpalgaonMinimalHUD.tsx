import React from 'react';
import { X } from 'lucide-react';
import { BaselineSpecs, InspectionResult, DamGeometry, ReservoirOrigin } from '../../types/reservoir';
import { GeoTransform } from '../../utils/coordinates';

const glass: React.CSSProperties = {
  background: 'rgba(8, 14, 28, 0.55)',
  backdropFilter: 'blur(18px) saturate(160%)',
  WebkitBackdropFilter: 'blur(18px) saturate(160%)',
  border: '1px solid rgba(56, 189, 248, 0.28)',
  borderRadius: 12,
  boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255,255,255,0.08)'
};

const labelStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: 'rgba(186, 230, 253, 0.72)'
};

const valueStyle: React.CSSProperties = {
  fontSize: 18,
  fontWeight: 700,
  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
  color: '#f8fafc',
  lineHeight: 1.15
};

const unitStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 500,
  color: 'rgba(148, 163, 184, 0.95)',
  marginLeft: 4
};

interface MetricProps {
  label: string;
  value: string;
  unit?: string;
}

const Metric: React.FC<MetricProps> = ({ label, value, unit }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
    <span style={labelStyle}>{label}</span>
    <div>
      <span style={valueStyle}>{value}</span>
      {unit ? <span style={unitStyle}>{unit}</span> : null}
    </div>
  </div>
);

export interface PimpalgaonMinimalHUDProps {
  specs: BaselineSpecs;
  dam?: DamGeometry;
  waterLevel: number;
  storageMCM: number;
  maxDepthM: number;
  bedElevationM: number;
  inspection: InspectionResult | null;
  onClearInspection: () => void;
  /** Visual-only depth scale for the inspection readout (engineering depth stays actual). */
  visualExaggeration?: number;
  origin: ReservoirOrigin;
}

/**
 * Minimal professional HUD for Pimpalgaon Joga Dam — title, four ops KPIs,
 * bottom structural strip, and click-depth inspection only.
 */
export const PimpalgaonMinimalHUD: React.FC<PimpalgaonMinimalHUDProps> = ({
  specs,
  dam,
  waterLevel,
  storageMCM,
  maxDepthM,
  bedElevationM,
  inspection,
  onClearInspection,
  visualExaggeration = 5,
  origin
}) => {
  const damHeight = dam?.structuralHeight_m ?? specs.damHeight_m ?? 0;
  const crestElev = dam?.topOfDam_m ?? specs.topOfDam_m ?? 0;
  const damLength = dam?.length_m ?? specs.damLength_m ?? dam?.crestLength_m ?? 0;

  const geo = new GeoTransform(origin);
  const submerged = Boolean(
    inspection &&
    inspection.elevation !== null &&
    inspection.elevation < waterLevel &&
    (inspection.inTank || (inspection.waterDepth !== null && inspection.waterDepth > 0))
  );
  const actualDepth = submerged && inspection
    ? Math.max(0, inspection.waterDepth ?? (inspection.elevation !== null
      ? Math.round((waterLevel - inspection.elevation) * 100) / 100
      : 0))
    : 0;
  const visualDepth = actualDepth * visualExaggeration;
  const [lon, lat] = inspection
    ? geo.localToWGS84(inspection.x, inspection.z)
    : [NaN, NaN];

  return (
    <>
      {/* Top-left identity */}
      <div
        style={{
          position: 'absolute',
          top: 18,
          left: 20,
          zIndex: 46,
          pointerEvents: 'none',
          ...glass,
          padding: '14px 18px',
          minWidth: 260
        }}
      >
        <div style={{ fontSize: 17, fontWeight: 750, color: '#f8fafc', letterSpacing: '-0.01em' }}>
          Pimpalgaon Joga Dam
        </div>
        <div style={{ marginTop: 4, fontSize: 12, color: 'rgba(186, 230, 253, 0.85)' }}>
          Junnar, Pune, Maharashtra
        </div>
      </div>

      {/* Left ops metrics */}
      <div
        style={{
          position: 'absolute',
          top: 108,
          left: 20,
          zIndex: 46,
          width: 248,
          pointerEvents: 'none',
          ...glass,
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14
        }}
      >
        <Metric label="Operating Water Level" value={waterLevel.toFixed(2)} unit="m MSL" />
        <Metric label="Maximum Reservoir Depth" value={maxDepthM.toFixed(2)} unit="m" />
        <Metric label="DTM Bed Elevation" value={bedElevationM.toFixed(2)} unit="m MSL" />
        <Metric label="Reservoir Storage" value={storageMCM.toFixed(2)} unit="Mcum" />
      </div>

      {/* Depth inspection — only when a point is selected */}
      {inspection && (
        <div
          style={{
            position: 'absolute',
            top: 108,
            left: 284,
            zIndex: 46,
            width: 240,
            ...glass,
            padding: '12px 14px',
            pointerEvents: 'auto'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <span style={labelStyle}>Depth inspection</span>
            <button
              type="button"
              onClick={onClearInspection}
              aria-label="Clear inspection"
              style={{
                background: 'transparent',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
                padding: 2,
                display: 'flex'
              }}
            >
              <X size={14} />
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Metric
              label="Selected location"
              value={Number.isFinite(lat) ? `${lat.toFixed(5)}°N` : '—'}
              unit={Number.isFinite(lon) ? `${lon.toFixed(5)}°E` : undefined}
            />
            <Metric
              label="Actual water depth"
              value={submerged ? actualDepth.toFixed(2) : '0.00'}
              unit="m"
            />
            <Metric
              label={`Visually exaggerated (${visualExaggeration.toFixed(0)}×)`}
              value={submerged ? visualDepth.toFixed(1) : '0.0'}
              unit="m"
            />
          </div>
        </div>
      )}

      {/* Bottom structural strip */}
      <div
        style={{
          position: 'absolute',
          bottom: 22,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 46,
          display: 'flex',
          gap: 28,
          padding: '12px 22px',
          pointerEvents: 'none',
          ...glass
        }}
      >
        <Metric label="Actual Dam Height" value={damHeight.toFixed(2)} unit="m" />
        <div style={{ width: 1, alignSelf: 'stretch', background: 'rgba(56, 189, 248, 0.22)' }} />
        <Metric label="Dam Crest Elevation" value={crestElev.toFixed(2)} unit="m MSL" />
        <div style={{ width: 1, alignSelf: 'stretch', background: 'rgba(56, 189, 248, 0.22)' }} />
        <Metric label="Dam Length" value={Math.round(damLength).toLocaleString()} unit="m" />
      </div>
    </>
  );
};
