import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

RAG_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(RAG_DIR.parent.parent))

from rag import pdf_ingestion


class TestPDFIngestion(unittest.TestCase):

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.pdf_path = Path(self.temp_dir.name) / "synthetic_test.pdf"
        self.pdf_path.write_bytes(b"%PDF-synthetic-test-content")

        self.pages = [
            {
                "page_number": 1,
                "text": "Synthetic clinical reference about blood pressure. " * 30,
                "extraction_method": "direct_text_extraction",
                "ocr_confidence": None,
            }
        ]

        self.valid_metadata = [
            "Synthetic Hypertension Reference",
            "Synthetic Test Organization",
            "2026-01-01",
            "https://example.invalid/synthetic.pdf",
            "synthetic_test",
        ]

    def tearDown(self):
        self.temp_dir.cleanup()

    @patch.object(pdf_ingestion, "add_documents")
    @patch.object(pdf_ingestion, "extract_pdf_pages")
    def test_ingestion_stores_pending_chunks(
        self, mock_extract, mock_add
    ):
        mock_extract.return_value = self.pages

        result = pdf_ingestion.ingest_pdf(
            self.pdf_path, *self.valid_metadata
        )

        self.assertGreater(result["chunk_count"], 0)
        self.assertEqual(len(result["source_id"]), 64)
        mock_add.assert_called_once()

        args = mock_add.call_args.args
        stored_documents = args[1]
        stored_metadata = args[2]

        self.assertGreater(len(stored_documents), 0)

        for metadata in stored_metadata:
            self.assertEqual(metadata["approval_status"], "pending_review")
            self.assertEqual(
                metadata["source_title"],
                "Synthetic Hypertension Reference",
            )
            self.assertEqual(metadata["page_number"], 1)
            self.assertEqual(
                metadata["extraction_method"],
                "direct_text_extraction",
            )

    @patch.object(pdf_ingestion, "extract_pdf_pages")
    def test_blank_metadata_is_rejected(self, mock_extract):
        for index, field in enumerate(self.valid_metadata):
            for invalid_value in ["", "   "]:
                with self.subTest(index=index, value=repr(invalid_value)):
                    metadata = self.valid_metadata.copy()
                    metadata[index] = invalid_value

                    with self.assertRaises(ValueError):
                        pdf_ingestion.ingest_pdf(
                            self.pdf_path, *metadata
                        )

        mock_extract.assert_not_called()

    @patch.object(pdf_ingestion, "add_documents")
    @patch.object(pdf_ingestion, "extract_pdf_pages")
    def test_unverified_publication_date_remains_pending(
        self, mock_extract, mock_add
    ):
        mock_extract.return_value = self.pages
        metadata = self.valid_metadata.copy()
        metadata[2] = "UNVERIFIED"

        pdf_ingestion.ingest_pdf(self.pdf_path, *metadata)

        stored_metadata = mock_add.call_args.args[2]
        self.assertTrue(stored_metadata)

        for item in stored_metadata:
            self.assertEqual(item["publication_date"], "UNVERIFIED")
            self.assertEqual(item["approval_status"], "pending_review")

    @patch.object(pdf_ingestion, "extract_pdf_pages")
    def test_invalid_source_urls_are_rejected(self, mock_extract):
        invalid_urls = [
            "not-a-url",
            "ftp://example.com/file.pdf",
            "https:///missing-host.pdf",
            "javascript:alert(1)",
        ]

        for invalid_url in invalid_urls:
            with self.subTest(url=invalid_url):
                metadata = self.valid_metadata.copy()
                metadata[3] = invalid_url

                with self.assertRaises(ValueError):
                    pdf_ingestion.ingest_pdf(
                        self.pdf_path, *metadata
                    )

        mock_extract.assert_not_called()

    @patch.object(pdf_ingestion, "extract_pdf_pages")
    def test_missing_pdf_is_rejected_before_extraction(self, mock_extract):
        missing_path = self.pdf_path.parent / "missing.pdf"

        with self.assertRaises(FileNotFoundError):
            pdf_ingestion.ingest_pdf(
                missing_path, *self.valid_metadata
            )

        mock_extract.assert_not_called()

    @patch.object(pdf_ingestion, "extract_pdf_pages")
    def test_non_pdf_file_is_rejected_before_extraction(self, mock_extract):
        text_path = self.pdf_path.parent / "synthetic.txt"
        text_path.write_text("Synthetic test file", encoding="utf-8")

        with self.assertRaises(ValueError):
            pdf_ingestion.ingest_pdf(
                text_path, *self.valid_metadata
            )

        mock_extract.assert_not_called()

    def test_chunking_returns_empty_for_empty_text(self):
        self.assertEqual(
            pdf_ingestion.split_into_chunks("   "),
            [],
        )

    def test_invalid_chunk_settings_are_rejected(self):
        with self.assertRaises(ValueError):
            pdf_ingestion.split_into_chunks(
                "Synthetic text", chunk_size=100, overlap=100
            )


    def test_layout_aware_extraction_preserves_portrait_order(self):
        class FakePage:
            rect = type("Rect", (), {"width": 600, "height": 800})()

            def get_text(self, mode):
                self.requested_mode = mode
                return "Portrait original order"

        page = FakePage()

        result = pdf_ingestion.extract_layout_aware_page_text(page)

        self.assertEqual(result, "Portrait original order")
        self.assertEqual(page.requested_mode, "text")

    def test_layout_aware_extraction_separates_landscape_blocks(self):
        class FakePage:
            rect = type("Rect", (), {"width": 1600, "height": 600})()

            def get_text(self, mode):
                if mode == "blocks":
                    return [
                        (20, 20, 180, 60, "Left column heading", 0, 0),
                        (20, 80, 180, 120, "Left column detail", 1, 0),
                        (500, 20, 700, 60, "Right column heading", 2, 0),
                        (500, 80, 700, 120, "Right column detail", 3, 0),
                    ]
                return "Fallback text"

        result = pdf_ingestion.extract_layout_aware_page_text(FakePage())

        self.assertEqual(
            result,
            "Left column heading\nLeft column detail\n"
            "Right column heading\nRight column detail",
        )
        self.assertIn("\n", result)


if __name__ == "__main__":
    unittest.main(verbosity=2)
