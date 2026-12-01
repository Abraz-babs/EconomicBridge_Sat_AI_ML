'use client';

import { useMemo, useState } from 'react';

import { useRiskProfile } from '@/hooks/useRiskProfile';
import { useShockEvents } from '@/hooks/useShockGuard';
import {
  OUTCOME_LABEL, STATUS_LABEL, caseStatus, entriesFor, latestOutcome, useAddEntry,
  type Outcome, type PortfolioState, type SubjectType, type WorkspaceEntry,
} from '@/hooks/useWorkspace';
import StatePicker from './StatePicker';
import {
  STATE_LABEL, citedCases, filedOnly, fmtDate, fmtInt, radarCases,
  type CitedCase, type RadarCase,
} from './workspaceModel';

interface Subject { type: SubjectType; key: string; label: string }

function Chip({ trail }: { trail: WorkspaceEntry[] }) {
  const out = latestOutcome(trail);
  const st = caseStatus(trail);
  return (
    <span className="ws-chips">
      {out && <span className={`ws-chip ws-chip--${out}`}>{OUTCOME_LABEL[out]}</span>}
      {st && <span className={`ws-chip ws-chip--${st}`}>{STATUS_LABEL[st] ?? st}</span>}
    </span>
  );
}

function RadarFacts({ r }: { r: RadarCase }) {
  const m = r.metrics;
  return (
    <dl className="ws-facts">
      <div><dt>Flag</dt><dd>{r.type === 'flood' ? 'Radar flooding signature' : 'Vegetation stress'} · {r.severity}</dd></div>
      <div><dt>Raised</dt><dd>{fmtDate(r.day)}</dd></div>
      {m.anomaly_db != null && <div><dt>Radar vs normal for the month</dt><dd>{m.anomaly_db.toFixed(1)} dB (normal {m.normal_db?.toFixed(1)} dB, {m.normal_years} years)</dd></div>}
      {m.rain_30d_mm != null && <div><dt>Rain in the 30 days before</dt><dd>{Math.round(m.rain_30d_mm)} mm (NASA IMERG)</dd></div>}
      {r.place && <div><dt>Nearest village</dt><dd>{r.place}</dd></div>}
      {r.zone && <div className="ws-facts-wide"><dt>Reading</dt><dd>{r.zone}</dd></div>}
    </dl>
  );
}

function CitedFacts({ c }: { c: CitedCase }) {
  return (
    <dl className="ws-facts">
      <div><dt>Date</dt><dd>{fmtDate(c.date)}</dd></div>
      <div><dt>Type</dt><dd>{c.type} · {c.severity}</dd></div>
      {c.deaths != null && <div><dt>Deaths reported</dt><dd>{fmtInt(c.deaths)}</dd></div>}
      {c.affected != null && <div><dt>People affected (whole event)</dt><dd>{fmtInt(c.affected)}</dd></div>}
      {c.houses != null && <div><dt>Houses destroyed</dt><dd>{fmtInt(c.houses)}</dd></div>}
      {c.farmlandHa != null && <div><dt>Farmland reported</dt><dd>{fmtInt(c.farmlandHa)} ha</dd></div>}
      <div className="ws-facts-wide"><dt>LGAs named</dt><dd>{c.lgas.length ? c.lgas.join(', ') : 'Statewide (no LGA breakdown published)'}</dd></div>
      {c.source && <div className="ws-facts-wide"><dt>Source</dt><dd>{c.url
        ? <a href={c.url} target="_blank" rel="noopener noreferrer">{c.source}</a> : c.source}</dd></div>}
      {c.note && <div className="ws-facts-wide"><dt>Note</dt><dd>{c.note}</dd></div>}
    </dl>
  );
}

function CaseDetail({ tenant, subject, trail, radar, cited }: {
  tenant: string; subject: Subject; trail: WorkspaceEntry[]; radar?: RadarCase; cited?: CitedCase;
}) {
  const add = useAddEntry();
  const [note, setNote] = useState('');
  const base = { tenant_id: tenant, subject_type: subject.type, subject_key: subject.key, subject_label: subject.label };
  const reviewable = subject.type === 'radar_signal' || subject.type === 'lga';
  const status = caseStatus(trail) ?? 'open';
  return (
    <div className="ws-case">
      <div className="ws-case-head">
        <h3>{subject.label}</h3>
        <Chip trail={trail} />
      </div>
      {radar && <RadarFacts r={radar} />}
      {cited && <CitedFacts c={cited} />}
      {reviewable && (
        <div className="ws-row">
          <span className="ws-row-label">Field check found</span>
          {(Object.keys(OUTCOME_LABEL) as Outcome[]).map((o) => (
            <button key={o} type="button" className={`ws-btn ws-btn--${o}`} disabled={add.isPending}
              onClick={() => add.mutate({ ...base, kind: 'review', outcome: o })}>{OUTCOME_LABEL[o]}</button>
          ))}
        </div>
      )}
      <div className="ws-row">
        <span className="ws-row-label">Case status</span>
        {(['open', 'investigating', 'closed'] as const).map((s) => (
          <button key={s} type="button" aria-pressed={status === s && trail.length > 0}
            className={`ws-btn${status === s && trail.length ? ' is-on' : ''}`} disabled={add.isPending}
            onClick={() => add.mutate({ ...base, kind: 'status', status: s })}>{STATUS_LABEL[s]}</button>
        ))}
      </div>
      <form className="ws-note-form" onSubmit={(e) => {
        e.preventDefault();
        if (!note.trim()) return;
        add.mutate({ ...base, kind: 'note', body: note }, { onSuccess: () => setNote('') });
      }}>
        <label htmlFor="ws-note">Add a note</label>
        <textarea id="ws-note" rows={3} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder="What you found, who you spoke to, what happens next." />
        <button type="submit" className="ws-btn ws-btn--primary" disabled={add.isPending || !note.trim()}>
          {add.isPending ? 'Saving…' : 'Save note'}
        </button>
      </form>
      {add.error && <div className="fp-alert-error">{add.error.message}</div>}
      <ol className="ws-trail" aria-label="Case history">
        {trail.map((e) => (
          <li key={e.id}>
            <span className="ws-trail-when">{fmtDate(e.created_at)} · {e.author}{e.by_operator ? ' (Bizra)' : ''}</span>
            <span className="ws-trail-what">
              {e.kind === 'review' && e.outcome && <>Field check: <b>{OUTCOME_LABEL[e.outcome]}</b></>}
              {e.kind === 'status' && e.status && <>Status: <b>{STATUS_LABEL[e.status] ?? e.status}</b></>}
              {e.body && <span className="ws-trail-body">{e.body}</span>}
            </span>
          </li>
        ))}
        {!trail.length && <li className="ws-trail-empty">Nothing filed on this yet. Your first note, status or field check starts the case.</li>}
      </ol>
    </div>
  );
}

