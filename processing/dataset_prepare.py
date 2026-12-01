import argparse
import json
import random
import re
from pathlib import Path

import numpy as np


SPLIT_RATIOS = {"train": 0.7, "validation": 0.15, "test": 0.15}
SAR_CLIP_DB = (-30.0, 0.0)
IGNORE_LABEL = -1


def normalize_sar_db(image):
    image = np.asarray(image, dtype=np.float32)
    low, high = SAR_CLIP_DB
    return np.clip((image - low) / (high - low), 0.0, 1.0)


def pair_sen1floods11_chips(images_directory, labels_directory):
    images_directory = Path(images_directory)
    labels_directory = Path(labels_directory)
    image_paths = sorted(images_directory.rglob("*_S1.tif"))
    label_paths = sorted(labels_directory.rglob("*_QC.tif"))
    labels_by_chip = {}
    for label_path in label_paths:
        chip_id = re.sub(r"_QC$", "", label_path.stem)
        if chip_id in labels_by_chip:
            raise ValueError(f"Duplicate Sen1Floods11 QC label for chip {chip_id}.")
        labels_by_chip[chip_id] = label_path

    pairs = []
    missing = []
    for image_path in image_paths:
        chip_id = re.sub(r"_S1$", "", image_path.stem)
        label_path = labels_by_chip.get(chip_id)
        if label_path is None:
            missing.append(chip_id)
        else:
            pairs.append((image_path, label_path, chip_id))
    if not image_paths:
        raise ValueError(f"No *_S1.tif scenes found under {images_directory}.")
    if missing:
        raise ValueError(f"Missing QC masks for Sentinel-1 chips: {', '.join(missing[:10])}")
    return pairs


def event_id_from_chip(chip_id):
    match = re.fullmatch(r"(.+)_([^_]+)", chip_id)
    if not match:
        raise ValueError(f"Unexpected Sen1Floods11 chip name: {chip_id}")
    return match.group(1)


def assign_event_splits(event_ids, seed=42):
    events = sorted(set(event_ids))
    if len(events) < 3:
        raise ValueError("At least three distinct flood events are required for event-separated splits.")
    shuffled = list(events)
    random.Random(seed).shuffle(shuffled)
    test_count = max(1, round(len(events) * SPLIT_RATIOS["test"]))
    validation_count = max(1, round(len(events) * SPLIT_RATIOS["validation"]))
    while test_count + validation_count >= len(events):
        if test_count >= validation_count:
            test_count -= 1
        else:
            validation_count -= 1
    test_events = set(shuffled[:test_count])
    validation_events = set(shuffled[test_count:test_count + validation_count])
    return {
        event: (
            "test" if event in test_events
            else "validation" if event in validation_events
            else "train"
        )
        for event in events
    }


def _read_pair(image_path, label_path):
    try:
        import rasterio
    except ImportError as error:
        raise RuntimeError("Dataset preparation requires rasterio. Install processing requirements.") from error

    with rasterio.open(image_path) as image_dataset, rasterio.open(label_path) as label_dataset:
        if image_dataset.crs is None or label_dataset.crs is None:
            raise ValueError(f"Missing CRS on Sen1Floods11 pair: {image_path.name}")
        if image_dataset.crs != label_dataset.crs:
            raise ValueError(f"Image and label CRS differ for chip {image_path.stem}.")
        if image_dataset.width != label_dataset.width or image_dataset.height != label_dataset.height:
            raise ValueError(f"Image and label dimensions differ for chip {image_path.stem}.")
        if image_dataset.count < 2:
            raise ValueError(f"Expected VV and VH bands in {image_path.name}.")
        if not image_dataset.transform.almost_equals(label_dataset.transform):
            raise ValueError(f"Image and label transforms differ for chip {image_path.stem}.")

        image_db = image_dataset.read((1, 2), out_dtype="float32")
        label = label_dataset.read(1).astype(np.int16, copy=False)
        image_valid = image_dataset.dataset_mask() > 0
        label_valid = label_dataset.read_masks(1) > 0
        if image_dataset.nodata is not None:
            image_valid &= np.all(image_db != image_dataset.nodata, axis=0)
        if label_dataset.nodata is not None:
            label_valid &= label != label_dataset.nodata
        label[~label_valid] = IGNORE_LABEL
        valid_labels = set(np.unique(label).tolist())
        if not valid_labels.issubset({IGNORE_LABEL, 0, 1}):
            raise ValueError(
                f"Unexpected QC values {sorted(valid_labels)} in {label_path.name}; "
                "expected -1 (invalid), 0 (not water), 1 (water)."
            )
        label[(~image_valid) | (~label_valid)] = IGNORE_LABEL
        image_db[:, ~image_valid] = np.nan
        normalized = normalize_sar_db(image_db)
        normalized[:, ~image_valid] = 0.0
        return normalized, label, {
            "crs": str(image_dataset.crs),
            "resolution": list(image_dataset.res),
            "shape": [image_dataset.height, image_dataset.width],
        }


