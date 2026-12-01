'use client';

import type { Portfolio, PortfolioState, WorkspaceEntry } from '@/hooks/useWorkspace';
import PortfolioMap from './PortfolioMap';
import { STATE_LABEL, fmtDate, fmtInt, openRequestCount, todaySentence, type WsView } from './workspaceModel';

interface QueueItem {
  mark: string;
  title: string;
  text: string;
  action: string;
  view: WsView;
  tenant?: string;
}

function queue(p: Portfolio, entries: WorkspaceEntry[]): QueueItem[] {
  const s = p.states;
  const sum = (f: (x: PortfolioState) => number) => s.reduce((n, x) => n + f(x), 0);
  const radar = sum((x) => x.radar_flood);
  const warn = sum((x) => x.forecast_warn_lgas);
  const week = sum((x) => x.storms_7d);
  const cases = sum((x) => x.open_cases);
  const requests = openRequestCount(entries);
  const top = (f: (x: PortfolioState) => number) => [...s].sort((a, b) => f(b) - f(a))[0];
  const through = s.find((x) => x.risk)?.risk?.through_season;
  const out: QueueItem[] = [];
  if (radar > 0) {
    const t = top((x) => x.radar_flood);
    out.push({ mark: 'R', title: `Review ${radar} radar flood flag${radar === 1 ? '' : 's'}`,
      text: 'Sentinel-1 readings well below their LGA’s normal for the month, after real rain. Mark each one after a field check: water seen, no water, or can’t tell. Your answers become the record the flood check is measured against.',
      action: 'Start review', view: 'cases', tenant: t?.tenant_id });
  }
  if (warn > 0) {
    out.push({ mark: 'F', title: `${warn} LGA${warn === 1 ? '' : 's'} could see heavy rain`,
      text: `ECMWF gives at least a ${p.forecast_warn_chance_pct}% chance of 25 mm or more in a day. See where, and when.`,
      action: 'Open forecast', view: 'forecast', tenant: top((x) => x.forecast_warn_lgas)?.tenant_id });
  }
  if (week > 0) {
    out.push({ mark: 'S', title: `${week} storm${week === 1 ? '' : 's'} measured this week`,
      text: 'Measured from half-hourly NASA rainfall. Compare them with any claims coming in.',
      action: 'See storms', view: 'history' });
  }
  if (cases > 0) {
    out.push({ mark: 'I', title: `${cases} case${cases === 1 ? '' : 's'} open`,
      text: 'Investigations you or your colleagues have started and not yet closed.',
      action: 'Open cases', view: 'cases' });
  }
  out.push({ mark: 'C', title: 'Claims desk',
    text: 'Check a batch of claims against what the satellites recorded on each plot.',
    action: 'Check claims', view: 'claims' });
  if (through) {
    out.push({ mark: 'P', title: 'Pre-season review',
      text: `The risk bands use rainfall since 1991, through the ${through} season. Start with the LGAs in the high flood band.`,
      action: 'Open statistics', view: 'stats', tenant: top((x) => x.risk?.bands_flood.high ?? 0)?.tenant_id });
  }
  if (requests > 0) {
    out.push({ mark: 'Q', title: `${requests} report request${requests === 1 ? '' : 's'} with Bizra`,
      text: 'Signed reports you asked for that have not been delivered yet.',
      action: 'See requests', view: 'requests' });
  }
  return out;
}

function BandBar({ bands }: { bands: Record<string, number> }) {
  const total = (bands.high ?? 0) + (bands.moderate ?? 0) + (bands.low ?? 0) + (bands.none ?? 0);
  if (!total) return null;
  const w = (k: string) => `${(100 * (bands[k] ?? 0)) / total}%`;
  return (
    <div className="ws-bandbar" aria-hidden="true">
      <i className="b-high" style={{ width: w('high') }} />
      <i className="b-mod" style={{ width: w('moderate') }} />
      <i className="b-low" style={{ width: w('low') }} />
    </div>
  );
}

