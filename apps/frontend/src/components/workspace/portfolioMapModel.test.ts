import { describe, expect, it } from 'vitest';

import type { MapLga, MapPoint, WorkspaceEntry } from '@/hooks/useWorkspace';
import {
  bandColour, bandOf, citedByLga, citedRadius, headline, lgaKey, lgaSentence, openCaseLgas, rankLgas,
  rowFigure, spaced, stateTally, stormRadius,
} from './portfolioMapModel';

function lga(over: Partial<MapLga>): MapLga {
  return {
    tenant_id: 'kebbi', lga: 'Argungu', band_flood: 'high', band_drought: 'low', band_rains: 'moderate',
    basis: 'farmland', rp10_crop_ha: 12345.6, rp10_crop_pct: 30.1, rp10_area_pct: 9, cropland_ha: 41000,
    cropland_pct: 38.5, people: 312000, centroid: [4.41, 12.74], water_label: 'Sep 2024', water_area_pct: 8.2,
    drought_seasons: 3, seasons: 35, failed_rains: 2, rains_seasons: 28, storms: 6, storms_high: 1,
    last_storm_at: '2026-10-20T00:00:00Z', wettest_mm: 54.2, wettest_at: '2026-09-12T00:00:00Z',
    forecast_total_mm: 0.4, forecast_max_mm: 0.2, forecast_chance_25mm: 0, forecast_chance_day: null, ...over,
  };
}

function point(over: Partial<MapPoint>): MapPoint {
  return {
    tenant_id: 'kebbi', lga: 'Argungu', kind: 'cited', event_type: 'flood', severity: 'high',
    date: '2024-09-10', title: 'Kebbi floods', lon: null, lat: null, source: 'NEMA', url: null,
    deaths: null, affected: null, anomaly_db: null, rain_30d_mm: null, ...over,
  };
}

function entry(over: Partial<WorkspaceEntry>): WorkspaceEntry {
  return {
    id: Math.random().toString(36), tenant_id: 'kebbi', subject_type: 'lga', subject_key: 'Argungu',
    subject_label: null, kind: 'note', status: null, outcome: null, body: 'n', created_at: '2026-12-01T10:00:00Z',
    org_slug: 'naic', org_name: 'NAIC', author: 'Officer', by_operator: false, ...over,
  };
}

describe('colours and sizes', () => {
  it('keeps the risk profile colours on the light ground and lights the high band on dark', () => {
    expect(bandColour('flood', 'high', 'light')).toEqual([79, 127, 176]);
    const [hr, hg, hb] = bandColour('flood', 'high', 'dark');
    const [lr, lg, lb] = bandColour('flood', 'low', 'dark');
    expect(hr + hg + hb).toBeGreaterThan(lr + lg + lb);       // high is the brightest on dark
    expect(bandColour('drought', null, 'satellite')).toEqual(bandColour('drought', 'none', 'dark'));
  });

  it('grows a storm dot with the square root of the count and rings it from outside', () => {
    expect(stormRadius(0)).toBe(0);
    expect(stormRadius(4)).toBeCloseTo(4.7);
    expect(stormRadius(16) - stormRadius(4)).toBeLessThan(stormRadius(4));
    expect(citedRadius(16, 1)).toBeGreaterThan(stormRadius(16));
    expect(citedRadius(0, 1)).toBe(8);
    expect(citedRadius(0, 9)).toBe(16);                       // capped growth
  });

  it('spaces a state name like an atlas', () => {
    expect(spaced('Fct')).toBe('F C T');
  });
});

