"""Заготовка кастомного handler для RunPod Serverless.

Для старта лаборатории НЕ используется: мы используем стандартный
OpenAI-совместимый эндпоинт из шаблона vLLM в RunPod. Этот файл —
точка расширения, когда понадобится своя логика поверх vLLM.

Запуск локально (без GPU vLLM не поднимется, проверяется только маршрутизация):

    pip install runpod
    python handler.py
"""

from __future__ import annotations

import os
from typing import Any

import runpod


MODEL_NAME = os.environ.get("MODEL_NAME", "Qwen/Qwen2.5-7B-Instruct-AWQ")


def handler(event: dict[str, Any]) -> dict[str, Any]:
    """RunPod Serverless вызывает эту функцию на каждый job.

    Формат входа — произвольный JSON в `event["input"]`. Здесь мы просто
    проксируем `messages` дальше; в реальном кастомном воркере на этом месте
    идёт вызов vLLM engine, гард-рейлы, постобработка и т.д.
    """
    payload = event.get("input", {}) or {}
    messages = payload.get("messages", [])

    return {
        "model": MODEL_NAME,
        "echo": {"messages": messages},
        "note": "Replace this stub with a real vLLM call when needed.",
    }


if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
