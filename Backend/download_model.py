from pathlib import Path

from huggingface_hub import snapshot_download


MODEL_ID = "hilmantm/detr-traffic-accident-detection"
MODEL_REVISION = "38c6660dd2563da5eaf8ba62481b78ebec2fd5d6"
MODEL_DIR = Path(__file__).resolve().parent / "models" / "detr-traffic-accident"


def main():
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    snapshot_download(
        repo_id=MODEL_ID,
        revision=MODEL_REVISION,
        local_dir=MODEL_DIR,
        allow_patterns=[
            "config.json",
            "preprocessor_config.json",
            "model.safetensors",
        ],
    )
    print(f"Model files downloaded to {MODEL_DIR}")


if __name__ == "__main__":
    main()
