import React from 'react';
import { Database, Droplets } from 'lucide-react';
import { BaselineSpecs, LiveTelemetry } from '../../types/reservoir';
import { WaterDepthPayload } from '../../types/waterDepth';
import { mAndFt } from '../../utils/units';

interface SpecsPanelProps {
  specs: BaselineSpecs;
  liveTelemetry?: LiveTelemetry;
  waterDepthData?: WaterDepthPayload;
}

const Row: React.FC<{ label: string; value: string; color?: string }> = ({ label, value, color = '#f8fafc' }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12, padding: '3px 0' }}>
    <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
    <strong style={{ fontFamily: 'var(--font-mono)', color }}>{value}</strong>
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
export const SpecsPanel: React.FC<SpecsPanelProps> = ({ specs, liveTelemetry, waterDepthData }) => {
  const deepestBed = specs.deepestBedLevel_m ?? 15.5;
  const hasDam = specs.topOfDam_m !== undefined;
  const topOfDam = specs.topOfDam_m ?? deepestBed;
  const liveLevel = liveTelemetry?.reportedLevel_m;
  const isScada = liveTelemetry !== undefined && liveTelemetry.levelNote === undefined;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Section icon={<Database size={14} color="var(--accent-cyan)" />} title={hasDam ? 'Dam depth' : 'Lake'}>
        {hasDam && <Row label="Top of dam" value={mAndFt(topOfDam)} />}
        <Row label="Full water level" value={mAndFt(specs.frl_m)} color="#38bdf8" />
        {hasDam && specs.mddl_m < specs.frl_m && <Row label="Min. drawdown level" value={mAndFt(specs.mddl_m)} />}
        <Row label="Deepest bed" value={mAndFt(deepestBed)} color="#fbbf24" />
        {specs.foundationLevel_m !== undefined && <Row label="Foundation" value={mAndFt(specs.foundationLevel_m)} />}
        {hasDam && <Row label="Dam height" value={mAndFt(specs.damHeight_m ?? topOfDam - deepestBed)} />}
        {hasDam && specs.damLength_m !== undefined && <Row label="Dam length" value={mAndFt(specs.damLength_m, 0, 0)} />}
        <Row label="Max depth at full level" value={mAndFt(specs.frl_m - deepestBed)} color="#38bdf8" />
      </Section>

      {hasDam && specs.grossStorage_MCM > 0 && (
        <Section icon={<Database size={14} color="#34d399" />} title="Storage capacity">
          <Row label="Gross" value={`${specs.grossStorage_MCM.toFixed(2)} Mcum`} />
          <Row label="Live (usable)" value={`${specs.liveStorage_MCM.toFixed(2)} Mcum`} color="#34d399" />
          <Row label="Dead" value={`${specs.deadStorage_MCM.toFixed(2)} Mcum`} color="#fbbf24" />
          {specs.submergenceArea_ha !== undefined && <Row label="Water spread at full" value={`${specs.submergenceArea_ha.toFixed(0)} ha`} />}
        </Section>
      )}

      <Section icon={<Droplets size={14} color="#38bdf8" />} title="Water now">
        {liveLevel !== undefined && (
          <>
            <Row label={isScada ? 'Water level (SCADA)' : 'Water level'} value={mAndFt(liveLevel)} color="#34d399" />
            <Row label="Depth above deepest bed" value={mAndFt(Math.max(0, liveLevel - deepestBed))} color="#38bdf8" />
            {liveTelemetry?.reportedStorage_MCM !== undefined && !isScada && (
              <Row label="Gross storage" value={`${liveTelemetry.reportedStorage_MCM.toFixed(2)} Mcum`} />
            )}
            {liveTelemetry?.liveStorage_MCM !== undefined && (
              <Row
                label="Live storage"
                value={`${liveTelemetry.liveStorage_MCM.toFixed(2)} Mcum (${liveTelemetry.livePercent?.toFixed(2)}%)`}
                color="#34d399"
              />
            )}
            {liveTelemetry?.lastYearLivePercent !== undefined && (
              <Row label="Same date last year" value={`${liveTelemetry.lastYearLivePercent.toFixed(2)}%`} />
            )}
            {!isScada && liveTelemetry && (
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
                {liveTelemetry.source}, {liveTelemetry.lastObservation}. {liveTelemetry.levelNote}.
              </div>
            )}
          </>
        )}
        {waterDepthData && (
          <>
            <Row label="Water area (satellite)" value={`${waterDepthData.water.waterAreaHa.toFixed(1)} ha`} />
            <Row label="Mean / max depth" value={`${waterDepthData.depth.meanDepthM.toFixed(1)} / ${waterDepthData.depth.maxDepthM.toFixed(1)} m`} />
            <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
              Sentinel {waterDepthData.depth.imageDate} · relative depth estimate
            </div>
          </>
        )}
      </Section>
    </div>
  );
};
