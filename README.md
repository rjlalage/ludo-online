# 🎲 Ludo Fair — online 4-player Ludo with truly fair dice

Play Ludo with friends **from their own homes**. Every dice roll comes from the phone's secure random
generator — each face has exactly a 1-in-6 chance and the dice never looks at what anyone needs.

## Download
- **Android APK:** [LudoFair.apk](https://github.com/rjlalage/ludo-online/releases/latest/download/LudoFair.apk)
- **Play in browser (no install):** https://rjlalage.github.io/ludo-online/

## How to play online
1. Enter your name → **Create Online Room**.
2. Tap **Share link** and send it on WhatsApp (or tell friends the 5-letter code).
3. Friends open the app → type the code → **Join**. 2–4 players; add computers for empty seats.
4. Room creator taps **Start**. The game runs on a free Cloudflare server (`worker/`), so anyone — even the creator — can close the app and rejoin; the game keeps going.

## Rules
- Roll a 6 to bring a token out. A 6, a capture, or reaching home gives another roll.
- Three 6s in a row loses the turn. Star and start squares are safe.
- Exact roll needed to reach home. First to bring all 4 tokens home wins.
- 💬 In-game chat with quick messages (lobby and game).
- ⏱ 1-minute turn timer online: if time runs out, the dice rolls automatically and the move is made automatically.

## How it works
- `www/engine.js` — rules + fair dice (`crypto.getRandomValues` with rejection sampling)
- `worker/index.js` — online game server (Cloudflare Workers + Durable Objects, free plan): each room runs on the server, rolls the dice and runs the 1-minute timers
- `www/hostcore.js` — the referee logic, shared by the server and offline mode
- `www/net.js` — connects the app to the server (auto-reconnect)
- `www/app.js` — board, lobby, animations
- Every push to `main`: GitHub Actions builds the APK and website; Cloudflare redeploys the server.
- Server: https://ludo-fair.rjlalage.workers.dev
