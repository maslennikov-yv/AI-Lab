# Кастомный RunPod Serverless worker (опционально)

**По умолчанию для лаборатории не нужен** — мы используем готовый шаблон
`runpod/worker-vllm` из RunPod UI. Эта папка — заготовка на будущее: когда
понадобится своя пре/пост-обработка, мульти-модельный роутинг, RAG прямо в
воркере и т.п.

## Когда переходить на свой воркер

- нужно склеить несколько моделей в одном вызове (например, классификатор +
  основной LLM);
- нужен нестандартный chat template или системные guard-rails на стороне
  GPU-воркера;
- хотите подложить свои LoRA-адаптеры без отдельного эндпоинта.

## Как собрать и задеплоить

```bash
# 1. Сборка
docker build -t <your-dockerhub>/ai-lab-worker:0.1 ./runpod
docker push <your-dockerhub>/ai-lab-worker:0.1

# 2. В RunPod: Serverless → New Endpoint → "Custom Source" →
#    Container Image: <your-dockerhub>/ai-lab-worker:0.1
#    GPU: 24 GB (L4 / A10 / 4090), Min Workers = 0, Flashboot = on
```

## Проверка локально (без GPU vLLM не запустится, но handler — да)

```bash
pip install runpod
python runpod/handler.py
```
