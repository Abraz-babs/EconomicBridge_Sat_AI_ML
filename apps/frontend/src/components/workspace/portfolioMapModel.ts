/**
 * Pure helpers for the portfolio map on the workspace's Today view: colours,
 * sizes, rankings and the plain words on its cards. No React, so they are
 * unit-tested on their own (portfolioMapModel.test.ts).
 */
import type { Basemap } from '@/components/map/basemaps';
import type { BandName, MapLga, MapPoint, WorkspaceEntry } from '@/hooks/useWorkspace';
import { fmtDate, fmtInt } from './workspaceModel';

export type BandKind = 'flood' | 'drought' | 'rains';
export type RGB = [number, number, number];

export const BAND_KINDS: BandKind[] = ['flood', 'drought', 'rains'];
export const KIND_LABEL: Record<BandKind, string> = {
  flood: 'Flood band', drought: 'Drought band', rains: 'Failed-rains band',
};
export const BAND_WORD: Record<BandName, string> = { high: 'High', moderate: 'Moderate', low: 'Low', none: 'No band' };
const BAND_ORDER: Record<BandName, number> = { high: 0, moderate: 1, low: 2, none: 3 };

// On the light ground: the risk profile's own colours (RiskProfilePanel), so the
// Statistics view reads the same. On the dark ground and on satellite: the same
// hues lit from within, the high band brightest and the low band sinking into
// the ground, so the eye goes where the risk is.
const LIGHT: Record<BandKind, Record<BandName, RGB>> = {
  flood: { high: [79, 127, 176], moderate: [169, 196, 222], low: [227, 235, 242], none: [190, 190, 190] },
  drought: { high: [154, 90, 18], moderate: [220, 174, 85], low: [242, 232, 207], none: [190, 190, 190] },
  rains: { high: [155, 63, 43], moderate: [222, 154, 124], low: [246, 230, 220], none: [190, 190, 190] },
};
const DARK: Record<BandKind, Record<BandName, RGB>> = {
  flood: { high: [77, 171, 247], moderate: [43, 110, 168], low: [27, 58, 87], none: [58, 64, 70] },
  drought: { high: [242, 169, 59], moderate: [168, 114, 47], low: [74, 58, 36], none: [58, 64, 70] },
  rains: { high: [255, 125, 92], moderate: [176, 79, 56], low: [71, 41, 35], none: [58, 64, 70] },
};

export const MARK = {
  storm: [255, 196, 87] as RGB,
  stormHigh: [255, 140, 60] as RGB,
  cited: [255, 107, 107] as RGB,
  radar: [255, 69, 58] as RGB,
  openCase: [54, 211, 180] as RGB,
  outlook: [180, 155, 255] as RGB,
};

/** Chance of 25 mm in a day from which an LGA's outline lights up (ECMWF's own %). */
export const OUTLOOK_WARN_PCT = 50;

export const hex = (c: RGB) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

export function bandColour(kind: BandKind, band: BandName | null, basemap: Basemap): RGB {
  return (basemap === 'light' ? LIGHT : DARK)[kind][band ?? 'none'];
}

export function bandOf(l: MapLga, kind: BandKind): BandName {
  const b = kind === 'flood' ? l.band_flood : kind === 'drought' ? l.band_drought : l.band_rains;
  return b ?? 'none';
}

export const lgaKey = (tenant: string, lga: string) => `${tenant}|${lga}`;

/** The title citedCases() gives a register row without one, so case keys match. */
export const CITED_FALLBACK_TITLE = 'Recorded disaster';

/** Storm dot radius in pixels: grows with the square root of the count, so a
 *  busy LGA stands out without swallowing its neighbours. */
export function stormRadius(n: number): number {
  return n > 0 ? 3 + 2.1 * Math.sqrt(n) : 0;
}

/** The ring around an LGA with cited disaster records: just outside its storm dot. */
export function citedRadius(storms: number, records: number): number {
  return Math.max(9, stormRadius(storms) + 5) + 2 * Math.min(Math.max(records - 1, 0), 4);
}

