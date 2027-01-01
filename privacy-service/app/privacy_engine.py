import re
from datetime import date

from presidio_analyzer import AnalyzerEngine, Pattern, PatternRecognizer
from presidio_anonymizer import AnonymizerEngine


class CDSSPrivacyEngine:

    def __init__(self):
        self.analyzer = AnalyzerEngine()
        self.anonymizer = AnonymizerEngine()

        # 1. Detect explicitly labelled dates of birth.
        dob_pattern = Pattern(
            name="labelled_dob",
            regex=(
                r"(?i)\b(?:DOB|Date\s+of\s+Birth)\s*[|:#-]?\s*"
                r"(?:\d{1,2}[/-]\d{1,2}[/-]\d{4}|"
                r"\d{4}[/-]\d{1,2}[/-]\d{1,2})"
            ),
            score=0.99,
        )

        self.analyzer.registry.add_recognizer(
            PatternRecognizer(
                supported_entity="DATE_OF_BIRTH",
                patterns=[dob_pattern],
            )
        )

        # 2. Detect Medical Record Numbers.
        mrn_pattern = Pattern(
            name="labelled_mrn",
            regex=r"(?i)\bMRN\s*:\s*[A-Z0-9-]+",
            score=0.99,
        )

        self.analyzer.registry.add_recognizer(
            PatternRecognizer(
                supported_entity="MEDICAL_RECORD_NUMBER",
                patterns=[mrn_pattern],
            )
        )

        # 3. Detect Aadhaar numbers.
        aadhaar_pattern = Pattern(
            name="labelled_aadhaar",
            regex=(
                r"(?i)\b(?:Aadhaar(?:\s+Number)?|UIDAI)"
                r"\s*[:#-]?\s*(?:\d{4}[\s-]?){2}\d{4}\b"
            ),
            score=0.99,
        )

        self.analyzer.registry.add_recognizer(
            PatternRecognizer(
                supported_entity="AADHAAR_NUMBER",
                patterns=[aadhaar_pattern],
            )
        )

        # 4. Detect hospital IDs.
        hospital_id_pattern = Pattern(
            name="labelled_hospital_id",
            regex=(
                r"(?i)\bHospital\s+ID\s*[:#-]?\s*"
                r"[A-Z0-9-]{4,}\b"
            ),
            score=0.99,
        )

        self.analyzer.registry.add_recognizer(
            PatternRecognizer(
                supported_entity="HOSPITAL_ID",
                patterns=[hospital_id_pattern],
            )
        )

        # 5. Detect patient IDs.
        patient_id_pattern = Pattern(
            name="labelled_patient_id",
            regex=(
                r"(?i)\bPatient\s+ID\s*[:#-]?\s*"
                r"[A-Z0-9-]{4,}\b"
            ),
            score=0.99,
        )

        self.analyzer.registry.add_recognizer(
            PatternRecognizer(
                supported_entity="PATIENT_ID",
                patterns=[patient_id_pattern],
            )
        )

        # 6. Detect labelled residential addresses.
        address_pattern = Pattern(
            name="labelled_patient_address",
            regex=(
                r"(?i)\b(?:patient\s+address|residential\s+address|"
                r"home\s+address|address)\s*[:#-]\s*[^\r\n]+"
            ),
            score=0.99,
        )

        self.analyzer.registry.add_recognizer(
            PatternRecognizer(
                supported_entity="RESIDENTIAL_ADDRESS",
                patterns=[address_pattern],
            )
        )

    # Calculate age only from a valid, explicitly labelled DOB.
    
    def calculate_age(self, dob_text, reference_date):
        """Calculate age only from a valid, explicitly labelled DOB."""

        if not dob_text or not reference_date:
            return None

        dob_text = dob_text.strip()

        # Parse DD/MM/YYYY or DD-MM-YYYY.
        match = re.fullmatch(
            r"(\d{1,2})[/-](\d{1,2})[/-](\d{4})",
            dob_text,
        )

        if match:
            day, month, year = map(int, match.groups())

        else:
            # Parse YYYY-MM-DD or YYYY/MM/DD.
            match = re.fullmatch(
                r"(\d{4})[/-](\d{1,2})[/-](\d{1,2})",
                dob_text,
            )

            if not match:
                return None

            year, month, day = map(int, match.groups())

        try:
            birth_date = date(year, month, day)
        except ValueError:
            return None

        if birth_date > reference_date:
            return None

        age = reference_date.year - birth_date.year

        if (reference_date.month, reference_date.day) < (
            birth_date.month, birth_date.day
        ):
            age -= 1

        if age < 0 or age > 120:
            return None

        return age
    def process_document(self, text, reference_date=None):

            # 1. Reject empty documents.
            if not isinstance(text, str) or not text.strip():
                return {
                    "status": "BLOCKED",
                    "reason": "Empty document",
                    "external_llm_allowed": False,
                    "human_review_required": True,
                }

            # 2. Parse reference date.
            if isinstance(reference_date, str):
                try:
                    reference_date = date.fromisoformat(reference_date)
                except ValueError:
                    reference_date = None

            if reference_date is not None and not isinstance(
                reference_date, date
            ):
                reference_date = None

            # 3. Find explicitly labelled DOB before anonymization.
            dob_match = re.search(
                r"(?im)\b(?:DOB|Date\s+of\s+Birth)\s*[|:#-]?\s*"
                r"(\d{1,2}[/-]\d{1,2}[/-]\d{4}|"
                r"\d{4}[/-]\d{1,2}[/-]\d{1,2})",
                text,
            )

            age = None

            if dob_match:
                age = self.calculate_age(
                    dob_match.group(1),
                    reference_date,
                )

            # 4. Detect sensitive entities.
            results = self.analyzer.analyze(
                text=text,
                language="en",
                score_threshold=0.65,
            )

            # 5. Correct PERSON detections overlapping field labels.
            person_boundary_pattern = re.compile(
                r"(?i)\b(?:DOB|Date\s+of\s+Birth|Male|Female|"
                r"Sex|Gender|Age|Email|Phone|Mobile|"
                r"Patient\s+Name|Hospital\s+Name|Address)\b\s*[:#-]?"
            )

            corrected_results = []

            for result in results:

                if result.entity_type == "PERSON":

                    boundary = person_boundary_pattern.search(
                        text,
                        result.start,
                        result.end,
                    )

                    if boundary:

                        if boundary.start() > result.start:
                            result.end = boundary.start()

                            while (
                                result.end > result.start
                                and text[result.end - 1].isspace()
                            ):
                                result.end -= 1

                            if result.end > result.start:
                                corrected_results.append(result)

                        continue

                corrected_results.append(result)

            results = corrected_results

            # 6. Remove secondary detections contained inside
            # high-confidence custom identifiers.
            protected_entities = {
                "AADHAAR_NUMBER",
                "HOSPITAL_ID",
                "PATIENT_ID",
                "RESIDENTIAL_ADDRESS",
                "MEDICAL_RECORD_NUMBER",
            }

            protected_spans = [
                result
                for result in results
                if result.entity_type in protected_entities
                and result.score >= 0.90
            ]

            filtered_results = []

            for result in results:

                contained_in_protected = any(
                    protected.entity_type != result.entity_type
                    and protected.start <= result.start
                    and result.end <= protected.end
                    for protected in protected_spans
                )

                if not contained_in_protected:
                    filtered_results.append(result)

            results = filtered_results

            # 7. Preserve explicitly stated patient ages.
            explicit_age_pattern = re.compile(
                r"(?i)^\s*(?:age\s*[:=-]?\s*)?\d{1,3}"
                r"\s*(?:years?\s*old|yrs?\s*old|years?|yrs?)\s*$"
            )

            # 8. Identify cue-led clinical durations in the ORIGINAL text.
            # This supports OCR output such as "for3 weeks" as well as
            # normally spaced text such as "for 3 weeks".
            clinical_duration_pattern = re.compile(
                r"(?i)\b(?:for|since|lasting|duration|over)"
                r"\s*\d+\s*"
                r"(?:hours?|days?|weeks?|months?|years?)\b"
            )

            clinical_duration_spans = [
                (match.start(), match.end())
                for match in clinical_duration_pattern.finditer(text)
            ]

            # 9. Preserve common clinical measurements.
            clinical_measurement_pattern = re.compile(
                r"(?i)^\s*(?:"
                r"\d{2,3}\s*/\s*\d{2,3}(?:\s*mmHg)?"
                r"|\d+(?:\.\d+)?\s*"
                r"(?:mmHg|mg/dL|g/dL|mmol/L|bpm|°C|°F|mm|cm|kg|mL|L)"
                r")\s*$"
            )

            filtered_results = []

            for result in results:

                matched_text = text[
                    result.start:result.end
                ].strip()

                if result.entity_type == "DATE_TIME":

                    age_context = text[
                        max(0, result.start - 40):result.start
                    ]

                    is_explicit_age = (
                        bool(
                            explicit_age_pattern.fullmatch(
                                matched_text
                            )
                        )
                        and bool(
                            re.search(
                                r"(?i)\b(?:age|male|female|sex|gender)"
                                r"\s*[:,=-]?\s*$",
                                age_context,
                            )
                        )
                    )

                    # Presidio may detect only "weeks" instead of "3 weeks".
                    # Preserve a DATE_TIME detection only if its entire span
                    # lies inside a cue-led duration span in the source text.
                    is_clinical_duration = any(
                        duration_start <= result.start
                        and result.end <= duration_end
                        for duration_start, duration_end
                        in clinical_duration_spans
                    )

                    has_measurement_unit = bool(
                        clinical_measurement_pattern.fullmatch(
                            matched_text
                        )
                    )

                    has_blood_pressure_context = (
                        bool(
                            re.fullmatch(
                                r"\d{2,3}\s*/\s*\d{2,3}",
                                matched_text,
                            )
                        )
                        and bool(
                            re.search(
                                r"(?i)\b(?:blood\s+pressure|BP)\s*[:=-]?\s*$",
                                age_context,
                            )
                        )
                    )

                    is_clinical_measurement = (
                        has_measurement_unit
                        or has_blood_pressure_context
                    )

                    if (
                        is_explicit_age
                        or is_clinical_duration
                        or is_clinical_measurement
                    ):
                        continue

                filtered_results.append(result)

            results = filtered_results

            # 10. Redact all remaining detected entities, including DOB.
            anonymized = self.anonymizer.anonymize(
                text=text,
                analyzer_results=results,
            )

            sanitized_text = anonymized.text

            # 11. Block if a DOB label still contains a date.
            unresolved_dob = bool(
                re.search(
                    r"(?i)\b(?:DOB|Date\s+of\s+Birth)\s*[|:#-]?\s*"
                    r"\d",
                    sanitized_text,
                )
            )

            if unresolved_dob:
                return {
                    "status": "BLOCKED",
                    "reason": "DOB could not be safely redacted",
                    "external_llm_allowed": False,
                    "human_review_required": True,
                }

            # 12. Report low-confidence detections for review.
            uncertain = [
                {
                    "entity": result.entity_type,
                    "score": round(result.score, 2),
                }
                for result in results
                if result.score < 0.75
            ]

            if uncertain:
                return {
                    "status": "BLOCKED",
                    "reason": "Uncertain sensitive information detected",
                    "uncertain_entities": uncertain,
                    "external_llm_allowed": False,
                    "human_review_required": True,
                }

            # 13. Return candidate-redacted document.
            # Candidate redaction is NOT approval for external AI processing.
            return {
                "status": "CANDIDATE_REDACTED",
                "sanitized_text": sanitized_text,
                "age": age if age is not None else "unavailable",
                "external_llm_allowed": False,
                "human_review_required": True,
            }
