# AI-Lab

Локальная "лаборатория" по работе с моделями: всё управление и оркестрация
крутится у вас на машине в Docker Compose, а тяжёлый GPU-inference вынесен в
**serverless RunPod** с посекундной оплатой и scale-to-zero.

```text
[Вы / Webhook]
      |
      v
+-------------------+        OpenAI API           +------------------------+
|  n8n (локально)   |  ----------------------->   |  RunPod Serverless     |
|  + Postgres       |  <-----------------------   |  vLLM + Qwen2.5-7B-AWQ |
|  + Langfuse       |        traces                +------------------------+
+-------------------+
      ^
      |  (опционально, для отладки промптов без оплаты облака)
      v
   Ollama
```

Стартовая модель: `Qwen/Qwen2.5-7B-Instruct-AWQ` — 4-битный AWQ влезает в 24 GB
(L4 / A10 / RTX 4090), быстро инферится на vLLM, поддерживает tool-calling для
n8n AI Agent.

---

## 1. Bootstrap локального стека

Требуется Docker 24+ / Docker Compose v2 и Node.js 20+ (только для конфигуратора).

**Рекомендуемый путь — единый TUI:**

```bash
npm install
npm start           # интерактивное меню: Configure / Stack / Exit
```

Меню в [scripts/lab.mjs](scripts/lab.mjs) объединяет всё, что нужно для жизни лаборатории:

