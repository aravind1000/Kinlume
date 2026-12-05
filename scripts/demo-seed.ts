async function run(): Promise<void> {
  if (!process.argv.includes("--confirm-demo-data")) {
    console.error("Demo seeding deletes existing application data. Re-run with --confirm-demo-data only against a disposable development database.");
    process.exitCode = 1;
    return;
  }
  if (process.env.NODE_ENV === "production") {
    console.error("Demo seeding is disabled when NODE_ENV=production.");
    process.exitCode = 1;
    return;
  }

  // Keep Prisma out of the process until the destructive operation has been
  // acknowledged. This prevents even database/environment initialization on a
  // mistyped seed command.
  await import("../prisma/seed");
}

void run().catch((error: unknown) => {
  console.error(
    "Could not start the Kinlume demo seed",
    error instanceof Error ? (error.stack ?? error.message) : "unknown error",
  );
  process.exitCode = 1;
});
