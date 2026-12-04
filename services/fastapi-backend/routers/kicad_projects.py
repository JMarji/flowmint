"""Private KiCad project uploads for the BOM workspace."""

import json
import re

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import PlainTextResponse
from psycopg.types.json import Jsonb

from auth_routes import get_current_user
from database import get_pool

router = APIRouter(prefix="/bom/projects", tags=["bom"])
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_FILES = 50
SUPPORTED_EXTENSIONS = {".kicad_pcb", ".kicad_sch", ".kicad_pro"}


def read_project_files(uploads: list[UploadFile]) -> dict[str, str]:
    if len(uploads) > MAX_FILES:
        raise HTTPException(400, f"Select at most {MAX_FILES} KiCad files.")

    files = {}
    remaining = MAX_UPLOAD_BYTES
    for upload in uploads:
        filename = upload.filename or ""
        stem, _, extension = filename.rpartition(".")
        extension = "." + extension
        if (
            not stem.strip()
            or len(filename) > 255
            or any(char in filename for char in "/\\")
            or any(ord(char) < 32 for char in filename)
            or extension not in SUPPORTED_EXTENSIONS
        ):
            raise HTTPException(400, "Only .kicad_pcb, .kicad_sch, and .kicad_pro files are supported.")
        if filename in files:
            raise HTTPException(400, f"Duplicate filename: {filename}.")

        raw = upload.file.read(remaining + 1)
        remaining -= len(raw)
        if remaining < 0:
            raise HTTPException(413, "Project files must total 25 MiB or less.")
        try:
            content = raw.decode("utf-8-sig").strip()
            if extension == ".kicad_pro":
                valid = isinstance(json.loads(content), dict)
            else:
                root = extension[1:]
                valid = bool(re.match(rf"^\({root}\s+\(version\s+\d+\s*\)", content))
        except (ValueError, RecursionError):
            valid = False
        if not valid or "\0" in content:
            raise HTTPException(400, f"{filename} is not a supported KiCad file.")
        files[filename] = content
    if not any(filename.endswith(".kicad_pcb") for filename in files):
        raise HTTPException(400, "Include at least one .kicad_pcb board file.")
    return files


@router.get("")
def list_projects(current_user: dict = Depends(get_current_user)):
    with get_pool().connection() as conn:
        rows = conn.execute(
            """
            SELECT id, name, ARRAY(SELECT jsonb_object_keys(files))
            FROM flowmint.kicad_projects
            WHERE user_id = %s ORDER BY id DESC
            """,
            (current_user["id"],),
        ).fetchall()
    return [{"id": project_id, "name": name, "files": sorted(files)} for project_id, name, files in rows]


@router.post("", status_code=201)
def upload_project(
    files: list[UploadFile] = File(),
    name: str = Form(default="", max_length=255),
    current_user: dict = Depends(get_current_user),
):
    documents = read_project_files(files)
    project_file = next((filename for filename in documents if filename.endswith(".kicad_pro")), None)
    board_file = next(filename for filename in documents if filename.endswith(".kicad_pcb"))
    title = name.strip() or (project_file or board_file).rsplit(".", 1)[0]
    if any(ord(char) < 32 for char in title):
        raise HTTPException(400, "Project name contains unsupported characters.")
    with get_pool().connection() as conn:
        project_id, = conn.execute(
            """
            INSERT INTO flowmint.kicad_projects (user_id, name, files)
            VALUES (%s, %s, %s) RETURNING id
            """,
            (current_user["id"], title, Jsonb(documents)),
        ).fetchone()
    return {"id": project_id, "name": title, "files": sorted(documents)}


@router.get("/{project_id}/file", response_class=PlainTextResponse)
def get_project_file(project_id: int, filename: str, current_user: dict = Depends(get_current_user)):
    with get_pool().connection() as conn:
        row = conn.execute(
            """
            SELECT files ->> %s::text FROM flowmint.kicad_projects
            WHERE user_id = %s AND id = %s
            """,
            (filename, current_user["id"], project_id),
        ).fetchone()
    if row is None or row[0] is None:
        raise HTTPException(404, "KiCad file not found.")
    return PlainTextResponse(row[0], headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})