/** Cited register rows arrive one per affected LGA; group them by LGA, one per event. */
export function citedByLga(points: MapPoint[]): Map<string, MapPoint[]> {
  const out = new Map<string, MapPoint[]>();
  for (const p of points) {
    if (!p.lga) continue;
    const k = lgaKey(p.tenant_id, p.lga);
    const list = out.get(k) ?? [];
    if (!list.some((x) => x.date === p.date && x.title === p.title)) list.push(p);
    out.set(k, list);
  }
  for (const list of out.values()) list.sort((a, b) => b.date.localeCompare(a.date));
  return out;
}

/**
 * LGAs with a case still open in the officer's log. An area case names its LGA;
 * a radar or storm case is keyed "LGA|day"; a cited event is keyed "date|title"
 * and lights every LGA the event touched.
 */
export function openCaseLgas(entries: WorkspaceEntry[], cited: MapPoint[]): Set<string> {
  const latest = new Map<string, { status: string | null; e: WorkspaceEntry }>();
  for (const e of [...entries].reverse()) {             // oldest first; newest wins
    if (e.subject_type === 'report_request') continue;
    const id = `${e.tenant_id}:${e.subject_type}:${e.subject_key}`;
    const prev = latest.get(id);
    latest.set(id, { status: e.kind === 'status' ? e.status : prev?.status ?? null, e });
  }
  const out = new Set<string>();
  for (const { status, e } of latest.values()) {
    if (status === 'closed') continue;
    if (e.subject_type === 'lga') out.add(lgaKey(e.tenant_id, e.subject_key));
    else if (e.subject_type === 'radar_signal' || e.subject_type === 'storm') {
      out.add(lgaKey(e.tenant_id, e.subject_key.split('|')[0]));
    } else if (e.subject_type === 'cited_event') {
      for (const p of cited) {
        if (p.lga && p.tenant_id === e.tenant_id && `${p.date}|${p.title ?? CITED_FALLBACK_TITLE}` === e.subject_key) {
          out.add(lgaKey(p.tenant_id, p.lga));
        }
      }
    }
  }
  return out;
}

/** The share of the 1-in-10-year flood zone the band reads: of farmland, or of
 *  land where ESA maps little farmland (the risk profile's own rule). */
export function zoneShare(l: MapLga): number {
  return (l.basis === 'land' ? l.rp10_area_pct : l.rp10_crop_pct) ?? 0;
}

function metric(l: MapLga, kind: BandKind): number {
  if (kind === 'flood') return zoneShare(l);
  if (kind === 'drought') return l.drought_seasons ?? 0;
  return l.failed_rains ?? 0;
}

/** LGAs in band order (high first), then by the figure the band reads. */
export function rankLgas(lgas: MapLga[], kind: BandKind): MapLga[] {
  return [...lgas].sort((a, b) => BAND_ORDER[bandOf(a, kind)] - BAND_ORDER[bandOf(b, kind)]
    || metric(b, kind) - metric(a, kind) || a.lga.localeCompare(b.lga));
}

const pct = (v: number | null | undefined) => (v == null ? '—' : v > 0 && v < 1 ? '<1%' : `${Math.round(v)}%`);

/** The short figure beside an LGA in the rail. */
export function rowFigure(l: MapLga, kind: BandKind): string {
  if (kind === 'flood') {
    return l.basis === 'land' ? `${pct(l.rp10_area_pct)} of land` : `${fmtInt(l.rp10_crop_ha)} ha`;
  }
  if (kind === 'drought') return l.seasons ? `${l.drought_seasons ?? 0} of ${l.seasons}` : '—';
  return l.rains_seasons ? `${l.failed_rains ?? 0} of ${l.rains_seasons}` : '—';
}

