import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/config/env";
import { getEmailProvider } from "@/server/providers/email";
import { SmtpEmailProvider } from "@/server/providers/smtp-email";

const transport = vi.hoisted(() => ({ sendMail: vi.fn(), verify: vi.fn(), close: vi.fn() }));
const factory = vi.hoisted(() => vi.fn(() => transport));
vi.mock("nodemailer", () => ({ createTransport: factory }));

const config = {
  host: "smtp.gmail.com", port: 587, user: "nexion.sender@gmail.com",
  password: "abcdefghijklmnop", from: "Kinlume <nexion.sender@gmail.com>", timeoutMs: 1000,
};
const message = {
  to: "recipient@example.com", subject: "Verify your account", text: "Private verification text",
  html: "<p>Private verification text</p>",
};
function options(signal = new AbortController().signal) { return { signal, idempotencyKey: "dispatch:1" }; }

describe("SMTP email provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transport.sendMail.mockImplementation(async (mail) => ({ messageId: mail.messageId, accepted: [message.to], rejected: [] }));
    transport.verify.mockResolvedValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    resetEnvForTests();
  });

  it("selects SMTP through the normal provider factory without a Resend API key", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "smtp");
    vi.stubEnv("SMTP_USER", config.user);
    vi.stubEnv("SMTP_PASSWORD", "abcd efgh ijkl mnop");
    vi.stubEnv("EMAIL_FROM", config.from);
    resetEnvForTests();
    const provider = getEmailProvider();
    expect(provider.name).toBe("smtp");
    expect(provider.supportsIdempotentSend).toBe(false);
    await provider.send(message, options());
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({
      auth: { user: config.user, pass: config.password },
    }));
  });

  it.each([587, 465])("requires verified TLS on port %i with logging and remote content disabled", async (port) => {
    await new SmtpEmailProvider({ ...config, port }).send(message, options());
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({
      host: config.host, port, secure: port === 465, requireTLS: port !== 465,
      ignoreTLS: false, opportunisticTLS: false, forceAuth: true,
      tls: { minVersion: "TLSv1.2", rejectUnauthorized: true, servername: config.host },
      logger: false, debug: false, transactionLog: false,
      disableFileAccess: true, disableUrlAccess: true,
      connectionTimeout: 1000, greetingTimeout: 1000, socketTimeout: 1000, dnsTimeout: 1000,
    }));
    expect(transport.close).toHaveBeenCalled();
  });

  it("sends one explicit envelope and stable content-independent Message-ID without claiming idempotency", async () => {
    const provider = new SmtpEmailProvider(config);
    const first = await provider.send(message, options());
    const retry = await provider.send({ ...message, text: "changed" }, options());
    const other = await provider.send(message, { ...options(), idempotencyKey: "dispatch:2" });
    expect(retry).toEqual(first);
    expect(other).not.toEqual(first);
    expect(first.messageId).toMatch(/^<nexion-[a-f0-9]{64}@gmail\.com>$/);
    expect(transport.sendMail).toHaveBeenCalledWith(expect.objectContaining({
      ...message,
      from: config.from, envelope: { from: config.user, to: [message.to] },
    }));
    expect(provider.supportsIdempotentSend).toBe(false);
  });

  it.each([
    { to: "recipient@example.com,other@example.com" },
    { to: "recipient@example.com\r\nBcc:other@example.com" },
    { subject: "hello\r\nBcc:other@example.com" },
    { text: { path: "C:/private-file" } },
    { html: { path: "https://private-file" } },
  ])("rejects invalid message fields before opening a transport: %j", async (replacement) => {
    const invalid = { ...message, ...replacement } as unknown as typeof message;
    await expect(new SmtpEmailProvider(config).send(invalid, options()))
      .rejects.toMatchObject({ code: "REJECTED", retryable: false });
    expect(factory).not.toHaveBeenCalled();
  });

  it.each([
    [{ responseCode: 421 }, "UNAVAILABLE", true],
    [{ responseCode: 450 }, "UNAVAILABLE", true],
    [{ responseCode: 454, code: "EAUTH" }, "UNAVAILABLE", true],
    [{ responseCode: 535, code: "EAUTH" }, "REJECTED", false],
    [{ responseCode: 550 }, "REJECTED", false],
    [{ responseCode: 550, response: "550 5.4.5 daily sending limit" }, "RATE_LIMITED", true],
    [{ code: "EAUTH" }, "REJECTED", false],
    [{ code: "ETLS" }, "REJECTED", false],
    [{ code: "ETIMEDOUT" }, "TIMEOUT", true],
    [{ code: "ECONNRESET" }, "TRANSPORT_ERROR", true],
  ] as const)("classifies failure %j as %s", async (fields, code, retryable) => {
    transport.sendMail.mockRejectedValue(Object.assign(new Error("private-password private-recipient@example.com"), fields));
    const result = new SmtpEmailProvider(config).send(message, options());
    await expect(result).rejects.toMatchObject({ code, retryable });
    await expect(result).rejects.not.toThrow(/private-password|private-recipient/);
    expect(transport.close).toHaveBeenCalled();
  });

  it.each([
    null, {}, { accepted: [], rejected: [] }, { accepted: [message.to], messageId: "wrong-id" },
  ])("does not mark unconfirmed acceptance as delivered: %j", async (result) => {
    transport.sendMail.mockResolvedValue(result);
    await expect(new SmtpEmailProvider(config).send(message, options())).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("does not start a transport for pre-aborted sends", async () => {
    await expect(new SmtpEmailProvider(config).send(message, options(AbortSignal.abort())))
      .rejects.toMatchObject({ code: "ABORTED" });
    expect(factory).not.toHaveBeenCalled();
  });

  it("settles promptly on caller abort even if the mailer never resolves", async () => {
    transport.sendMail.mockReturnValue(new Promise(() => undefined));
    const controller = new AbortController();
    const result = new SmtpEmailProvider(config).send(message, options(controller.signal));
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: "ABORTED", retryable: true });
    expect(transport.close).toHaveBeenCalled();
  });

  it("enforces a total deadline independently of the caller", async () => {
    vi.useFakeTimers();
    transport.sendMail.mockReturnValue(new Promise(() => undefined));
    const result = new SmtpEmailProvider(config).send(message, options());
    const assertion = expect(result).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(transport.close).toHaveBeenCalled();
  });

  it("verifies authentication without sending mail", async () => {
    await new SmtpEmailProvider(config).verify();
    expect(transport.verify).toHaveBeenCalledOnce();
    expect(transport.sendMail).not.toHaveBeenCalled();
    expect(transport.close).toHaveBeenCalled();
  });

  it("does not accept a false verification result", async () => {
    transport.verify.mockResolvedValue(false);
    await expect(new SmtpEmailProvider(config).verify()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});
