import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import UploadFile

import main as api_main
from main import ClinicianReviewRequest
from storage import CaseStorage
from pseudonymization import (
    pseudonymize_case_id,
    pseudonymize_patient_id,
    pseudonymize_reviewer_id,
    pseudonymize_workflow_id,
)


APP_DIR = Path(__file__).resolve().parent


class TestPrivacyServiceIntegrationAPI(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp_dir.name) / "test_cdss.db"
        self.test_storage = CaseStorage(self.db_path)
        api_main._storage = self.test_storage

    def tearDown(self):
        api_main._storage = None
        self.tmp_dir.cleanup()

    def create_pending_case(self, case_id="CASE-APPROVAL-01"):
        """Create a synthetic, locally sanitized case awaiting clinician review."""
        payload = {
            "patient_id": pseudonymize_patient_id("PATIENT_TEST_01"),
            "case_id": pseudonymize_case_id(case_id),
            "request_type": "clinical_analysis",
            "jurisdiction": "India",
            "patient": {
                "sex": "Male",
                "age": 55,
            },
            "clinical_document": {
                "document_type": "medical_report",
                "finding": "Synthetic test finding",
                "summary": "Synthetic test finding",
                "extraction_method": "direct_text_extraction",
            },
        }

        return self.test_storage.save_case({
            "case_id": case_id,
            "patient_id": "PATIENT_TEST_01",
            "request_type": "clinical_analysis",
            "document_type": "medical_report",
            "filename": "synthetic_test.pdf",
            "source_type": "pdf",
            "extraction_method": "direct_text_extraction",
            "privacy_status": "CANDIDATE_REDACTED",
            "processing_status": "sanitized_locally",
            "doctor_review_status": "pending_clinician_review",
            "workflow_id": f"LOCAL-{case_id}",
            "sanitized_payload": {
                "orchestrator_input": payload,
                "clinical_data": {
                    "demographics": {
                        "age": 55,
                        "sex": "Male",
                    }
                },
            },
        })

    def test_approved_case_triggers_wf10_then_wf01(self):
        self.create_pending_case()

        from unittest.mock import Mock

        mock_n8n = Mock()
        mock_n8n.submit_clinician_review.return_value = {
            "http_status": 200,
            "body": {"status": "approved"},
        }
        mock_n8n.trigger_orchestrator.return_value = {
    "http_status": 200,
    "body": [
        {
            "workflow_id": "WF-TEST-ARRAY-01",
            "case_id": "CASE-APPROVAL-01",
            "status": "partial",
            "data": {
                "report_html": "<html><body>Synthetic test report</body></html>",
                "clinical_analysis": {
                    "status": "success"
                },
            },
            "errors": [],
        }
    ],
}

        with patch.object(
            api_main,
            "get_n8n_client",
            return_value=mock_n8n,
        ):
            result = api_main.submit_case_review(
                "CASE-APPROVAL-01",
                ClinicianReviewRequest(
                    reviewer_id="DOCTOR_TEST_01",
                    decision="approved",
                    clinician_notes="Synthetic approval test",
                ),
            )

        mock_n8n.submit_clinician_review.assert_called_once()
        mock_n8n.trigger_orchestrator.assert_called_once()

        sent_payload = mock_n8n.trigger_orchestrator.call_args.args[0]

        self.assertEqual(
            sent_payload["case_id"],
            pseudonymize_case_id("CASE-APPROVAL-01"),
        )
        self.assertEqual(
            sent_payload["patient_id"],
            pseudonymize_patient_id("PATIENT_TEST_01"),
        )

        sent_review = mock_n8n.submit_clinician_review.call_args.args[0]
        self.assertEqual(
            sent_review["workflow_id"],
            pseudonymize_workflow_id("LOCAL-CASE-APPROVAL-01"),
        )
        self.assertEqual(
            sent_review["case_id"],
            pseudonymize_case_id("CASE-APPROVAL-01"),
        )
        self.assertEqual(
            sent_review["patient_id"],
            pseudonymize_patient_id("PATIENT_TEST_01"),
        )
        self.assertEqual(
            sent_review["reviewer_id"],
            pseudonymize_reviewer_id("DOCTOR_TEST_01"),
        )
        self.assertEqual(sent_review["clinician_notes"], "")
        self.assertEqual(sent_review["annotations"], [])
        self.assertTrue(result["analysis_triggered"])

        saved_case = self.test_storage.get_case("CASE-APPROVAL-01")
        self.assertEqual(saved_case["case_id"], "CASE-APPROVAL-01")
        self.assertEqual(saved_case["patient_id"], "PATIENT_TEST_01")

        self.assertEqual(
                saved_case["processing_status"],
                "partial_report_ready",
            )
        self.assertEqual(
                saved_case["doctor_review_status"],
                "clinician_approved",
            )
        self.assertEqual(
                saved_case["workflow_id"],
                "WF-TEST-ARRAY-01",
            )
        self.assertEqual(len(saved_case["reviews"]), 1)
        self.assertTrue(saved_case["has_report"])
        self.assertEqual(saved_case["report_status"], "partial")
        self.assertIn(
                "Synthetic test report",
                saved_case["report"]["data"]["report_html"],
            )

    def test_non_approved_decisions_never_trigger_wf01(self):
        from unittest.mock import Mock

        decisions = [
            "rejected",
            "approved_with_edits",
            "needs_more_info",
        ]

        for index, decision in enumerate(decisions):
            case_id = f"CASE-NO-WF01-{index}"
            self.create_pending_case(case_id)

            mock_n8n = Mock()
            mock_n8n.submit_clinician_review.return_value = {
                "http_status": 200,
                "body": {"status": "recorded"},
            }

            with patch.object(
                api_main,
                "get_n8n_client",
                return_value=mock_n8n,
            ):
                result = api_main.submit_case_review(
                    case_id,
                    ClinicianReviewRequest(
                        reviewer_id="DOCTOR_TEST_01",
                        decision=decision,
                        clinician_notes="Synthetic decision test",
                    ),
                )

            mock_n8n.submit_clinician_review.assert_called_once()
            mock_n8n.trigger_orchestrator.assert_not_called()

            self.assertFalse(result["analysis_triggered"])

            saved_case = self.test_storage.get_case(case_id)
            self.assertEqual(
                saved_case["doctor_review_status"],
                f"clinician_{decision}",
            )
            self.assertEqual(len(saved_case["reviews"]), 1)
    def test_duplicate_approval_is_blocked(self):
        from unittest.mock import Mock
        from fastapi import HTTPException

        case_id = "CASE-DUPLICATE-01"
        self.create_pending_case(case_id)

        mock_n8n = Mock()
        mock_n8n.submit_clinician_review.return_value = {
            "http_status": 200,
            "body": {"status": "approved"},
        }
        mock_n8n.trigger_orchestrator.return_value = {
            "http_status": 200,
            "body": {"status": "success"},
        }

        review = ClinicianReviewRequest(
            reviewer_id="DOCTOR_TEST_01",
            decision="approved",
            clinician_notes="Duplicate approval test",
        )

        with patch.object(
            api_main,
            "get_n8n_client",
            return_value=mock_n8n,
        ):
            first_result = api_main.submit_case_review(case_id, review)

            with self.assertRaises(HTTPException) as context:
                api_main.submit_case_review(case_id, review)

        self.assertEqual(first_result["analysis_triggered"], True)
        self.assertEqual(context.exception.status_code, 409)

        mock_n8n.submit_clinician_review.assert_called_once()
        mock_n8n.trigger_orchestrator.assert_called_once()

        saved_case = self.test_storage.get_case(case_id)
        self.assertEqual(len(saved_case["reviews"]), 1)
        self.assertEqual(saved_case["processing_status"], "analysis_submitted")
    def test_wf10_failure_releases_approval_reservation(self):
        from unittest.mock import Mock
        from fastapi import HTTPException

        case_id = "CASE-WF10-FAIL-01"
        self.create_pending_case(case_id)

        mock_n8n = Mock()
        mock_n8n.submit_clinician_review.side_effect = RuntimeError(
            "Synthetic WF_10 connection failure"
        )

        review = ClinicianReviewRequest(
            reviewer_id="DOCTOR_TEST_01",
            decision="approved",
            clinician_notes="Synthetic WF_10 failure test",
        )

        with patch.object(
            api_main,
            "get_n8n_client",
            return_value=mock_n8n,
        ):
            with self.assertRaises(HTTPException) as context:
                api_main.submit_case_review(case_id, review)

        self.assertEqual(context.exception.status_code, 502)
        mock_n8n.trigger_orchestrator.assert_not_called()

        saved_case = self.test_storage.get_case(case_id)

        self.assertEqual(
            saved_case["processing_status"],
            "sanitized_locally",
        )
        self.assertEqual(
            saved_case["doctor_review_status"],
            "pending_clinician_review",
        )
        self.assertEqual(len(saved_case["reviews"]), 0)

        self.assertTrue(self.test_storage.claim_approval(case_id))
        self.assertTrue(self.test_storage.release_approval(case_id))
    def test_wf01_failure_preserves_clinician_audit(self):
        from unittest.mock import Mock
        from fastapi import HTTPException

        case_id = "CASE-WF01-FAIL-01"
        self.create_pending_case(case_id)

        mock_n8n = Mock()
        mock_n8n.submit_clinician_review.return_value = {
            "http_status": 200,
            "body": {"status": "approved"},
        }
        mock_n8n.trigger_orchestrator.return_value = {
            "http_status": 500,
            "body": {"error": "Synthetic WF_01 failure"},
        }

        review = ClinicianReviewRequest(
            reviewer_id="DOCTOR_TEST_01",
            decision="approved",
            clinician_notes="Synthetic WF_01 failure test",
        )

        with patch.object(
            api_main,
            "get_n8n_client",
            return_value=mock_n8n,
        ):
            with self.assertRaises(HTTPException) as context:
                api_main.submit_case_review(case_id, review)

        self.assertEqual(context.exception.status_code, 502)

        mock_n8n.submit_clinician_review.assert_called_once()
        mock_n8n.trigger_orchestrator.assert_called_once()

        saved_case = self.test_storage.get_case(case_id)

        self.assertEqual(
            saved_case["doctor_review_status"],
            "clinician_approved",
        )
        self.assertEqual(
            saved_case["processing_status"],
            "analysis_failed",
        )
        self.assertEqual(len(saved_case["reviews"]), 1)

        self.assertIn(
            "Synthetic WF_01 failure",
            saved_case["error_message"],
        )
    def test_blocked_privacy_case_cannot_trigger_workflows(self):
        from unittest.mock import Mock
        from fastapi import HTTPException

        case_id = "CASE-PRIVACY-BLOCKED-01"

        self.test_storage.save_case({
            "case_id": case_id,
            "patient_id": "PATIENT_TEST_01",
            "privacy_status": "BLOCKED",
            "processing_status": "sanitized_locally",
            "doctor_review_status": "pending_clinician_review",
            "sanitized_payload": {
                "orchestrator_input": {
                    "case_id": case_id,
                    "patient_id": "PATIENT_TEST_01",
                }
            },
        })

        mock_n8n = Mock()

        with patch.object(
            api_main,
            "get_n8n_client",
            return_value=mock_n8n,
        ):
            with self.assertRaises(HTTPException) as context:
                api_main.submit_case_review(
                    case_id,
                    ClinicianReviewRequest(
                        reviewer_id="DOCTOR_TEST_01",
                        decision="approved",
                        clinician_notes="Blocked privacy test",
                    ),
                )

        self.assertEqual(context.exception.status_code, 422)
        mock_n8n.submit_clinician_review.assert_not_called()
        mock_n8n.trigger_orchestrator.assert_not_called()
    def test_health_and_cases_empty(self):
        body = api_main.health_check()
        self.assertEqual(body["status"], "healthy")
        self.assertIn("n8n_orchestrator_url", body)

        cases_res = api_main.list_cases()
        self.assertEqual(cases_res["stats"]["total_cases"], 0)

    def test_documents_process_backwards_compatible(self):
        pdf_path = APP_DIR / "synthetic_digital_report.pdf"
        with pdf_path.open("rb") as fh:
            upload = UploadFile(filename="synthetic_digital_report.pdf", file=fh)
            data = api_main.process_uploaded_document(file=upload)
        self.assertEqual(data["status"], "CANDIDATE_REDACTED")
        self.assertFalse(data["external_llm_allowed"])
        self.assertTrue(data["human_review_required"])

    
    def test_analyze_and_review_end_to_end_with_mocked_n8n(self):
        pdf_path = APP_DIR / "synthetic_digital_report.pdf"

        with patch.object(
            api_main.N8NBridgeClient,
            "trigger_orchestrator",
        ) as mock_orch:
            with pdf_path.open("rb") as fh:
                upload = UploadFile(
                    filename="synthetic_digital_report.pdf",
                    file=fh,
                )
                created = api_main.analyze_clinical_case(
                    file=upload,
                    patient_id="PATIENT_001",
                    case_id="CASE-TEST-01",
                    request_type="clinical_analysis",
                    jurisdiction="India",
                    send_to_n8n=True,
                )

        # Even send_to_n8n=True must not bypass clinician approval.
        mock_orch.assert_not_called()

        self.assertEqual(created["processing_status"], "sanitized_locally")
        self.assertEqual(
            created["doctor_review_status"],
            "pending_clinician_review",
        )
        self.assertEqual(created["privacy_status"], "CANDIDATE_REDACTED")

        detail = api_main.get_case_detail("CASE-TEST-01")
        self.assertIsNotNone(detail["sanitized_payload"])
        self.assertIsNone(detail["report"])

    def test_approved_case_passes_local_rag_evidence_to_wf01(self):
        from unittest.mock import Mock

        self.create_pending_case("CASE-RAG-BRIDGE-01")
        stored_payload_before = self.test_storage.get_case(
            "CASE-RAG-BRIDGE-01"
        )["sanitized_payload"]

        fake_rag = [
            {
                "record_id": "abc123-p1-c0",
                "source_id": "a" * 64,
                "source_title": "NICE NG12 Lung Guidance",
                "issuing_organization": "NICE",
                "publication_date": "2023-10-01",
                "source_url": "https://www.nice.org.uk/guidance/ng12",
                "page_number": 4,
                "document_type": "clinical_guideline",
                "extraction_method": "direct_text_extraction",
                "distance": 0.42,
                "reference_text": "Consider urgent chest CT when chest imaging shows a suspicious lung lesion.",
                "approval_status": "approved",
                "evidence_type": "supporting_reference",
                "clinical_interpretation_required": True,
            }
        ]

        mock_n8n = Mock()
        mock_n8n.submit_clinician_review.return_value = {
            "http_status": 200,
            "body": {"status": "approved"},
        }
        mock_n8n.trigger_orchestrator.return_value = {
            "http_status": 200,
            "body": {
                "workflow_id": "WF-RAG-01",
                "case_id": pseudonymize_case_id("CASE-RAG-BRIDGE-01"),
                "status": "success",
                "data": {"report_html": "<html><body>RAG Report</body></html>"},
                "errors": [],
            },
        }

        with (
            patch.object(api_main, "get_n8n_client", return_value=mock_n8n),
            patch.object(api_main, "retrieve_reference_evidence", return_value=fake_rag) as mock_rag,
        ):
            res = api_main.submit_case_review(
                "CASE-RAG-BRIDGE-01",
                ClinicianReviewRequest(
                    reviewer_id="DR_RAG_01",
                    decision="approved",
                    clinician_notes="Verify RAG forwarding",
                ),
            )

        mock_rag.assert_called_once()
        sent_payload = mock_n8n.trigger_orchestrator.call_args.args[0]
        self.assertEqual(sent_payload["rag_reference_evidence"], fake_rag)
        self.assertEqual(res["case"]["report"]["reference_evidence_status"], "retrieved")
        self.assertEqual(res["case"]["report"]["reference_evidence"], fake_rag)

        stored_case_after = self.test_storage.get_case("CASE-RAG-BRIDGE-01")
        stored_payload_after = stored_case_after["sanitized_payload"]

        self.assertEqual(stored_payload_after, stored_payload_before)
        self.assertNotIn("rag_reference_evidence", stored_payload_after)
        self.assertNotIn(
            "rag_reference_evidence",
            stored_payload_after["orchestrator_input"],
        )

        print("PASS: RAG evidence is forwarded separately.")
        print("PASS: Stored sanitized patient payload remains unchanged.")


    def test_local_only_mode_skips_n8n(self):
        pdf_path = APP_DIR / "synthetic_digital_report.pdf"
        with patch.object(api_main.N8NBridgeClient, "trigger_orchestrator") as mock_orch:
            with pdf_path.open("rb") as fh:
                upload = UploadFile(filename="synthetic_digital_report.pdf", file=fh)
                created = api_main.analyze_clinical_case(
                    file=upload,
                    patient_id="PATIENT_001",
                    case_id="CASE-LOCAL-01",
                    request_type="clinical_analysis",
                    jurisdiction="India",
                    send_to_n8n=False,
                )
        mock_orch.assert_not_called()
        self.assertEqual(created["processing_status"], "sanitized_locally")
        self.assertEqual(created["privacy_status"], "CANDIDATE_REDACTED")


if __name__ == "__main__":
    unittest.main(verbosity=2)
