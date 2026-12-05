export const NEXION_NOTIFICATIONS_CHANGED_EVENT = "nexion:notifications-changed";
export const NEXION_MESSAGES_CHANGED_EVENT = "nexion:messages-changed";

export function dispatchMessagesChanged(): void {
  window.dispatchEvent(new Event(NEXION_MESSAGES_CHANGED_EVENT));
}

export function dispatchNotificationsChanged(): void {
  window.dispatchEvent(new Event(NEXION_NOTIFICATIONS_CHANGED_EVENT));
}
