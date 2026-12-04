/**
 * auditCsv.ts — CSV cell hardening for the audit export.
 *
 * Quotes are doubled, embedded newlines are flattened (so one event stays on
 * one CSV row), and values that a spreadsheet would execute as a formula are
 * prefixed with an apostrophe. The BOM/header/row order are unchanged.
 */
export function escapeCsvCell(value: unknown): string {
  let text = String(value ?? "");
  text = text.replace(/\r\n|\r|\n/g, " ");
  if (/^[=+\-@\t]/.test(text)) {
    text = `'${text}`;
  }
  return text.replace(/"/g, '""');
}
