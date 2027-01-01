import json
import os
import re
from pathlib import Path
from typing import Any

import requests


PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent

_PSEUDONYM_PATTERNS = {
    "case": re.compile(r"CS-[0-9a-f]{64}\Z"),
    "patient": re.compile(r"PT-[0-9a-f]{64}\Z"),
}

_REDACTION_MARKER = re.compile(
    r"<(?:PERSON|DATE_OF_BIRTH|EMAIL_ADDRESS|PHONE_NUMBER|"
    r"AADHAAR_NUMBER|HOSPITAL_ID|PATIENT_ID|RESIDENTIAL_ADDRESS|"
    r"MEDICAL_RECORD_NUMBER)>",
    re.IGNORECASE,
)

_EMAIL_PATTERN = re.compile(
    r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b",
    re.IGNORECASE,
)

_AADHAAR_PATTERN = re.compile(
    r"(?<!\d)(?:\d[\s-]?){11}\d(?!\d)"
)

_LABELLED_PII_PATTERN = re.compile(
    r"\b(?:MRN|Medical Record Number|Hospital ID|Patient ID|"
    r"Aadhaar|UIDAI|Residential Address|Patient Address|"
    r"Home Address)\s*[:#-]",
    re.IGNORECASE,
)


def _read_root_env_value(key: str) -> str | None:
    if os.getenv(key):
        return os.getenv(key)
    env_file = PROJECT_ROOT / ".env"
    if not env_file.exists():
        return None
    for line in env_file.read_text(encoding="utf-8").splitlines():
        trimmed = line.strip()
        if not trimmed or trimmed.startswith("#") or "=" not in trimmed:
            continue
        k, v = trimmed.split("=", 1)
        if k.strip() == key:
            return v.strip().strip('"').strip("'")
    return None


def _read_manifest_webhooks() -> dict[str, str]:
    manifest_file = PROJECT_ROOT / "deployment-manifest.json"
    if not manifest_file.exists():
        return {}
    try:
        data = json.loads(manifest_file.read_text(encoding="utf-8"))
        return data.get("webhooks") or {}
    except Exception:
        return {}


def _validate_pseudonymous_id(value: Any, kind: str) -> None:
    pattern = _PSEUDONYM_PATTERNS[kind]
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError(
            f"Outbound {kind} ID must be a valid pseudonymous reference."
        )


def _validate_clinical_text(value: Any, field_name: str) -> None:
    if not isinstance(value, str):
        raise ValueError(f"{field_name} must contain text strings.")

    if (
        _REDACTION_MARKER.search(value)
        or _EMAIL_PATTERN.search(value)
        or _AADHAAR_PATTERN.search(value)
        or _LABELLED_PII_PATTERN.search(value)
    ):
        raise ValueError(
            f"Potential residual identifying information detected in {field_name}."
        )


def _validate_outbound_payload(payload: Any) -> None:
    if not isinstance(payload, dict):
        raise ValueError("Outbound payload must be a JSON object.")

    _validate_pseudonymous_id(payload.get("case_id"), "case")
    _validate_pseudonymous_id(payload.get("patient_id"), "patient")

    for field in ("request_type", "jurisdiction"):
        value = payload.get(field)
        if not isinstance(value, str) or not value.strip() or len(value) > 100:
            raise ValueError(f"Invalid outbound {field}.")

    patient = payload.get("patient")
    document = payload.get("clinical_document")

    if not isinstance(patient, dict) or not isinstance(document, dict):
        raise ValueError("Outbound patient and clinical document must be objects.")

    age = patient.get("age")
    if age is not None:
        if isinstance(age, bool) or not isinstance(age, int) or not 0 <= age <= 120:
            raise ValueError("Outbound age must be an integer between 0 and 120.")

    sex = patient.get("sex", "unspecified")
    if not isinstance(sex, str) or sex.strip().lower() not in {
        "male", "female", "other", "unspecified"
    }:
        raise ValueError("Outbound sex value is not allowed.")

    for field in ("finding", "summary"):
        _validate_clinical_text(document.get(field), field)

    for field in ("document_type", "extraction_method"):
        value = document.get(field)
        if value is not None and (
            not isinstance(value, str) or len(value) > 100
        ):
            raise ValueError(f"Invalid clinical document {field}.")


