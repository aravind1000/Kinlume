import { describe, expect, it, vi } from "vitest";
import { executeEmailVerificationCommand, type EmailVerificationCommandDependencies } from "../../scripts/verify-email-provider";
import { EmailProviderError, type EmailProvider, type EmailProviderErrorCode } from "@/server/providers/email-contract";

function dependencies() {
  const lines: string[] = [];
  const listeners = new Map<"SIGINT" | "SIGTERM", () => void>();
  const provider = {
    name: "smtp",
    supportsIdempotentSend: false,
    send: vi.fn<EmailProvider["send"]>(),
    verify: vi.fn<NonNullable<EmailProvider["verify"]>>().mockResolvedValue(undefined),
  };
  const deps = {
    provider,
    lines,
    listeners,
    getProvider: vi.fn<EmailVerificationCommandDependencies["getProvider"]>(() => provider),
    writeLine: vi.fn((line: string) => { lines.push(line); }),
    signalSource: {
      once: vi.fn((signal: "SIGINT" | "SIGTERM", listener: () => void) => { listeners.set(signal, listener); }),
      off: vi.fn((signal: "SIGINT" | "SIGTERM", listener: () => void) => {
        if (listeners.get(signal) === listener) listeners.delete(signal);
      }),
    },
  } satisfies EmailVerificationCommandDependencies & Record<string, unknown>;
  return deps;
}

