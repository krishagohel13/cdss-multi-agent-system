
from pathlib import Path

import pymupdf

from ocr_engine import OCREngine


class PDFProcessor:
    """
    Processes digital and scanned PDFs locally.

    Digital PDFs:
        Extract words with coordinates and reconstruct table rows.

    Scanned PDFs:
        Render pages and use the existing Tesseract OCR engine.
    """

    def __init__(self):
        self.ocr_engine = OCREngine()

    @staticmethod
    def reconstruct_layout_text(page, y_tolerance=2.5, column_gap=35.0):
        """
        Reconstruct text rows using word coordinates.

        Words on approximately the same horizontal line are grouped.
        Large horizontal gaps are represented by a column separator.

        This preserves table structure better than get_text("text").
        """

        words = page.get_text("words")

        if not words:
            return page.get_text("text").strip()

        # Sort words by vertical position, then horizontal position.
        words = sorted(words, key=lambda word: (word[1], word[0]))

        rows = []

        for word in words:
            x0, y0, x1, y1, text = word[:5]

            matching_row = None

            for row in rows:
                average_y = sum(item[1] for item in row) / len(row)

                if abs(y0 - average_y) <= y_tolerance:
                    matching_row = row
                    break

            if matching_row is None:
                rows.append([(x0, y0, x1, text)])
            else:
                matching_row.append((x0, y0, x1, text))

        reconstructed_lines = []

        for row in rows:
            row.sort(key=lambda item: item[0])

            parts = []
            previous_x1 = None

            for x0, y0, x1, word_text in row:

                if previous_x1 is not None:
                    gap = x0 - previous_x1

                    if gap >= column_gap:
                        parts.append(" | ")
                    else:
                        parts.append(" ")

                parts.append(word_text)
                previous_x1 = x1

            reconstructed_lines.append("".join(parts))

        return "\n".join(reconstructed_lines).strip()

    def process_pdf(self, pdf_path: str) -> dict:
        """
        Extract text from each PDF page.

        Digital pages use coordinate-based layout reconstruction.
        Scanned pages use Tesseract OCR.
        """

        path = Path(pdf_path)

        if not path.exists():
            return {
                "status": "error",
                "text": "",
                "pages": [],
                "message": "PDF file does not exist."
            }

        if path.suffix.lower() != ".pdf":
            return {
                "status": "error",
                "text": "",
                "pages": [],
                "message": "Unsupported file format. Please provide a PDF."
            }

        extracted_pages = []
        combined_text = []

        try:
            with pymupdf.open(path) as document:

                if document.needs_pass:
                    return {
                        "status": "error",
                        "text": "",
                        "pages": [],
                        "message": "Password-protected PDF is not supported."
                    }

                if len(document) == 0:
                    return {
                        "status": "error",
                        "text": "",
                        "pages": [],
                        "message": "PDF contains no pages."
                    }

                for page_number, page in enumerate(document, start=1):

                    # First, check whether embedded digital text exists.
                    page_text = page.get_text("text").strip()

                    if len(page_text) >= 20:

                        # Reconstruct table layout using word coordinates.
                        layout_text = self.reconstruct_layout_text(page)

                        if layout_text:
                            page_text = layout_text

                        method = "direct_text_extraction"
                        layout_method = "coordinate_reconstruction"
                        confidence = None

                    else:
                        # Render scanned page as an image.
                        pixmap = page.get_pixmap(
                            matrix=pymupdf.Matrix(2, 2),
                            alpha=False
                        )

                        image = pixmap.pil_image()

                        # Use the existing local OCR engine.
                        processed = self.ocr_engine.preprocess_image(
                            image.convert("RGB")
                        )

                        page_text = self.ocr_engine.extract_text_from_image(
                            processed
                        )

                        method = "tesseract_ocr"
                        layout_method = "ocr_text"
                        confidence = None

                    page_result = {
                        "page_number": page_number,
                        "extraction_method": method,
                        "layout_method": layout_method,
                        "text": page_text,
                        "confidence": confidence
                    }

                    extracted_pages.append(page_result)

                    combined_text.append(
                        f"--- PAGE {page_number} ---\n{page_text}"
                    )

            if not any(
                page["text"].strip()
                for page in extracted_pages
            ):
                return {
                    "status": "empty",
                    "text": "",
                    "pages": extracted_pages,
                    "message": "No readable text found in the PDF."
                }

            return {
                "status": "success",
                "text": "\n\n".join(combined_text),
                "pages": extracted_pages,
                "message": (
                    "PDF text extraction completed. "
                    "Clinical verification required."
                )
            }

        except Exception as error:
            return {
                "status": "error",
                "text": "",
                "pages": extracted_pages,
                "message": f"PDF processing failed: {error}"
            }
