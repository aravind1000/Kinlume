import { basename } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KINLUME_SYMBOL_PATHS } from "@/components/nexus/brand-symbol";

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  sharp: vi.fn(),
  jobs: [] as Array<{ input: string; density?: number; dimensions?: number[]; png: boolean; destination?: string }>,
}));
vi.mock("node:fs/promises", () => ({ readFile: mocks.readFile }));
vi.mock("sharp", () => ({ default: mocks.sharp }));

const source = (name: string) => `<svg data-source="${name}"><g transform="translate(16 16)">${Object.values(KINLUME_SYMBOL_PATHS).map((path) => `<path d="${path}"/>`).join("")}</g></svg>`;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.jobs.length = 0;
  mocks.readFile.mockImplementation(async (path: string) => source(basename(path)));
  mocks.sharp.mockImplementation((input: Buffer, options?: { density: number }) => {
    const job: (typeof mocks.jobs)[number] = { input: input.toString("utf8"), density: options?.density, png: false };
    mocks.jobs.push(job);
    const pipeline = {
      resize: vi.fn((width: number, height: number) => { job.dimensions = [width, height]; return pipeline; }),
      png: vi.fn(() => { job.png = true; return pipeline; }),
      toFile: vi.fn(async (path: string) => { job.destination = basename(path); }),
    };
    return pipeline;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("deterministic local brand asset generation", () => {
  it("derives fixed PNG variants from the reviewed SVGs without changing source geometry", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await import("../../scripts/generate-brand-assets");
    await vi.waitFor(() => expect(info).toHaveBeenCalledOnce());
    expect(mocks.jobs.map(({ destination, dimensions, png }) => ({ destination, dimensions, png }))).toEqual([
      { destination: "icon-192.png", dimensions: [192, 192], png: true },
      { destination: "icon-512.png", dimensions: [512, 512], png: true },
      { destination: "icon-maskable-512.png", dimensions: [512, 512], png: true },
      { destination: "apple-touch-icon.png", dimensions: [180, 180], png: true },
      { destination: "kinlume-social.png", dimensions: [1200, 630], png: true },
    ]);
    for (const job of mocks.jobs) for (const geometry of Object.values(KINLUME_SYMBOL_PATHS)) expect(job.input).toContain(`d="${geometry}"`);
    expect(mocks.jobs[0]?.input).toContain('translate(8 8) scale(1.5)');
    expect(mocks.jobs[2]?.input).toContain('translate(16 16)');
    expect(mocks.jobs[4]?.input).toBe(source("kinlume-social.svg"));
    expect(mocks.readFile.mock.calls.map(([path]) => basename(path as string))).toEqual(["icon.svg", "icon-maskable.svg", "logo.svg", "kinlume-social.svg"]);
  });

  it("fails before producing output if a source no longer shares the logo geometry", async () => {
    mocks.readFile.mockResolvedValue("<svg></svg>");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await import("../../scripts/generate-brand-assets");
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
    expect(error).toHaveBeenCalledWith("Brand geometry differs in icon.svg.");
    expect(process.exitCode).toBe(1);
    expect(mocks.sharp).not.toHaveBeenCalled();
    expect(mocks.jobs).toEqual([]);
  });
});
