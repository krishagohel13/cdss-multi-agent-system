
import re
from typing import Any


class ClinicalDataExtractor:
    """
    Conservative rule-based extraction from privacy-sanitized reports.

    Supports table rows, section headings, and OCR formatting variations.
    This prototype does not make diagnoses or treatment decisions.
    """

    SECTION_PATTERNS = {
        "patient_information": r"patient\s+information",
        "patient_demographics": r"patient\s+demographics",
        "referral": r"referral\s+note\s+details",
        "oncology_history": r"oncology\s+history",
        "pathology": r"pathology\s+review",
        "radiology": r"radiology\s+review",
        "ecog": r"(?:ecog(?:\s+score)?|performance\s+status)",
    }

    def _clean(self, value: str) -> str:
        # Remove Presidio-style redaction placeholders from extracted values.
        value = re.sub(
            r"<(?:PERSON|DATE_OF_BIRTH|EMAIL_ADDRESS|PHONE_NUMBER|"
            r"AADHAAR_NUMBER|HOSPITAL_ID|PATIENT_ID|"
            r"RESIDENTIAL_ADDRESS|MEDICAL_RECORD_NUMBER)>",
            " ",
            value,
            flags=re.IGNORECASE,
        )

        # Normalize whitespace and remove leftover separators.
        value = re.sub(r"\s+", " ", value)
        value = re.sub(r"\s+[-|]\s+", " ", value)
        return value.strip(" \t:;|-")

    def _add_unique(self, target: list, value: str) -> None:
        value = self._clean(value)
        if value and value not in target:
            target.append(value)

    def _get_cells(self, line: str) -> list[str]:
        if "|" not in line:
            return [self._clean(line)]
        return [self._clean(c) for c in line.split("|") if self._clean(c)]

    def _section_heading(self, line: str):
        """
        Recognize a heading at the beginning of a line or table cell.
        Returns (section_name, remaining_text).
        """
        for cell in self._get_cells(line):
            for section, pattern in self.SECTION_PATTERNS.items():
                match = re.match(
                    rf"(?i)^\s*{pattern}\b",
                    cell
                )
                if match:
                    return section, cell[match.end():].strip()
        return None, ""

    def _labeled_value(self, cells, labels):
        for index, cell in enumerate(cells):
            inline = re.match(
                rf"(?i)^(?:{labels})\s*[:=.-]\s*(.+)$",
                cell
            )
            if inline:
                return self._clean(inline.group(1))

            # OCR may drop punctuation after demographic labels,
            # for example: "Sex Male" or "Age 56 years".
            ocr_inline = re.match(
                rf"(?i)^(?:{labels})\s+(.+)$",
                cell
            )
            if ocr_inline:
                return self._clean(ocr_inline.group(1))

            exact = re.fullmatch(
                rf"(?i)(?:{labels})\s*[:=.-]?",
                cell
            )
            if exact and index + 1 < len(cells):
                return self._clean(cells[index + 1])

        return None

    def _extract_age(self, value):
        match = re.fullmatch(
            r"(?i)\s*(\d{1,3})\s*(?:years?|yrs?)?\s*",
            value
        )
        if not match:
            return None

        age = int(match.group(1))
        return age if 0 <= age <= 120 else None

    def _extract_sex(self, value):
        match = re.fullmatch(r"(?i)\s*(male|female|other)\s*", value)
        return match.group(1).capitalize() if match else None

    def extract(self, text: str) -> dict[str, Any]:
        if not isinstance(text, str) or not text.strip():
            raise ValueError("Clinical report text cannot be empty.")

        lines = [line.strip() for line in text.splitlines() if line.strip()]

        result = {
            "demographics": {"age": None, "sex": None},
            "clinical_history": [],
            "symptoms": [],
            "investigations": [],
            "clinical_findings": [],
            "clinical_sections": {
                "referral": [],
                "oncology_history": [],
                "pathology": [],
                "radiology": [],
                "ecog": [],
            },
            "report_date": None,
            "missing_fields": [],
            "uncertainties": [],
        }

        current_section = None

        for line in lines:
            cells = self._get_cells(line)

            # Section headings establish boundaries.
            section, heading_remainder = self._section_heading(line)

            if section:
                current_section = section

                # Preserve demographic fields appearing after a
                # section heading on the same table row.
                heading_cells = self._get_cells(heading_remainder)

                age_value = self._labeled_value(
                    heading_cells, r"age"
                )
                if age_value:
                    age = self._extract_age(age_value)
                    if age is not None:
                        result["demographics"]["age"] = age

                sex_value = self._labeled_value(
                    heading_cells, r"legal\s+sex|sex|gender"
                )
                if sex_value:
                    sex = self._extract_sex(sex_value)
                    if sex:
                        result["demographics"]["sex"] = sex

                    continue

            # Demographics.
            age_value = self._labeled_value(cells, r"age")
            if age_value:
                age = self._extract_age(age_value)
                if age is not None:
                    result["demographics"]["age"] = age

            sex_value = self._labeled_value(
                cells, r"legal\s+sex|sex|gender"
            )
            if sex_value:
                sex = self._extract_sex(sex_value)
                if sex:
                    result["demographics"]["sex"] = sex

            # Conventional single-line demographic formats.
            if result["demographics"]["age"] is None:
                age_match = re.search(
                    r"(?i)\bage\s*[:=.-]\s*(\d{1,3})\s*"
                    r"(?:years?|yrs?)?\b",
                    line
                )
                if age_match:
                    age = int(age_match.group(1))
                    if 0 <= age <= 120:
                        result["demographics"]["age"] = age

            if result["demographics"]["sex"] is None:
                sex_match = re.search(
                    r"(?i)\b(?:legal\s+sex|sex|gender)"
                    r"\s*[:=.-]\s*(male|female|other)\b",
                    line
                )
                if sex_match:
                    result["demographics"]["sex"] = (
                        sex_match.group(1).capitalize()
                    )

            # Diagnosis may appear inside a longer reconstructed row.
            diagnosis_match = re.search(
                r"(?i)\bdiagnosis\b\s*[:=.-]?\s*(.+)$",
                line
            )
            if diagnosis_match:
                self._add_unique(
                    result["clinical_findings"],
                    diagnosis_match.group(1)
                )

            # Explicit clinical finding labels.
            finding_match = re.search(
                r"(?i)\b(?:clinical\s+findings?|findings?|"
                r"impression|observation|conclusion)\b"
                r"\s*[:=.-]\s*(.+)$",
                line
            )
            if finding_match:
                self._add_unique(
                    result["clinical_findings"],
                    finding_match.group(1)
                )

            # Explicit history labels.
            history_match = re.match(
                r"(?i)^(?:clinical\s+history|medical\s+history|"
                r"history)\s*[:=.-]\s*(.+)$",
                line
            )
            if history_match:
                self._add_unique(
                    result["clinical_history"],
                    history_match.group(1)
                )

            # Symptoms.
            symptom_match = re.match(
                r"(?i)^(?:symptom|symptoms|presenting\s+complaint|"
                r"chief\s+complaint)\s*[:=.-]\s*(.+)$",
                line
            )
            if symptom_match:
                self._add_unique(
                    result["symptoms"],
                    symptom_match.group(1)
                )

            # Investigation table labels.
            investigation_value = self._labeled_value(
                cells,
                r"investigations?|test\s+details|test\s+results?|"
                r"test\s+comments|laboratory\s+result|lab\s+result|"
                r"blood\s+pressure|bp"
            )
            if investigation_value:
                self._add_unique(
                    result["investigations"],
                    investigation_value
                )

            # Collect content only within the active section.
            if current_section in result["clinical_sections"]:
                section_value = " | ".join(cells)

                self._add_unique(
                    result["clinical_sections"][current_section],
                    section_value
                )

                if current_section in ("oncology_history", "referral"):
                    self._add_unique(
                        result["clinical_history"],
                        section_value
                    )

                elif current_section in ("pathology", "radiology", "ecog"):
                    self._add_unique(
                        result["investigations"],
                        section_value
                    )

        if result["demographics"]["age"] is None:
            result["missing_fields"].append("age")

        if result["demographics"]["sex"] is None:
            result["missing_fields"].append("sex")

        if not result["clinical_history"]:
            result["missing_fields"].append("clinical_history")

        if not result["clinical_findings"]:
            result["missing_fields"].append("clinical_findings")

        if result["clinical_sections"]["pathology"]:
            result["uncertainties"].append(
                "Pathology content requires clinician verification."
            )

        if result["clinical_sections"]["radiology"]:
            result["uncertainties"].append(
                "Radiology content requires clinician verification."
            )

        if result["clinical_sections"]["ecog"]:
            result["uncertainties"].append(
                "ECOG or performance-status content requires clinician verification."
            )

        return result
