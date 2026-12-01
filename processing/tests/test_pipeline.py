import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import numpy as np
import torch

from processing.api_server import (
    AOI,
    ServiceError,
    build_catalogue_url,
    overpass_to_geojson,
    search_catalogue,
)
from processing.dataset_prepare import assign_event_splits, normalize_sar_db
from processing.sar_processing import compute_flood_change
from processing.train_model import binary_metrics
from processing.models.unet import UNet


class SatelliteCatalogueTests(unittest.TestCase):
    def test_query_uses_official_product_type_dates_and_configured_aoi(self):
        parsed = urlsplit(build_catalogue_url("2024-08-01", "2024-08-31"))
        parameters = parse_qs(parsed.query)
        query = parameters["$filter"][0]
        self.assertEqual(parsed.netloc, "catalogue.dataspace.copernicus.eu")
        self.assertIn("Collection/Name eq 'SENTINEL-1'", query)
        self.assertIn("productType", query)
        self.assertIn("IW_GRDH_1S", query)
        self.assertIn("2024-08-01T00:00:00.000Z", query)
        self.assertIn("2024-08-31T23:59:59.999Z", query)
        self.assertIn(str(AOI["centre"]["longitude"]), query)
        self.assertIn("OData.CSC.Intersects", query)

    def test_search_normalizes_actual_catalogue_metadata(self):
        response = {
            "value": [{
                "Id": "product-uuid",
                "Name": "S1A_IW_GRDH_1SDV_20240828T010304.SAFE",
                "ContentDate": {"Start": "2024-08-28T01:03:04.000Z"},
                "ContentLength": 1724123588,
                "Online": True,
                "Attributes": [
                    {"Name": "platformShortName", "Value": "Sentinel-1A"},
                    {"Name": "productType", "Value": "IW_GRDH_1S"},
                ],
            }],
        }
        with patch("processing.api_server.upstream_json", return_value=response):
            result = search_catalogue("2024-08-01", "2024-08-31")
        self.assertEqual(result["dataStatus"], "REAL")
        self.assertEqual(result["products"][0]["platform"], "Sentinel-1A")
        self.assertEqual(result["products"][0]["productType"], "IW_GRDH_1S")
        self.assertEqual(result["products"][0]["sizeBytes"], 1724123588)

    def test_invalid_date_ranges_fail_before_network_access(self):
        with self.assertRaisesRegex(ServiceError, "on or before"):
            build_catalogue_url("2024-09-01", "2024-08-31")
        with self.assertRaisesRegex(ServiceError, "YYYY-MM-DD"):
            build_catalogue_url("not-a-date", "2024-08-31")

    def test_overpass_features_keep_osm_asset_types_and_geometry(self):
        payload = {
            "elements": [
                {
                    "type": "way",
                    "id": 10,
                    "tags": {"highway": "residential", "name": "Example Road"},
                    "geometry": [{"lon": 72.77, "lat": 20.15}, {"lon": 72.78, "lat": 20.16}],
                },
                {
                    "type": "way",
                    "id": 11,
                    "tags": {"building": "yes"},
                    "geometry": [
                        {"lon": 72.77, "lat": 20.15},
                        {"lon": 72.78, "lat": 20.15},
                        {"lon": 72.78, "lat": 20.16},
                        {"lon": 72.77, "lat": 20.15},
                    ],
                },
                {
                    "type": "node",
                    "id": 12,
                    "lon": 72.79,
                    "lat": 20.16,
                    "tags": {"place": "village", "name": "Example"},
                },
                {
                    "type": "way",
                    "id": 13,
                    "tags": {"waterway": "river"},
                    "geometry": [{"lon": 72.77, "lat": 20.15}, {"lon": 72.78, "lat": 20.16}],
                },
                {
                    "type": "node",
                    "id": 14,
                    "lon": 72.79,
                    "lat": 20.16,
                    "tags": {"amenity": "hospital", "name": "Mapped clinic"},
                },
            ],
        }
        result = overpass_to_geojson(payload)
        self.assertEqual([feature["properties"]["kind"] for feature in result["features"]], [
            "road",
            "building",
            "settlement",
            "waterway",
            "facility",
        ])
        self.assertEqual(result["features"][0]["geometry"]["type"], "LineString")
        self.assertEqual(result["features"][1]["geometry"]["type"], "Polygon")
        self.assertEqual(result["features"][3]["geometry"]["type"], "LineString")
        self.assertEqual(result["features"][4]["geometry"]["type"], "Point")


class ProcessingTests(unittest.TestCase):
    def test_sar_change_requires_new_water_like_return_and_excludes_permanent_water(self):
        before = np.array([[-10.0, -23.0, -10.0, -10.0]], dtype=np.float32)
        after = np.array([[-20.0, -24.0, -14.0, -20.0]], dtype=np.float32)
        post_valid = np.array([[True, True, True, False]])
        result = compute_flood_change(before, after, post_valid=post_valid)
        np.testing.assert_array_equal(result, [[True, False, False, False]])

    def test_sar_change_rejects_misaligned_inputs_and_invalid_thresholds(self):
        with self.assertRaisesRegex(ValueError, "matching shapes"):
            compute_flood_change(np.zeros((2, 2)), np.zeros((2, 3)))
        with self.assertRaisesRegex(ValueError, "minimum_drop_db"):
            compute_flood_change(np.zeros((1, 1)), np.zeros((1, 1)), minimum_drop_db=0)

    def test_sen1floods11_normalization_and_event_splits_are_deterministic(self):
        normalized = normalize_sar_db(np.array([-40.0, -30.0, -15.0, 0.0], dtype=np.float32))
        np.testing.assert_allclose(normalized, [0.0, 0.0, 0.5, 1.0])
        events = [f"event-{index}" for index in range(10)]
        first = assign_event_splits(events, seed=7)
        second = assign_event_splits(events, seed=7)
        self.assertEqual(first, second)
        self.assertEqual(set(first.values()), {"train", "validation", "test"})

    def test_binary_segmentation_metrics_are_computed_from_confusion_counts(self):
        self.assertEqual(
            binary_metrics(true_positive=2, false_positive=1, false_negative=1),
            {"iou": 0.5, "dice": 2 / 3, "precision": 2 / 3, "recall": 2 / 3, "f1": 2 / 3},
        )

    def test_unet_returns_a_spatially_aligned_segmentation_logit(self):
        model = UNet(input_channels=2, base_channels=4).eval()
        with torch.no_grad():
            output = model(torch.zeros((1, 2, 32, 40)))
        self.assertEqual(tuple(output.shape), (1, 1, 32, 40))


if __name__ == "__main__":
    unittest.main()
