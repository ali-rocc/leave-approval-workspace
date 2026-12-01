import { requirePageSession } from "@/lib/auth/server";
import { getCalendarSettings } from "@/lib/database/calendar-repository";
import { getDatabase } from "@/lib/database/client";
import { PeopleWorkspace } from "./people-workspace";

export const dynamic = "force-dynamic";

export default async function PeoplePage() {
  const session = await requirePageSession(
    ["hr_manager", "director"],
    "/people",
  );
  const settings = await getCalendarSettings(await getDatabase());
  return (
    <PeopleWorkspace
      currentUser={session.user}
      clinicName={settings.general.clinicName}
      departments={settings.departments}
    />
  );
}
