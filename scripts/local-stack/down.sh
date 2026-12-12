#!/bin/bash
ROOT="${1:-/home/user/stack}"
pkill -f "auth serve" >/dev/null 2>&1 || true
pkill -f "postgrest pgrst.conf" >/dev/null 2>&1 || true
pkill -f "postgres -D pgdata" >/dev/null 2>&1 || true
echo "پشتهٔ آزمایشی محلی خاموش شد ($ROOT)"
