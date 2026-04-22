#!/usr/bin/env node
// Прокси к docker compose / docker-compose — тот же детект, что в lab.mjs (docker.mjs).
// Используется npm-скриптами up / down / logs на машинах только с docker-compose v1.

import { compose, detectComposeBin } from "./lib/docker.mjs";

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("usage: node scripts/compose-cli.mjs <compose-args...>");
  console.error("example: node scripts/compose-cli.mjs up -d");
  process.exit(1);
}

try {
  detectComposeBin();
} catch (err) {
  console.error(err?.message || String(err));
  process.exit(127);
}

const { code } = await compose(args);
process.exit(code ?? 1);
