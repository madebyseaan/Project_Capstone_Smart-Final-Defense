/**
 * useSyncStream.ts
 *
 * React hook that connects to the server's SSE sync-status stream and
 * exposes a `syncVersion` counter that increments whenever a background
 * sync cycle completes.
 *
 * Usage:
 *   const { syncVersion } = useSyncStream();
 *   useEffect(() => { fetchData(); }, [syncVersion]);
 *
 * The hook uses fetch() + ReadableStream instead of EventSource so it can
 * send the Authorization header (EventSource does not support custom headers).
 * Auto-reconnects with exponential backoff on connection loss.
 */

import { useState, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { getPortalLoginPath, getPortalRefreshToken, getPortalToken, getRefreshTokenKey, getTokenKey } from "@/lib/api";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const SSE_URL = '/api/integration/sync/stream';
const AUTH_REFRESH_URL = '/api/auth/refresh';
const INITIAL_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;

// Several components mount useSyncStream at once (layout + page). React Query
// invalidation and the rollover refresh event must fire once per sync cycle.
let lastRolloverRefreshAt: string | null = null;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export interface SyncCompletePayload {
  type: string;
  source: string;
  timestamp: string;
  durationMs?: number;
  error?: string;
  metadata?: {
    rolloverWebhook?: {
      fromYear?: string | null;
      toYear?: string | null;
      verification?: string;
    };
  };
  dependencies?: {
    enrollpro?: { online: boolean };
    atlas?: { online: boolean };
  };
  result: {
    enrollpro: { students: number; advisories: number; errors: number } | null;
    atlas: { created: number; matched: number; errors: number } | null;
  };
}

export interface UseSyncStreamOptions {
  /** Called each time a SYNC_COMPLETE event arrives. */
  onSyncComplete?: (payload: SyncCompletePayload) => void;
  /** Show a toast when an EnrollPro rollover-triggered sync finishes. */
  notifyOnRollover?: boolean;
}

export interface SyncSkippedPayload {
  type: string;
  source: string;
  timestamp: string;
  reason?: string;
  dependencies?: {
    enrollpro?: { online: boolean };
    atlas?: { online: boolean };
  };
}

export interface UseSyncStreamReturn {
  /** Increments by 1 on every SYNC_COMPLETE event. Safe to use as a useEffect dep. */
  syncVersion: number;
  /** Increments once per successful EnrollPro rollover — key page outlets to remount them. */
  rolloverVersion: number;
  /** True while the SSE connection is open. */
  isConnected: boolean;
  /** Timestamp of the last successful sync cycle. */
  lastSyncAt: Date | null;
  /** True when ATLAS dependency is reported offline. */
  atlasOffline: boolean;
  /** True when EnrollPro dependency is reported offline. */
  enrollproOffline: boolean;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------
export function useSyncStream(options?: UseSyncStreamOptions): UseSyncStreamReturn {
  const [syncVersion, setSyncVersion] = useState(0);
  const [rolloverVersion, setRolloverVersion] = useState(0);
  const [isConnected, setIsConnected] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<Date | null>(null);
  const [atlasOffline, setAtlasOffline] = useState(false);
  const [enrollproOffline, setEnrollproOffline] = useState(false);
  const queryClient = useQueryClient();
  // Per-instance guard: every hook instance bumps its own rolloverVersion once,
  // while the shared module guard below keeps global refreshes to one per cycle.
  const handledRolloverAtRef = useRef<string | null>(null);

  // Keep a stable ref to the latest options so the effect closure doesn't go stale.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const abortRef = useRef<AbortController | null>(null);
  const backoffRef = useRef(INITIAL_BACKOFF_MS);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;

    const connect = async () => {
      const token = getPortalToken();
      if (!token) {
        // Not authenticated — don't attempt connection.
        return;
      }
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        // Pass token as query param (SSE can't set headers) + cookies as fallback
        const url = token ? `${SSE_URL}?token=${encodeURIComponent(token)}` : SSE_URL;
        const response = await fetch(url, {
          credentials: 'include',
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          // 403 = expired token — attempt refresh before giving up
          if (response.status === 403) {
            try {
              const refreshToken = getPortalRefreshToken();
              if (!refreshToken) {
                window.location.href = getPortalLoginPath();
                return;
              }
              const refreshRes = await fetch(AUTH_REFRESH_URL, {
                method: 'POST',
                credentials: 'include',
                headers: { 'x-refresh-token': refreshToken },
              });
              if (refreshRes.ok) {
                const data = await refreshRes.json();
                if (data.token) {
                  sessionStorage.setItem(getTokenKey(), data.token);
                  if (data.refreshToken) {
                    sessionStorage.setItem(getRefreshTokenKey(), data.refreshToken);
                  }
                  backoffRef.current = INITIAL_BACKOFF_MS;
                  connect();
                  return;
                }
              }
            } catch {
              // Refresh failed — fall through to redirect
            }
            window.location.href = getPortalLoginPath();
            return;
          }
          throw new Error(`SSE connect failed: ${response.status}`);
        }

        if (cancelled) return;

        setIsConnected(true);
        backoffRef.current = INITIAL_BACKOFF_MS; // reset backoff on successful connect

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        // Read the stream line-by-line and process SSE data events.
        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          // SSE spec: messages separated by double newline.
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? ''; // keep incomplete last line in buffer

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue; // skip comments / heartbeats
            try {
              const payload = JSON.parse(line.slice(6));
              if (payload.type === 'SYNC_COMPLETE') {
                const typed = payload as SyncCompletePayload;
                const syncAt = typed.timestamp ? new Date(typed.timestamp) : new Date();
                if (!cancelled) {
                  setLastSyncAt(syncAt);
                  setSyncVersion((v) => v + 1);
                  const deps = typed.dependencies;
                  if (deps?.atlas) setAtlasOffline(!deps.atlas.online);
                  else setAtlasOffline(false);
                  if (deps?.enrollpro) setEnrollproOffline(!deps.enrollpro.online);
                  else setEnrollproOffline(false);
                  optionsRef.current?.onSyncComplete?.(typed);
                  if (optionsRef.current?.notifyOnRollover && typed.source === 'enrollpro-rollover') {
                    const toYear = typed.metadata?.rolloverWebhook?.toYear;
                    if (typed.error) {
                      toast.error('Rollover sync failed', {
                        id: 'enrollpro-rollover-sync',
                        description: typed.error,
                      });
                    } else {
                      toast.success(
                        toYear ? `School year ${toYear} is now active` : 'EnrollPro rollover synced',
                        {
                          id: 'enrollpro-rollover-sync',
                          description: 'SMART data has been refreshed automatically.',
                        },
                      );
                    }
                  }

                  // A successful rollover changed the active school year. Make
                  // every mounted view refresh without a browser reload:
                  //  - invalidate React Query caches (React Query pages)
                  //  - emit one event; App remounts the route tree so axios/
                  //    useEffect pages refetch, and ThemeContext refetches the
                  //    active-year label.
                  if (typed.source === 'enrollpro-rollover' && !typed.error) {
                    if (handledRolloverAtRef.current !== typed.timestamp) {
                      handledRolloverAtRef.current = typed.timestamp;
                      setRolloverVersion((version) => version + 1);
                    }
                    if (typed.timestamp !== lastRolloverRefreshAt) {
                      lastRolloverRefreshAt = typed.timestamp;
                      void queryClient.invalidateQueries();
                      window.dispatchEvent(
                        new CustomEvent('smart:sync-complete', { detail: typed }),
                      );
                    }
                  }
                }
              } else if (payload.type === 'SYNC_SKIPPED') {
                if (!cancelled) {
                  const skipped = payload as SyncSkippedPayload;
                  const deps = skipped.dependencies;
                  if (deps?.atlas) setAtlasOffline(!deps.atlas.online);
                  if (deps?.enrollpro) setEnrollproOffline(!deps.enrollpro.online);
                  if (optionsRef.current?.notifyOnRollover && skipped.source === 'enrollpro-rollover') {
                    toast.error('Rollover sync skipped', {
                      id: 'enrollpro-rollover-sync',
                      description:
                        skipped.reason ??
                        'EnrollPro is unavailable — SMART will retry automatically.',
                    });
                  }
                }
              }
            } catch {
              // Ignore JSON parse errors (malformed lines, heartbeats, etc.)
            }
          }
        }
      } catch (err: any) {
        // AbortError = intentional disconnect (component unmount / token change).
        if (err.name === 'AbortError') return;
        console.warn('[useSyncStream] Connection lost:', err.message);
      } finally {
        if (!cancelled) {
          setIsConnected(false);
          // Exponential backoff before reconnect.
          reconnectTimerRef.current = setTimeout(() => {
            if (!cancelled) {
              backoffRef.current = Math.min(backoffRef.current * 2, MAX_BACKOFF_MS);
              connect();
            }
          }, backoffRef.current);
        }
      }
    };

    connect();

    return () => {
      cancelled = true;
      setIsConnected(false);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      abortRef.current?.abort();
    };
  }, [queryClient]); // Connect once on mount; reconnect only if the client changes.

  return { syncVersion, rolloverVersion, isConnected, lastSyncAt, atlasOffline, enrollproOffline };
}
