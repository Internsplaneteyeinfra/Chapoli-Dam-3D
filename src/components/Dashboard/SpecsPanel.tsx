import React from 'react';
import { Database, Droplets } from 'lucide-react';
import { BaselineSpecs, DataProvenance, LiveTelemetry } from '../../types/reservoir';
import { WaterDepthPayload } from '../../types/waterDepth';
import { mAndFt } from '../../utils/units';

interface SpecsPanelProps {
  specs: BaselineSpecs;
  liveTelemetry?: LiveTelemetry;
  waterDepthData?: WaterDepthPayload;
  /** Scene vertical exaggeration for visual-only height/depth labels */
  verticalExaggeration?: number;
}

const PROV_STYLE: Record<DataProvenance, [string, string]> = {
  OBSERVED: ['OBS', '#34d399'],
  DERIVED: ['DER', '#38bdf8'],
  MODELLED: ['MOD', '#fbbf24'],
  INTERPOLATED: ['INT', '#a78bfa'],
  SIMULATED: ['SIM', '#f472b6'],
  ASSUMED: ['ASM', '#f87171'],
  UNAVAILABLE: ['N/A', '#94a3b8']
};

const ProvTag: React.FC<{ prov?: DataProvenance }> = ({ prov }) => {
  if (!prov) return null;
  const [abbr, color] = PROV_STYLE[prov];
  return (
    <span
      title={prov}
      style={{ fontSize: 8, fontWeight: 700, letterSpacing: '0.04em', color, border: `1px solid ${color}55`, borderRadius: 3, padding: '0 3px', marginLeft: 6, verticalAlign: 'middle' }}
    >
      {abbr}
    </span>
  );
};

const Row: React.FC<{ label: string; value: string; color?: string; prov?: DataProvenance }> = ({ label, value, color = '#f8fafc', prov }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12, padding: '3px 0' }}>
    <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
    <span style={{ whiteSpace: 'nowrap' }}>
      <strong style={{ fontFamily: 'var(--font-mono)', color }}>{value}</strong>
      <ProvTag prov={prov} />
    </span>
  </div>
);

