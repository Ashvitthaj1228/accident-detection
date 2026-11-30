import io
import json
import sqlite3
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch

import qrcode
from PIL import Image

from app import create_app
from analysis import (
    UNCERTAIN_MESSAGE,
    AccidentDetector,
    ModelUnavailable,
    interpret_detections,
)
from database import AnalysisDatabase
from image_metadata import extract_capture_time


class FakeDetector:
    def __init__(self, result=None, error=None):
        self.result = result or {
            "status": "uncertain",
            "detection_confidence": None,
            "model_available": True,
            "message": UNCERTAIN_MESSAGE,
        }
        self.error = error
        self.analyzed_images = []

    def is_available(self):
        return True

    def analyze(self, image):
        self.analyzed_images.append((image.mode, image.size))
        if self.error:
            raise self.error
        return self.result


def png_bytes():
    image = Image.new("RGB", (32, 24), color=(30, 80, 120))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


class RoadPulseApiTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.database_path = Path(self.temp_dir.name) / "test.sqlite3"
        self.app = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": str(self.database_path),
                "MAX_IMAGE_BYTES": 2048,
            },
            detector=FakeDetector(),
        )
        self.client = self.app.test_client()

    def tearDown(self):
        self.temp_dir.cleanup()

    def upload(self, name="sample.png", data=None):
        return self.client.post(
            "/api/analyze",
            data={"image": (io.BytesIO(data or png_bytes()), name)},
            content_type="multipart/form-data",
        )

    def test_health_and_frontend_routes(self):
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        frontend_response = self.client.get("/")
        script_response = self.client.get("/script.js")
        style_response = self.client.get("/style.css")
        phone_response = self.client.get("/phone-camera")
        phone_script_response = self.client.get("/phone-camera.js")
        self.assertEqual(frontend_response.status_code, 200)
        self.assertEqual(script_response.status_code, 200)
        self.assertEqual(style_response.status_code, 200)
        self.assertEqual(phone_response.status_code, 200)
        self.assertEqual(phone_script_response.status_code, 200)
        self.assertEqual(phone_response.mimetype, "text/html")
        self.assertEqual(phone_script_response.mimetype, "text/javascript")
        self.assertEqual(style_response.mimetype, "text/css")
        self.assertIn(b"RoadPulse Phone Camera", phone_response.data)
        self.assertIn(b"<style>", phone_response.data)
        self.assertIn(b"phone-camera.js", phone_response.data)
        self.assertIn(b"getUserMedia", phone_script_response.data)
        frontend_response.close()
        script_response.close()
        style_response.close()
        phone_response.close()
        phone_script_response.close()

    def test_local_frontend_cors_and_phone_signaling_preflight(self):
        origin = "http://127.0.0.1:5500"
        history = self.client.get(
            "/api/history?limit=8",
            headers={"Origin": origin},
        )
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.headers["Access-Control-Allow-Origin"], origin)
        self.assertIn("Origin", history.headers["Vary"])

        preflight = self.client.options(
            "/api/phone/sessions/example-token/offer",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        self.assertEqual(preflight.status_code, 200)
        self.assertEqual(preflight.headers["Access-Control-Allow-Origin"], origin)
        self.assertIn("POST", preflight.headers["Access-Control-Allow-Methods"])
        self.assertEqual(preflight.headers["Access-Control-Allow-Headers"], "Content-Type")

    def test_cors_does_not_allow_unconfigured_frontend_origins(self):
        response = self.client.get(
            "/api/history",
            headers={"Origin": "http://127.0.0.1:5501"},
        )
        self.assertNotIn("Access-Control-Allow-Origin", response.headers)

    def test_phone_camera_signaling_session(self):
        created = self.client.post(
            "/api/phone/sessions",
            base_url="https://roadpulse.test",
        )
        self.assertEqual(created.status_code, 201)
        session = created.get_json()
        token = session["token"]
        self.assertGreaterEqual(len(token), 40)
        self.assertTrue(
            session["phone_url"].startswith(
                "https://10.10.42.249:5000/phone-camera#pair="
            )
        )
        self.assertTrue(session["secure"])
        self.assertEqual(session["expires_in"], 5 * 60)
        qr_payloads = []

        class CapturingQRCode(qrcode.QRCode):
            def add_data(self, data, *args, **kwargs):
                qr_payloads.append(data)
                return super().add_data(data, *args, **kwargs)

        with patch("app.qrcode.QRCode", CapturingQRCode):
            qr_response = self.client.get(
                f"/api/phone/sessions/{token}/qr",
                base_url="https://roadpulse.test",
            )
        self.assertEqual(qr_response.status_code, 200)
        self.assertEqual(qr_response.mimetype, "image/png")
        self.assertTrue(qr_response.data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(qr_payloads, [session["phone_url"]])
        qr_response.close()
        waiting = self.client.get(f"/api/phone/sessions/{token}").get_json()
        self.assertEqual(waiting, {"status": "waiting", "expires_in": 5 * 60})

        offer = {"type": "offer", "sdp": "v=0\r\n"}
        response = self.client.post(
            f"/api/phone/sessions/{token}/offer",
            json={"description": offer},
        )
        self.assertEqual(response.status_code, 202)
        self.assertEqual(
            self.client.get(f"/api/phone/sessions/{token}/offer").get_json(),
            {"description": offer},
        )

        answer = {"type": "answer", "sdp": "v=0\r\n"}
        response = self.client.post(
            f"/api/phone/sessions/{token}/answer",
            json={"description": answer},
        )
        self.assertEqual(response.status_code, 202)
        self.assertEqual(
            self.client.get(f"/api/phone/sessions/{token}/answer").get_json(),
            {"description": answer},
        )

        self.assertEqual(
            self.client.get(f"/api/phone/sessions/{token}/result").get_json(),
            {"result": None},
        )
        analysis_result = {
            "id": 12,
            "status": "possible_accident",
            "detection_confidence": 0.82,
            "message": "⚠️ ACCIDENT DETECTED — Please review immediately.",
            "detections": [
                {
                    "label": "accident",
                    "score": 0.82,
                    "bbox_xyxy_pixels": [1.0, 2.0, 20.0, 24.0],
                }
            ],
            "capture_time": None,
            "uploaded_at": "2026-10-23T17:30:00Z",
            "disclaimer": "Prototype assessment only.",
        }
        published = self.client.post(
            f"/api/phone/sessions/{token}/result",
            json={"result": analysis_result},
        )
        self.assertEqual(published.status_code, 202)
        self.assertEqual(
            self.client.get(f"/api/phone/sessions/{token}/result").get_json(),
            {"result": analysis_result},
        )
        self.assertEqual(
            self.client.post(f"/api/phone/sessions/{token}/heartbeat").get_json(),
            {"status": "active"},
        )
        connected = self.client.get(f"/api/phone/sessions/{token}").get_json()
        self.assertEqual(connected, {"status": "connected", "expires_in": 10 * 60})
        self.assertEqual(
            self.client.delete(f"/api/phone/sessions/{token}").status_code,
            204,
        )
        self.assertEqual(self.client.get(f"/api/phone/sessions/{token}").status_code, 404)
        self.assertEqual(
            self.client.post(
                f"/api/phone/sessions/{token}/offer",
                json={"description": offer},
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.get(f"/api/phone/sessions/{token}/result").status_code,
            404,
        )

    def test_phone_pairing_url_stays_https_from_http_dashboard(self):
        created = self.client.post(
            "/api/phone/sessions",
            base_url="http://roadpulse.test",
        )
        self.assertEqual(created.status_code, 201)
        session = created.get_json()
        self.assertTrue(
            session["phone_url"].startswith(
                "https://10.10.42.249:5000/phone-camera#pair="
            )
        )
        self.assertTrue(session["secure"])

    def test_phone_signaling_rejects_invalid_descriptions(self):
        created = self.client.post("/api/phone/sessions").get_json()
        response = self.client.post(
            f"/api/phone/sessions/{created['token']}/offer",
            json={"description": {"type": "offer", "sdp": ""}},
        )
        self.assertEqual(response.status_code, 400)

    def test_phone_result_rejects_invalid_status_or_score(self):
        token = self.client.post("/api/phone/sessions").get_json()["token"]
        invalid_results = [
            {
                "id": 1,
                "status": "maybe_accident",
                "message": "Invalid status.",
                "detection_confidence": None,
            },
            {
                "id": 1,
                "status": "possible_accident",
                "message": "Invalid score.",
                "detection_confidence": 1.2,
            },
        ]
        for result in invalid_results:
            response = self.client.post(
                f"/api/phone/sessions/{token}/result",
                json={"result": result},
            )
            self.assertEqual(response.status_code, 400)

    def test_phone_result_accepts_no_accident_and_analysis_error(self):
        token = self.client.post("/api/phone/sessions").get_json()["token"]
        for result in [
            {
                "id": 1,
                "status": "no_accident_detected",
                "detection_confidence": None,
                "message": "No accident detected in this image.",
            },
            {
                "id": 2,
                "status": "uncertain",
                "detection_confidence": None,
                "message": "Model unavailable.",
            },
        ]:
            response = self.client.post(
                f"/api/phone/sessions/{token}/result",
                json={"result": result},
            )
            self.assertEqual(response.status_code, 202)
            self.assertEqual(
                self.client.get(f"/api/phone/sessions/{token}/result").get_json(),
                {"result": result},
            )

    def test_valid_image_analysis_and_history_persistence(self):
        response = self.upload()
        self.assertEqual(response.status_code, 201)
        self.assertEqual(
            self.app.extensions["roadpulse_detector"].analyzed_images,
            [("RGB", (32, 24))],
        )
        result = response.get_json()
        self.assertEqual(result["status"], "uncertain")
        self.assertEqual(result["message"], UNCERTAIN_MESSAGE)
        self.assertEqual(result["detections"], [])
        self.assertIsNone(result["capture_time"]["original"])
        self.assertTrue(result["uploaded_at"].endswith("Z"))

        history = self.client.get("/api/history").get_json()["analyses"]
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["id"], result["id"])
        self.assertEqual(history[0]["status"], result["status"])
        self.assertEqual(history[0]["message"], result["message"])
        self.assertEqual(
            history[0]["detection_confidence"], result["detection_confidence"]
        )
        self.assertIsNone(history[0]["capture_time"]["iso"])

    def test_analysis_response_includes_detector_detections(self):
        detections = [
            {
                "label_id": 1,
                "label": "accident",
                "score": 0.82,
                "bbox_xyxy_pixels": [1.0, 2.0, 20.0, 24.0],
            }
        ]
        self.app.extensions["roadpulse_detector"].result = {
            "status": "possible_accident",
            "detection_confidence": 0.82,
            "model_available": True,
            "message": "⚠️ ACCIDENT DETECTED — Please review immediately.",
            "detections": detections,
        }

        response = self.upload()

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["detections"], detections)

        restarted_app = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": str(self.database_path),
            },
            detector=FakeDetector(),
        )
        records = restarted_app.test_client().get("/api/history").get_json()["analyses"]
        self.assertEqual(len(records), 1)

    def test_exif_orientation_is_applied_before_model_inference(self):
        image = Image.new("RGB", (32, 24), color=(30, 80, 120))
        exif = image.getexif()
        exif[274] = 6
        buffer = io.BytesIO()
        image.save(buffer, format="JPEG", exif=exif)

        response = self.upload(name="rotated.jpg", data=buffer.getvalue())

        self.assertEqual(response.status_code, 201)
        self.assertEqual(
            self.app.extensions["roadpulse_detector"].analyzed_images,
            [("RGB", (24, 32))],
        )

    def test_rejects_unsupported_extension(self):
        response = self.upload(name="sample.gif")
        self.assertEqual(response.status_code, 400)

    def test_rejects_extension_that_does_not_match_content(self):
        response = self.upload(name="sample.jpg")
        self.assertEqual(response.status_code, 400)

    def test_rejects_malformed_image(self):
        response = self.upload(data=b"not an image")
        self.assertEqual(response.status_code, 400)

    def test_rejects_oversized_request(self):
        response = self.upload(data=b"x" * 3000)
        self.assertEqual(response.status_code, 413)
        self.assertIn("2 KB", response.get_json()["error"])

    def test_model_unavailable_is_uncertain_and_persisted(self):
        self.app = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": str(self.database_path),
            },
            detector=FakeDetector(error=ModelUnavailable("Model missing.")),
        )
        client = self.app.test_client()
        response = client.post(
            "/api/analyze",
            data={"image": (io.BytesIO(png_bytes()), "sample.png")},
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 503)
        result = response.get_json()
        self.assertEqual(result["status"], "uncertain")
        self.assertIn("could not be completed reliably", result["message"])
        history = client.get("/api/history").get_json()["analyses"][0]
        self.assertEqual(
            history["status"],
            result["status"],
        )
        self.assertEqual(history["message"], result["message"])

    def test_missing_model_files_return_uncertain(self):
        detector = AccidentDetector(Path(self.temp_dir.name) / "missing-model")
        self.app = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": str(self.database_path),
            },
            detector=detector,
        )
        client = self.app.test_client()

        self.assertFalse(client.get("/api/health").get_json()["model_available"])
        response = client.post(
            "/api/analyze",
            data={"image": (io.BytesIO(png_bytes()), "sample.png")},
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.get_json()["status"], "uncertain")

    def test_inference_failure_is_uncertain_and_persisted(self):
        self.app = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": str(self.database_path),
            },
            detector=FakeDetector(error=RuntimeError("Inference failed.")),
        )
        client = self.app.test_client()
        response = client.post(
            "/api/analyze",
            data={"image": (io.BytesIO(png_bytes()), "sample.png")},
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 500)
        result = response.get_json()
        self.assertEqual(result["status"], "uncertain")
        self.assertIn("could not be completed reliably", result["message"])
        history = client.get("/api/history").get_json()["analyses"][0]
        self.assertEqual(history["status"], result["status"])
        self.assertEqual(history["message"], result["message"])

    def test_possible_accident_status_and_score_match_history(self):
        expected_message = "⚠️ ACCIDENT DETECTED — Please review immediately."
        self.app = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": str(self.database_path),
            },
            detector=FakeDetector(
                result={
                    "status": "possible_accident",
                    "detection_confidence": 0.82,
                    "model_available": True,
                    "message": expected_message,
                }
            ),
        )
        client = self.app.test_client()
        response = client.post(
            "/api/analyze",
            data={"image": (io.BytesIO(png_bytes()), "sample.png")},
            content_type="multipart/form-data",
        )
        result = response.get_json()
        history = client.get("/api/history").get_json()["analyses"][0]

        self.assertEqual(result["status"], "possible_accident")
        self.assertEqual(result["message"], expected_message)
        self.assertEqual(history["status"], result["status"])
        self.assertEqual(history["message"], result["message"])
        self.assertEqual(history["detection_confidence"], result["detection_confidence"])

    def test_explicit_no_accident_result_is_preserved_by_api_and_history(self):
        expected_message = "No accident detected in this image."
        self.app = create_app(
            {
                "TESTING": True,
                "DATABASE_PATH": str(self.database_path),
            },
            detector=FakeDetector(
                result={
                    "status": "no_accident_detected",
                    "detection_confidence": None,
                    "model_available": True,
                    "message": expected_message,
                }
            ),
        )
        client = self.app.test_client()
        response = client.post(
            "/api/analyze",
            data={"image": (io.BytesIO(png_bytes()), "sample.png")},
            content_type="multipart/form-data",
        )
        result = response.get_json()
        history = client.get("/api/history").get_json()["analyses"][0]

        self.assertEqual(response.status_code, 201)
        self.assertEqual(result["status"], "no_accident_detected")
        self.assertEqual(result["message"], expected_message)
        self.assertEqual(history["status"], result["status"])
        self.assertEqual(history["message"], result["message"])

    def test_database_adds_message_column_to_existing_analysis_table(self):
        database_path = Path(self.temp_dir.name) / "legacy.sqlite3"
        connection = sqlite3.connect(database_path)
        try:
            connection.execute(
                """
                CREATE TABLE analyses (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    image_reference TEXT NOT NULL UNIQUE,
                    capture_time_json TEXT NOT NULL,
                    uploaded_at TEXT NOT NULL,
                    status TEXT NOT NULL,
                    detection_confidence REAL,
                    error_message TEXT
                )
                """
            )
        finally:
            connection.close()

        AnalysisDatabase(database_path).initialize()

        connection = sqlite3.connect(database_path)
        try:
            columns = {
                row[1]
                for row in connection.execute("PRAGMA table_info(analyses)")
            }
        finally:
            connection.close()
        self.assertIn("message", columns)

    def test_invalid_history_limit(self):
        self.assertEqual(self.client.get("/api/history?limit=0").status_code, 400)


