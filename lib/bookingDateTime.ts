const warsawDateTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Warsaw",
  calendar: "iso8601",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23"
});

const dayMs = 24 * 60 * 60 * 1000;

export const pastBookingDateMessage = "Wybrany termin już minął. Wybierz przyszłą datę i godzinę.";

export function bookingToday(now = new Date()) {
  return warsawDateTime.format(now).slice(0, 10);
}

function localTimeAsUtc(value: Date) {
  return Date.parse(warsawDateTime.format(value).replace(" ", "T") + "Z");
}

/** Parse a booking in Warsaw time, even on a server or device in another time zone. */
export function bookingDateTime(date: unknown, time: unknown): Date | null {
  if (typeof date !== "string" || typeof time !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}(:\d{2})?$/.test(time)) return null;

  const clock = `${date}T${time.length === 5 ? time + ":00" : time}`;
  const wallTime = new Date(clock + "Z");
  if (!Number.isFinite(wallTime.getTime()) || wallTime.toISOString().slice(0, 19) !== clock) return null;

  // Warsaw may change offsets on this day. A skipped hour has no matching instant.
  // A repeated hour is interpreted as its first occurrence.
  const millis = wallTime.getTime();
  for (const sample of [millis - dayMs, millis + dayMs]) {
    const offset = localTimeAsUtc(new Date(sample)) - sample;
    const candidate = new Date(millis - offset);
    if (localTimeAsUtc(candidate) === millis) return candidate;
  }
  return null;
}

export function isPastBookingDate(date: unknown, time: unknown, now = Date.now()) {
  const when = bookingDateTime(date, time);
  return when !== null && when.getTime() <= now;
}

export function bookingScheduleChanged(date: unknown, time: unknown, previousDate: unknown, previousTime: unknown) {
  const clock = (value: unknown) => typeof value === "string" && value.length === 5 ? value + ":00" : value || "";
  return (date || "") !== (previousDate || "") || clock(time) !== clock(previousTime);
}
