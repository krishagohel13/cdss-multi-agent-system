from privacy_engine import CDSSPrivacyEngine
engine = CDSSPrivacyEngine()
test_documents = [
    {
        "name": "Email address",
        "text": "Contact Email: sample.patient@example.com"
    },
    {
        "name": "Aadhaar-like identifier",
        "text": "Aadhaar Number: 1234 5678 9012"
    },
    {
        "name": "Hospital ID",
        "text": "Hospital ID: HSP-2026-004821"
    },
    {
        "name": "Patient ID",
        "text": "Patient ID: PAT-2026-00981"
    },
    {
        "name": "Residential address",
        "text": "Address: 21 Sample Road, Rajkot, Gujarat 360001"
    },
]
print("\n====== ADVANCED PII DETECTION TEST ======\n")
for case in test_documents:
    print("\nTest:", case["name"])
    results = engine.analyzer.analyze(
        text=case["text"],
        language="en",
        score_threshold=0.35,
    )
    if results:
        for result in results:
            print(
                "Detected:",
                result.entity_type,
                "| Score:",
                round(result.score, 2),
                "| Text:",
                case["text"][result.start:result.end],
            )
    else:
        print("No entities detected.")
print("\n====== TEST FINISHED ======\n")