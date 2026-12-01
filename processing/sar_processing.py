import argparse
import json
import math
from pathlib import Path

import numpy as np

from processing.api_server import AOI
from processing.geospatial_service import mask_to_feature_collection


WATER_THRESHOLD_DB = -17.0
MINIMUM_BACKSCATTER_DROP_DB = 3.0


def compute_flood_change(
    pre_event_db,
    post_event_db,
    pre_valid=None,
    post_valid=None,
    water_threshold_db=WATER_THRESHOLD_DB,
    minimum_drop_db=MINIMUM_BACKSCATTER_DROP_DB,
):
    pre = np.asarray(pre_event_db, dtype=np.float32)
    post = np.asarray(post_event_db, dtype=np.float32)
    if pre.shape != post.shape:
        raise ValueError("Pre-event and post-event arrays must have matching shapes.")
    if pre.ndim != 2:
        raise ValueError("SAR change detection expects two-dimensional single-polarization arrays.")
    if not math.isfinite(water_threshold_db) or not math.isfinite(minimum_drop_db) or minimum_drop_db <= 0:
        raise ValueError("Threshold must be finite and minimum_drop_db must be positive.")

    valid = np.isfinite(pre) & np.isfinite(post)
    if pre_valid is not None:
        valid &= np.asarray(pre_valid, dtype=bool)
    if post_valid is not None:
        valid &= np.asarray(post_valid, dtype=bool)
    if valid.shape != pre.shape:
        raise ValueError("Validity masks must match the input array shape.")

    # Require both a post-event water-like return and a substantial new decrease;
    # this excludes pixels that were already dark water before the event.
    return (
        valid
        & (pre > water_threshold_db)
        & (post <= water_threshold_db)
        & ((pre - post) >= minimum_drop_db)
    )


def _require_geospatial_dependencies():
    try:
        import rasterio
        from rasterio.features import geometry_mask
        from rasterio.warp import Resampling, reproject, transform_geom
    except ImportError as error:
        raise RuntimeError(
            "Raster processing requires rasterio. "
            "Install the processing requirements before running this pipeline."
        ) from error
    return rasterio, geometry_mask, Resampling, reproject, transform_geom


def _to_db(values, units):
    values = np.asarray(values, dtype=np.float32)
    if units == "db":
        return values
    if units == "linear":
        return np.where(values > 0, 10.0 * np.log10(np.maximum(values, 1e-12)), np.nan)
    raise ValueError("units must be 'db' or 'linear'.")


def _acquisition_date(dataset, explicit_date):
    if explicit_date:
        return explicit_date
    tags = dataset.tags()
    value = tags.get("ACQUISITION_DATETIME") or tags.get("TIFFTAG_DATETIME")
    if not value:
        raise ValueError(
            f"No acquisition timestamp found in {dataset.name}; provide its date explicitly."
        )
    return value