def prepare_dataset(
    images_directory,
    labels_directory,
    output_directory,
    patch_size=256,
    stride=256,
    seed=42,
    minimum_valid_fraction=0.8,
):
    if patch_size < 32 or stride < 1 or stride > patch_size:
        raise ValueError("patch_size must be at least 32 and stride must be between 1 and patch_size.")
    if not 0 < minimum_valid_fraction <= 1:
        raise ValueError("minimum_valid_fraction must be in (0, 1].")
    pairs = pair_sen1floods11_chips(images_directory, labels_directory)
    event_splits = assign_event_splits(
        [event_id_from_chip(chip_id) for _, _, chip_id in pairs],
        seed,
    )
    output_directory = Path(output_directory)
    output_directory.mkdir(parents=True, exist_ok=True)
    manifest = []

    for image_path, label_path, chip_id in pairs:
        event_id = event_id_from_chip(chip_id)
        split = event_splits[event_id]
        image, mask, metadata = _read_pair(image_path, label_path)
        height, width = mask.shape
        patch_index = 0
        for top in range(0, height, stride):
            for left in range(0, width, stride):
                bottom = min(top + patch_size, height)
                right = min(left + patch_size, width)
                patch_image = image[:, top:bottom, left:right]
                patch_mask = mask[top:bottom, left:right]
                if patch_image.shape[1] < patch_size or patch_image.shape[2] < patch_size:
                    pad_height = patch_size - patch_image.shape[1]
                    pad_width = patch_size - patch_image.shape[2]
                    patch_image = np.pad(
                        patch_image,
                        ((0, 0), (0, pad_height), (0, pad_width)),
                        mode="edge",
                    )
                    patch_mask = np.pad(
                        patch_mask,
                        ((0, pad_height), (0, pad_width)),
                        mode="constant",
                        constant_values=IGNORE_LABEL,
                    )
                valid_fraction = float(np.mean(patch_mask != IGNORE_LABEL))
                if valid_fraction < minimum_valid_fraction:
                    continue
                relative_path = Path(split) / f"{chip_id}_{patch_index:04d}.npz"
                output_path = output_directory / relative_path
                output_path.parent.mkdir(parents=True, exist_ok=True)
                np.savez_compressed(
                    output_path,
                    image=patch_image.astype(np.float32),
                    mask=np.where(patch_mask == IGNORE_LABEL, 0, patch_mask).astype(np.uint8),
                    valid=(patch_mask != IGNORE_LABEL).astype(np.uint8),
                )
                manifest.append({
                    "path": str(relative_path).replace("\\", "/"),
                    "chip_id": chip_id,
                    "event_id": event_id,
                    "source_image": str(image_path),
                    "source_label": str(label_path),
                    "source": "Sen1Floods11 v1.1",
                    "target_semantics": "event_surface_water",
                    "data_status": "PUBLIC_DATASET",
                    "split": split,
                    "patch_index": patch_index,
                    "crs": metadata["crs"],
                    "source_resolution": metadata["resolution"],
                })
                patch_index += 1
        if patch_index == 0:
            raise ValueError(f"No sufficiently valid patches were produced for {chip_id}.")

    (output_directory / "manifest.json").write_text(
        json.dumps({
            "dataset": "Sen1Floods11 v1.1",
            "target_semantics": "event_surface_water",
            "split_strategy": "deterministic event-level split; no event crosses splits",
            "split_event_ids": {
                split: sorted(event for event, assigned in event_splits.items() if assigned == split)
                for split in ("train", "validation", "test")
            },
            "samples": manifest,
        }, indent=2),
        encoding="utf-8",
    )
    if not manifest:
        raise ValueError("No training patches were prepared.")
    return {"chips": len(pairs), "patches": len(manifest), "splits": {
        name: sum(item["split"] == name for item in manifest)
        for name in ("train", "validation", "test")
    }}


def main():
    parser = argparse.ArgumentParser(
        description="Pair official Sen1Floods11 S1 and QC GeoTIFF chips and extract event-separated patches."
    )
    parser.add_argument("--images", required=True, help="Directory containing *_S1.tif chips")
    parser.add_argument("--labels", required=True, help="Directory containing corresponding *_QC.tif chips")
    parser.add_argument("--output", required=True, help="Prepared dataset path (keep outside Git)")
    parser.add_argument("--patch-size", type=int, default=256)
    parser.add_argument("--stride", type=int, default=256)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--minimum-valid-fraction", type=float, default=0.8)
    arguments = parser.parse_args()
    try:
        result = prepare_dataset(
            arguments.images,
            arguments.labels,
            arguments.output,
            arguments.patch_size,
            arguments.stride,
            arguments.seed,
            arguments.minimum_valid_fraction,
        )
    except (OSError, ValueError, RuntimeError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
