import React from 'react';
import { Ruler } from 'lucide-react';
import { DamGeometry } from '../../types/reservoir';

const TOLERANCE_M = 0.5;

/**
 * Structural height check: crest minus foundation at the deepest point of each third of the dam
 * axis. A section meets the design height within +/-0.5 m; sections on a rising abutment are shown
 * with their measured height instead of being forced to the design value.
 */
export const DamHeightCheck: React.FC<{ dam: DamGeometry; compact?: boolean; verticalExaggeration?: number }> = ({
  dam,
  compact,
  verticalExaggeration = 1
}) => {
  const sections = dam.heightSections;
  if (!sections?.length) return null;
  const design = dam.structuralHeight_m;
  const cell: React.CSSProperties = { padding: compact ? '3px 6px' : '4px 8px', textAlign: 'right', fontFamily: 'var(--font-mono)' };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Ruler size={14} color="var(--accent-cyan)" />
        <span style={{ fontSize: 12, fontWeight: 700, color: '#f8fafc' }}>Structural height check</span>
        <span style={{ fontSize: 10, color: 'var(--text-muted)', marginLeft: 'auto' }}>
          design {design.toFixed(1)} m
          {verticalExaggeration > 1 ? ` · visual ~${(design * verticalExaggeration).toFixed(0)} m (${verticalExaggeration.toFixed(0)}×)` : ''}
        </span>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: compact ? 10.5 : 11.5, color: '#e2e8f0' }}>
        <thead>
          <tr style={{ color: 'var(--text-muted)', fontSize: 10 }}>
            <th style={{ ...cell, textAlign: 'left', fontFamily: 'inherit' }}>Section</th>
            <th style={{ ...cell, fontFamily: 'inherit' }}>Chainage</th>
            <th style={{ ...cell, fontFamily: 'inherit' }}>Foundation</th>
            <th style={{ ...cell, fontFamily: 'inherit' }}>Crest</th>
            <th style={{ ...cell, fontFamily: 'inherit' }}>Height</th>
          </tr>
        </thead>
        <tbody>
          {sections.map((s) => {
            const ok = Math.abs(s.height_m - design) <= TOLERANCE_M;
            return (
              <tr key={s.name} style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                <td style={{ ...cell, textAlign: 'left', fontFamily: 'inherit' }}>{s.name.replace(' section', '')}</td>
                <td style={cell}>{s.chainage_m.toFixed(0)} m</td>
                <td style={cell}>{s.foundation_m.toFixed(2)}</td>
                <td style={cell}>{s.crest_m.toFixed(2)}</td>
                <td style={{ ...cell, color: ok ? '#34d399' : '#fbbf24', fontWeight: 700 }}>
                  {s.height_m.toFixed(2)} {ok ? '✓' : '▲'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ fontSize: compact ? 9 : 9.5, color: 'var(--text-muted)', lineHeight: 1.35 }}>
        {compact ? (
          <>
            Crest {dam.topOfDam_m.toFixed(2)} m · foundation {dam.foundationLevel_m?.toFixed(2) ?? '—'} m · ✓ ±{TOLERANCE_M} m of design
          </>
        ) : (
          <>
            Height = crest − foundation at the deepest point of each third of the axis (chainage from the north end).
            ✓ within ±{TOLERANCE_M} m of design; ▲ the ground rises toward the abutment there, so the section is lower.
            Crest level along the whole dam: {dam.topOfDam_m.toFixed(2)} m (lowest foundation {dam.foundationLevel_m?.toFixed(2)} m + {design.toFixed(1)} m
            {dam.documentedHeight_m ? `; documented height ${dam.documentedHeight_m} m` : ''}). Foundation is the natural valley floor just below the dam (DEM-derived).
          </>
        )}
      </div>
    </div>
  );
};
