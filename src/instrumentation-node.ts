import { getEnv } from "@/lib/config/env";
import { logger } from "@/lib/logging/logger";
import { initializeTelemetry, shutdownTelemetry } from "@/lib/observability";

export function registerNodeRuntime(): void {
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  let env: ReturnType<typeof getEnv>;
  try {
    env = getEnv();
  } catch (error) {
    // Throwing from the instrumentation hook can leave the standalone server
    // process alive without a listening socket. Exit explicitly so supervisors
    // can restart a corrected deployment instead of retaining a wedged process.
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "error",
      message: "runtime.config.invalid",
      error: {
        message: error instanceof Error ? error.message : "Invalid server environment",
      },
    }));
    process.exit(1);
  }

  logger.info("runtime.config.valid", {
    environment: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
  });
  initializeTelemetry();
  process.once("SIGTERM", () => { void shutdownTelemetry(); });
  process.once("SIGINT", () => { void shutdownTelemetry(); });

  if (env.NODE_ENV !== "production") return;
  const developmentProviders = [
    env.AI_PROVIDER === "mock" ? "ai" : null,
    env.EMAIL_PROVIDER !== "http" && env.EMAIL_PROVIDER !== "smtp" ? "email" : null,
    env.PAYMENT_PROVIDER === "mock" ? "payment" : null,
    env.STORAGE_PROVIDER === "local" ? "storage" : null,
    env.RATE_LIMIT_PROVIDER === "memory" ? "rate-limit" : null,
  ].filter((provider): provider is string => provider !== null);
  if (developmentProviders.length > 0) {
    logger.warn("runtime.config.insecure_provider_override", { providers: developmentProviders });
  }
}
