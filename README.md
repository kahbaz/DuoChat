AI Group Chat — Extended
Includes:
- Dockerfile + docker-compose (app + coturn)
- Multi-peer WebRTC signaling (peer-to-peer offers/answers per socket id)
- Role management: promote/demote, kick/ban endpoints and admin UI hooks
- SQLite persistence, uploads, AI endpoint

Run locally:
1. npm install
2. node server.js
3. Open http://localhost:3000

Run with Docker Compose:
1. Copy .env.example to .env and set OPENAI_API_KEY if desired
2. docker-compose up --build
3. App on port 3000; coturn will be available as 'turn' service

Notes:
- This is a demo scaffold. For production: secure sessions, set strong secrets, use HTTPS, configure TURN properly, scale signaling with rooms, persist bans to DB, sanitize inputs.


## GitHub Actions CI

Workflows added:
- .github/workflows/render-deploy.yml (auto-run on push)
- .github/workflows/fly-deploy.yml (requires FLY_API_TOKEN secret)
- .github/workflows/railway-note.yml (instructions placeholder)

Follow provider docs to connect this GitHub repo for one-click deploy.
