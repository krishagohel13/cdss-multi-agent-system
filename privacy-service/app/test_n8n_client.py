import unittest
from unittest.mock import patch

from n8n_client import N8NBridgeClient


VALID_CASE_ID = "CS-" + ("a" * 64)
VALID_PATIENT_ID = "PT-" + ("b" * 64)


def valid_pipeline_result():
    return {
        "status": "CANDIDATE_REDACTED",
        "source_type": "medical_report",
        "extraction_method": "direct_text_extraction",
        "clinical_data": {
            "demographics": {"age": 57, "sex": "Male"},
            "clinical_findings": ["12 mm lung nodule detected."],
            "investigations": ["Blood pressure: 120/80 mmHg"],
            "clinical_history": ["Persistent cough for 3 weeks."],
            "vitals": {},
        },
    }


class TestOutboundPayloadValidation(unittest.TestCase):

    def build(self, result=None, case_id=VALID_CASE_ID,
              patient_id=VALID_PATIENT_ID):
        return N8NBridgeClient.build_sanitized_orchestrator_payload(
            case_id=case_id,
            patient_id=patient_id,
            request_type="clinical_analysis",
            jurisdiction="India",
            pipeline_result=result or valid_pipeline_result(),
        )

    def test_valid_pseudonymous_payload(self):
        payload = self.build()
        self.assertEqual(payload["case_id"], VALID_CASE_ID)
        self.assertEqual(payload["patient_id"], VALID_PATIENT_ID)

    def test_original_case_id_rejected(self):
        with self.assertRaises(ValueError):
            self.build(case_id="CASE-2026-0001")

    def test_original_patient_id_rejected(self):
        with self.assertRaises(ValueError):
            self.build(patient_id="PATIENT-12345")

    def test_blocked_pipeline_rejected(self):
        result = valid_pipeline_result()
        result["status"] = "BLOCKED"
        with self.assertRaises(ValueError):
            self.build(result)

    def test_redaction_placeholder_rejected(self):
        result = valid_pipeline_result()
        result["clinical_data"]["clinical_history"] = [
            "Patient <PERSON> reported cough."
        ]
        with self.assertRaises(ValueError):
            self.build(result)

    def test_email_in_clinical_text_rejected(self):
        result = valid_pipeline_result()
        result["clinical_data"]["clinical_history"] = [
            "Contact patient@example.com"
        ]
        with self.assertRaises(ValueError):
            self.build(result)

    def test_malformed_findings_rejected(self):
        result = valid_pipeline_result()
        result["clinical_data"]["clinical_findings"] = "unexpected string"
        with self.assertRaises(ValueError):
            self.build(result)

    def test_clinical_measurements_preserved(self):
        payload = self.build()
        finding = payload["clinical_document"]["finding"]
        self.assertIn("12 mm lung nodule", finding)
        self.assertIn("120/80 mmHg", finding)
        self.assertIn("3 weeks", finding)

    def test_invalid_demographic_age_rejected(self):
        result = valid_pipeline_result()
        result["clinical_data"]["demographics"]["age"] = 150
        with self.assertRaises(ValueError):
            self.build(result)


    def test_trigger_rejects_tampered_payload_before_network_call(self):
        payload = self.build()
        payload["clinical_document"]["finding"] = "Contact patient@example.com"

        client = N8NBridgeClient()

        with patch("n8n_client.requests.post") as mocked_post:
            with self.assertRaises(ValueError):
                client.trigger_orchestrator(payload)

            mocked_post.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
