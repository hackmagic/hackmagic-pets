# AI Pet · User Manual (English)

> A guide for pet owners. Make your AI pet talk, dance, and keep you company.

---

## 1. Getting Started

### 1.1 Launch
- **Windows**: double-click `start.bat`
- **macOS/Linux**: `./start.sh`
- The script auto-checks the environment, handles ports, and starts services.

After startup, open the frontend URL (default `http://localhost:1420`).

### 1.2 What You See
- A **cartoon pet** in the center (pink cat by default)
- Bottom control bar: actions / music / language / quiet / voice / tweaks
- Top buttons: Creator Studio / Store / Pets / Log

---

## 2. Interacting with Your Pet

| Action | Effect |
|--------|--------|
| **Drag the pet** | Rotate view; pet "watches" you |
| **Flick mouse quickly** | Pet throws colorful icons |
| **Single click** | Say hello |
| **Double click** | Make the pet spin |

### Shortcuts
| Key | Function |
|-----|----------|
| `D` | Dance |
| `S` | Play/pause music |
| `M` | Music box (spin faster = faster music) |
| `Q` | Quiet mode |
| `T` | Mischief |
| **Long press** | Open command menu |

### Voice Control
Click the 🎙 button (requires browser support):
- Say "pet" to wake
- Say "dance", "music", "quiet", etc.

---

## 3. Raising Your Pet

### Growth System
- Interact more (drag, play, talk) → increases **trust**
- Trust accumulates → **growth level** up (Lv.1 → Lv.5)
- Pet **cares for you**: reminds you to rest after long work

### Multiple Pets
Click 🐾 button:
- Switch pets (pink cat / blue dog / purple rabbit)
- View each pet's growth level and trust

### Personality
- **Mischief** (T): pet eats icons, acts naughty
- **Quiet** (Q): doesn't disturb your work

---

## 4. Creator Studio (AI Pet Generation)

Click 🎨 **Creator Studio**:
1. Enter a sentence, e.g. "a blue dog that dances and wags its tail when happy"
2. Click **✨ Generate**
3. Pet plays the action, generates a skin image, synthesizes voice
4. Set a price and **🚀 publish to store**

---

## 5. Store (Buy / Publish)

Click 🛍 **Store**:
- **Browse**: published items
- **Buy**: mock payment, then download
- **Publish**: publish your creations, set price and share ratio

### Account
- **Login required**: publishing and buying in the store/studio require a signed-in session; when signed out the UI shows "Please sign in first" (no auto-registration anymore)
- Register with an email and a password (at least 6 characters)
- Admin: created only when the deployment explicitly sets `ADMIN_EMAIL` + `ADMIN_PASSWORD`; there is **no built-in default credential**. Admins review items and process refunds.

---

## 6. Music and Action Tweaks

### Music
- Import local music files
- Supports: play/pause, pitch, speed, EQ, reverb

### Action Tweaks (🎚)
- **Amplitude**: slider adjusts movement range
- **Speed**: slider adjusts movement speed
- Real-time effect

---

## 7. Pet Action Log

Click 📋 **Log**:
- **Real-time record**: all pet actions (dance, mischief, eat/throw icons, care, level up)
- **Filter**: by action type / source
- **Directory**: configurable (default `logs/pet/`)
- **Export**: TXT or JSON to local directory

---

## 8. System Functions

Click 🛠 **System**:
- **Local file search**: scan a folder, semantic search
- **Security monitor**: simulated alerts (toggleable)
- **Config**: reset / export JSON

---

## 9. Multi-language

The bottom language dropdown switches **Chinese / English / Japanese**.
Pet conversations auto-match your input language.

---

## 10. FAQ

**Q: Pet won't move?**
A: Maybe in quiet mode; press `Q` or click 🔔.

**Q: Voice not responding?**
A: Browser must support Web Speech API and grant microphone access.

**Q: Store is empty?**
A: Creators must publish and admin must approve. Ensure server is running.

**Q: Port occupied?**
A: The start script auto-switches ports; check its output.

---

*Have fun with your little pet! 🐾*
