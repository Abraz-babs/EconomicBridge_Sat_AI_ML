'use client';

/**
 * The column beside the portfolio map. Across the portfolio it shows the
 * headline and the eight areas: hover one to light it on the map, open it to
 * fly in. Inside an area it ranks the LGAs by the band the map is coloured by;
 * each one opens its card on the map.
 */

import type { BandName, MapLga, MapPoint, PortfolioState } from '@/hooks/useWorkspace';
import {
  BAND_WORD, KIND_LABEL, bandColour, bandOf, hex, lgaKey, rankLgas, rowFigure, stateTally,
  type BandKind, type StateTally,
} from './portfolioMapModel';
import { STATE_LABEL, fmtDate, fmtInt } from './workspaceModel';

const RANK_LABEL: Record<BandKind, string> = {
  flood: 'LGAs by flood exposure',
  drought: 'LGAs by seasons of low rain',
  rains: 'LGAs by seasons of failed rains',
};
const BANDS: BandName[] = ['high', 'moderate', 'low'];

function Bar({ t, kind }: { t: StateTally; kind: BandKind }) {
  const total = t.lgas || 1;
  return (
    <span className="wsm-bar" aria-hidden="true">
      {BANDS.map((b) => (
        <i key={b} style={{ width: `${(100 * t.bands[b]) / total}%`, background: hex(bandColour(kind, b, 'dark')) }} />
      ))}
    </span>
  );
}

function areaFigure(t: StateTally, s: PortfolioState, kind: BandKind): string {
  if (kind === 'flood') return `${fmtInt(t.lgas ? t.rp10Ha : s.risk?.rp10_cropland_ha)} ha`;
  return `${t.bands.high} high`;
}

export interface RailProps {
  states: PortfolioState[];
  lgas: MapLga[];
  records: Map<string, MapPoint[]>;
  radarCount: number;
  stormsSince: string | null;
  kind: BandKind;
  focus: string | null;
  sel: string | null;
  loading: boolean;
  onFocus: (tenant: string | null) => void;
  onHoverState: (tenant: string | null) => void;
  onHoverLga: (key: string | null) => void;
  onSelect: (key: string) => void;
}

