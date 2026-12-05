import { expect, type Locator, type Page } from "@playwright/test";

/** Use the same responsive header controls a member can see. */
export async function conversationAction(page: Page, name: string) {
  const direct = page.locator(".chat-header").getByRole("button", { name, exact: true });
  if (await direct.isVisible()) {
    await direct.click();
    return direct;
  }
  const trigger = page.getByRole("button", { name: "More conversation actions", exact: true });
  await trigger.click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  return trigger;
}

export async function messageAction(page: Page, row: Locator, name: string) {
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await row.getByRole("button", { name: "Message actions", exact: true }).click();
  const action = page.getByRole("menuitem", { name, exact: true });
  await expect(action).toBeVisible();
  await action.click();
}
