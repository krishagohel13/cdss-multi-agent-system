from datetime import date

from privacy_engine import CDSSPrivacyEngine


engine = CDSSPrivacyEngine()
REFERENCE_DATE = date(2026, 12, 21)


def test_sensitive_information_redaction():
    synthetic_report = """
Patient Name: John Smith
DOB: 15/08/1970
Sex: Male
Email: john.smith@example.com
Phone: +91 9876543210
Aadhaar: 2345 6789 0123
MRN: MRN-2026-12345
Hospital ID: HOSP-2026-1234
Patient ID: PAT-2026-5678
Residential Address: 123 Synthetic Test Road, Ahmedabad

Clinical History:
Patient reports persistent cough for 3 weeks.

Investigation:
CT scan shows a 12 mm lung nodule.
Blood pressure: 120/80 mmHg
Glucose: 110 mg/dL
"""

    result = engine.process_document(
        text=synthetic_report,
        reference_date=REFERENCE_DATE,
    )

    assert result["status"] == "CANDIDATE_REDACTED", result

    sanitized = result["sanitized_text"]

    sensitive_values = [
        "John Smith",
        "15/08/1970",
        "john.smith@example.com",
        "9876543210",
        "2345 6789 0123",
        "MRN-2026-12345",
        "HOSP-2026-1234",
        "PAT-2026-5678",
        "123 Synthetic Test Road",
    ]

    for value in sensitive_values:
        assert value.lower() not in sanitized.lower(), (
            f"Sensitive value was not redacted: {value}"
        )

    assert result["age"] == 56, result
    assert result["external_llm_allowed"] is False
    assert result["human_review_required"] is True

    assert "12 mm" in sanitized
    assert "120/80 mmHg" in sanitized
    assert "110 mg/dL" in sanitized
    assert "3 weeks" in sanitized

    print("PASS: Sensitive information redaction")


def test_empty_document_is_blocked():
    result = engine.process_document(
        text="   ",
        reference_date=REFERENCE_DATE,
    )

    assert result["status"] == "BLOCKED"
    assert result["external_llm_allowed"] is False
    assert result["human_review_required"] is True

    print("PASS: Empty document blocked")


def test_missing_dob_does_not_invent_age():
    result = engine.process_document(
        text="Patient Name: Synthetic Patient\nClinical finding: 8 mm nodule.",
        reference_date=REFERENCE_DATE,
    )

    assert result["status"] == "CANDIDATE_REDACTED", result
    assert result["age"] == "unavailable"
    assert result["external_llm_allowed"] is False
    assert result["human_review_required"] is True

    print("PASS: Missing DOB does not invent age")


if __name__ == "__main__":
    test_sensitive_information_redaction()
    test_empty_document_is_blocked()
    test_missing_dob_does_not_invent_age()

    print("\nALL PRIVACY ASSERTION TESTS PASSED")
