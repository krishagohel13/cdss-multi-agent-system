import os
import unittest
from unittest.mock import patch, Mock

from fastapi.testclient import TestClient

import main as api_main
import rag.api as rag_api


TEST_REVIEW_KEY = "synthetic-test-review-key"


class TestRAGAPI(unittest.TestCase):

    def setUp(self):
        self.env_patcher = patch.dict(
            os.environ,
            {"RAG_REVIEW_API_KEY": TEST_REVIEW_KEY},
        )
        self.env_patcher.start()

        self.client = TestClient(api_main.app)
        self.headers = {
            "X-RAG-Review-Key": TEST_REVIEW_KEY
        }

    def tearDown(self):
        self.env_patcher.stop()

    def test_rag_health(self):
        with patch.object(
            rag_api,
            "get_collection_count",
            return_value=5,
        ):
            response = self.client.get("/rag/health")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "healthy")
        self.assertEqual(response.json()["stored_chunks"], 5)
        self.assertEqual(
            response.json()["approval_filter"],
            "approved_only",
        )

    def test_rag_stats(self):
        with patch.object(
            rag_api,
            "get_collection_count",
            return_value=7,
        ):
            response = self.client.get("/rag/stats")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["stored_chunks"], 7)
        self.assertEqual(
            response.json()["collection"],
            "approved_medical_knowledge",
        )

    def test_search_returns_approved_source_metadata(self):
        fake_results = {
            "ids": [["chunk-001"]],
            "documents": [["Synthetic guideline evidence."]],
            "metadatas": [[
                {
                    "source_id": "a" * 64,
                    "source_title": "Synthetic Test Guideline",
                    "approval_status": "approved",
                }
            ]],
            "distances": [[0.25]],
        }

        with patch.object(
            rag_api,
            "search_documents",
            return_value=fake_results,
        ) as mock_search:
            response = self.client.post(
                "/rag/search",
                json={
                    "query": "synthetic test query",
                    "n_results": 3,
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["total_results"], 1)
        self.assertEqual(
            response.json()["retrieval_policy"],
            "approved_sources_only",
        )
        self.assertEqual(
            response.json()["results"][0]["approval_status"],
            "approved",
        )
        mock_search.assert_called_once()

    def test_source_listing_requires_reviewer_key(self):
        response = self.client.get("/rag/sources")

        self.assertEqual(response.status_code, 401)

    def test_source_listing_returns_unique_sources(self):
        fake_collection = Mock()
        fake_collection.get.return_value = {
            "metadatas": [
                {
                    "source_id": "a" * 64,
                    "source_title": "Synthetic Guideline",
                    "issuing_organization": "Synthetic Organization",
                    "publication_date": "UNVERIFIED",
                    "source_url": "https://example.org/test.pdf",
                    "document_type": "guideline",
                    "approval_status": "pending_review",
                },
                {
                    "source_id": "a" * 64,
                    "source_title": "Synthetic Guideline",
                    "issuing_organization": "Synthetic Organization",
                    "publication_date": "UNVERIFIED",
                    "source_url": "https://example.org/test.pdf",
                    "document_type": "guideline",
                    "approval_status": "pending_review",
                },
            ]
        }

        with patch.object(
            rag_api,
            "get_collection",
            return_value=fake_collection,
        ):
            response = self.client.get(
                "/rag/sources",
                headers=self.headers,
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["total_sources"], 1)
        self.assertEqual(
            response.json()["sources"][0]["chunk_count"],
            2,
        )
        self.assertEqual(
            response.json()["sources"][0]["approval_status"],
            "pending_review",
        )

    def test_upload_requires_reviewer_key(self):
        response = self.client.post(
            "/rag/sources/upload",
            files={
                "file": (
                    "synthetic.pdf",
                    b"%PDF-1.4 synthetic content",
                    "application/pdf",
                )
            },
            data={
                "source_title": "Synthetic Guideline",
                "issuing_organization": "Synthetic Organization",
                "publication_date": "UNVERIFIED",
                "source_url": "https://example.org/test.pdf",
                "document_type": "guideline",
            },
        )

        self.assertEqual(response.status_code, 401)

    def test_upload_creates_pending_review_source(self):
        fake_ingestion = {
            "source_id": "b" * 64,
            "chunk_count": 4,
        }

        with patch.object(
            rag_api,
            "ingest_pdf",
            return_value=fake_ingestion,
        ) as mock_ingest:
            response = self.client.post(
                "/rag/sources/upload",
                headers=self.headers,
                files={
                    "file": (
                        "synthetic.pdf",
                        b"%PDF-1.4 synthetic test document",
                        "application/pdf",
                    )
                },
                data={
                    "source_title": "Synthetic Guideline",
                    "issuing_organization": "Synthetic Organization",
                    "publication_date": "UNVERIFIED",
                    "source_url": "https://example.org/test.pdf",
                    "document_type": "guideline",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json()["status"],
            "pending_review",
        )
        self.assertEqual(response.json()["chunks_created"], 4)
        self.assertEqual(response.json()["source_id"], "b" * 64)
        mock_ingest.assert_called_once()

    def test_upload_rejects_non_pdf_content(self):
        with patch.object(rag_api, "ingest_pdf") as mock_ingest:
            response = self.client.post(
                "/rag/sources/upload",
                headers=self.headers,
                files={
                    "file": (
                        "synthetic.pdf",
                        b"This is not a PDF",
                        "application/pdf",
                    )
                },
                data={
                    "source_title": "Synthetic Guideline",
                    "issuing_organization": "Synthetic Organization",
                    "publication_date": "UNVERIFIED",
                    "source_url": "https://example.org/test.pdf",
                    "document_type": "guideline",
                },
            )

        self.assertEqual(response.status_code, 400)
        mock_ingest.assert_not_called()

    def test_approval_requires_reviewer_key(self):
        response = self.client.post(
            f"/rag/sources/{'a' * 64}/approval",
            json={"approval_status": "approved"},
        )

        self.assertEqual(response.status_code, 401)

    def test_approval_updates_source_with_audit_reviewer(self):
        with patch.object(
            rag_api,
            "update_source_approval",
            return_value=3,
        ) as mock_update:
            response = self.client.post(
                f"/rag/sources/{'a' * 64}/approval",
                headers=self.headers,
                json={"approval_status": "approved"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json()["approval_status"],
            "approved",
        )
        self.assertEqual(response.json()["updated_chunks"], 3)
        mock_update.assert_called_once_with(
            source_id="a" * 64,
            approval_status="approved",
            reviewer_id="RAG_SHARED_KEY_HOLDER",
        )

    def test_rejection_updates_source(self):
        with patch.object(
            rag_api,
            "update_source_approval",
            return_value=2,
        ) as mock_update:
            response = self.client.post(
                f"/rag/sources/{'c' * 64}/approval",
                headers=self.headers,
                json={"approval_status": "rejected"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json()["approval_status"],
            "rejected",
        )
        mock_update.assert_called_once_with(
            source_id="c" * 64,
            approval_status="rejected",
            reviewer_id="RAG_SHARED_KEY_HOLDER",
        )


if __name__ == "__main__":
    unittest.main()
