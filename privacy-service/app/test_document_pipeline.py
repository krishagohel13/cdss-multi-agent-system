
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch

from document_pipeline import DocumentPipeline


APP_DIR = Path(__file__).resolve().parent


class TestDocumentPipeline(unittest.TestCase):

    def setUp(self):
        self.pipeline = DocumentPipeline()

    # --------------------------------------------------
    # 1. PLAIN TEXT PROCESSING
    # --------------------------------------------------

    def test_successful_processing(self):
        text = """
        Patient Name: John Smith
        Age: 56 years
        Sex: Male
        DOB: 15/08/1970
        Clinical History: Persistent cough for 3 weeks.
        Blood Pressure: 120/80 mmHg
        Clinical Finding: 12 mm lung nodule detected.
        """

        result = self.pipeline.process_document(
            text,
            reference_date="2026-12-22"
        )

        self.assertEqual(
            result["status"],
            "CANDIDATE_REDACTED"
        )

        self.assertIsNotNone(result["clinical_data"])
        self.assertFalse(result["external_llm_allowed"])
        self.assertTrue(result["human_review_required"])

        clinical_data = result["clinical_data"]

        self.assertEqual(
            clinical_data["demographics"]["age"],
            56
        )

        self.assertEqual(
            clinical_data["demographics"]["sex"],
            "Male"
        )

        self.assertTrue(
            any(
                "lung nodule" in finding.lower()
                for finding in clinical_data["clinical_findings"]
            )
        )

    def test_empty_document(self):
        result = self.pipeline.process_document("")

        self.assertEqual(result["status"], "BLOCKED")
        self.assertIsNone(result["clinical_data"])
        self.assertFalse(result["external_llm_allowed"])

    def test_invalid_input(self):
        result = self.pipeline.process_document(None)

        self.assertEqual(result["status"], "BLOCKED")
        self.assertIsNone(result["clinical_data"])

    def test_external_llm_disabled(self):
        text = """
        Clinical History: Mild cough.
        Clinical Finding: No significant abnormality.
        """

        result = self.pipeline.process_document(text)

        self.assertFalse(result["external_llm_allowed"])

    def test_dob_not_exposed(self):
        text = """
        Patient Name: John Smith
        DOB: 15/08/1970
        Clinical History: Persistent cough.
        Clinical Finding: Mild inflammation.
        """

        result = self.pipeline.process_document(
            text,
            reference_date="2026-12-22"
        )

        self.assertEqual(
            result["status"],
            "CANDIDATE_REDACTED"
        )

        clinical_data_text = str(result["clinical_data"])

        self.assertNotIn("15/08/1970", clinical_data_text)
        self.assertNotIn("John Smith", clinical_data_text)

    # --------------------------------------------------
    # 2. DIGITAL PDF PROCESSING
    # --------------------------------------------------

    def test_digital_pdf_processing(self):
        pdf_path = APP_DIR / "synthetic_digital_report.pdf"

        self.assertTrue(
            pdf_path.exists(),
            "Synthetic digital PDF test file is missing."
        )

        result = self.pipeline.process_pdf(
            str(pdf_path),
            reference_date="2026-12-22"
        )

        self.assertEqual(
            result["status"],
            "CANDIDATE_REDACTED"
        )

        self.assertEqual(
            result["source_type"],
            "pdf"
        )

        self.assertEqual(
            result["extraction_method"],
            "direct_text_extraction"
        )

        self.assertGreaterEqual(
            result["pages_processed"],
            1
        )

        self.assertFalse(result["external_llm_allowed"])
        self.assertTrue(result["human_review_required"])

    # --------------------------------------------------
    # 3. SCANNED PDF PROCESSING
    # --------------------------------------------------

    def test_scanned_pdf_processing(self):
        pdf_path = APP_DIR / "synthetic_scanned_report.pdf"

        self.assertTrue(
            pdf_path.exists(),
            "Synthetic scanned PDF test file is missing."
        )

        result = self.pipeline.process_pdf(
            str(pdf_path),
            reference_date="2026-12-22"
        )

        self.assertEqual(
            result["status"],
            "CANDIDATE_REDACTED"
        )

        self.assertEqual(
            result["source_type"],
            "pdf"
        )

        self.assertEqual(
            result["extraction_method"],
            "tesseract_ocr"
        )

        self.assertGreaterEqual(
            result["pages_processed"],
            1
        )

        self.assertFalse(result["external_llm_allowed"])
        self.assertTrue(result["human_review_required"])

    # --------------------------------------------------
    # 4. MIXED PDF EXTRACTION
    # --------------------------------------------------

    def test_mixed_pdf_extraction_methods(self):
        mock_pdf_result = {
            "status": "success",
            "text": """
            Clinical History: Persistent cough.
            Clinical Finding: 12 mm lung nodule.
            """,
            "pages": [
                {
                    "page_number": 1,
                    "extraction_method": "direct_text_extraction",
                    "text": "Digital page text"
                },
                {
                    "page_number": 2,
                    "extraction_method": "tesseract_ocr",
                    "text": "Scanned page text"
                }
            ]
        }

        with patch.object(
            self.pipeline.pdf_processor,
            "process_pdf",
            return_value=mock_pdf_result
        ):
            result = self.pipeline.process_pdf(
                "mock_mixed.pdf",
                reference_date="2026-12-22"
            )

        self.assertEqual(
            result["status"],
            "CANDIDATE_REDACTED"
        )

        self.assertEqual(
            result["extraction_method"],
            "mixed"
        )

        self.assertEqual(
            result["pages_processed"],
            2
        )

        self.assertEqual(
            len(result["page_extraction_methods"]),
            2
        )

    # --------------------------------------------------
    # 5. IMAGE PROCESSING
    # --------------------------------------------------

    def test_image_processing(self):
        image_path = APP_DIR / "synthetic_report.png"

        self.assertTrue(
            image_path.exists(),
            "Synthetic image test file is missing."
        )

        result = self.pipeline.process_image(
            str(image_path),
            reference_date="2026-12-22"
        )

        self.assertEqual(
            result["source_type"],
            "image"
        )

        self.assertIn(
            result["status"],
            ["CANDIDATE_REDACTED", "BLOCKED"]
        )

        self.assertFalse(result["external_llm_allowed"])
        self.assertTrue(result["human_review_required"])

        if result["status"] == "CANDIDATE_REDACTED":
            self.assertIsNotNone(result["clinical_data"])

    # --------------------------------------------------
    # 6. INVALID PDF HANDLING
    # --------------------------------------------------

    def test_missing_pdf(self):
        result = self.pipeline.process_pdf(
            str(APP_DIR / "file_that_does_not_exist.pdf")
        )

        self.assertEqual(result["status"], "BLOCKED")
        self.assertFalse(result["external_llm_allowed"])

    def test_unsupported_file_format(self):
        with tempfile.TemporaryDirectory() as temp_dir:

            file_path = Path(temp_dir) / "report.txt"
            file_path.write_text(
                "This is not a PDF.",
                encoding="utf-8"
            )

            result = self.pipeline.process_pdf(
                str(file_path)
            )

        self.assertEqual(result["status"], "BLOCKED")
        self.assertFalse(result["external_llm_allowed"])

    def test_corrupted_pdf(self):
        with tempfile.TemporaryDirectory() as temp_dir:

            file_path = Path(temp_dir) / "corrupted.pdf"

            file_path.write_bytes(
                b"This is not a valid PDF document."
            )

            result = self.pipeline.process_pdf(
                str(file_path)
            )

        self.assertEqual(result["status"], "BLOCKED")
        self.assertFalse(result["external_llm_allowed"])

    # --------------------------------------------------
    # 7. PRIVACY BLOCKING
    # --------------------------------------------------

    def test_privacy_block_stops_pipeline(self):

        with patch.object(
            self.pipeline.privacy_engine,
            "process_document",
            return_value={
                "status": "BLOCKED",
                "reason": "Privacy verification failed"
            }
        ):

            result = self.pipeline.process_document(
                "Clinical History: Test document."
            )

        self.assertEqual(
            result["status"],
            "BLOCKED"
        )

        self.assertIsNone(result["clinical_data"])
        self.assertFalse(result["external_llm_allowed"])
        self.assertTrue(result["human_review_required"])

    # --------------------------------------------------
    # 8. SECURITY CHECKS
    # --------------------------------------------------

    def test_external_ai_disabled_for_pdf(self):
        pdf_path = APP_DIR / "synthetic_digital_report.pdf"

        result = self.pipeline.process_pdf(
            str(pdf_path),
            reference_date="2026-12-22"
        )

        self.assertFalse(result["external_llm_allowed"])

    def test_human_review_required_for_pdf(self):
        pdf_path = APP_DIR / "synthetic_digital_report.pdf"

        result = self.pipeline.process_pdf(
            str(pdf_path),
            reference_date="2026-12-22"
        )

        self.assertTrue(result["human_review_required"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
