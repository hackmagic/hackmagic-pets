# ===== 构建阶段 =====
FROM rust:1.82-alpine AS builder
WORKDIR /app

# 依赖缓存（先拷贝 Cargo 文件）
RUN apk add --no-cache musl-dev pkgconfig
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo "fn main() {}" > src/main.rs \
    && cargo build --release 2>/dev/null || true \
    && rm -rf src

# 构建真实源码
COPY . .
RUN cargo build --release

# ===== 运行阶段 =====
FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata && adduser -D pets
WORKDIR /app
COPY --from=builder /app/target/release/hackmagic-pets-server /usr/local/bin/server

USER pets
EXPOSE 8080
ENV APP_ENV=prod
CMD ["server"]
