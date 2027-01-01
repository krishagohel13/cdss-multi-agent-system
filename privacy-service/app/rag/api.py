import tempfile
import traceback
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    UploadFile,
)
from pydantic import BaseModel, Field

from .auth import require_rag_reviewer
from .pdf_ingestion import ingest_pdf
from .vector_store import (
    get_collection,
    get_collection_count,
    search_documents,
    update_source_approval,
)

router = APIRouter(prefix="/rag", tags=["RAG"])

MAX_PDF_SIZE = 10 * 1024 * 1024
RAG_REVIEWER_ID = "RAG_SHARED_KEY_HOLDER"


class RAGSearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=1000)
    n_results: int = Field(default=3, ge=1, le=10)


class RAGApprovalRequest(BaseModel):
    approval_status: Literal["approved", "rejected"]


@router.get("/health")
def rag_health():
    try:
        count = get_collection_count()
        return {
            "status": "healthy",
            "vector_store": "ChromaDB",
            "stored_chunks": count,
            "approval_filter": "approved_only",
        }
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail="RAG vector store is unavailable.",
        ) from exc


@router.get("/stats")
def rag_stats():
    try:
        return {
            "stored_chunks": get_collection_count(),
            "collection": "approved_medical_knowledge",
            "retrieval_policy": (
                "Only explicitly approved sources are searchable."
            ),
        }
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail="Unable to retrieve RAG statistics.",
        ) from exc


@router.post("/search")
def rag_search(request: RAGSearchRequest) -> dict[str, Any]:
    try:
        results = search_documents(
            query=request.query,
            n_results=request.n_results,
        )
        matches = []

        if results.get("ids") and results["ids"][0]:
            for index, record_id in enumerate(results["ids"][0]):
                metadata = results["metadatas"][0][index]
                matches.append({
                    "id": record_id,
                    "document": results["documents"][0][index],
                    "metadata": metadata,
                    "distance": results["distances"][0][index],
                    "source_id": metadata.get("source_id"),
                    "approval_status": metadata.get("approval_status"),
                })

        return {
            "query": request.query,
            "total_results": len(matches),
            "retrieval_policy": "approved_sources_only",
            "message": (
                "Approved sources retrieved successfully."
                if matches
                else "No approved knowledge sources are currently available."
            ),
            "results": matches,
        }

    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(
            status_code=500,
            detail="RAG search failed.",
        ) from exc


@router.post("/sources/upload")
async def rag_upload_source(
    file: UploadFile = File(...),
    source_title: str = Form(..., max_length=300),
    issuing_organization: str = Form(..., max_length=300),
    publication_date: str = Form(..., max_length=50),
    source_url: str = Form(..., max_length=2000),
    document_type: str = Form(..., max_length=100),
    _: None = Depends(require_rag_reviewer),
):
    """Upload and locally ingest a PDF as a pending source."""

    if not file.filename or Path(file.filename).suffix.lower() != ".pdf":
        raise HTTPException(
            status_code=400,
            detail="Only PDF files are accepted.",
        )

    parsed_url = urlparse(source_url.strip())
    if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc:
        raise HTTPException(
            status_code=400,
            detail="A valid HTTP or HTTPS source URL is required.",
        )

    metadata_values = [
        source_title,
        issuing_organization,
        publication_date,
        source_url,
        document_type,
    ]

    if not all(value.strip() for value in metadata_values):
        raise HTTPException(
            status_code=400,
            detail="All source metadata fields are required.",
        )

    try:
        with tempfile.TemporaryDirectory() as temp_dir:
            pdf_path = Path(temp_dir) / "uploaded_source.pdf"
            total_size = 0
            first_chunk = True

            with pdf_path.open("wb") as output:
                while True:
                    chunk = await file.read(1024 * 1024)
                    if not chunk:
                        break

                    total_size += len(chunk)

                    if total_size > MAX_PDF_SIZE:
                        raise HTTPException(
                            status_code=413,
                            detail="PDF exceeds the 10 MB upload limit.",
                        )

                    if first_chunk:
                        first_chunk = False
                        if not chunk.startswith(b"%PDF-"):
                            raise HTTPException(
                                status_code=400,
                                detail="Uploaded file is not a valid PDF.",
                            )

                    output.write(chunk)

            if total_size == 0:
                raise HTTPException(
                    status_code=400,
                    detail="Uploaded PDF is empty.",
                )

            ingestion_result = ingest_pdf(
                pdf_path=pdf_path,
                source_title=source_title.strip(),
                issuing_organization=issuing_organization.strip(),
                publication_date=publication_date.strip(),
                source_url=source_url.strip(),
                document_type=document_type.strip(),
            )

        return {
            "source_id": ingestion_result["source_id"],
            "status": "pending_review",
            "chunks_created": ingestion_result["chunk_count"],
            "message": (
                "PDF extracted locally. Source requires explicit approval."
            ),
        }

    except HTTPException:
        raise
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(
            status_code=500,
            detail="PDF ingestion failed.",
        ) from exc
    finally:
        await file.close()


@router.get("/sources")
def rag_list_sources(
    _: None = Depends(require_rag_reviewer),
):
    """List unique sources and their current review status."""

    try:
        collection = get_collection()
        records = collection.get(include=["metadatas"])

        sources = {}

        for metadata in records.get("metadatas") or []:
            source_id = metadata.get("source_id")

            if not source_id:
                continue

            if source_id not in sources:
                sources[source_id] = {
                    "source_id": source_id,
                    "source_title": metadata.get("source_title"),
                    "issuing_organization": metadata.get(
                        "issuing_organization"
                    ),
                    "publication_date": metadata.get("publication_date"),
                    "source_url": metadata.get("source_url"),
                    "document_type": metadata.get("document_type"),
                    "approval_status": metadata.get(
                        "approval_status",
                        "pending_review",
                    ),
                    "chunk_count": 0,
                }

            sources[source_id]["chunk_count"] += 1

        return {
            "total_sources": len(sources),
            "sources": list(sources.values()),
        }

    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(
            status_code=500,
            detail="Unable to list RAG sources.",
        ) from exc


@router.post("/sources/{source_id}/approval")
def rag_review_source(
    source_id: str,
    request: RAGApprovalRequest,
    _: None = Depends(require_rag_reviewer),
):
    """Approve or reject all chunks belonging to a source."""

    try:
        updated_count = update_source_approval(
            source_id=source_id,
            approval_status=request.approval_status,
            reviewer_id=RAG_REVIEWER_ID,
        )

        return {
            "source_id": source_id,
            "approval_status": request.approval_status,
            "reviewed_by": RAG_REVIEWER_ID,
            "updated_chunks": updated_count,
            "message": "Source review completed.",
        }

    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(
            status_code=500,
            detail="Source review failed.",
        ) from exc
