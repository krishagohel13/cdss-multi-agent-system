import os
import tempfile
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from document_pipeline import DocumentPipeline
from n8n_client import N8NBridgeClient
from storage import CaseStorage
from rag.api import router as rag_router
from rag.evidence_retriever import retrieve_reference_evidence
from pseudonymization import (
    pseudonymize_case_id,
    pseudonymize_patient_id,
    pseudonymize_reviewer_id,
    pseudonymize_workflow_id,
)


app = FastAPI(
    title="CDSS Privacy Service",
    description="Secure document processing, SQLite case store, and n8n bridge API for the Clinical Decision Support System",
    version="1.1.0",
)

app.include_router(rag_router)

cors_origins = [
    origin.strip()
    for origin in os.getenv(
        "CDSS_CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173",
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

MAX_FILE_SIZE = 10 * 1024 * 1024

ALLOWED_EXTENSIONS = {
    ".pdf",
    ".png",
    ".jpg",
    ".jpeg",
}

ALLOWED_REVIEW_DECISIONS = {
    "approved",
    "approved_with_edits",
    "rejected",
    "needs_more_info",
}

_pipeline = None
_storage = None
_n8n_client = None


def _restore_local_identifiers(value: Any, replacements: dict[str, str]) -> Any:
    """Restore exact opaque identifier values in locally returned report data."""
    if isinstance(value, dict):
        return {
            key: _restore_local_identifiers(item, replacements)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [
            _restore_local_identifiers(item, replacements)
            for item in value
        ]
    if isinstance(value, str):
        return replacements.get(value, value)
    return value


def get_pipeline() -> DocumentPipeline:
    """Initialize the document pipeline when first needed."""
    global _pipeline
    if _pipeline is None:
        _pipeline = DocumentPipeline()
    return _pipeline


def get_storage() -> CaseStorage:
    """Initialize SQLite storage when first needed."""
    global _storage
    if _storage is None:
        _storage = CaseStorage()
    return _storage


def get_n8n_client() -> N8NBridgeClient:
    """Initialize the n8n bridge client when first needed."""
    global _n8n_client
    if _n8n_client is None:
        _n8n_client = N8NBridgeClient()
    return _n8n_client


def validate_file_signature(extension: str, content: bytes) -> bool:
    """Check file content signatures instead of trusting filenames."""
    if extension == ".pdf":
        return content.startswith(b"%PDF-")
    if extension == ".png":
        return content.startswith(b"\x89PNG\r\n\x1a\n")
    if extension in {".jpg", ".jpeg"}:
        return content.startswith(b"\xff\xd8\xff")
    return False


def _save_and_process_upload(file: UploadFile) -> tuple[str, dict[str, Any]]:
    """
    Validate an uploaded PDF/image, run local OCR/PDF + Presidio extraction,
    and guarantee temporary file cleanup.
    """
    extension = Path(file.filename or "").suffix.lower()

    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=415,
            detail="Unsupported file format. Upload PDF, PNG, JPG or JPEG.",
        )

    temporary_path = None
    total_size = 0
    first_chunk = True

    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            suffix=extension,
            prefix="cdss_",
            delete=False,
        ) as temporary_file:
            temporary_path = temporary_file.name

            while True:
                chunk = file.file.read(1024 * 1024)
                if not chunk:
                    break

                total_size += len(chunk)
                if total_size > MAX_FILE_SIZE:
                    raise HTTPException(
                        status_code=413,
                        detail="File exceeds the 10 MB upload limit.",
                    )

                if first_chunk:
                    if not validate_file_signature(extension, chunk):
                        raise HTTPException(
                            status_code=415,
                            detail="File content does not match its extension.",
                        )
                    first_chunk = False

                temporary_file.write(chunk)

        if total_size == 0:
            raise HTTPException(
                status_code=400,
                detail="Uploaded file is empty.",
            )

        pipeline = get_pipeline()
        if extension == ".pdf":
            result = pipeline.process_pdf(temporary_path)
        else:
            result = pipeline.process_image(temporary_path)

        return extension, result

    except HTTPException:
        raise

    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail="Document processing failed. Manual review is required.",
        ) from exc

    finally:
        file.file.close()
        if temporary_path and os.path.exists(temporary_path):
            os.remove(temporary_path)


class ClinicianReviewRequest(BaseModel):
    reviewer_id: str = Field(..., min_length=1)
    decision: str = Field(..., min_length=1)
    clinician_notes: str = Field(default="")
    annotations: list[Any] = Field(default_factory=list)


@app.get("/health")
def health_check():
    n8n = get_n8n_client()
    return {
        "status": "healthy",
        "service": "CDSS Privacy Service",
        "message": "Backend API is running successfully",
        "n8n_orchestrator_url": n8n.orchestrator_url,
        "n8n_review_url": n8n.review_url,
    }


