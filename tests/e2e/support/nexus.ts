import { expect, type Page, type TestInfo } from "@playwright/test";
import { deriveDeterministicDemoInvitationCode } from "../../../prisma/seed-helpers";
import { trustedBrowserHeaders } from "./request-trust";

export { trustedBrowserHeaders } from "./request-trust";

export const APP_ORIGIN = (process.env.NEXUS_E2E_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000")
  .replace(/\/$/, "");

export const DEMO_ACCOUNTS = {
  founder: { email: "founder@nexus.local", password: "NexusDemo123!", firstName: "Aravind", role: "USER" },
  engineer: { email: "engineer@nexus.local", password: "NexusDemo123!", firstName: "Dev", role: "USER" },
  designer: { email: "designer@nexus.local", password: "NexusDemo123!", firstName: "Sarah", role: "USER" },
  mentor: { email: "mentor@nexus.local", password: "NexusDemo123!", firstName: "Priya", role: "USER" },
  recruiter: { email: "recruiter@nexus.local", password: "NexusDemo123!", firstName: "Maya", role: "USER" },
  creator: { email: "creator@nexus.local", password: "NexusDemo123!", firstName: "Kabir", role: "USER" },
  privateCircleMember: { email: "vikram-singh@nexus.demo", password: "NexusDemo123!", firstName: "Vikram", role: "USER" },
  anonymousDeclineSender: { email: "rahul-bhat@nexus.demo", password: "NexusDemo123!", firstName: "Rahul", role: "USER" },
  anonymousDeclineRecipient: { email: "diya-chopra@nexus.demo", password: "NexusDemo123!", firstName: "Diya", role: "USER" },
  anonymousReportSender: { email: "leena-thomas@nexus.demo", password: "NexusDemo123!", firstName: "Leena", role: "USER" },
  anonymousReportRecipient: { email: "varun-arora@nexus.demo", password: "NexusDemo123!", firstName: "Varun", role: "USER" },
  anonymousMainSender: { email: "siddharth-jain@nexus.demo", password: "NexusDemo123!", firstName: "Siddharth", role: "USER" },
  anonymousMainRecipient: { email: "aisha-khan@nexus.demo", password: "NexusDemo123!", firstName: "Aisha", role: "USER" },
  anonymousBlockSender: { email: "ananya-desai@nexus.demo", password: "NexusDemo123!", firstName: "Ananya", role: "USER" },
  anonymousBlockRecipient: { email: "manav-gupta@nexus.demo", password: "NexusDemo123!", firstName: "Manav", role: "USER" },
  admin: { email: "admin@nexus.local", password: "NexusAdmin123!", firstName: "Kinlume", role: "ADMIN" },
} as const;

export type DemoAccountName = keyof typeof DEMO_ACCOUNTS;

type SessionUser = {
  id: string;
  email: string;
  role: "USER" | "MODERATOR" | "ADMIN";
  onboardingCompleted: boolean;
  profile?: { firstName?: string; lastName?: string } | null;
};

type ApiEnvelope<T> = { data: T };

async function normalizeSecureSessionCookieForHttp(page: Page, setCookieHeaders: readonly string[]): Promise<void> {
  if (new URL(APP_ORIGIN).protocol !== "http:") return;
  const sessionHeader = setCookieHeaders.find((header) => /^nexus_session=/i.test(header.trim()));
  expect(sessionHeader, "Login should issue the nexus_session cookie").toBeTruthy();
  const token = sessionHeader?.match(/^nexus_session=([^;]+)/i)?.[1];
  expect(token, "The login session cookie should contain an opaque token").toBeTruthy();
  if (!sessionHeader || !token || !/;\s*secure(?:;|$)/i.test(sessionHeader)) return;

  const sameSite = /;\s*samesite=strict(?:;|$)/i.test(sessionHeader)
    ? "Strict"
    : /;\s*samesite=none(?:;|$)/i.test(sessionHeader)
      ? "None"
      : "Lax";

  await page.context().clearCookies({ name: "nexus_session" });
  await page.context().addCookies([{
    name: "nexus_session",
    value: token,
    url: `${APP_ORIGIN}/`,
    httpOnly: /;\s*httponly(?:;|$)/i.test(sessionHeader),
    secure: false,
    sameSite,
  }]);

  const normalized = (await page.context().cookies(APP_ORIGIN))
    .find((cookie) => cookie.name === "nexus_session");
  expect(normalized?.secure, "Playwright's local HTTP session cookie should be normalized only in the test context").toBe(false);
}

async function expectAuthenticatedSession(page: Page, accountName: DemoAccountName): Promise<void> {
  const account = DEMO_ACCOUNTS[accountName];
  const response = await page.request.get(appUrl("/api/auth/session"));
  expect(response, `Seeded ${accountName} session should persist after login`).toBeOK();
  const payload = (await response.json()) as ApiEnvelope<{ authenticated: boolean; user: SessionUser | null }>;
  expect(payload.data.authenticated).toBe(true);
  expect(payload.data.user).toMatchObject({ email: account.email, role: account.role });
}

export function appUrl(path: string): string {
  return new URL(path, `${APP_ORIGIN}/`).toString();
}

function guardedLaunchInvitationCode(): string {
  const secret = process.env.LAUNCH_INVITATION_HMAC_SECRET;
  if (!secret) throw new Error("The guarded browser environment must provide LAUNCH_INVITATION_HMAC_SECRET.");
  return deriveDeterministicDemoInvitationCode(secret, "guarded-signup");
}

export async function openInvitedSignup(page: Page, referralCode?: string): Promise<void> {
  const url = new URL("/signup", `${APP_ORIGIN}/`);
  url.searchParams.set("invite", guardedLaunchInvitationCode());
  if (referralCode) url.searchParams.set("ref", referralCode);
  await page.goto(url.toString());
  await page.waitForURL((current) => current.pathname === "/signup" && !current.searchParams.has("invite"));
}

export async function openCrossSiteInvitedSignup(page: Page, referralCode?: string): Promise<void> {
  const url = new URL("/signup", `${APP_ORIGIN}/`);
  url.searchParams.set("invite", guardedLaunchInvitationCode());
  if (referralCode) url.searchParams.set("ref", referralCode);
  const html = `<!doctype html><html lang="en"><body><a href="${url.toString().replaceAll("&", "&amp;")}">Open Kinlume invitation</a></body></html>`;
  await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await page.getByRole("link", { name: "Open Kinlume invitation", exact: true }).click();
  await page.waitForURL((current) => current.pathname === "/signup" && !current.searchParams.has("invite"));
}

export function isolatedClientIp(testInfo: TestInfo, identity: string): string {
  const key = `${process.pid}:${testInfo.project.name}:${testInfo.titlePath.join("/")}:${identity}:${testInfo.retry}:${testInfo.workerIndex}`;
  const hash = [...key].reduce((total, character) => (total * 31 + character.charCodeAt(0)) >>> 0, 17);
  return `198.51.100.${(hash % 253) + 1}`;
}

export async function loginViaApi(
  page: Page,
  accountName: DemoAccountName,
  testInfo: TestInfo,
): Promise<SessionUser> {
  const account = DEMO_ACCOUNTS[accountName];
  const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, accountName), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers);
  await page.goto(appUrl("/login"));

  const response = await page.request.post(appUrl("/api/auth/login"), {
    data: { email: account.email, password: account.password },
    headers: {
      origin: APP_ORIGIN,
      ...headers,
    },
  });

  expect(response, `Seeded ${accountName} account should authenticate`).toBeOK();
  const payload = (await response.json()) as ApiEnvelope<{ user: SessionUser }>;
  expect(payload.data.user.email).toBe(account.email);
  expect(payload.data.user.role).toBe(account.role);
  const setCookieHeaders = response.headersArray()
    .filter((header) => header.name.toLowerCase() === "set-cookie")
    .map((header) => header.value);
  await normalizeSecureSessionCookieForHttp(page, setCookieHeaders);
  await expectAuthenticatedSession(page, accountName);
  return payload.data.user;
}

export async function loginViaUi(page: Page, accountName: DemoAccountName): Promise<void> {
  const account = DEMO_ACCOUNTS[accountName];
  await page.goto(appUrl("/login"));
  await page.getByLabel("Email address").fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  const loginResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/auth/login") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Enter Kinlume" }).click();
  const loginResponse = await loginResponsePromise;
  expect(loginResponse.ok(), `UI login returned HTTP ${loginResponse.status()}`).toBe(true);
  await normalizeSecureSessionCookieForHttp(page, await loginResponse.headerValues("set-cookie"));
  await expectAuthenticatedSession(page, accountName);
  await page.waitForURL((url) => url.pathname === "/home");
}

export async function apiData<T>(response: Awaited<ReturnType<Page["request"]["get"]>>): Promise<T> {
  expect(response).toBeOK();
  const payload = (await response.json()) as ApiEnvelope<T>;
  return payload.data;
}
