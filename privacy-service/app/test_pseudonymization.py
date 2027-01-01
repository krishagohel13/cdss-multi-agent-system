from pseudonymization import (
    pseudonymize_identifier,
    pseudonymize_patient_id,
    pseudonymize_case_id,
    pseudonymize_reviewer_id,
    pseudonymize_workflow_id,
)


def test_stable_patient_reference():
    first = pseudonymize_patient_id("PATIENT_001")
    second = pseudonymize_patient_id("PATIENT_001")

    assert first == second
    assert first.startswith("PT-")
    assert "PATIENT_001" not in first


def test_namespaces_are_separated():
    patient = pseudonymize_identifier("SYNTHETIC_001", "patient")
    case = pseudonymize_identifier("SYNTHETIC_001", "case")

    assert patient != case


def test_different_identifiers_produce_different_references():
    first = pseudonymize_case_id("CASE-001")
    second = pseudonymize_case_id("CASE-002")

    assert first != second


def test_other_identifier_types():
    assert pseudonymize_reviewer_id("CLINICIAN_01").startswith("RV-")
    assert pseudonymize_workflow_id("LOCAL-WORKFLOW").startswith("WF-")


def test_invalid_inputs_are_rejected():
    for identifier, namespace in [
        ("", "patient"),
        ("   ", "case"),
        ("PATIENT_001", "unknown"),
    ]:
        try:
            pseudonymize_identifier(identifier, namespace)
        except ValueError:
            pass
        else:
            raise AssertionError("Invalid input was not rejected.")


if __name__ == "__main__":
    tests = [
        test_stable_patient_reference,
        test_namespaces_are_separated,
        test_different_identifiers_produce_different_references,
        test_other_identifier_types,
        test_invalid_inputs_are_rejected,
    ]

    for test_case in tests:
        test_case()
        print(f"PASS: {test_case.__name__}")

    print("\nALL PSEUDONYMIZATION TESTS PASSED")