@app.post("/documents/process")
def process_uploaded_document(file: UploadFile = File(...)):
    """
    Receive a PDF or image, process it locally,
    and return privacy-safe processing results.
    """
    extension, result = _save_and_process_upload(file)

    response = {
        "status": result.get("status", "BLOCKED"),
        "privacy_status": result.get("privacy_status", "BLOCKED"),
        "source_type": result.get(
            "source_type",
            "pdf" if extension == ".pdf" else "image",
        ),
        "clinical_data": result.get("clinical_data"),
        "external_llm_allowed": False,
        "human_review_required": True,
    }

    if result.get("reason"):
        response["reason"] = result["reason"]

    if extension == ".pdf":
        response["extraction_method"] = result.get("extraction_method")
        response["pages_processed"] = result.get("pages_processed")
        response["page_extraction_methods"] = result.get(
            "page_extraction_methods"
        )
    else:
        response["ocr_confidence"] = result.get("ocr_confidence")

    return response


@app.get("/cases")
def list_cases():
    """Return stored synthetic cases, workspace stats, and recent activity."""
    summary = get_storage().list_workspace_summary()
    n8n = get_n8n_client()
    return {
        **summary,
        "n8n_orchestrator_url": n8n.orchestrator_url,
    }


@app.get("/cases/{case_id}")
def get_case_detail(case_id: str):
    """Return a single stored case including sanitized extraction, report, and reviews."""
    case_obj = get_storage().get_case(case_id)
    if not case_obj:
        raise HTTPException(status_code=404, detail=f"Case {case_id} not found.")
    return case_obj



@app.post("/cases/analyze")
def analyze_clinical_case(
    file: UploadFile = File(...),
    patient_id: str = Form("PATIENT_001"),
    case_id: str = Form(""),
    request_type: str = Form("clinical_analysis"),
    jurisdiction: str = Form("India"),
    send_to_n8n: bool = Form(False),
):
    """
    Secure upload endpoint:
    1. Processes and redacts the document locally.
    2. Stores only the sanitized extraction and pseudonymous payload.
    3. Never triggers WF_01 during upload.
    4. Requires a separate successful clinician approval before analysis.
    
    send_to_n8n is retained for backwards compatibility but intentionally
    ignored. Uploads must never trigger external analysis.
    """
    storage = get_storage()
    n8n = get_n8n_client()

    clean_patient_id = (patient_id or "PATIENT_001").strip()
    clean_case_id = (case_id or "").strip() or storage.generate_case_id()
    clean_request_type = (request_type or "clinical_analysis").strip()
    clean_jurisdiction = (jurisdiction or "India").strip()

    extension, pipeline_result = _save_and_process_upload(file)

    source_type = pipeline_result.get(
        "source_type",
        "pdf" if extension == ".pdf" else "image",
    )

    privacy_status = pipeline_result.get(
        "privacy_status"
    ) or pipeline_result.get("status", "BLOCKED")

    # Gate 1: Block documents that fail local privacy processing.
    if pipeline_result.get("status") != "CANDIDATE_REDACTED":
        reason = pipeline_result.get(
            "reason",
            "Blocked by local privacy gate before external processing.",
        )

        saved = storage.save_case(
            {
                "case_id": clean_case_id,
                "patient_id": clean_patient_id,
                "request_type": clean_request_type,
                "document_type": source_type,
                "filename": file.filename or "uploaded_report",
                "source_type": source_type,
                "extraction_method": pipeline_result.get("extraction_method"),
                "privacy_status": "BLOCKED",
                "processing_status": "blocked_by_privacy_gate",
                "doctor_review_status": "secure_review_required",
                "sanitized_payload": None,
                "report": None,
                "error_message": reason,
            }
        )

        storage.add_activity(
            title="Privacy gate blocked upload",
            description=f"{clean_case_id} ({clean_patient_id}): {reason}",
            tone="orange",
            case_id=clean_case_id,
        )

        return saved

    # Build the pseudonymous payload locally, but DO NOT send it to n8n.
    # Generate stable opaque references before constructing the external payload.
    external_case_id = pseudonymize_case_id(clean_case_id)
    external_patient_id = pseudonymize_patient_id(clean_patient_id)

    sanitized_payload = n8n.build_sanitized_orchestrator_payload(
        case_id=external_case_id,
        patient_id=external_patient_id,
        request_type=clean_request_type,
        jurisdiction=clean_jurisdiction,
        pipeline_result=pipeline_result,
    )

    # Save locally and wait for clinician verification.
    saved = storage.save_case(
        {
            "case_id": clean_case_id,
            "patient_id": clean_patient_id,
            "request_type": clean_request_type,
            "document_type": sanitized_payload["clinical_document"]["document_type"],
            "filename": file.filename or "uploaded_report",
            "source_type": source_type,
            "extraction_method": pipeline_result.get("extraction_method"),
            "privacy_status": privacy_status,
            "processing_status": "sanitized_locally",
            "doctor_review_status": "pending_clinician_review",
            "sanitized_payload": {
                "orchestrator_input": sanitized_payload,
                "clinical_data": pipeline_result.get("clinical_data"),
            },
            "report": None,
            "error_message": None,
        }
    )

    storage.add_activity(
        title="Local sanitization completed",
        description=(
            f"{clean_case_id} extracted locally. "
            "Waiting for clinician verification; WF_01 was not triggered."
        ),
        tone="blue",
        case_id=clean_case_id,
    )

    return saved

