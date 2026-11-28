/**
 * atlas-breaks.test.ts — BREAKS-2 school-year special-event de-duplication.
 *
 * Regression: ATLAS repeats the same break windows (identical `eventId`) in
 * every per-term published read. Storing the per-term union as-is multiplied
 * each break by the term count, and the teacher schedule rendered one band per
 * stored row. The stored set must hold one row per id; same-window rows of
 * different types stay split.
 *
 * Fixtures mirror the live 2026-11-27 payload (school 1 / year 4): 8 windows,
 * three Grade 7-8 lunches on 12:15-13:00 (SPA/SPS/STE) and a Grade 9-10 lunch
 * on 11:30-12:15.
 */

import { describe, it, expect } from 'vitest';
import type { AtlasSpecialEvent } from '../schemas/atlasSchedule';
import {
  collapseSchoolYearSpecialEvents,
  dedupeSpecialEvents,
  specialEventIdentity,
} from '../lib/atlasBreaks';

interface LiveEventOptions {
  eventName: string;
  startTime: string;
  endTime: string;
  dayOfWeek: string | null;
  days: string[];
  eventType: string;
  eventId: string;
  gradeLevels: number[];
  programTypes: string[];
  termIndex?: number | null;
}

function liveEvent(options: LiveEventOptions): AtlasSpecialEvent {
  return {
    eventName: options.eventName,
    startTime: options.startTime,
    endTime: options.endTime,
    dayOfWeek: options.dayOfWeek,
    days: options.days,
    eventType: options.eventType,
    eventId: options.eventId,
    scope: {
      appliesToAll: false,
      gradeLevels: options.gradeLevels,
      programTypes: options.programTypes,
      shift: null,
      note: null,
    },
    termIndex: options.termIndex ?? null,
  };
}

const WEEK = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'];
const ALL_PROGRAMS = ['REGULAR', 'SPA', 'SPS', 'STE'];

/** The 8 live windows, before any per-term stamping. */
function liveEvents(): AtlasSpecialEvent[] {
  return [
    liveEvent({
      eventName: 'Flag / HGP',
      startTime: '06:00',
      endTime: '06:45',
      dayOfWeek: 'MONDAY',
      days: ['MONDAY'],
      eventType: 'FLAG_CEREMONY',
      eventId: 'se_cb11204e78354122',
      gradeLevels: [7, 8],
      programTypes: [],
    }),
    liveEvent({
      eventName: 'Health Break',
      startTime: '09:00',
      endTime: '09:15',
      dayOfWeek: null,
      days: WEEK,
      eventType: 'HEALTH_BREAK',
      eventId: 'se_d53c1807d1925803',
      gradeLevels: [7, 8],
      programTypes: ALL_PROGRAMS,
    }),
    liveEvent({
      eventName: 'Lunch Break',
      startTime: '11:30',
      endTime: '12:15',
      dayOfWeek: null,
      days: WEEK,
      eventType: 'LUNCH_BREAK',
      eventId: 'se_e12f0c70b2bbef45',
      gradeLevels: [9, 10],
      programTypes: ALL_PROGRAMS,
    }),
    liveEvent({
      eventName: 'Flag / HGP',
      startTime: '12:15',
      endTime: '13:00',
      dayOfWeek: 'MONDAY',
      days: ['MONDAY'],
      eventType: 'FLAG_CEREMONY',
      eventId: 'se_e5f4ab09ab2184b6',
      gradeLevels: [9, 10],
      programTypes: [],
    }),
    liveEvent({
      eventName: 'Lunch Break',
      startTime: '12:15',
      endTime: '13:00',
      dayOfWeek: null,
      days: WEEK,
      eventType: 'LUNCH_BREAK',
      eventId: 'se_1c2a1252fc30533a',
      gradeLevels: [7, 8],
      programTypes: ['SPA'],
    }),
    liveEvent({
      eventName: 'Lunch Break',
      startTime: '12:15',
      endTime: '13:00',
      dayOfWeek: null,
      days: WEEK,
      eventType: 'LUNCH_BREAK',
      eventId: 'se_9c55a86d3f07e63a',
      gradeLevels: [7, 8],
      programTypes: ['SPS'],
    }),
    liveEvent({
      eventName: 'Lunch Break',
      startTime: '12:15',
      endTime: '13:00',
      dayOfWeek: null,
      days: WEEK,
      eventType: 'LUNCH_BREAK',
      eventId: 'se_ff34b182d245a086',
      gradeLevels: [7, 8],
      programTypes: ['STE'],
    }),
    liveEvent({
      eventName: 'Health Break',
      startTime: '15:15',
      endTime: '15:30',
      dayOfWeek: null,
      days: WEEK,
      eventType: 'HEALTH_BREAK',
      eventId: 'se_c19a6cb07d6b865a',
      gradeLevels: [9, 10],
      programTypes: ALL_PROGRAMS,
    }),
  ];
}

/** What the sync fetch loop produces: each ordered term's full payload. */
function perTermUnion(termIndexes: number[]): AtlasSpecialEvent[] {
  return termIndexes.flatMap((termIndex) =>
    liveEvents().map((event) => ({ ...event, termIndex })),
  );
}