function StateCard({ s, onGo }: { s: PortfolioState; onGo: (v: WsView, t?: string) => void }) {
  const b = s.risk?.bands_flood ?? {};
  return (
    <article className="ws-card">
      <div className="ws-card-head">
        <span>{STATE_LABEL[s.tenant_id] ?? s.name}</span>
        <span>{s.risk ? `${s.risk.lgas} LGAs` : ''}</span>
      </div>
      {s.risk ? (
        <>
          <BandBar bands={b} />
          <div className="ws-card-sub">Flood band: {b.high ?? 0} high · {b.moderate ?? 0} moderate · {b.low ?? 0} low</div>
          <div className="ws-card-big">{fmtInt(s.risk.rp10_cropland_ha)}</div>
          <div className="ws-card-sub">ha of cropland in the 1-in-10-year flood zone</div>
        </>
      ) : <div className="ws-card-sub">No risk round for this state yet.</div>}
      <div className="ws-card-big ws-card-big--sm">{fmtInt(s.storms)}</div>
      <div className="ws-card-sub">
        storms measured{s.storms_since ? ` since ${fmtDate(s.storms_since)}` : ''} · {s.storms_high} high
      </div>
      <ul className="ws-card-flags">
        <li>{s.radar_flood} radar flood flag{s.radar_flood === 1 ? '' : 's'} · {s.radar_drought} vegetation-stress flag{s.radar_drought === 1 ? '' : 's'}</li>
        <li>{s.cited_events} cited disaster record{s.cited_events === 1 ? '' : 's'} · {s.open_cases} open case{s.open_cases === 1 ? '' : 's'}</li>
      </ul>
      <div className="ws-card-actions">
        <button type="button" className="ws-btn" onClick={() => onGo('cases', s.tenant_id)}>Cases</button>
        <button type="button" className="ws-btn" onClick={() => onGo('stats', s.tenant_id)}>Risk map</button>
      </div>
    </article>
  );
}

export default function WorkspaceToday({ portfolio, entries, onGo }: {
  portfolio: Portfolio; entries: WorkspaceEntry[]; onGo: (v: WsView, t?: string) => void;
}) {
  const s = portfolio.states;
  const sum = (f: (x: PortfolioState) => number) => s.reduce((n, x) => n + f(x), 0);
  const items = queue(portfolio, entries);
  const glance: [string, string][] = [
    ['Cropland mapped (ESA WorldCover)', `${fmtInt(sum((x) => x.risk?.cropland_ha ?? 0))} ha`],
    ['In the 1-in-10-year flood zone', `${fmtInt(sum((x) => x.risk?.rp10_cropland_ha ?? 0))} ha`],
    ['LGAs in the high flood band', `${sum((x) => x.risk?.bands_flood.high ?? 0)} of ${sum((x) => x.risk?.lgas ?? 0)}`],
    ['People living in these LGAs (HRSL)', fmtInt(sum((x) => x.risk?.people ?? 0))],
    ['Cited disaster records', String(sum((x) => x.cited_events))],
    ['Storms measured', fmtInt(sum((x) => x.storms))],
  ];
  return (
    <div className="ws-today">
      <PortfolioMap states={s} entries={entries} onGo={onGo} />
      <div className="ws-lede">
        <h2>Today across your portfolio</h2>
        <p>{todaySentence(s, portfolio.forecast_warn_chance_pct)}</p>
      </div>
      <div className="ws-cards">
        {s.map((x) => <StateCard key={x.tenant_id} s={x} onGo={onGo} />)}
      </div>
      <div className="ws-split">
        <div className="panel">
          <div className="panel-header"><span className="panel-title">Your work queue</span></div>
          <ul className="ws-queue">
            {items.map((q) => (
              <li key={q.title}>
                <span className="ws-queue-mark" aria-hidden="true">{q.mark}</span>
                <div className="ws-queue-text"><b>{q.title}</b><span>{q.text}</span></div>
                <button type="button" className="ws-btn" onClick={() => onGo(q.view, q.tenant)}>{q.action}</button>
              </li>
            ))}
          </ul>
        </div>
        <div className="panel">
          <div className="panel-header"><span className="panel-title">Portfolio at a glance</span></div>
          <dl className="ws-glance">
            {glance.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
          </dl>
          <p className="ws-note">
            Bands come from the pre-season risk profile: CHIRPS rainfall since 1991, GloFAS flood
            zones and ESA WorldCover farmland. Storms are measured from NASA IMERG; radar flags
            from Copernicus Sentinel-1. Figures are measurements, not forecasts of loss.
          </p>
        </div>
      </div>
    </div>
  );
}