/** The headline on an LGA's card, for the band the map is coloured by. */
export function headline(l: MapLga, kind: BandKind): string {
  if (kind === 'flood') {
    return l.basis === 'land'
      ? `${pct(l.rp10_area_pct)} of its land in the 1-in-10-year flood zone`
      : `${fmtInt(l.rp10_crop_ha)} ha of farmland in the 1-in-10-year flood zone`;
  }
  if (kind === 'drought') {
    return l.seasons ? `${l.drought_seasons ?? 0} of ${l.seasons} seasons below 80% of normal rain` : 'No rainfall record';
  }
  return l.rains_seasons ? `${l.failed_rains ?? 0} of ${l.rains_seasons} seasons with failed rains` : 'No onset record';
}

/** What the figures say about one LGA, in plain words (measurements, not forecasts of loss). */
export function lgaSentence(l: MapLga, kind: BandKind, records: MapPoint[], stormsSince: string | null): string {
  const out: string[] = [];
  if (kind === 'flood') {
    if (l.basis === 'land') {
      out.push(`ESA maps little farmland in ${l.lga} (${pct(l.cropland_pct)} of the LGA), so its flood band reads its land: ${pct(l.rp10_area_pct)} lies where the river model floods about once every 10 years.`);
    } else {
      out.push(`${pct(l.rp10_crop_pct)} of ${l.lga}'s farmland lies where the river model floods about once every 10 years.`);
    }
    if (l.water_label) out.push(`Satellites saw water over ${pct(l.water_area_pct)} of the LGA in ${l.water_label}.`);
  } else if (kind === 'drought') {
    out.push(l.seasons
      ? `In ${l.drought_seasons ?? 0} of the last ${l.seasons} seasons, ${l.lga}'s rainfall fell below 80% of its normal (CHIRPS).`
      : `No rainfall record has been measured for ${l.lga} yet.`);
  } else {
    out.push(l.rains_seasons
      ? `${l.failed_rains ?? 0} of the last ${l.rains_seasons} seasons in ${l.lga} had a false start, a late onset or a long dry spell.`
      : `No daily rainfall record has been measured for ${l.lga} yet.`);
  }
  const since = stormsSince ? ` since ${fmtDate(stormsSince)}` : '';
  out.push(l.storms
    ? `${l.storms} storm${l.storms === 1 ? '' : 's'} measured here${since}${l.wettest_mm ? `, the wettest ${Math.round(l.wettest_mm)} mm` : ''}.`
    : `No storms measured here${since}.`);
  if (records.length) {
    out.push(`${records.length} cited disaster record${records.length === 1 ? '' : 's'}, the latest ${records[0].title ?? 'a recorded disaster'} (${fmtDate(records[0].date)}).`);
  }
  return out.join(' ');
}

/** "KEBBI" with a thin space between the letters: an atlas-style state name. */
export function spaced(name: string): string {
  return [...name.toUpperCase()].join(' ');
}

export interface StateTally {
  lgas: number;
  bands: Record<BandName, number>;
  rp10Ha: number;
  storms: number;
  stormsHigh: number;
  records: number;
}

/** One state's figures, summed from its LGAs on the map. */
export function stateTally(lgas: MapLga[], kind: BandKind, records: Map<string, MapPoint[]>, tenant: string): StateTally {
  const t: StateTally = { lgas: 0, bands: { high: 0, moderate: 0, low: 0, none: 0 }, rp10Ha: 0, storms: 0, stormsHigh: 0, records: 0 };
  const events = new Set<string>();
  for (const l of lgas) {
    if (l.tenant_id !== tenant) continue;
    t.lgas += 1;
    t.bands[bandOf(l, kind)] += 1;
    t.rp10Ha += l.rp10_crop_ha ?? 0;
    t.storms += l.storms;
    t.stormsHigh += l.storms_high;
    for (const p of records.get(lgaKey(tenant, l.lga)) ?? []) events.add(`${p.date}|${p.title}`);
  }
  t.records = events.size;
  return t;
}
