const base = import.meta.env.BASE_URL.endsWith("/")
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;

/** Build a URL for a file in /public (works with a non-root Vite base). */
export function publicAsset(path: string): string {
  return `${base}${path.replace(/^\/+/, "")}`;
}
