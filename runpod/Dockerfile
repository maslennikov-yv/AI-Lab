# Заготовка кастомного RunPod Serverless worker.
# Для старта лаборатории НЕ используется — берём готовый vLLM template из RunPod UI.
# Подробности и команды сборки см. в runpod/README.md.

FROM runpod/worker-vllm:stable-cuda12.1.0

ENV MODEL_NAME=Qwen/Qwen2.5-7B-Instruct-AWQ \
    QUANTIZATION=awq_marlin \
    MAX_MODEL_LEN=8192 \
    GPU_MEMORY_UTILIZATION=0.92 \
    TRUST_REMOTE_CODE=1

WORKDIR /app
COPY handler.py /app/handler.py

CMD ["python", "-u", "/app/handler.py"]
