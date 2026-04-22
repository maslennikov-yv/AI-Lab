#!/usr/bin/env node
// Интерактивный конфигуратор AI-Lab на @clack/prompts.
// Заполняет .env, авто-генерит секреты и собирает RunPod OpenAI base URL.

import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";

import {
  intro,
  outro,
  cancel,
  isCancel,
  text,
  password,
  select,
  confirm,
  note,
  spinner,
  log,
} from "@clack/prompts";

import { parseEnvFile, renderEnvFromTemplate } from "./lib/env.mjs";
import { compose, detectComposeBin } from "./lib/docker.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_PATH = resolve(ROOT, ".env");
const ENV_EXAMPLE_PATH = resolve(ROOT, ".env.example");

const hex32 = () => randomBytes(32).toString("hex");

const ensure = (value) => {
  if (isCancel(value)) {
    cancel("Отменено. .env не изменён.");
    process.exit(0);
  }
  return value;
};

const required = (label) => (value) => {
  if (!value || String(value).trim() === "") return `${label} не может быть пустым`;
};

/**
 * @param {{ standalone?: boolean }} [options]
 *   standalone=true (по умолчанию): печатает intro/outro — для запуска как
 *   отдельный CLI. standalone=false: вызывается из lab-меню, intro/outro
 *   рисует уже верхний уровень.
 */
