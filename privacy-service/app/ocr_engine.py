
from pathlib import Path

import pytesseract
from PIL import (
    Image,
    ImageEnhance,
    ImageFilter,
    ImageOps,
    UnidentifiedImageError
)


class OCREngine:
    """
    Local OCR engine for extracting text from medical report images.
    """

    def __init__(self):
        pytesseract.pytesseract.tesseract_cmd = (
            r"C:\Program Files\Tesseract-OCR\tesseract.exe"
        )

    def preprocess_image(self, image):
        """
        Improve image quality before OCR processing.
        """

        # Convert image to grayscale.
        image = ImageOps.grayscale(image)

        # Enlarge image to improve character recognition.
        width, height = image.size
        image = image.resize(
            (width * 2, height * 2),
            Image.Resampling.LANCZOS
        )

        # Improve contrast.
        image = ImageEnhance.Contrast(image).enhance(2.0)

        # Apply a mild sharpening filter.
        image = image.filter(ImageFilter.SHARPEN)

        return image

    def extract_text(self, image_path: str) -> dict:
        """
        Extract text and word-level confidence from an image.
        """

        path = Path(image_path)

        if not path.exists():
            return {
                "status": "error",
                "text": "",
                "average_confidence": 0,
                "message": "Image file does not exist."
            }

        try:
            with Image.open(path) as original_image:

                processed_image = self.preprocess_image(
                    original_image.convert("RGB")
                )

                # OCR configuration for document text.
                config = "--oem 3 --psm 6"

                # Extract text.
                extracted_text = pytesseract.image_to_string(
                    processed_image,
                    lang="eng",
                    config=config
                ).strip()

                # Obtain word-level confidence measurements.
                ocr_data = pytesseract.image_to_data(
                    processed_image,
                    lang="eng",
                    config=config,
                    output_type=pytesseract.Output.DICT
                )

                confidence_values = []

                for value in ocr_data["conf"]:
                    try:
                        confidence = float(value)

                        if confidence >= 0:
                            confidence_values.append(confidence)

                    except (ValueError, TypeError):
                        continue

                average_confidence = (
                    round(
                        sum(confidence_values) / len(confidence_values),
                        2
                    )
                    if confidence_values
                    else 0
                )

            if not extracted_text:
                return {
                    "status": "empty",
                    "text": "",
                    "average_confidence": average_confidence,
                    "message": "No readable text detected."
                }

            return {
                "status": "success",
                "text": extracted_text,
                "average_confidence": average_confidence,
                "message": "OCR extraction completed. Clinical verification required."
            }

        except UnidentifiedImageError:
            return {
                "status": "error",
                "text": "",
                "average_confidence": 0,
                "message": "Unsupported or invalid image file."
            }

        except Exception as error:
            return {
                "status": "error",
                "text": "",
                "average_confidence": 0,
                "message": f"OCR processing failed: {error}"
            }
    def extract_text_from_image(self, image) -> str:
            return pytesseract.image_to_string(
                image,
                lang="eng",
                config="--oem 3 --psm 6"
            ).strip()