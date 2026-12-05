/**
 * useDraftSchedule — load the teacher's own shared ATLAS draft for one term.
 *
 * Saved always renders from the DB, so this hook is additive: a failure never
 * blocks the saved view. The last good draft is kept for the Proposed view
 * (shown with an "as of" stamp) and discarded when the term changes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { scheduleApi, type DraftScheduleResponse } from "@/lib/api";

export interface DraftScheduleError {
  code: string;
  status?: number;
}

export function useDraftSchedule(termIndex: number | null, syncVersion: number) {
  const [data, setData] = useState<DraftScheduleResponse | null>(null);
  const [dataTerm, setDataTerm] = useState<number | null>(null);
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [error, setError] = useState<DraftScheduleError | null>(null);
  const requestId = useRef(0);

  // A draft from another term must never leak into this term.
  useEffect(() => {
    setData(null);
    setDataTerm(termIndex);
    setLastLoadedAt(null);
    setError(null);
    setResolved(false);
  }, [termIndex]);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    if (termIndex == null) {
      setLoading(false);
      setResolved(true);
      setError(null);
      return;
    }

    setLoading(true);
    try {
      const res = await scheduleApi.getMyDraft(termIndex);
      if (id !== requestId.current) return;
      setData(res.data);
      setDataTerm(termIndex);
      setLastLoadedAt(new Date());
      setError(null);
    } catch (err: unknown) {
      if (id !== requestId.current) return;
      const response = (err as {
        response?: { status?: number; data?: { code?: string } };
      })?.response;
      setError({
        code: response?.data?.code ?? (response ? "UNKNOWN" : "NETWORK_ERROR"),
        status: response?.status,
      });
    } finally {
      if (id === requestId.current) {
        setLoading(false);
        setResolved(true);
      }
    }
  }, [termIndex]);

  useEffect(() => {
    void load();
  }, [load, syncVersion]);

  return {
    data: dataTerm === termIndex ? data : null,
    lastLoadedAt,
    loading,
    resolved: resolved && dataTerm === termIndex,
    error,
    refresh: load,
  };
}
