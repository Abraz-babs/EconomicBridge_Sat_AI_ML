'use client';

/**
 * The map the workspace's Today view opens on (operator's request, 2026-12-01).
 * It shows the insurer's whole portfolio at once: every LGA coloured by its
 * flood, drought or failed-rains band, with the measured record on top of it:
 * - storms since September;
 * - cited disaster records;
 * - radar flags;
 * - open cases;
 * - the next 15 days' chance of heavy rain.
 * Everything outside the portfolio sits under a veil, so the eight areas read
 * as one territory. A click opens a card with the LGA's figures. The rail
 * beside the map flies into an area and ranks its LGAs. Every figure is one the
 * platform already measures (GET /workspace/map).
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import EBMap from '@/components/map/EBMap';
import MapToolbar from '@/components/map/MapToolbar';
import { BASEMAP_STYLE, type Basemap } from '@/components/map/basemaps';
import { TENANTS, type Tenant } from '@/data/tenants';
import { usePortfolioLgaOutlines, useStateOutlines, type LgaFeature } from '@/hooks/useLgaBoundaries';
import { usePortfolioMap, type PortfolioState, type WorkspaceEntry } from '@/hooks/useWorkspace';
import PortfolioLgaCard from './PortfolioLgaCard';
import PortfolioRail from './PortfolioRail';
import {
  buildLayers, type CitedPt, type LabelPt, type LayerId, type MapHit, type RadarPt, type StormPt,
} from './portfolioLayers';
import {
  BAND_KINDS, BAND_WORD, KIND_CHIP, KIND_LABEL, MARK, OUTLOOK_WARN_PCT, bandColour, bandOf, citedByLga, hex,
  lgaKey, openCaseLgas, rowFigure, type BandKind,
} from './portfolioMapModel';
import { STATE_LABEL, fmtDate, type WsView } from './workspaceModel';

const LAYER_CHIPS: { id: LayerId; label: string; dot: string }[] = [
  { id: 'storms', label: 'Storms', dot: hex(MARK.storm) },
  { id: 'cited', label: 'Disasters', dot: hex(MARK.cited) },
  { id: 'radar', label: 'Radar', dot: hex(MARK.radar) },
  { id: 'cases', label: 'Open cases', dot: hex(MARK.openCase) },
  { id: 'outlook', label: 'Rain chance', dot: hex(MARK.outlook) },
];
const MAP_HEIGHT = 'clamp(540px, 40vw, 760px)';
const PORTFOLIO_ID = 'ws-portfolio';

type Box = [number, number, number, number];

function areaTenant(id: string, name: string, bbox: Box): Tenant {
  return {
    id, name, type: 'ng_state', country: 'nigeria', capital: '', active: true, priority: 0,
    deployment_phase: 1, bbox, centroid: [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2],
  };
}

function union(boxes: Box[]): Box {
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
}

/** The middle of an outline's box: where an LGA without a measured centre is marked. */
function boxCentre(f: LgaFeature): [number, number] {
  let w = 180, s = 90, e = -180, n = -90;
  const walk = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === 'number') {
      const [x, y] = c as number[];
      w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(f.geometry.coordinates);
  return [(w + e) / 2, (s + n) / 2];
}

/** True once the label face is loaded, so the map's names are drawn in it. */
function useFontReady(font: string): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let live = true;
    const done = () => { if (live) setOk(true); };
    (document.fonts?.load(font) ?? Promise.resolve()).then(done, done);
    return () => { live = false; };
  }, [font]);
  return ok;
}

