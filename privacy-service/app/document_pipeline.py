
from datetime import date
from typing import Any

from privacy_engine import CDSSPrivacyEngine
from clinical_extractor import ClinicalDataExtractor
from pdf_processor import PDFProcessor
from ocr_engine import OCREngine


class DocumentPipeline:
    """
    Coordinates document extraction, privacy processing, and
    structured clinical data extraction.

    Supported inputs:
    - Plain text
    - Images (PNG, JPG, JPEG) using OCR
    - PDFs (digital text extraction or OCR for scanned pages)

    Security order:
    1. Extract text locally.
    2. Run privacy detection and redaction.
    3. Stop if privacy processing is blocked.
    4. Extract structured clinical information from sanitized text.
    5. Require human review.

    This prototype never authorizes external LLM processing.
    """

    def __init__(self):
        self.privacy_engine = CDSSPrivacyEngine()
        self.clinical_extractor = ClinicalDataExtractor()
        self.pdf_processor = PDFProcessor()
        self.ocr_engine = OCREngine()

    def _blocked_result(
        self,
        reason: str,
        error: Exception | None = None
    ) -> dict[str, Any]:

        result = {
            "status": "BLOCKED",
            "reason": reason,
            "clinical_data": None,
            "external_llm_allowed": False,
            "human_review_required": True,
        }

        if error is not None:
            result["error_type"] = type(error).__name__

        return result

    def process_document(
        self,
        text: str,
        reference_date: str | None = None
    ) -> dict[str, Any]:
        """Process already-extracted document text."""

        # Use today's local date when no reference date is supplied.
        if reference_date is None:
            reference_date = date.today().isoformat()

        # Step 1: Validate input.
        if not isinstance(text, str) or not text.strip():
            return self._blocked_result(
                "Empty or invalid document input"
            )

        # Step 2: Run privacy processing before clinical extraction.
        privacy_result = self.privacy_engine.process_document(
            text,
            reference_date=reference_date
        )

        # Step 3: Stop if privacy processing is unsuccessful.
        if privacy_result.get("status") != "CANDIDATE_REDACTED":
            return {
                "status": "BLOCKED",
                "reason": privacy_result.get(
                    "reason",
                    "Privacy processing was not successful"
                ),
                "privacy_result": privacy_result,
                "clinical_data": None,
                "external_llm_allowed": False,
                "human_review_required": True,
            }

        sanitized_text = privacy_result.get("sanitized_text")

        if (
            not isinstance(sanitized_text, str)
            or not sanitized_text.strip()
        ):
            return self._blocked_result(
                "Sanitized document text is empty"
            )

        # Step 4: Extract structured information only from sanitized text.
        try:
            clinical_data = self.clinical_extractor.extract(
                sanitized_text
            )

            # Step 5: Use DOB-derived age only when explicit age
            # extraction did not produce a usable age.
            if clinical_data["demographics"]["age"] is None:

                derived_age = privacy_result.get("age")
                normalized_age = None

                # Accept an integer, but never treat bool as an integer.
                if (
                    isinstance(derived_age, int)
                    and not isinstance(derived_age, bool)
                ):
                    normalized_age = derived_age

                # Accept numeric strings such as "56".
                elif (
                    isinstance(derived_age, str)
                    and derived_age.strip().isdigit()
                ):
                    normalized_age = int(derived_age.strip())

                # Apply age only within a valid range.
                if (
                    normalized_age is not None
                    and 0 <= normalized_age <= 120
                ):
                    clinical_data["demographics"]["age"] = normalized_age

                    if "age" in clinical_data["missing_fields"]:
                        clinical_data["missing_fields"].remove("age")

            # Step 6: Return the result with non-sensitive diagnostics.
            return {
                "status": "CANDIDATE_REDACTED",
                "privacy_status": privacy_result["status"],
                "clinical_data": clinical_data,

                # Temporary diagnostics: do not expose the actual age.
                "privacy_age_available": (
                    privacy_result.get("age") is not None
                ),
                "privacy_age_type": type(
                    privacy_result.get("age")
                ).__name__,

                "external_llm_allowed": False,
                "human_review_required": True,
            }

        except Exception as error:
            return self._blocked_result(
                "Clinical data extraction failed",
                error
            )

    def process_image(
        self,
        image_path: str,
        reference_date: str | None = None
    ) -> dict[str, Any]:
        """Extract text from an image, then run the privacy-first pipeline."""

        try:
            ocr_result = self.ocr_engine.extract_text(image_path)

            if ocr_result.get("status") != "success":
                return self._blocked_result(
                    ocr_result.get(
                        "message",
                        "Image text extraction failed"
                    )
                )

            extracted_text = ocr_result.get("text", "")

            if (
                not isinstance(extracted_text, str)
                or not extracted_text.strip()
            ):
                return self._blocked_result(
                    "No text detected in image"
                )

            result = self.process_document(
                extracted_text,
                reference_date=reference_date
            )

            result["source_type"] = "image"
            result["ocr_confidence"] = ocr_result.get(
                "average_confidence"
            )

            return result

        except Exception as error:
            return self._blocked_result(
                "Image processing failed",
                error
            )

    def process_pdf(
        self,
        pdf_path: str,
        reference_date: str | None = None
    ) -> dict[str, Any]:
        """
        Extract text from a digital or scanned PDF, then run
        the same privacy-first pipeline.

        Extraction methods:
        - direct_text_extraction
        - tesseract_ocr
        - mixed
        """

        try:
            # Step 1: Extract text from PDF.
            pdf_result = self.pdf_processor.process_pdf(pdf_path)

            if pdf_result.get("status") != "success":
                return self._blocked_result(
                    pdf_result.get(
                        "message",
                        "PDF text extraction failed"
                    )
                )

            extracted_text = pdf_result.get("text", "")

            if (
                not isinstance(extracted_text, str)
                or not extracted_text.strip()
            ):
                return self._blocked_result(
                    "No readable text detected in PDF"
                )

            # Step 2: Read page-level extraction metadata.
            pages = pdf_result.get("pages", [])

            if not isinstance(pages, list):
                pages = []

            methods = {
                page.get("extraction_method")
                for page in pages
                if isinstance(page, dict)
                and page.get("extraction_method")
            }

            # Step 3: Determine overall extraction method.
            if not methods:
                extraction_method = "unknown"

            elif len(methods) == 1:
                extraction_method = next(iter(methods))

            else:
                extraction_method = "mixed"

            # Step 4: Run privacy processing before clinical extraction.
            result = self.process_document(
                extracted_text,
                reference_date=reference_date
            )

            # Step 5: Attach PDF processing metadata.
            result["source_type"] = "pdf"
            result["extraction_method"] = extraction_method
            result["pages_processed"] = len(pages)

            result["page_extraction_methods"] = [
                {
                    "page_number": page.get("page_number"),
                    "method": page.get("extraction_method")
                }
                for page in pages
                if isinstance(page, dict)
            ]

            return result

        except Exception as error:
            return self._blocked_result(
                "PDF processing failed",
                error
            )
