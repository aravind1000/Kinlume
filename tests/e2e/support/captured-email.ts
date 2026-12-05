import { execFile } from "node:child_process";
import path from "node:path";

// The guarded browser harness launches Playwright with the repository as cwd.
// Avoid import.meta: Playwright loads this helper through CommonJS on Windows.
const applicationRoot = path.resolve(process.cwd());
const deliveryScript = path.join(applicationRoot, "scripts", "deliver-email.ts");

function assertCapturedEmailEnvironment(environment: NodeJS.ProcessEnv): void {
  if (environment.NEXUS_E2E_MUTATIONS !== "1" || environment.EMAIL_PROVIDER !== "capture") {
    throw new Error("Browser email delivery requires the guarded mutation lane and capture provider.");
  }
  const databaseUrl = environment.NEXUS_TEST_DATABASE_URL;
  if (!databaseUrl || environment.DATABASE_URL !== databaseUrl) {
    throw new Error("Browser email delivery requires matching disposable database URLs.");
  }
  let database: URL;
  try {
    database = new URL(databaseUrl);
  } catch {
    throw new Error("Browser email delivery requires the exact loopback nexus_test database.");
  }
  const query = [...database.searchParams];
  if (!["postgres:", "postgresql:"].includes(database.protocol)
    || !["localhost", "127.0.0.1", "[::1]"].includes(database.hostname)
    || database.pathname !== "/nexus_test"
    || database.hash
    || (query.length !== 0 && !(query.length === 1 && query[0]?.[0] === "schema" && query[0]?.[1] === "public"))) {
    throw new Error("Browser email delivery requires the exact loopback nexus_test database.");
  }
}

export async function deliverCapturedEmails(environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  const childEnvironment = { ...environment };
  assertCapturedEmailEnvironment(childEnvironment);
  await new Promise<void>((resolve, reject) => {
    execFile(process.execPath, ["--import", "tsx", deliveryScript, "--limit=100"], {
      cwd: applicationRoot,
      env: childEnvironment,
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    }, (error) => {
      // Child output may contain captured email details. Keep failures bounded
      // to the command result instead of echoing that output into test reports.
      if (error) reject(new Error("Guarded capture email delivery did not finish successfully."));
      else resolve();
    });
  });
}
