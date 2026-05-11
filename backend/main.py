import io
import json
import os
import sqlite3
import hashlib
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional

from dotenv import load_dotenv
load_dotenv(Path(__file__).parent / ".env")

import anthropic
import httpx
import jwt
import asyncio
from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY", "")
AI_AVAILABLE = bool(ANTHROPIC_API_KEY)

OLLAMA_HOST  = os.getenv("OLLAMA_HOST",  "http://localhost:11434")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2")

SYSTEM_HOST      = os.getenv("SYSTEM_HOST", "http://localhost:9000")
RUN_TOKEN_CMD    = os.getenv("RUN_TOKEN_CMD", "quest token")

app = FastAPI(title="Kit Explorer API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

SECRET_KEY = "kit-explorer-secret-key-change-in-production"
ALGORITHM = "HS256"
DB_PATH = os.path.join(os.path.dirname(__file__), "kit_explorer.db")

QA_FLOWS = {"CROSSFIRE", "DATASHEETCHECKER", "NDM_GENERATION", "PARTIAL_QA", "RUNCV", "VALKIT", "VVK"}
PATH_FLOWS = {"CROSSFIRE", "RUNCV", "VALKIT"}  # flows that need a single path
DUAL_PATH_FLOWS = {"PARTIAL_QA"}               # flows that need CELL_LIST and PVT_LIST paths


def init_db():
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("""CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        knox_id TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )""")
    c.execute("""CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
    )""")
    c.execute("""CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        run_job_path TEXT NOT NULL,
        kits_flows TEXT NOT NULL,
        status_data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id)
    )""")
    # Migration: add run_token column if not yet present
    try:
        c.execute("ALTER TABLE users ADD COLUMN run_token TEXT DEFAULT NULL")
        conn.commit()
    except Exception:
        pass  # column already exists
    conn.close()


init_db()


# ---------- Pydantic models ----------

class RegisterRequest(BaseModel):
    first_name: str
    last_name: str
    knox_id: str
    password: str
    password_confirmation: str


class LoginRequest(BaseModel):
    knox_id: str
    password: str


class SearchRequest(BaseModel):
    path: str


class RunTokenRequest(BaseModel):
    token: str


class SubmitRunRequest(BaseModel):
    project_id: int
    release_path: str
    selected_kits: List[Dict[str, Any]]   # [{name, type, selected_flows: [str]}]
    selected_views: List[str] = []
    selected_qa_flows: List[str] = []
    flow_paths: Dict[str, Any] = {}
    project_details: Dict[str, Any] = {}
    pvt_list_checker: Dict[str, Any] = {}
    lsf_config: Dict[str, Any] = {}


class SaveProjectRequest(BaseModel):
    name: str
    data: Dict[str, Any]


class FlowPathConfig(BaseModel):
    path: Optional[str] = None
    cell_list_path: Optional[str] = None
    pvt_list_path: Optional[str] = None


class DownloadRequest(BaseModel):
    release_path: str
    views: List[str]
    kits: Dict[str, List[str]]
    project_details: Dict[str, Any]
    pvt_list_checker: Optional[Dict[str, str]] = None
    run_controller: Dict[str, Any]


class RunCreateRequest(BaseModel):
    run_job_path: str
    kits_flows: Dict[str, List[str]]


class RunStatusPatchRequest(BaseModel):
    kit: str
    flow: str
    status: str


class ChatMessage(BaseModel):
    role: str   # "user" | "assistant"
    content: str


class ChatRequest(BaseModel):
    messages: List[ChatMessage]


class KitChatContext(BaseModel):
    release_path: str = ""
    available_kits: Dict[str, List[str]] = {}   # {type: [name, ...]}
    selected_kits: List[Dict[str, Any]] = []
    available_flows: List[str] = []
    selected_flows: List[str] = []
    available_views: List[str] = []
    selected_views: List[str] = []
    flow_paths: Dict[str, Dict[str, str]] = {}  # {flow: {path?, cell_list_path?, pvt_list_path?}}
    project_tech: str = ""
    project_customer: str = ""


class KitChatRequest(BaseModel):
    messages: List[ChatMessage]
    context: KitChatContext
    model: Optional[str] = None


class FileChatContext(BaseModel):
    file_path: Optional[str] = None
    file_name: Optional[str] = None
    content: Optional[str] = None    # text content already loaded by frontend
    is_partial: bool = False          # true when only a tail/chunk is loaded


class FileChatRequest(BaseModel):
    messages: List[ChatMessage]
    context: FileChatContext
    model: Optional[str] = None


# ---------- Auth helpers ----------

def hash_password(password: str) -> str:
    return hashlib.sha256(password.encode()).hexdigest()


def create_token(knox_id: str) -> str:
    payload = {"sub": knox_id, "exp": datetime.utcnow() + timedelta(days=7)}
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def get_current_user(credentials: HTTPAuthorizationCredentials = Depends(HTTPBearer())):
    try:
        payload = jwt.decode(credentials.credentials, SECRET_KEY, algorithms=[ALGORITHM])
        knox_id = payload.get("sub")
        if not knox_id:
            raise HTTPException(status_code=401, detail="Invalid token")
        conn = sqlite3.connect(DB_PATH)
        c = conn.cursor()
        c.execute("SELECT id, first_name, last_name, knox_id FROM users WHERE knox_id = ?", (knox_id,))
        user = c.fetchone()
        conn.close()
        if not user:
            raise HTTPException(status_code=401, detail="User not found")
        return {"id": user[0], "first_name": user[1], "last_name": user[2], "knox_id": user[3]}
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid token")


# ---------- Auth routes ----------

@app.post("/api/auth/register")
def register(req: RegisterRequest):
    if req.password != req.password_confirmation:
        raise HTTPException(status_code=400, detail="Passwords do not match")
    if len(req.password) < 4:
        raise HTTPException(status_code=400, detail="Password must be at least 4 characters")
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    try:
        c.execute(
            "INSERT INTO users (first_name, last_name, knox_id, password_hash) VALUES (?, ?, ?, ?)",
            (req.first_name, req.last_name, req.knox_id, hash_password(req.password)),
        )
        conn.commit()
    except sqlite3.IntegrityError:
        conn.close()
        raise HTTPException(status_code=400, detail="Knox ID already exists")
    conn.close()
    return {"message": "User registered successfully"}


@app.post("/api/auth/login")
def login(req: LoginRequest):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute(
        "SELECT id, first_name, last_name, knox_id FROM users WHERE knox_id = ? AND password_hash = ?",
        (req.knox_id, hash_password(req.password)),
    )
    user = c.fetchone()
    conn.close()
    if not user:
        raise HTTPException(status_code=401, detail="Invalid Knox ID or password")
    token = create_token(req.knox_id)
    return {
        "access_token": token,
        "user": {"first_name": user[1], "last_name": user[2], "knox_id": user[3]},
    }


@app.get("/api/auth/me")
def me(current_user=Depends(get_current_user)):
    return current_user


# ---------- Agent module ----------
# Imported here (after get_current_user is defined) so the agent's auth
# dependency can resolve immediately at decoration time.
from agent.routes import router as agent_router
app.include_router(agent_router)


# ---------- Kit helpers ----------

def parse_kit_type(kit_name: str) -> str:
    """
    Extract kit type from the folder name.
    Tries known type tokens (FLK, PMK, CDM, NDM, …) anywhere in the underscore parts.
    Falls back to the last non-numeric token, then 'OTHER'.
    """
    KNOWN_TYPES = {"FLK", "PMK", "CDM", "NDM", "VVK", "IO", "ROM", "IP", "PHY", "SRAM"}
    parts = kit_name.split("_")
    # Prefer a part that is a known type
    for p in parts:
        if p.upper() in KNOWN_TYPES:
            return p.upper()
    # Fall back to the last non-numeric, non-trivial part
    for p in reversed(parts):
        if p and not p.isdigit() and len(p) >= 2:
            return p.upper()
    return "OTHER"


def parse_raw_flow(raw: str) -> Dict[str, Any]:
    """Parse a raw flow string into name + params."""
    stripped = raw.lstrip("-").strip()
    if ":" in stripped:
        name, params = stripped.split(":", 1)
    else:
        name, params = stripped, None
    return {"name": name.strip(), "params": params, "raw": raw}


def build_flow_string(flow_name: str, flow_path: Optional[str], cell_list: Optional[str], pvt_list: Optional[str], default_raw: Optional[str]) -> str:
    """Build the output flow string with resolved paths."""
    if flow_name in PATH_FLOWS:
        if flow_path:
            return f"{flow_name}:{flow_path}"
        if default_raw:
            stripped = default_raw.lstrip("-").strip()
            return stripped if ":" in stripped else flow_name
        return flow_name
    if flow_name in DUAL_PATH_FLOWS:
        cl = cell_list or ""
        pl = pvt_list or ""
        return f"{flow_name}:CELL_LIST={cl},PVT_LIST={pl}"
    return flow_name


# ---------- Kit search route ----------

@app.post("/api/kits/search")
def search_kits(req: SearchRequest, current_user=Depends(get_current_user)):
    """
    Scan a release directory where each subdirectory is a kit.
    Views are discovered by reading <kit>/views/* subdirectories.
    """
    path = req.path.strip()

    if not os.path.isdir(path):
        raise HTTPException(status_code=404, detail=f"Path not found or not a directory: {path}")

    try:
        entries = sorted(os.listdir(path))
    except PermissionError:
        raise HTTPException(status_code=403, detail=f"Permission denied: {path}")

    all_views: set = set()
    kit_view_map: Dict[str, List[str]] = {}   # kit_name → its discovered views

    for entry in entries:
        entry_path = os.path.join(path, entry)
        if not os.path.isdir(entry_path):
            continue

        # Every subdirectory is treated as a kit
        kit_name = entry

        # Views are subdirectories directly inside the kit folder
        kit_views: List[str] = []
        try:
            kit_views = sorted([
                v for v in os.listdir(entry_path)
                if os.path.isdir(os.path.join(entry_path, v))
            ])
        except PermissionError:
            pass

        all_views.update(kit_views)
        kit_view_map[kit_name] = kit_views

    if not kit_view_map:
        raise HTTPException(
            status_code=404,
            detail=f"No kit directories found in: {path}"
        )

    # Global sorted view list (union across all kits)
    regular_views = sorted(all_views)

    # All standard QA flows are available for every kit
    qa_flows_available = sorted(QA_FLOWS)
    all_qa_flows_list = [{"name": f, "params": None, "raw": f} for f in qa_flows_available]

    # Group kits by type
    kit_groups: Dict[str, Dict] = {}
    for kit_name in sorted(kit_view_map.keys()):
        kit_type = parse_kit_type(kit_name)
        if kit_type not in kit_groups:
            kit_groups[kit_type] = {"kits": [], "kit_count": 0, "view_count": len(regular_views)}
        kit_groups[kit_type]["kits"].append({
            "name":      kit_name,
            "flows":     all_qa_flows_list,
            "raw_flows": qa_flows_available,
            "views":     kit_view_map[kit_name],   # per-kit discovered views
        })
        kit_groups[kit_type]["kit_count"] += 1

    return {
        "views":      regular_views,
        "qa_flows":   qa_flows_available,
        "kit_groups": kit_groups,
    }


# ---------- Download route ----------

@app.post("/api/download-json")
def download_json(req: DownloadRequest, current_user=Depends(get_current_user)):
    inner: Dict[str, Any] = {
        "VIEWS": req.views,
        "KITS": req.kits,
        "PROJECT_DETAILS": req.project_details,
        "RUN_CONTROLLER": req.run_controller,
    }
    if req.pvt_list_checker:
        inner["PVT_LIST_CHECKER"] = req.pvt_list_checker

    output = {req.release_path: inner}
    json_bytes = json.dumps(output, indent=4).encode()

    return StreamingResponse(
        io.BytesIO(json_bytes),
        media_type="application/json",
        headers={"Content-Disposition": "attachment; filename=run_controller.json"},
    )


@app.get("/api/health")
def health():
    return {"status": "ok"}


# ---------- Project routes ----------

@app.get("/api/projects")
def list_projects(current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute(
        "SELECT id, name, created_at, updated_at, data FROM projects WHERE user_id = ? ORDER BY updated_at DESC",
        (current_user["id"],),
    )
    rows = c.fetchall()
    conn.close()
    result = []
    for row in rows:
        try:
            data = json.loads(row[4])
        except Exception:
            data = {}
        result.append({
            "id": row[0],
            "name": row[1],
            "created_at": row[2],
            "updated_at": row[3],
            "summary": {
                "release_path": data.get("releasePath", ""),
                "kit_count": len(data.get("selectedKits", [])),
                "view_count": len(data.get("selectedViews", [])),
                "qa_flows": data.get("selectedQaFlows", []),
            },
        })
    return result


@app.post("/api/projects", status_code=201)
def create_project(req: SaveProjectRequest, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    now = datetime.utcnow().isoformat()
    c.execute(
        "INSERT INTO projects (user_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        (current_user["id"], req.name.strip(), json.dumps(req.data), now, now),
    )
    project_id = c.lastrowid
    conn.commit()
    conn.close()
    return {"id": project_id, "message": "Project created"}


@app.get("/api/projects/{project_id}")
def get_project(project_id: int, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute(
        "SELECT id, name, data, created_at, updated_at FROM projects WHERE id = ? AND user_id = ?",
        (project_id, current_user["id"]),
    )
    row = c.fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Project not found")
    return {
        "id": row[0],
        "name": row[1],
        "data": json.loads(row[2]),
        "created_at": row[3],
        "updated_at": row[4],
    }


@app.put("/api/projects/{project_id}")
def update_project(project_id: int, req: SaveProjectRequest, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    now = datetime.utcnow().isoformat()
    c.execute(
        "UPDATE projects SET name = ?, data = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        (req.name.strip(), json.dumps(req.data), now, project_id, current_user["id"]),
    )
    if c.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    conn.commit()
    conn.close()
    return {"message": "Project updated"}


@app.post("/api/projects/{project_id}/copy", status_code=201)
def copy_project(project_id: int, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute(
        "SELECT name, data FROM projects WHERE id = ? AND user_id = ?",
        (project_id, current_user["id"]),
    )
    row = c.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    now = datetime.utcnow().isoformat()
    new_name = f"{row[0]} (Copy)"
    c.execute(
        "INSERT INTO projects (user_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        (current_user["id"], new_name, row[1], now, now),
    )
    new_id = c.lastrowid
    conn.commit()
    conn.close()
    return {"id": new_id, "name": new_name}


@app.delete("/api/projects/{project_id}", status_code=204)
def delete_project(project_id: int, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute(
        "DELETE FROM projects WHERE id = ? AND user_id = ?",
        (project_id, current_user["id"]),
    )
    if c.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    conn.commit()
    conn.close()


# ---------- Run monitoring ----------

DONE_MARKERS = ["DONE", ".done", "done"]
FAIL_MARKERS = ["FAILED", ".failed", "FAIL", "fail"]
RUN_MARKERS  = ["RUNNING", ".running", "RUN", "run"]


def scan_kit_flow_status(run_job_path: str, kit: str, flow: str) -> str:
    try:
        base = Path(run_job_path) / kit / flow
        if not base.exists():
            return "pending"
        for m in DONE_MARKERS:
            if (base / m).exists():
                return "done"
        for m in FAIL_MARKERS:
            if (base / m).exists():
                return "failed"
        for m in RUN_MARKERS:
            if (base / m).exists():
                return "running"
        # Directory exists but no marker file — infer from log mtime
        logs = list(base.glob("*.log")) + list(base.glob("*.LOG"))
        if logs:
            return "running"
        return "running"
    except Exception:
        return "unknown"


def scan_run_status(run_job_path: str, kits_flows: dict) -> dict:
    return {
        kit: {flow: scan_kit_flow_status(run_job_path, kit, flow) for flow in flows}
        for kit, flows in kits_flows.items()
    }


def _assert_run_owner(run_id: int, user_id: int, conn, c):
    c.execute(
        "SELECT id, project_id, run_job_path, kits_flows, status_data, created_at, updated_at FROM runs WHERE id = ? AND user_id = ?",
        (run_id, user_id),
    )
    row = c.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Run not found")
    return row


@app.post("/api/projects/{project_id}/runs", status_code=201)
def create_run(project_id: int, req: RunCreateRequest, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("SELECT id FROM projects WHERE id = ? AND user_id = ?", (project_id, current_user["id"]))
    if not c.fetchone():
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    now = datetime.utcnow().isoformat()
    initial_status = {kit: {flow: "pending" for flow in flows} for kit, flows in req.kits_flows.items()}
    c.execute(
        "INSERT INTO runs (project_id, user_id, run_job_path, kits_flows, status_data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (project_id, current_user["id"], req.run_job_path, json.dumps(req.kits_flows), json.dumps(initial_status), now, now),
    )
    run_id = c.lastrowid
    conn.commit()
    conn.close()
    return {"id": run_id}


@app.get("/api/projects/{project_id}/runs")
def list_runs(project_id: int, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("SELECT id FROM projects WHERE id = ? AND user_id = ?", (project_id, current_user["id"]))
    if not c.fetchone():
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    c.execute(
        "SELECT id, run_job_path, kits_flows, status_data, created_at, updated_at FROM runs WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC",
        (project_id, current_user["id"]),
    )
    rows = c.fetchall()
    conn.close()
    return [
        {
            "id": row[0],
            "run_job_path": row[1],
            "kits_flows": json.loads(row[2]),
            "status_data": json.loads(row[3]),
            "created_at": row[4],
            "updated_at": row[5],
        }
        for row in rows
    ]


@app.get("/api/runs/{run_id}")
def get_run(run_id: int, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    row = _assert_run_owner(run_id, current_user["id"], conn, c)
    conn.close()
    return {
        "id": row[0],
        "project_id": row[1],
        "run_job_path": row[2],
        "kits_flows": json.loads(row[3]),
        "status_data": json.loads(row[4]),
        "created_at": row[5],
        "updated_at": row[6],
    }


@app.post("/api/runs/{run_id}/refresh")
def refresh_run(run_id: int, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    row = _assert_run_owner(run_id, current_user["id"], conn, c)
    run_job_path = row[2]
    kits_flows = json.loads(row[3])
    new_status = scan_run_status(run_job_path, kits_flows)
    now = datetime.utcnow().isoformat()
    c.execute("UPDATE runs SET status_data = ?, updated_at = ? WHERE id = ?", (json.dumps(new_status), now, run_id))
    conn.commit()
    conn.close()
    return {"status_data": new_status, "updated_at": now}


@app.patch("/api/runs/{run_id}/status")
def patch_run_status(run_id: int, req: RunStatusPatchRequest, current_user=Depends(get_current_user)):
    valid = {"pending", "running", "done", "failed"}
    if req.status not in valid:
        raise HTTPException(status_code=400, detail=f"status must be one of {sorted(valid)}")
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    row = _assert_run_owner(run_id, current_user["id"], conn, c)
    status_data = json.loads(row[4])
    if req.kit not in status_data or req.flow not in status_data.get(req.kit, {}):
        conn.close()
        raise HTTPException(status_code=400, detail="kit/flow not found in this run")
    status_data[req.kit][req.flow] = req.status
    now = datetime.utcnow().isoformat()
    c.execute("UPDATE runs SET status_data = ?, updated_at = ? WHERE id = ?", (json.dumps(status_data), now, run_id))
    conn.commit()
    conn.close()
    return {"status_data": status_data}


@app.delete("/api/runs/{run_id}", status_code=204)
def delete_run(run_id: int, current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("DELETE FROM runs WHERE id = ? AND user_id = ?", (run_id, current_user["id"]))
    if c.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Run not found")
    conn.commit()


# ---------- Directory browser ----------

TEXT_PREVIEW_LIMIT = 512 * 1024  # 512 KB


@app.get("/api/browse")
def browse_directory(path: str, current_user=Depends(get_current_user)):
    target = Path(path)
    if not target.exists():
        raise HTTPException(status_code=404, detail="Path does not exist")
    if not target.is_dir():
        raise HTTPException(status_code=400, detail="Path is not a directory")
    items = []
    try:
        entries = sorted(target.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
        for entry in entries:
            if entry.name.startswith('.'):
                continue
            if entry.is_dir():
                try:
                    has_children = any(True for _ in entry.iterdir())
                except PermissionError:
                    has_children = False
                items.append({"name": entry.name, "type": "dir", "path": str(entry), "has_children": has_children})
            elif entry.is_file():
                stat = entry.stat()
                items.append({
                    "name": entry.name,
                    "type": "file",
                    "path": str(entry),
                    "ext": entry.suffix.lower(),
                    "size": stat.st_size,
                })
    except PermissionError:
        raise HTTPException(status_code=403, detail="Permission denied reading directory")
    return {"path": str(target), "items": items}


@app.get("/api/browse/view")
def browse_view_file(path: str, current_user=Depends(get_current_user)):
    """Serve a file directly — used for HTML (srcdoc) and raw downloads."""
    target = Path(path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    ext = target.suffix.lower()
    media_type = "text/html" if ext in {".html", ".htm"} else "text/plain"
    return FileResponse(str(target), media_type=media_type)


CHUNK_LINES = 500
TAIL_READ_BYTES = 2 * 1024 * 1024   # 2 MB scan window for tail
FWD_READ_BYTES  = 1 * 1024 * 1024   # 1 MB scan window for forward reads
DIFF_MAX_LINES  = 10_000


@app.get("/api/browse/chunk")
def browse_chunk(
    path: str,
    offset: int = -1,          # -1 = tail mode; >=0 = byte offset
    n: int = Query(default=CHUNK_LINES, le=2000),
    current_user=Depends(get_current_user),
):
    """
    Return up to n lines of a file as JSON.
    offset=-1  → tail (last n lines)
    offset>=0  → forward read from that byte position
    """
    target = Path(path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    size = target.stat().st_size

    with open(target, "rb") as fh:
        if offset < 0:
            # ── Tail mode ─────────────────────────────────────────────
            read_from = max(0, size - TAIL_READ_BYTES)
            fh.seek(read_from)
            raw = fh.read()
            all_lines = raw.decode("utf-8", errors="replace").split("\n")
            if read_from > 0 and len(all_lines) > 1:
                all_lines = all_lines[1:]          # drop likely-partial first line
            if all_lines and all_lines[-1] == "":
                all_lines = all_lines[:-1]         # strip trailing empty from final \n
            result_lines = all_lines[-n:]
            has_more_before = read_from > 0 or len(all_lines) > n
            # Approximate byte offset of first returned line
            approx_start = max(0, size - len(("\n".join(result_lines) + "\n").encode()))
            return {
                "lines": result_lines,
                "byte_offset": approx_start,
                "next_offset": size,
                "total_size": size,
                "eof": True,
                "has_more_before": has_more_before,
            }
        else:
            # ── Forward read ───────────────────────────────────────────
            fh.seek(offset)
            raw = fh.read(FWD_READ_BYTES)
            at_eof = (offset + len(raw)) >= size
            text = raw.decode("utf-8", errors="replace")
            all_lines = text.split("\n")
            if not at_eof and len(all_lines) > 1:
                all_lines = all_lines[:-1]         # drop potentially partial last line
            result_lines = all_lines[:n]
            consumed = ("\n".join(result_lines) + "\n").encode("utf-8")
            next_offset = min(offset + len(consumed), size)
            return {
                "lines": result_lines,
                "byte_offset": offset,
                "next_offset": next_offset,
                "total_size": size,
                "eof": at_eof and len(result_lines) >= len(all_lines),
                "has_more_before": offset > 0,
            }


SEARCH_TEXT_EXTS = {
    ".txt", ".log", ".rpt", ".out", ".csv", ".sh", ".py", ".tcl",
    ".v", ".sv", ".sdc", ".lef", ".json", ".yaml", ".yml", ".xml",
    ".cfg", ".ini", ".env", ".md", ".html", ".htm",
}
SEARCH_MAX_FILE_SIZE = 5 * 1024 * 1024   # skip files > 5 MB
SEARCH_MAX_RESULTS   = 200
SEARCH_MAX_PER_FILE  = 10                 # content matches per file


@app.get("/api/browse/search")
def browse_search(
    path: str,
    query: str,
    current_user=Depends(get_current_user),
):
    import re as _re

    root = Path(path)
    if not root.exists():
        raise HTTPException(status_code=404, detail=f"Path not found: {path}")
    if not query:
        raise HTTPException(status_code=400, detail="query is required")

    try:
        pattern = _re.compile(_re.escape(query), _re.IGNORECASE)
    except _re.error:
        raise HTTPException(status_code=400, detail="Invalid query")

    results: list[dict] = []
    truncated = False

    def walk(p: Path, depth: int = 0) -> None:
        nonlocal truncated
        if truncated:
            return
        try:
            entries = sorted(p.iterdir(), key=lambda e: (e.is_file(), e.name.lower()))
        except PermissionError:
            return
        for item in entries:
            if truncated:
                return
            if item.is_dir():
                if depth < 12:
                    walk(item, depth + 1)
            elif item.is_file():
                name_match = bool(pattern.search(item.name))
                content_matches: list[dict] = []
                if item.suffix.lower() in SEARCH_TEXT_EXTS:
                    try:
                        if item.stat().st_size <= SEARCH_MAX_FILE_SIZE:
                            with open(item, "r", errors="replace") as fh:
                                for line_num, line in enumerate(fh, 1):
                                    if pattern.search(line):
                                        content_matches.append({
                                            "line_num": line_num,
                                            "line": line.rstrip("\n")[:300],
                                        })
                                        if len(content_matches) >= SEARCH_MAX_PER_FILE:
                                            break
                    except Exception:
                        pass
                if name_match or content_matches:
                    results.append({
                        "path": str(item),
                        "name": item.name,
                        "name_match": name_match,
                        "matches": content_matches,
                    })
                    if len(results) >= SEARCH_MAX_RESULTS:
                        truncated = True
                        return

    walk(root)
    return {"results": results, "query": query, "truncated": truncated}


class GrepRequest(BaseModel):
    path: str
    pattern: str
    is_regex: bool = False
    max_results: int = 500
    context_lines: int = 0
    max_scan_mb: int = 200   # 0 = no limit (scan entire file)


@app.post("/api/browse/grep")
def browse_grep(req: GrepRequest, current_user=Depends(get_current_user)):
    """Grep a single file for a pattern. Efficient on large files via line iteration."""
    import re as _re
    from collections import deque

    target = Path(req.path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")

    try:
        flags = _re.IGNORECASE
        rx = _re.compile(req.pattern if req.is_regex else _re.escape(req.pattern), flags)
    except _re.error as e:
        raise HTTPException(status_code=400, detail=f"Invalid pattern: {e}")

    max_scan_bytes = req.max_scan_mb * 1024 * 1024 if req.max_scan_mb > 0 else float("inf")
    ctx = req.context_lines
    before_buf: deque[str] = deque(maxlen=max(ctx, 0))
    pending: list[dict] = []   # matches still collecting context_after lines
    matches: list[dict] = []
    bytes_scanned = 0
    line_num = 0
    truncated = False
    truncate_reason = ""

    try:
        with open(target, "r", errors="replace") as fh:
            for raw_line in fh:
                bytes_scanned += len(raw_line)
                line_num += 1
                line = raw_line.rstrip("\n")[:800]

                # Feed context_after to pending matches
                for m in pending:
                    m["context_after"].append(line)
                pending = [m for m in pending if len(m["context_after"]) < ctx]

                if rx.search(line):
                    m: dict = {
                        "line_num": line_num,
                        "line": line,
                        "context_before": list(before_buf),
                        "context_after": [],
                    }
                    matches.append(m)
                    if ctx > 0:
                        pending.append(m)
                    if len(matches) >= req.max_results:
                        truncated = True
                        truncate_reason = "max_results"
                        break

                before_buf.append(line)

                if bytes_scanned >= max_scan_bytes:
                    truncated = True
                    truncate_reason = "size_limit"
                    break
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    return {
        "matches": matches,
        "truncated": truncated,
        "truncate_reason": truncate_reason,
        "bytes_scanned": bytes_scanned,
        "lines_scanned": line_num,
        "file_size": target.stat().st_size,
        "pattern": req.pattern,
    }


@app.get("/api/browse/stat")
def browse_stat(path: str, current_user=Depends(get_current_user)):
    """Return file statistics. Uses wc -l for fast line counting on large files."""
    import subprocess

    target = Path(path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")

    stat = target.stat()
    line_count = None
    try:
        r = subprocess.run(["wc", "-l", str(target)], capture_output=True, text=True, timeout=120)
        if r.returncode == 0:
            line_count = int(r.stdout.strip().split()[0])
    except Exception:
        pass

    return {
        "path": str(target),
        "name": target.name,
        "suffix": target.suffix.lower(),
        "size": stat.st_size,
        "modified_at": datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="seconds"),
        "line_count": line_count,
    }


# ─── Liberty file viewer ──────────────────────────────────────────────────────
import io as _io
import threading as _threading

# In-memory byte-offset index cache.
# Key: (resolved_path_str, mtime_float)
# Value: {'ordered': [name, ...], 'offsets': {name: (line_num, byte_offset)}}
_lib_idx: dict = {}
_lib_idx_lock = _threading.Lock()
_lib_idx_building: set = set()  # paths currently being indexed in background


def _lib_index_key(target: Path):
    return (str(target.resolve()), target.stat().st_mtime)


def _build_lib_index_bg(path_str: str, mtime: float) -> None:
    """Background thread: scan the whole .lib and record cell name → byte offset."""
    import re as _re
    cell_re = _re.compile(rb'^\s*cell\s*\(\s*"?([^")]+)"?\s*\)')
    ordered: list = []
    offsets: dict = {}
    try:
        with open(path_str, 'rb') as f:
            byte_off = 0
            line_num = 0
            for raw in f:
                line_num += 1
                m = cell_re.match(raw)
                if m:
                    name = m.group(1).decode('utf-8', errors='replace').strip()
                    if name not in offsets:
                        offsets[name] = (line_num, byte_off)
                        ordered.append(name)
                byte_off += len(raw)
    except Exception:
        pass
    with _lib_idx_lock:
        _lib_idx[(path_str, mtime)] = {'ordered': ordered, 'offsets': offsets}
        _lib_idx_building.discard(path_str)


def _get_lib_index(target: Path) -> dict | None:
    """Return cached index if ready; otherwise start a background build and return None."""
    path_str = str(target.resolve())
    mtime = target.stat().st_mtime
    key = (path_str, mtime)
    with _lib_idx_lock:
        if key in _lib_idx:
            return _lib_idx[key]
        # Evict stale entries for this path
        stale = [k for k in list(_lib_idx) if k[0] == path_str]
        for k in stale:
            del _lib_idx[k]
        if path_str not in _lib_idx_building:
            _lib_idx_building.add(path_str)
            t = _threading.Thread(target=_build_lib_index_bg, args=(path_str, mtime), daemon=True)
            t.start()
    return None


def _lib_extract_block(fh, opening_line: str) -> str:
    """Read from fh until brace depth returns to 0. Returns the full block text."""
    depth = opening_line.count('{') - opening_line.count('}')
    lines = [opening_line]
    if depth <= 0:
        return ''.join(lines)
    for raw in fh:
        lines.append(raw)
        depth += raw.count('{') - raw.count('}')
        if depth <= 0:
            break
    return ''.join(lines)


# Groups whose index_*/values attrs are parsed into a structured 'table' field.
# Includes NLDM (2D), LVF/OCV sigma (3D), and CCS (vectors + dc_current).
# This set is a *hint* — any group with index_* + values attrs is also treated
# as a table at runtime (see _looks_like_table) so unknown variants work too.
_LIB_TABLE_GROUPS = frozenset({
    # NLDM
    'cell_rise', 'cell_fall', 'rise_transition', 'fall_transition',
    'rise_constraint', 'fall_constraint', 'rise_power', 'fall_power',
    'retaining_rise', 'retaining_fall', 'retain_rise_slew', 'retain_fall_slew',
    # LVF / OCV sigma
    'ocv_sigma_cell_rise', 'ocv_sigma_cell_fall',
    'ocv_sigma_rise_transition', 'ocv_sigma_fall_transition',
    'ocv_sigma_rise_constraint', 'ocv_sigma_fall_constraint',
    'ocv_sigma_retain_rise_slew', 'ocv_sigma_retain_fall_slew',
    'ocv_mean_shift_cell_rise', 'ocv_mean_shift_cell_fall',
    'ocv_mean_shift_rise_transition', 'ocv_mean_shift_fall_transition',
    'ocv_mean_shift_rise_constraint', 'ocv_mean_shift_fall_constraint',
    'ocv_skewness_cell_rise', 'ocv_skewness_cell_fall',
    # CCS noise — voltage/current under aggressor injection
    'dc_current',
    'output_voltage_rise', 'output_voltage_fall',
    'propagated_noise_low', 'propagated_noise_high',
    'propagated_noise_height_above_low', 'propagated_noise_height_below_high',
    'propagated_noise_peak_time_ratio_above_low',
    'propagated_noise_peak_time_ratio_below_high',
    'propagated_noise_width_above_low', 'propagated_noise_width_below_high',
    'noise_immunity_low', 'noise_immunity_high',
    'noise_immunity_above_low', 'noise_immunity_below_high',
    # CCS timing / power vectors — each `vector(template)` is a 1D waveform
    # over time at a single slew × cap operating point.
    'vector',
})


def _looks_like_table(group) -> bool:
    """Runtime detector: True iff the group has values + any index_* attr.

    Catches CCS / variant table groups whose names aren't in _LIB_TABLE_GROUPS
    (e.g. `output_current_rise` containers, custom flow tables) so we never
    silently drop the numbers.
    """
    has_values = False
    has_index = False
    for a in group.attributes:
        if a.name == 'values':
            has_values = True
        elif a.name in ('index_1', 'index_2', 'index_3', 'index_4'):
            has_index = True
        if has_values and has_index:
            return True
    return False


def _clean_attr_value(value) -> str:
    """Convert a liberty-parser attribute value to a clean string.

    - Lists (complex attributes like `mode(arg1, arg2)`) become "(arg1, arg2)"
      so structure is preserved instead of being collapsed into space-joined
      tokens.
    - Surrounding quotes are stripped from scalar values.
    """
    if isinstance(value, list):
        inner = ', '.join(_clean_attr_value(v) for v in value)
        return f'({inner})'
    s = str(value).strip()
    if len(s) >= 2 and ((s[0] == '"' and s[-1] == '"') or (s[0] == "'" and s[-1] == "'")):
        return s[1:-1]
    return s


def _unquote(v) -> str:
    """Strip surrounding quotes from a liberty-parser EscapedString or plain string."""
    s = str(v).strip()
    if len(s) >= 2 and ((s[0] == '"' and s[-1] == '"') or (s[0] == "'" and s[-1] == "'")):
        return s[1:-1]
    return s


def _parse_liberty_table(group) -> dict | None:
    """Extract {index_1, index_2, [index_3], values | slices} from a liberty Group.

    Handles three shapes:

    1. 2D NLDM:           values is one block of M rows × N cols.
       → {index_1, index_2, values}

    2. 3D LVF / OCV sigma with one wide values block:
       index_3 dim ⇒ rows = len(index_1) × len(index_3) — backend slices it.
       → {index_1, index_2, index_3, slices: [M×N matrix per index_3 entry]}

    3. 3D LVF with **multiple values() attributes** (one per index_3 slice):
       → {index_1, index_2, index_3, slices: [...]}

    The dict-comprehension `attrs = {a.name: a.value for a in group.attributes}`
    used previously dropped duplicate `values` entries (case 3), which is why
    LVF tables looked empty.
    """

    def to_floats(v) -> list:
        result: list = []
        items = v if isinstance(v, list) else [v]
        for item in items:
            for x in _unquote(item).split(','):
                x = x.strip()
                if x:
                    try:
                        result.append(float(x))
                    except ValueError:
                        pass
        return result

    def parse_values_block(v) -> list:
        """Turn one values(...) attribute into a list of float rows."""
        rows: list = []
        items = v if isinstance(v, list) else [v]
        for item in items:
            row: list = []
            for x in _unquote(item).split(','):
                x = x.strip()
                if x and _is_float(x):
                    row.append(float(x))
            if row:
                rows.append(row)
        return rows

    # Walk attributes once; preserve order and duplicates.
    idx1: list = []
    idx2: list = []
    idx3: list = []
    values_blocks: list = []
    ref_time = None
    for a in group.attributes:
        if a.name == 'index_1' and not idx1:
            idx1 = to_floats(a.value)
        elif a.name == 'index_2' and not idx2:
            idx2 = to_floats(a.value)
        elif a.name == 'index_3' and not idx3:
            idx3 = to_floats(a.value)
        elif a.name == 'values':
            block = parse_values_block(a.value)
            if block:
                values_blocks.append(block)
        elif a.name == 'reference_time' and ref_time is None:
            try:
                ref_time = float(_unquote(a.value))
            except Exception:
                pass

    if not values_blocks:
        return None

    # ── CCS vector form ───────────────────────────────────────────────
    # Recognised by single-element index_1 (slew) and index_2 (cap) plus a
    # multi-element index_3 (time samples). The values block holds the 1-D
    # current/voltage waveform at that operating point.
    is_vector_shape = (
        len(idx1) <= 1 and len(idx2) <= 1 and len(idx3) >= 2
        and len(values_blocks) == 1
        and group.group_name in ('vector', 'output_voltage_rise',
                                 'output_voltage_fall')
    )
    if is_vector_shape:
        flat: list = []
        for row in values_blocks[0]:
            flat.extend(row)
        if len(flat) == len(idx3):
            # Re-shape as a regular 2D table so existing renderers keep working
            # (rows = time, single column), AND emit a kind=vector hint with
            # the operating point so a vector-aware UI can show a waveform.
            shaped = [[v] for v in flat]
            result: dict = {
                'kind': 'vector',
                'index_1': idx3,        # rows ⇒ time
                'index_2': [0.0],       # placeholder column index
                'values':  shaped,
                'values_1d': flat,
                'time': idx3,
                'operating_point': {
                    'slew': idx1[0] if idx1 else None,
                    'cap':  idx2[0] if idx2 else None,
                    'reference_time': ref_time,
                },
            }
            return result

    # ── Case 1: 2D, no index_3 ────────────────────────────────────────
    if not idx3:
        rows: list = []
        for block in values_blocks:
            rows.extend(block)
        if not rows:
            return None
        return {'index_1': idx1, 'index_2': idx2, 'values': rows}

    # ── Case 2/3: 3D with index_3 (LVF / OCV sigma) ──────────────────
    n3 = len(idx3) or 1
    n1 = len(idx1) or (len(values_blocks[0]) if values_blocks else 0)

    if len(values_blocks) >= n3:
        slices_raw = values_blocks[:n3]
    elif len(values_blocks) == 1 and n3 > 1:
        block = values_blocks[0]
        if n1 > 0 and len(block) >= n1 * n3:
            slices_raw = [block[k * n1:(k + 1) * n1] for k in range(n3)]
        else:
            return {'index_1': idx1, 'index_2': idx2, 'values': block}
    else:
        return {'index_1': idx1, 'index_2': idx2, 'values': values_blocks[0]}

    return {
        'index_1': idx1,
        'index_2': idx2,
        'index_3': idx3,
        'values':  slices_raw[0] if slices_raw else [],
        'slices':  slices_raw,
    }


def _is_float(s: str) -> bool:
    try:
        float(s)
        return True
    except ValueError:
        return False


def _group_to_dict(group) -> dict:
    """Recursively serialize a liberty-parser Group to a JSON-serializable dict.

    Returns:
      attrs       — Record<string,string>: last-write-wins map for backward compat.
      attrs_list  — list[{name, value}]: preserves source order AND duplicates so
                    consumers can render every attribute (e.g. multiple `define`
                    or `mode` entries on the same group).
    """
    is_table = group.group_name in _LIB_TABLE_GROUPS or _looks_like_table(group)
    table_skip = (
        {'index_1', 'index_2', 'index_3', 'index_4', 'values', 'reference_time'}
        if is_table else set()
    )

    attrs_map: dict = {}
    attrs_list: list = []
    for a in group.attributes:
        if a.name in table_skip:
            continue
        v = _clean_attr_value(a.value)
        attrs_map[a.name] = v
        attrs_list.append({'name': a.name, 'value': v})

    result: dict = {
        'group_name': group.group_name,
        'args': [str(a) for a in group.args],
        'attrs': attrs_map,
        'attrs_list': attrs_list,
        'groups': {},
    }
    if is_table:
        tbl = _parse_liberty_table(group)
        if tbl:
            result['table'] = tbl

    groups_dict: dict = {}
    for sg in group.groups:
        name = sg.group_name
        if name not in groups_dict:
            groups_dict[name] = []
        groups_dict[name].append(_group_to_dict(sg))
    result['groups'] = groups_dict
    return result


@app.get("/api/lib/cells")
def lib_cells(
    path: str,
    search: str = '',
    offset: int = 0,
    limit: int = 200,
    current_user=Depends(get_current_user),
):
    """Return paginated cell names from a Liberty file, with optional server-side search."""
    import re as _re
    target = Path(path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    limit = max(1, min(limit, 1000))
    offset = max(0, offset)

    idx = _get_lib_index(target)

    if idx is not None:
        # ── Fast path: index ready ────────────────────────────────────────────
        ordered = idx['ordered']
        offsets = idx['offsets']
        q = search.strip().lower()
        matched = [n for n in ordered if q in n.lower()] if q else ordered
        total = len(matched)
        page = matched[offset: offset + limit]
        cells = [{'name': n, 'line_num': offsets[n][0], 'byte_offset': offsets[n][1]} for n in page]
        return {'cells': cells, 'total': total, 'indexed': True, 'indexing': False,
                'offset': offset, 'limit': limit}

    # ── Slow path: index not ready yet, partial scan ──────────────────────────
    path_str = str(target.resolve())
    with _lib_idx_lock:
        indexing = path_str in _lib_idx_building
    cell_re = _re.compile(rb'^\s*cell\s*\(\s*"?([^")]+)"?\s*\)')
    q = search.strip().lower()
    all_matched: list = []
    byte_off = 0
    with open(target, 'rb') as f:
        for line_num, raw in enumerate(f, 1):
            m = cell_re.match(raw)
            if m:
                name = m.group(1).decode('utf-8', errors='replace').strip()
                if not q or q in name.lower():
                    all_matched.append({'name': name, 'line_num': line_num, 'byte_offset': byte_off})
            byte_off += len(raw)
    total = len(all_matched)
    return {'cells': all_matched[offset: offset + limit], 'total': total,
            'indexed': False, 'indexing': indexing, 'offset': offset, 'limit': limit}


@app.get("/api/lib/index-status")
def lib_index_status(path: str, current_user=Depends(get_current_user)):
    """Return whether the Liberty index for this file is ready."""
    target = Path(path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    idx = _get_lib_index(target)
    if idx is not None:
        return {'indexed': True, 'indexing': False, 'total': len(idx['ordered'])}
    path_str = str(target.resolve())
    with _lib_idx_lock:
        indexing = path_str in _lib_idx_building
    return {'indexed': False, 'indexing': indexing, 'total': None}


@app.get("/api/lib/cell")
def lib_cell(path: str, name: str, current_user=Depends(get_current_user)):
    """Extract and parse a single cell block from a Liberty file using liberty-parser."""
    from liberty.parser import parse_liberty
    import re as _re
    target = Path(path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")

    cell_text: str | None = None

    # ── Fast path: use byte-offset index ─────────────────────────────────────
    idx = _get_lib_index(target)
    if idx is not None and name in idx['offsets']:
        _, byte_off = idx['offsets'][name]
        with open(target, 'rb') as raw_f:
            raw_f.seek(byte_off)
            text_f = _io.TextIOWrapper(raw_f, encoding='utf-8', errors='replace')
            first_line = text_f.readline()
            cell_text = _lib_extract_block(text_f, first_line)

    # ── Slow path: linear scan ────────────────────────────────────────────────
    if cell_text is None:
        cell_re = _re.compile(rf'^\s*cell\s*\(\s*"?{_re.escape(name)}"?\s*\)')
        with open(target, 'r', errors='replace') as f:
            for line in f:
                if cell_re.match(line):
                    cell_text = _lib_extract_block(f, line)
                    break

    if cell_text is None:
        raise HTTPException(status_code=404, detail=f"Cell '{name}' not found")

    try:
        lib = parse_liberty(f'library(temp_lib) {{ {cell_text} }}')
        cell_groups = lib.get_groups('cell')
        if not cell_groups:
            raise HTTPException(status_code=500, detail='Parser returned no cell')
        result = _group_to_dict(cell_groups[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f'Parse error: {exc}')
    result['name'] = name
    result['raw'] = cell_text[:40_000]
    return result


class DiffRequest(BaseModel):
    path_a: str
    path_b: str
    max_lines: int = DIFF_MAX_LINES


@app.post("/api/browse/diff")
def browse_diff(req: DiffRequest, current_user=Depends(get_current_user)):
    """Server-side diff using difflib.SequenceMatcher (handles large files)."""
    import difflib

    def read_lines(p: str) -> tuple[list[str], bool, int]:
        target = Path(p)
        if not target.exists() or not target.is_file():
            raise HTTPException(status_code=404, detail=f"File not found: {p}")
        lines, truncated = [], False
        size = target.stat().st_size
        with open(target, "r", errors="replace") as fh:
            for i, line in enumerate(fh):
                if i >= req.max_lines:
                    truncated = True
                    break
                lines.append(line.rstrip("\n"))
        return lines, truncated, size

    lines_a, trunc_a, size_a = read_lines(req.path_a)
    lines_b, trunc_b, size_b = read_lines(req.path_b)

    matcher = difflib.SequenceMatcher(None, lines_a, lines_b, autojunk=False)
    hunks: list[dict] = []
    la, lb = 1, 1

    for op, i1, i2, j1, j2 in matcher.get_opcodes():
        if op == "equal":
            for k in range(i2 - i1):
                hunks.append({"type": "same", "line": lines_a[i1 + k], "lineA": la + k, "lineB": lb + k})
            la += i2 - i1
            lb += j2 - j1
        elif op == "delete":
            for k in range(i2 - i1):
                hunks.append({"type": "remove", "line": lines_a[i1 + k], "lineA": la + k})
            la += i2 - i1
        elif op == "insert":
            for k in range(j2 - j1):
                hunks.append({"type": "add", "line": lines_b[j1 + k], "lineB": lb + k})
            lb += j2 - j1
        elif op == "replace":
            for k in range(i2 - i1):
                hunks.append({"type": "remove", "line": lines_a[i1 + k], "lineA": la + k})
            for k in range(j2 - j1):
                hunks.append({"type": "add", "line": lines_b[j1 + k], "lineB": lb + k})
            la += i2 - i1
            lb += j2 - j1

    return {
        "hunks": hunks,
        "truncated_a": trunc_a,
        "truncated_b": trunc_b,
        "size_a": size_a,
        "size_b": size_b,
        "lines_a": len(lines_a),
        "lines_b": len(lines_b),
    }


# ---------- AI assistant ----------

@app.get("/api/ai/status")
def ai_status():
    return {"available": AI_AVAILABLE}


def _build_system_prompt(run: dict, project_data: Optional[dict]) -> str:
    kits_flows: dict = run["kits_flows"]
    status_data: dict = run["status_data"]

    counts: Dict[str, int] = {"done": 0, "running": 0, "failed": 0, "pending": 0, "unknown": 0}
    failed_items: List[str] = []
    running_items: List[str] = []

    for kit, flows in status_data.items():
        for flow, st in flows.items():
            counts[st] = counts.get(st, 0) + 1
            if st == "failed":
                failed_items.append(f"{kit} / {flow}")
            elif st == "running":
                running_items.append(f"{kit} / {flow}")

    total = sum(counts.values())
    done_pct = round(counts["done"] / total * 100) if total else 0

    lines = [
        "You are an expert AI assistant embedded inside Quest, a semiconductor design-kit (DK) release automation tool.",
        "You help engineers understand run progress, diagnose failures, and decide next actions.",
        "Be concise, technical, and practical. Users are experienced EDA engineers.",
        "",
        "## Current Run",
        f"Run-job path : {run['run_job_path'] or 'not set'}",
        f"Progress     : {counts['done']}/{total} done ({done_pct}%)  |  running: {counts['running']}  failed: {counts['failed']}  pending: {counts['pending']}",
    ]

    if failed_items:
        lines.append(f"\n### Failed ({len(failed_items)}):")
        lines.extend(f"  • {i}" for i in failed_items)

    if running_items:
        lines.append(f"\n### Running ({len(running_items)}):")
        lines.extend(f"  • {i}" for i in running_items)

    lines.append("\n### Full kit × flow status:")
    for kit, flows in status_data.items():
        row = "  " + kit + " → " + "  ".join(f"{f}={s}" for f, s in flows.items())
        lines.append(row)

    if project_data:
        pd = project_data.get("projectDetails", {})
        if pd:
            lines += [
                "\n## Project Details",
                f"Tech: {pd.get('tech', '')}  |  Tech type: {pd.get('tech_type', '')}",
                f"Customer: {pd.get('customer', '')}  |  Target: {pd.get('targeted_customer', '')}",
                f"DK version: {pd.get('dk_version', '')}  |  Release date: {pd.get('release_date', '')}",
                f"Jira: {pd.get('jira_number', '')}",
            ]

    lines += [
        "",
        "## Flow reference",
        "DATASHEETCHECKER – validates kit datasheets for spec compliance",
        "NDM_GENERATION   – generates Node Design Manual (NDM) files",
        "CROSSFIRE        – cross-checks views against reference databases",
        "RUNCV            – runs constraint verification on the kit",
        "VALKIT           – validates kit structure, completeness, and integrity",
        "VVK              – validates views within kits",
        "PARTIAL_QA       – targeted QA on a specified cell list and PVT list",
        "",
        "Common failure causes:",
        "• CROSSFIRE / RUNCV failures often indicate mismatched paths or stale reference data.",
        "• DATASHEETCHECKER failures point to spec deviations or missing required fields.",
        "• NDM_GENERATION failures are often due to missing input files or wrong permissions.",
        "• VALKIT / VVK failures usually mean kit structure issues or view count mismatches.",
    ]

    return "\n".join(lines)


@app.get("/api/runs/{run_id}/chat/status")
def chat_status(run_id: int, current_user=Depends(get_current_user)):
    return {"available": AI_AVAILABLE}


@app.post("/api/runs/{run_id}/chat")
async def run_chat(run_id: int, req: ChatRequest, current_user=Depends(get_current_user)):
    if not AI_AVAILABLE:
        raise HTTPException(
            status_code=503,
            detail="AI assistant not configured. Set the ANTHROPIC_API_KEY environment variable on the server.",
        )

    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    row = _assert_run_owner(run_id, current_user["id"], conn, c)
    c.execute("SELECT data FROM projects WHERE id = ?", (row[1],))
    proj_row = c.fetchone()
    conn.close()

    run = {
        "run_job_path": row[2],
        "kits_flows": json.loads(row[3]),
        "status_data": json.loads(row[4]),
    }
    project_data = json.loads(proj_row[0]) if proj_row else None
    system_prompt = _build_system_prompt(run, project_data)

    messages = [{"role": m.role, "content": m.content} for m in req.messages]

    async def generate() -> AsyncGenerator[str, None]:
        client = anthropic.AsyncAnthropic(api_key=ANTHROPIC_API_KEY)
        try:
            async with client.messages.stream(
                model="claude-haiku-4-5-20251001",
                max_tokens=1024,
                system=system_prompt,
                messages=messages,
            ) as stream:
                async for text in stream.text_stream:
                    yield f"data: {json.dumps({'text': text})}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(generate(), media_type="text/event-stream")


# ---------- Ollama-powered kit selection assistant ----------

async def _probe_model(client: httpx.AsyncClient, model: str) -> bool:
    """Send a minimal non-streaming ping to check whether a model actually loads."""
    try:
        r = await client.post(
            f"{OLLAMA_HOST}/api/chat",
            json={"model": model, "messages": [{"role": "user", "content": "hi"}], "stream": False},
            timeout=15,
        )
        if r.status_code != 200:
            return False
        data = r.json()
        return "error" not in data
    except Exception:
        return False


async def _ollama_status() -> dict:
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            r = await client.get(f"{OLLAMA_HOST}/api/tags")
            if r.status_code != 200:
                return {"available": False, "models": []}
            models = [m["name"] for m in r.json().get("models", [])]
            return {"available": True, "models": models}
    except Exception:
        pass
    return {"available": False, "models": []}


def _build_kit_system_prompt(ctx: KitChatContext) -> str:
    # Summarise available kits (types + counts, plus first few names per type)
    kit_lines = []
    total_kits = 0
    for kit_type, names in ctx.available_kits.items():
        total_kits += len(names)
        preview = ", ".join(names[:3]) + (" …" if len(names) > 3 else "")
        kit_lines.append(f"  {kit_type}: {len(names)} kits  (e.g. {preview})")

    # Selected kits summary
    sel_lines = []
    for kit in ctx.selected_kits[:15]:
        flows = ", ".join(kit.get("selected_flows", [])) or "global flows"
        sel_lines.append(f"  {kit['name']}  →  {flows}")
    if len(ctx.selected_kits) > 15:
        sel_lines.append(f"  … and {len(ctx.selected_kits) - 15} more")

    # Flow path configuration summary
    path_lines = []
    for flow, cfg in ctx.flow_paths.items():
        if cfg.get("path"):
            path_lines.append(f"  {flow}: {cfg['path']}")
        elif cfg.get("cell_list_path") or cfg.get("pvt_list_path"):
            path_lines.append(f"  {flow}: cell={cfg.get('cell_list_path','?')}  pvt={cfg.get('pvt_list_path','?')}")

    # Detect configuration gaps (selected path-flows with no path configured)
    gap_lines = []
    path_flows_needing_config = {"CROSSFIRE", "RUNCV", "VALKIT"}
    dual_path_flows = {"PARTIAL_QA"}
    for flow in ctx.selected_flows:
        if flow in path_flows_needing_config:
            cfg = ctx.flow_paths.get(flow, {})
            if not cfg.get("path"):
                gap_lines.append(f"  {flow} is selected but has no path configured")
        elif flow in dual_path_flows:
            cfg = ctx.flow_paths.get(flow, {})
            if not cfg.get("cell_list_path") or not cfg.get("pvt_list_path"):
                gap_lines.append(f"  {flow} is selected but CELL_LIST or PVT_LIST path is missing")

    parts = [
        "You are an expert assistant embedded in Quest, a semiconductor design-kit (DK) qualification tool.",
        "Your role is to help engineers select the right kits, QA flows, and views for their release.",
        "Be direct and technical. Users are experienced EDA engineers.",
        "",
        "## Release directory",
        ctx.release_path or "(not set)",
        "",
        f"## Available kits  ({total_kits} total across {len(ctx.available_kits)} types)",
        *kit_lines,
        "",
        f"## Currently selected kits  ({len(ctx.selected_kits)} of {total_kits})",
        *(sel_lines if sel_lines else ["  none"]),
        "",
        "## QA Flows",
        f"Available : {', '.join(ctx.available_flows) or 'none'}",
        f"Selected  : {', '.join(ctx.selected_flows) or 'none'}",
        "",
        "## Views",
        f"Available : {', '.join(ctx.available_views) or 'none'}",
        f"Selected  : {', '.join(ctx.selected_views) or 'none'}",
        "",
    ]

    if path_lines:
        parts += [
            "## Configured flow paths",
            *path_lines,
            "",
        ]

    if gap_lines:
        parts += [
            "## Configuration gaps  (IMPORTANT — mention these proactively)",
            *gap_lines,
            "",
        ]

    parts += [
        "## Flow reference",
        "DATASHEETCHECKER – validates datasheet compliance and spec coverage",
        "NDM_GENERATION   – generates Node Design Manual reference files",
        "CROSSFIRE        – cross-checks design views against reference databases (needs path)",
        "RUNCV            – constraint verification across corners (needs path)",
        "VALKIT           – validates kit structure, completeness, and integrity (needs path)",
        "VVK              – validates views inside each kit",
        "PARTIAL_QA       – targeted QA on a specific cell list + PVT corners (needs cell/pvt paths)",
        "",
        "## Kit type reference",
        "FLK  – Full Library Kit (complete standard cell library)",
        "PMK  – Power Management Kit",
        "CDM  – Custom Design Module",
        "NDM  – Node Design Manual kit",
        "(other types follow the same naming convention: position 4 of underscore-delimited kit name)",
    ]

    if ctx.project_tech or ctx.project_customer:
        parts += [
            "",
            "## Project context",
            f"Tech     : {ctx.project_tech or 'not set'}",
            f"Customer : {ctx.project_customer or 'not set'}",
        ]

    parts += [
        "",
        "## Behavioral rules  (follow strictly)",
        "1. ALWAYS ground your response in the current selection state shown above.",
        "   - If the user asks what is selected, list exactly what is in 'Currently selected' above.",
        "   - If recommending additions, say 'You currently have X — I suggest also adding Y'.",
        "   - Never describe the state as empty or unknown if items are listed above.",
        "2. When you mention a gap (path-flow selected but no path configured), tell the user.",
        "3. When confirming a selection action, say exactly which items you are selecting/deselecting.",
        "4. Do NOT make up kit names — only use names from the Available kits list above.",
        "5. Keep answers concise. One short paragraph + a bullet list is usually enough.",
    ]

    return "\n".join(parts)


class ExtractActionsRequest(BaseModel):
    user_message: str
    assistant_message: str
    context: KitChatContext


_SELECT_WORDS   = {"select","enable","add","turn on","activate","pick","choose","apply","include"}
_DESELECT_WORDS = {"deselect","disable","remove","turn off","deactivate","clear","uncheck","unselect","exclude","skip","drop"}


def _intent(msg: str) -> str:
    """Return 'select', 'deselect', or '' using whole-word matching only."""
    import re
    lo = msg.lower()

    def _first_match(word_set: set) -> int:
        best = 9999
        for w in word_set:
            m = re.search(r'\b' + re.escape(w) + r'\b', lo)
            if m and m.start() < best:
                best = m.start()
        return best

    first_sel   = _first_match(_SELECT_WORDS)
    first_desel = _first_match(_DESELECT_WORDS)

    if first_sel == 9999 and first_desel == 9999:
        return ""
    if first_sel < first_desel:
        return "select"
    if first_desel < first_sel:
        return "deselect"
    return ""  # exact tie → ambiguous


def _rule_extract(user_msg: str, ctx: KitChatContext) -> Dict[str, Any]:
    """
    Parse user intent without calling an LLM.
    Handles: select/deselect, per-kit flows, flow path setting.
    """
    import re
    lo = user_msg.lower()

    all_kits_flat: List[str] = [n for names in ctx.available_kits.values() for n in names]
    mentioned_flows = [f for f in ctx.available_flows if f.lower() in lo]
    mentioned_views = [v for v in ctx.available_views if v.lower() in lo]
    mentioned_kits  = [k for k in all_kits_flat if k.lower() in lo]

    # Detect kit-type group references e.g. "all FLK kits"
    mentioned_types = [t for t in ctx.available_kits if re.search(r'\b' + re.escape(t.lower()) + r'\b', lo)]
    type_filtered_kits: List[str] = []
    if mentioned_types:
        for t in mentioned_types:
            type_filtered_kits.extend(ctx.available_kits[t])
        if not mentioned_kits:
            mentioned_kits = type_filtered_kits

    actions: Dict[str, Any] = {}

    # ── 1. Path setting (no intent required) ────────────────────────────
    path_flows = ["VALKIT", "RUNCV", "CROSSFIRE", "PARTIAL_QA"]
    for flow_name in path_flows:
        if flow_name.lower() not in lo:
            continue
        # "FLOW path (to|is|=|:) /some/path"
        m = re.search(rf'\b{flow_name.lower()}\b.*?(?:path\s+)?(?:to|is|=|:)\s*(/\S+)', lo)
        if not m:
            # reversed: "/some/path for FLOW"
            m = re.search(rf'(/\S+)\s+(?:for|as|to)\s+{flow_name.lower()}\b', lo)
        if m:
            actions.setdefault("set_flow_paths", []).append({"flow": flow_name, "path": m.group(1)})

    # ── 2. Per-kit flow assignment (no intent required) ──────────────────
    # Patterns: "run X on KIT", "configure KIT with X", "X flows for KIT"
    per_kit_detected = (
        mentioned_kits and mentioned_flows and (
            re.search(r'\brun\b', lo) or
            re.search(r'\bconfigure\b', lo) or
            re.search(r'\bassign\b', lo) or
            (re.search(r'\b(on|for|with|using)\b', lo) and
             re.search(r'\b(flow|flows|run)\b', lo))
        )
    )
    if per_kit_detected:
        actions["set_kit_flows"] = [{"kit": k, "flows": mentioned_flows} for k in mentioned_kits]
        # Return early — don't also do generic select/deselect
        return actions

    # If only path actions, return them
    if actions:
        return actions

    # ── 3. General select / deselect ────────────────────────────────────
    intent = _intent(lo)
    if not intent:
        return {}

    is_all = bool(re.search(r'\ball\b', lo))

    talks_flows = bool(re.search(r'\b(flow|flows|qa)\b', lo)) or bool(mentioned_flows)
    talks_kits  = bool(re.search(r'\bkits?\b', lo))           or bool(mentioned_kits)
    talks_views = bool(re.search(r'\bviews?\b', lo))          or bool(mentioned_views)
    if mentioned_types:
        talks_kits = True

    already_kits = [k["name"] for k in ctx.selected_kits]

    def _apply(category: str, all_items: List[str], mentioned: List[str], already: List[str]):
        active = talks_flows if category == "flows" else talks_kits if category == "kits" else talks_views
        if not active:
            return
        if category == "kits" and type_filtered_kits:
            items = type_filtered_kits
        elif is_all or not mentioned:
            items = all_items
        else:
            items = mentioned
        if intent == "select":
            to_do = [i for i in items if i not in already]
            if to_do:
                actions[f"select_{category}"] = to_do
        else:
            to_do = [i for i in items if i in already]
            if to_do:
                actions[f"deselect_{category}"] = to_do

    _apply("flows", ctx.available_flows, mentioned_flows, ctx.selected_flows)
    _apply("kits",  all_kits_flat,       mentioned_kits,  already_kits)
    _apply("views", ctx.available_views, mentioned_views, ctx.selected_views)

    return actions


@app.post("/api/kits/extract-actions")
async def extract_kit_actions(req: ExtractActionsRequest, current_user=Depends(get_current_user)):
    """
    Rule-based intent extraction — no LLM required.
    Fast and reliable with any Ollama model (or none).
    """
    actions = _rule_extract(req.user_message, req.context)
    return {"actions": actions}


@app.get("/api/ollama/status")
async def ollama_status():
    return await _ollama_status()


def _build_ollama_system_prompt() -> str:
    """Tiny system prompt — small models follow short instructions best."""
    return (
        "You are a kit selection assistant for a semiconductor EDA tool called Quest.\n"
        "The user's CURRENT SELECTION is shown at the top of every message between <state> tags.\n"
        "You MUST read those tags and base your answer on them. Never say you cannot see the selection.\n"
        "Be direct and concise. Only discuss kits, flows, and views."
    )


def _inject_state_into_messages(
    messages: List[dict], ctx: KitChatContext
) -> List[dict]:
    """
    Prepend the live selection state to the last user message so even small
    models see it immediately before they generate their reply.
    """
    sel_kits  = ", ".join(k["name"] for k in ctx.selected_kits) or "none"
    sel_flows = ", ".join(ctx.selected_flows) or "none"
    sel_views = ", ".join(ctx.selected_views) or "none"

    # Build per-kit flow lines when kits have custom flows set
    per_kit_lines = []
    for k in ctx.selected_kits:
        flows = k.get("selected_flows", [])
        if flows:
            per_kit_lines.append(f"  {k['name']}: {', '.join(flows)}")

    state_block = "<state>\n"
    state_block += f"Selected kits ({len(ctx.selected_kits)}): {sel_kits}\n"
    if per_kit_lines:
        state_block += "Per-kit flows:\n" + "\n".join(per_kit_lines) + "\n"
    state_block += f"Selected QA flows: {sel_flows}\n"
    state_block += f"Selected views: {sel_views}\n"
    if ctx.release_path:
        state_block += f"Release path: {ctx.release_path}\n"
    state_block += "</state>\n\n"

    result = list(messages)
    for i in range(len(result) - 1, -1, -1):
        if result[i]["role"] == "user":
            result[i] = {**result[i], "content": state_block + result[i]["content"]}
            break
    return result


@app.post("/api/kits/chat")
async def kit_chat(req: KitChatRequest, current_user=Depends(get_current_user)):
    status = await _ollama_status()
    if not status["available"]:
        raise HTTPException(status_code=503, detail="Ollama is not running. Start it with: ollama serve")
    if not status["models"]:
        raise HTTPException(status_code=503, detail="No Ollama models installed. Run: ollama pull llama3.2")

    model = req.model or OLLAMA_MODEL
    if model not in status["models"]:
        model = status["models"][0]

    base_messages = [{"role": m.role, "content": m.content} for m in req.messages]
    messages_with_state = _inject_state_into_messages(base_messages, req.context)

    ollama_messages = [{"role": "system", "content": _build_ollama_system_prompt()}] + messages_with_state

    async def generate() -> AsyncGenerator[str, None]:
        try:
            async with httpx.AsyncClient(timeout=120) as client:
                async with client.stream(
                    "POST",
                    f"{OLLAMA_HOST}/api/chat",
                    json={"model": model, "messages": ollama_messages, "stream": True},
                ) as response:
                    if response.status_code != 200:
                        body = await response.aread()
                        try:
                            err_msg = json.loads(body).get("error", f"Ollama HTTP {response.status_code}")
                        except Exception:
                            err_msg = f"Ollama HTTP {response.status_code}"
                        yield f"data: {json.dumps({'error': err_msg})}\n\n"
                        yield "data: [DONE]\n\n"
                        return

                    async for line in response.aiter_lines():
                        if not line:
                            continue
                        try:
                            data = json.loads(line)
                            if data.get("error"):
                                yield f"data: {json.dumps({'error': data['error']})}\n\n"
                                break
                            text = data.get("message", {}).get("content", "")
                            if text:
                                yield f"data: {json.dumps({'text': text})}\n\n"
                            if data.get("done"):
                                break
                        except json.JSONDecodeError:
                            pass
        except Exception as e:
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
        yield "data: [DONE]\n\n"


FILE_CHAT_CONTENT_LIMIT = 3_000   # chars sent to model — keep well under 8K-token context windows


def _ollama_friendly_error(raw: str) -> str:
    """Turn cryptic Ollama crash messages into user-readable ones."""
    low = raw.lower()
    if "no longer running" in low or "runner process" in low:
        return "The model process crashed — likely out of memory or context too large. Try a smaller file or a larger model."
    if "context length" in low or "context window" in low:
        return "File content exceeded the model's context window. Use a smaller file or a model with larger context."
    return raw


@app.post("/api/files/chat")
async def files_chat(req: FileChatRequest, current_user=Depends(get_current_user)):
    status = await _ollama_status()
    if not status["available"]:
        raise HTTPException(status_code=503, detail="Ollama is not running. Start it with: ollama serve")
    if not status["models"]:
        raise HTTPException(status_code=503, detail="No Ollama models installed. Run: ollama pull llama3.2")

    model = req.model or OLLAMA_MODEL
    if model not in status["models"]:
        model = status["models"][0]

    ctx = req.context

    # Try to read file from disk if content not supplied by frontend
    content = ctx.content
    is_partial = ctx.is_partial
    if content is None and ctx.file_path:
        try:
            p = Path(ctx.file_path)
            if p.exists() and p.is_file() and p.stat().st_size <= 10 * 1024 * 1024:
                content = p.read_text(errors="replace")
            else:
                content = None
        except Exception:
            content = None

    # Truncate to model-friendly size — take the tail (most recent content is most useful for logs)
    if content and len(content) > FILE_CHAT_CONTENT_LIMIT:
        content = content[-FILE_CHAT_CONTENT_LIMIT:]
        # Trim to a clean line boundary
        newline = content.find('\n')
        if newline > 0:
            content = content[newline + 1:]
        is_partial = True

    # Build system prompt
    file_label = ctx.file_name or (Path(ctx.file_path).name if ctx.file_path else "the file")
    if content:
        partial_note = "\n[Note: only a portion of the file is shown above.]" if is_partial else ""
        system = (
            f"You are a file analysis assistant. The user is viewing a file named '{file_label}'.\n"
            f"Here is the file content:\n\n<file>\n{content}\n</file>{partial_note}\n\n"
            "Answer questions about this file clearly and concisely. "
            "Quote specific lines when useful. If the content looks like a log or report, "
            "highlight errors, warnings, and key results."
        )
    else:
        system = (
            f"You are a file analysis assistant. The user is asking about '{file_label}'. "
            "The file content could not be loaded. Answer based on the filename and any context the user provides."
        )

    ollama_messages = [{"role": "system", "content": system}] + [
        {"role": m.role, "content": m.content} for m in req.messages
    ]

    async def generate() -> AsyncGenerator[str, None]:
        try:
            async with httpx.AsyncClient(timeout=120) as client:
                async with client.stream(
                    "POST",
                    f"{OLLAMA_HOST}/api/chat",
                    json={"model": model, "messages": ollama_messages, "stream": True},
                ) as response:
                    if response.status_code != 200:
                        body = await response.aread()
                        try:
                            err_msg = json.loads(body).get("error", f"Ollama HTTP {response.status_code}")
                        except Exception:
                            err_msg = f"Ollama HTTP {response.status_code}"
                        yield f"data: {json.dumps({'error': err_msg})}\n\n"
                        yield "data: [DONE]\n\n"
                        return
                    async for line in response.aiter_lines():
                        if not line:
                            continue
                        try:
                            data = json.loads(line)
                            if data.get("error"):
                                yield f"data: {json.dumps({'error': _ollama_friendly_error(data['error'])})}\n\n"
                                break
                            text = data.get("message", {}).get("content", "")
                            if text:
                                yield f"data: {json.dumps({'text': text})}\n\n"
                            if data.get("done"):
                                break
                        except json.JSONDecodeError:
                            pass
        except Exception as e:
            yield f"data: {json.dumps({'error': _ollama_friendly_error(str(e))})}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(generate(), media_type="text/event-stream")


# ---------- Run token & system alive ----------

@app.get("/api/user/run-token")
def get_run_token(current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("SELECT run_token FROM users WHERE id = ?", (current_user["id"],))
    row = c.fetchone()
    conn.close()
    return {
        "token": row[0] if row else None,
        "command": RUN_TOKEN_CMD,
        "system_host": SYSTEM_HOST,
    }


@app.post("/api/user/run-token")
def save_run_token(req: RunTokenRequest, current_user=Depends(get_current_user)):
    token = req.token.strip()
    if not token:
        raise HTTPException(status_code=400, detail="Token cannot be empty")
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("UPDATE users SET run_token = ? WHERE id = ?", (token, current_user["id"]))
    conn.commit()
    conn.close()
    return {"ok": True}


@app.delete("/api/user/run-token")
def delete_run_token(current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("UPDATE users SET run_token = NULL WHERE id = ?", (current_user["id"],))
    conn.commit()
    conn.close()
    return {"ok": True}


@app.get("/api/run/alive")
async def check_system_alive(current_user=Depends(get_current_user)):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("SELECT run_token FROM users WHERE id = ?", (current_user["id"],))
    row = c.fetchone()
    conn.close()

    run_token = row[0] if row else None
    if not run_token:
        raise HTTPException(status_code=400, detail="No run token configured for this user")

    # Demo mode: any stored token is accepted as valid
    return {"ok": True, "status_code": 200, "message": "System is available"}


# ---------- Run submit ----------

def _set_run_overall_status(run_id: int, status: str):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("SELECT kits_flows FROM runs WHERE id = ?", (run_id,))
    row = c.fetchone()
    if row:
        kits_flows = json.loads(row[0])
        status_data = {kit: {flow: status for flow in flows} for kit, flows in kits_flows.items()}
        now = datetime.utcnow().isoformat()
        c.execute("UPDATE runs SET status_data = ?, updated_at = ? WHERE id = ?",
                  (json.dumps(status_data), now, run_id))
        conn.commit()
    conn.close()


async def _simulate_run(run_id: int):
    """Placeholder: cycle submitted → running → done."""
    await asyncio.sleep(3)
    _set_run_overall_status(run_id, "running")
    await asyncio.sleep(6)
    _set_run_overall_status(run_id, "done")


@app.post("/api/run/submit", status_code=201)
async def submit_run(
    req: SubmitRunRequest,
    background_tasks: BackgroundTasks,
    current_user=Depends(get_current_user),
):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()

    # Verify project ownership
    c.execute("SELECT id FROM projects WHERE id = ? AND user_id = ?",
              (req.project_id, current_user["id"]))
    if not c.fetchone():
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")

    # Build kits_flows map from selected kits
    kits_flows: Dict[str, List[str]] = {
        kit["name"]: kit.get("selected_flows", [])
        for kit in req.selected_kits
    }

    run_job_path = req.project_details.get("run_job_path", req.release_path) or req.release_path

    initial_status = {
        kit: {flow: "submitted" for flow in flows}
        for kit, flows in kits_flows.items()
    }

    # Full payload stored for reference
    full_payload = {
        "release_path": req.release_path,
        "selected_views": req.selected_views,
        "selected_qa_flows": req.selected_qa_flows,
        "flow_paths": req.flow_paths,
        "project_details": req.project_details,
        "pvt_list_checker": req.pvt_list_checker,
        "lsf_config": req.lsf_config,
    }

    now = datetime.utcnow().isoformat()
    c.execute(
        "INSERT INTO runs (project_id, user_id, run_job_path, kits_flows, status_data, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (req.project_id, current_user["id"],
         run_job_path,
         json.dumps(kits_flows),
         json.dumps(initial_status),
         now, now),
    )
    run_id = c.lastrowid
    conn.commit()
    conn.close()

    background_tasks.add_task(_simulate_run, run_id)

    return {
        "run_id": run_id,
        "kit_count": len(req.selected_kits),
        "flow_count": sum(len(v) for v in kits_flows.values()),
    }
