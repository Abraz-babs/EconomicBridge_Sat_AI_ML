'use client';

import { useMemo, useState } from 'react';

import {
  STATUS_LABEL, useAddEntry, type PortfolioState, type WorkspaceEntry,
} from '@/hooks/useWorkspace';
import { STATE_LABEL, fmtDate } from './workspaceModel';

const KINDS = [
  'Pre-season risk profile (every LGA, letterhead PDF)',
  'Claims verification report (a batch of claims)',
  'Disaster event report (one event, LGA by LGA)',
  'Storm season summary',
  'Something else',
];

interface Req {
  key: string;
  tenant: string;
  label: string;
  org: string;
  orgSlug: string | null;
  status: string;
  trail: WorkspaceEntry[];
}

function requests(entries: WorkspaceEntry[]): Req[] {
  const by = new Map<string, Req>();
  for (const e of [...entries].reverse()) {          // oldest first; newest status wins
    if (e.subject_type !== 'report_request') continue;
    const r = by.get(e.subject_key) ?? {
      key: e.subject_key, tenant: e.tenant_id, label: e.subject_label ?? 'Report request',
      org: e.org_name, orgSlug: e.org_slug, status: 'requested', trail: [],
    };
    if (e.status) r.status = e.status;
    r.trail.unshift(e);
    by.set(e.subject_key, r);
  }
  return [...by.values()].sort((a, b) =>
    (b.trail[0]?.created_at ?? '').localeCompare(a.trail[0]?.created_at ?? ''));
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID() : `req-${Date.now()}`;
}

export default function WorkspaceRequests({ states, stateId, entries, operatorView }: {
  states: PortfolioState[]; stateId: string; entries: WorkspaceEntry[]; operatorView: boolean;
}) {
  const add = useAddEntry();
  const [tenant, setTenant] = useState(stateId);
  const [kind, setKind] = useState(KINDS[0]);
  const [detail, setDetail] = useState('');
  const [sent, setSent] = useState(false);
  const list = useMemo(() => requests(entries), [entries]);

  return (
    <div className="ws-split ws-split--wide">
      <div className="panel">
        <div className="panel-header"><span className="panel-title">Request a signed report</span></div>
        {operatorView ? (
          <p className="ws-note ws-pad">Insurers file requests here. As the operator, you move them along on the right.</p>
        ) : (
          <form className="ws-form" onSubmit={(e) => {
            e.preventDefault();
            if (!detail.trim()) return;
            add.mutate({
              tenant_id: tenant, subject_type: 'report_request', subject_key: newKey(),
              subject_label: `${kind.split(' (')[0]} — ${STATE_LABEL[tenant] ?? tenant}`,
              kind: 'request', body: detail,
            }, { onSuccess: () => { setDetail(''); setSent(true); } });
          }}>
            <label htmlFor="ws-req-state">State</label>
            <select id="ws-req-state" value={tenant} onChange={(e) => setTenant(e.target.value)}>
              {states.map((s) => <option key={s.tenant_id} value={s.tenant_id}>{STATE_LABEL[s.tenant_id] ?? s.name}</option>)}
            </select>
            <label htmlFor="ws-req-kind">Report</label>
            <select id="ws-req-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              {KINDS.map((k) => <option key={k}>{k}</option>)}
            </select>
            <label htmlFor="ws-req-detail">What should it cover?</label>
            <textarea id="ws-req-detail" rows={4} maxLength={4000} value={detail}
              onChange={(e) => { setDetail(e.target.value); setSent(false); }}
              placeholder="The LGAs, the season or dates, the claims batch, and when you need it." />
            <button type="submit" className="ws-btn ws-btn--primary" disabled={add.isPending || !detail.trim()}>
              {add.isPending ? 'Sending…' : 'Send request to Bizra'}
            </button>
            {sent && <div className="ws-ok">Request sent. Bizra will confirm the scope and the fee before work starts.</div>}
            {add.error && <div className="fp-alert-error">{add.error.message}</div>}
            <p className="ws-note">Reports are prepared and signed by Bizra Farms and delivered to you directly. The workspace shows the data; it does not export it.</p>
          </form>
        )}
      </div>

      <div className="panel">
        <div className="panel-header">
          <span className="panel-title">{operatorView ? 'Requests from insurers' : 'Your requests'}</span>
          <span className="panel-meta">{list.length}</span>
        </div>
        <ul className="ws-reqs">
          {list.map((r) => (
            <li key={r.key}>
              <div className="ws-req-head">
                <b>{r.label}</b>
                <span className={`ws-chip ws-chip--${r.status}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
              </div>
              <div className="ws-req-meta">
                {operatorView && <>{r.org} · </>}{fmtDate(r.trail[r.trail.length - 1]?.created_at)}
              </div>
              {r.trail.filter((e) => e.body).map((e) => (
                <p key={e.id} className="ws-req-body">{e.body}<span> — {e.author}{e.by_operator ? ' (Bizra)' : ''}, {fmtDate(e.created_at)}</span></p>
              ))}
              {operatorView && r.orgSlug && (
                <div className="ws-row">
                  {(['in_progress', 'delivered', 'declined'] as const).map((s) => (
                    <button key={s} type="button" className="ws-btn" disabled={add.isPending || r.status === s}
                      onClick={() => add.mutate({
                        tenant_id: r.tenant, subject_type: 'report_request', subject_key: r.key,
                        subject_label: r.label, kind: 'status', status: s, org_slug: r.orgSlug,
                      })}>{STATUS_LABEL[s]}</button>
                  ))}
                </div>
              )}
            </li>
          ))}
          {!list.length && <li className="ws-item-empty">No report requests yet.</li>}
        </ul>
      </div>
    </div>
  );
}
