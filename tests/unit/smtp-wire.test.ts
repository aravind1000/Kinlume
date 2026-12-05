import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";
import * as nodemailer from "nodemailer";
import type { SMTPTransportOptions } from "nodemailer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SmtpEmailProvider } from "@/server/providers/smtp-email";
import { smtpTestCertificate, smtpTestKey } from "../fixtures/smtp-tls";

vi.mock("nodemailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("nodemailer")>();
  return { ...actual, createTransport: vi.fn(actual.createTransport) };
});

type FixtureOptions = { recipientStatus?: number; holdData?: boolean; advertiseStartTls?: boolean };
type Command = { text: string; encrypted: boolean };

/** Loopback-only SMTP fixture: no external account, real mail, or database. */
async function smtpFixture(options: FixtureOptions = {}) {
  const commands: Command[] = [];
  const bodies: string[] = [];
  const sockets = new Set<Socket>();
  let acceptedConnections = 0;
  let disconnectedConnections = 0;
  const context = createSecureContext({ key: smtpTestKey, cert: smtpTestCertificate, minVersion: "TLSv1.2" });
  const server = createServer((raw) => {
    acceptedConnections++;
    sockets.add(raw);
    raw.on("error", () => undefined);
    raw.once("close", () => { sockets.delete(raw); disconnectedConnections++; });
    let stream: Socket = raw;
    let encrypted = false;
    let buffer = "";
    let receivingData = false;
    let body = "";
    const reply = (value: string) => stream.write(`${value}\r\n`);
    const processData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      while (buffer.includes("\r\n")) {
        const end = buffer.indexOf("\r\n");
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (receivingData) {
          if (line === ".") {
            bodies.push(body);
            receivingData = false;
            if (!options.holdData) reply("250 2.0.0 test-only message accepted");
          } else {
            body += `${line.replace(/^\.\./, ".")}\r\n`;
          }
          continue;
        }
        commands.push({ text: line, encrypted });
        if (line.startsWith("EHLO ")) {
          if (encrypted) reply("250-localhost\r\n250 AUTH PLAIN");
          else if (options.advertiseStartTls === false) reply("250-localhost\r\n250 AUTH PLAIN");
          else reply("250-localhost\r\n250-STARTTLS\r\n250 AUTH PLAIN");
        } else if (line === "STARTTLS" && options.advertiseStartTls !== false) {
          reply("220 2.0.0 Ready to start TLS");
          raw.removeListener("data", processData);
          const secure = new TLSSocket(raw, { isServer: true, secureContext: context });
          stream = secure;
          encrypted = true;
          secure.on("error", () => undefined);
          secure.on("data", processData);
          return;
        } else if (line.startsWith("AUTH PLAIN ")) {
          const credentials = Buffer.from(line.slice("AUTH PLAIN ".length), "base64").toString("utf8");
          reply(encrypted && credentials === "\0fixture-user\0fixture-password"
            ? "235 2.7.0 Authentication successful"
            : "535 5.7.8 Authentication failed");
        } else if (line.startsWith("MAIL FROM:")) reply("250 2.1.0 Sender accepted");
        else if (line.startsWith("RCPT TO:")) {
          reply(`${options.recipientStatus ?? 250} fixture-recipient-status`);
        } else if (line === "DATA") {
          receivingData = true;
          body = "";
          reply("354 End data with <CR><LF>.<CR><LF>");
        } else if (line === "QUIT") {
          reply("221 2.0.0 Closing connection");
          stream.end();
        } else reply("502 5.5.1 Command not implemented");
      }
    };
    raw.on("data", processData);
    reply("220 localhost test-only SMTP server");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("SMTP fixture address missing");
  return {
    port: address.port, commands, bodies,
    get acceptedConnections() { return acceptedConnections; },
    get disconnectedConnections() { return disconnectedConnections; },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

describe("SMTP provider over a real local TLS connection", () => {
  const fixtures: Awaited<ReturnType<typeof smtpFixture>>[] = [];
  const originalCreateTransport = nodemailer.default.createTransport.bind(nodemailer.default);
  const message = {
    to: "recipient@example.test", subject: "Kinlume test verification",
    text: "Plain text verification content", html: "<p>HTML verification content</p>",
  };
  const sendOptions = () => ({ idempotencyKey: "fixture-job-1", signal: new AbortController().signal });
  const provider = (port: number, timeoutMs = 2_000) => new SmtpEmailProvider({
    host: "127.0.0.1", port, user: "fixture-user", password: "fixture-password",
    from: "Kinlume <sender@example.test>", timeoutMs,
  });
  async function fixture(options?: FixtureOptions) {
    const value = await smtpFixture(options);
    fixtures.push(value);
    return value;
  }

  beforeEach(() => {
    vi.mocked(nodemailer.createTransport).mockImplementation((options) => {
      const smtpOptions = options as SMTPTransportOptions;
      // Trust a specific local test CA; do not disable TLS certificate validation.
      return originalCreateTransport({
        ...smtpOptions, tls: { ...smtpOptions.tls, ca: smtpTestCertificate, servername: "localhost" },
      } as SMTPTransportOptions);
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(fixtures.splice(0).map((value) => value.close()));
  });

  it("negotiates STARTTLS before AUTH and delivers both plain text and HTML", async () => {
    const smtp = await fixture();
    const result = await provider(smtp.port).send(message, sendOptions());
    expect(result.messageId).toEqual(expect.any(String));
    const startTlsIndex = smtp.commands.findIndex((command) => command.text === "STARTTLS");
    const authIndex = smtp.commands.findIndex((command) => command.text.startsWith("AUTH "));
    expect(startTlsIndex).toBeGreaterThan(-1);
    expect(authIndex).toBeGreaterThan(startTlsIndex);
    expect(smtp.commands[authIndex]?.encrypted).toBe(true);
    expect(smtp.bodies).toHaveLength(1);
    expect(smtp.bodies[0]).toContain("Content-Type: multipart/alternative");
    expect(smtp.bodies[0]).toContain(message.text);
    expect(smtp.bodies[0]).toContain(message.html);
    expect(smtp.bodies[0]).toContain("From: Kinlume <sender@example.test>");
    expect(smtp.bodies[0]).not.toContain("fixture-password");
  });

  it("verification authenticates without sending an envelope or message", async () => {
    const smtp = await fixture();
    await provider(smtp.port).verify();
    expect(smtp.commands.some((command) => command.encrypted && command.text.startsWith("AUTH "))).toBe(true);
    expect(smtp.commands.some((command) => /^(?:MAIL|RCPT|DATA)\b/.test(command.text))).toBe(false);
    expect(smtp.bodies).toEqual([]);
  });

  it.each([[450, true], [550, false]] as const)("classifies recipient status %i retryability as %s", async (status, retryable) => {
    const smtp = await fixture({ recipientStatus: status });
    const operation = provider(smtp.port).send(message, sendOptions());
    await expect(operation).rejects.toMatchObject({ name: "EmailProviderError", retryable });
    await expect(operation).rejects.not.toThrow(/fixture-password|fixture-recipient-status|recipient@example/);
    expect(smtp.commands.some((command) => command.encrypted && command.text === "RCPT TO:<recipient@example.test>")).toBe(true);
    expect(smtp.bodies).toEqual([]);
  });

  it("rejects a server that cannot upgrade TLS before exposing credentials", async () => {
    const smtp = await fixture({ advertiseStartTls: false });
    await expect(provider(smtp.port).send(message, sendOptions())).rejects.toMatchObject({ name: "EmailProviderError" });
    expect(smtp.commands.some((command) => command.text.startsWith("AUTH "))).toBe(false);
    expect(smtp.bodies).toEqual([]);
  });

  it("rejects untrusted TLS certificates before exposing credentials", async () => {
    vi.mocked(nodemailer.createTransport).mockImplementation((options) => {
      const smtpOptions = options as SMTPTransportOptions;
      return originalCreateTransport({ ...smtpOptions, tls: { ...smtpOptions.tls, servername: "localhost" } });
    });
    const smtp = await fixture();
    await expect(provider(smtp.port).send(message, sendOptions())).rejects.toMatchObject({ name: "EmailProviderError" });
    expect(smtp.commands.some((command) => command.text.startsWith("AUTH "))).toBe(false);
    expect(smtp.bodies).toEqual([]);
  });

  it("closes the real socket when the caller aborts an in-flight delivery", async () => {
    const smtp = await fixture({ holdData: true });
    const controller = new AbortController();
    const operation = provider(smtp.port).send(message, { ...sendOptions(), signal: controller.signal });
    const result = operation.then((value) => value, (error: unknown) => error);
    await vi.waitFor(() => expect(smtp.bodies).toHaveLength(1));
    expect(smtp.commands.some((command) => command.encrypted && command.text.startsWith("AUTH "))).toBe(true);
    controller.abort();
    expect(await result).toMatchObject({ code: "ABORTED", retryable: true });
    await vi.waitFor(() => expect(smtp.disconnectedConnections).toBe(smtp.acceptedConnections));
  });

  it("enforces the total delivery deadline and closes a socket awaiting DATA acceptance", async () => {
    const smtp = await fixture({ holdData: true });
    const operation = provider(smtp.port, 1_000).send(message, sendOptions());
    await expect(operation).rejects.toMatchObject({ code: "TIMEOUT", retryable: true });
    expect(smtp.bodies).toHaveLength(1);
    expect(smtp.commands.some((command) => command.encrypted && command.text.startsWith("AUTH "))).toBe(true);
    await vi.waitFor(() => expect(smtp.disconnectedConnections).toBe(smtp.acceptedConnections));
  });
});
