/**
 * services.ts
 *
 * Single source of truth for microservice base URLs.
 *
 * - Production: EnrollPro and ATLAS must be configured. AIMS is required only
 *   when AIMS_API_KEY is set (AIMS is optional by design).
 * - Development: legacy defaults are kept so the offline rig, fresh clones, and
 *   the demo laptop keep working. A warning is logged once per service.
 * - EnrollPro's DB-configured URL stays authoritative; this module only owns the
 *   environment fallback.
 *
 * No Prisma, logger, or other app imports here: this module must stay safe to
 * import from anywhere (including config/env.ts).
 */

export type ServiceName = "enrollpro" | "atlas" | "aims";

interface ServiceSpec {
  name: ServiceName;
  label: string;
  primaryEnv: string;
  legacyEnv: string;
  devDefault: string;
  productionRequired: boolean;
}

const SPECS: Record<ServiceName, ServiceSpec> = {
  enrollpro: {
    name: "enrollpro",
    label: "EnrollPro",
    primaryEnv: "ENROLLPRO_URL",
    legacyEnv: "ENROLLPRO_BASE_URL",
    devDefault: "https://dev-jegs.buru-degree.ts.net/api",
    productionRequired: true,
  },
  atlas: {
    name: "atlas",
    label: "ATLAS",
    primaryEnv: "ATLAS_URL",
    legacyEnv: "ATLAS_BASE_URL",
    devDefault: "https://njgrm.buru-degree.ts.net/api/v1",
    productionRequired: true,
  },
  aims: {
    name: "aims",
    label: "AIMS",
    primaryEnv: "AIMS_URL",
    legacyEnv: "AIMS_BASE_URL",
    devDefault: "http://100.92.245.14:5000/api/v1",
    // AIMS is optional unless AIMS_API_KEY is configured (checked below).
    productionRequired: false,
  },
};

// Hosts that are never valid production targets. This is a warning, not a hard
// failure: local PM2 runs with NODE_ENV=production for the demo laptop.
const KNOWN_DEV_HOSTS = [
  "dev-jegs.buru-degree.ts.net",
  "localhost",
  "127.0.0.1",
  "100.92.245.14",
];

const warnedKeys = new Set<string>();

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function readConfiguredValue(spec: ServiceSpec): string {
  const primary = (process.env[spec.primaryEnv] ?? "").trim();
  if (primary) return primary;
  return (process.env[spec.legacyEnv] ?? "").trim();
}

function warnOnce(key: string, message: string): void {
  if (warnedKeys.has(key)) return;
  warnedKeys.add(key);
  console.warn(message);
}

export function isAimsEnabled(): boolean {
  return (process.env.AIMS_API_KEY ?? "").trim().length > 0;
}

export function isKnownDevHost(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return KNOWN_DEV_HOSTS.some(
      (known) => hostname === known || hostname.endsWith(`.${known}`),
    );
  } catch {
    return false;
  }
}

function warnIfDevHost(spec: ServiceSpec, baseUrl: string): void {
  if (!isProduction() || !isKnownDevHost(baseUrl)) return;
  warnOnce(
    `dev-host:${spec.name}`,
    `[CONFIG] ${spec.label} is configured with a known development host (${baseUrl}). ` +
      "Set a production URL before deployment.",
  );
}

function resolveRequiredService(spec: ServiceSpec): string {
  const configured = readConfiguredValue(spec);

  if (configured) {
    const normalized = normalizeBaseUrl(configured);
    warnIfDevHost(spec, normalized);
    return normalized;
  }

  if (isProduction()) {
    throw new Error(
      `[FATAL] ${spec.primaryEnv} (or ${spec.legacyEnv}) is not set. ` +
        `In production, ${spec.label} must be configured.`,
    );
  }

  warnOnce(
    `default:${spec.name}`,
    `[CONFIG] ${spec.primaryEnv} not set — using dev default ${spec.devDefault}. ` +
      "NEVER do this in production.",
  );
  return normalizeBaseUrl(spec.devDefault);
}

/** EnrollPro API base URL. Always returns a value; throws in production if unset. */
export function getEnrollProBaseUrl(): string {
  return resolveRequiredService(SPECS.enrollpro);
}

/** ATLAS API base URL. Always returns a value; throws in production if unset. */
export function getAtlasBaseUrl(): string {
  return resolveRequiredService(SPECS.atlas);
}

/**
 * AIMS API base URL, or null when AIMS is disabled/unconfigured.
 * In production, throws only when AIMS_API_KEY is set but the URL is missing.
 */
export function getAimsBaseUrl(): string | null {
  const configured = readConfiguredValue(SPECS.aims);

  if (configured) {
    const normalized = normalizeBaseUrl(configured);
    warnIfDevHost(SPECS.aims, normalized);
    return normalized;
  }

  if (isProduction()) {
    if (isAimsEnabled()) {
      throw new Error(
        `[FATAL] ${SPECS.aims.primaryEnv} (or ${SPECS.aims.legacyEnv}) is not set while AIMS_API_KEY is configured. ` +
          "Set the AIMS URL or remove AIMS_API_KEY to disable AIMS.",
      );
    }
    return null;
  }

  warnOnce(
    `default:${SPECS.aims.name}`,
    `[CONFIG] ${SPECS.aims.primaryEnv} not set — using dev default ${SPECS.aims.devDefault}. ` +
      "NEVER do this in production.",
  );
  return normalizeBaseUrl(SPECS.aims.devDefault);
}

/** AIMS base URL for callers that cannot proceed without it. */
export function getAimsBaseUrlOrThrow(): string {
  const base = getAimsBaseUrl();
  if (!base) {
    throw new Error(
      "[FATAL] AIMS is not configured. Set AIMS_URL (and AIMS_API_KEY) to enable AIMS.",
    );
  }
  return base;
}

/**
 * Startup validation. Call from validateEnv() so a production deployment fails
 * with one clear message before routes start serving.
 */
export function validateServiceEnv(): void {
  getEnrollProBaseUrl();
  getAtlasBaseUrl();
  getAimsBaseUrl();
}

/** Test seam: warning de-duplication is process-wide. */
export function resetServiceWarningsForTests(): void {
  warnedKeys.clear();
}