describe('specialEventIdentity', () => {
  it('uses eventId when present', () => {
    const [event] = liveEvents();
    expect(specialEventIdentity(event)).toBe('se_cb11204e78354122');
  });

  it('falls back to type + window + weekday + name for legacy rows', () => {
    expect(
      specialEventIdentity({
        eventName: 'Lunch Break',
        startTime: '11:30',
        endTime: '12:15',
        dayOfWeek: null,
        eventType: null,
        eventId: null,
      }),
    ).toBe('OTHER|11:30|12:15|ALL|Lunch Break');
  });

  it('keeps legacy rows with different names on one window distinct', () => {
    const base = {
      startTime: '12:15',
      endTime: '13:00',
      dayOfWeek: null,
      eventType: null,
      eventId: null,
    };
    expect(specialEventIdentity({ ...base, eventName: 'Lunch Break' })).not.toBe(
      specialEventIdentity({ ...base, eventName: 'Flag Ceremony' }),
    );
  });
});

describe('collapseSchoolYearSpecialEvents', () => {
  it('stores one row per eventId across three terms (§ acceptance 1)', () => {
    const stored = collapseSchoolYearSpecialEvents(perTermUnion([1, 2, 3]));

    expect(stored).toHaveLength(8);
    expect(new Set(stored.map((event) => event.eventId)).size).toBe(8);
  });

  it('clears the term stamp so every term read sees the same school-year set', () => {
    const stored = collapseSchoolYearSpecialEvents(perTermUnion([1, 2, 3]));

    expect(stored.every((event) => event.termIndex === null)).toBe(true);
  });

  it('keeps the Grade 7-8 SPA/SPS/STE lunch rows split by scope id', () => {
    const stored = collapseSchoolYearSpecialEvents(perTermUnion([1, 2, 3]));
    const lunches = stored.filter(
      (event) => event.eventType === 'LUNCH_BREAK' && event.startTime === '12:15',
    );

    // Same window+type, three scopes: distinct rows here, one band in the UI.
    expect(lunches.map((event) => event.scope?.programTypes[0]).sort()).toEqual([
      'SPA',
      'SPS',
      'STE',
    ]);
  });

  it('keeps a same-window Flag + Lunch split (different eventType)', () => {
    const stored = collapseSchoolYearSpecialEvents(perTermUnion([1, 2, 3]));
    const window1215 = stored.filter(
      (event) => event.startTime === '12:15' && event.endTime === '13:00',
    );

    expect(window1215.map((event) => event.eventType).sort()).toEqual([
      'FLAG_CEREMONY',
      'LUNCH_BREAK',
      'LUNCH_BREAK',
      'LUNCH_BREAK',
    ]);
  });

  it('de-duplicates legacy rows without eventId by the composite identity', () => {
    const legacy = (name: string): AtlasSpecialEvent => ({
      eventName: name,
      startTime: '11:30',
      endTime: '12:15',
      dayOfWeek: null,
      days: WEEK,
      eventType: null,
      eventId: null,
      scope: null,
      termIndex: 1,
    });

    const stored = collapseSchoolYearSpecialEvents([
      legacy('Lunch Break'),
      { ...legacy('Lunch Break'), termIndex: 2 },
      { ...legacy('Lunch Break'), termIndex: 3 },
      legacy('Flag Ceremony'),
    ]);

    expect(stored).toHaveLength(2);
    expect(stored.map((event) => event.eventName)).toEqual(['Lunch Break', 'Flag Ceremony']);
  });
});

describe('serve-side de-duplication ordering', () => {
  const filterByTerm = (events: AtlasSpecialEvent[], termIndex: number | null) =>
    events.filter(
      (event) => termIndex == null || event.termIndex == null || event.termIndex === termIndex,
    );

  it('term 1 and term 2 reads of the same stamped legacy data return identical id sets', () => {
    const stamped = perTermUnion([1, 2, 3]);

    for (const termIndex of [1, 2, 3]) {
      const served = dedupeSpecialEvents(filterByTerm(stamped, termIndex));
      expect(served).toHaveLength(8);
      expect(new Set(served.map((event) => event.eventId)).size).toBe(8);
    }
  });

  it('a whole-year read collapses 24 stamped rows to 8', () => {
    const served = dedupeSpecialEvents(filterByTerm(perTermUnion([1, 2, 3]), null));

    expect(served).toHaveLength(8);
  });

  it('does not depend on which term a legacy row was stamped with', () => {
    // De-duplicating before the term filter would keep the term-1 copy and
    // then drop every break from a term-2 read.
    const stamped = perTermUnion([1, 2, 3]);
    const termTwo = dedupeSpecialEvents(filterByTerm(stamped, 2));

    expect(termTwo.map((event) => event.eventId).sort()).toEqual(
      dedupeSpecialEvents(filterByTerm(stamped, 1))
        .map((event) => event.eventId)
        .sort(),
    );
  });
});