const Section: React.FC<{ icon: React.ReactNode; title: string; children: React.ReactNode }> = ({ icon, title, children }) => (
  <div style={{ background: 'rgba(15, 23, 42, 0.6)', border: '1px solid var(--border-dim)', borderRadius: 8, padding: '10px 12px' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
      {icon}
      <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#e2e8f0' }}>{title}</span>
    </div>
    {children}
  </div>
);

/** Key facts only: dam depth and current water conditions. */
export const SpecsPanel: React.FC<SpecsPanelProps> = ({
  specs, liveTelemetry, waterDepthData, verticalExaggeration = 1
}) => {
  const deepestBed = specs.deepestBedLevel_m ?? 15.5;
  const hasDam = specs.topOfDam_m !== undefined;
  const topOfDam = specs.topOfDam_m ?? deepestBed;
  const liveLevel = liveTelemetry?.reportedLevel_m;
  const isScada = liveTelemetry !== undefined && liveTelemetry.levelNote === undefined;
  const pv = specs.provenance ?? {};
  const damH = specs.damHeight_m ?? topOfDam - deepestBed;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Section icon={<Database size={14} color="var(--accent-cyan)" />} title={hasDam ? 'Dam depth' : 'Lake'}>
        {hasDam && <Row label="Top of dam" value={mAndFt(topOfDam)} prov={pv.topOfDam_m} />}
        <Row label="Full water level" value={mAndFt(specs.frl_m)} color="#38bdf8" prov={pv.frl_m} />
        {hasDam && specs.mddl_m < specs.frl_m && <Row label="Min. drawdown level" value={mAndFt(specs.mddl_m)} prov={pv.mddl_m} />}
        <Row label="Deepest bed" value={mAndFt(deepestBed)} color="#fbbf24" prov={pv.deepestBedLevel_m} />
        {specs.foundationLevel_m !== undefined && <Row label="Foundation" value={mAndFt(specs.foundationLevel_m)} prov={pv.foundationLevel_m} />}
        {hasDam && <Row label="Dam height" value={mAndFt(damH)} prov={pv.damHeight_m} />}
        {hasDam && specs.damLength_m !== undefined && <Row label="Dam length" value={mAndFt(specs.damLength_m, 0, 0)} prov={pv.damLength_m} />}
        {specs.completionYear !== undefined && <Row label="Completion year" value={String(specs.completionYear)} prov={pv.completionYear} />}
        {specs.river && <Row label="River" value={specs.river} />}
        {specs.catchmentArea_km2 > 0 && <Row label="Catchment at dam" value={`${specs.catchmentArea_km2.toFixed(1)} km²`} prov={pv.catchmentArea_km2} />}
        <Row label="Max depth at full level" value={mAndFt(specs.frl_m - deepestBed)} color="#38bdf8" prov={pv.deepestBedLevel_m} />
      </Section>

      {hasDam && specs.grossStorage_MCM > 0 && (
        <Section icon={<Database size={14} color="#34d399" />} title="Storage capacity">
          <Row label="Gross" value={`${specs.grossStorage_MCM.toFixed(2)} Mcum`} prov={pv.grossStorage_MCM} />
          <Row label="Live (usable)" value={`${specs.liveStorage_MCM.toFixed(2)} Mcum`} color="#34d399" prov={pv.liveStorage_MCM} />
          <Row label="Dead" value={`${specs.deadStorage_MCM.toFixed(2)} Mcum`} color="#fbbf24" prov={pv.deadStorage_MCM} />
          {specs.submergenceArea_ha !== undefined && <Row label="Water spread at full" value={`${specs.submergenceArea_ha.toFixed(0)} ha`} prov={pv.submergenceArea_ha} />}
        </Section>
      )}

      <Section icon={<Droplets size={14} color="#38bdf8" />} title="Water now">
        {liveLevel !== undefined && (
          <>
            <Row label={isScada ? 'Water level (SCADA)' : 'Water level (from report)'} value={mAndFt(liveLevel)} color="#34d399" prov={isScada ? 'OBSERVED' : pv.liveLevel_m} />
            <Row label="Depth above deepest bed" value={mAndFt(Math.max(0, liveLevel - deepestBed))} color="#38bdf8" />
            {liveTelemetry?.maxDepth_m != null && (
              <Row label="Depth today" value={mAndFt(liveTelemetry.maxDepth_m)} color="#38bdf8" />
            )}
            {liveTelemetry?.reportedStorage_MCM !== undefined && !isScada && (
              <Row label="Gross storage" value={`${liveTelemetry.reportedStorage_MCM.toFixed(2)} Mcum`} prov="OBSERVED" />
            )}
            {liveTelemetry?.liveStorage_MCM !== undefined && (
              <Row
                label="Live storage"
                value={`${liveTelemetry.liveStorage_MCM.toFixed(2)} Mcum (${liveTelemetry.livePercent?.toFixed(2)}%)`}
                color="#34d399"
                prov="OBSERVED"
              />
            )}
            {liveTelemetry?.lastYearLivePercent !== undefined && (
              <Row label="Same date last year" value={`${liveTelemetry.lastYearLivePercent.toFixed(2)}%`} prov="OBSERVED" />
            )}
            {!isScada && liveTelemetry?.lastObservation && (
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
                {liveTelemetry.lastObservation.slice(0, 10)}
              </div>
            )}
          </>
        )}
        {waterDepthData && (
          <>
            <Row label="Satellite water area" value={`${waterDepthData.water.waterAreaHa.toFixed(1)} ha`} />
            {liveTelemetry?.status !== 'WRD_DAILY_REPORT' && (
              <Row label="Satellite mean / max depth" value={`${waterDepthData.depth.meanDepthM.toFixed(1)} / ${waterDepthData.depth.maxDepthM.toFixed(1)} m`} />
            )}
            <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
              Older satellite map {waterDepthData.depth.imageDate} · not today’s WRD depth
            </div>
          </>
        )}
      </Section>
    </div>
  );
};
