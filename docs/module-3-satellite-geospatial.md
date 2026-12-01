# SENTINEL Module 3: Umargam satellite and geospatial pipeline

## What is connected

- The existing dashboard now uses an OpenStreetMap/Leaflet map centered on Umargam. It can display OSM roads, buildings, and settlement features when the API service can reach Overpass.
- The Umargam Sentinel-1 catalogue search calls the public Copernicus Data Space Ecosystem (CDSE) OData catalogue. Search returns live product metadata and does not download products.
- Original CDSE product download is streamed only after a user requests it and the API process has CDSE credentials.
- Local Python tools implement a paired Sentinel-1 change-detection baseline, Sen1Floods11 preparation, U-Net training/evaluation, model inference, GeoJSON polygonization, and flood/asset intersection.
- The dashboard starts with **no fabricated zones, people, roads, flood masks, or model predictions**. Its empty state is intentional. Uploaded GeoJSON is marked as user-selected and its provenance is not independently verified.

## Geographic area of interest

`config/umargam-aoi.json` is the shared AOI configuration for the browser and Python API. It uses the OpenStreetMap Nominatim point for Umargam Ground, Umbergaon Taluka (**20.1578205, 72.7885373**), and an approximate 3.5 km geodesic working buffer.

- Place source: [OpenStreetMap node 5745453231](https://www.openstreetmap.org/node/5745453231)
- Administrative context: [OpenStreetMap Umbergaon Taluka relation 9673611](https://www.openstreetmap.org/relation/9673611)

The buffer is a configurable study extent, **not an official municipal or district boundary**. Update the JSON center, radius, and polygon together to change the study area.

## Run the dashboard and API

Use two PowerShell terminals from the project directory:

```powershell
npm install
npm run api
```

```powershell
npm run dev
```

Vite proxies `/api` requests to `http://127.0.0.1:8000`. The map basemap uses OpenStreetMap tiles; road/building/settlement context is fetched on demand from the Overpass API and cached for six hours under the ignored `.sentinel-cache` directory. Esri World Imagery is an optional public satellite basemap, **not a Sentinel-1 acquisition**.

For the processing tools, use Python 3.10 or later. Raster processing and GIS dependencies are optional for the API but required by the respective pipelines:

```powershell
python -m pip install -r processing\requirements.txt
```

Choose the PyTorch wheel appropriate for the host from the [official PyTorch installation selector](https://pytorch.org/get-started/locally/) if the default package source is unsuitable for the available CPU/GPU.

## CDSE search and download

The service uses the official endpoints:

- Product catalogue: `https://catalogue.dataspace.copernicus.eu/odata/v1/Products`
- Token endpoint: `https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token`
- Product download: `https://download.dataspace.copernicus.eu/odata/v1/Products(<UUID>)/$value`

The catalogue query filters to Sentinel-1 IW GRD (`IW_GRDH_1S`), the configured AOI, and the requested pre/post date windows. The dashboard displays acquisition time, platform, product type, product identifier, source, and download availability. Catalogue errors, invalid ranges, upstream timeouts, authentication failures, and rate limits are surfaced; there is no success-shaped fallback.

A live catalogue lookup during implementation returned this real metadata record (not a bundled fixture):

- `S1A_IW_GRDH_1SDV_20240828T010304_20240828T010329_055406_06C204_F046.SAFE`
- Acquisition: 2024-08-28 01:03:04 UTC
- Product: Sentinel-1 IW GRDH, online
- Product ID: `f3c3757e-8728-43cc-b7a2-893c49041ad4`
- Catalog size: 1,724,123,588 bytes (about 1.72 GB)

The metadata was retrieved, but **the product was not downloaded**. Downloading requires CDSE credentials and an explicit click; a product may be large.

For download credentials, copy `.env.example` to `.env`, set `CDSE_USERNAME` and `CDSE_PASSWORD`, then restart the API process. The API reads those values server-side; credentials are never sent to browser code and `.env` is ignored by Git. Public metadata search does not require credentials. Never commit real credentials.

## SAR change detection

The processor accepts **calibrated, terrain-corrected, georeferenced GeoTIFFs**, not raw SAFE archives. Prepare Sentinel-1 scenes with a SAR processor such as ESA SNAP (including suitable orbit, thermal-noise, calibration, and terrain-correction steps). The pre/post grids are reprojected/resampled to the post-event grid; this is not a substitute for SAR co-registration. The source rasters must have a valid CRS, and the selected band must represent the same polarization in both scenes. The default band is 2 (conventionally VH in a VV/VH stack); specify `--band` as appropriate for other inputs.

Example:

```powershell
python -m processing.sar_processing `
  --pre C:\sentinel-data\pre-event-vh.tif `
  --post C:\sentinel-data\post-event-vh.tif `
  --pre-date 2024-08-15T01:03:00Z `
  --post-date 2024-08-28T01:03:04Z `
  --pre-product-id PRE_PRODUCT_ID `
  --post-product-id f3c3757e-8728-43cc-b7a2-893c49041ad4 `
  --output C:\sentinel-data\umargam-sar-output
```

The baseline selects pixels only when the post-event return is water-like (default VH dB threshold `<= -17 dB`), the pre-event pixel was not already below that threshold, and the pre-to-post backscatter decrease is at least `3 dB`. It writes a nodata-aware mask GeoTIFF and WGS84 polygon GeoJSON with source IDs, timestamps, CRS, method, data status, and geodesic area estimates. Output is marked `UPLOADED`; it is not an output from a trained model.

This threshold is a **candidate flood-change baseline, not a validated operational classifier**. It needs local calibration. Permanent/seasonal water can still be misclassified; urban double-bounce can make flood water brighter; terrain, radar shadow/layover, vegetation, speckle, registration errors, and changing acquisition conditions affect results. No DEM-based terrain filtering or speckle filtering is silently applied. No confidence score is invented.

## Sen1Floods11 dataset and training

The official [Sen1Floods11 repository](https://github.com/cloudtostreet/Sen1Floods11) documents a public Google Cloud Storage dataset of approximately 14 GB (`gs://sen1floods11`). Its v1.1 chips use `EVENT_CHIPID_S1.tif` Sentinel-1 imagery (two dB bands: VV, VH) paired with `EVENT_CHIPID_QC.tif` labels (`-1` invalid, `0` not water, `1` water). Cite Bonafilia et al., *Sen1Floods11: a georeferenced dataset to train and test deep learning flood algorithms for Sentinel-1*, CVPR Workshops 2020.

Downloading is opt-in and requires the official `gsutil` CLI:

```powershell
python -m processing.download_sen1floods11 --confirm-14gb-download
```

The default destination is `data\datasets\Sen1Floods11`, ignored by Git. The script refuses to run without the explicit 14 GB acknowledgement and does not store data in source files.

Locate the downloaded S1 and QC layer directories, then prepare event-separated patches:

```powershell
python -m processing.dataset_prepare `
  --images C:\sentinel-data\Sen1Floods11\path\to\S1 `
  --labels C:\sentinel-data\Sen1Floods11\path\to\QC `
  --output C:\sentinel-data\sen1floods11-prepared
```

Preparation validates chip pairing, CRS, affine transform, dimensions, band count, and label values; clips/normalizes dB values; extracts patches; and assigns whole events to deterministic train/validation/test splits to avoid event leakage. It records source paths, split/event IDs, CRS, target semantics, and data status in a manifest.

**Label limitation:** the published QC target is water/non-water in flood-event imagery, not a guaranteed mask of *new inundation excluding permanent water*. The trained U-Net therefore predicts `event_surface_water`; its probabilities must not be presented as flood-specific truth. The pre/post SAR change pipeline is the separate flood-change baseline.

```powershell
python -m processing.train_model `
  --data C:\sentinel-data\sen1floods11-prepared `
  --checkpoint C:\sentinel-models\umargam-unet.pth `
  --epochs 20 --batch-size 8 --learning-rate 0.0003

python -m processing.evaluate_model `
  --data C:\sentinel-data\sen1floods11-prepared `
  --checkpoint C:\sentinel-models\umargam-unet.pth `
  --split test
```

The lightweight two-input U-Net trains with masked BCE + Dice loss, saves the best validation checkpoint, and reports IoU, Dice, precision, recall, and F1. Model files and outputs are ignored by Git.

Run inference on a georeferenced two-band VV/VH dB GeoTIFF:

```powershell
python -m processing.flood_inference `
  --image C:\sentinel-data\post-event-vv-vh.tif `
  --checkpoint C:\sentinel-models\umargam-unet.pth `
  --acquisition-date 2024-08-28T01:03:04Z `
  --source-identifier f3c3757e-8728-43cc-b7a2-893c49041ad4 `
  --output C:\sentinel-data\umargam-model-output
```

Inference produces probability and binary **surface-water** rasters plus WGS84 GeoJSON with per-polygon mean probability and model/data provenance. It does not claim that water is new flooding.

## OSM context and asset intersections

The Overpass request is limited to the configured AOI and queries mapped primary through residential roads, mapped buildings, and mapped settlement nodes. Results are attributed to OpenStreetMap and cached locally. No roads, buildings, hospitals, or other facilities are fabricated; missing OSM data remains unavailable.

To intersect a produced flood GeoJSON with OSM context exported as GeoJSON:

```powershell
python -m processing.geospatial_service `
  --flood C:\sentinel-data\umargam-sar-output\flood_extent.geojson `
  --assets C:\sentinel-data\umargam-roads.geojson `
  --asset-type roads `
  --output C:\sentinel-data\affected-roads.geojson
```

Flood and asset CRS must be present. The tool validates/repairs geometries, projects measurements to a local metric CRS, intersects geometries, and emits GeoJSON for downstream evidence/risk modules.

The map uses actual image georeferencing from raster metadata, not NavIC. NavIC is explicitly unavailable until a compatible receiver/data source provides real measurements. The dashboard can load a user-selected GeoJSON file (maximum 15 MB); browser-side display does not verify its source or process raster uploads.

## Validation and current execution status

Run frontend and pure-Python tests:

```powershell
npm test
npm run test:processing
npm run build
```

The processing environment must separately install `processing\requirements.txt` before raster processing, geospatial intersection, dataset preparation, or model inference can run. No dataset, raster input, trained checkpoint, or model metrics are bundled. Do not report training or inference as completed until actual logs and outputs exist.