def process_sar_pair(
    pre_path,
    post_path,
    output_directory,
    pre_date=None,
    post_date=None,
    pre_product_id=None,
    post_product_id=None,
    band=2,
    units="db",
    water_threshold_db=WATER_THRESHOLD_DB,
    minimum_drop_db=MINIMUM_BACKSCATTER_DROP_DB,
):
    rasterio, geometry_mask, Resampling, reproject, transform_geom = _require_geospatial_dependencies()

    output_directory = Path(output_directory)
    output_directory.mkdir(parents=True, exist_ok=True)
    pre_path = Path(pre_path)
    post_path = Path(post_path)
    with rasterio.open(pre_path) as pre_dataset, rasterio.open(post_path) as post_dataset:
        if pre_dataset.crs is None or post_dataset.crs is None:
            raise ValueError("Both input rasters must declare a CRS.")
        if band < 1 or band > pre_dataset.count or band > post_dataset.count:
            raise ValueError("Selected SAR band is not present in both input rasters.")
        if post_dataset.width < 1 or post_dataset.height < 1:
            raise ValueError("Post-event raster has no pixels.")

        pre_date = _acquisition_date(pre_dataset, pre_date)
        post_date = _acquisition_date(post_dataset, post_date)
        pre_source_db = _to_db(pre_dataset.read(band, masked=False), units)
        post_db = _to_db(post_dataset.read(band, masked=False), units)
        pre_valid_source = pre_dataset.read_masks(band) > 0
        post_valid = (post_dataset.read_masks(band) > 0) & np.isfinite(post_db)
        if pre_dataset.nodata is not None:
            pre_valid_source &= pre_dataset.read(band) != pre_dataset.nodata
        pre_source_db[~pre_valid_source] = np.nan
        if post_dataset.nodata is not None:
            post_valid &= post_dataset.read(band) != post_dataset.nodata

        pre_db = np.full((post_dataset.height, post_dataset.width), np.nan, dtype=np.float32)
        pre_valid = np.zeros((post_dataset.height, post_dataset.width), dtype=np.uint8)
        reproject(
            source=pre_source_db,
            destination=pre_db,
            src_transform=pre_dataset.transform,
            src_crs=pre_dataset.crs,
            src_nodata=np.nan,
            dst_transform=post_dataset.transform,
            dst_crs=post_dataset.crs,
            dst_nodata=np.nan,
            resampling=Resampling.bilinear,
        )
        reproject(
            source=pre_valid_source.astype(np.uint8),
            destination=pre_valid,
            src_transform=pre_dataset.transform,
            src_crs=pre_dataset.crs,
            dst_transform=post_dataset.transform,
            dst_crs=post_dataset.crs,
            resampling=Resampling.nearest,
        )

        aoi_in_raster_crs = transform_geom(
            "EPSG:4326",
            post_dataset.crs,
            AOI["geometry"],
            precision=8,
        )
        within_aoi = geometry_mask(
            [aoi_in_raster_crs],
            out_shape=(post_dataset.height, post_dataset.width),
            transform=post_dataset.transform,
            invert=True,
        )
        pre_valid = (pre_valid > 0) & np.isfinite(pre_db)
        post_valid &= within_aoi
        flood_mask = compute_flood_change(
            pre_db,
            post_db,
            pre_valid=pre_valid,
            post_valid=post_valid,
            water_threshold_db=water_threshold_db,
            minimum_drop_db=minimum_drop_db,
        )

        mask_path = output_directory / "flood_mask.tif"
        geojson_path = output_directory / "flood_extent.geojson"
        mask_profile = post_dataset.profile.copy()
        mask_profile.update(
            count=1,
            dtype="uint8",
            nodata=255,
            compress="deflate",
            predictor=2,
        )
        mask_output = np.full(flood_mask.shape, 255, dtype=np.uint8)
        mask_output[post_valid & pre_valid] = 0
        mask_output[flood_mask] = 1
        with rasterio.open(mask_path, "w", **mask_profile) as output_dataset:
            output_dataset.write(mask_output, 1)
            output_dataset.update_tags(
                detection_type="sar_threshold_change",
                water_threshold_db=str(water_threshold_db),
                minimum_backscatter_drop_db=str(minimum_drop_db),
                pre_acquisition_timestamp=pre_date,
                post_acquisition_timestamp=post_date,
                data_status="UPLOADED",
            )
        source_crs = post_dataset.crs
        post_transform = post_dataset.transform

    feature_collection = mask_to_feature_collection(
        flood_mask,
        post_transform,
        source_crs,
        {
            "source": "Sentinel-1 GRD paired-raster change detection",
            "geographic_aoi": AOI["id"],
            "acquisition_timestamp": post_date,
            "pre_acquisition_timestamp": pre_date,
            "image_product_identifier": post_product_id or post_path.name,
            "pre_image_product_identifier": pre_product_id or pre_path.name,
            "detection_type": "sar_threshold_change",
            "model_version": None,
            "confidence": None,
            "data_status": "UPLOADED",
            "water_threshold_db": water_threshold_db,
            "minimum_backscatter_drop_db": minimum_drop_db,
        },
    )
    geojson_path.write_text(json.dumps(feature_collection, indent=2), encoding="utf-8")
    return {"mask": str(mask_path), "geojson": str(geojson_path), "features": len(feature_collection["features"])}


def main():
    parser = argparse.ArgumentParser(
        description="Threshold-based change detection for calibrated, aligned Sentinel-1 GRD rasters."
    )
    parser.add_argument("--pre", required=True, help="Pre-event GeoTIFF (single-polarization dB or linear backscatter)")
    parser.add_argument("--post", required=True, help="Post-event GeoTIFF")
    parser.add_argument("--output", required=True, help="Output directory (keep outside version control)")
    parser.add_argument("--pre-date", help="Pre-event acquisition timestamp if absent from raster metadata")
    parser.add_argument("--post-date", help="Post-event acquisition timestamp if absent from raster metadata")
    parser.add_argument("--pre-product-id")
    parser.add_argument("--post-product-id")
    parser.add_argument("--band", type=int, default=2, help="Raster band (default 2, conventionally Sentinel-1 VH)")
    parser.add_argument("--units", choices=("db", "linear"), default="db")
    parser.add_argument("--water-threshold-db", type=float, default=WATER_THRESHOLD_DB)
    parser.add_argument("--minimum-drop-db", type=float, default=MINIMUM_BACKSCATTER_DROP_DB)
    arguments = parser.parse_args()
    try:
        result = process_sar_pair(
            arguments.pre,
            arguments.post,
            arguments.output,
            arguments.pre_date,
            arguments.post_date,
            arguments.pre_product_id,
            arguments.post_product_id,
            arguments.band,
            arguments.units,
            arguments.water_threshold_db,
            arguments.minimum_drop_db,
        )
    except (OSError, ValueError, RuntimeError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
