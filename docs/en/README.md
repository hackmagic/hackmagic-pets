# hackmagic-pets (English)

**AI pet of the AI era** — a digital life that can see, move, hear, and perform.

> Everyone who feels lonely deserves a life that understands them.

---

## ✨ Concept

An AI pet in the AI era is not a "machine" but **a digital life that grows, remembers, and accompanies you**.
It interacts with you via voice, touch, and mouse in real time; proactively observes your habits; has its own emotions and mischievous habits;
and can be fully customized (model / actions / music / commands). It combines **companion + entertainment + tools**.

## 🎯 Key Features

| System | Capabilities |
|--------|--------------|
| Input | Voice / Touch / Click zones / Mouse gestures |
| Parse | Voice(NLU) / Mouse track / Image / Video |
| Response | Idle mode / Active mode |
| Pet behavior | Mischief / Quiet / Eat icons / Throw icons |
| Action | Joint control / Scripts / Visual tweaker / AI-generated actions |
| Model | AI 3D modeling / Import-export |
| Music | Import / Trim / Pitch / Effects / Music box |
| Quick command | Highest priority / Custom triggers / Interrupt policy |
| i18n | zh-CN / en-US / ja-JP, auto-detect |
| Monetization | VIP / Monthly / Revenue share / Pay-as-you-go |
| System | Local file search / Security monitor / Config / Pet action log |
| Creator Studio | One sentence → asset pack (image/voice/action/interaction) |
| Store | Publish / Review / Purchase / Download / Revenue split |

## 🏗 Tech Stack

- **Client**: Tauri v2 + React + TypeScript + Three.js
- **Server**: Rust (Axum) core (users/billing/store/resource)
- **AI service**: Python (FastAPI) (video→action / 3D model / multimodal)
- **Database**: PostgreSQL 16 + pgvector (in-memory fallback)
- **Cache/Queue**: Redis + NATS (fallback in-memory)
- **Storage**: S3-compatible (fallback local)
- **Payment**: WeChat / Alipay / Stripe (mock when unconfigured)
- **Monitoring**: Prometheus metrics (`/metrics`)
- **Deploy**: Docker Compose + GitHub Actions (CI/CD)

## 📁 Structure

```
hackmagic-pets/
├── client/       # Desktop client (Tauri + React + Three.js)
├── server/       # Rust core service (Axum)
├── ai-service/   # Python AI service (FastAPI)
├── tests/        # E2E + perf tests
└── docs/         # Documentation (Chinese; English in docs/en/)
```

## 🚀 Quick Start

### One-click start (Windows / Linux / macOS)
```bash
# Windows
start.bat              # full start (double-click)
start.bat check        # check only

# PowerShell
.\start.ps1 -Check

# Linux / macOS
chmod +x start.sh && ./start.sh --check
```
Auto: env check → port conflict detect(auto-switch) → install deps → compile check → start services.

### Manual
```bash
cd server && cargo run                # http://localhost:8080
cd ai-service && uvicorn app.main:app --port 8001
cd client && npm install && npm run dev   # http://localhost:1420
```

### Shortcuts
`D` dance · `S` music · `M` music box · `Q` quiet · `T` mischief · 📋 pet action log

## 📄 License

GPL-3.0. See [LICENSE](../../LICENSE).

---

*For full documentation, see [docs/README.md](../README.md) (Chinese).*
