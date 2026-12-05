"use client";

import { useCallback, useEffect, useState } from "react";
import { config } from "../../config";
import { createApiMomentumSource } from "./apiSource";
import { mockMomentumSource } from "./mockData";
import type { MomentumDataSource, MomentumLiveSnapshot } from "./types";

/** The real status endpoint, or the mock when NEXT_PUBLIC_MOMENTUM_MOCK=true (UI work without a backend). */
export const defaultMomentumSource: MomentumDataSource = config.momentumMock ? mockMomentumSource : createApiMomentumSource();

/** Loads the live snapshot and refreshes it every `refreshMs` (0 = only on demand). */
export function useMomentumLive(source: MomentumDataSource = defaultMomentumSource, refreshMs = 30_000) {
  const [data, setData] = useState<MomentumLiveSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refetch = useCallback(async () => {
    setIsLoading(true);
    try {
      setData(await source.getLive());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load momentum status");
    } finally {
      setIsLoading(false);
    }
  }, [source]);

  useEffect(() => {
    void refetch();
    if (refreshMs <= 0) return;
    const id = setInterval(() => void refetch(), refreshMs);
    return () => clearInterval(id);
  }, [refetch, refreshMs]);

  return { data, error, isLoading, refetch };
}
