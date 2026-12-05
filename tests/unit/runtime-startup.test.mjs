import { afterEach, describe, expect, it } from "vitest";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareStandalone, removeStandaloneEnvironmentFiles, serverOptions, startProduction } from "../../scripts/start-production.mjs";
import { usesManagedDatabase, verifyManagedDatabase } from "../../scripts/dev-local.mjs";

const fixtures = [];

async function temporaryRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "nexion-startup-test-"));
  fixtures.push(root);
  return root;
}

async function fixtureFile(root, name, content) {
  const target = path.join(root, name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

async function productionFixture(root) {
  await fixtureFile(root, ".next/standalone/server.js", "throw new Error('Preparation must not execute the server');");
  await fixtureFile(root, ".next/BUILD_ID", "test-build");
  await fixtureFile(root, ".next/standalone/.next/BUILD_ID", "test-build");
  await fixtureFile(root, ".next/standalone/.next/required-server-files.json", JSON.stringify({ config: { output: "standalone", distDir: "./.next" } }));
  await fixtureFile(root, ".next/static/chunks/main.css", "body { color: navy; }");
  await fixtureFile(root, "public/brand.svg", "<svg />");
}

afterEach(async () => {
  for (const root of fixtures.splice(0)) {
    if (!root.startsWith(path.join(tmpdir(), "nexion-startup-test-"))) throw new Error("Unexpected fixture directory.");
    await rm(root, { recursive: true, force: true });
  }
});

describe("production startup", () => {
  it("honors explicit networking configuration and command-line overrides", () => {
    expect(serverOptions({ PORT: "3100", HOSTNAME: "127.0.0.1", KEEP_ALIVE_TIMEOUT: "0" })).toEqual({
      port: 3100, hostname: "127.0.0.1", keepAliveTimeout: 0,
    });
    expect(serverOptions({ PORT: "3100" }, ["--port", "3200", "--hostname", "localhost"])).toEqual({ port: 3200, hostname: "localhost" });
    expect(serverOptions({})).toEqual({ port: 3000, hostname: "0.0.0.0" });
  });

  it.each(["-1", "0", "65536", "3000extra", "3.5", "NaN"])("rejects invalid port %s instead of listening elsewhere", (port) => {
    expect(() => serverOptions({ PORT: port })).toThrow("PORT must be");
  });

  it("reports a missing build with the next action", async () => {
    await expect(prepareStandalone(await temporaryRoot())).rejects.toThrow("Run 'npm run build' first");
  });

  it("refuses stale standalone output left behind by an interrupted build", async () => {
    const root = await temporaryRoot();
    await fixtureFile(root, ".next/standalone/server.js", "// generated entry");
    await fixtureFile(root, ".next/BUILD_ID", "new-build");
    await fixtureFile(root, ".next/standalone/.next/BUILD_ID", "old-build");
    await fixtureFile(root, ".next/standalone/.next/required-server-files.json", JSON.stringify({ config: { output: "standalone" } }));
    await expect(prepareStandalone(root)).rejects.toThrow("does not match the latest build");
  });

  it("prepares only public/static assets without moving the application's runtime data", async () => {
    const root = await temporaryRoot();
    await productionFixture(root);
    await fixtureFile(root, ".nexus-data/uploads/member/photo.png", "existing upload");
    await fixtureFile(root, ".nexus-data/email-capture/messages.jsonl", "private capture");
    const previousDirectory = process.cwd();
    const result = await prepareStandalone(root);
    expect(result.config.output).toBe("standalone");
    expect(await readFile(path.join(result.standaloneDirectory, "public/brand.svg"), "utf8")).toBe("<svg />");
    expect(await readFile(path.join(result.standaloneDirectory, ".next/static/chunks/main.css"), "utf8")).toContain("navy");
    expect(await readFile(path.join(root, ".nexus-data/uploads/member/photo.png"), "utf8")).toBe("existing upload");
    await expect(access(path.join(result.standaloneDirectory, ".nexus-data"))).rejects.toThrow();
    expect(process.cwd()).toBe(previousDirectory);
  });

  it("removes generated environment copies while preserving the root configuration and unrelated files", async () => {
    const root = await temporaryRoot();
    await productionFixture(root);
    await fixtureFile(root, ".env", "ROOT_CONFIGURATION=keep");
    const copiedNames = [".env", ".env.local", ".env.production", ".env.example"];
    for (const name of copiedNames) await fixtureFile(root, `.next/standalone/${name}`, "COPIED_CONFIGURATION=remove");
    await fixtureFile(root, ".next/standalone/.environment", "unrelated");
    const result = await prepareStandalone(root);
    for (const name of copiedNames) await expect(access(path.join(result.standaloneDirectory, name))).rejects.toThrow();
    expect(await readFile(path.join(root, ".env"), "utf8")).toBe("ROOT_CONFIGURATION=keep");
    expect(await readFile(path.join(result.standaloneDirectory, ".environment"), "utf8")).toBe("unrelated");
    await expect(removeStandaloneEnvironmentFiles(root)).resolves.toBe(0);
  });

  it.each([".next", ".next/standalone"])("refuses a redirected %s directory without touching its target", async (segment) => {
    const root = await temporaryRoot();
    const external = await temporaryRoot();
    const externalFile = segment === ".next" ? "standalone/.env" : ".env";
    await fixtureFile(external, externalFile, "EXTERNAL_CONFIGURATION=keep");
    const link = path.join(root, segment);
    await mkdir(path.dirname(link), { recursive: true });
    await symlink(external, link, "junction");
    await expect(removeStandaloneEnvironmentFiles(root)).rejects.toThrow("symbolic links or redirected directories");
    expect(await readFile(path.join(external, externalFile), "utf8")).toBe("EXTERNAL_CONFIGURATION=keep");
  });

  it("refuses a redirected application root", async () => {
    const root = await temporaryRoot();
    const external = await temporaryRoot();
    await fixtureFile(external, ".next/standalone/.env", "EXTERNAL_CONFIGURATION=keep");
    const link = path.join(root, "application");
    await symlink(external, link, "junction");
    await expect(removeStandaloneEnvironmentFiles(link)).rejects.toThrow("symbolic links or redirected directories");
    expect(await readFile(path.join(external, ".next/standalone/.env"), "utf8")).toBe("EXTERNAL_CONFIGURATION=keep");
  });

  it.each([false, true])("refuses non-regular environment entries before removing any copies (link: %s)", async (linked) => {
    const root = await temporaryRoot();
    await fixtureFile(root, ".next/standalone/.env", "COPIED_CONFIGURATION=keep-on-failure");
    const invalidEntry = path.join(root, ".next/standalone/.env.local");
    if (linked) {
      const external = await temporaryRoot();
      await fixtureFile(external, "keep.txt", "external content");
      await symlink(external, invalidEntry, "junction");
    } else {
      await mkdir(invalidEntry);
    }
    await expect(removeStandaloneEnvironmentFiles(root)).rejects.toThrow("non-regular files or symbolic links");
    expect(await readFile(path.join(root, ".next/standalone/.env"), "utf8")).toBe("COPIED_CONFIGURATION=keep-on-failure");
  });

  it("prepares the artifact without starting a server, loading environment files, or changing cwd", async () => {
    const root = await temporaryRoot();
    await productionFixture(root);
    await fixtureFile(root, ".env", "NEXION_PREPARATION_TEST=not-loaded");
    await fixtureFile(root, ".next/standalone/.env", "COPIED_CONFIGURATION=remove");
    const previousDirectory = process.cwd();
    const previousEnvironment = { ...process.env };
    await expect(startProduction(["--prepare-only"], root)).resolves.toBeUndefined();
    await expect(access(path.join(root, ".next/standalone/.env"))).rejects.toThrow();
    expect(await readFile(path.join(root, ".next/standalone/public/brand.svg"), "utf8")).toBe("<svg />");
    expect(process.cwd()).toBe(previousDirectory);
    expect(process.env).toEqual(previousEnvironment);
  });

  it("rejects combined preparation and server flags instead of silently ignoring options", async () => {
    await expect(startProduction(["--prepare-only", "--port", "3100"], await temporaryRoot())).rejects.toThrow("cannot be combined");
  });
});

describe("local development database selection", () => {
  it("only recognizes the repository-managed database names, account, loopback host, and port", () => {
    expect(usesManagedDatabase("postgresql://nexus:secret@127.0.0.1:55432/nexus?schema=public")).toBe(true);
    expect(usesManagedDatabase("postgres://nexus:secret@localhost:55432/nexus_test")).toBe(true);
    for (const url of [
      undefined, "not a url", "https://localhost:55432/nexus",
      "postgresql://nexus:secret@db.example:55432/nexus",
      "postgresql://nexus:secret@127.0.0.1:5432/nexus",
      "postgresql://other:secret@127.0.0.1:55432/nexus",
      "postgresql://nexus:secret@127.0.0.1:55432/production",
    ]) expect(usesManagedDatabase(url)).toBe(false);
  });

  it("refuses a missing or foreign managed marker and accepts the established marker", async () => {
    const root = await temporaryRoot();
    await expect(verifyManagedDatabase(root)).rejects.toThrow("not initialized");
    await fixtureFile(root, ".nexus-local/postgres/managed.json", JSON.stringify({ signature: "foreign", host: "127.0.0.1", port: 55432 }));
    await expect(verifyManagedDatabase(root)).rejects.toThrow("not recognized");
    await fixtureFile(root, ".nexus-local/postgres/managed.json", JSON.stringify({ signature: "nexus-local-postgres-v1", host: "127.0.0.1", port: 55432 }));
    await expect(verifyManagedDatabase(root)).resolves.toBeUndefined();
  });
});
