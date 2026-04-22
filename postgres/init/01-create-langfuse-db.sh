#!/bin/bash
# Создаёт отдельную БД для Langfuse при первом старте контейнера postgres.
# Запускается автоматически из /docker-entrypoint-initdb.d.
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
    SELECT 'CREATE DATABASE "${LANGFUSE_DB}"'
    WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${LANGFUSE_DB}')\gexec
    GRANT ALL PRIVILEGES ON DATABASE "${LANGFUSE_DB}" TO "${POSTGRES_USER}";
EOSQL
