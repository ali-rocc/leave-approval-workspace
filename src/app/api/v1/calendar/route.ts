import { getCalendarAccessScope } from "@/lib/auth/calendar-access";
import { privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { getCalendarEvents } from "@/lib/database/calendar-repository";
import { filterCalendarEventsForScope } from "@/lib/domain/calendar-access";
import { calendarRangeSchema } from "@/lib/domain/calendar";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = await requireApiSession(request);
  if (session instanceof Response) {
    return session;
  }

  const url = new URL(request.url);
  const parsed = calendarRangeSchema.safeParse({
    start: url.searchParams.get("start"),
    end: url.searchParams.get("end"),
  });

  if (!parsed.success) {
    return privateJsonResponse(
      {
        error: {
          code: "INVALID_RANGE",
          message: "A valid start and end date are required",
          details: parsed.error.issues.map((issue) => ({
            field: issue.path.join(".") || "$",
            message: issue.message,
          })),
        },
      },
      { status: 422 },
    );
  }

  const database = await getDatabase();
  const accessScope = await getCalendarAccessScope(database, session.user);
  const storedEvents = await getCalendarEvents(
    database,
    parsed.data.start,
    parsed.data.end,
  );
  const events = filterCalendarEventsForScope(storedEvents, accessScope).map(
    (event) =>
      session.user.role === "director"
        ? event
        : { ...event, scheduleSourceNote: null },
  );

  return privateJsonResponse({
    data: {
      events,
      range: parsed.data,
    },
  });
}
