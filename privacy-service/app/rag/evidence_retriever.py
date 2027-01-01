import math
from typing import Any
from urllib.parse import urlparse

from .vector_store import search_documents


MAX_QUERY_LENGTH = 1500
MAX_RESULTS = 3
REQUIRED_PROVENANCE_FIELDS = {
    "source_id",
    "source_title",
    "issuing_organization",
    "publication_date",
    "page_number",
    "source_url",
    "document_type",
}


def has_valid_provenance(metadata: dict[str, Any]) -> bool:
    """Reject retrieved chunks with incomplete or malformed provenance."""
    if not isinstance(metadata, dict):
        return False

    if not REQUIRED_PROVENANCE_FIELDS.issubset(metadata):
        return False

    for field in (
        "source_title",
        "issuing_organization",
        "publication_date",
        "document_type",
    ):
        value = metadata.get(field)
        if not isinstance(value, str) or not value.strip():
            return False

    source_id = metadata.get("source_id")
    if (
        not isinstance(source_id, str)
        or len(source_id) != 64
        or any(char not in "0123456789abcdef" for char in source_id.lower())
    ):
        return False

    page_number = metadata.get("page_number")
    if (
        not isinstance(page_number, int)
        or isinstance(page_number, bool)
        or page_number < 1
    ):
        return False

    source_url = metadata.get("source_url")
    if not isinstance(source_url, str) or not source_url.strip():
        return False

    try:
        parsed_url = urlparse(source_url.strip())
    except ValueError:
        return False

    if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc:
        return False

    if metadata.get("document_type", "").strip().lower() == "synthetic_test":
        return False

    return metadata.get("approval_status") == "approved"



def build_clinical_query(clinical_data: dict[str, Any]) -> str:
    """
    Build a bounded retrieval query from sanitized clinical content only.
    Demographics, identifiers, and administrative metadata are excluded.
    """
    if not isinstance(clinical_data, dict):
        return ""

    allowed_fields = (
        "clinical_findings",
        "symptoms",
        "investigations",
    )

    parts: list[str] = []

    def collect(value: Any) -> None:
        if isinstance(value, str):
            cleaned = " ".join(value.split())
            if cleaned:
                parts.append(cleaned)
        elif isinstance(value, list):
            for item in value:
                collect(item)

    for field in allowed_fields:
        collect(clinical_data.get(field))

    clinical_sections = clinical_data.get("clinical_sections", {})
    if isinstance(clinical_sections, dict):
        for section in ("pathology", "radiology", "ecog"):
            collect(clinical_sections.get(section))

    query = " ".join(parts)
    return query[:MAX_QUERY_LENGTH].strip()


def retrieve_reference_evidence(
    clinical_data: dict[str, Any],
    n_results: int = MAX_RESULTS,
) -> list[dict[str, Any]]:
    """
    Retrieve explicitly approved reference evidence.
    Malformed records are skipped. No diagnoses or treatment advice generated.
    """
    query = build_clinical_query(clinical_data)

    if not query:
        return []

    if not isinstance(n_results, int) or isinstance(n_results, bool):
        raise ValueError("n_results must be an integer.")

    n_results = max(1, min(n_results, MAX_RESULTS))

    results = search_documents(query=query, n_results=n_results)

    if not isinstance(results, dict):
        return []

    ids_rows = results.get("ids")
    metadata_rows = results.get("metadatas")
    document_rows = results.get("documents")
    distance_rows = results.get("distances")

    rows = (ids_rows, metadata_rows, document_rows, distance_rows)

    if not all(
        isinstance(value, list)
        and len(value) > 0
        and isinstance(value[0], list)
        for value in rows
    ):
        return []

    ids = ids_rows[0]
    metadatas = metadata_rows[0]
    documents = document_rows[0]
    distances = distance_rows[0]

    evidence: list[dict[str, Any]] = []

    for index, record_id in enumerate(ids):
        if index >= len(metadatas):
            continue
        if index >= len(documents):
            continue
        if index >= len(distances):
            continue

        metadata = metadatas[index]
        document = documents[index]
        distance = distances[index]

        if not has_valid_provenance(metadata):
            continue

        if not isinstance(record_id, str) or not record_id.strip():
            continue

        if not isinstance(document, str) or not document.strip():
            continue

        if (
            not isinstance(distance, (int, float))
            or isinstance(distance, bool)
            or not math.isfinite(distance)
        ):
            continue

        evidence.append({
            "record_id": record_id,
            "source_id": metadata.get("source_id"),
            "source_title": metadata.get("source_title"),
            "issuing_organization": metadata.get("issuing_organization"),
            "publication_date": metadata.get("publication_date"),
            "source_url": metadata.get("source_url"),
            "page_number": metadata.get("page_number"),
            "document_type": metadata.get("document_type"),
            "extraction_method": metadata.get("extraction_method"),
            "distance": distance,
            "reference_text": document,
            "approval_status": "approved",
            "evidence_type": "supporting_reference",
            "clinical_interpretation_required": True,
        })

    return evidence


