export function formatRegionLabel(value?: string | null): string {
  const region = value?.trim();
  if (!region) return "";
  return /^region\b/i.test(region) ? region : `Region ${region}`;
}

export function formatDivisionLabel(value?: string | null): string {
  const division = value?.trim();
  if (!division) return "";
  return /^division\s+of\b/i.test(division) ? division : `Division of ${division}`;
}

// District values are owned by EnrollPro or the admin. There is deliberately
// no compiled-in per-school map: a wrong district is worse than a blank one.
