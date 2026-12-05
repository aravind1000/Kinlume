import type { Metadata } from "next";
import { NotificationUnsubscribe } from "@/components/nexus/notification-unsubscribe";

export const metadata: Metadata = {
  title: "Email preferences",
  referrer: "no-referrer",
  robots: { index: false, follow: false, nocache: true },
};

export default function NotificationUnsubscribePage() {
  return <NotificationUnsubscribe />;
}
