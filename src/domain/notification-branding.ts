type NotificationCopy = Readonly<{ type: string; title: string; body: string }>;

/**
 * Display compatibility for three historical, platform-owned notification
 * templates. Keep the exact legacy literals: they identify existing records,
 * not the current product name. Never rewrite arbitrary substrings, message
 * previews, or stored evidence; the member's original text stays unchanged.
 */
export function currentNotificationCopy(notification: NotificationCopy): Pick<NotificationCopy, "title" | "body"> {
  if (notification.type === "AI_RECOMMENDATION"
    && notification.title === "Anonymous NEXION introduction"
    && notification.body === "A private introduction is ready for your review.") {
    return { title: "Anonymous Kinlume introduction", body: notification.body };
  }

  if (notification.type === "CONNECTION_ACCEPTED"
    && notification.title === "Connection accepted"
    && notification.body === "Your NEXION introduction is ready.") {
    return { title: notification.title, body: "Your Kinlume introduction is ready." };
  }

  if (notification.type === "MESSAGE" && notification.title === "Your NEXION introduction") {
    return { title: "Your Kinlume introduction", body: notification.body };
  }

  return { title: notification.title, body: notification.body };
}