export default function PortfolioMap({ states, entries, onGo }: {
  states: PortfolioState[];
  entries: WorkspaceEntry[];
  onGo: (v: WsView, t?: string) => void;
}) {
  const tenants = useMemo(() => states.map((s) => s.tenant_id), [states]);
  const mapQ = usePortfolioMap();
  const shapesQ = usePortfolioLgaOutlines(tenants);
  const outlinesQ = useStateOutlines();
  const fontReady = useFontReady('500 13px "DM Mono"');
  const [motion] = useState(() => typeof window === 'undefined'
    || !window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const [basemap, setBasemap] = useState<Basemap>('dark');
  const [kind, setKind] = useState<BandKind>('flood');
  const [on, setOn] = useState<Record<LayerId, boolean>>({ storms: true, cited: true, radar: true, cases: true, outlook: true });
  const [focus, setFocus] = useState<string | null>(null);
  const [hoverState, setHoverState] = useState<string | null>(null);
  const [hoverLga, setHoverLga] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [zoomTo, setZoomTo] = useState<{ lng: number; lat: number; zoom: number } | null>(null);
  const [pulse, setPulse] = useState(0);

  const data = mapQ.data;
  const shapes = useMemo(() => shapesQ.data ?? [], [shapesQ.data]);
  const outlines = useMemo(() => outlinesQ.data ?? [], [outlinesQ.data]);
  const stateShapes = useMemo(() => outlines.filter((f) => tenants.includes(f.properties.tenant)), [outlines, tenants]);
  const veil = useMemo(() => outlines.filter((f) => f.properties.tenant === '_outside'), [outlines]);
  const lgas = useMemo(() => data?.lgas ?? [], [data]);
  const byKey = useMemo(() => new Map(lgas.map((l) => [lgaKey(l.tenant_id, l.lga), l])), [lgas]);
  const records = useMemo(() => citedByLga(data?.cited ?? []), [data]);
  const openCases = useMemo(() => openCaseLgas(entries, data?.cited ?? []), [entries, data]);
  const outlookWarn = useMemo(() => new Set(lgas.filter((l) => (l.forecast_chance_25mm ?? 0) >= OUTLOOK_WARN_PCT)
    .map((l) => lgaKey(l.tenant_id, l.lga))), [lgas]);
  const anchors = useMemo(() => {
    const m = new Map<string, [number, number]>();
    for (const f of shapes) {
      const k = lgaKey(f.properties.tenant, f.properties.lga);
      m.set(k, byKey.get(k)?.centroid ?? boxCentre(f));
    }
    return m;
  }, [shapes, byKey]);

  // The camera: the whole portfolio, or the area opened from the rail.
  const areas = useMemo(() => {
    const m = new Map<string, Tenant>();
    for (const t of tenants) {
      const box = stateShapes.find((f) => f.properties.tenant === t)?.properties.bbox
        ?? TENANTS.find((x) => x.id === t)?.bbox;
      if (box) m.set(t, areaTenant(t, STATE_LABEL[t] ?? t, box));
    }
    return m;
  }, [tenants, stateShapes]);
  const portfolio = useMemo(() => (areas.size
    ? areaTenant(PORTFOLIO_ID, 'Your portfolio', union([...areas.values()].map((t) => t.bbox))) : null), [areas]);
  // Mount the map once the state shapes are in (or failed), so the first frame
  // is fitted to the real borders rather than the rough ROI boxes.
  const framed = outlinesQ.isSuccess || outlinesQ.isError;
  const view = framed ? (focus && areas.get(focus)) || portfolio : null;

  const stormPts = useMemo<StormPt[]>(() => lgas.flatMap((l) => {
    const key = lgaKey(l.tenant_id, l.lga);
    const pos = anchors.get(key);
    return l.storms > 0 && pos ? [{ key, tenant: l.tenant_id, pos, n: l.storms, high: l.storms_high }] : [];
  }), [lgas, anchors]);
  const stormHighPts = useMemo(() => stormPts.filter((p) => p.high > 0), [stormPts]);
  const citedPts = useMemo<CitedPt[]>(() => [...records.entries()].flatMap(([key, list]) => {
    const pos = anchors.get(key);
    return pos ? [{ key, tenant: list[0].tenant_id, pos, n: list.length, storms: byKey.get(key)?.storms ?? 0 }] : [];
  }), [records, anchors, byKey]);
  const radarPts = useMemo<RadarPt[]>(() => (data?.radar ?? []).flatMap((p) => {
    const key = lgaKey(p.tenant_id, p.lga ?? '');
    const pos: [number, number] | undefined = p.lon != null && p.lat != null ? [p.lon, p.lat] : anchors.get(key);
    return pos ? [{ key, tenant: p.tenant_id, pos, point: p }] : [];
  }), [data, anchors]);
  const labels = useMemo<LabelPt[]>(() => {
    const out: LabelPt[] = stateShapes.filter((f) => f.properties.label && f.properties.tenant !== focus)
      .map((f) => ({ tenant: f.properties.tenant, key: null, text: f.properties.name, pos: f.properties.label as [number, number], state: true }));
    if (focus) {
      for (const f of shapes) {
        if (f.properties.tenant !== focus) continue;
        const key = lgaKey(focus, f.properties.lga);
        const pos = anchors.get(key);
        if (pos) out.push({ tenant: focus, key, text: f.properties.lga, pos, state: false });
      }
    }
    return out;
  }, [stateShapes, shapes, anchors, focus]);
  const markShapes = useMemo(() => shapes.filter((f) => {
    const k = lgaKey(f.properties.tenant, f.properties.lga);
    return openCases.has(k) || outlookWarn.has(k);
  }), [shapes, openCases, outlookWarn]);
  const selShapes = useMemo(() => shapes.filter((f) => {
    const k = lgaKey(f.properties.tenant, f.properties.lga);
    return k === sel || k === hoverLga;
  }), [shapes, sel, hoverLga]);

  // A heartbeat only while there is a radar flag to pulse.
  const beating = on.radar && radarPts.length > 0;
  useEffect(() => {
    if (!beating || !motion) return;
    const id = setInterval(() => setPulse((p) => p + 1), 120);
    return () => clearInterval(id);
  }, [beating, motion]);

  const onHit = useCallback((h: MapHit) => {
    if (h.hit === 'state') { setFocus(h.tenant); setSel(null); return; }
    setSel(h.key);
  }, []);
  const layers = useMemo(() => buildLayers({
    lgaShapes: shapes, states: stateShapes, veil, markShapes, selShapes, byKey,
    storms: stormPts, stormsHigh: stormHighPts, cited: citedPts, radar: radarPts, labels, openCases, outlookWarn,
    kind, basemap, on, focus, hoverState, sel, pulse, fontReady, reveal: Boolean(data), motion, onHit,
  }), [shapes, stateShapes, veil, markShapes, selShapes, byKey, stormPts, stormHighPts, citedPts, radarPts, labels,
    openCases, outlookWarn, kind, basemap, on, focus, hoverState, sel, pulse, fontReady, data, motion, onHit]);

  const tooltip = (o: unknown): string | null => {
    const x = o as { properties?: { tenant: string; lga: string }; key?: string | null; state?: boolean; tenant?: string };
    if (x?.state && x.tenant) return `${STATE_LABEL[x.tenant] ?? x.tenant}\nClick to open this area`;
    const key = x?.properties ? lgaKey(x.properties.tenant, x.properties.lga) : x?.key;
    const l = key ? byKey.get(key) : undefined;
    if (!l) return key ? `${key.split('|')[1]}\nNo risk round for this LGA yet` : null;
    const storms = l.storms ? `${l.storms} storm${l.storms === 1 ? '' : 's'} measured` : 'No storms measured';
    return `${l.lga} · ${STATE_LABEL[l.tenant_id] ?? l.tenant_id}\n${BAND_WORD[bandOf(l, kind)]} ${KIND_LABEL[kind].toLowerCase()} · ${rowFigure(l, kind)}\n${storms}\nClick for detail`;
  };

  const selLga = sel ? byKey.get(sel) : undefined;
  const selPos = sel ? anchors.get(sel) : undefined;
  const card: { lng: number; lat: number; node: ReactNode } | null = selLga && selPos ? {
    lng: selPos[0], lat: selPos[1],
    node: (
      <PortfolioLgaCard
        lga={selLga} kind={kind} tone={basemap === 'light' ? 'light' : 'dark'}
        records={records.get(sel ?? '') ?? []}
        radar={(data?.radar ?? []).filter((p) => lgaKey(p.tenant_id, p.lga ?? '') === sel)}
        openCase={openCases.has(sel ?? '')}
        stormsSince={data?.storms_since ?? null}
        onClose={() => setSel(null)}
        onZoom={() => setZoomTo({ lng: selPos[0], lat: selPos[1], zoom: 9 })}
        onGo={onGo}
      />
    ),
  } : null;

  const lastStorm = lgas.reduce<string | null>((m, l) => (l.last_storm_at && (!m || l.last_storm_at > m) ? l.last_storm_at : m), null);
  const ramp = (['high', 'moderate', 'low'] as const).map((b) => ({ b, c: hex(bandColour(kind, b, basemap)) }));

  return (
    <section className="wsm" aria-label="Portfolio map">
      <div className="wsm-mapcol">
        <div className="wsm-top">
          <MapToolbar
            tone="dark"
            basemap={basemap}
            onBasemap={setBasemap}
            layers={[
              ...BAND_KINDS.map((k) => ({ id: k, label: KIND_CHIP[k], dot: hex(bandColour(k, 'high', 'dark')), on: kind === k })),
              ...LAYER_CHIPS.map((c) => ({ ...c, on: on[c.id] })),
            ]}
            onToggle={(id) => {
              if ((BAND_KINDS as string[]).includes(id)) setKind(id as BandKind);
              else setOn((s) => ({ ...s, [id]: !s[id as LayerId] }));
            }}
          />
        </div>
        {view ? (
          <EBMap
            tenant={view}
            projection="mercator"
            layers={layers}
            height={MAP_HEIGHT}
            mapStyle={BASEMAP_STYLE[basemap]}
            ariaLabel={`Portfolio map: ${lgas.length || shapes.length} LGAs coloured by ${KIND_LABEL[kind].toLowerCase()}`}
            getTooltip={tooltip}
            focus={zoomTo}
            onResetView={() => setZoomTo(null)}
            card={card}
            legend={
              <div className="wsm-legend">
                <div className="wsm-legend-title">{KIND_LABEL[kind]}</div>
                <div className="wsm-legend-ramp">
                  {ramp.map(({ b, c }) => <span key={b}><i style={{ background: c }} />{BAND_WORD[b]}</span>)}
                </div>
                <div className="wsm-legend-marks">
                  {on.storms && <span><i className="wsm-lg-storm" />Storms{data?.storms_since ? ` since ${fmtDate(data.storms_since)}` : ''} (size = count)</span>}
                  {on.storms && <span><i className="wsm-lg-storm wsm-lg-storm--high" />Halo: a storm rated high</span>}
                  {on.cited && <span><i className="wsm-lg-ring" />Cited disaster record</span>}
                  {on.radar && <span><i className="wsm-lg-radar" />Radar flood flag</span>}
                  {on.cases && <span><i className="wsm-lg-line wsm-lg-line--case" />Open case</span>}
                  {on.outlook && <span><i className="wsm-lg-line wsm-lg-line--rain" />{OUTLOOK_WARN_PCT}%+ chance of 25 mm</span>}
                </div>
              </div>
            }
            overlay={
              <div className="wsm-fresh">
                {mapQ.isLoading && <div>Reading your portfolio…</div>}
                {mapQ.isError && <div className="fp-map-overlay__warn">Map figures unavailable: {mapQ.error?.message}</div>}
                {data?.through_season && <div>Risk round through {data.through_season}</div>}
                {lastStorm && <div>Storms to {fmtDate(lastStorm)}</div>}
                {data?.forecast_run_at && <div>ECMWF run {fmtDate(data.forecast_run_at)}</div>}
              </div>
            }
          />
        ) : (
          <div className="wsm-placeholder" style={{ height: MAP_HEIGHT }}>Drawing your portfolio…</div>
        )}
      </div>
      <PortfolioRail
        states={states} lgas={lgas} records={records} radarCount={data?.radar.length ?? 0}
        stormsSince={data?.storms_since ?? null} kind={kind} focus={focus} sel={sel} loading={mapQ.isLoading}
        onFocus={(t) => { setFocus(t); setSel(null); setHoverState(null); setHoverLga(null); setZoomTo(null); }}
        onHoverState={setHoverState} onHoverLga={setHoverLga} onSelect={setSel}
      />
    </section>
  );
}
