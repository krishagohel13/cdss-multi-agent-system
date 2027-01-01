
from datetime import date

from privacy_engine import CDSSPrivacyEngine


engine = CDSSPrivacyEngine()

# Synthetic patient report
synthetic_report = """
Patient Name: John Smith
DOB: 15/08/1970
Sex: Male
Email: john.smith@example.com
Phone: 9876543210

Clinical History:
Patient reports persistent cough.

Investigation:
CT scan shows a 12 mm lung nodule.
"""

result = engine.process_document(
    text=synthetic_report,
    reference_date=date(2026, 12, 21),
)

print("\n========== CDSS PRIVACY TEST ==========\n")

print("Status:", result["status"])
print("Age:", result.get("age", "Not available"))

if result["status"] == "CANDIDATE_REDACTED":
    print("\nSanitized Report:")
    print(result["sanitized_text"])

    print("\nExternal AI Processing:",
          result["external_llm_allowed"])

    print("Human Review Required:",
          result["human_review_required"])

else:
    print("\nReason:", result["reason"])
    print("External AI Processing:",
          result["external_llm_allowed"])

print("\n=======================================\n")