class CaptureTimeTests(unittest.TestCase):
    def test_reads_exif_time_with_explicit_offset(self):
        class ExifData(dict):
            def get_ifd(self, _ifd):
                return {36867: "2026:10:22 10:15:00", 36881: "+05:30"}

        class ImageWithExif:
            def getexif(self):
                return ExifData()

        result = extract_capture_time(ImageWithExif())
        self.assertEqual(result["iso"], "2026-10-22T10:15:00+05:30")
        self.assertTrue(result["timezone_known"])

    def test_preserves_capture_time_when_timezone_is_ambiguous(self):
        class ExifData(dict):
            def get_ifd(self, _ifd):
                return {36867: "2026:10:22 10:15:00"}

        class ImageWithExif:
            def getexif(self):
                return ExifData()

        result = extract_capture_time(ImageWithExif())
        self.assertEqual(result["original"], "2026:10:22 10:15:00")
        self.assertEqual(result["iso"], "2026-10-22T10:15:00")
        self.assertFalse(result["timezone_known"])

    def test_missing_capture_metadata_returns_null_values(self):
        image = Image.new("RGB", (8, 8))
        result = extract_capture_time(image)
        self.assertIsNone(result["original"])
        self.assertIsNone(result["iso"])
        self.assertIsNone(result["source"])


