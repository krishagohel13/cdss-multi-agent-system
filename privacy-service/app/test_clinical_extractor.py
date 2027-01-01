
import unittest
from clinical_extractor import ClinicalDataExtractor


class TestClinicalDataExtractor(unittest.TestCase):

    def setUp(self):
        self.extractor = ClinicalDataExtractor()

    # Test 1: Standard report
    def test_standard_report(self):
        text = """
        Age: 56 years
        Sex: Male
        Clinical History: Persistent cough for 3 weeks.
        Blood Pressure: 120/80 mmHg
        Clinical Finding: 12 mm lung nodule detected.
        Report Date: 2026-12-20
        """

        result = self.extractor.extract(text)

        self.assertEqual(result["demographics"]["age"], 56)
        self.assertEqual(result["demographics"]["sex"], "Male")
        self.assertEqual(
            result["clinical_history"][0],
            "Persistent cough for 3 weeks."
        )
        self.assertEqual(len(result["investigations"]), 1)
        self.assertEqual(len(result["clinical_findings"]), 1)
        self.assertIsNone(result["report_date"])

    # Test 2: Missing demographics
    def test_missing_demographics(self):
        text = """
        Clinical History: Occasional chest discomfort.
        Clinical Finding: No additional findings documented.
        """

        result = self.extractor.extract(text)

        self.assertIsNone(result["demographics"]["age"])
        self.assertIsNone(result["demographics"]["sex"])
        self.assertIn("age", result["missing_fields"])
        self.assertIn("sex", result["missing_fields"])

    # Test 3: Different age format
    def test_age_format(self):
        text = "Age: 42 yrs"

        result = self.extractor.extract(text)

        self.assertEqual(result["demographics"]["age"], 42)

    # Test 4: Female patient
    def test_female_sex(self):
        text = "Sex: Female"

        result = self.extractor.extract(text)

        self.assertEqual(result["demographics"]["sex"], "Female")

    # Test 5: Multiple clinical findings
    def test_multiple_findings(self):
        text = """
        Finding: Mild cardiomegaly.
        Impression: Further evaluation recommended.
        """

        result = self.extractor.extract(text)

        self.assertEqual(len(result["clinical_findings"]), 2)

    # Test 6: Multiple investigations
    def test_multiple_investigations(self):
        text = """
        Blood Pressure: 120/80 mmHg
        Test Result: Hemoglobin 13.5 g/dL
        """

        result = self.extractor.extract(text)

        self.assertEqual(len(result["investigations"]), 2)

    # Test 7: Empty input
    def test_empty_input(self):
        with self.assertRaises(ValueError):
            self.extractor.extract("")

    # Test 8: Invalid input
    def test_invalid_input(self):
        with self.assertRaises(ValueError):
            self.extractor.extract(None)


    # Test 9: Remove privacy redaction placeholders from extracted fields
    def test_redaction_placeholders_removed(self):
        text = """
        Patient Name: <PERSON>
        <DATE_OF_BIRTH>
        Sex: Male
        Age: 57
        Hospital ID: <HOSPITAL_ID>
        Clinical History: Persistent cough for 3 weeks.
        Clinical Finding: 12 mm lung nodule detected.
        Pathology Review
        Biopsy result: <PERSON> - abnormal cells detected.
        """

        result = self.extractor.extract(text)

        serialized = str(result)
        for placeholder in (
            "<PERSON>",
            "<DATE_OF_BIRTH>",
            "<HOSPITAL_ID>",
        ):
            self.assertNotIn(placeholder, serialized)

        self.assertIn(
            "12 mm lung nodule detected.",
            result["clinical_findings"],
        )
        self.assertIn(
            "Biopsy result: abnormal cells detected.",
            result["investigations"],
        )
        self.assertEqual(result["demographics"]["age"], 57)

    # Test 10: Preserve clinical content when removing placeholders
    def test_placeholder_cleanup_preserves_surrounding_content(self):
        result = self.extractor.extract(
            "Clinical History: <PERSON> reported cough for 3 weeks."
        )

        self.assertEqual(
            result["clinical_history"],
            ["reported cough for 3 weeks."],
        )



    # Test 11: OCR demographic labels without punctuation
    def test_ocr_inline_demographics_without_colons(self):
        text = """
        Patient Information
        Age 56 years
        Sex Male
        Clinical History: Persistent cough for 3 weeks.
        """

        result = self.extractor.extract(text)

        self.assertEqual(result["demographics"]["age"], 56)
        self.assertEqual(result["demographics"]["sex"], "Male")

    # Test 12: Unknown sex must not be guessed
    def test_unknown_sex_is_not_guessed(self):
        result = self.extractor.extract("Sex: Unknown")

        self.assertIsNone(result["demographics"]["sex"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
