FROM python:3.14-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN groupadd --system scaprin && useradd --system --gid scaprin scaprin
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY --chown=scaprin:scaprin . .
USER scaprin
EXPOSE 8000
CMD ["sh", "-c", "python manage.py migrate --noinput && exec uvicorn scaprin.asgi:application --host 0.0.0.0 --port 8000 --ws websockets-sansio --ws-max-size 48000 --no-proxy-headers"]
