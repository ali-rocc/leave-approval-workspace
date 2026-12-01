import { AccountClient } from "@/app/account/account-client";
import { requirePageSession } from "@/lib/auth/server";
import { getCalendarSettings } from "@/lib/database/calendar-repository";
import { getDatabase } from "@/lib/database/client";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const session = await requirePageSession(undefined, "/account");
  const settings = await getCalendarSettings(await getDatabase());

  return (
    <AccountClient
      clinicName={settings.general.clinicName}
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
