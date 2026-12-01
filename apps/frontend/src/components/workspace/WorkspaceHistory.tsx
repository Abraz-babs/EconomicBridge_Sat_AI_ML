'use client';

import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';

import { apiFetch, type SuccessEnvelope } from '@/lib/api';
import { useStorms, type ShockEventRow } from '@/hooks/useShockGuard';
import { OUTCOME_LABEL, type Outcome, type PortfolioState, type WorkspaceEntry } from '@/hooks/useWorkspace';
import StatePicker from './StatePicker';
import { STATE_LABEL, citedCases, fmtDate, fmtInt, type CitedCase } from './workspaceModel';

type Row = CitedCase & { state: string };

function useRegister(tenants: string[]): { rows: Row[]; loading: boolean } {
  const qs = useQueries({
    queries: tenants.map((t) => ({
      queryKey: ['ws-register', t],
      staleTime: 30 * 60 * 1000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const env: SuccessEnvelope<{ events: ShockEventRow[] }> =
          await apiFetch<{ events: ShockEventRow[] }>('/shockguard/events?limit=100', { tenantId: t, signal });
        return citedCases(env.data.events).map((c) => ({ ...c, state: t }));
      },
    })),
  });
  const rows = qs.flatMap((q) => q.data ?? []).sort((a, b) => b.date.localeCompare(a.date));
  return { rows, loading: qs.some((q) => q.isLoading) };
}

function Storms({ stateId }: { stateId: string }) {
  const q = useStorms({ tenantId: stateId, limit: 100 });
  const storms = useMemo(() => q.data?.storms ?? [], [q.data]);
  const byMonth = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of storms) m.set(s.started_at.slice(0, 7), (m.get(s.started_at.slice(0, 7)) ?? 0) + 1);
    return [...m.entries()].sort();
  }, [storms]);
  const peak = Math.max(1, ...byMonth.map(([, n]) => n));
  const label = STATE_LABEL[stateId] ?? stateId;
  return (
    <div className="panel">
      <div className="panel-header">
        <span className="panel-title">Storms measured in {label}</span>
        <span className="panel-meta">NASA IMERG, half-hourly · latest {storms.length}{storms.length >= 100 ? ' (capped)' : ''}</span>
      </div>
      {q.isLoading && <div className="ws-empty">Reading storms…</div>}
      {byMonth.length > 0 && (
        <div className="ws-months" aria-label="Storms by month">
          {byMonth.map(([m, n]) => (
            <div key={m} className="ws-month">
              <i style={{ height: `${(100 * n) / peak}%` }} />
              <span>{new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short' })}</span>
              <b>{n}</b>
            </div>
          ))}
        </div>
      )}
      <div className="ws-table-wrap ws-table-wrap--scroll">
        <table className="ws-table">
          <thead><tr><th>Started</th><th>LGA</th><th className="num">Total mm</th><th className="num">Peak mm/hr</th><th>Rated</th></tr></thead>
          <tbody>
            {storms.map((s) => (
              <tr key={s.id}>
                <td>{fmtDate(s.started_at)}</td><td>{s.lga}</td>
                <td className="num">{s.total_mm.toFixed(0)}</td><td className="num">{s.peak_mm_hr.toFixed(1)}</td>
                <td>{s.severity ?? 'not yet rated'}</td>
              </tr>
            ))}
            {!q.isLoading && !storms.length && <tr><td colSpan={5}>No storms measured in {label} yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function WorkspaceHistory({ states, entries, onOpenCase }: {
  states: PortfolioState[]; entries: WorkspaceEntry[]; onOpenCase: (tenant: string) => void;
}) {
  const ids = states.map((s) => s.tenant_id);
  const { rows, loading } = useRegister(ids);
  const [type, setType] = useState<'all' | 'flood' | 'drought' | 'other'>('all');
  const [stormState, setStormState] = useState(ids[0] ?? 'kebbi');
  const shown = rows.filter((r) => type === 'all' || r.type === type
    || (type === 'other' && r.type !== 'flood' && r.type !== 'drought'));
  const reviews = entries.filter((e) => e.kind === 'review' && e.outcome);
  const tally = (o: Outcome) => reviews.filter((e) => e.outcome === o).length;

  return (
    <div className="ws-history">
      <div className="panel">
        <div className="panel-header">
          <span className="panel-title">Recorded disasters across your portfolio</span>
          <span className="ws-filter" role="group" aria-label="Disaster type">
            {(['all', 'flood', 'drought', 'other'] as const).map((t) => (
              <button key={t} type="button" aria-pressed={type === t}
                className={`ws-state${type === t ? ' is-on' : ''}`} onClick={() => setType(t)}>{t}</button>
            ))}
          </span>
        </div>
        <div className="ws-table-wrap">
          <table className="ws-table">
            <thead><tr><th>Date</th><th>State</th><th>What happened</th><th>LGAs</th>
              <th className="num">Deaths</th><th className="num">Affected</th><th>Source</th><th /></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={`${r.state}:${r.key}`}>
                  <td>{fmtDate(r.date)}</td><td>{STATE_LABEL[r.state] ?? r.state}</td><td>{r.title}</td>
                  <td>{r.lgas.length || 'statewide'}</td>
                  <td className="num">{fmtInt(r.deaths)}</td><td className="num">{fmtInt(r.affected)}</td>
                  <td>{r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer">{r.source}</a> : r.source}</td>
                  <td><button type="button" className="ws-btn" onClick={() => onOpenCase(r.state)}>Case</button></td>
                </tr>
              ))}
              {!loading && !shown.length && <tr><td colSpan={8}>No recorded disasters of that type.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="ws-note">Every row is a disaster reported by a named source, linked so you can read it yourself. Figures are as the source published them, for the whole event.</p>
      </div>

      <div className="ws-split">
        <div>
          <StatePicker states={ids} value={stormState} onPick={setStormState} />
          <Storms stateId={stormState} />
        </div>
        <div className="panel">
          <div className="panel-header"><span className="panel-title">Your field checks so far</span></div>
          <dl className="ws-glance">
            {(Object.keys(OUTCOME_LABEL) as Outcome[]).map((o) => (
              <div key={o}><dt>{OUTCOME_LABEL[o]}</dt><dd>{tally(o)}</dd></div>
            ))}
            <div><dt>All checks filed</dt><dd>{reviews.length}</dd></div>
          </dl>
          <p className="ws-note">Each check you file on a radar flag is the ground truth it is judged against. As they add up, they show how often a flag in your portfolio meant water on the ground. That is a figure no satellite can give on its own.</p>
        </div>
      </div>
    </div>
  );
}