describe('the register on the map', () => {
  it('groups cited rows by LGA, one per event, newest first', () => {
    const m = citedByLga([
      point({}), point({}),                                    // same event, two rows
      point({ date: '2022-10-01', title: 'Older flood' }),
      point({ lga: null }),
      point({ tenant_id: 'niger', lga: 'Mokwa', date: '2025-05-29', title: 'Mokwa flood' }),
    ]);
    expect(m.get(lgaKey('kebbi', 'Argungu'))?.map((p) => p.title)).toEqual(['Kebbi floods', 'Older flood']);
    expect(m.get(lgaKey('niger', 'Mokwa'))).toHaveLength(1);
    expect(m.size).toBe(2);
  });

  it('marks every LGA with a case still open, whatever the case is about', () => {
    const cited = [point({}), point({ lga: 'Bagudo' })];
    const open = openCaseLgas([
      entry({ subject_type: 'lga', subject_key: 'Augie' }),
      entry({ subject_type: 'radar_signal', subject_key: 'Suru|2026-11-30' }),
      entry({ subject_type: 'cited_event', subject_key: '2024-09-10|Kebbi floods' }),
      entry({ subject_type: 'storm', subject_key: 'Koko/Besse|2026-09-12T03:00:00Z', kind: 'status', status: 'closed' }),
      entry({ subject_type: 'report_request', subject_key: 'r1', kind: 'request', status: 'requested' }),
    ], cited);
    expect([...open].sort()).toEqual(['kebbi|Argungu', 'kebbi|Augie', 'kebbi|Bagudo', 'kebbi|Suru']);
  });

  it('closes a case only by its newest status (entries arrive newest first)', () => {
    const later = entry({ kind: 'status', status: 'investigating', created_at: '2026-12-02T00:00:00Z' });
    const earlier = entry({ kind: 'status', status: 'closed', created_at: '2026-12-01T00:00:00Z' });
    expect(openCaseLgas([later, earlier], []).has('kebbi|Argungu')).toBe(true);
    expect(openCaseLgas([earlier, later], []).size).toBe(0);    // closed is the newest here
    const reopenedThenClosed = [entry({ kind: 'status', status: 'closed' }), entry({ kind: 'note' })];
    expect(openCaseLgas(reopenedThenClosed, []).size).toBe(0);
  });
});

describe('the rail and the card', () => {
  const l = lga({});

  it('ranks LGAs by band, then by the figure the band reads', () => {
    const ranked = rankLgas([
      lga({ lga: 'Low', band_flood: 'low', rp10_crop_pct: 50 }),
      lga({ lga: 'HighSmall', rp10_crop_pct: 12 }),
      lga({ lga: 'HighBig', rp10_crop_pct: 40 }),
      lga({ lga: 'Land', basis: 'land', rp10_area_pct: 45, rp10_crop_pct: 1 }),
      lga({ lga: 'NoRound', band_flood: null }),
    ], 'flood');
    expect(ranked.map((x) => x.lga)).toEqual(['Land', 'HighBig', 'HighSmall', 'Low', 'NoRound']);
    expect(bandOf(ranked[4], 'flood')).toBe('none');
  });

  it('gives each band its own figure', () => {
    expect(rowFigure(l, 'flood')).toBe('12,346 ha');
    expect(rowFigure(lga({ basis: 'land' }), 'flood')).toBe('9% of land');
    expect(rowFigure(l, 'drought')).toBe('3 of 35');
    expect(rowFigure(l, 'rains')).toBe('2 of 28');
    expect(headline(l, 'flood')).toBe('12,346 ha of farmland in the 1-in-10-year flood zone');
    expect(headline(lga({ seasons: null }), 'drought')).toBe('No rainfall record');
  });

  it('says what was measured, never what will happen', () => {
    const s = lgaSentence(l, 'flood');
    expect(s).toBe("30% of Argungu's farmland (41,000 ha mapped) lies where the river model floods about once every 10 years."
      + ' Satellites saw water over 8% of the LGA in Sep 2024.');
    expect(lgaSentence(lga({ basis: 'land', cropland_pct: 3 }), 'flood')).toContain('so its flood band reads its land: 9% lies');
    expect(lgaSentence(l, 'drought')).toBe("In 3 of the last 35 seasons, Argungu's rainfall fell below 80% of its normal (CHIRPS).");
    expect(lgaSentence(lga({ rains_seasons: null }), 'rains')).toBe('No daily rainfall record has been measured for Argungu yet.');
    for (const k of ['flood', 'drought', 'rains'] as const) expect(lgaSentence(l, k)).not.toMatch(/will|expect|predict/i);
  });

  it('sums a state from its LGAs, counting each cited event once', () => {
    const lgas = [l, lga({ lga: 'Bagudo', band_flood: 'moderate', rp10_crop_ha: 100, storms: 2, storms_high: 0 }),
      lga({ tenant_id: 'niger', lga: 'Mokwa' })];
    const records = citedByLga([point({}), point({ lga: 'Bagudo' })]);
    const t = stateTally(lgas, 'flood', records, 'kebbi');
    expect(t.lgas).toBe(2);
    expect(t.bands).toEqual({ high: 1, moderate: 1, low: 0, none: 0 });
    expect(Math.round(t.rp10Ha)).toBe(12446);
    expect([t.storms, t.stormsHigh, t.records]).toEqual([8, 1, 1]);
  });
});
