/**
 * Reverse-proxy trust policy.
 *
 * Funnel and the Vite dev proxy both connect to the API from loopback. Direct
 * LAN and Tailscale clients connect from a non-loopback address. Express walks
 * `X-Forwarded-For` from right to left and returns the first untrusted address,
 * so a client-supplied left-hand hop is ignored.
 *
 * If another reverse proxy is ever added, extend this deliberately; do not go
 * back to a numeric hop count.
 */
export const TRUST_PROXY = "loopback" as const;
