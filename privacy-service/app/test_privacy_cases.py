from datetime import date
from privacy_engine import CDSSPrivacyEngine
engine = CDSSPrivacyEngine()
REFERENCE_DATE = date(2026, 12, 21)
INVALID_REFERENCE_DATE = "not-a-valid-date"
test_cases = [
    {
        "name": "Test 1 - DOB available",
        "text": """
Patient Name: John Smith
DOB: 15/08/1970
Sex: Male
Clinical finding: 12 mm lung nodule.
""",
    },
    {
        "name": "Test 2 - DOB missing",
        "text": """
Patient Name: Robert Brown
Sex: Male
Clinical finding: 8 mm lung nodule.
""",
    },
    {
        "name": "Test 3 - ISO DOB format",
        "text": """
Patient Name: Alice Johnson
DOB: 1975-04-20
Sex: Female
Clinical finding: 15 mm liver lesion.
""",
    },
    {
        "name": "Test 4 - Clinical measurements",
        "text": """
Patient Name: David Wilson
DOB: 1980-01-10
Blood pressure: 120/80 mmHg
Glucose: 110 mg/dL
Clinical finding: 12 mm lung nodule.
""",
    },
    {
        "name": "Test 5 - Indian phone number",
        "text": """
Patient Name: Rahul Sharma
DOB: 1990-05-12
Phone: +91 9876543210
Clinical finding: Persistent cough.
""",
    },
    {
        "name": "Test 6 - Medical record number",
        "text": """
Patient Name: Maria Thomas
DOB: 1985-09-17
MRN: MRN-2026-12345
Clinical finding: Mild cardiomegaly.
""",
    },
        {
        "name": "Test 7 - Missing reference date",
        "text": """
Patient Name: Emily Davis
Sex: Female
Clinical finding: 9 mm thyroid nodule.
""",
        "reference_date": None,
    },
    {
        "name": "Test 8 - Invalid reference date",
        "text": """
        Patient Name: Michael Clark
        DOB: 10/06/1980
        Sex: Male
        Clinical finding: 14 mm renal lesion.
        """,
        "reference_date": INVALID_REFERENCE_DATE,
    },
]

print("\n========== CDSS PRIVACY TEST SUITE ==========\n")

for case in test_cases:
    result = engine.process_document(
    text=case["text"],
    reference_date=case.get("reference_date", REFERENCE_DATE),
)

    print(case["name"])
    print("Status:", result["status"])
    print("Age:", result.get("age", "unavailable"))
    print(
        "External AI allowed:",
        result.get("external_llm_allowed", False),
    )

    if result["status"] == "CANDIDATE_REDACTED":
        print("Sanitized report:")
        print(result["sanitized_text"])
    else:
        print("Reason:", result.get("reason", "Review required"))

    print("-" * 55)

print("\n========== TEST SUITE FINISHED ==========\n")
