# Quest Kit Explorer

An internal web tool for exploring, selecting, and submitting IC design kit runs.
Built with Next.js 14 (frontend) and FastAPI (backend), with a local Ollama LLM assistant.

---

## Quick Start (Offline)

```bash
cd kit_explorer
./start.sh
```

Open **http://localhost:3000** in your browser.

The launcher will:
1. Install Python packages from the bundled `backend/wheels/` directory (no internet needed).
2. Start the FastAPI backend on port 8000.
3. Start the Next.js frontend on port 3000.

> **Ctrl+C** stops both processes.

---

## System Requirements

| Component | Minimum version |
|-----------|----------------|
| Python    | 3.10+          |
| Node.js   | 18+            |
| pip3      | any recent     |
| OS        | Linux / macOS  |

No internet connection is needed after this repository is cloned.

---

## Python Dependencies

All wheels are bundled in `backend/wheels/`. The one-line offline install:

```bash
pip3 install --no-index --find-links backend/wheels -r backend/requirements.txt
```

| Package | Version | Purpose |
|---------|---------|---------|
| fastapi | 0.111.0 | REST API framework |
| uvicorn[standard] | 0.30.1 | ASGI server |
| pyjwt | 2.8.0 | JWT auth tokens |
| pydantic | 2.7.1 | Request/response validation |
| python-multipart | 0.0.9 | Form data parsing |
| anthropic | ≥0.40.0 | Claude API client (optional) |
| httpx | ≥0.27.0 | Async HTTP (Ollama calls) |
| python-dotenv | ≥1.0.0 | `.env` file loading |

Transitive deps bundled: `starlette`, `anyio`, `h11`, `httpcore`, `pydantic-core`, `annotated-types`, `sniffio`, `idna`, `certifi`, `click`, `uvloop`, `watchfiles`, `websockets`, `jinja2`, `PyYAML`, `rich`, `typer`, and more.

---

## Node.js Dependencies

`node_modules/` is committed — no `npm install` needed.

| Package | Version | Purpose |
|---------|---------|---------|
| next | 14.2.3 | React framework / SSR / routing |
| react | ^18 | UI library |
| react-dom | ^18 | DOM bindings |
| tailwindcss | ^3.3.0 | Utility-first CSS |
| typescript | ^5 | Type checking |
| @types/react | ^18 | React type defs |
| @types/node | ^20 | Node type defs |
| autoprefixer | ^10 | PostCSS plugin |
| postcss | ^8 | CSS build tooling |

---

## Optional: AI Assistant

The AI assistant panel works with **Ollama** (local, no internet):

```bash
# Install Ollama from https://ollama.com (one-time, needs internet)
ollama pull llama3.2        # ~2 GB download
```

Then it is available offline. To use a different model:

```bash
# backend/.env
OLLAMA_MODEL=tinyllama
OLLAMA_HOST=http://localhost:11434
```

The app falls back gracefully when no model is running — it just disables the AI panel.

---

## Environment Variables

### `backend/.env`

```env
# Optional — enables Claude Haiku via Anthropic API
ANTHROPIC_API_KEY=

# Ollama (default, local LLM)
OLLAMA_HOST=http://localhost:11434
OLLAMA_MODEL=llama3.2

# System alive-check endpoint (for Run page)
SYSTEM_HOST=http://your-system:9000
RUN_TOKEN_CMD=quest token
```

### `frontend/.env.local`

```env
# Must point to the backend host when deploying remotely
NEXT_PUBLIC_BACKEND_URL=http://localhost:8000
```

---

## User Guide

### 1 — Register / Login

Navigate to `http://localhost:3000`. First time: click **Register** and create an account.
Credentials are stored locally in `backend/kit_explorer.db` (SQLite).

### 2 — Projects (Projects page)

Create a project or open an existing one. A project holds all your kit selections,
flow paths, LSF config, and run history. Projects auto-save as you work.

### 3 — Kit Selection (Kit page)

1. Enter the **release path** — a directory where each subdirectory is a kit folder,
   and each kit folder contains view directories directly (no intermediate `views/` subfolder).
2. Click **Load**. The kits are scanned and grouped by type (FLK, PMK, CDM, etc.).
3. Toggle **views** and **QA flows** globally, or per-kit using the inline selector.
4. Selected kits appear in the **Selected Kits** panel on the right.

### 4 — Project Details (Project page)

Fill in metadata: tech node, customer, DK version, release date, JIRA number, etc.
Also configure path-based flows (CROSSFIRE, RUNCV, VALKIT, PARTIAL_QA).

### 5 — LSF Config (LSF page)

Choose job queues (normal / short / long / priority / gpu) and set per-flow
parallel job limits.

### 6 — Run (Run page)

1. **Token** — run the command shown (configured via `RUN_TOKEN_CMD` env var) and paste the output token. Saved to your user profile.
2. **System Check** — pings `SYSTEM_HOST/alive` with your token. In demo mode, any token passes.
3. **Submit** — sends all selected kits, flows, views, project details, and LSF config to the backend. The job runs in the background and cycles `submitted → running → done`.

### 7 — Monitor (Monitor page)

View run history, per-kit / per-flow statuses, and refresh from disk.

### AI Assistant

Click **AI Assistant** in the left sidebar (the ✦ icon under Tools).
The panel persists across all pages. You can ask it to:
- List or review selected kits
- Explain a QA flow
- Select / deselect kits by name or type
- Summarise your current configuration

---

## Ports

| Service | Port | URL |
|---------|------|-----|
| Frontend | 3000 | http://localhost:3000 |
| Backend API | 8000 | http://localhost:8000 |
| Ollama | 11434 | http://localhost:11434 |

---

## Database

SQLite file at `backend/kit_explorer.db`. Created automatically on first run.
Schema is initialised by `init_db()` in `backend/main.py`.
Migrations (adding new columns) run automatically via `ALTER TABLE … ADD COLUMN` inside `init_db()`.