class N8NBridgeClient:
    """
    Forwards locally redacted, pseudonymous clinical summaries
    to WF_01_Main_Orchestrator and clinician decisions to WF_10.
    """

    def __init__(
        self,
        orchestrator_url: str | None = None,
        review_url: str | None = None,
        timeout_seconds: int = 300,
    ):
        webhooks = _read_manifest_webhooks()
        base_url = (
            _read_root_env_value("N8N_BASE_URL") or "https://n8n.flexbox.in"
        ).rstrip("/")

        self.orchestrator_url = (
            orchestrator_url
            or os.getenv("CDSS_N8N_ORCHESTRATOR_URL")
            or webhooks.get("orchestrator_production")
            or f"{base_url}/webhook/cdss/case-review"
        )
        self.review_url = (
            review_url
            or os.getenv("CDSS_N8N_REVIEW_URL")
            or webhooks.get("clinician_review_production")
            or f"{base_url}/webhook/cdss/clinician-review"
        )
        self.timeout_seconds = timeout_seconds

    @staticmethod
    def build_sanitized_orchestrator_payload(
        case_id: str,
        patient_id: str,
        request_type: str,
        jurisdiction: str,
        pipeline_result: dict[str, Any],
    ) -> dict[str, Any]:
        """
        Build and validate the pseudonymous outbound clinical payload.
        """
        if not isinstance(pipeline_result, dict):
            raise ValueError("Pipeline result must be an object.")

        if pipeline_result.get("status") != "CANDIDATE_REDACTED":
            raise ValueError(
                "Refusing to build n8n payload from unredacted or blocked document."
            )

        clinical_data = pipeline_result.get("clinical_data")
        if not isinstance(clinical_data, dict):
            raise ValueError("Clinical data must be an object.")

        demographics = clinical_data.get("demographics", {})
        if not isinstance(demographics, dict):
            raise ValueError("Demographics must be an object.")

        age = demographics.get("age")
        if age is not None and (
            isinstance(age, bool)
            or not isinstance(age, int)
            or not 0 <= age <= 120
        ):
            raise ValueError("Demographic age must be an integer between 0 and 120.")

        sex = demographics.get("sex") or "unspecified"
        if not isinstance(sex, str) or sex.strip().lower() not in {
            "male", "female", "other", "unspecified"
        }:
            raise ValueError("Demographic sex value is not allowed.")

        text_fields = {}
        for field in ("clinical_findings", "investigations", "clinical_history"):
            values = clinical_data.get(field, [])
            if not isinstance(values, list):
                raise ValueError(f"{field} must be a list of strings.")
            for value in values:
                _validate_clinical_text(value, field)
            text_fields[field] = values

        vitals = clinical_data.get("vitals", {})
        if not isinstance(vitals, dict):
            raise ValueError("Vitals must be an object.")

        for key, value in vitals.items():
            if not isinstance(key, str) or not isinstance(value, (str, int, float)):
                raise ValueError("Vital signs must contain simple named values.")
            if isinstance(value, bool):
                raise ValueError("Boolean vital-sign values are not allowed.")
            _validate_clinical_text(str(key), "vitals")
            if isinstance(value, str):
                _validate_clinical_text(value, "vitals")

        finding_summary_parts = []
        findings = text_fields["clinical_findings"]
        investigations = text_fields["investigations"]
        history = text_fields["clinical_history"]

        if findings:
            finding_summary_parts.append("; ".join(findings))
        if investigations:
            finding_summary_parts.append(
                "Investigations: " + "; ".join(investigations)
            )
        if history:
            finding_summary_parts.append("History: " + "; ".join(history))
        if vitals:
            vitals_text = ", ".join(f"{key}: {value}" for key, value in vitals.items())
            finding_summary_parts.append(f"Vitals: {vitals_text}")

        finding_text = (
            " | ".join(finding_summary_parts)
            or "Sanitized clinical report uploaded without explicit findings."
        )

        payload = {
            "patient_id": patient_id,
            "case_id": case_id,
            "request_type": request_type,
            "jurisdiction": jurisdiction,
            "patient": {"sex": sex},
            "clinical_document": {
                "document_type": pipeline_result.get(
                    "source_type", "medical_report"
                ),
                "finding": finding_text,
                "summary": "; ".join(findings) if findings else finding_text,
                "extraction_method": pipeline_result.get("extraction_method"),
            },
        }

        if age is not None:
            payload["patient"]["age"] = age

        _validate_outbound_payload(payload)
        return payload

    def trigger_orchestrator(self, payload: dict[str, Any]) -> dict[str, Any]:
        # Defense in depth: validate again immediately before transmission.
        _validate_outbound_payload(payload)

        resp = requests.post(
            self.orchestrator_url,
            json=payload,
            timeout=self.timeout_seconds,
        )
        try:
            body = resp.json()
        except ValueError:
            body = {"raw": resp.text}
        return {"http_status": resp.status_code, "body": body}

    def submit_clinician_review(self, payload: dict[str, Any]) -> dict[str, Any]:
        resp = requests.post(
            self.review_url,
            json=payload,
            timeout=30,
        )
        try:
            body = resp.json()
        except ValueError:
            body = {"raw": resp.text}
        return {"http_status": resp.status_code, "body": body}
