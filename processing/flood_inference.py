import argparse
import json
import math
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

from processing.dataset_prepare import normalize_sar_db
from processing.geospatial_service import mask_to_feature_collection
from processing.models.unet import UNet


def load_model(checkpoint_path, device):
    checkpoint = torch.load(checkpoint_path, map_location=device, weights_only=True)
    if checkpoint.get("target_semantics") != "event_surface_water":
        raise ValueError("This U-Net checkpoint is not trained for Sen1Floods11 event-water labels.")
    if checkpoint.get("input_channels") != ["VV", "VH"]:
        raise ValueError("Checkpoint does not declare the supported VV/VH input channel order.")
    model = UNet(
        input_channels=2,
        base_channels=checkpoint.get("base_channels", 16),
    ).to(device)
    model.load_state_dict(checkpoint["model_state_dict"])
    model.eval()
    return model, checkpoint


def infer_raster(input_path, checkpoint_path, output_directory, acquisition_date=None, source_identifier=None, tile_size=256):
    try:
        import rasterio
        from rasterio.windows import Window
    except ImportError as error:
        raise RuntimeError("Raster inference requires rasterio. Install processing requirements.") from error
    if tile_size < 32 or tile_size % 8:
        raise ValueError("tile_size must be at least 32 and divisible by 8.")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, checkpoint = load_model(checkpoint_path, device)
    input_path = Path(input_path)
    output_directory = Path(output_directory)
    output_directory.mkdir(parents=True, exist_ok=True)

    with rasterio.open(input_path) as source:
        if source.crs is None:
            raise ValueError("Input image must declare its geographic CRS.")
        if source.count < 2:
            raise ValueError("Input image must include VV and VH bands in that order.")
        if acquisition_date is None:
            tags = source.tags()
            acquisition_date = tags.get("ACQUISITION_DATETIME") or tags.get("TIFFTAG_DATETIME")
        if not acquisition_date:
            raise ValueError("Acquisition timestamp missing; pass --acquisition-date explicitly.")

        image_db = source.read((1, 2), out_dtype="float32")
        valid = (source.dataset_mask() > 0) & np.all(np.isfinite(image_db), axis=0)
        if source.nodata is not None:
            valid &= np.all(image_db != source.nodata, axis=0)
        normalized = normalize_sar_db(image_db)
        normalized[:, ~valid] = 0.0
        probabilities = np.zeros((source.height, source.width), dtype=np.float32)

        with torch.no_grad():
            for top in range(0, source.height, tile_size):
                for left in range(0, source.width, tile_size):
                    bottom = min(top + tile_size, source.height)
                    right = min(left + tile_size, source.width)
                    patch = normalized[:, top:bottom, left:right]
                    pad_height = tile_size - patch.shape[1]
                    pad_width = tile_size - patch.shape[2]
                    if pad_height or pad_width:
                        patch = np.pad(
                            patch,
                            ((0, 0), (0, pad_height), (0, pad_width)),
                            mode="edge",
                        )
                    tensor = torch.from_numpy(patch).unsqueeze(0).to(device)
                    probability = torch.sigmoid(model(tensor))[0, 0].cpu().numpy()
                    probabilities[top:bottom, left:right] = probability[:bottom - top, :right - left]

        predicted_mask = (probabilities >= 0.5) & valid
        probability_path = output_directory / "water_probability.tif"
        mask_path = output_directory / "water_mask.tif"
        geojson_path = output_directory / "water_extent.geojson"
        profile = source.profile.copy()
        profile.update(count=1, compress="deflate")
        with rasterio.open(probability_path, "w", **{**profile, "dtype": "float32", "nodata": math.nan}) as output:
            output.write(np.where(valid, probabilities, math.nan).astype(np.float32), 1)
            output.update_tags(
                detection_type="trained_model_inference",
                model_version=checkpoint.get("model_version", "unknown"),
                target_semantics="event_surface_water",
            )
        with rasterio.open(mask_path, "w", **{**profile, "dtype": "uint8", "nodata": 255}) as output:
            mask_data = np.full(predicted_mask.shape, 255, dtype=np.uint8)
            mask_data[valid] = 0
            mask_data[predicted_mask] = 1
            output.write(mask_data, 1)
            output.update_tags(
                detection_type="trained_model_inference",
                model_version=checkpoint.get("model_version", "unknown"),
                target_semantics="event_surface_water",
            )
        source_crs = source.crs
        transform = source.transform

    feature_collection = mask_to_feature_collection(
        predicted_mask,
        transform,
        source_crs,
        {
            "source": "Uploaded Sentinel-1 VV/VH raster",
            "acquisition_timestamp": acquisition_date,
            "processing_timestamp": datetime.now(timezone.utc).isoformat(),
            "image_product_identifier": source_identifier or input_path.name,
            "detection_type": "trained_model_inference",
            "model_version": checkpoint.get("model_version"),
            "target_semantics": checkpoint["target_semantics"],
            "confidence": None,
            "data_status": "UPLOADED",
            "processing_status": "completed",
        },
        probability=probabilities,
    )
    geojson_path.write_text(json.dumps(feature_collection, indent=2), encoding="utf-8")
    return {
        "probability_raster": str(probability_path),
        "water_mask": str(mask_path),
        "geojson": str(geojson_path),
        "detections": len(feature_collection["features"]),
        "model_version": checkpoint.get("model_version"),
        "target_semantics": checkpoint.get("target_semantics"),
        "data_status": "UPLOADED",
        "device": str(device),
    }


def main():
    parser = argparse.ArgumentParser(description="Run trained U-Net surface-water inference on a georeferenced VV/VH GeoTIFF.")
    parser.add_argument("--image", required=True, help="VV/VH GeoTIFF; band 1 VV, band 2 VH, in dB")
    parser.add_argument("--checkpoint", required=True, help="Trained U-Net checkpoint outside Git")
    parser.add_argument("--output", required=True, help="Output directory outside Git")
    parser.add_argument("--acquisition-date", help="Image acquisition timestamp when absent from raster tags")
    parser.add_argument("--source-identifier", help="Satellite product ID or uploaded image identifier")
    parser.add_argument("--tile-size", type=int, default=256)
    arguments = parser.parse_args()
    checkpoint_path = Path(arguments.checkpoint)
    if not checkpoint_path.is_file():
        parser.error(f"Model checkpoint not found: {checkpoint_path}")
    try:
        result = infer_raster(
            arguments.image,
            checkpoint_path,
            arguments.output,
            arguments.acquisition_date,
            arguments.source_identifier,
            arguments.tile_size,
        )
    except (OSError, ValueError, RuntimeError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