function Portfolio(p: RailProps) {
  const tallies = p.states.map((s) => ({ s, t: stateTally(p.lgas, p.kind, p.records, s.tenant_id) }));
  const rp10 = p.states.reduce((n, s) => n + (s.risk?.rp10_cropland_ha ?? 0), 0);
  const lgas = p.states.reduce((n, s) => n + (s.risk?.lgas ?? 0), 0);
  const high = tallies.reduce((n, x) => n + x.t.bands.high, 0);
  const storms = p.states.reduce((n, s) => n + s.storms, 0);
  const records = p.states.reduce((n, s) => n + s.cited_events, 0);
  return (
    <>
      <div className="wsm-rail-head">
        <div className="wsm-eyebrow">Your portfolio</div>
        <div className="wsm-big">{fmtInt(rp10)} ha</div>
        <div className="wsm-sub">of farmland lies in the 1-in-10-year river flood zone</div>
      </div>
      <dl className="wsm-stats">
        <div><dt>Areas · LGAs</dt><dd>{p.states.length} · {lgas}</dd></div>
        <div><dt>High {KIND_LABEL[p.kind].toLowerCase()}</dt><dd>{p.lgas.length ? `${high} LGAs` : '…'}</dd></div>
        <div><dt>Storms{p.stormsSince ? ` since ${fmtDate(p.stormsSince)}` : ''}</dt><dd>{fmtInt(storms)}</dd></div>
        <div><dt>Cited disaster records</dt><dd>{records}</dd></div>
        <div><dt>Radar flood flags now</dt><dd>{p.radarCount}</dd></div>
      </dl>
      <div className="wsm-eyebrow wsm-eyebrow--list">Areas · open one to fly in</div>
      <ul className="wsm-list" onMouseLeave={() => p.onHoverState(null)}>
        {tallies.map(({ s, t }) => (
          <li key={s.tenant_id}>
            <button type="button" className="wsm-area"
              onMouseEnter={() => p.onHoverState(s.tenant_id)} onFocus={() => p.onHoverState(s.tenant_id)}
              onBlur={() => p.onHoverState(null)} onClick={() => p.onFocus(s.tenant_id)}>
              <span className="wsm-area-top">
                <span className="wsm-area-name">{STATE_LABEL[s.tenant_id] ?? s.name}</span>
                <span className="wsm-area-fig">{areaFigure(t, s, p.kind)}</span>
              </span>
              {t.lgas > 0 && <Bar t={t} kind={p.kind} />}
              <span className="wsm-area-meta">
                {s.risk?.lgas ?? t.lgas} LGAs · {fmtInt(s.storms)} storms · {s.cited_events} record{s.cited_events === 1 ? '' : 's'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Area(p: RailProps & { focus: string }) {
  const t = stateTally(p.lgas, p.kind, p.records, p.focus);
  const s = p.states.find((x) => x.tenant_id === p.focus);
  const ranked = rankLgas(p.lgas.filter((l) => l.tenant_id === p.focus), p.kind);
  const name = STATE_LABEL[p.focus] ?? s?.name ?? p.focus;
  return (
    <>
      <button type="button" className="wsm-back" onClick={() => p.onFocus(null)}>
        <span aria-hidden="true">‹</span> Whole portfolio
      </button>
      <div className="wsm-rail-head">
        <div className="wsm-eyebrow">{name}</div>
        <div className="wsm-big">{p.kind === 'flood' ? `${fmtInt(t.rp10Ha)} ha` : `${t.bands.high} of ${t.lgas}`}</div>
        <div className="wsm-sub">
          {p.kind === 'flood' ? 'of farmland in the 1-in-10-year river flood zone'
            : `LGAs in the high ${KIND_LABEL[p.kind].toLowerCase()}`}
        </div>
      </div>
      <div className="wsm-bandline">
        <Bar t={t} kind={p.kind} />
        <span>{KIND_LABEL[p.kind]}: {t.bands.high} high · {t.bands.moderate} moderate · {t.bands.low} low</span>
      </div>
      <dl className="wsm-stats">
        <div><dt>Storms{p.stormsSince ? ` since ${fmtDate(p.stormsSince)}` : ''}</dt><dd>{fmtInt(t.storms)} · {t.stormsHigh} high</dd></div>
        <div><dt>Cited disaster records</dt><dd>{t.records}</dd></div>
      </dl>
      <div className="wsm-eyebrow wsm-eyebrow--list">{RANK_LABEL[p.kind]}</div>
      <ul className="wsm-list" onMouseLeave={() => p.onHoverLga(null)}>
        {ranked.map((l) => {
          const key = lgaKey(l.tenant_id, l.lga);
          const band = bandOf(l, p.kind);
          return (
            <li key={key}>
              <button type="button" className={`wsm-lga${p.sel === key ? ' is-on' : ''}`}
                onMouseEnter={() => p.onHoverLga(key)} onFocus={() => p.onHoverLga(key)}
                onBlur={() => p.onHoverLga(null)} onClick={() => p.onSelect(key)}>
                <i className="wsm-dot" style={{ background: hex(bandColour(p.kind, band, 'dark')) }} aria-hidden="true" />
                <span className="wsm-lga-name">{l.lga}</span>
                <span className="wsm-lga-band">{BAND_WORD[band]}</span>
                <span className="wsm-lga-fig">{rowFigure(l, p.kind)}</span>
                <span className="wsm-lga-storms" title="Storms measured">{l.storms ? <><i aria-hidden="true" />{l.storms}</> : ''}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {!ranked.length && <div className="wsm-empty">{p.loading ? 'Reading the LGAs…' : 'No risk round for this state yet.'}</div>}
    </>
  );
}

export default function PortfolioRail(p: RailProps) {
  return (
    <aside className="wsm-rail" aria-label={p.focus ? `${STATE_LABEL[p.focus] ?? p.focus}: LGAs` : 'Your portfolio'}>
      {p.focus ? <Area {...p} focus={p.focus} /> : <Portfolio {...p} />}
    </aside>
  );
}
