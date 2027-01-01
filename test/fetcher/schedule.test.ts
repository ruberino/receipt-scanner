import { describe, expect, it } from 'vitest';
import { isStale, nextRun, parseSchedule } from '../../fetcher/src/schedule.ts';

const sunday = parseSchedule('sun 18:00');
const next = (from: string) => nextRun(new Date(from), sunday).toISOString();

describe('schedule', () => {
  it('runs Sunday 18:00 in Oslo, winter and summer', () => {
    expect(next('2030-01-02T12:00:00Z')).toBe('2030-01-06T17:00:00.000Z');
    expect(next('2030-07-03T12:00:00Z')).toBe('2030-07-07T16:00:00.000Z');
  });

  it('is strictly after the moment asked from', () => {
    expect(next('2030-01-06T16:59:59Z')).toBe('2030-01-06T17:00:00.000Z');
    expect(next('2030-01-06T17:00:00Z')).toBe('2030-01-13T17:00:00.000Z');
  });

  it('keeps the wall clock across both daylight saving changes', () => {
    // 2030 changes on 31 March and 27 October.
    expect(next('2030-03-24T17:00:00Z')).toBe('2030-03-31T16:00:00.000Z');
    expect(next('2030-10-20T16:00:00Z')).toBe('2030-10-27T17:00:00.000Z');
  });

  it('takes a skipped time an hour later and a repeated time once', () => {
    const night = parseSchedule('sun 02:30');
    expect(nextRun(new Date('2030-03-30T12:00:00Z'), night).toISOString()).toBe(
      '2030-03-31T01:30:00.000Z',
    );
    const first = nextRun(new Date('2030-10-26T12:00:00Z'), night);
    expect(first.toISOString()).toBe('2030-10-27T00:30:00.000Z');
    expect(nextRun(first, night).toISOString()).toBe('2030-11-03T01:30:00.000Z');
  });

  it('refuses a setting it cannot read', () => {
    expect(() => parseSchedule('sunday 18')).toThrow();
    expect(() => parseSchedule('sun 24:00')).toThrow();
  });

  it('is stale without a success and after more than seven days', () => {
    const now = new Date('2030-01-10T12:00:00Z');
    expect(isStale(null, now)).toBe(true);
    expect(isStale('2030-01-03T12:00:00Z', now)).toBe(false);
    expect(isStale('2030-01-03T11:59:00Z', now)).toBe(true);
  });
});
