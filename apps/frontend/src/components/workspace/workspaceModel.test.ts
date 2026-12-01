import { describe, expect, it } from 'vitest';

import type { ShockEventRow } from '@/hooks/useShockGuard';
import { caseStatus, latestOutcome, type WorkspaceEntry } from '@/hooks/useWorkspace';
import {
  citedCases, filedOnly, monogram, openRequestCount, radarCases, seasonWord, todaySentence,
} from './workspaceModel';

function ev(over: Partial<ShockEventRow>): ShockEventRow {
  return {
    id: Math.random().toString(36), tenant_id: 'kebbi', event_type: 'flood', detector_name: 'x',
    detector_version: 'v2', severity: 'high', confidence: 0.8, confidence_band: 'HIGH',
    requires_human_review: true, projected_onset_hours: null, affected_area_km2: null,
    population_at_risk: null, lga: 'Argungu', zone_name: null, location: null, metrics: {},
    source: 'shockguard_scan_v1', created_at: '2026-12-01T07:30:00Z', ...over,
  };
}

function entry(over: Partial<WorkspaceEntry>): WorkspaceEntry {
  return {
    id: Math.random().toString(36), tenant_id: 'kebbi', subject_type: 'lga', subject_key: 'Argungu',
    subject_label: null, kind: 'note', status: null, outcome: null, body: 'n', created_at: '2026-12-01T10:00:00Z',
    org_slug: 'naic', org_name: 'NAIC', author: 'Officer', by_operator: false, ...over,
  };
}

describe('the brand mark', () => {
  it('letters the organisation until it sends a logo', () => {
    expect(monogram('Nigerian Agricultural Insurance Corporation')).toBe('NAIC');
    expect(monogram('Bank of Industry')).toBe('BI');
    expect(monogram('')).toBe('EB');
  });
});

describe('the season word', () => {
  it('follows northern Nigeria’s rains', () => {
    expect(seasonWord(new Date('2026-12-01'))).toBe('dry season');
    expect(seasonWord(new Date('2026-08-15'))).toBe('rainy season');
  });
});

describe('cited disasters', () => {
  it('make one case per event, not one per LGA row', () => {
    const meta = { event_date: '2024-09-01', title: '2024 floods' } as unknown as Record<string, number>;
    const rows = [
      ev({ source: 'historical_v1', lga: 'Suru', metrics: meta }),
      ev({ source: 'historical_v1', lga: 'Augie', metrics: meta }),
      ev({ source: 'shockguard_scan_v1', lga: 'Jega' }),
    ];
    const cases = citedCases(rows);
    expect(cases).toHaveLength(1);
    expect(cases[0].lgas).toEqual(['Suru', 'Augie']);
    expect(cases[0].key).toBe('2024-09-01|2024 floods');
  });
});

describe('radar cases', () => {
  it('are keyed by place and day so a review survives the scan replacing its row', () => {
    const a = radarCases([ev({ id: 'one' })])[0];
    const b = radarCases([ev({ id: 'two' })])[0];
    expect(a.key).toBe(b.key);
    expect(a.key).toBe('Argungu|2026-12-01');
  });
});

describe('case status and outcomes', () => {
  it('take the newest row', () => {
    const trail = [
      entry({ kind: 'status', status: 'closed' }),
      entry({ kind: 'review', outcome: 'no_water' }),
      entry({ kind: 'status', status: 'investigating' }),
      entry({ kind: 'review', outcome: 'water_seen' }),
    ];
    expect(caseStatus(trail)).toBe('closed');
    expect(latestOutcome(trail)).toBe('no_water');
    expect(caseStatus([entry({})])).toBe('open');
    expect(caseStatus([])).toBeNull();
  });
});

describe('report requests', () => {
  it('count only those still with Bizra', () => {
    const newestFirst = [
      entry({ subject_type: 'report_request', subject_key: 'r1', kind: 'status', status: 'delivered' }),
      entry({ subject_type: 'report_request', subject_key: 'r2', kind: 'request', status: 'requested' }),
      entry({ subject_type: 'report_request', subject_key: 'r1', kind: 'request', status: 'requested' }),
    ];
    expect(openRequestCount(newestFirst)).toBe(1);
  });
});

describe('filed-only subjects', () => {
  it('keep a case the feeds no longer show', () => {
    const entries = [entry({ subject_type: 'radar_signal', subject_key: 'Jega|2026-11-20', subject_label: 'Jega flag' })];
    expect(filedOnly(entries, 'kebbi', new Set())).toEqual([
      { type: 'radar_signal', key: 'Jega|2026-11-20', label: 'Jega flag' },
    ]);
    expect(filedOnly(entries, 'kebbi', new Set(['radar_signal:Jega|2026-11-20']))).toEqual([]);
    expect(filedOnly(entries, 'niger', new Set())).toEqual([]);
  });
});

describe('the Today sentence', () => {
  const st = (mm: number, warn = 0) => ({ forecast_max_rain_mm: mm, forecast_warn_lgas: warn, forecast_run_at: '2026-12-01T00:00:00Z' });
  it('says dry when the forecast is dry', () => {
    expect(todaySentence([st(0.4), st(0.2)], 50)).toMatch(/^Dry across your portfolio/);
  });
  it('names the warnings when ECMWF gives heavy rain a real chance', () => {
    expect(todaySentence([st(40, 3), st(10, 1)], 50)).toMatch(/4 of your LGAs at least a 50% chance/);
  });
  it('admits when there is no forecast yet', () => {
    expect(todaySentence([{ forecast_max_rain_mm: null, forecast_warn_lgas: 0, forecast_run_at: null }], 50))
      .toMatch(/has not reached/);
  });
});
