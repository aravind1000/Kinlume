// Stable process-tree root for Playwright on Windows. It reports the direct
// child's result over IPC but remains alive until the supervising harness
// tears down this exact owned root and its descendants.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function attachOwnedRunner(port, spawnProcess = spawn) {
  let launched = false;
  port.on("message", (message) => {
    if (message?.type !== "launch" || launched) return;
    launched = true;
    let reported = false;
    const report = (code) => {
      if (reported) return;
      reported = true;
      port.send({ type: "result", code });
    };
    if (typeof message.file !== "string" || !Array.isArray(message.args)
      || !message.args.every((arg) => typeof arg === "string") || typeof message.cwd !== "string") {
      report(1);
      return;
    }
    try {
      const child = spawnProcess(message.file, message.args, {
        cwd: message.cwd,
        env: process.env,
        stdio: "inherit",
        shell: false,
        windowsHide: true,
      });
      child.once("error", () => report(1));
      child.once("exit", (code) => report(code ?? 1));
    } catch {
      report(1);
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  attachOwnedRunner(process);
  const hold = setInterval(() => {}, 60_000);
  process.once("disconnect", () => {
    clearInterval(hold);
    process.exitCode = 1;
  });
}
