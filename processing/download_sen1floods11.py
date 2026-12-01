import argparse
import json
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path


DATASET_URL = "gs://sen1floods11/"
DATASET_PAGE = "https://github.com/cloudtostreet/Sen1Floods11"


def main():
    parser = argparse.ArgumentParser(
        description="Download the official Sen1Floods11 v1.1 dataset (approximately 14 GB)."
    )
    parser.add_argument(
        "--output",
        default="data/datasets/Sen1Floods11",
        help="Dataset destination (ignored by Git; default: data/datasets/Sen1Floods11)",
    )
    parser.add_argument(
        "--confirm-14gb-download",
        action="store_true",
        help="Required acknowledgement before syncing the public dataset.",
    )
    arguments = parser.parse_args()
    if not arguments.confirm_14gb_download:
        parser.error(
            "This dataset is approximately 14 GB. Re-run with --confirm-14gb-download "
            "after reviewing the official dataset page."
        )
    gsutil = shutil.which("gsutil")
    if not gsutil:
        parser.error("gsutil is not installed. Install the official Google Cloud CLI/gsutil first.")

    destination = Path(arguments.output).expanduser().resolve()
    if destination.exists() and any(destination.iterdir()):
        parser.error(f"Destination is not empty: {destination}")
    destination.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [gsutil, "-m", "rsync", "-r", DATASET_URL, str(destination)],
        check=True,
    )
    source_record = {
        "dataset": "Sen1Floods11 v1.1",
        "source": DATASET_URL,
        "source_page": DATASET_PAGE,
        "downloaded_at": datetime.now(timezone.utc).isoformat(),
        "citation": (
            "Bonafilia et al., Sen1Floods11: a georeferenced dataset to train and test "
            "deep learning flood algorithms for Sentinel-1, CVPR Workshops, 2020."
        ),
    }
    (destination / "SENTINEL_SOURCE.json").write_text(
        json.dumps(source_record, indent=2),
        encoding="utf-8",
    )
    print(f"Dataset synchronized to {destination}")


if __name__ == "__main__":
    main()