export async function runConfigure(options = {}) {
  const { standalone = true } = options;
  if (standalone) intro("AI-Lab configurator");

  const existing = existsSync(ENV_PATH) ? await parseEnvFile(ENV_PATH) : new Map();

  if (existing.size > 0) {
    const action = ensure(
      await select({
        message: ".env уже существует. Что делаем?",
        options: [
          { value: "edit", label: "Перепройти конфигуратор (значения станут дефолтами)" },
          { value: "abort", label: "Выйти, ничего не менять" },
        ],
        initialValue: "edit",
      }),
    );
    if (action === "abort") {
      cancel("Выход без изменений.");
      return;
    }
  }

  const def = (key, fallback = "") => existing.get(key) ?? fallback;

  // ---------- n8n ----------
  const n8nHost = ensure(
    await text({
      message: "n8n host (откуда будете заходить в UI)",
      initialValue: def("N8N_HOST", "localhost"),
      validate: required("N8N_HOST"),
    }),
  );
  const n8nPort = ensure(
    await text({
      message: "n8n port",
      initialValue: def("N8N_PORT", "5678"),
      validate: (v) => (/^\d+$/.test(v) ? undefined : "Порт должен быть числом"),
    }),
  );
  const n8nProtocol = ensure(
    await select({
      message: "n8n protocol",
      options: [
        { value: "http", label: "http" },
        { value: "https", label: "https" },
      ],
      initialValue: def("N8N_PROTOCOL", "http"),
    }),
  );
  const webhookUrl = `${n8nProtocol}://${n8nHost}:${n8nPort}/`;

  const tz = ensure(
    await text({
      message: "Timezone (TZ database name)",
      initialValue: def("TZ", "Europe/Moscow"),
      validate: required("TZ"),
    }),
  );

  const basicUser = ensure(
    await text({
      message: "n8n basic auth user",
      initialValue: def("N8N_BASIC_AUTH_USER", "admin"),
      validate: required("N8N_BASIC_AUTH_USER"),
    }),
  );
  const basicPassDefault = existing.get("N8N_BASIC_AUTH_PASSWORD") || hex32().slice(0, 16);
  const basicPass = ensure(
    await password({
      message: `n8n basic auth password (Enter — оставить «${maskValue(basicPassDefault)}»)`,
      mask: "*",
      validate: () => undefined,
    }),
  );
  const finalBasicPass = basicPass || basicPassDefault;

  const n8nKey = existing.get("N8N_ENCRYPTION_KEY") &&
    existing.get("N8N_ENCRYPTION_KEY") !== "replace-with-openssl-rand-hex-32"
    ? existing.get("N8N_ENCRYPTION_KEY")
    : hex32();

  // ---------- Postgres ----------
  const pgUser = ensure(
    await text({
      message: "Postgres user",
      initialValue: def("POSTGRES_USER", "lab"),
      validate: required("POSTGRES_USER"),
    }),
  );
  const pgPassDefault = (existing.get("POSTGRES_PASSWORD") &&
    existing.get("POSTGRES_PASSWORD") !== "lab-change-me")
    ? existing.get("POSTGRES_PASSWORD")
    : hex32().slice(0, 24);
  const pgPass = ensure(
    await password({
      message: `Postgres password (Enter — сгенерить «${maskValue(pgPassDefault)}»)`,
      mask: "*",
      validate: () => undefined,
    }),
  );
  const finalPgPass = pgPass || pgPassDefault;

  // ---------- Langfuse ----------
  const lfSecret = pickOrGen(existing, "LANGFUSE_NEXTAUTH_SECRET");
  const lfSalt = pickOrGen(existing, "LANGFUSE_SALT");

  // ---------- RunPod ----------
  const setupRunPod = ensure(
    await confirm({
      message: "Настроить RunPod Serverless сейчас? (можно пропустить и заполнить позже)",
      initialValue: Boolean(def("RUNPOD_API_KEY")),
    }),
  );

  let rpKey = def("RUNPOD_API_KEY");
  let rpEndpoint = def("RUNPOD_ENDPOINT_ID");
  let rpModel = def("RUNPOD_MODEL", "Qwen/Qwen2.5-7B-Instruct-AWQ");

  if (setupRunPod) {
    rpKey = ensure(
      await password({
        message: "RUNPOD_API_KEY",
        mask: "*",
        validate: required("RUNPOD_API_KEY"),
      }),
    );
    rpEndpoint = ensure(
      await text({
        message: "RUNPOD_ENDPOINT_ID (видно на странице эндпоинта в UI)",
        initialValue: rpEndpoint,
        validate: (v) => {
          if (!v) return "RUNPOD_ENDPOINT_ID не может быть пустым";
          if (!/^[a-z0-9-]+$/i.test(v)) return "Допустимо: латиница, цифры, дефис";
        },
      }),
    );
    rpModel = ensure(
      await select({
        message: "Стартовая модель на vLLM",
        options: [
          { value: "Qwen/Qwen2.5-7B-Instruct-AWQ", label: "Qwen2.5-7B-Instruct-AWQ (по умолчанию)" },
          { value: "meta-llama/Meta-Llama-3.1-8B-Instruct-AWQ-INT4", label: "Llama-3.1-8B-Instruct AWQ" },
          { value: "custom", label: "Указать вручную..." },
        ],
        initialValue: rpModel,
      }),
    );
    if (rpModel === "custom") {
      rpModel = ensure(
        await text({
          message: "Имя модели (как в Hugging Face Hub)",
          initialValue: def("RUNPOD_MODEL", "Qwen/Qwen2.5-7B-Instruct-AWQ"),
          validate: required("RUNPOD_MODEL"),
        }),
      );
    }
  } else {
    log.warn("RunPod пропущен — заполните RUNPOD_* в .env вручную перед запуском n8n.");
  }

  const rpBaseUrl = rpEndpoint
    ? `https://api.runpod.ai/v2/${rpEndpoint}/openai/v1`
    : "";

  // ---------- Ollama ----------
  const enableOllama = ensure(
    await confirm({
      message: "Включить локальный Ollama для дешёвой отладки промптов?",
      initialValue: false,
    }),
  );
  let ollamaModel = def("OLLAMA_MODEL", "qwen2.5:3b-instruct");
  if (enableOllama) {
    ollamaModel = ensure(
      await select({
        message: "Модель для Ollama",
        options: [
          { value: "qwen2.5:3b-instruct", label: "qwen2.5:3b-instruct (CPU-friendly)" },
          { value: "qwen2.5:7b-instruct", label: "qwen2.5:7b-instruct (нужен GPU)" },
          { value: "llama3.1:8b-instruct", label: "llama3.1:8b-instruct (нужен GPU)" },
        ],
        initialValue: ollamaModel,
      }),
    );
  }

  // ---------- Сводка ----------
  const summary = [
    `n8n          ${n8nProtocol}://${n8nHost}:${n8nPort}  (user: ${basicUser})`,
    `postgres     user=${pgUser}  pass=${maskValue(finalPgPass)}`,
    `langfuse     http://localhost:3000`,
    `runpod       ${rpBaseUrl || "(не настроен)"}`,
    `model        ${rpModel}`,
    `ollama       ${enableOllama ? `вкл, профиль 'ollama', модель ${ollamaModel}` : "выкл"}`,
  ].join("\n");
  note(summary, "Итоговая конфигурация");

  const writeOk = ensure(
    await confirm({
      message: existing.size > 0 ? "Перезаписать .env?" : "Записать .env?",
      initialValue: true,
    }),
  );
  if (!writeOk) {
    cancel("Не записано.");
    return;
  }

  const values = {
    N8N_HOST: n8nHost,
    N8N_PORT: n8nPort,
    N8N_PROTOCOL: n8nProtocol,
    WEBHOOK_URL: webhookUrl,
    GENERIC_TIMEZONE: tz,
    TZ: tz,
    N8N_BASIC_AUTH_ACTIVE: "true",
    N8N_BASIC_AUTH_USER: basicUser,
    N8N_BASIC_AUTH_PASSWORD: finalBasicPass,
    N8N_ENCRYPTION_KEY: n8nKey,
    POSTGRES_USER: pgUser,
    POSTGRES_PASSWORD: finalPgPass,
    POSTGRES_DB: def("POSTGRES_DB", "n8n"),
    LANGFUSE_DB: def("LANGFUSE_DB", "langfuse"),
    LANGFUSE_NEXTAUTH_SECRET: lfSecret,
    LANGFUSE_SALT: lfSalt,
    LANGFUSE_NEXTAUTH_URL: def("LANGFUSE_NEXTAUTH_URL", "http://localhost:3000"),
    LANGFUSE_TELEMETRY_ENABLED: def("LANGFUSE_TELEMETRY_ENABLED", "false"),
    RUNPOD_API_KEY: rpKey,
    RUNPOD_ENDPOINT_ID: rpEndpoint,
    RUNPOD_OPENAI_BASE_URL: rpBaseUrl,
    RUNPOD_MODEL: rpModel,
    OLLAMA_MODEL: ollamaModel,
  };

  const s = spinner();
  s.start("Записываем .env");
  const rendered = await renderEnvFromTemplate(ENV_EXAMPLE_PATH, values);
  await writeFile(ENV_PATH, rendered, { mode: 0o600 });
  s.stop(`.env записан (${ENV_PATH})`);

  let ollamaPullDone = false;

  if (enableOllama) {
    const pullNowAsk = await confirm({
      message:
        `Поднять контейнер Ollama и скачать модель «${ollamaModel}» сейчас? ` +
        "(нужен Docker / Compose; загрузка может занять несколько минут)",
      initialValue: true,
    });
    const pullNow = isCancel(pullNowAsk) ? false : pullNowAsk;
    if (isCancel(pullNowAsk)) {
      log.info("Авто-pull отменён (Ctrl+C). .env уже сохранён.");
    }

    if (!pullNow) {
      note(
        `Ollama в .env включена. Вручную:\n` +
          `  docker compose --profile ollama up -d ollama\n` +
          `  docker compose exec -T ollama ollama pull ${ollamaModel}`,
        "Ollama",
      );
    } else {
      const ollamaEnv = { COMPOSE_PROFILES: "ollama" };
      let canCompose = false;
      try {
        detectComposeBin();
        canCompose = true;
      } catch (err) {
        log.warn(err?.message || String(err));
        note(
          "Авто-pull пропущен — в PATH нет `docker compose` / `docker-compose`.\n" +
            `Вручную:\n` +
            `  docker compose --profile ollama up -d ollama\n` +
            `  docker compose exec -T ollama ollama pull ${ollamaModel}`,
          "Ollama",
        );
      }

      if (canCompose) {
        log.step("Поднимаем сервис ollama…");
        try {
          let { code } = await compose(["up", "-d", "ollama"], { env: ollamaEnv });
          if (code !== 0) {
            log.error(`compose up ollama завершился с кодом ${code}.`);
            note(
              `Вручную:\n` +
                `  docker compose --profile ollama up -d ollama\n` +
                `  docker compose exec -T ollama ollama pull ${ollamaModel}`,
              "Ollama",
            );
          } else {
            log.step(`Скачиваем модель ${ollamaModel}…`);
            ({ code } = await compose(
              ["exec", "-T", "ollama", "ollama", "pull", ollamaModel],
              { env: ollamaEnv },
            ));
            if (code !== 0) {
              log.error(`ollama pull завершился с кодом ${code}.`);
              note(
                `Попробуйте вручную:\n` +
                  `  docker compose exec -T ollama ollama pull ${ollamaModel}`,
                "Ollama",
              );
            } else {
              ollamaPullDone = true;
              log.success(`Модель «${ollamaModel}» в Ollama готова.`);
            }
          }
        } catch (err) {
          log.error(err?.stack || String(err));
          note(
            `Вручную:\n` +
              `  docker compose --profile ollama up -d ollama\n` +
              `  docker compose exec -T ollama ollama pull ${ollamaModel}`,
            "Ollama",
          );
        }
      }
    }
  }

  const ollamaStep = !enableOllama
    ? "2. (Ollama выключена — пропускаем)"
    : ollamaPullDone
      ? `2. Ollama: модель «${ollamaModel}» уже скачана; при необходимости: docker compose --profile ollama up -d ollama`
      : "2. docker compose --profile ollama up -d ollama && \\\n   docker compose exec -T ollama ollama pull " +
        ollamaModel;

  const nextSteps = [
    "1. docker compose up -d           (или npm run up)",
    ollamaStep,
    rpBaseUrl
      ? "3. В n8n: Credentials → OpenAI, Base URL = " + rpBaseUrl
      : "3. Заполните RUNPOD_* в .env и подключите OpenAI credential в n8n",
    "4. Импортируйте workflows/webhook-ai-agent.json",
  ].join("\n");
  note(nextSteps, "Дальше");

  if (standalone) outro("Готово.");
}

function pickOrGen(existing, key) {
  const cur = existing.get(key);
  if (cur && cur !== "replace-with-openssl-rand-hex-32") return cur;
  return hex32();
}

function maskValue(v) {
  if (!v) return "";
  if (v.length <= 6) return "*".repeat(v.length);
  return `${v.slice(0, 3)}…${v.slice(-2)}`;
}

const isDirectRun = (() => {
  try {
    return resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  runConfigure().catch((err) => {
    log.error(err?.stack || String(err));
    process.exit(1);
  });
}
