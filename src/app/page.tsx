import { CalendarWorkspace } from "@/app/calendar-workspace";
import { redirect } from "next/navigation";
import { getCalendarAccessScope } from "@/lib/auth/calendar-access";
import { requirePageSession } from "@/lib/auth/server";
import {
  getCalendarEvents,
  getCalendarSettings,
} from "@/lib/database/calendar-repository";
import { getDatabase } from "@/lib/database/client";
import { readBatch } from "@/lib/database/read-batch";
import {
  calendarSettingsForUser,
  filterCalendarEventsForScope,
} from "@/lib/domain/calendar-access";

export const dynamic = "force-dynamic";

function formatRiyadhDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function gridRange(month: string, weekStartsOn: 0 | 1 | 6) {
  const first = new Date(`${month}T00:00:00Z`);
  const startOffset = (first.getUTCDay() - weekStartsOn + 7) % 7;
  const start = addDays(month, -startOffset);
  return { start, end: addDays(start, 41) };
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ settings?: string | string[] }>;
}) {
  const session = await requirePageSession();
  const requestedSettings = (await searchParams).settings;
  const requestedSettingsValue = Array.isArray(requestedSettings)
    ? requestedSettings[0]
    : requestedSettings;
  if (
    session.user.role === "director" &&
    requestedSettingsValue === "annual_leave"
  ) {
    redirect("/annual-leave");
  }
  if (session.user.role === "director" && requestedSettingsValue === "1")
    redirect("/settings");
  const database = await getDatabase();
  const [accessScope, storedSettings] = await readBatch([
    () => getCalendarAccessScope(database, session.user),
    () => getCalendarSettings(database),
  ]);
  const settings = calendarSettingsForUser(
    storedSettings,
    accessScope,
    session.user,
  );
  const today = formatRiyadhDate(new Date());
  const month = `${today.slice(0, 7)}-01`;
  const range = gridRange(month, settings.general.weekStartsOn);
  const events = filterCalendarEventsForScope(
    await getCalendarEvents(database, range.start, range.end),
    accessScope,
  ).map((event) =>
    session.user.role === "director"
      ? event
      : { ...event, scheduleSourceNote: null },
  );

  return (
    <CalendarWorkspace
      initialEvents={events}
      initialMonth={month}
      initialSettings={settings}
      today={today}
      currentUser={session.user}
      openSettingsOnLoad={
        session.user.role === "director" && requestedSettingsValue === "1"
      }
    />
  );
}
