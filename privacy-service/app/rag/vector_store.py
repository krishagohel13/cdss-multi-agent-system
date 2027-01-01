from datetime import datetime, timezone
from pathlib import Path
from typing import Any
import chromadb
from chromadb.utils.embedding_functions import DefaultEmbeddingFunction
# Store RAG data separately from the CDSS case database.
PRIVACY_SERVICE_DIR = Path(__file__).resolve().parents[2]
RAG_DATA_DIR = PRIVACY_SERVICE_DIR / "data" / "rag_chroma"
COLLECTION_NAME = "approved_medical_knowledge"
ALLOWED_APPROVAL_STATUSES = {
    "pending_review",
    "approved",
    "rejected",
}
_embedding_function = DefaultEmbeddingFunction()
def get_collection():
    """Create or retrieve the persistent medical knowledge collection."""
    RAG_DATA_DIR.mkdir(parents=True, exist_ok=True)
    client = chromadb.PersistentClient(path=str(RAG_DATA_DIR))
    return client.get_or_create_collection(
        name=COLLECTION_NAME,
        embedding_function=_embedding_function,
        metadata={
            "description": "Medical knowledge with source approval control"
        },
    )
def add_documents(
    ids: list[str],
    documents: list[str],
    metadatas: list[dict[str, Any]],
) -> None:
    """Add medical knowledge chunks with an explicit approval status."""
    if not ids or len(ids) != len(documents) or len(ids) != len(metadatas):
        raise ValueError(
            "IDs, documents, and metadata must have equal non-zero lengths."
        )
    if any(not document.strip() for document in documents):
        raise ValueError("Documents cannot be empty.")
    required_fields = {
        "source_title",
        "issuing_organization",
        "publication_date",
        "page_number",
        "source_url",
        "document_type",
        "source_id",
    }
    for metadata in metadatas:
        missing = required_fields - metadata.keys()
        if missing:
            raise ValueError(
                f"Missing source metadata fields: {sorted(missing)}"
            )
        source_id = metadata["source_id"]
        if (
            not isinstance(source_id, str)
            or len(source_id) != 64
            or any(c not in "0123456789abcdef" for c in source_id.lower())
        ):
            raise ValueError("Invalid source_id.")
        metadata.setdefault("approval_status", "pending_review")
        if metadata["approval_status"] not in ALLOWED_APPROVAL_STATUSES:
            raise ValueError("Invalid approval_status.")
        if metadata["approval_status"] == "approved":
            if not metadata.get("approved_by") or not metadata.get("approved_at"):
                raise ValueError(
                    "Approved sources require approved_by and approved_at."
                )
    collection = get_collection()
    collection.upsert(
        ids=ids,
        documents=documents,
        metadatas=metadatas,
    )
MAX_DISTANCE = 1.45


def search_documents(query: str, n_results: int = 3) -> dict:
    """Retrieve approved knowledge chunks within the configured distance."""
    if not query.strip():
        raise ValueError("Search query cannot be empty.")
    if n_results < 1:
        raise ValueError("n_results must be at least 1.")

    collection = get_collection()

    results = collection.query(
        query_texts=[query],
        n_results=n_results,
        where={"approval_status": "approved"},
        include=["documents", "metadatas", "distances"],
    )

    distances = results["distances"][0] if results["distances"] else []

    relevant_indices = [
        index
        for index, distance in enumerate(distances)
        if distance <= MAX_DISTANCE
    ]

    for field in ("ids", "documents", "metadatas", "distances"):
        if results.get(field) is not None:
            results[field] = [[
                values[index]
                for index in relevant_indices
            ] for values in results[field]]

    return results
def update_source_approval(
    source_id: str,
    approval_status: str,
    reviewer_id: str,
) -> int:
    """
    Approve or reject every chunk belonging to one source.
    Each source is identified by its unique source_id,
    rather than file hash alone.
    """
    if (
        not isinstance(source_id, str)
        or len(source_id) != 64
        or any(c not in "0123456789abcdef" for c in source_id.lower())
    ):
        raise ValueError("A valid 64-character source ID is required.")
    source_id = source_id.lower()
    if approval_status not in {"approved", "rejected"}:
        raise ValueError(
            "Approval status must be approved or rejected."
        )
    if not reviewer_id or not reviewer_id.strip():
        raise ValueError("Reviewer ID is required.")
    collection = get_collection()
    # Find only chunks belonging to this exact source.
    records = collection.get(
        where={"source_id": source_id},
        include=["metadatas"],
    )
    record_ids = records.get("ids", [])
    existing_metadatas = records.get("metadatas", [])
    if not record_ids:
        raise ValueError("No documents found for this source ID.")
    reviewed_at = datetime.now(timezone.utc).isoformat()
    updated_metadatas = []
    for metadata in existing_metadatas:
        updated = dict(metadata)
        updated["approval_status"] = approval_status
        updated["reviewed_by"] = reviewer_id.strip()
        updated["reviewed_at"] = reviewed_at
        if approval_status == "approved":
            updated["approved_by"] = reviewer_id.strip()
            updated["approved_at"] = reviewed_at
        else:
            updated["approved_by"] = ""
            updated["approved_at"] = ""
        updated_metadatas.append(updated)
    collection.update(
        ids=record_ids,
        metadatas=updated_metadatas,
    )
    return len(record_ids)
def get_collection_count() -> int:
    """Return the total number of stored knowledge chunks."""
    return get_collection().count()