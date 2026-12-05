import { loadEnvConfig } from "@next/env";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseServerEnv, serverEnvironmentFieldErrors } from "../src/lib/config/env";

type Dependencies = Readonly<{
  environment: () => NodeJS.ProcessEnv;
  write: (line: string) => void;
}>;

const defaults: Dependencies = {
  environment: () => {
    const mode = process.env.NODE_ENV ?? "development";
    Object.assign(process.env, { NODE_ENV: mode });
    let failed = false;
    loadEnvConfig(process.cwd(), mode === "development", { info() {}, error() { failed = true; } });
    if (failed) throw new Error("Environment files could not be loaded");
    return process.env;
  },
  write: (line) => process.stdout.write(`${line}\n`),
};

/** Offline only: no network, database, worker startup, mail or provider writes. */
export function checkIntegrations(args: readonly string[], dependencies: Dependencies = defaults): number {
  const help = "Usage: npm run integrations:check -- [--production]. Checks configuration only; never sends mail, calls AI, creates charges or starts workers. --production validates a copy of the loaded settings under production rules.";
  const write = (result: Record<string, unknown>) => dependencies.write(JSON.stringify({
    task: "integrations.check", externalServicesVerified: false, productionReady: false, readOnly: true, ...result,
  }));
  if (args.length === 1 && args[0] === "--help") { write({ code: "HELP", message: help }); return 0; }
  if (args.length > 1 || (args.length === 1 && args[0] !== "--production")) {
    write({ code: "ARGUMENTS_INVALID", message: help }); return 2;
  }
  let source: NodeJS.ProcessEnv;
  try { source = dependencies.environment(); } catch {
    write({ code: "ENVIRONMENT_UNREADABLE", message: "Check local environment file permissions. No settings or secrets are included in this output." });
    return 2;
  }
  const checkedSource: NodeJS.ProcessEnv = { ...source, ...(args[0] === "--production" ? { NODE_ENV: "production" } : {}) };
  try {
    const env = parseServerEnv(checkedSource);
    const localOrigin = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(env.NEXT_PUBLIC_APP_URL).hostname);
    const localProviders = [
      env.EMAIL_PROVIDER === "console" || env.EMAIL_PROVIDER === "capture" ? "email" : null,
      env.PAYMENT_PROVIDER === "mock" ? "payments" : null,
      env.AI_PROVIDER === "mock" ? "ai" : null,
      env.STORAGE_PROVIDER === "local" ? "storage" : null,
      env.MODERATION_PROVIDER === "deterministic" ? "moderation" : null,
    ].filter((provider): provider is string => provider !== null);
    write({
      code: "CONFIGURATION_VALID", configurationValid: true, environment: env.NODE_ENV,
      appLinks: localOrigin ? "LOCAL_COMPUTER_ONLY" : "PUBLIC_ORIGIN_CONFIGURED",
      providers: { email: env.EMAIL_PROVIDER, payments: env.PAYMENT_PROVIDER, ai: env.AI_PROVIDER, storage: env.STORAGE_PROVIDER, moderation: env.MODERATION_PROVIDER },
      localProviders,
      warnings: [
        ...(localOrigin ? ["Localhost email links cannot serve public users."] : []),
        ...(!env.EMAIL_QUEUE_KEY_ID || !env.EMAIL_QUEUE_ENCRYPTION_KEY ? ["Persistent email queue keys are missing. Run the development secret bootstrap locally; inject stable keys in production."] : []),
        ...(env.EMAIL_PROVIDER === "smtp" ? ["SMTP acceptance is not proof of inbox delivery. Sender reputation and recipient filtering still apply."] : []),
        ...(!env.AI_EXTERNAL_PRIVATE_CONTENT ? ["Private-content AI tasks deliberately use local fallback; external private-content sharing is disabled."] : []),
        "Configuration validation does not prove live provider access, worker health, checkout, delivery or deployment readiness.",
      ],
      nextSteps: {
        email: "npm run email:verify (SMTP authentication only); start npm run email:work after reviewing the queue and sender settings",
        payments: "npm run payment:verify (read-only); complete sandbox checkout/webhooks before opting into npm run billing:work -- --apply",
        ai: "npm run ai:verify -- --send-test (explicit opt-in synthetic request; consumes provider quota)",
        guide: "docs/integrations.md",
      },
    });
    return 0;
  } catch {
    // Human-readable enum errors can contain rejected input. Use schema paths only.
    let fields: string[] = [];
    try { fields = serverEnvironmentFieldErrors(checkedSource); } catch { /* A schema failure stays generic. */ }
    write({ code: "CONFIGURATION_INVALID", configurationValid: false, fields, message: "Correct the listed settings in .env using docs/integrations.md. Values are intentionally omitted." });
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = checkIntegrations(process.argv.slice(2));
}