class DetectionInterpretationTests(unittest.TestCase):
    labels = {"0": "accident", "1": "accident", "2": "vehicle"}

    def test_score_at_threshold_is_possible_accident(self):
        result = interpret_detections([0.5], [0], self.labels)
        self.assertEqual(result["status"], "possible_accident")
        self.assertEqual(result["detection_confidence"], 0.5)
        self.assertEqual(
            result["message"],
            "⚠️ ACCIDENT DETECTED — Please review immediately.",
        )

    def test_second_accident_label_id_is_mapped_as_accident(self):
        result = interpret_detections([0.91], [1], self.labels)
        self.assertEqual(result["status"], "possible_accident")
        self.assertEqual(result["detection_confidence"], 0.91)

    def test_vehicle_detection_without_threshold_accident_is_uncertain(self):
        result = interpret_detections([0.49, 0.92], [1, 2], self.labels)
        self.assertEqual(result["status"], "uncertain")
        self.assertEqual(result["detection_confidence"], 0.49)
        self.assertEqual(result["message"], UNCERTAIN_MESSAGE)

    def test_observed_lorry_car_image_vehicle_only_output_stays_uncertain(self):
        scores = [0.8883, 0.9716, 0.9401, 0.9762, 0.0549, 0.8525, 0.9613]
        label_ids = [2, 2, 2, 2, 2, 2, 2]

        result = interpret_detections(scores, label_ids, self.labels)

        self.assertEqual(result["status"], "uncertain")
        self.assertIsNone(result["detection_confidence"])
        self.assertEqual(result["message"], UNCERTAIN_MESSAGE)

    def test_no_detections_require_manual_review(self):
        result = interpret_detections([], [], self.labels)
        self.assertEqual(result["status"], "uncertain")
        self.assertIsNone(result["detection_confidence"])
        self.assertEqual(result["message"], UNCERTAIN_MESSAGE)

    def test_accident_detection_below_threshold_is_uncertain(self):
        result = interpret_detections([0.49], [0], self.labels)
        self.assertEqual(result["status"], "uncertain")
        self.assertEqual(result["detection_confidence"], 0.49)

    def test_inference_logs_detected_labels_scores_and_original_image_boxes(self):
        class CapturingLogger:
            def __init__(self):
                self.messages = []

            def info(self, message, *args):
                self.messages.append(message % args)

        class FakeTorch:
            @staticmethod
            def inference_mode():
                return nullcontext()

            @staticmethod
            def tensor(value):
                return value

        class FakeProcessor:
            def __call__(self, **_kwargs):
                return {}

            def post_process_object_detection(self, _outputs, threshold, target_sizes):
                self.threshold = threshold
                self.target_sizes = target_sizes
                return [{
                    "scores": [0.91, 0.48],
                    "labels": [2, 1],
                    "boxes": [
                        [1.2, 3.4, 27.8, 29.6],
                        [5.0, 6.0, 20.0, 24.0],
                    ],
                }]

        class FakeModel:
            config = type("Config", (), {"id2label": DetectionInterpretationTests.labels})()

            def __call__(self, **_inputs):
                return object()

        logger = CapturingLogger()
        processor = FakeProcessor()
        detector = AccidentDetector("unused-model-dir", logger=logger)
        detector._processor = processor
        detector._model = FakeModel()
        detector._torch = FakeTorch

        result = detector.analyze(Image.new("RGB", (32, 24)))

        self.assertEqual(result["status"], "uncertain")
        self.assertEqual(result["detection_confidence"], 0.48)
        self.assertEqual(processor.threshold, 0.05)
        self.assertEqual(processor.target_sizes, [(24, 32)])
        self.assertEqual(len(logger.messages), 1)
        logged = json.loads(logger.messages[0].split(": ", 1)[1])
        self.assertEqual(result["detections"], logged["detections"])
        self.assertEqual(logged["status"], "uncertain")
        self.assertEqual(logged["accident_threshold"], 0.5)
        self.assertEqual(logged["candidate_score_floor"], 0.05)
        self.assertEqual(logged["boxes"], "xyxy pixels in original image")
        self.assertEqual(
            logged["detections"],
            [
                {
                    "label_id": 2,
                    "label": "vehicle",
                    "score": 0.91,
                    "bbox_xyxy_pixels": [1.2, 3.4, 27.8, 29.6],
                },
                {
                    "label_id": 1,
                    "label": "accident",
                    "score": 0.48,
                    "bbox_xyxy_pixels": [5.0, 6.0, 20.0, 24.0],
                },
            ],
        )


if __name__ == "__main__":
    unittest.main()
