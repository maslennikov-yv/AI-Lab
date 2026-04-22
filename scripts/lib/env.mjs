import { readFile } from "node:fs/promises";

/**
 * Минимальный парсер .env-формата.
 * Возвращает Map<key, value>, чтобы сохранить порядок появления.
 */
export async function parseEnvFile(path) {
  const text = await readFile(path, "utf8");
  return parseEnvText(text);
}

export function parseEnvText(text) {
  const result = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result.set(key, value);
  }
  return result;
}

/**
 * Рендерит .env, сохраняя структуру (порядок ключей и комментарии-заголовки)
 * исходного шаблона. Значения берутся из `values` (Map | object).
 * Если в шаблоне есть ключ, которого нет в `values`, оставляем значение шаблона.
 * Ключи из `values`, которых нет в шаблоне, дописываются в конец.
 */
export async function renderEnvFromTemplate(templatePath, values) {
  const template = await readFile(templatePath, "utf8");
  const valuesMap = values instanceof Map ? values : new Map(Object.entries(values));
  const seen = new Set();
  const out = [];

  for (const rawLine of template.split(/\r?\n/)) {
    const line = rawLine;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      out.push(line);
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) {
      out.push(line);
      continue;
    }
    const key = line.slice(0, eq).trim();
    const newValue = valuesMap.has(key) ? valuesMap.get(key) : line.slice(eq + 1);
    out.push(`${key}=${formatValue(newValue)}`);
    seen.add(key);
  }

  const extras = [];
  for (const [key, value] of valuesMap) {
    if (!seen.has(key)) extras.push(`${key}=${formatValue(value)}`);
  }
  if (extras.length) {
    out.push("", "# ---------- Extra (added by configurator) ----------", ...extras);
  }

  let text = out.join("\n");
  if (!text.endsWith("\n")) text += "\n";
  return text;
}

function formatValue(value) {
  if (value === undefined || value === null) return "";
  const s = String(value);
  if (s === "") return "";
  if (/[\s#"'`$\\]/.test(s)) {
    return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return s;
}
