#!/usr/bin/env node
// AI-Lab control center: единое интерактивное меню (configure + manage stack).

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  intro,
  outro,
  cancel,
  isCancel,
  select,
  multiselect,
  confirm,
  log,
  note,
} from "@clack/prompts";

import { runConfigure } from "./configure.mjs";
import { compose, listServices, detectComposeBin } from "./lib/docker.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_PATH = resolve(ROOT, ".env");

const ensure = (value) => {
  if (isCancel(value)) {
    cancel("Отменено.");
    process.exit(0);
  }
  return value;
};

async function main() {
  intro("AI-Lab control center");

  try {
    detectComposeBin();
  } catch (err) {
    log.warn(err.message);
  }

  for (;;) {
    const action = ensure(
      await select({
        message: "Что делаем?",
        options: [
          { value: "configure", label: "Configure .env (интерактивный конфигуратор)" },
          { value: "stack", label: "Manage stack (docker compose)" },
          { value: "exit", label: "Exit" },
        ],
      }),
    );

    if (action === "exit") {
      outro("Bye.");
      return;
    }

    if (action === "configure") {
      await runConfigure({ standalone: false });
      continue;
    }

    if (action === "stack") {
      await stackMenu();
      continue;
    }
  }
}

async function stackMenu() {
  if (!existsSync(ENV_PATH)) {
    const goConfigure = ensure(
      await confirm({
        message: ".env не найден — без него compose не запустится. Открыть конфигуратор?",
        initialValue: true,
      }),
    );
    if (goConfigure) {
      await runConfigure({ standalone: false });
    } else {
      return;
    }
  }

  for (;;) {
    const action = ensure(
      await select({
        message: "Stack",
        options: [
          { value: "up", label: "Start (docker compose up -d)" },
          { value: "down", label: "Stop (docker compose down)" },
          { value: "restart", label: "Restart service(s)" },
          { value: "status", label: "Status (docker compose ps)" },
          { value: "logs", label: "Logs (follow, Ctrl+C — back)" },
          { value: "back", label: "Back" },
        ],
      }),
    );

    if (action === "back") return;

    try {
      if (action === "up") await stackUp();
      else if (action === "down") await stackDown();
      else if (action === "restart") await stackRestart();
      else if (action === "status") await stackStatus();
      else if (action === "logs") await stackLogs();
    } catch (err) {
      log.error(err?.stack || String(err));
    }
  }
}

async function stackUp() {
  const withOllama = ensure(
    await confirm({
      message: "Поднять с локальной Ollama (профиль `ollama`)?",
      initialValue: false,
    }),
  );
  const args = ["up", "-d"];
  log.step(
    `compose ${args.join(" ")}` + (withOllama ? "  (COMPOSE_PROFILES=ollama)" : ""),
  );
  const { code } = await compose(args, {
    env: withOllama ? { COMPOSE_PROFILES: "ollama" } : {},
  });
  reportExit("up", code);
}

async function stackDown() {
  const wipe = ensure(
    await confirm({
      message: "Удалить volumes (-v)? Снесёт все данные n8n / Postgres / Langfuse.",
      initialValue: false,
    }),
  );
  if (wipe) {
    const sure = ensure(
      await confirm({
        message: "Точно удалить ВСЕ данные стека? Это необратимо.",
        initialValue: false,
      }),
    );
    if (!sure) {
      log.info("Отменено, ничего не удалено.");
      return;
    }
  }
  const args = wipe ? ["down", "-v"] : ["down"];
  log.step(`compose ${args.join(" ")}`);
  const { code } = await compose(args);
  reportExit("down", code);
}

async function stackRestart() {
  const services = safeListServices();
  if (services.length === 0) {
    log.warn("Не удалось получить список сервисов из docker-compose.yml.");
    return;
  }

  const picked = ensure(
    await multiselect({
      message: "Какие сервисы перезапустить?",
      options: services.map((s) => ({ value: s, label: s })),
      required: true,
    }),
  );

  log.step(`compose restart ${picked.join(" ")}`);
  const { code } = await compose(["restart", ...picked]);
  reportExit("restart", code);
}

async function stackStatus() {
  log.step("compose ps");
  const { code } = await compose(["ps"]);
  reportExit("ps", code);
}

async function stackLogs() {
  const services = safeListServices();
  const picked = ensure(
    await select({
      message: "Логи какого сервиса смотрим?",
      options: [
        { value: "__all__", label: "all (все сервисы)" },
        ...services.map((s) => ({ value: s, label: s })),
      ],
    }),
  );

  const tail = "200";
  const args = ["logs", "-f", `--tail=${tail}`];
  if (picked !== "__all__") args.push(picked);

  note(
    `Стримим ${picked === "__all__" ? "все логи" : `логи "${picked}"`}. ` +
      `Нажмите Ctrl+C — вернётесь в меню.`,
    "Logs",
  );

  const { code } = await compose(args, { handleSigint: true });

  if (code === 130 || code === 0) {
    log.info("Остановлено, возвращаемся в меню.");
  } else {
    log.warn(`compose logs завершился с кодом ${code}.`);
  }
}

function safeListServices() {
  try {
    return listServices();
  } catch (err) {
    log.warn(err.message);
    return [];
  }
}

function reportExit(name, code) {
  if (code === 0) log.success(`compose ${name}: OK`);
  else log.error(`compose ${name}: exit ${code}`);
}

main().catch((err) => {
  log.error(err?.stack || String(err));
  process.exit(1);
});
