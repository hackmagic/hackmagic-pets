# ===== AI 微服务镜像 =====
FROM python:3.12-slim

WORKDIR /app

# 系统依赖（opencv 需要）
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 libglib2.0-0 && \
    rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 非 root 运行（最小权限）
RUN useradd --create-home --uid 10001 appuser
COPY --chown=appuser:appuser . .
USER appuser

ENV PYTHONUNBUFFERED=1
# 仅在容器网络内暴露（对外由 Rust 核心服务代理）；不映射到宿主机
EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
