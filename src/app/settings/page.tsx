import { redirect } from "next/navigation";
import { CalendarWorkspace, type SettingsTab } from "@/app/calendar-workspace";
import { requirePageSession } from "@/lib/auth/server";
import { getCalendarSettings } from "@/lib/database/calendar-repository";
import { getDatabase } from "@/lib/database/client";
import { riyadhToday } from "@/lib/domain/service-leave";

export const dynamic = "force-dynamic";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ section?: string | string[] }>;
}) {
  const session = await requirePageSession(["director"], "/settings");
  const params = await searchParams;
  const section = Array.isArray(params.section)
    ? params.section[0]
    : params.section;
  if (section === "employees") redirect("/people");
  const allowed = [
    "general",
    "categories",
    "limits",
    "schedules",
    "workflow",
    "users",
  ];
  const selected = (
    allowed.includes(section ?? "") ? section : "general"
  ) as SettingsTab;
  const settings = await getCalendarSettings(await getDatabase());
  const today = riyadhToday();
  return (
    <CalendarWorkspace
      key={selected}
      initialEvents={[]}
      initialMonth={`${today.slice(0, 7)}-01`}
      initialSettings={settings}
      today={today}
      currentUser={session.user}
      initialSettingsTab={selected}
      settingsPage
    />
  );
}