export default function WorkspaceCases({ states, stateId, entries, onState, operatorView }: {
  states: PortfolioState[]; stateId: string; entries: WorkspaceEntry[];
  onState: (t: string) => void; operatorView: boolean;
}) {
  const eventsQ = useShockEvents({ tenantId: stateId, limit: 100 });
  const risk = useRiskProfile(stateId);
  const events = useMemo(() => eventsQ.data?.events ?? [], [eventsQ.data]);
  const radar = useMemo(() => radarCases(events), [events]);
  const cited = useMemo(() => citedCases(events), [events]);
  const known = useMemo(() => new Set([
    ...radar.map((r) => `radar_signal:${r.key}`), ...cited.map((c) => `cited_event:${c.key}`),
  ]), [radar, cited]);
  const mine = useMemo(() => filedOnly(entries, stateId, known), [entries, stateId, known]);
  const [sel, setSel] = useState<Subject | null>(null);
  const [newLga, setNewLga] = useState('');
  const label = STATE_LABEL[stateId] ?? stateId;

  const subjects: Subject[] = [
    ...radar.map((r) => ({ type: 'radar_signal' as const, key: r.key,
      label: `${r.lga} — ${r.type === 'flood' ? 'radar flood flag' : 'vegetation stress'}, ${fmtDate(r.day)}` })),
    ...cited.map((c) => ({ type: 'cited_event' as const, key: c.key, label: `${c.title} (${fmtDate(c.date)})` })),
    ...mine,
  ];
  const current = (sel && subjects.find((s) => s.type === sel.type && s.key === sel.key)) || sel || subjects[0] || null;
  const trailOf = (s: Subject) => entriesFor(entries, s.type, s.key).filter((e) => e.tenant_id === stateId);
  const group = (title: string, list: Subject[], empty: string) => (
    <div className="ws-group">
      <div className="ws-group-title">{title} <span>{list.length}</span></div>
      {list.map((s) => (
        <button key={`${s.type}:${s.key}`} type="button"
          className={`ws-item${current && current.type === s.type && current.key === s.key ? ' is-on' : ''}`}
          onClick={() => setSel(s)}>
          <span>{s.label}</span><Chip trail={trailOf(s)} />
        </button>
      ))}
      {!list.length && <div className="ws-item-empty">{empty}</div>}
    </div>
  );
  const lgaNames = (risk.data?.lgas ?? []).map((l) => l.lga).sort();

  return (
    <div className="ws-cases">
      <StatePicker states={states.map((s) => s.tenant_id)} value={stateId} onPick={(t) => { setSel(null); onState(t); }} />
      {operatorView && <p className="ws-note">Operator view: case logs from every insurer are shown; what you file here goes into Bizra’s own log.</p>}
      <div className="ws-cases-grid">
        <div className="ws-list">
          {eventsQ.isLoading && <div className="ws-item-empty">Reading {label}…</div>}
          {group('Radar flags to check', subjects.filter((s) => s.type === 'radar_signal'),
            `No satellite flags in ${label} right now.`)}
          {group('Cited disasters', subjects.filter((s) => s.type === 'cited_event'),
            `No cited disaster records for ${label}.`)}
          {group('Your area cases', mine, 'Open a case on any area below.')}
          <form className="ws-newcase" onSubmit={(e) => {
            e.preventDefault();
            if (!newLga) return;
            setSel({ type: 'lga', key: newLga, label: `${newLga} — area case` });
            setNewLga('');
          }}>
            <label htmlFor="ws-newlga">Open a case on an area</label>
            <div className="ws-row">
              <select id="ws-newlga" value={newLga} onChange={(e) => setNewLga(e.target.value)}>
                <option value="">Choose an LGA…</option>
                {lgaNames.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <button type="submit" className="ws-btn" disabled={!newLga}>Open</button>
            </div>
          </form>
        </div>
        <div className="ws-detail">
          {current
            ? <CaseDetail key={`${current.type}:${current.key}`} tenant={stateId} subject={current}
                trail={trailOf(current)}
                radar={radar.find((r) => current.type === 'radar_signal' && r.key === current.key)}
                cited={cited.find((c) => current.type === 'cited_event' && c.key === current.key)} />
            : <div className="ws-empty">Choose a flag or a recorded disaster to start a case.</div>}
        </div>
      </div>
    </div>
  );
}
