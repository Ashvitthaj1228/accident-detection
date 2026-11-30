import io
import os
import secrets
import socket
import threading
import time
import uuid
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import qrcode
from flask import (
    Flask,
    abort,
    current_app,
    jsonify,
    make_response,
    request,
    send_file,
    send_from_directory,
    url_for,
)
from PIL import Image, ImageOps, UnidentifiedImageError

from analysis import AccidentDetector, ModelUnavailable
from database import AnalysisDatabase
from image_metadata import extract_capture_time


PROJECT_ROOT = Path(__file__).resolve().parent.parent
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_FORMATS = {
    "JPEG": {".jpg", ".jpeg"},
    "PNG": {".png"},
    "WEBP": {".webp"},
}
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_IMAGE_PIXELS = 25_000_000
PHONE_SESSION_TTL = 10 * 60
PHONE_PAIRING_TTL = 5 * 60
MAX_SIGNAL_BYTES = 1024 * 1024


def local_ipv4_address():
    connection = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        connection.connect(("192.0.2.1", 80))
        return connection.getsockname()[0]
    except OSError:
        return None
    finally:
        connection.close()


def phone_pairing_url():
    parsed = urlsplit(request.url_root)
    hostname = current_app.config.get("PHONE_PAIRING_HOST") or parsed.hostname
    if hostname in {"localhost", "127.0.0.1", "::1"}:
        hostname = local_ipv4_address()
        if not hostname:
            return None
    netloc = f"[{hostname}]" if ":" in hostname else hostname
    port = parsed.port or current_app.config["PHONE_PAIRING_PORT"]
    netloc = f"{netloc}:{port}"
    return urlunsplit(("https", netloc, url_for("phone_camera"), "", ""))


def phone_session_expired(session, now):
    return (
        (not session["connected"] and now - session["created_at"] > PHONE_PAIRING_TTL)
        or now - session["last_activity"] > PHONE_SESSION_TTL
    )


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace(
        "+00:00", "Z"
    )


def image_size_limit_message(limit):
    if limit % (1024 * 1024) == 0:
        display_limit = f"{limit // (1024 * 1024)} MB"
    elif limit % 1024 == 0:
        display_limit = f"{limit // 1024} KB"
    else:
        display_limit = f"{limit} bytes"
    return f"Image exceeds the {display_limit} upload limit."


