import type { Page } from "@playwright/test";

export type CspViolation = Readonly<{
  blockedURI: string;
  directive: string;
  sourceFile: string;
}>;

export async function installCspRecorder(
  page: Page,
  { darkTheme = false }: { darkTheme?: boolean } = {},
): Promise<CspViolation[]> {
  const violations: CspViolation[] = [];
  await page.exposeFunction("__recordNexionCspViolation", (violation: CspViolation) => {
    violations.push(violation);
  });
  await page.addInitScript(({ useDarkTheme }) => {
    type RecorderWindow = typeof window & {
      __recordNexionCspViolation?: (violation: CspViolation) => Promise<void>;
    };
    document.addEventListener("securitypolicyviolation", (event) => {
      void (window as RecorderWindow).__recordNexionCspViolation?.({
        blockedURI: event.blockedURI,
        directive: event.effectiveDirective,
        sourceFile: event.sourceFile,
      });
    });
    if (useDarkTheme) window.localStorage.setItem("nexus-theme", "dark");
  }, { useDarkTheme: darkTheme });
  return violations;
}
