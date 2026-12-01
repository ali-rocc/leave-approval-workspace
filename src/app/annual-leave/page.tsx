import { AnnualLeaveWorkspace } from "@/app/annual-leave/annual-leave-workspace";
import { requirePageSession } from "@/lib/auth/server";
import { getCalendarSettings } from "@/lib/database/calendar-repository";
import { getDatabase } from "@/lib/database/client";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";

export const dynamic = "force-dynamic";

export default async function AnnualLeavePage() {
  const session = await requirePageSession(
    ["viewer", "manager", "hr_manager", "director"],
    "/annual-leave",
  );
  const settings = await getCalendarSettings(await getDatabase());

  return (
    <AnnualLeaveWorkspace
      serviceLeaveEnabled={isServiceLeaveEnabled()}
      clinicName={settings.general.clinicName}
      departments={settings.departments}
      user={{
        id: session.user.id,
        email: session.user.email,
        name: session.user.displayName,
        role: session.user.role,
        mustChangePassword: session.user.mustChangePassword,
      }}
    />
  );
}