def create_app(test_config=None, detector=None):
    app = Flask(__name__)
    app.logger.setLevel("INFO")
    app.config.update(
        MAX_IMAGE_BYTES=MAX_IMAGE_BYTES,
        MAX_CONTENT_LENGTH=MAX_IMAGE_BYTES + 64 * 1024,
        DATABASE_PATH=os.environ.get(
            "ROADPULSE_DATABASE",
            str(Path(__file__).resolve().parent / "data" / "roadpulse.sqlite3"),
        ),
        MODEL_DIR=os.environ.get(
            "ROADPULSE_MODEL_DIR",
            str(Path(__file__).resolve().parent / "models" / "detr-traffic-accident"),
        ),
        PHONE_PAIRING_HOST=os.environ.get("ROADPULSE_PHONE_HOST", "10.10.42.249"),
        PHONE_PAIRING_PORT=int(os.environ.get("ROADPULSE_PORT", "5000")),
        CORS_ALLOWED_ORIGINS=os.environ.get(
            "ROADPULSE_CORS_ORIGINS",
            "http://127.0.0.1:5500,http://localhost:5500,"
            "https://127.0.0.1:5500,https://localhost:5500",
        ).split(","),
    )
    if test_config:
        app.config.update(test_config)

    database = AnalysisDatabase(app.config["DATABASE_PATH"])
    database.initialize()
    model = detector or AccidentDetector(app.config["MODEL_DIR"], logger=app.logger)
    app.extensions["roadpulse_database"] = database
    app.extensions["roadpulse_detector"] = model
    phone_sessions = {}
    phone_sessions_lock = threading.Lock()
    app.extensions["roadpulse_phone_sessions"] = phone_sessions
    app.extensions["roadpulse_phone_sessions_lock"] = phone_sessions_lock
    cors_allowed_origins = {
        origin.strip().rstrip("/")
        for origin in app.config["CORS_ALLOWED_ORIGINS"]
        if origin.strip()
    }

    @app.after_request
    def add_cors_headers(response):
        origin = request.headers.get("Origin", "").rstrip("/")
        if origin in cors_allowed_origins:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Methods"] = (
                "GET, POST, DELETE, OPTIONS"
            )
            response.headers["Access-Control-Allow-Headers"] = "Content-Type"
            response.headers["Access-Control-Max-Age"] = "600"
            response.vary.add("Origin")
        return response

    def get_phone_session(token):
        with phone_sessions_lock:
            session = phone_sessions.get(token)
            now = time.monotonic()
            if session and phone_session_expired(session, now):
                phone_sessions.pop(token, None)
                session = None
            if session:
                session["last_activity"] = time.monotonic()
            return session

    def read_signal():
        if not request.is_json:
            return None, (jsonify(error="Signaling data must be JSON."), 415)
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return None, (jsonify(error="Signaling data must be a JSON object."), 400)
        description = payload.get("description")
        if (
            not isinstance(description, dict)
            or description.get("type") not in {"offer", "answer"}
            or not isinstance(description.get("sdp"), str)
            or not description["sdp"].strip()
            or len(description["sdp"]) > MAX_SIGNAL_BYTES
        ):
            return None, (jsonify(error="A valid WebRTC offer or answer is required."), 400)
        return description, None

    @app.get("/")
    def frontend():
        return send_from_directory(PROJECT_ROOT, "index.html")

    @app.get("/phone-camera")
    def phone_camera():
        return send_from_directory(PROJECT_ROOT, "phone-camera.html")

    @app.get("/<path:asset>")
    def frontend_assets(asset):
        if asset not in {"style.css", "script.js", "phone-camera.js"}:
            return jsonify(error="Not found"), 404
        return send_from_directory(PROJECT_ROOT, asset)

    @app.post("/api/phone/sessions")
    def create_phone_session():
        phone_url = phone_pairing_url()
        if not phone_url:
            return jsonify(error="Could not determine the laptop's Wi-Fi address."), 503
        now = time.monotonic()
        with phone_sessions_lock:
            expired = [
                token for token, session in phone_sessions.items()
                if phone_session_expired(session, now)
            ]
            for token in expired:
                phone_sessions.pop(token, None)
            token = secrets.token_urlsafe(32)
            phone_sessions[token] = {
                "offer": None,
                "answer": None,
                "offer_ready": threading.Event(),
                "answer_ready": threading.Event(),
                "latest_result": None,
                "last_activity": now,
                "created_at": now,
                "connected": False,
            }

        phone_url = f"{phone_url}#pair={token}"
        return jsonify(
            token=token,
            phone_url=phone_url,
            qr_url=url_for("phone_pairing_qr", token=token),
            secure=urlsplit(phone_url).scheme == "https",
            expires_in=PHONE_PAIRING_TTL,
        ), 201

    @app.get("/api/phone/sessions/<token>")
    def phone_session_status(token):
        session = get_phone_session(token)
        if not session:
            abort(404)
        return jsonify(
            status="connected" if session["connected"] else "waiting",
            expires_in=(
                PHONE_SESSION_TTL if session["connected"] else PHONE_PAIRING_TTL
            ),
        )

    @app.get("/api/phone/sessions/<token>/qr")
    def phone_pairing_qr(token):
        session = get_phone_session(token)
        if not session:
            abort(404)
        phone_url = phone_pairing_url()
        if not phone_url:
            return jsonify(error="Could not determine the laptop's Wi-Fi address."), 503
        qr = qrcode.QRCode(
            version=None,
            error_correction=qrcode.constants.ERROR_CORRECT_M,
            box_size=8,
            border=4,
        )
        qr.add_data(f"{phone_url}#pair={token}")
        qr.make(fit=True)
        image = qr.make_image(fill_color="black", back_color="white")
        image_bytes = BytesIO()
        image.save(image_bytes, format="PNG")
        image_bytes.seek(0)
        response = make_response(send_file(image_bytes, mimetype="image/png"))
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.post("/api/phone/sessions/<token>/offer")
    def post_phone_offer(token):
        description, error = read_signal()
        if error:
            return error
        if description["type"] != "offer":
            return jsonify(error="This endpoint accepts only a WebRTC offer."), 400
        with phone_sessions_lock:
            session = phone_sessions.get(token)
            if not session or phone_session_expired(session, time.monotonic()):
                phone_sessions.pop(token, None)
                abort(404)
            if session["offer"] is not None:
                return jsonify(error="A phone offer has already been submitted."), 409
            session["offer"] = description
            session["last_activity"] = time.monotonic()
            session["offer_ready"].set()
        return jsonify(status="offer received"), 202

    @app.get("/api/phone/sessions/<token>/offer")
    def get_phone_offer(token):
        session = get_phone_session(token)
        if not session:
            abort(404)
        session["offer_ready"].wait(timeout=20)
        with phone_sessions_lock:
            session = phone_sessions.get(token)
            if not session:
                abort(404)
            description = session["offer"]
            if description is None:
                return "", 204
            session["offer"] = None
            session["offer_ready"].clear()
            session["last_activity"] = time.monotonic()
        return jsonify(description=description)

    @app.post("/api/phone/sessions/<token>/answer")
    def post_phone_answer(token):
        description, error = read_signal()
        if error:
            return error
        if description["type"] != "answer":
            return jsonify(error="This endpoint accepts only a WebRTC answer."), 400
        with phone_sessions_lock:
            session = phone_sessions.get(token)
            if not session or phone_session_expired(session, time.monotonic()):
                phone_sessions.pop(token, None)
                abort(404)
            if session["answer"] is not None:
                return jsonify(error="A WebRTC answer has already been submitted."), 409
            session["answer"] = description
            session["last_activity"] = time.monotonic()
            session["answer_ready"].set()
        return jsonify(status="answer received"), 202

    @app.get("/api/phone/sessions/<token>/answer")
    def get_phone_answer(token):
        session = get_phone_session(token)
        if not session:
            abort(404)
        session["answer_ready"].wait(timeout=20)
        with phone_sessions_lock:
            session = phone_sessions.get(token)
            if not session:
                abort(404)
            description = session["answer"]
            if description is None:
                return "", 204
            session["answer"] = None
            session["answer_ready"].clear()
            session["last_activity"] = time.monotonic()
        return jsonify(description=description)

    @app.post("/api/phone/sessions/<token>/heartbeat")
    def phone_session_heartbeat(token):
        session = get_phone_session(token)
        if not session:
            abort(404)
        with phone_sessions_lock:
            if phone_sessions.get(token) is not session:
                abort(404)
            session["connected"] = True
            session["last_activity"] = time.monotonic()
        return jsonify(status="active")

    @app.route("/api/phone/sessions/<token>/result", methods=["GET", "POST"])
    def phone_session_result(token):
        session = get_phone_session(token)
        if not session:
            abort(404)

        if request.method == "GET":
            return jsonify(result=session["latest_result"])

        if not request.is_json:
            return jsonify(error="Analysis result must be JSON."), 415
        payload = request.get_json(silent=True)
        result = payload.get("result") if isinstance(payload, dict) else None
        if not isinstance(result, dict):
            return jsonify(error="A valid analysis result is required."), 400
        if (
            not isinstance(result.get("id"), int)
            or isinstance(result.get("id"), bool)
            or result.get("status")
            not in {"possible_accident", "no_accident_detected", "uncertain"}
            or not isinstance(result.get("message"), str)
            or not result["message"].strip()
        ):
            return jsonify(error="The analysis result has an invalid status or message."), 400

        confidence = result.get("detection_confidence")
        if confidence is not None and (
            not isinstance(confidence, (int, float))
            or isinstance(confidence, bool)
            or not 0 <= confidence <= 1
        ):
            return jsonify(error="The analysis detection score is invalid."), 400

        session["latest_result"] = {
            key: result[key]
            for key in (
                "id",
                "status",
                "detection_confidence",
                "message",
                "capture_time",
                "uploaded_at",
                "disclaimer",
                "detections",
            )
            if key in result
        }
        return jsonify(status="result received"), 202

    @app.delete("/api/phone/sessions/<token>")
    def delete_phone_session(token):
        with phone_sessions_lock:
            phone_sessions.pop(token, None)
        return "", 204

    @app.get("/api/health")
    def health():
        return jsonify(
            status="ok",
            model_available=model.is_available(),
            max_upload_bytes=app.config["MAX_IMAGE_BYTES"],
        )

    @app.post("/api/analyze")
    def analyze():
        uploaded = request.files.get("image")
        if uploaded is None or not uploaded.filename:
            return jsonify(error="Choose an image file to analyze."), 400

        suffix = Path(uploaded.filename).suffix.lower()
        if suffix not in ALLOWED_EXTENSIONS:
            return jsonify(
                error="Unsupported file extension. Use JPEG, PNG, or WEBP."
            ), 400

        content = uploaded.stream.read(app.config["MAX_IMAGE_BYTES"] + 1)
        if not content:
            return jsonify(error="The uploaded file is empty."), 400
        if len(content) > app.config["MAX_IMAGE_BYTES"]:
            return jsonify(error=image_size_limit_message(app.config["MAX_IMAGE_BYTES"])), 413

        try:
            with Image.open(io.BytesIO(content)) as image:
                image_format = image.format
                image.verify()
            if suffix not in ALLOWED_FORMATS.get(image_format, set()):
                return jsonify(
                    error="The file extension does not match its image content."
                ), 400

            with Image.open(io.BytesIO(content)) as image:
                if image.width * image.height > MAX_IMAGE_PIXELS:
                    return jsonify(
                        error="Image dimensions are too large to process safely."
                    ), 413
                capture_time = extract_capture_time(image)
                image.load()
                rgb_image = ImageOps.exif_transpose(image).convert("RGB")
        except (
            UnidentifiedImageError,
            OSError,
            ValueError,
            Image.DecompressionBombError,
        ):
            return jsonify(error="The uploaded file is not a valid supported image."), 400

        image_reference = f"{uuid.uuid4().hex}{suffix}"
        uploaded_at = utc_now()
        try:
            result = model.analyze(rgb_image)
            analysis_status = result["status"]
            response_status = 201
            error_message = None
        except ModelUnavailable as error:
            result = {
                "status": "uncertain",
                "detection_confidence": None,
                "model_available": False,
                "message": (
                    "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED. Analysis could not "
                    "be completed reliably. "
                    f"{error}"
                ),
            }
            analysis_status = result["status"]
            response_status = 503
            error_message = str(error)
        except Exception:
            app.logger.exception("Accident image analysis failed")
            result = {
                "status": "uncertain",
                "detection_confidence": None,
                "model_available": True,
                "message": (
                    "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED. Analysis could not "
                    "be completed reliably. "
                    "Please try another image."
                ),
            }
            analysis_status = result["status"]
            response_status = 500
            error_message = "Image analysis failed."

        record_id = database.insert_analysis(
            image_reference=image_reference,
            capture_time=capture_time,
            uploaded_at=uploaded_at,
            status=analysis_status,
            detection_confidence=result.get("detection_confidence"),
            message=result.get("message"),
            error_message=error_message,
        )
        response = {
            "id": record_id,
            "image_reference": image_reference,
            "status": result["status"],
            "model_available": result.get("model_available", True),
            "detection_confidence": result.get("detection_confidence"),
            "message": result.get("message"),
            "detections": result.get("detections", []),
            "capture_time": capture_time,
            "uploaded_at": uploaded_at,
            "disclaimer": (
                "Prototype assessment only; not a confirmed diagnosis or an "
                "emergency-services decision."
            ),
        }
        return jsonify(response), response_status

    @app.get("/api/history")
    def history():
        try:
            limit = int(request.args.get("limit", "20"))
        except ValueError:
            return jsonify(error="limit must be an integer from 1 to 100."), 400
        if not 1 <= limit <= 100:
            return jsonify(error="limit must be an integer from 1 to 100."), 400
        return jsonify(analyses=database.get_history(limit))

    @app.errorhandler(413)
    def request_too_large(_error):
        return jsonify(error=image_size_limit_message(app.config["MAX_IMAGE_BYTES"])), 413

    return app


app = create_app()


if __name__ == "__main__":
    certificate = os.environ.get("ROADPULSE_TLS_CERT")
    private_key = os.environ.get("ROADPULSE_TLS_KEY")
    if bool(certificate) != bool(private_key):
        raise RuntimeError("Set both ROADPULSE_TLS_CERT and ROADPULSE_TLS_KEY for HTTPS.")
    app.run(
        host=os.environ.get("ROADPULSE_HOST", "0.0.0.0"),
        port=app.config["PHONE_PAIRING_PORT"],
        debug=False,
        ssl_context=(certificate, private_key) if certificate else None,
    )
