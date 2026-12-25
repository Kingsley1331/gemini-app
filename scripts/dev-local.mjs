// Starts `next dev` for machines where plain `npm run dev` can't reach the AI
// providers:
// - Values in .env.local win over variables already set in the OS or shell
//   (Next.js normally does the opposite, so a stale OS-level key would be used).
// - Node trusts the operating system's certificate store.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const envFile = fileURLToPath(new URL("../.env.local", import.meta.url));
const env = { ...process.env };

if (existsSync(envFile)) {
  const fileEnv = parseEnv(readFileSync(envFile, "utf8"));
  for (const [name, value] of Object.entries(fileEnv)) {
    if (value && env[name] !== undefined && env[name] !== value) {
      console.log(`[dev:local] Using ${name} from .env.local, not the system value.`);
      // Remove it rather than set it, so Next.js can still reload .env.local.
      delete env[name];
    }
  }
}

const systemCaFlag = "--use-system-ca";
if (!process.allowedNodeEnvironmentFlags.has(systemCaFlag)) {
  console.warn(
    `[dev:local] Node ${process.version} doesn't support ${systemCaFlag}; continuing without it.`,
  );
} else if (!env.NODE_OPTIONS?.includes(systemCaFlag)) {
  env.NODE_OPTIONS = [env.NODE_OPTIONS, systemCaFlag].filter(Boolean).join(" ");
}

const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
const child = spawn(
  process.execPath,
  [nextBin, "dev", ...process.argv.slice(2)],
  { cwd: projectRoot, env, stdio: "inherit" },
);

// Ctrl+C reaches the child too; stay alive until it has shut down.
process.on("SIGINT", () => {});
process.on("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 0));
