// Тонкая обёртка над `docker compose` (v2) и `docker-compose` (v1).
// Авто-детектит доступную версию один раз за процесс.

import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

let cachedBin = null;

/**
 * Возвращает массив argv-префикса для compose:
 *  - ["docker", "compose"] (v2, предпочтительно)
 *  - ["docker-compose"]    (v1, fallback)
 *
 * Кидает понятную ошибку, если ни то, ни другое не доступно.
 */
export function detectComposeBin() {
  if (cachedBin) return cachedBin;

  const v2 = spawnSync("docker", ["compose", "version"], { stdio: "ignore" });
  if (v2.status === 0) {
    cachedBin = ["docker", "compose"];
    return cachedBin;
  }

  const v1 = spawnSync("docker-compose", ["--version"], { stdio: "ignore" });
  if (v1.status === 0) {
    cachedBin = ["docker-compose"];
    return cachedBin;
  }

  throw new Error(
    "Не найден ни `docker compose` (v2), ни `docker-compose` (v1). " +
      "Установите Docker Compose: https://docs.docker.com/compose/install/",
  );
}

/**
 * Запускает compose-команду с проброшенным stdio.
 * Возвращает { code } — exit-код процесса.
 */
export function compose(args, opts = {}) {
  const [bin, ...prefix] = detectComposeBin();
  const child = spawn(bin, [...prefix, ...args], {
    cwd: ROOT,
    stdio: opts.stdio ?? "inherit",
    env: { ...process.env, ...(opts.env ?? {}) },
  });

  return new Promise((resolveP, rejectP) => {
    let killed = false;

    const onSigint = () => {
      if (killed) return;
      killed = true;
      child.kill("SIGINT");
    };

    if (opts.handleSigint) process.on("SIGINT", onSigint);

    child.on("error", (err) => {
      if (opts.handleSigint) process.off("SIGINT", onSigint);
      rejectP(err);
    });
    child.on("exit", (code, signal) => {
      if (opts.handleSigint) process.off("SIGINT", onSigint);
      resolveP({ code: code ?? (signal ? 130 : 1) });
    });
  });
}

/**
 * Возвращает список сервисов из docker-compose.yml.
 */
export function listServices() {
  const [bin, ...prefix] = detectComposeBin();
  // COMPOSE_PROFILES работает и в v1, и в v2 — благодаря этому в выводе
  // окажется и сервис `ollama` (он под profile=ollama в compose-файле).
  const out = spawnSync(bin, [...prefix, "config", "--services"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, COMPOSE_PROFILES: "ollama" },
  });
  if (out.status !== 0) {
    throw new Error(
      `\`compose config --services\` failed (exit ${out.status}). stderr:\n${out.stderr}`,
    );
  }
  return out.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}
