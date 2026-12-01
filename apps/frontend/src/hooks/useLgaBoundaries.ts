'use client';

/**
 * LGA boundaries for the Nigerian pilot states, for shading LGAs on a module
 * map. A static file (public/geo/lga-boundaries-ng.json, ~200 KB): geoBoundaries
 * ADM2 (CC BY 4.0), simplified, each shape matched to our own LGA name by the
 * shape that contains the LGA's centroid. Fetched once and cached.
 */

import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';

export interface LgaFeature {
  type: 'Feature';
  properties: { tenant: string; lga: string };
  geometry: { type: 'Polygon' | 'MultiPolygon'; coordinates: unknown };
}

interface LgaCollection {
  type: 'FeatureCollection';
  features: LgaFeature[];
}

export function useLgaBoundaries(tenantId: string) {
  return useQuery<LgaCollection, Error, LgaFeature[]>({
    queryKey: ['lga-boundaries-ng'],
    queryFn: async () => {
      const res = await fetch('/geo/lga-boundaries-ng.json');
      if (!res.ok) throw new Error(`LGA boundaries: ${res.status}`);
      return res.json();
    },
    staleTime: Infinity,
    gcTime: Infinity,
    select: (fc) => fc.features.filter((f) => f.properties.tenant === tenantId),
  });
}

/** Every LGA outline in the Nigerian pilot states (the insurer's portfolio map).
 *  Same file and cache entry as useLgaBoundaries. */
export function usePortfolioLgaOutlines(tenants: string[]) {
  const key = tenants.join(',');
  // A stable select, so the filtered list keeps its identity between renders
  // and the map never re-uploads the outlines on a hover (deck.gl compares by reference).
  const select = useCallback((fc: LgaCollection) => {
    const wanted = new Set(key.split(','));
    return fc.features.filter((f) => wanted.has(f.properties.tenant));
  }, [key]);
  return useQuery<LgaCollection, Error, LgaFeature[]>({
    queryKey: ['lga-boundaries-ng'],
    queryFn: async () => {
      const res = await fetch('/geo/lga-boundaries-ng.json');
      if (!res.ok) throw new Error(`LGA boundaries: ${res.status}`);
      return res.json();
    },
    staleTime: Infinity,
    gcTime: Infinity,
    select,
  });
}

export interface StateOutline {
  type: 'Feature';
  properties: { tenant: string; name: string; lgas?: number; label?: [number, number]; bbox?: [number, number, number, number] };
  geometry: { type: 'Polygon' | 'MultiPolygon'; coordinates: unknown };
}

/** The eight pilot states as shapes, and the veil outside them
 *  (public/geo/state-outlines-ng.json, built by scripts/build_state_outlines.py). */
export function useStateOutlines() {
  return useQuery<{ features: StateOutline[] }, Error, StateOutline[]>({
    queryKey: ['state-outlines-ng'],
    queryFn: async () => {
      const res = await fetch('/geo/state-outlines-ng.json');
      if (!res.ok) throw new Error(`State outlines: ${res.status}`);
      return res.json();
    },
    staleTime: Infinity,
    gcTime: Infinity,
    select: (fc) => fc.features,
  });
}
