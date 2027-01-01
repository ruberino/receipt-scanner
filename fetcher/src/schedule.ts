const ZONE = 'Europe/Oslo';
const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const STALE_MS = 7 * DAY_MS;

export type Schedule = { day: number; hour: number; minute: number };

export function parseSchedule(text: string): Schedule {
  const match = /^(sun|mon|tue|wed|thu|fri|sat) ([01]\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  if (!match) {
    throw new Error(`FETCH_SCHEDULE må være som «sun 18:00», ikke «${text}»`);
  }
  return { day: DAYS.indexOf(match[1]!), hour: Number(match[2]), minute: Number(match[3]) };
}

const wallClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: ZONE,
  dateStyle: 'short',
  timeStyle: 'medium',
});

/** The Oslo wall clock of an instant, as if it were UTC. */
function wall(instant: number): number {
  return Date.parse(`${wallClock.format(instant).replace(' ', 'T')}Z`);
}

/** A time the spring change skips comes out an hour later; a repeated one is the first. */
function fromWall(target: number): number {
  const candidates = [target - DAY_MS, target + DAY_MS]
    .map((probe) => target - (wall(probe) - probe))
    .sort((a, b) => a - b);
  return candidates.find((instant) => wall(instant) === target) ?? candidates.at(-1)!;
}

export function nextRun(after: Date, schedule: Schedule): Date {
  const today = new Date(wall(after.getTime()));
  for (let ahead = 0; ahead <= 8; ahead++) {
    const target = Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate() + ahead,
      schedule.hour,
      schedule.minute,
    );
    if (new Date(target).getUTCDay() !== schedule.day) {
      continue;
    }
    const instant = fromWall(target);
    if (instant > after.getTime()) {
      return new Date(instant);
    }
  }
  throw new Error('Fant ikke neste kjøretidspunkt');
}

export function isStale(lastSuccess: string | null, now: Date): boolean {
  return lastSuccess === null || now.getTime() - Date.parse(lastSuccess) > STALE_MS;
}
