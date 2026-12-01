import type { Metadata, Viewport } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { WorkspaceCacheProvider } from "@/app/_components/workspace-cache-provider";

import "./globals.css";
import "./workspace-design.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Leave Approval Workspace",
  description:
    "Staff leave, timed-excuse approvals and coverage planning workspace.",
  icons: {
    apple: "/brand/calendar-mark.svg",
    icon: [{ type: "image/svg+xml", url: "/brand/calendar-mark.svg" }],
  },
  robots: {
    follow: false,
    index: false,
    nocache: true,
    googleBot: {
      follow: false,
      index: false,
      noarchive: true,
      noimageindex: true,
      nosnippet: true,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  noStore();
  return (
    <html lang="en" dir="ltr">
      <body>
        <WorkspaceCacheProvider>{children}</WorkspaceCacheProvider>
      </body>
    </html>
  );
}
