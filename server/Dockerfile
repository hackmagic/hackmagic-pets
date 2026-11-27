# ===== 构建阶段 =====
# 注：不能再用 rust:1.82 —— 传递依赖 cpufeatures v0.3.0 需要 edition2024，
# 该特性在 Cargo 1.85 才稳定；锁在 1.82 会导致镜像构建必然失败。
# 这里用 stable，并随 Cargo.lock 一起由 CI 的 rust-toolchain stable 保持一致。
FROM rust:1.85-alpine AS builder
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
