import unittest
from unittest.mock import patch

from . import evidence_retriever


class TestEvidenceRetriever(unittest.TestCase):

    def test_query_excludes_demographics_and_identifiers(self):
        clinical_data = {
            "patient_name": "Synthetic Patient",
            "patient_id": "PATIENT-123",
            "age": 56,
            "date_of_birth": "1970-08-15",
            "clinical_history": "Private patient history",
            "clinical_findings": ["Lung nodule detected"],
            "symptoms": ["Persistent cough"],
            "investigations": ["Chest CT performed"],
            "clinical_sections": {
                "radiology": "12 mm pulmonary nodule",
                "pathology": "Biopsy pending",
                "ecog": "ECOG 1",
                "administrative": "Private hospital record"
            }
        }

        query = evidence_retriever.build_clinical_query(clinical_data)

        self.assertIn("Lung nodule detected", query)
        self.assertIn("Persistent cough", query)
        self.assertIn("Chest CT performed", query)
        self.assertIn("12 mm pulmonary nodule", query)
        self.assertIn("Biopsy pending", query)
        self.assertIn("ECOG 1", query)

        for private_value in (
            "Synthetic Patient",
            "PATIENT-123",
            "1970-08-15",
            "Private patient history",
            "Private hospital record"
        ):
            self.assertNotIn(private_value, query)

    def test_empty_clinical_data_does_not_search(self):
        with patch.object(
            evidence_retriever,
            "search_documents"
        ) as mocked_search:
            result = evidence_retriever.retrieve_reference_evidence({
                "patient_id": "PRIVATE-123",
                "age": 56
            })

        self.assertEqual(result, [])
        mocked_search.assert_not_called()

    def test_only_approved_evidence_is_returned(self):
        fake_results = {
            "ids": [["approved-1", "rejected-1", "pending-1"]],
            "metadatas": [[
                {
                    "approval_status": "approved",
                    "source_id": "a" * 64,
                    "source_title": "Synthetic Approved Guideline",
                    "issuing_organization": "Synthetic Medical Organization",
                    "publication_date": "2026-01-01",
                    "page_number": 2,
                    "source_url": "https://example.org/synthetic-guideline",
                    "document_type": "guideline"
                },
                {
                    "approval_status": "rejected",
                    "source_id": "b" * 64
                },
                {
                    "approval_status": "pending_review",
                    "source_id": "c" * 64
                }
            ]],
            "documents": [[
                "Approved synthetic reference passage.",
                "Rejected synthetic passage.",
                "Pending synthetic passage."
            ]],
            "distances": [[0.2, 0.3, 0.4]]
        }

        with patch.object(
            evidence_retriever,
            "search_documents",
            return_value=fake_results
        ):
            result = evidence_retriever.retrieve_reference_evidence({
                "clinical_findings": ["Synthetic lung nodule"]
            })

        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["record_id"], "approved-1")
        self.assertEqual(result[0]["approval_status"], "approved")
        self.assertEqual(
            result[0]["reference_text"],
            "Approved synthetic reference passage."
        )

    def test_retrieval_is_limited_to_three_results(self):
        with patch.object(
            evidence_retriever,
            "search_documents",
            return_value={
                "ids": [[]],
                "metadatas": [[]],
                "documents": [[]],
                "distances": [[]]
            }
        ) as mocked_search:
            evidence_retriever.retrieve_reference_evidence(
                {"clinical_findings": ["Synthetic finding"]},
                n_results=100
            )

        self.assertEqual(
            mocked_search.call_args.kwargs["n_results"],
            3
        )

    def test_invalid_result_limit_is_rejected(self):
        for invalid_value in (True, "3", 2.5):
            with self.subTest(value=invalid_value):
                with self.assertRaises(ValueError):
                    evidence_retriever.retrieve_reference_evidence(
                        {"clinical_findings": ["Synthetic finding"]},
                        n_results=invalid_value
                    )

    def test_missing_metadata_is_handled_safely(self):
        fake_results = {
            "ids": [["record-1"]],
            "metadatas": [[]],
            "documents": [["Synthetic reference text"]],
            "distances": [[0.2]]
        }

        with patch.object(
            evidence_retriever,
            "search_documents",
            return_value=fake_results
        ):
            result = evidence_retriever.retrieve_reference_evidence({
                "clinical_findings": ["Synthetic finding"]
            })

        self.assertEqual(result, [])

    def test_none_metadata_is_handled_safely(self):
        fake_results = {
            "ids": [["record-1"]],
            "metadatas": [[None]],
            "documents": [["Synthetic reference text"]],
            "distances": [[0.2]]
        }

        with patch.object(
            evidence_retriever,
            "search_documents",
            return_value=fake_results
        ):
            result = evidence_retriever.retrieve_reference_evidence({
                "clinical_findings": ["Synthetic finding"]
            })

        self.assertEqual(result, [])

    def test_valid_provenance_is_accepted(self):
        metadata = {
            "source_id": "a" * 64,
            "source_title": "Synthetic Guideline",
            "issuing_organization": "Synthetic Organization",
            "publication_date": "2026-01-01",
            "page_number": 1,
            "source_url": "https://example.org/guideline",
            "document_type": "guideline",
            "approval_status": "approved",
        }

        self.assertTrue(
            evidence_retriever.has_valid_provenance(metadata)
        )

    def test_approved_synthetic_test_source_is_rejected(self):
        metadata = {
            "source_id": "b" * 64,
            "source_title": "Synthetic Test Source",
            "issuing_organization": "Synthetic Test Organization",
            "publication_date": "2026-01-01",
            "page_number": 1,
            "source_url": "https://example.org/synthetic-test",
            "document_type": "synthetic_test",
            "approval_status": "approved",
        }

        self.assertFalse(
            evidence_retriever.has_valid_provenance(metadata)
        )

    def test_invalid_provenance_is_rejected(self):
        valid_metadata = {
            "source_id": "a" * 64,
            "source_title": "Synthetic Guideline",
            "issuing_organization": "Synthetic Organization",
            "publication_date": "2026-01-01",
            "page_number": 1,
            "source_url": "https://example.org/guideline",
            "document_type": "guideline",
            "approval_status": "approved",
        }

        invalid_cases = {
            "missing source_id": {"source_id": None},
            "invalid source_id": {"source_id": "not-a-valid-id"},
            "empty title": {"source_title": "   "},
            "missing organization": {"issuing_organization": ""},
            "empty publication date": {"publication_date": ""},
            "invalid page zero": {"page_number": 0},
            "boolean page number": {"page_number": True},
            "invalid URL scheme": {"source_url": "javascript:alert(1)"},
            "missing URL host": {"source_url": "https:///missing-host"},
            "empty document type": {"document_type": ""},
            "unapproved source": {"approval_status": "rejected"},
        }

        for label, changes in invalid_cases.items():
            with self.subTest(case=label):
                metadata = {**valid_metadata, **changes}
                self.assertFalse(
                    evidence_retriever.has_valid_provenance(metadata)
                )

    def test_missing_provenance_field_is_rejected(self):
        metadata = {
            "source_id": "a" * 64,
            "source_title": "Synthetic Guideline",
            "issuing_organization": "Synthetic Organization",
            "publication_date": "2026-01-01",
            "page_number": 1,
            "source_url": "https://example.org/guideline",
            "approval_status": "approved",
        }

        self.assertFalse(
            evidence_retriever.has_valid_provenance(metadata)
        )

if __name__ == "__main__":
    unittest.main()
