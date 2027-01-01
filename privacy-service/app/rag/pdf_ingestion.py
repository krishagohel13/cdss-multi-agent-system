import hashlib
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import pymupdf
from PIL import Image

from .vector_store import add_documents


def extract_pdf_pages(pdf_path: str | Path) -> list[dict[str, Any]]:
    """Extract text page-by-page, using existing Tesseract OCR as fallback."""
    path = Path(pdf_path)

    if not path.exists():
        raise FileNotFoundError(f"PDF not found: {path}")

    if not path.is_file():
        raise ValueError("PDF path must point to a file.")

    if path.suffix.lower() != ".pdf":
        raise ValueError("Only PDF files are supported.")

    from ocr_engine import OCREngine

    ocr_engine = OCREngine()
    pages = []

    with pymupdf.open(path) as document:
        for page_number, page in enumerate(document, start=1):
            text = extract_layout_aware_page_text(page)
            extraction_method = "direct_text_extraction"
            ocr_confidence = None

            if not text:
                pixmap = page.get_pixmap(
                    matrix=pymupdf.Matrix(2, 2),
                    colorspace=pymupdf.csRGB,
                    alpha=False,
                )

                image = Image.frombytes(
                    "RGB",
                    [pixmap.width, pixmap.height],
                    pixmap.samples,
                )

                processed_image = ocr_engine.preprocess_image(image)
                text = ocr_engine.extract_text_from_image(processed_image)
                extraction_method = "tesseract_ocr"

                if not text:
                    continue

            pages.append({
                "page_number": page_number,
                "text": text,
                "extraction_method": extraction_method,
                "ocr_confidence": ocr_confidence,
            })

    if not pages:
        raise ValueError("No readable text found in the PDF.")

    return pages



def extract_layout_aware_page_text(page: pymupdf.Page) -> str:
    """Extract landscape-page text in column order; preserve portrait order."""
    if page.rect.width <= page.rect.height:
        return page.get_text("text").strip()

    blocks = [
        block
        for block in page.get_text("blocks")
        if len(block) >= 5
        and isinstance(block[4], str)
        and block[4].strip()
    ]

    if not blocks:
        return page.get_text("text").strip()

    # Group blocks by their horizontal starting positions.
    # A new column begins when the next block starts well to the right.
    sorted_by_x = sorted(blocks, key=lambda block: block[0])
    columns = []

    for block in sorted_by_x:
        if not columns:
            columns.append([block])
            continue

        current_column_right = max(item[2] for item in columns[-1])

        if block[0] >= current_column_right + 20:
            columns.append([block])
        else:
            columns[-1].append(block)

    # Read each detected column from top to bottom.
    columns.sort(key=lambda column: min(item[0] for item in column))

    ordered_text = []

    for column in columns:
        column.sort(key=lambda block: (block[1], block[0]))

        for block in column:
            text = block[4].strip()
            if text:
                ordered_text.append(text)

    return "\n".join(ordered_text).strip()

def split_into_chunks(
    text: str,
    chunk_size: int = 800,
    overlap: int = 150,
) -> list[str]:
    """Split text into overlapping chunks."""
    if chunk_size <= 0 or overlap < 0 or overlap >= chunk_size:
        raise ValueError("Invalid chunk_size or overlap.")

    text = re.sub(r"\s+", " ", text).strip()

    if not text:
        return []

    chunks = []
    start = 0

    while start < len(text):
        end = min(start + chunk_size, len(text))

        if end < len(text):
            boundary = text.rfind(" ", start, end)
            if boundary > start:
                end = boundary

        chunk = text[start:end].strip()

        if chunk:
            chunks.append(chunk)

        if end >= len(text):
            break

        start = max(end - overlap, start + 1)

    return chunks


def validate_source_metadata(
    source_title: str,
    issuing_organization: str,
    publication_date: str,
    source_url: str,
    document_type: str,
) -> None:
    """Validate required source metadata and URL structure."""
    fields = {
        "source_title": source_title,
        "issuing_organization": issuing_organization,
        "publication_date": publication_date,
        "source_url": source_url,
        "document_type": document_type,
    }

    if not all(
        isinstance(value, str) and value.strip()
        for value in fields.values()
    ):
        raise ValueError("All source metadata fields are required.")

    parsed_url = urlparse(source_url.strip())

    if (
        parsed_url.scheme.lower() not in {"http", "https"}
        or not parsed_url.hostname
        or any(character.isspace() for character in source_url)
    ):
        raise ValueError("A valid HTTP or HTTPS source URL is required.")

    try:
        parsed_url.port
    except ValueError as exc:
        raise ValueError("Source URL contains an invalid port.") from exc


def ingest_pdf(
    pdf_path: str | Path,
    source_title: str,
    issuing_organization: str,
    publication_date: str,
    source_url: str,
    document_type: str,
) -> dict[str, int | str]:
    """Extract and store a PDF pending approval; return source details."""
    validate_source_metadata(
        source_title,
        issuing_organization,
        publication_date,
        source_url,
        document_type,
    )

    path = Path(pdf_path)

    if not path.exists():
        raise FileNotFoundError(f"PDF not found: {path}")

    if not path.is_file():
        raise ValueError("PDF path must point to a file.")

    if path.suffix.lower() != ".pdf":
        raise ValueError("Only PDF files are supported.")

    pages = extract_pdf_pages(path)

    ids = []
    documents = []
    metadatas = []

    file_hash = hashlib.sha256(path.read_bytes()).hexdigest()
    source_identity = (
        f"{file_hash}:{source_title.strip().casefold()}:"
        f"{issuing_organization.strip().casefold()}:"
        f"{publication_date.strip()}"
    )

    source_id = hashlib.sha256(
        source_identity.encode("utf-8")
    ).hexdigest()

    for page in pages:
        chunks = split_into_chunks(page["text"])

        for chunk_index, chunk in enumerate(chunks):
            normalized_chunk = re.sub(
                r"\s+", " ", chunk
            ).strip().casefold()

            chunk_hash = hashlib.sha256(
                normalized_chunk.encode("utf-8")
            ).hexdigest()[:20]

            chunk_id = (
                f"{source_id[:16]}-p{page['page_number']}-"
                f"c{chunk_index}-{chunk_hash}"
            )

            ids.append(chunk_id)
            documents.append(chunk)

            metadatas.append({
                "source_title": source_title.strip(),
                "issuing_organization": issuing_organization.strip(),
                "publication_date": publication_date.strip(),
                "page_number": page["page_number"],
                "source_url": source_url.strip(),
                "document_type": document_type.strip(),
                "approval_status": "pending_review",
                "file_name": path.name,
                "file_sha256": file_hash,
                "source_id": source_id,
                "chunk_index": chunk_index,
                "extraction_method": page["extraction_method"],
            })

    if documents:
        add_documents(ids, documents, metadatas)

    return {
        "source_id": source_id,
        "chunk_count": len(documents),
    }