- **Configure .env** — конфигуратор из [scripts/configure.mjs](scripts/configure.mjs)
  на [@clack/prompts](https://github.com/bombshell-dev/clack): авто-генерация секретов,
  сборка `RUNPOD_OPENAI_BASE_URL`, валидация. Перезапускается безопасно — текущий
  [.env](.env) подгружается как дефолты. Если вы включили локальный Ollama, после
  записи `.env` конфигуратор может сам выполнить `docker compose … up -d ollama` и
  `ollama pull` для выбранной модели (по согласию; нужен рабочий Docker Compose в PATH).
- **Manage stack** — обёртка над `docker compose`:
  - Start (опционально с профилем `ollama`)
  - Stop (опционально `-v` со сносом volume-ов, с двойным подтверждением)
  - Restart выбранных сервисов (multiselect)
  - Status (`compose ps`)
  - Logs (`compose logs -f`, Ctrl+C — возврат в меню, не выход из CLI)

Авто-определяется и `docker compose` v2, и `docker-compose` v1 (в TUI и в
`npm run up` / `down` / `logs` — через [scripts/compose-cli.mjs](scripts/compose-cli.mjs)).
Альтернативные shortcuts: `npm run configure`, `npm run up`, `npm run down`, `npm run logs`.

**Ручной путь (без Node):**

```bash
cp .env.example .env
openssl rand -hex 32   # -> N8N_ENCRYPTION_KEY
openssl rand -hex 32   # -> LANGFUSE_NEXTAUTH_SECRET
openssl rand -hex 32   # -> LANGFUSE_SALT

docker compose up -d
docker compose ps
```

Что запустится:

| Сервис    | URL                       | Назначение                           |
|-----------|---------------------------|--------------------------------------|
| n8n       | http://localhost:5678     | Оркестрация воркфлоу                 |
| Langfuse  | http://localhost:3000     | Трейсинг LLM-вызовов, $/запрос       |
| Postgres  | localhost:5432 (внутри)   | БД для n8n и Langfuse                |

В n8n залогиньтесь по `N8N_BASIC_AUTH_USER` / `N8N_BASIC_AUTH_PASSWORD` из `.env`.
В Langfuse зарегистрируйте первого пользователя через UI и создайте проект — получите
пару `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` (понадобятся, если будете
интегрировать трейсинг через HTTP-ноду n8n).

Опциональный локальный Ollama для дешёвой отладки промптов:

```bash
docker compose --profile ollama up -d ollama
docker compose exec ollama ollama pull qwen2.5:3b-instruct
# OpenAI-совместимый эндпоинт: http://ollama:11434/v1 (изнутри сети) или
# http://localhost:11434/v1 (с хоста)
```

---

## 2. Развернуть модель на RunPod Serverless

1. Зарегистрируйтесь на [runpod.io](https://www.runpod.io/), пополните баланс,
   в **Settings → API Keys** создайте ключ → запишите в `.env` как
   `RUNPOD_API_KEY`.
2. **Serverless → New Endpoint → Quick Deploy → vLLM**.
3. Параметры:
   - **Model**: `Qwen/Qwen2.5-7B-Instruct-AWQ`
   - **Quantization**: `awq_marlin` (выберется автоматически по AWQ)
   - **Max Model Length**: `8192` (можно `16384`, но дольше cold start)
   - **GPU**: `24 GB` пул — `L4` / `A10` / `RTX 4090` (по доступности и цене)
   - **Workers**: `Min = 0`, `Max = 1` (для лаборатории), `Idle Timeout = 5s`
   - **Flashboot**: `Enabled` — критично для быстрого cold start
   - **Execution Timeout**: `300s`
4. После деплоя на странице эндпоинта скопируйте:
   - `Endpoint ID` → `RUNPOD_ENDPOINT_ID` в `.env`
   - Соберите `RUNPOD_OPENAI_BASE_URL` =
     `https://api.runpod.ai/v2/<RUNPOD_ENDPOINT_ID>/openai/v1`
5. Smoke-test через curl (имя модели **должно совпадать** с тем, что задали при деплое):

```bash
source .env
curl -sS "$RUNPOD_OPENAI_BASE_URL/chat/completions" \
  -H "Authorization: Bearer $RUNPOD_API_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"model\": \"$RUNPOD_MODEL\",
    \"messages\": [{\"role\":\"user\",\"content\":\"Say hi in one short sentence.\"}],
    \"max_tokens\": 64
  }"
```

Первый запрос после простоя — холодный (5–30 с в зависимости от GPU и того,
закеширован ли образ воркера). Последующие — десятки/сотни мс на токен.

> Кастомный worker. Если в будущем понадобится своя пре/пост-обработка —
> в `runpod/` лежит заготовка `Dockerfile` + `handler.py`. По умолчанию для старта
> используем готовый vLLM-template из RunPod, ничего самим собирать не нужно.

---

## 3. Подключить n8n к RunPod

В n8n: **Credentials → New → OpenAI**:

- **API Key** = `RUNPOD_API_KEY`
- **Base URL** = `https://api.runpod.ai/v2/<RUNPOD_ENDPOINT_ID>/openai/v1`
- **Organization ID** = (пусто)

В нодах **OpenAI Chat Model** / **AI Agent** в поле **Model** введите имя модели
вручную (выпадающий список подтянется не всегда — RunPod не отдаёт `/models`
для всех конфигураций):

```text
Qwen/Qwen2.5-7B-Instruct-AWQ
```

---

## 4. Тестовые воркфлоу

### 4.1. Локальная LLM — `workflows/local-llm.json`

Минимальный «hello world» полностью на **локальной Ollama**, без webhook,
без агента и без облака. Идеально для первой проверки связки и для отладки
промптов за $0:

```text
Manual Trigger → Set (prompt) → Basic LLM Chain (Ollama: qwen2.5:3b-instruct)
```

Подготовка (один раз):

```bash
docker compose --profile ollama up -d ollama
docker compose exec ollama ollama pull qwen2.5:3b-instruct
```

Импорт: **Workflows → Import from File** → `workflows/local-llm.json`. Затем:

1. Откройте ноду **Ollama Chat Model** → поле **Credential to connect with** →
   **Create New Credential**:
   - **Base URL** = `http://ollama:11434`
     (сервисный hostname в docker-сети `ai-lab`; имя контейнера `ai-lab-ollama-1`
     использовать не нужно — оно нестабильно при переименовании проекта).
2. При желании отредактируйте текст в ноде **Set prompt**.
3. Нажмите **Test workflow** — ответ модели появится в выходе **Basic LLM Chain**.

Хотите переключить тот же флоу на облачный RunPod — замените ноду на
**OpenAI Chat Model** с credential из раздела 3 и моделью `Qwen/Qwen2.5-7B-Instruct-AWQ`.

### 4.2. Через webhook — `workflows/webhook-ai-agent.json`

```text
Webhook (POST /chat) → AI Agent (Qwen2.5 на RunPod) → Respond to Webhook
```

Импорт: **Workflows → Import from File** → `workflows/webhook-ai-agent.json`. Затем:

1. Откройте ноду **OpenAI Chat Model** и выберите свой credential RunPod.
2. Активируйте workflow (Active toggle).
3. Скопируйте Production webhook URL и проверьте:

```bash
curl -X POST 'http://localhost:5678/webhook/chat' \
  -H 'Content-Type: application/json' \
  -d '{"message":"Привет! Расскажи про себя в двух предложениях."}'
```

---

## 5. Гигиена расходов

Облачный GPU стоит денег даже когда "почти ничего не делает". Минимальный набор
правил, чтобы не словить неожиданный счёт:

- **`Min Workers = 0`** на RunPod-эндпоинте — иначе платите 24/7. Соглашаемся
  на cold start как на плату за scale-to-zero.
- **`Idle Timeout = 5s`** — чем меньше, тем быстрее воркер засыпает после
  ответа. Если нагрузка пачками — поставьте 30–60 с, чтобы не платить за
  повторные cold start.
- **`Max Workers = 1`** в лаборатории. Поднимайте только когда реально нужен
  параллелизм — иначе один кривой цикл в n8n легко поднимет 10 воркеров.
- **Spending Limit** в RunPod Billing — обязательный жёсткий лимит на месяц.
- **Дебажьте промпты на Ollama**, не на облаке. Маленький Qwen2.5-3B на CPU
  отвечает медленно, но идеально подходит для проверки логики промптов и
  структуры tool-calls — счёт за это $0.
- **Логи в Langfuse**. Каждый запрос → токены (prompt/completion) → стоимость.
  Без этого вы не увидите, какой именно агент в n8n "съедает" бюджет.
- **`max_tokens`** в каждой ноде LLM. Безлимитный ответ модели = безлимитный
  счёт.
- **Проверяйте конкурентность n8n**. Webhook + AI Agent в цикле без rate-limit
  легко выжигает квоту за минуты.

---

## Структура репозитория

```text
.
├── docker-compose.yml          # n8n + postgres + langfuse (+ ollama profile)
├── .env.example                # шаблон переменных окружения
├── package.json                # npm scripts: configure / up / down / logs
├── postgres/init/              # init-скрипт: создаёт БД для Langfuse
├── runpod/                     # опциональный кастомный worker (заготовка)
│   ├── Dockerfile
│   ├── handler.py
│   └── README.md
├── scripts/
│   ├── lab.mjs                 # npm start: главное меню (configure + manage stack)
│   ├── configure.mjs           # TUI-конфигуратор .env на @clack/prompts
│   └── lib/
│       ├── env.mjs             # парсер/рендер .env с сохранением структуры
│       └── docker.mjs          # обёртка над docker compose (v1/v2)
└── workflows/
    ├── local-llm.json          # пример: Manual Trigger → Basic LLM Chain (Ollama)
    └── webhook-ai-agent.json   # пример: Webhook → AI Agent → Respond (RunPod)
```
