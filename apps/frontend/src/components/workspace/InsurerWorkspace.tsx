'use client';

import { useMemo, useState } from 'react';

import ClaimsVerificationPanel from '@/components/cropguard/ClaimsVerificationPanel';
import RiskProfilePanel from '@/components/cropguard/RiskProfilePanel';
import ForecastRoom from '@/components/shockguard/ForecastRoom';
import { useAuth } from '@/context/AuthContext';
import { useTenant } from '@/context/TenantContext';
import { usePortfolio, useWorkspaceEntries } from '@/hooks/useWorkspace';
import WorkspaceCases from './WorkspaceCases';
import WorkspaceHistory from './WorkspaceHistory';
import WorkspaceRequests from './WorkspaceRequests';
import StatePicker from './StatePicker';
import WorkspaceToday from './WorkspaceToday';
import { STATE_LABEL, monogram, openRequestCount, seasonWord, type WsView } from './workspaceModel';

const VIEWS: { id: WsView; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'cases', label: 'Investigations' },
  { id: 'claims', label: 'Claims desk' },
  { id: 'history', label: 'Disaster history' },
  { id: 'stats', label: 'Statistics & risk map' },
  { id: 'forecast', label: 'Forecast & warnings' },
  { id: 'requests', label: 'Requests & reports' },
];
const VIEW_KEY = 'eb.ws.view';

function readView(): WsView {
  if (typeof window === 'undefined') return 'today';
  const v = window.localStorage.getItem(VIEW_KEY);
  return VIEWS.some((x) => x.id === v) ? (v as WsView) : 'today';
}

/**
 * The insurer's own landing page (first: NAIC). Everything an underwriting or
 * claims officer works from, in one place: today's picture across their
 * portfolio, the cases they are investigating, claims checks, the disaster
 * record, the statistics behind the risk bands, the forecast, and the signed
 * reports they have asked Bizra for. It adds a case log of their own; every
 * figure it shows is one the platform already measures.
 */
export default function InsurerWorkspace() {
  const { user } = useAuth();
  const { pilotTenants, activeTenantId, setActiveTenant } = useTenant();
  const portfolio = usePortfolio();
  const entriesQ = useWorkspaceEntries();
  const [view, setView] = useState<WsView>(readView);

  const data = portfolio.data;
  const entries = useMemo(() => entriesQ.data ?? [], [entriesQ.data]);
  const states = useMemo(() => data?.states ?? [], [data]);
  const ids = states.map((s) => s.tenant_id);
  // The workspace follows the dashboard's state selector, kept inside the portfolio.
  const stateId = ids.includes(activeTenantId) ? activeTenantId : (ids[0] ?? activeTenantId);
  const tenant = pilotTenants.find((t) => t.id === stateId);
  const lgaTotal = states.reduce((n, s) => n + (s.risk?.lgas ?? 0), 0);
  const openCases = states.reduce((n, s) => n + s.open_cases, 0);
  const radar = states.reduce((n, s) => n + s.radar_flood, 0);
  const requests = openRequestCount(entries);

  const go = (v: WsView, t?: string) => {
    if (t && t !== activeTenantId) setActiveTenant(t);
    setView(v);
    if (typeof window !== 'undefined') window.localStorage.setItem(VIEW_KEY, v);
  };
  const badge: Partial<Record<WsView, number>> = { cases: openCases + radar, requests };
  const today = new Date();

  return (
    <section className="ws" aria-label="Insurer workspace">
      <header className="ws-brand">
        <div className="ws-mark" aria-hidden="true">{monogram(data?.org_name ?? '')}</div>
        <div className="ws-brand-main">
          <div className="ws-eyebrow">Underwriting &amp; claims workspace</div>
          <h1 className="ws-org">{data?.org_name ?? 'Insurer workspace'}</h1>
          <div className="ws-portfolio">
            Portfolio: {states.map((s) => STATE_LABEL[s.tenant_id] ?? s.name).join(' · ') || '…'}
            {lgaTotal > 0 && <> — {lgaTotal} local government areas</>}
          </div>
        </div>
        <div className="ws-brand-meta">
          <div>Signed in: <b>{user?.full_name ?? user?.email ?? 'Officer'}</b>
            {data?.operator_view && <> · operator view</>}</div>
          <div>{today.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · {seasonWord(today)}</div>
          <div className="ws-brand-by">Workspace by EconomicBridge · Bizra Farms</div>
        </div>
      </header>

      <div className="ws-views" role="tablist" aria-label="Workspace views">
        {VIEWS.map((v) => (
          <button key={v.id} type="button" role="tab" aria-selected={view === v.id}
            className={`ws-view${view === v.id ? ' is-on' : ''}`} onClick={() => go(v.id)}>
            {v.label}
            {(badge[v.id] ?? 0) > 0 && <span className="ws-count">{badge[v.id]}</span>}
          </button>
        ))}
      </div>

      {portfolio.isLoading && <div className="ws-empty">Reading your portfolio…</div>}
      {portfolio.error && <div className="fp-alert-error">{portfolio.error.message}</div>}

      {data && view === 'today' && (
        <WorkspaceToday portfolio={data} entries={entries} onGo={go} />
      )}
      {data && view === 'cases' && (
        <WorkspaceCases states={states} stateId={stateId} entries={entries}
          onState={(t) => setActiveTenant(t)} operatorView={data.operator_view} />
      )}
      {view === 'claims' && <ClaimsVerificationPanel />}
      {data && view === 'history' && (
        <WorkspaceHistory states={states} entries={entries} onOpenCase={(t) => go('cases', t)} />
      )}
      {(view === 'stats' || view === 'forecast') && tenant && (
        <>
          <StatePicker states={states.map((s) => s.tenant_id)} value={stateId} onPick={setActiveTenant} />
          {view === 'stats'
            ? <RiskProfilePanel tenant={tenant} stateLabel={STATE_LABEL[stateId] ?? tenant.name} />
            : <ForecastRoom tenant={tenant} stateLabel={STATE_LABEL[stateId] ?? tenant.name} />}
        </>
      )}
      {data && view === 'requests' && (
        <WorkspaceRequests states={states} stateId={stateId} entries={entries}
          operatorView={data.operator_view} />
      )}
    </section>
  );
}
