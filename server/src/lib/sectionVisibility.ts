/**
 * sectionVisibility.ts — placeholder sections are storage, never UI.
 *
 * A placeholder section (`isPlaceholder: true`, named `UNASSIGNED`) holds the
 * enrollment of a terminal learner EnrollPro never sectioned. It must be
 * filtered out of every picker/list, and forms that print a learner's section
 * render `—` instead of the placeholder name.
 */

/** Rendered wherever a form would otherwise print `UNASSIGNED`. */
export const PLACEHOLDER_SECTION_DISPLAY = "—";

export function isPlaceholderSection(
  section: { isPlaceholder?: boolean | null } | null | undefined,
): boolean {
  return section?.isPlaceholder === true;
}

/**
 * Section name for display. Placeholders render as `—`; every real section is
 * returned unchanged.
 */
export function sectionDisplayName(
  section: { name?: string | null; isPlaceholder?: boolean | null } | null | undefined,
): string {
  if (isPlaceholderSection(section)) return PLACEHOLDER_SECTION_DISPLAY;
  return String(section?.name ?? "");
}
