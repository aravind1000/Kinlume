type LayoutSession = {
  userId: string;
  role: "USER";
  legalAcceptanceCurrent: boolean;
  emailVerified: boolean;
  onboardingCompleted: boolean;
};

const auth = vi.hoisted(() => ({
  session: null as LayoutSession | null,
}));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((pathname: string) => {
    throw new Error(`NEXT_REDIRECT:${pathname}`);
  }),
}));

vi.mock("@/lib/auth/session", () => ({
  getServerSession: vi.fn(async () => auth.session),
}));

vi.mock("next/navigation", () => ({ redirect: navigation.redirect }));
vi.mock("@/components/nexus/brand", () => ({ NexusMark: () => null }));
vi.mock("@/components/nexus/app-shell", () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/nexus/verify-email", () => ({ VerifyEmail: () => null }));

import AuthLayout from "@/app/(auth)/layout";
import RecoveryLayout from "@/app/(recovery)/layout";
import { AuthShell } from "@/components/nexus/auth-shell";
import { getServerSession } from "@/lib/auth/session";
import LegalLayout from "@/app/(legal)/layout";
import OnboardingLayout from "@/app/(onboarding)/layout";
import ProductLayout from "@/app/(product)/layout";
import VerifyEmailPage from "@/app/verify-email/page";

const pendingLegal: LayoutSession = {
  userId: "member-1",
  role: "USER",
  legalAcceptanceCurrent: false,
  emailVerified: false,
  onboardingCompleted: false,
};

async function expectRedirect(
  layout: (props: { children: React.ReactNode }) => Promise<React.ReactNode>,
  pathname: string,
) {
  await expect(layout({ children: null })).rejects.toThrow(`NEXT_REDIRECT:${pathname}`);
}

beforeEach(() => {
  auth.session = null;
  navigation.redirect.mockClear();
  vi.mocked(getServerSession).mockClear();
});

it.each([
  null,
  pendingLegal,
  { ...pendingLegal, legalAcceptanceCurrent: true },
  { ...pendingLegal, legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true },
])("keeps token-based password recovery accessible regardless of the browser session: %j", (session) => {
  auth.session = session;
  const rendered = RecoveryLayout({ children: "password-reset-form" });
  expect(rendered.type).toBe(AuthShell);
  expect(rendered.props.children).toBe("password-reset-form");
  expect(getServerSession).not.toHaveBeenCalled();
  expect(navigation.redirect).not.toHaveBeenCalled();
});

it("routes a pending-legal member away from authentication pages", async () => {
  auth.session = pendingLegal;
  await expectRedirect(AuthLayout, "/legal-acceptance");
});

it("uses login, legal, then verification precedence around onboarding", async () => {
  await expectRedirect(OnboardingLayout, "/login");

  auth.session = pendingLegal;
  await expectRedirect(OnboardingLayout, "/legal-acceptance");

  auth.session = { ...pendingLegal, legalAcceptanceCurrent: true };
  await expectRedirect(OnboardingLayout, "/verify-email");
});

it("uses legal then verification precedence before entering the product", async () => {
  auth.session = pendingLegal;
  await expectRedirect(ProductLayout, "/legal-acceptance");

  auth.session = { ...pendingLegal, legalAcceptanceCurrent: true };
  await expectRedirect(ProductLayout, "/verify-email");
});

it("requires a persisted session before showing legal acceptance", async () => {
  await expectRedirect(LegalLayout, "/login");
});

it("allows a pending-legal member to reach legal acceptance", async () => {
  auth.session = pendingLegal;
  await expect(LegalLayout({ children: "acceptance-form" })).resolves.toBe("acceptance-form");
});

it.each([
  [{ ...pendingLegal, legalAcceptanceCurrent: true }, "/verify-email"],
  [{ ...pendingLegal, legalAcceptanceCurrent: true, emailVerified: true }, "/onboarding"],
  [{ ...pendingLegal, legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true }, "/home"],
] as const)("redirects an already-current member onward from legal acceptance", async (session, pathname) => {
  auth.session = session;
  await expectRedirect(LegalLayout, pathname);
});

it("preserves anonymous verification links but sends anonymous no-token visits to login", async () => {
  await expect(VerifyEmailPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT:/login");
  navigation.redirect.mockClear();
  await expect(VerifyEmailPage({ searchParams: Promise.resolve({ token: "verification-token" }) })).resolves.toBeTruthy();
  expect(navigation.redirect).not.toHaveBeenCalled();
});

it.each([
  [pendingLegal, "/legal-acceptance"],
  [{ ...pendingLegal, legalAcceptanceCurrent: true, emailVerified: true }, "/onboarding"],
  [{ ...pendingLegal, legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true }, "/home"],
] as const)("applies member-state precedence on a token-free verification route: %s", async (session, pathname) => {
  auth.session = session;
  await expect(VerifyEmailPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(`NEXT_REDIRECT:${pathname}`);
});

it.each([
  pendingLegal,
  { ...pendingLegal, legalAcceptanceCurrent: true },
  { ...pendingLegal, legalAcceptanceCurrent: true, emailVerified: true },
  { ...pendingLegal, legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true },
])("allows a supplied verification token before routing the existing session: %s", async (session) => {
  auth.session = session;
  await expect(VerifyEmailPage({ searchParams: Promise.resolve({ token: "verification-token" }) })).resolves.toBeTruthy();
  expect(navigation.redirect).not.toHaveBeenCalled();
});

it("allows only the current unverified member state to render resend controls", async () => {
  auth.session = { ...pendingLegal, legalAcceptanceCurrent: true };
  await expect(VerifyEmailPage({ searchParams: Promise.resolve({}) })).resolves.toBeTruthy();
  expect(navigation.redirect).not.toHaveBeenCalled();
});
