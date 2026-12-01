/**
 * The deck.gl layers of the portfolio map, bottom to top:
 * - a veil over everything outside the portfolio;
 * - every LGA coloured by its band;
 * - open-case and heavy-rain outlines;
 * - each state's border, as a glow and a line;
 * - the selected LGA;
 * - storm halos, rings round LGAs with cited disaster records, and pulsing
 *   radar flags;
 * - names (states across the portfolio; LGAs once a state is opened).
 *
 * Built in one pure function, which the map calls inside a useMemo. Data
 * references stay stable, so only the radar halo rides the pulse
 * (reference_deckgl_pulse_perf).
 */
import { GeoJsonLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';

import { fillAlpha, type Basemap } from '@/components/map/basemaps';
import { haloRadiusPx } from '@/components/map/halo';
import type { LgaFeature, StateOutline } from '@/hooks/useLgaBoundaries';
import type { MapLga, MapPoint } from '@/hooks/useWorkspace';
import {
  MARK, bandColour, bandOf, citedRadius, lgaKey, spaced, stormRadius, type BandKind, type RGB,
} from './portfolioMapModel';

export type LayerId = 'storms' | 'cited' | 'radar' | 'cases' | 'outlook';

/** What a click or hover on the map landed on. */
export type MapHit =
  | { hit: 'lga'; key: string; tenant: string }
  | { hit: 'state'; tenant: string }
  | { hit: 'radar'; key: string; tenant: string; point: MapPoint };

export interface StormPt { key: string; tenant: string; pos: [number, number]; n: number; high: number }
export interface CitedPt { key: string; tenant: string; pos: [number, number]; n: number; storms: number }
export interface RadarPt { key: string; tenant: string; pos: [number, number]; point: MapPoint }
export interface LabelPt { tenant: string; key: string | null; text: string; pos: [number, number]; state: boolean }

export interface LayerArgs {
  lgaShapes: LgaFeature[];
  states: StateOutline[];
  /** The veil as a one-item list, memoised by the caller (it is the largest shape on the map). */
  veil: StateOutline[];
  markShapes: LgaFeature[];
  selShapes: LgaFeature[];
  byKey: Map<string, MapLga>;
  storms: StormPt[];
  /** The storm points with at least one storm rated high (memoised by the caller). */
  stormsHigh: StormPt[];
  cited: CitedPt[];
  radar: RadarPt[];
  labels: LabelPt[];
  openCases: Set<string>;
  outlookWarn: Set<string>;
  kind: BandKind;
  basemap: Basemap;
  on: Record<LayerId, boolean>;
  focus: string | null;
  hoverState: string | null;
  sel: string | null;
  pulse: number;
  fontReady: boolean;
  reveal: boolean;
  motion: boolean;
  onHit: (h: MapHit) => void;
}

/** The slice of a feature the accessors read (deck.gl types every feature as a
 *  plain GeoJSON Feature, so accessors take the part they use). */
type LgaProps = { properties: { tenant: string; lga: string } };
type StateProps = { properties: { tenant: string } };

const featureKey = (f: LgaProps) => lgaKey(f.properties.tenant, f.properties.lga);

function veilColour(basemap: Basemap): [number, number, number, number] {
  if (basemap === 'light') return [244, 241, 234, 175];
  return basemap === 'satellite' ? [0, 0, 0, 135] : [4, 12, 14, 150];
}

function lgaLayers(a: LayerArgs): unknown[] {
  const dark = a.basemap !== 'light';
  const alpha = fillAlpha(a.basemap);
  const lit = a.hoverState ?? a.focus;
  const ms = a.motion ? 650 : 0;
  const out: unknown[] = [];
  if (a.reveal) {
    out.push(new GeoJsonLayer({
      id: 'wsm-lga',
      data: a.lgaShapes as never,
      filled: true,
      stroked: true,
      pickable: true,
      getFillColor: (f: LgaProps) => {
        const l = a.byKey.get(featureKey(f));
        const [r, g, b] = bandColour(a.kind, l ? bandOf(l, a.kind) : null, a.basemap);
        const dim = lit && f.properties.tenant !== lit ? (a.focus ? 0.28 : 0.45) : 1;
        return [r, g, b, Math.round(alpha * dim)];
      },
      getLineColor: dark ? [255, 255, 255, 40] : [255, 255, 255, 200],
      getLineWidth: 0.7,
      lineWidthUnits: 'pixels',
      transitions: {
        getFillColor: { duration: ms, enter: (to: ArrayLike<number>) => [to[0], to[1], to[2], 0] },
      },
      onClick: (info: { object?: LgaFeature }) => {
        const f = info.object;
        if (f) a.onHit({ hit: 'lga', key: featureKey(f), tenant: f.properties.tenant });
      },
      updateTriggers: { getFillColor: [a.kind, a.basemap, a.focus, a.hoverState, a.byKey], getLineColor: [dark] },
    }));
  }
  // An open case outranks a heavy-rain outline on the same LGA.
  const caseOn = (f: LgaProps) => a.on.cases && a.openCases.has(featureKey(f));
  const warnOn = (f: LgaProps) => a.on.outlook && a.outlookWarn.has(featureKey(f));
  const marks = a.markShapes.filter((f) => caseOn(f) || warnOn(f));
  if (marks.length) {
    out.push(new GeoJsonLayer({
      id: 'wsm-marks',
      data: marks as never,
      filled: false,
      stroked: true,
      getLineColor: (f: LgaProps) => [...(caseOn(f) ? MARK.openCase : MARK.outlook), 255],
      getLineWidth: 2.6,
      lineWidthUnits: 'pixels',
      updateTriggers: { getLineColor: [a.openCases, a.outlookWarn, a.on.cases, a.on.outlook] },
    }));
  }
  return out;
}

function veilLayer(a: LayerArgs): unknown[] {
  if (!a.veil.length) return [];
  return [new GeoJsonLayer({
    id: 'wsm-veil', data: a.veil as never, filled: true, stroked: false, pickable: false,
    getFillColor: veilColour(a.basemap), updateTriggers: { getFillColor: [a.basemap] },
  })];
}

function borderLayers(a: LayerArgs): unknown[] {
  const dark = a.basemap !== 'light';
  const lit = a.hoverState ?? a.focus;
  const glow: RGB = dark ? [127, 227, 214] : [18, 69, 74];
  const line: RGB = dark ? [196, 240, 233] : [18, 69, 74];
  const out: unknown[] = [];
  out.push(new GeoJsonLayer({
    id: 'wsm-state-glow', data: a.states as never, filled: false, stroked: true, pickable: false,
    getLineColor: (f: StateProps) => [...glow, f.properties.tenant === lit ? 110 : 38],
    getLineWidth: (f: StateProps) => (f.properties.tenant === lit ? 12 : 8),
    lineWidthUnits: 'pixels', lineJointRounded: true,
    updateTriggers: { getLineColor: [lit, dark], getLineWidth: [lit] },
  }));
  out.push(new GeoJsonLayer({
    id: 'wsm-state-line', data: a.states as never, filled: false, stroked: true, pickable: false,
    getLineColor: (f: StateProps) => [...line, f.properties.tenant === lit || !lit ? 235 : 150],
    getLineWidth: (f: StateProps) => (f.properties.tenant === lit ? 2.4 : 1.3),
    lineWidthUnits: 'pixels', lineJointRounded: true,
    updateTriggers: { getLineColor: [lit, dark], getLineWidth: [lit] },
  }));
  if (a.selShapes.length) {
    out.push(new GeoJsonLayer({
      id: 'wsm-sel', data: a.selShapes as never, filled: false, stroked: true, pickable: false,
      getLineColor: dark ? [255, 255, 255, 255] : [26, 23, 20, 255],
      getLineWidth: (f: LgaProps) => (featureKey(f) === a.sel ? 3 : 2),
      lineWidthUnits: 'pixels',
      updateTriggers: { getLineColor: [dark], getLineWidth: [a.sel] },
    }));
  }
  return out;
}

function pointLayers(a: LayerArgs): unknown[] {
  const dark = a.basemap !== 'light';
  const ms = a.motion ? 900 : 0;
  const grow = { duration: ms, enter: () => [0] };
  const out: unknown[] = [];
  if (a.on.storms && a.storms.length) {
    // A soft halo only where a storm was rated high; every other storm is a
    // small crisp dot, so the bands underneath still read.
    out.push(new ScatterplotLayer<StormPt>({
      id: 'wsm-storm-glow', data: a.stormsHigh, pickable: false, stroked: false,
      getPosition: (p) => p.pos, getRadius: (p) => stormRadius(p.n) * 2.2, radiusUnits: 'pixels',
      getFillColor: [...MARK.stormHigh, dark ? 70 : 85],
      transitions: { getRadius: grow },
      updateTriggers: { getFillColor: [dark] },
    }));
    out.push(new ScatterplotLayer<StormPt>({
      id: 'wsm-storm', data: a.storms, pickable: true, stroked: true,
      getPosition: (p) => p.pos, getRadius: (p) => stormRadius(p.n), radiusUnits: 'pixels',
      getFillColor: [...MARK.storm, 235],
      getLineColor: dark ? [8, 20, 22, 210] : [120, 80, 20, 220], lineWidthUnits: 'pixels', getLineWidth: 0.8,
      transitions: { getRadius: grow },
      onClick: (info: { object?: StormPt }) => {
        if (info.object) a.onHit({ hit: 'lga', key: info.object.key, tenant: info.object.tenant });
      },
      updateTriggers: { getLineColor: [dark] },
    }));
  }
  if (a.on.cited && a.cited.length) {
    out.push(new ScatterplotLayer<CitedPt>({
      id: 'wsm-cited', data: a.cited, pickable: true, filled: false, stroked: true,
      getPosition: (p) => p.pos, getRadius: (p) => citedRadius(a.on.storms ? p.storms : 0, p.n),
      radiusUnits: 'pixels', getLineColor: [...MARK.cited, 240], lineWidthUnits: 'pixels', getLineWidth: 1.8,
      transitions: { getRadius: grow },
      onClick: (info: { object?: CitedPt }) => {
        if (info.object) a.onHit({ hit: 'lga', key: info.object.key, tenant: info.object.tenant });
      },
      updateTriggers: { getRadius: [a.on.storms] },
    }));
  }
  if (a.on.radar && a.radar.length) {
    out.push(new ScatterplotLayer<RadarPt>({
      id: 'wsm-radar-halo', data: a.radar, pickable: false, stroked: false,
      getPosition: (p) => p.pos, getRadius: haloRadiusPx(a.pulse) * 0.75, radiusUnits: 'pixels',
      getFillColor: [...MARK.radar, 60],
      updateTriggers: { getRadius: [a.pulse] },
    }));
    out.push(new ScatterplotLayer<RadarPt>({
      id: 'wsm-radar', data: a.radar, pickable: true, stroked: true,
      getPosition: (p) => p.pos, getRadius: 5.5, radiusUnits: 'pixels',
      getFillColor: [...MARK.radar, 245], getLineColor: [255, 255, 255, 230], lineWidthUnits: 'pixels', getLineWidth: 1.2,
      onClick: (info: { object?: RadarPt }) => {
        const p = info.object;
        if (p) a.onHit({ hit: 'radar', key: p.key, tenant: p.tenant, point: p.point });
      },
    }));
  }
  return out;
}

function labelLayer(a: LayerArgs): unknown[] {
  if (!a.fontReady || !a.labels.length) return [];
  const dark = a.basemap !== 'light';
  return [new TextLayer<LabelPt>({
    id: 'wsm-labels', data: a.labels, pickable: true,
    getPosition: (d) => d.pos,
    getText: (d) => (d.state ? spaced(d.text) : d.text),
    getSize: (d) => (d.state ? 13 : 10.5),
    getColor: (d) => {
      const base: RGB = dark ? [236, 244, 241] : [26, 32, 30];
      const quiet = a.focus && d.state && d.tenant !== a.focus;
      return [...base, quiet ? 120 : 240];
    },
    fontFamily: '"DM Mono", ui-monospace, monospace',
    fontWeight: 500,
    characterSet: 'auto',
    fontSettings: { sdf: true, fontSize: 64, buffer: 10, radius: 12, smoothing: 0.2 },
    outlineWidth: 4,
    outlineColor: dark ? [6, 16, 18, 235] : [255, 255, 255, 235],
    getTextAnchor: 'middle',
    getAlignmentBaseline: 'center',
    onClick: (info: { object?: LabelPt }) => {
      const d = info.object;
      if (!d) return;
      a.onHit(d.state ? { hit: 'state', tenant: d.tenant } : { hit: 'lga', key: d.key ?? '', tenant: d.tenant });
    },
    updateTriggers: { getColor: [a.focus, dark] },
  })];
}

export function buildLayers(a: LayerArgs): unknown[] {
  // Veil on the ground, LGA fills over it, borders over the fills so every
  // border stays crisp, then the points and the names on top.
  return [...veilLayer(a), ...lgaLayers(a), ...borderLayers(a), ...pointLayers(a), ...labelLayer(a)];
}
