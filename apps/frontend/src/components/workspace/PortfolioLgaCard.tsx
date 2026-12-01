'use client';

/**
 * The card a click on the portfolio map opens: one LGA, the band the map is
 * coloured by as its headline, then up to six rows of measured figures, a plain
 * paragraph that names its sources, and the next steps in the workspace. Kept
 * short enough to sit inside the map without running off it.
 */

import HaloCard, { type HaloCardRow } from '@/components/map/HaloCard';
import type { MapLga, MapPoint } from '@/hooks/useWorkspace';
import { BAND_WORD, KIND_LABEL, bandOf, headline, lgaSentence, type BandKind } from './portfolioMapModel';
import { STATE_LABEL, fmtDate, fmtInt, type WsView } from './workspaceModel';

const MAX_ROWS = 6;
const pct = (v: number | null | undefined) => (v == null ? '—' : v > 0 && v < 1 ? '<1%' : `${Math.round(v)}%`);
const OTHER: Record<BandKind, [BandKind, BandKind]> = { flood: ['drought', 'rains'], drought: ['flood', 'rains'], rains: ['flood', 'drought'] };
const SHORT: Record<BandKind, string> = { flood: 'Flood', drought: 'Drought', rains: 'Rains' };

function rows(l: MapLga, kind: BandKind, records: MapPoint[], radar: MapPoint[], stormsSince: string | null,
  openCase: boolean): HaloCardRow[] {
  const out: HaloCardRow[] = [];
  if (kind !== 'flood') {
    out.push({ k: 'Flood zone', v: l.basis === 'land' ? `${pct(l.rp10_area_pct)} of its land (1-in-10-year)` : `${fmtInt(l.rp10_crop_ha)} ha of farmland (1-in-10-year)` });
  }
  if (kind === 'flood' && l.water_label) out.push({ k: 'Water seen', v: `${pct(l.water_area_pct)} of the LGA, ${l.water_label}` });
  out.push({
    k: 'Storms',
    v: l.storms
      ? `${l.storms}${stormsSince ? ` since ${fmtDate(stormsSince)}` : ''}${l.storms_high ? ` · ${l.storms_high} high` : ''}${l.wettest_mm ? ` · wettest ${Math.round(l.wettest_mm)} mm` : ''}`
      : `None${stormsSince ? ` since ${fmtDate(stormsSince)}` : ''}`,
  });
  if (records.length) {
    const r = records[0];
    const title = r.title ?? 'Recorded disaster';
    out.push({
      k: records.length > 1 ? `Disasters (${records.length})` : 'Disaster',
      v: (
        <>
          {r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer">{title}</a> : title}
          {` · ${fmtDate(r.date)}`}
        </>
      ),
    });
  }
  if (radar.length) {
    const r = radar[0];
    out.push({ k: 'Radar flag', v: `${r.event_type === 'flood' ? 'Flood' : 'Vegetation stress'}, ${fmtDate(r.date)}${r.anomaly_db != null ? ` · ${r.anomaly_db.toFixed(1)} dB vs its month` : ''}` });
  }
  if (openCase) out.push({ k: 'Your log', v: 'A case is open here' });
  if (l.forecast_total_mm != null) {
    out.push({ k: 'Next 15 days', v: `${l.forecast_total_mm.toFixed(1)} mm · ${Math.round(l.forecast_chance_25mm ?? 0)}% chance of 25 mm in a day` });
  }
  out.push({ k: 'Other bands', v: OTHER[kind].map((k) => `${SHORT[k]} ${BAND_WORD[bandOf(l, k)]}`).join(' · ') });
  return out.slice(0, MAX_ROWS);
}

const SOURCES: Record<BandKind, string> = {
  flood: 'GloFAS flood zones, ESA WorldCover, UNOSAT/VIIRS',
  drought: 'CHIRPS rainfall since 1991',
  rains: 'CHIRPS daily rainfall since 1998',
};

export default function PortfolioLgaCard({ lga, kind, tone, records, radar, openCase, stormsSince, onClose, onZoom, onGo }: {
  lga: MapLga;
  kind: BandKind;
  tone: 'light' | 'dark';
  records: MapPoint[];
  radar: MapPoint[];
  openCase: boolean;
  stormsSince: string | null;
  onClose: () => void;
  onZoom: () => void;
  onGo: (v: WsView, t?: string) => void;
}) {
  return (
    <HaloCard
      tone={tone}
      title={`${lga.lga} · ${STATE_LABEL[lga.tenant_id] ?? lga.tenant_id} · ${BAND_WORD[bandOf(lga, kind)]} ${KIND_LABEL[kind].toLowerCase()}`}
      big={headline(lga, kind)}
      rows={rows(lga, kind, records, radar, stormsSince, openCase)}
      why={`${lgaSentence(lga, kind)} Sources: ${SOURCES[kind]}; storms NASA IMERG; outlook ECMWF.`}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="wsm-card-act" onClick={() => onGo('cases', lga.tenant_id)}>Investigate</button>
          <button type="button" className="wsm-card-act" onClick={() => onGo('stats', lga.tenant_id)}>Risk statistics</button>
          <button type="button" className="wsm-card-act" onClick={onZoom}>Zoom in</button>
        </>
      }
    />
  );
}
