import type { Metadata } from "next";

import { ConfirmEmailClient } from "@/app/confirm-email/confirm-email-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Confirm email | Leave Approval Workspace",
  referrer: "no-referrer",
  robots: {
    index: false,
    follow: false,
    noarchive: true,
    nosnippet: true,
    noimageindex: true,
  },
};

export default function ConfirmEmailPage() {
  return <ConfirmEmailClient />;
}
