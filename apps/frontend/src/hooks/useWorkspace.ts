'use client';

/**
 * The insurer workspace (apps/api/routers/workspace.py): the portfolio summary
 * across the Nigerian pilot states, and the organisation's case log — notes,
 * case status, field reviews of radar flags, and report requests.
 * Mirrors apps/api/schemas/workspace.py — keep in sync.
 */

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import { apiFetch, type ApiException, type SuccessEnvelope } from '@/lib/api';

export interface PortfolioState {
  tenant_id: string;
  name: string;
  risk: {
    through_season: number;
    lgas: number;
    bands_flood: Record<string, number>;
    bands_drought: Record<string, number>;
    cropland_ha: number;
    rp10_cropland_ha: number;
    people: number | null;
  } | null;
  radar_flood: number;
  radar_drought: number;
  cited_events: number;
  last_scan_at: string | null;
  storms: number;
  storms_high: number;
  storms_since: string | null;
  storms_7d: number;
  forecast_run_at: string | null;
  forecast_max_rain_mm: number | null;
  forecast_warn_lgas: number;
  open_cases: number;
}

export interface Portfolio {
  org_name: string;
  org_slug: string | null;
  operator_view: boolean;
  as_of: string;
  states: PortfolioState[];
  open_requests: number;
  forecast_warn_chance_pct: number;
}

export type SubjectType = 'cited_event' | 'radar_signal' | 'storm' | 'lga' | 'report_request';
export type EntryKind = 'note' | 'status' | 'review' | 'request';
export type CaseStatus = 'open' | 'investigating' | 'closed';
export type RequestStatus = 'requested' | 'in_progress' | 'delivered' | 'declined';
export type Outcome = 'water_seen' | 'no_water' | 'cannot_tell';

export interface WorkspaceEntry {
  id: string;
  tenant_id: string;
  subject_type: SubjectType;
  subject_key: string;
  subject_label: string | null;
  kind: EntryKind;
  status: string | null;
  outcome: Outcome | null;
  body: string | null;
  created_at: string;
  org_slug: string | null;
  org_name: string;
  author: string;
  by_operator: boolean;
}

export interface NewEntry {
  tenant_id: string;
  subject_type: SubjectType;
  subject_key: string;
  subject_label?: string | null;
  kind: EntryKind;
  status?: string | null;
  outcome?: Outcome | null;
  body?: string | null;
  org_slug?: string | null;
}

export const OUTCOME_LABEL: Record<Outcome, string> = {
  water_seen: 'Water seen',
  no_water: 'No water',
  cannot_tell: "Can't tell",
};

export const STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  investigating: 'Investigating',
  closed: 'Closed',
  requested: 'Requested',
  in_progress: 'In progress',
  delivered: 'Delivered',
  declined: 'Declined',
};

export function usePortfolio(enabled = true): UseQueryResult<Portfolio, ApiException> {
  return useQuery<Portfolio, ApiException>({
    queryKey: ['workspace-portfolio'],
    enabled,
    staleTime: 5 * 60 * 1000,
    queryFn: async ({ signal }) => {
      const envelope: SuccessEnvelope<Portfolio> = await apiFetch<Portfolio>(
        '/workspace/portfolio', { signal },
      );
      return envelope.data;
    },
  });
}

export function useWorkspaceEntries(enabled = true): UseQueryResult<WorkspaceEntry[], ApiException> {
  return useQuery<WorkspaceEntry[], ApiException>({
    queryKey: ['workspace-entries'],
    enabled,
    queryFn: async ({ signal }) => {
      const envelope: SuccessEnvelope<{ entries: WorkspaceEntry[] }> = await apiFetch<{ entries: WorkspaceEntry[] }>(
        '/workspace/entries?limit=500', { signal },
      );
      return envelope.data.entries;
    },
  });
}

export function useAddEntry() {
  const qc = useQueryClient();
  return useMutation<{ id: string; created_at: string }, ApiException, NewEntry>({
    mutationFn: async (body) => {
      const envelope: SuccessEnvelope<{ id: string; created_at: string }> =
        await apiFetch<{ id: string; created_at: string }>('/workspace/entries', { method: 'POST', body });
      return envelope.data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['workspace-entries'] });
      qc.invalidateQueries({ queryKey: ['workspace-portfolio'] });
    },
  });
}

/** The entries about one subject, newest first. */
export function entriesFor(entries: WorkspaceEntry[], type: SubjectType, key: string): WorkspaceEntry[] {
  return entries.filter((e) => e.subject_type === type && e.subject_key === key);
}

/** A case's current status: its latest status row, else 'open' once anything is filed. */
export function caseStatus(trail: WorkspaceEntry[]): string | null {
  const s = trail.find((e) => e.kind === 'status' || e.kind === 'request');
  if (s?.status) return s.status;
  return trail.length ? 'open' : null;
}

/** The latest field review outcome on a subject, if any. */
export function latestOutcome(trail: WorkspaceEntry[]): Outcome | null {
  return trail.find((e) => e.kind === 'review')?.outcome ?? null;
}

// ─── The portfolio map (GET /workspace/map) ─────────────────────────────

export type BandName = 'high' | 'moderate' | 'low' | 'none';

export interface MapLga {
  tenant_id: string;
  lga: string;
  band_flood: BandName | null;
  band_drought: BandName | null;
  band_rains: BandName | null;
  basis: 'farmland' | 'land' | null;
  rp10_crop_ha: number | null;
  rp10_crop_pct: number | null;
  rp10_area_pct: number | null;
  cropland_ha: number | null;
  cropland_pct: number | null;
  people: number | null;
  centroid: [number, number] | null;
  water_label: string | null;
  water_area_pct: number | null;
  drought_seasons: number | null;
  seasons: number | null;
  failed_rains: number | null;
  rains_seasons: number | null;
  storms: number;
  storms_high: number;
  last_storm_at: string | null;
  wettest_mm: number | null;
  wettest_at: string | null;
  forecast_total_mm: number | null;
  forecast_max_mm: number | null;
  forecast_chance_25mm: number | null;
  forecast_chance_day: string | null;
}

export interface MapPoint {
  tenant_id: string;
  lga: string | null;
  kind: 'cited' | 'radar';
  event_type: string;
  severity: string;
  date: string;
  title: string | null;
  lon: number | null;
  lat: number | null;
  source: string | null;
  url: string | null;
  deaths: number | null;
  affected: number | null;
  anomaly_db: number | null;
  rain_30d_mm: number | null;
}

export interface PortfolioMap {
  through_season: number | null;
  storms_since: string | null;
  forecast_run_at: string | null;
  lgas: MapLga[];
  cited: MapPoint[];
  radar: MapPoint[];
}

export function usePortfolioMap(enabled = true): UseQueryResult<PortfolioMap, ApiException> {
  return useQuery<PortfolioMap, ApiException>({
    queryKey: ['workspace-map'],
    enabled,
    staleTime: 10 * 60 * 1000,
    queryFn: async ({ signal }) => {
      const envelope: SuccessEnvelope<PortfolioMap> = await apiFetch<PortfolioMap>('/workspace/map', { signal });
      return envelope.data;
    },
  });
}
