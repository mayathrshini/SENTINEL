import argparse
import json
import uuid
from pathlib import Path


def _dependencies():
    try:
        import geopandas as gpd
        import numpy as np
        import rasterio
        from pyproj import Geod
        from rasterio.features import geometry_mask, shapes
        from rasterio.warp import transform_geom
        from shapely import make_valid
        from shapely.geometry import mapping, shape
        from shapely.ops import unary_union
    except ImportError as error:
        raise RuntimeError(
            "Geospatial operations require geopandas, rasterio, pyproj, and shapely. "
            "Install the processing requirements first."
        ) from error
    return gpd, np, rasterio, Geod, geometry_mask, shapes, transform_geom, make_valid, mapping, shape, unary_union


def mask_to_feature_collection(mask, transform, source_crs, properties, probability=None):
    (
        _gpd,
        np,
        _rasterio,
        Geod,
        geometry_mask,
        shapes,
        transform_geom,
        make_valid,
        _mapping,
        shape,
        _unary_union,
    ) = _dependencies()
    if source_crs is None:
        raise ValueError("A source CRS is required to polygonize raster detections.")
    binary_mask = np.asarray(mask, dtype=bool)
    if binary_mask.ndim != 2:
        raise ValueError("Polygonization expects a two-dimensional mask.")
    probability_array = None
    if probability is not None:
        probability_array = np.asarray(probability, dtype=np.float32)
        if probability_array.shape != binary_mask.shape:
            raise ValueError("Probability raster must have the same shape as the detection mask.")

    geod = Geod(ellps="WGS84")
    features = []
    for source_geometry, value in shapes(
        binary_mask.astype("uint8"),
        mask=binary_mask,
        transform=transform,
    ):
        if value != 1:
            continue
        geographic_geometry = transform_geom(
            source_crs,
            "EPSG:4326",
            source_geometry,
            precision=7,
        )
        polygon = make_valid(shape(geographic_geometry))
        if polygon.is_empty:
            continue
        area_m2, _ = geod.geometry_area_perimeter(polygon)
        feature_properties = {
            **properties,
            "id": str(uuid.uuid4()),
            "crs": "EPSG:4326",
            "source_crs": str(source_crs),
            "estimated_area_m2": abs(area_m2),
        }
        if probability_array is not None:
            region = geometry_mask(
                [source_geometry],
                out_shape=binary_mask.shape,
                transform=transform,
                invert=True,
            ) & binary_mask
            values = probability_array[region]
            feature_properties["mean_probability"] = float(values.mean()) if values.size else None
        features.append({
            "type": "Feature",
            "geometry": polygon.__geo_interface__,
            "properties": feature_properties,
        })
    return {
        "type": "FeatureCollection",
        "name": "SENTINEL geospatial detections",
        "features": features,
    }


def intersect_flood_assets(flood_geojson, assets_geojson, output_geojson, asset_type):
    (
        gpd,
        _np,
        _rasterio,
        _Geod,
        _geometry_mask,
        _shapes,
        _transform_geom,
        make_valid,
        mapping,
        _shape,
        unary_union,
    ) = _dependencies()
    flood = gpd.read_file(flood_geojson)
    assets = gpd.read_file(assets_geojson)
    if flood.crs is None or assets.crs is None:
        raise ValueError("Flood and asset GeoJSON must declare a CRS.")
    if flood.empty:
        raise ValueError("Flood GeoJSON contains no features.")
    if assets.empty:
        raise ValueError("Asset GeoJSON contains no features.")

    flood = flood.to_crs("EPSG:4326")
    assets = assets.to_crs("EPSG:4326")
    flood.geometry = flood.geometry.map(lambda geometry: make_valid(geometry) if geometry else None)
    assets.geometry = assets.geometry.map(lambda geometry: make_valid(geometry) if geometry else None)
    flood = flood[flood.geometry.notna() & ~flood.geometry.is_empty]
    assets = assets[assets.geometry.notna() & ~assets.geometry.is_empty]
    if flood.empty or assets.empty:
        raise ValueError("Valid flood and asset geometries are required for intersection.")

    metric_crs = flood.estimate_utm_crs()
    if metric_crs is None:
        raise ValueError("Unable to determine a suitable projected CRS for area and length measurements.")
    flood_union = unary_union(flood.geometry.tolist())
    flood_union_metric = gpd.GeoSeries([flood_union], crs="EPSG:4326").to_crs(metric_crs).iloc[0]
    result_features = []
    for _, asset in assets.iterrows():
        clipped = asset.geometry.intersection(flood_union)
        if clipped.is_empty:
            continue
        metric_asset = gpd.GeoSeries([asset.geometry], crs="EPSG:4326").to_crs(metric_crs).iloc[0]
        metric_intersection = metric_asset.intersection(flood_union_metric)
        measurement = (
            metric_intersection.area
            if metric_intersection.geom_type in ("Polygon", "MultiPolygon")
            else metric_intersection.length
        )
        feature_properties = {
            key: value
            for key, value in asset.items()
            if key != "geometry" and value is not None
        }
        feature_properties.update({
            "id": str(uuid.uuid4()),
            "source": "OpenStreetMap",
            "geographic_aoi": "Umargam working area",
            "detection_type": f"flood_intersection_{asset_type}",
            "data_status": "REAL",
            "crs": "EPSG:4326",
            "intersection_measure_m": measurement if "Line" in metric_intersection.geom_type else None,
            "intersection_area_m2": measurement if "Polygon" in metric_intersection.geom_type else None,
        })
        result_features.append({
            "type": "Feature",
            "geometry": mapping(clipped),
            "properties": feature_properties,
        })

    output = {
        "type": "FeatureCollection",
        "name": f"Flood-affected OSM {asset_type}",
        "features": result_features,
    }
    output_path = Path(output_geojson)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(output, indent=2, default=str), encoding="utf-8")
    return {"output": str(output_path), "intersections": len(result_features)}


def main():
    parser = argparse.ArgumentParser(description="Intersect flood polygons with OSM road/building/settlement GeoJSON.")
    parser.add_argument("--flood", required=True, help="Flood polygon GeoJSON")
    parser.add_argument("--assets", required=True, help="OSM asset GeoJSON")
    parser.add_argument("--asset-type", choices=("roads", "buildings", "settlements"), required=True)
    parser.add_argument("--output", required=True, help="Output GeoJSON destination")
    arguments = parser.parse_args()
    try:
        result = intersect_flood_assets(
            arguments.flood,
            arguments.assets,
            arguments.output,
            arguments.asset_type,
        )
    except (OSError, ValueError, RuntimeError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
