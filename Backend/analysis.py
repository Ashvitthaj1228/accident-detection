import json
import logging
from pathlib import Path
from threading import Lock


class ModelUnavailable(RuntimeError):
    pass


UNCERTAIN_MESSAGE = (
    "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED. No accident region met the "
    "configured detection threshold; this does not establish that no accident "
    "occurred."
)


def interpret_detections(scores, label_ids, id_to_label, threshold=0.5):
    accident_scores = []
    for score, label_id in zip(scores, label_ids):
        label_name = id_to_label.get(
            str(int(label_id)), id_to_label.get(int(label_id), "")
        )
        if str(label_name).strip().lower() == "accident":
            accident_scores.append(float(score))

    if accident_scores:
        confidence = max(accident_scores)
        if confidence >= threshold:
            return {
                "status": "possible_accident",
                "detection_confidence": round(confidence, 4),
                "model_available": True,
                "message": "⚠️ ACCIDENT DETECTED — Please review immediately.",
            }

    return {
        "status": "uncertain",
        "detection_confidence": (
            round(max(accident_scores), 4) if accident_scores else None
        ),
        "model_available": True,
        "message": UNCERTAIN_MESSAGE,
    }


class AccidentDetector:
    """Runs the pinned DETR traffic-accident object detector from local files."""

    threshold = 0.5

    def __init__(self, model_dir, logger=None):
        self.model_dir = Path(model_dir)
        self.logger = logger or logging.getLogger(__name__)
        self._processor = None
        self._model = None
        self._torch = None
        self._load_lock = Lock()

    def is_available(self):
        return (
            (self.model_dir / "config.json").is_file()
            and (self.model_dir / "preprocessor_config.json").is_file()
            and (self.model_dir / "model.safetensors").is_file()
        )

    def _load(self):
        if self._model is not None:
            return
        with self._load_lock:
            if self._model is not None:
                return
            if not self.is_available():
                raise ModelUnavailable(
                    "The accident-detection model is not installed. Follow the "
                    "README instructions to download the pinned model."
                )
            try:
                import torch
                from transformers import DetrConfig, DetrForObjectDetection, DetrImageProcessor
            except ImportError as error:
                raise ModelUnavailable(
                    "AI dependencies are missing. Install Backend/requirements.txt "
                    "inside the project virtual environment."
                ) from error

            try:
                config = DetrConfig.from_pretrained(
                    str(self.model_dir), local_files_only=True
                )
                config.use_pretrained_backbone = False
                self._processor = DetrImageProcessor.from_pretrained(
                    str(self.model_dir), local_files_only=True
                )
                self._model, loading_info = DetrForObjectDetection.from_pretrained(
                    str(self.model_dir),
                    config=config,
                    local_files_only=True,
                    output_loading_info=True,
                )
                if any(
                    loading_info[key]
                    for key in ("missing_keys", "unexpected_keys", "mismatched_keys")
                ):
                    raise ModelUnavailable(
                        "The local accident model weights do not match the model config."
                    )
                self._model.eval()
                self._torch = torch
            except ModelUnavailable:
                raise
            except (ImportError, OSError, ValueError, RuntimeError) as error:
                raise ModelUnavailable(
                    "The local accident-detection model could not be loaded."
                ) from error

    def analyze(self, image):
        self._load()
        inputs = self._processor(images=image, return_tensors="pt")
        with self._torch.inference_mode():
            outputs = self._model(**inputs)

        target_sizes = self._torch.tensor([image.size[::-1]])
        detections = self._processor.post_process_object_detection(
            outputs, threshold=0.05, target_sizes=target_sizes
        )[0]

        id_to_label = self._model.config.id2label
        logged_detections = []
        for score, label_id, box in zip(
            detections["scores"], detections["labels"], detections["boxes"]
        ):
            numeric_label_id = int(label_id)
            label_name = id_to_label.get(
                str(numeric_label_id),
                id_to_label.get(numeric_label_id, "unknown"),
            )
            logged_detections.append(
                {
                    "label_id": numeric_label_id,
                    "label": str(label_name),
                    "score": round(float(score), 4),
                    "bbox_xyxy_pixels": [
                        round(float(coordinate), 1) for coordinate in box
                    ],
                }
            )
        result = interpret_detections(
            detections["scores"],
            detections["labels"],
            id_to_label,
            self.threshold,
        )
        result["detections"] = logged_detections
        self.logger.info(
            "DETR inference output: %s",
            json.dumps(
                {
                    "status": result["status"],
                    "accident_threshold": self.threshold,
                    "candidate_score_floor": 0.05,
                    "boxes": "xyxy pixels in original image",
                    "detections": logged_detections,
                },
                ensure_ascii=False,
            ),
        )
        return result
