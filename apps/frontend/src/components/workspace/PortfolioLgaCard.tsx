'use client';

/**
 * The card a click on the portfolio map opens: one LGA, the band the map is
 * coloured by as its headline, then up to seven rows of measured figures with
 * their sources, a plain paragraph, and the next steps in the workspace.
 */

import HaloCard, { type HaloCardRow } from '@/components/map/HaloCard';
import type { MapLga, MapPoint } from '@/hooks/useWorkspace';
import { BAND_WORD, headline, lgaSentence, type BandKind } from './portfolioMapModel';
import { STATE_LABEL, fmtDate, fmtInt, type WsView } from './workspaceModel';

const MAX_ROWS = 7;
const pct = (v: number | null | undefined) => (v == null ? '—' : v > 0 && v < 1 ? '<1%' : `${Math.round(v)}%`);

function rows(l: MapLga, kind: BandKind, records: MapPoint[], radar: MapPoint[], stormsSince: string | null,
  openCase: boolean): HaloCardRow[] {
  const out: HaloCardRow[] = [
    { k: 'Bands', v: `Flood ${BAND_WORD[l.band_flood ?? 'none']} · Drought ${BAND_WORD[l.band_drought ?? 'none']} · Rains ${BAND_WORD[l.band_rains ?? 'none']}` },
  ];
  if (kind !== 'flood') {
    out.push({ k: 'Flood zone', v: l.basis === 'land' ? `${pct(l.rp10_area_pct)} of land (1-in-10-year)` : `${fmtInt(l.rp10_crop_ha)} ha of farmland (1-in-10-year)` });
  } else if (l.basis !== 'land') {
    out.push({ k: 'Share of farmland', v: `${pct(l.rp10_crop_pct)} of ${fmtInt(l.cropland_ha)} ha (ESA WorldCover)` });
  }
  if (l.water_label) out.push({ k: 'Water seen', v: `${pct(l.water_area_pct)} of the LGA, ${l.water_label} (satellite)` });
  out.push({
    k: 'Storms',
    v: l.storms
      ? `${l.storms}${stormsSince ? ` since ${fmtDate(stormsSince)}` : ''}${l.storms_high ? ` · ${l.storms_high} high` : ''}${l.wettest_mm ? ` · wettest ${Math.round(l.wettest_mm)} mm` : ''} (NASA IMERG)`
      : `None measured${stormsSince ? ` since ${fmtDate(stormsSince)}` : ''} (NASA IMERG)`,
  });
  if (records.length) {
    const r = records[0];
    out.push({
      k: records.length > 1 ? `Records (${records.length})` : 'Record',
      v: (
        <>
          {r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer">{r.title ?? 'Recorded disaster'}</a> : (r.title ?? 'Recorded disaster')}
          {` · ${fmtDate(r.date)}`}{r.source ? ` · ${r.source}` : ''}
        </>
      ),
    });
  }
  if (radar.length) {
    const r = radar[0];
    out.push({ k: 'Radar flag', v: `${r.event_type === 'flood' ? 'Flood' : 'Vegetation stress'}, ${fmtDate(r.date)}${r.anomaly_db != null ? ` · ${r.anomaly_db.toFixed(1)} dB vs its month` : ''}` });
  }
  if (l.forecast_total_mm != null) {
    out.push({ k: 'Next 15 days', v: `${l.forecast_total_mm.toFixed(1)} mm forecast · ${Math.round(l.forecast_chance_25mm ?? 0)}% chance of 25 mm in a day (ECMWF)` });
  }
  if (openCase) out.push({ k: 'Your log', v: 'A case is open on this LGA' });
  if (l.people != null) out.push({ k: 'People', v: `${fmtInt(l.people)} (HRSL)` });
  return out.slice(0, MAX_ROWS);
}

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
      title={`${lga.lga} · ${STATE_LABEL[lga.tenant_id] ?? lga.tenant_id}`}
      big={headline(lga, kind)}
      rows={rows(lga, kind, records, radar, stormsSince, openCase)}
      why={lgaSentence(lga, kind, records, stormsSince)}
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
