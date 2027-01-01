from contextlib import contextmanager
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator


DEFAULT_DB_PATH = (
    Path(__file__).resolve().parent.parent / "data" / "cdss_cases.db"
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class CaseStorage:
    """
    Lightweight SQLite persistence for synthetic CDSS cases,
    traceable reports, clinician review audit records, and activity logs.
    """

    def __init__(self, db_path: Path | str | None = None):
        self.db_path = Path(db_path) if db_path else DEFAULT_DB_PATH
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS cases (
                    case_id TEXT PRIMARY KEY,
                    patient_id TEXT NOT NULL,
                    request_type TEXT NOT NULL,
                    document_type TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    source_type TEXT NOT NULL,
                    extraction_method TEXT,
                    privacy_status TEXT NOT NULL,
                    processing_status TEXT NOT NULL,
                    doctor_review_status TEXT NOT NULL,
                    workflow_id TEXT,
                    sanitized_payload_json TEXT,
                    report_json TEXT,
                    error_message TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS clinician_reviews (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    case_id TEXT NOT NULL,
                    workflow_id TEXT,
                    patient_id TEXT NOT NULL,
                    reviewer_id TEXT NOT NULL,
                    decision TEXT NOT NULL,
                    clinician_notes TEXT,
                    annotations_json TEXT,
                    audit_id TEXT,
                    n8n_response_json TEXT,
                    reviewed_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS activity_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    case_id TEXT,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    tone TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.commit()

    def generate_case_id(self) -> str:
        year = datetime.now(timezone.utc).year
        prefix = f"CASE-{year}-"
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM cases WHERE case_id LIKE ?",
                (f"{prefix}%",),
            ).fetchone()
            seq = (row["cnt"] if row else 0) + 1
            while True:
                candidate = f"{prefix}{seq:04d}"
                exists = conn.execute(
                    "SELECT 1 FROM cases WHERE case_id = ?",
                    (candidate,),
                ).fetchone()
                if not exists:
                    return candidate
                seq += 1

    def save_case(self, record: dict[str, Any]) -> dict[str, Any]:
        now = _utc_now_iso()
        created_at = record.get("created_at") or now
        updated_at = now
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO cases (
                    case_id, patient_id, request_type, document_type,
                    filename, source_type, extraction_method,
                    privacy_status, processing_status, doctor_review_status,
                    workflow_id, sanitized_payload_json, report_json,
                    error_message, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(case_id) DO UPDATE SET
                    patient_id = excluded.patient_id,
                    request_type = excluded.request_type,
                    document_type = excluded.document_type,
                    filename = excluded.filename,
                    source_type = excluded.source_type,
                    extraction_method = excluded.extraction_method,
                    privacy_status = excluded.privacy_status,
                    processing_status = excluded.processing_status,
                    doctor_review_status = excluded.doctor_review_status,
                    workflow_id = excluded.workflow_id,
                    sanitized_payload_json = excluded.sanitized_payload_json,
                    report_json = excluded.report_json,
                    error_message = excluded.error_message,
                    updated_at = excluded.updated_at
                """,
                (
                    record["case_id"],
                    record["patient_id"],
                    record.get("request_type", "clinical_analysis"),
                    record.get("document_type", "medical_report"),
                    record.get("filename", "upload"),
                    record.get("source_type", "pdf"),
                    record.get("extraction_method"),
                    record.get("privacy_status", "BLOCKED"),
                    record.get("processing_status", "unknown"),
                    record.get("doctor_review_status", "pending_clinician_review"),
                    record.get("workflow_id"),
                    json.dumps(record.get("sanitized_payload"))
                    if record.get("sanitized_payload") is not None
                    else None,
                    json.dumps(record.get("report"))
                    if record.get("report") is not None
                    else None,
                    record.get("error_message"),
                    created_at,
                    updated_at,
                ),
            )
            conn.commit()
        return self.get_case(record["case_id"])  # type: ignore[return-value]

    def add_activity(
        self,
        title: str,
        description: str,
        tone: str = "blue",
        case_id: str | None = None,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO activity_log (case_id, title, description, tone, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (case_id, title, description, tone, _utc_now_iso()),
            )
            conn.commit()

    def claim_approval(self, case_id: str) -> bool:
        """Atomically reserve a sanitized, pending case for clinician approval."""
        with self._connect() as conn:
            try:
                conn.execute("BEGIN IMMEDIATE")
                cursor = conn.execute(
                    """
                    UPDATE cases
                    SET processing_status = 'approval_in_progress',
                        updated_at = ?
                    WHERE case_id = ?
                      AND privacy_status = 'CANDIDATE_REDACTED'
                      AND processing_status = 'sanitized_locally'
                      AND doctor_review_status = 'pending_clinician_review'
                      AND sanitized_payload_json IS NOT NULL
                    """,
                    (_utc_now_iso(), case_id),
                )
                claimed = cursor.rowcount == 1
                conn.commit()
                return claimed
            except Exception:
                conn.rollback()
                raise

    def release_approval(self, case_id: str) -> bool:
        """Release a reservation when WF_10 fails, allowing a safe retry."""
        with self._connect() as conn:
            cursor = conn.execute(
                """
                UPDATE cases
                SET processing_status = 'sanitized_locally',
                    updated_at = ?
                WHERE case_id = ?
                  AND processing_status = 'approval_in_progress'
                """,
                (_utc_now_iso(), case_id),
            )
            conn.commit()
            return cursor.rowcount == 1

    def update_processing_status(
        self,
        case_id: str,
        status: str,
        error_message: str | None = None,
    ) -> bool:
        """Update processing status after an orchestration attempt."""
        with self._connect() as conn:
            cursor = conn.execute(
                """
                UPDATE cases
                SET processing_status = ?,
                    error_message = ?,
                    updated_at = ?
                WHERE case_id = ?
                """,
                (status, error_message, _utc_now_iso(), case_id),
            )
            conn.commit()
            return cursor.rowcount == 1

    def save_orchestration_result(
        self,
        case_id: str,
        workflow_id: str | None,
        report: dict[str, Any] | None,
        processing_status: str,
    ) -> bool:
        """Persist the n8n orchestration result for an existing case."""
        with self._connect() as conn:
            cursor = conn.execute(
                """
                UPDATE cases
                SET workflow_id = COALESCE(?, workflow_id),
                    report_json = ?,
                    processing_status = ?,
                    error_message = NULL,
                    updated_at = ?
                WHERE case_id = ?
                """,
                (
                    workflow_id,
                    json.dumps(report) if report is not None else None,
                    processing_status,
                    _utc_now_iso(),
                    case_id,
                ),
            )
            conn.commit()
            return cursor.rowcount == 1

    def record_review(
        self,
        case_id: str,
        workflow_id: str | None,
        patient_id: str,
        reviewer_id: str,
        decision: str,
        clinician_notes: str,
        annotations: list[Any],
        n8n_response: dict[str, Any] | None,
    ) -> dict[str, Any]:
        reviewed_at = _utc_now_iso()
        audit_id = (
            (n8n_response or {}).get("audit_id")
            or f"LOCAL-AUDIT-{case_id}"
        )
        new_review_status = f"clinician_{decision}"

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO clinician_reviews (
                    case_id, workflow_id, patient_id, reviewer_id,
                    decision, clinician_notes, annotations_json,
                    audit_id, n8n_response_json, reviewed_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    case_id,
                    workflow_id,
                    patient_id,
                    reviewer_id,
                    decision,
                    clinician_notes,
                    json.dumps(annotations),
                    audit_id,
                    json.dumps(n8n_response) if n8n_response is not None else None,
                    reviewed_at,
                ),
            )
            conn.execute(
                """
                UPDATE cases
                SET doctor_review_status = ?, updated_at = ?
                WHERE case_id = ?
                """,
                (new_review_status, reviewed_at, case_id),
            )
            conn.commit()

        self.add_activity(
            title=f"Clinician review: {decision}",
            description=f"{case_id} reviewed by {reviewer_id}.",
            tone="green" if decision.startswith("approved") else "orange",
            case_id=case_id,
        )

        return {
            "case_id": case_id,
            "workflow_id": workflow_id,
            "patient_id": patient_id,
            "reviewer_id": reviewer_id,
            "decision": decision,
            "clinician_notes": clinician_notes,
            "annotations": annotations,
            "audit_id": audit_id,
            "n8n_response": n8n_response,
            "reviewed_at": reviewed_at,
        }

    def _row_to_case(self, row: sqlite3.Row, include_details: bool = False) -> dict[str, Any]:
        sanitized = (
            json.loads(row["sanitized_payload_json"])
            if row["sanitized_payload_json"]
            else None
        )
        report = json.loads(row["report_json"]) if row["report_json"] else None
        item: dict[str, Any] = {
            "case_id": row["case_id"],
            "patient_id": row["patient_id"],
            "request_type": row["request_type"],
            "document_type": row["document_type"],
            "filename": row["filename"],
            "source_type": row["source_type"],
            "extraction_method": row["extraction_method"],
            "privacy_status": row["privacy_status"],
            "processing_status": row["processing_status"],
            "doctor_review_status": row["doctor_review_status"],
            "workflow_id": row["workflow_id"],
            "error_message": row["error_message"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "has_report": report is not None,
            "report_status": report.get("status") if isinstance(report, dict) else None,
        }
        if include_details:
            item["sanitized_payload"] = sanitized
            item["report"] = report
        return item

    def get_case(self, case_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM cases WHERE case_id = ?",
                (case_id,),
            ).fetchone()
            if not row:
                return None
            case_obj = self._row_to_case(row, include_details=True)
            review_rows = conn.execute(
                """
                SELECT * FROM clinician_reviews
                WHERE case_id = ?
                ORDER BY id DESC
                """,
                (case_id,),
            ).fetchall()
            case_obj["reviews"] = [
                {
                    "id": r["id"],
                    "case_id": r["case_id"],
                    "workflow_id": r["workflow_id"],
                    "patient_id": r["patient_id"],
                    "reviewer_id": r["reviewer_id"],
                    "decision": r["decision"],
                    "clinician_notes": r["clinician_notes"],
                    "annotations": json.loads(r["annotations_json"])
                    if r["annotations_json"]
                    else [],
                    "audit_id": r["audit_id"],
                    "n8n_response": json.loads(r["n8n_response_json"])
                    if r["n8n_response_json"]
                    else None,
                    "reviewed_at": r["reviewed_at"],
                }
                for r in review_rows
            ]
            return case_obj

    def list_workspace_summary(self) -> dict[str, Any]:
        with self._connect() as conn:
            case_rows = conn.execute(
                "SELECT * FROM cases ORDER BY updated_at DESC, created_at DESC"
            ).fetchall()
            activity_rows = conn.execute(
                "SELECT * FROM activity_log ORDER BY id DESC LIMIT 12"
            ).fetchall()

        cases = [self._row_to_case(r, include_details=False) for r in case_rows]
        pending_statuses = {"pending_clinician_review", "clinician_review_required", "secure_review_required"}
        stats = {
            "total_cases": len(cases),
            "analyses_completed": sum(
                1 for c in cases if c["processing_status"] in {"report_ready", "partial_report_ready"}
            ),
            "pending_reviews": sum(
                1 for c in cases if c["doctor_review_status"] in pending_statuses
            ),
            "reports_generated": sum(1 for c in cases if c["has_report"]),
        }
        activities = [
            {
                "id": a["id"],
                "case_id": a["case_id"],
                "title": a["title"],
                "description": a["description"],
                "tone": a["tone"],
                "created_at": a["created_at"],
            }
            for a in activity_rows
        ]
        return {
            "cases": cases,
            "stats": stats,
            "activities": activities,
        }