@app.post("/cases/{case_id}/review")
def submit_case_review(case_id: str, review: ClinicianReviewRequest):
    """Record clinician review and trigger WF_01 only after explicit approval."""
    storage = get_storage()
    case_obj = storage.get_case(case_id)

    if not case_obj:
        raise HTTPException(
            status_code=404,
            detail=f"Case {case_id} not found.",
        )

    decision = review.decision.strip()
    reviewer_id = review.reviewer_id.strip()
    clinician_notes = review.clinician_notes.strip()

    if decision not in ALLOWED_REVIEW_DECISIONS:
        raise HTTPException(
            status_code=400,
            detail=(
                "decision must be one of: "
                f"{', '.join(sorted(ALLOWED_REVIEW_DECISIONS))}"
            ),
        )

    workflow_id = case_obj.get("workflow_id") or f"LOCAL-{case_id}"
    n8n = get_n8n_client()

    # Only an explicit, unedited approval can proceed to WF_01.
    should_trigger_analysis = decision == "approved"

    orchestrator_payload = None

    if should_trigger_analysis:
        if case_obj.get("privacy_status") != "CANDIDATE_REDACTED":
            raise HTTPException(
                status_code=422,
                detail="Case did not pass the local privacy gate.",
            )

        if case_obj.get("processing_status") != "sanitized_locally":
            raise HTTPException(
                status_code=409,
                detail="Case is not eligible for a new approval submission.",
            )

        sanitized_payload = case_obj.get("sanitized_payload")

        if not isinstance(sanitized_payload, dict):
            raise HTTPException(
                status_code=422,
                detail="Stored sanitized payload is missing or invalid.",
            )

        orchestrator_payload = sanitized_payload.get("orchestrator_input")

        if not isinstance(orchestrator_payload, dict):
            raise HTTPException(
                status_code=422,
                detail="Stored orchestrator input is missing or invalid.",
            )

        expected_external_case_id = pseudonymize_case_id(case_id)
        expected_external_patient_id = pseudonymize_patient_id(
            case_obj["patient_id"]
        )

        if (
            orchestrator_payload.get("case_id") != expected_external_case_id
            or orchestrator_payload.get("patient_id") != expected_external_patient_id
        ):
            raise HTTPException(
                status_code=422,
                detail="Stored orchestrator identifiers do not match this case.",
            )

        # Atomic reservation prevents simultaneous or duplicate approvals.
        if not storage.claim_approval(case_id):
            raise HTTPException(
                status_code=409,
                detail="Case approval is already being processed or is no longer eligible.",
            )

    # Step 1: Submit clinician decision to WF_10.
    try:
        # WF_10 receives opaque references and the decision only.
        # Full reviewer identity, notes, and annotations remain in local SQLite.
        n8n_res = n8n.submit_clinician_review(
            {
                "workflow_id": pseudonymize_workflow_id(workflow_id),
                "case_id": pseudonymize_case_id(case_id),
                "patient_id": pseudonymize_patient_id(case_obj["patient_id"]),
                "reviewer_id": pseudonymize_reviewer_id(reviewer_id),
                "decision": decision,
                "clinician_notes": "",
                "annotations": [],
            }
        )

        if n8n_res["http_status"] != 200:
            raise RuntimeError(
                f"WF_10 returned HTTP {n8n_res['http_status']}: "
                f"{n8n_res['body']}"
            )

        n8n_body = n8n_res["body"]

    except Exception as exc:
        if should_trigger_analysis:
            storage.release_approval(case_id)

        raise HTTPException(
            status_code=502,
            detail=f"Clinician review gate failed: {exc}",
        ) from exc

    # Step 2: Persist the clinician decision and audit before WF_01.
    audit = storage.record_review(
        case_id=case_id,
        workflow_id=workflow_id,
        patient_id=case_obj["patient_id"],
        reviewer_id=reviewer_id,
        decision=decision,
        clinician_notes=clinician_notes,
        annotations=review.annotations,
        n8n_response=n8n_body,
    )

    # Step 3: Non-approved decisions never trigger WF_01.
    if not should_trigger_analysis:
        return {
            "status": "recorded",
            "analysis_triggered": False,
            "audit": audit,
            "case": storage.get_case(case_id),
        }

    # Step 4: Retrieve approved local RAG reference evidence BEFORE WF_01
    # so WF_06/WF_07/WF_08 can reason over and cite approved local guidelines.
    # Retrieved RAG chunks contain only approved medical reference material (no PII).
    reference_evidence: list[dict[str, Any]] = []
    reference_evidence_status = "no_approved_matches"

    try:
        stored_payload = case_obj.get("sanitized_payload") or {}
        clinical_data = stored_payload.get("clinical_data")

        if isinstance(clinical_data, dict):
            reference_evidence = retrieve_reference_evidence(clinical_data)
            reference_evidence_status = (
                "retrieved" if reference_evidence else "no_approved_matches"
            )
        else:
            reference_evidence_status = "no_clinical_data"
    except Exception:
        reference_evidence = []
        reference_evidence_status = "unavailable"

    outbound_payload = dict(orchestrator_payload)
    outbound_payload["rag_reference_evidence"] = reference_evidence

    # Step 5: Trigger WF_01 using sanitized payload + approved RAG passages.
    try:
        orchestration_res = n8n.trigger_orchestrator(outbound_payload)

        if orchestration_res["http_status"] != 200:
            raise RuntimeError(
                f"WF_01 returned HTTP {orchestration_res['http_status']}: "
                f"{orchestration_res['body']}"
            )

        raw_body = orchestration_res["body"]

        # n8n may return a list containing one response object.
        if isinstance(raw_body, list):
            if len(raw_body) != 1 or not isinstance(raw_body[0], dict):
                raise RuntimeError(
                    "WF_01 returned an invalid response array."
                )
            orchestration_body = raw_body[0]

        elif isinstance(raw_body, dict):
            orchestration_body = raw_body

        else:
            raise RuntimeError(
                "WF_01 returned an invalid response body."
            )

        # Translate exact opaque identifiers back to local IDs before persistence.
        # The external workflow response itself remains pseudonymous.
        local_identifier_map = {
            pseudonymize_case_id(case_id): case_id,
            pseudonymize_patient_id(case_obj["patient_id"]): case_obj["patient_id"],
        }
        orchestration_body = _restore_local_identifiers(
            orchestration_body,
            local_identifier_map,
        )

        report_data = orchestration_body.get("data")

        report_payload = (
            report_data
            if isinstance(report_data, dict)
            else orchestration_body
        )

        has_report_content = any(
            report_payload.get(key)
            for key in (
                "report_html",
                "clinical_analysis",
                "evidence_verification",
                "draft_suggestions",
            )
        )

        if has_report_content:
            report_envelope = (
                orchestration_body
                if isinstance(report_data, dict)
                else {
                    "status": orchestration_body.get("status", "success"),
                    "data": orchestration_body,
                }
            )
            report_status = (
                "partial_report_ready"
                if orchestration_body.get("status") == "partial"
                else "report_ready"
            )
        else:
            report_envelope = None
            report_status = "analysis_submitted"

        if isinstance(report_envelope, dict):
            report_envelope["reference_evidence"] = reference_evidence
            report_envelope["reference_evidence_status"] = (
                reference_evidence_status
            )

        saved = storage.save_orchestration_result(
            case_id=case_id,
            workflow_id=orchestration_body.get("workflow_id"),
            report=report_envelope,
            processing_status=report_status,
        )

        if not saved:
            raise RuntimeError(
                f"Could not persist WF_01 result for case {case_id}."
            )

        storage.add_activity(
            title="Approved case submitted for analysis",
            description=f"{case_id} was approved and submitted to WF_01.",
            tone="green",
            case_id=case_id,
        )

        return {
            "status": "recorded",
            "analysis_triggered": True,
            "orchestration": _restore_local_identifiers(
                orchestration_res["body"],
                local_identifier_map,
            ),
            "audit": audit,
            "case": storage.get_case(case_id),
        }

    except Exception as exc:
        # Preserve the clinician audit even if WF_01 fails.
        storage.update_processing_status(
            case_id,
            "analysis_failed",
            error_message=str(exc),
        )

        storage.add_activity(
            title="Approved case analysis submission failed",
            description=f"{case_id}: {exc}",
            tone="orange",
            case_id=case_id,
        )

        raise HTTPException(
            status_code=502,
            detail=(
                "Clinician approval was recorded, but WF_01 submission failed. "
                f"Review audit is preserved. Error: {exc}"
            ),
        ) from exc
