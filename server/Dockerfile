# ===== 构建阶段 =====
#
# 为什么不钉死小版本：这份 Dockerfile 曾钉在 rust:1.82，而 Cargo.lock 里陆续进来了
# 需要更高工具链的传递依赖（cpufeatures 要 edition2024 → 1.85；home 要 1.88；
# icu_* 要 1.86）。每次依赖漂移都会让镜像构建失败，而 CI 的 server 作业用
# `rust-toolchain@stable` 却能过 —— 两边版本不一致，红绿灯也就不可信。
#
# 因此这里跟随官方 `rust:alpine` tag（= 最新 stable 的 Alpine 变体），与 CI 同一策略：
# 依赖需要多新的编译器就自动用多新的。
#
# 注意官方镜像**没有** `stable-alpine` 这种写法，Alpine 变体的 tag 形如
# `rust:alpine` / `rust:1.98-alpine` / `rust:1.98-alpine3.24`。
# 需要可复现构建时用 digest 固定（FROM rust:alpine@sha256:...），而不是钉小版本号。
FROM rust:alpine AS builder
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
