import { ExcuseBalanceWorkspace } from "@/app/excuse-balances/excuse-balance-workspace";
import { requirePageSession } from "@/lib/auth/server";
import { getCalendarSettings } from "@/lib/database/calendar-repository";
import { getDatabase } from "@/lib/database/client";

export const dynamic = "force-dynamic";

export default async function ExcuseBalancesPage() {
  const session = await requirePageSession(
    ["viewer", "manager", "hr_manager", "director"],
    "/excuse-balances",
  );
  const settings = await getCalendarSettings(await getDatabase());

  return (
    <ExcuseBalanceWorkspace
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
