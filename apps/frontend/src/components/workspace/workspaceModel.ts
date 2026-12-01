/**
 * Pure helpers for the insurer workspace — no React, so they are unit-tested
 * on their own (workspaceModel.test.ts).
 */
import type { ShockEventRow, StormRow } from '@/hooks/useShockGuard';
import type { WorkspaceEntry } from '@/hooks/useWorkspace';

export type WsView = 'today' | 'cases' | 'claims' | 'history' | 'stats' | 'forecast' | 'requests';

export const STATE_LABEL: Record<string, string> = {
  kebbi: 'Kebbi', zamfara: 'Zamfara', kaduna: 'Kaduna', niger: 'Niger',
  plateau: 'Plateau', nasarawa: 'Nasarawa', benue: 'Benue', fct: 'FCT',
};

export const SCAN_SOURCE = 'shockguard_scan_v1';
export const REGISTER_SOURCE = 'historical_v1';

const SMALL_WORDS = new Set(['of', 'and', 'for', 'the', '&']);

/** "Nigerian Agricultural Insurance Corporation" -> "NAIC". A lettered mark
 *  stands in until the organisation supplies its own logo (decision D1). */
export function monogram(name: string): string {
  const letters = name.split(/\s+/).filter((w) => w && !SMALL_WORDS.has(w.toLowerCase()))
    .map((w) => w[0]?.toUpperCase() ?? '');
  return letters.join('').slice(0, 5) || 'EB';
}

/** Northern Nigeria's rains run roughly May to October. */
export function seasonWord(d: Date): string {
  const m = d.getMonth() + 1;
  return m >= 5 && m <= 10 ? 'rainy season' : 'dry season';
}

export function fmtInt(n: number | null | undefined): string {
  return n == null ? '—' : Math.round(n).toLocaleString('en-GB');
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—'
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Report requests still with Bizra (latest status requested or in progress). */
export function openRequestCount(entries: WorkspaceEntry[]): number {
  const latest = new Map<string, string | null>();
  for (const e of [...entries].reverse()) {             // oldest first; newest wins
    if (e.subject_type === 'report_request' && (e.kind === 'request' || e.kind === 'status')) {
      latest.set(e.subject_key, e.status);
    }
  }
  return [...latest.values()].filter((s) => s === 'requested' || s === 'in_progress').length;
}

// ─── Cases ───────────────────────────────────────────────────────────────

export interface CitedCase {
  key: string;                 // `${event_date}|${title}` — stable across reloads
  date: string;
  title: string;
  type: string;
  severity: string;
  lgas: string[];
  source: string | null;
  url: string | null;
  deaths: number | null;
  affected: number | null;
  houses: number | null;
  farmlandHa: number | null;
  note: string | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** The cited register arrives one row per affected LGA; a case is the event. */
export function citedCases(events: ShockEventRow[]): CitedCase[] {
  const by = new Map<string, CitedCase>();
  for (const e of events) {
    if (e.source !== REGISTER_SOURCE) continue;
    const m = e.metrics as unknown as Record<string, unknown>;
    const date = str(m.event_date) ?? e.created_at.slice(0, 10);
    const title = str(m.title) ?? e.zone_name ?? 'Recorded disaster';
    const key = `${date}|${title}`;
    const c = by.get(key) ?? {
      key, date, title, type: e.event_type, severity: e.severity, lgas: [],
      source: str(m.source), url: str(m.source_url), deaths: num(m.deaths),
      affected: num(m.people_affected), houses: num(m.houses_destroyed),
      farmlandHa: num(m.farmland_hectares), note: str(m.note),
    };
    if (e.lga && !c.lgas.includes(e.lga)) c.lgas.push(e.lga);
    by.set(key, c);
  }
  return [...by.values()].sort((a, b) => b.date.localeCompare(a.date));
}

export interface RadarCase {
  key: string;                 // `${lga}|${day}` — survives the scan replacing its row
  lga: string;
  day: string;
  type: string;
  severity: string;
  zone: string | null;
  metrics: Record<string, number>;
  place: string | null;
}

export function radarCases(events: ShockEventRow[]): RadarCase[] {
  return events
    .filter((e) => e.source === SCAN_SOURCE && e.lga)
    .map((e) => ({
      key: `${e.lga}|${e.created_at.slice(0, 10)}`,
      lga: e.lga as string,
      day: e.created_at.slice(0, 10),
      type: e.event_type,
      severity: e.severity,
      zone: e.zone_name,
      metrics: e.metrics,
      place: e.nearest_place?.name ?? null,
    }))
    .sort((a, b) => b.day.localeCompare(a.day) || a.lga.localeCompare(b.lga));
}

export function stormKey(s: StormRow): string {
  return `${s.lga}|${s.started_at}`;
}

/** Subjects the officer has filed on that are not in today's feeds (an area
 *  case, or a radar flag the scan has since cleared) — kept, never lost. */
export function filedOnly(
  entries: WorkspaceEntry[], tenant: string, known: Set<string>,
): { type: WorkspaceEntry['subject_type']; key: string; label: string }[] {
  const seen = new Map<string, { type: WorkspaceEntry['subject_type']; key: string; label: string }>();
  for (const e of entries) {
    if (e.tenant_id !== tenant || e.subject_type === 'report_request') continue;
    const id = `${e.subject_type}:${e.subject_key}`;
    if (known.has(id) || seen.has(id)) continue;
    seen.set(id, { type: e.subject_type, key: e.subject_key, label: e.subject_label ?? e.subject_key });
  }
  return [...seen.values()];
}

/** One sentence for the top of Today, from what the forecast actually says. */
export function todaySentence(
  states: { forecast_max_rain_mm: number | null; forecast_warn_lgas: number; forecast_run_at: string | null }[],
  chancePct: number,
): string {
  const run = states.find((s) => s.forecast_run_at)?.forecast_run_at ?? null;
  const peak = Math.max(0, ...states.map((s) => s.forecast_max_rain_mm ?? 0));
  const warn = states.reduce((n, s) => n + s.forecast_warn_lgas, 0);
  if (!run) return 'The 15-day forecast has not reached your portfolio yet.';
  const when = fmtDate(run);
  if (warn > 0) {
    return `ECMWF's forecast (run ${when}) gives ${warn} of your LGAs at least a ${chancePct}% chance of 25 mm or more in a day. Check them under Forecast & warnings.`;
  }
  if (peak < 5) {
    return `Dry across your portfolio: ECMWF's 15-day forecast (run ${when}) shows at most ${peak.toFixed(1)} mm in any LGA. A good time for pre-season review and closing out claims.`;
  }
  return `ECMWF's 15-day forecast (run ${when}) shows up to ${Math.round(peak)} mm in a day somewhere in your portfolio, with no LGA past a ${chancePct}% chance of 25 mm.`;
}