describe("SMTP verification command", () => {
  it("verifies connectivity/authentication without sending an email", async () => {
    const deps = dependencies();
    expect(await executeEmailVerificationCommand([], deps)).toBe(0);
    expect(deps.getProvider).toHaveBeenCalledOnce();
    expect(deps.provider.verify).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
    expect(deps.provider.send).not.toHaveBeenCalled();
    expect(deps.lines).toHaveLength(1);
    expect(JSON.parse(deps.lines[0]!)).toEqual({
      task: "email.verify",
      provider: "smtp",
      healthy: true,
      verified: true,
      emailSent: false,
      exitCode: 0,
      code: "VERIFIED",
      message: "SMTP connectivity and authentication succeeded. No email was sent; inbox delivery has not been tested.",
    });
    expect(deps.listeners.size).toBe(0);
    expect(deps.signalSource.off).toHaveBeenCalledTimes(2);
  });

  it("shows help without loading configuration, checking a provider, or claiming verification", async () => {
    const deps = dependencies();
    expect(await executeEmailVerificationCommand(["--help"], deps)).toBe(0);
    expect(deps.getProvider).not.toHaveBeenCalled();
    expect(deps.signalSource.once).not.toHaveBeenCalled();
    expect(deps.provider.verify).not.toHaveBeenCalled();
    expect(deps.provider.send).not.toHaveBeenCalled();
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ task: "email.verify", code: "HELP", healthy: false, verified: false, emailSent: false, exitCode: 0 });
  });

  it.each([["--send"], ["private@example.com"], ["--password=sentinel"], ["--help", "--send"], ["--limit=1"]])(
    "rejects arguments before loading any provider without echoing their values: %j", async (...args) => {
      const deps = dependencies();
      expect(await executeEmailVerificationCommand(args, deps)).toBe(2);
      expect(deps.getProvider).not.toHaveBeenCalled();
      expect(deps.provider.verify).not.toHaveBeenCalled();
      expect(deps.provider.send).not.toHaveBeenCalled();
      expect(deps.listeners.size).toBe(0);
      expect(deps.lines).toHaveLength(1);
      expect(deps.lines[0]).not.toMatch(/sentinel|private@example\.com/);
      expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "ARGUMENTS_INVALID", healthy: false, verified: false, emailSent: false, exitCode: 2 });
    },
  );

  it("redacts configuration exceptions", async () => {
    const deps = dependencies();
    deps.getProvider.mockImplementation(() => { throw new Error("SMTP_PASSWORD=sentinel-password; user=private@example.com"); });
    expect(await executeEmailVerificationCommand([], deps)).toBe(2);
    expect(deps.lines).toHaveLength(1);
    expect(deps.lines[0]).not.toMatch(/sentinel|private@example\.com|SMTP_PASSWORD/);
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "CONFIGURATION_INVALID", healthy: false, verified: false, emailSent: false, exitCode: 2 });
    expect(deps.provider.verify).not.toHaveBeenCalled();
    expect(deps.provider.send).not.toHaveBeenCalled();
    expect(deps.listeners.size).toBe(0);
  });

  it.each(["console", "capture", "http", "sentinel-secret-provider"])("does not call a non-SMTP provider's verify or send: %s", async (name) => {
    const deps = dependencies();
    deps.provider.name = name;
    expect(await executeEmailVerificationCommand([], deps)).toBe(2);
    expect(deps.provider.verify).not.toHaveBeenCalled();
    expect(deps.provider.send).not.toHaveBeenCalled();
    expect(deps.lines[0]).not.toContain("sentinel");
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "PROVIDER_UNSUPPORTED", healthy: false, verified: false, emailSent: false, exitCode: 2 });
    expect(JSON.parse(deps.lines[0]!)).not.toHaveProperty("provider");
    expect(deps.listeners.size).toBe(0);
  });

  it("fails closed when the SMTP provider has no verification implementation", async () => {
    const deps = dependencies();
    deps.getProvider.mockReturnValue({ name: "smtp", supportsIdempotentSend: false, send: deps.provider.send });
    expect(await executeEmailVerificationCommand([], deps)).toBe(2);
    expect(deps.provider.send).not.toHaveBeenCalled();
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "PROVIDER_UNSUPPORTED", healthy: false, verified: false, emailSent: false });
  });

  it.each<EmailProviderErrorCode>(["REJECTED", "TIMEOUT", "ABORTED", "TRANSPORT_ERROR", "RATE_LIMITED", "UNAVAILABLE", "INVALID_RESPONSE"])(
    "maps provider %s failures to fixed safe messages", async (code) => {
      const deps = dependencies();
      deps.provider.verify.mockRejectedValue(new EmailProviderError(code, true, "sentinel credential private@example.com"));
      expect(await executeEmailVerificationCommand([], deps)).toBe(1);
      expect(deps.lines).toHaveLength(1);
      expect(deps.lines[0]).not.toMatch(/sentinel|private@example\.com/);
      expect(JSON.parse(deps.lines[0]!)).toMatchObject({ provider: "smtp", code, healthy: false, verified: false, emailSent: false, exitCode: 1 });
      expect(deps.provider.send).not.toHaveBeenCalled();
      expect(deps.listeners.size).toBe(0);
    },
  );

  it("redacts unknown exceptions, plain objects, and malformed provider error codes", async () => {
    const malformed = new EmailProviderError("REJECTED", false, "sentinel");
    Object.defineProperty(malformed, "code", { value: "sentinel" });
    const getterFailure = new EmailProviderError("REJECTED", false, "sentinel");
    Object.defineProperty(getterFailure, "code", { get: () => { throw new Error("sentinel"); } });
    for (const failure of [new Error("sentinel secret"), { code: "REJECTED", response: "sentinel" }, malformed, getterFailure]) {
      const deps = dependencies();
      deps.provider.verify.mockRejectedValue(failure);
      expect(await executeEmailVerificationCommand([], deps)).toBe(1);
      expect(deps.lines).toHaveLength(1);
      expect(deps.lines[0]).not.toContain("sentinel");
      expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "VERIFICATION_FAILED", provider: "smtp", emailSent: false, healthy: false });
    }
  });

  it.each(["SIGINT", "SIGTERM"] as const)("aborts a pending check on %s and detaches signal handlers", async (signalName) => {
    const deps = dependencies();
    let rejectPending!: (error: unknown) => void;
    deps.provider.verify.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectPending = reject; }));
    const running = executeEmailVerificationCommand([], deps);
    await vi.waitFor(() => expect(deps.provider.verify).toHaveBeenCalledOnce());
    const signal = deps.provider.verify.mock.calls[0]![0]!;
    deps.listeners.get(signalName)!();
    expect(signal.aborted).toBe(true);
    const expectedExit = signalName === "SIGINT" ? 130 : 143;
    expect(await running).toBe(expectedExit);
    expect(deps.lines).toHaveLength(1);
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "ABORTED", provider: "smtp", healthy: false, verified: false, emailSent: false, exitCode: expectedExit, signal: signalName });
    expect(deps.listeners.size).toBe(0);
    expect(deps.provider.send).not.toHaveBeenCalled();
    // A provider that rejects after cancellation cannot cause another summary
    // or an unhandled rejection containing private server response details.
    rejectPending(new Error("sentinel late response"));
    await Promise.resolve();
    expect(deps.lines).toHaveLength(1);
  });

  it("does not verify a provider that loads after cancellation", async () => {
    const deps = dependencies();
    let resolveProvider!: (provider: EmailProvider) => void;
    deps.getProvider.mockImplementation(() => new Promise<EmailProvider>((resolve) => { resolveProvider = resolve; }));
    const running = executeEmailVerificationCommand([], deps);
    await vi.waitFor(() => expect(deps.getProvider).toHaveBeenCalledOnce());
    deps.listeners.get("SIGINT")!();
    expect(await running).toBe(130);
    resolveProvider(deps.provider);
    await Promise.resolve();
    expect(deps.provider.verify).not.toHaveBeenCalled();
    expect(deps.provider.send).not.toHaveBeenCalled();
    expect(deps.lines).toHaveLength(1);
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "ABORTED", healthy: false, verified: false, emailSent: false, exitCode: 130 });
    expect(deps.listeners.size).toBe(0);
  });

  it("cleans up a partially installed signal handler without exposing the failure", async () => {
    const deps = dependencies();
    deps.signalSource.once.mockImplementation((signal, listener) => {
      if (signal === "SIGTERM") throw new Error("sentinel signal failure");
      deps.listeners.set(signal, listener);
    });
    expect(await executeEmailVerificationCommand([], deps)).toBe(1);
    expect(deps.getProvider).not.toHaveBeenCalled();
    expect(deps.lines[0]).not.toContain("sentinel");
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ code: "SIGNAL_HANDLER_FAILURE", healthy: false, verified: false, emailSent: false });
    expect(deps.listeners.size).toBe(0);
  });
});
