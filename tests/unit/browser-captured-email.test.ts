import { beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";

const child = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: child.execFile }));

import { deliverCapturedEmails } from "../e2e/support/captured-email";

const databaseUrl = "postgresql://fixture:fixture-password@127.0.0.1:55432/nexus_test";
const guardedEnvironment = {
  NODE_ENV: "test" as const,
  DATABASE_URL: databaseUrl,
  NEXUS_TEST_DATABASE_URL: databaseUrl,
  NEXUS_E2E_MUTATIONS: "1",
  EMAIL_PROVIDER: "capture",
  EMAIL_QUEUE_KEY_ID: "guarded-test-key",
};

beforeEach(() => {
  child.execFile.mockReset().mockImplementation((
    _file: string,
    _args: readonly string[],
    _options: unknown,
    callback: (error: Error | null) => void,
  ) => callback(null));
});

describe("guarded browser capture delivery", () => {
  it("executes the real bounded worker with inherited guarded keys and no shell", async () => {
    await deliverCapturedEmails(guardedEnvironment);

    expect(child.execFile).toHaveBeenCalledOnce();
    const [file, args, options] = child.execFile.mock.calls[0]!;
    expect(file).toBe(process.execPath);
    expect(args).toEqual(["--import", "tsx", expect.stringMatching(/scripts[/\\]deliver-email\.ts$/), "--limit=100"]);
    expect(options).toMatchObject({ cwd: path.resolve(process.cwd()), env: guardedEnvironment, windowsHide: true, timeout: 30_000 });
    expect(options).not.toHaveProperty("shell");
    expect(options.env).not.toBe(guardedEnvironment);
  });

  it.each([
    { NEXUS_E2E_MUTATIONS: undefined },
    { NEXUS_E2E_MUTATIONS: "0" },
    { EMAIL_PROVIDER: "console" },
    { EMAIL_PROVIDER: "resend" },
    { DATABASE_URL: "postgresql://localhost/nexus" },
    { NEXUS_TEST_DATABASE_URL: undefined },
    { DATABASE_URL: "", NEXUS_TEST_DATABASE_URL: "" },
  ])("rejects an unguarded environment before starting a worker: %j", async (overrides) => {
    await expect(deliverCapturedEmails({ ...guardedEnvironment, ...overrides })).rejects.toThrow(/Browser email delivery requires/);
    expect(child.execFile).not.toHaveBeenCalled();
  });

  it.each([
    "postgresql://localhost/nexus",
    "postgresql://database.example/nexus_test",
    "postgresql://localhost.evil.example/nexus_test",
    "https://localhost/nexus_test",
    "postgresql://localhost/nexus_test?schema=retained",
    "postgresql://localhost/nexus_test?host=database.example",
    "postgresql://localhost/nexus_test#fragment",
    "not-a-url",
  ])("rejects unsafe database scope even when both URLs match: %s", async (url) => {
    await expect(deliverCapturedEmails({ ...guardedEnvironment, DATABASE_URL: url, NEXUS_TEST_DATABASE_URL: url })).rejects.toThrow(/exact loopback nexus_test/);
    expect(child.execFile).not.toHaveBeenCalled();
  });

  it.each(["localhost", "127.0.0.1", "[::1]"])("accepts the public schema on exact loopback host %s", async (hostname) => {
    const url = `postgresql://${hostname}:55432/nexus_test?schema=public`;
    await expect(deliverCapturedEmails({ ...guardedEnvironment, DATABASE_URL: url, NEXUS_TEST_DATABASE_URL: url })).resolves.toBeUndefined();
    expect(child.execFile).toHaveBeenCalledOnce();
  });

  it("reports worker failure without exposing child output", async () => {
    child.execFile.mockImplementationOnce((
      _file: string,
      _args: readonly string[],
      _options: unknown,
      callback: (error: Error | null) => void,
    ) => callback(new Error("private captured email details")));

    await expect(deliverCapturedEmails(guardedEnvironment)).rejects.toThrow("Guarded capture email delivery did not finish successfully.");
  });
});
