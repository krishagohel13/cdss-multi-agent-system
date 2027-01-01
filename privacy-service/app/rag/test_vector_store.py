import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import chromadb

RAG_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(RAG_DIR))

import vector_store


class TestRAGVectorStore(unittest.TestCase):

    def setUp(self):
        self.client = chromadb.EphemeralClient()
        self.collection = self.client.create_collection(
            name="rag_test_" + self._testMethodName
        )
        self.patcher = patch.object(
            vector_store,
            "get_collection",
            return_value=self.collection,
        )
        self.patcher.start()
        self.addCleanup(self.patcher.stop)

        self.source_id = "c" * 64

    def metadata(self, source_id=None):
        return {
            "source_title": "Synthetic Medical Reference",
            "issuing_organization": "Synthetic Test Organization",
            "publication_date": "2026-01-01",
            "page_number": 1,
            "source_url": "https://example.invalid/synthetic",
            "document_type": "synthetic_test",
            "source_id": source_id or self.source_id,
        }

    def add_test_source(self):
        vector_store.add_documents(
            ids=["chunk-1", "chunk-2"],
            documents=[
                "Synthetic blood pressure reference.",
                "Synthetic clinical measurement reference.",
            ],
            metadatas=[
                self.metadata(),
                self.metadata(),
            ],
        )

    def test_new_documents_start_pending(self):
        self.add_test_source()
        records = self.collection.get(include=["metadatas"])

        self.assertEqual(len(records["ids"]), 2)
        self.assertTrue(
            all(
                item["approval_status"] == "pending_review"
                for item in records["metadatas"]
            )
        )

    def test_missing_source_metadata_rejected(self):
        metadata = self.metadata()
        del metadata["source_title"]

        with self.assertRaises(ValueError):
            vector_store.add_documents(
                ["chunk-1"],
                ["Synthetic document."],
                [metadata],
            )

    def test_approved_chunks_have_audit_metadata(self):
        self.add_test_source()

        count = vector_store.update_source_approval(
            self.source_id, "approved", "SYNTHETIC_REVIEWER"
        )

        records = self.collection.get(include=["metadatas"])

        self.assertEqual(count, 2)
        for item in records["metadatas"]:
            self.assertEqual(item["approval_status"], "approved")
            self.assertEqual(item["approved_by"], "SYNTHETIC_REVIEWER")
            self.assertTrue(item["approved_at"])
            self.assertEqual(item["reviewed_by"], "SYNTHETIC_REVIEWER")
            self.assertTrue(item["reviewed_at"])

    def test_rejected_chunks_clear_approval_metadata(self):
        self.add_test_source()

        vector_store.update_source_approval(
            self.source_id, "approved", "SYNTHETIC_REVIEWER"
        )
        vector_store.update_source_approval(
            self.source_id, "rejected", "SYNTHETIC_REVIEWER"
        )

        records = self.collection.get(include=["metadatas"])

        for item in records["metadatas"]:
            self.assertEqual(item["approval_status"], "rejected")
            self.assertEqual(item["approved_by"], "")
            self.assertEqual(item["approved_at"], "")

    def test_only_approved_documents_are_retrieved(self):
        self.add_test_source()

        self.collection.update(
            ids=["chunk-1"],
            metadatas=[{"approval_status": "approved"}],
        )

        results = vector_store.search_documents(
            "synthetic blood pressure reference"
        )

        self.assertTrue(results["ids"])
        self.assertEqual(results["ids"][0], ["chunk-1"])

    def test_approved_source_is_isolated_from_rejected_source(self):
        approved_id = "a" * 64
        rejected_id = "b" * 64

        vector_store.add_documents(
            ids=["approved-chunk", "rejected-chunk"],
            documents=[
                "Synthetic approved source: blood pressure reference.",
                "Synthetic rejected source: unrelated clinical reference.",
            ],
            metadatas=[
                self.metadata(approved_id),
                self.metadata(rejected_id),
            ],
        )

        vector_store.update_source_approval(
            approved_id, "approved", "SYNTHETIC_REVIEWER"
        )
        vector_store.update_source_approval(
            rejected_id, "rejected", "SYNTHETIC_REVIEWER"
        )

        results = vector_store.search_documents(
            "synthetic clinical reference",
            n_results=5,
        )

        retrieved_ids = results["ids"][0] if results["ids"] else []

        self.assertIn("approved-chunk", retrieved_ids)
        self.assertNotIn("rejected-chunk", retrieved_ids)

        records = self.collection.get(include=["metadatas"])
        statuses = {
            record_id: metadata["approval_status"]
            for record_id, metadata in zip(
                records["ids"], records["metadatas"]
            )
        }

        self.assertEqual(statuses["approved-chunk"], "approved")
        self.assertEqual(statuses["rejected-chunk"], "rejected")

    def test_complete_source_review_lifecycle(self):
        self.add_test_source()

        # 1. Newly ingested chunks must remain pending.
        pending = self.collection.get(include=["metadatas"])

        self.assertTrue(
            all(
                item["approval_status"] == "pending_review"
                for item in pending["metadatas"]
            )
        )

        # 2. Pending sources must not appear in search.
        pending_results = vector_store.search_documents(
            "synthetic blood pressure reference"
        )

        self.assertEqual(pending_results["ids"], [[]])

        # 3. Explicit reviewer approval makes the source searchable.
        vector_store.update_source_approval(
            self.source_id,
            "approved",
            "SYNTHETIC_REVIEWER",
        )

        approved_results = vector_store.search_documents(
            "synthetic blood pressure reference"
        )

        self.assertIn("chunk-1", approved_results["ids"][0])

        # 4. Rejection must remove the source from search again.
        vector_store.update_source_approval(
            self.source_id,
            "rejected",
            "SYNTHETIC_REVIEWER",
        )

        rejected_results = vector_store.search_documents(
            "synthetic blood pressure reference"
        )

        self.assertEqual(rejected_results["ids"], [[]])

        # 5. Verify rejection and cleared approval audit fields.
        records = self.collection.get(include=["metadatas"])

        for metadata in records["metadatas"]:
            self.assertEqual(metadata["approval_status"], "rejected")
            self.assertEqual(metadata["approved_by"], "")
            self.assertEqual(metadata["approved_at"], "")
            self.assertEqual(
                metadata["reviewed_by"],
                "SYNTHETIC_REVIEWER",
            )
            self.assertTrue(metadata["reviewed_at"])
    def test_invalid_approval_requests_rejected(self):
        invalid_cases = [
            ("invalid", "approved", "REVIEWER"),
            ("d" * 64, "pending_review", "REVIEWER"),
            ("d" * 64, "approved", ""),
            ("d" * 64, "approved", "   "),
        ]

        for source_id, status, reviewer in invalid_cases:
            with self.subTest(status=status, reviewer=reviewer):
                with self.assertRaises(ValueError):
                    vector_store.update_source_approval(
                        source_id, status, reviewer
                    )

    def test_missing_source_rejected(self):
        with self.assertRaisesRegex(
            ValueError, "No documents found"
        ):
            vector_store.update_source_approval(
                "e" * 64, "approved", "SYNTHETIC_REVIEWER"
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
