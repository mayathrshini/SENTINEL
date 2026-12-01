import json
import os
import re
import time
import importlib.util
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
AOI = json.loads((ROOT / "config" / "umargam-aoi.json").read_text(encoding="utf-8"))
CDSE_PRODUCTS_URL = "https://catalogue.dataspace.copernicus.eu/odata/v1/Products"
CDSE_TOKEN_URL = "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token"
CDSE_DOWNLOAD_URL = "https://download.dataspace.copernicus.eu/odata/v1/Products"
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
REQUEST_TIMEOUT = 30
CACHE_FILE = ROOT / ".sentinel-cache" / "umargam-osm-context.json"
CACHE_TTL_SECONDS = 6 * 60 * 60
OSM_CACHE_LOCK = threading.Lock()


def load_environment_file():
    environment_file = ROOT / ".env"
    try:
        lines = environment_file.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return
    for line in lines:
        key, separator, value = line.partition("=")
        key = key.strip()
        if not separator or key not in ("CDSE_USERNAME", "CDSE_PASSWORD"):
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        os.environ.setdefault(key, value)


class ServiceError(Exception):
    def __init__(self, status, message, retry_after=None):
        super().__init__(message)
        self.status = status
        self.retry_after = retry_after


def validate_date_range(start_date, end_date):
    try:
        start = date.fromisoformat(start_date)
        end = date.fromisoformat(end_date)
    except (TypeError, ValueError) as error:
        raise ServiceError(400, "startDate and endDate must use YYYY-MM-DD.") from error
    if start.isoformat() != start_date or end.isoformat() != end_date:
        raise ServiceError(400, "startDate and endDate must use YYYY-MM-DD.")
    if start > end:
        raise ServiceError(400, "startDate must be on or before endDate.")


def aoi_odata_wkt():
    ring = AOI["geometry"]["coordinates"][0]
    return "POLYGON((" + ",".join(f"{longitude} {latitude}" for longitude, latitude in ring) + "))"


def build_catalogue_url(start_date, end_date, top=20):
    validate_date_range(start_date, end_date)
    if not 1 <= top <= 100:
        raise ServiceError(400, "top must be between 1 and 100.")
    start_utc = f"{start_date}T00:00:00.000Z"
    end_utc = f"{end_date}T23:59:59.999Z"
    polygon = aoi_odata_wkt()
    spatial_filter = (
        "OData.CSC.Intersects(area=geography'SRID=4326;" + polygon + "')"
    )
    product_filter = (
        "Collection/Name eq 'SENTINEL-1' and "
        "Attributes/OData.CSC.StringAttribute/any("
        "attribute:attribute/Name eq 'productType' and "
        "attribute/Value eq 'IW_GRDH_1S')"
    )
    date_filter = (
        f"ContentDate/Start ge {start_utc} and ContentDate/Start le {end_utc}"
    )
    query = urllib.parse.urlencode({
        "$filter": f"{product_filter} and {date_filter} and {spatial_filter}",
        "$select": "Id,Name,ContentDate,ContentLength,Online,Attributes",
        "$orderby": "ContentDate/Start asc",
        "$top": str(top),
    })
    return f"{CDSE_PRODUCTS_URL}?{query}"


def normalize_product(product):
    attributes = {
        item.get("Name"): item.get("Value")
        for item in (product.get("Attributes") or [])
        if isinstance(item, dict)
    }
    return {
        "id": product.get("Id"),
        "name": product.get("Name"),
        "acquisitionDate": (product.get("ContentDate") or {}).get("Start"),
        "platform": attributes.get("platformShortName", "Sentinel-1"),
        "productType": attributes.get("productType", "IW_GRDH_1S"),
        "source": "Copernicus Data Space Ecosystem",
        "online": product.get("Online"),
        "sizeBytes": product.get("ContentLength"),
        "downloadAvailable": bool(os.environ.get("CDSE_USERNAME") and os.environ.get("CDSE_PASSWORD")),
    }


def upstream_json(url, data=None, headers=None, timeout=REQUEST_TIMEOUT):
    request_headers = {"User-Agent": "SENTINEL-Umargam-prototype/0.1"}
    if headers:
        request_headers.update(headers)
    request = urllib.request.Request(url, data=data, headers=request_headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        retry_after = error.headers.get("Retry-After")
        if error.code == 429:
            raise ServiceError(429, "Upstream rate limit reached. Retry after the indicated interval.", retry_after) from error
        if error.code in (401, 403):
            raise ServiceError(error.code, "Upstream service rejected the request or credentials.") from error
        raise ServiceError(502, f"Upstream service returned HTTP {error.code}.") from error
    except (TimeoutError, urllib.error.URLError) as error:
        reason = getattr(error, "reason", error)
        if isinstance(reason, TimeoutError):
            raise ServiceError(504, "Upstream service timed out.") from error
        raise ServiceError(502, "Unable to reach the upstream service.") from error
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ServiceError(502, "Upstream service returned invalid JSON.") from error


def search_catalogue(start_date, end_date, top=20):
    url = build_catalogue_url(start_date, end_date, top)
    payload = upstream_json(url)
    records = payload.get("value")
    if not isinstance(records, list):
        raise ServiceError(502, "Copernicus catalogue response is missing its product list.")
    return {
        "dataStatus": "REAL",
        "source": "Copernicus Data Space Ecosystem",
        "aoi": AOI["id"],
        "products": [normalize_product(record) for record in records],
    }


def aoi_bounds():
    ring = AOI["geometry"]["coordinates"][0]
    longitudes = [point[0] for point in ring]
    latitudes = [point[1] for point in ring]
    return min(latitudes), min(longitudes), max(latitudes), max(longitudes)


def overpass_query():
    south, west, north, east = aoi_bounds()
    bounds = f"{south},{west},{north},{east}"
    return (
        "[out:json][timeout:25];("
        f'way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential)$"]({bounds});'
        f'way["building"]({bounds});'
        f'way["waterway"~"^(river|stream|canal|riverbank)$"]({bounds});'
        f'way["natural"="water"]({bounds});'
        f'node["place"~"^(village|town|suburb|hamlet)$"]({bounds});'
        f'node["amenity"~"^(hospital|clinic|fire_station|police|shelter)$"]({bounds});'
        f'way["amenity"~"^(hospital|clinic|fire_station|police|shelter)$"]({bounds});'
        ");out center geom;"
    )


def overpass_to_geojson(payload):
    features = []
    for element in payload.get("elements", []):
        tags = element.get("tags", {})
        properties = {
            "osmType": element.get("type"),
            "osmId": element.get("id"),
            "name": tags.get("name"),
        }
        if element.get("type") == "way" and tags.get("highway"):
            points = element.get("geometry", [])
            if len(points) < 2:
                continue
            properties.update({"kind": "road", "highway": tags["highway"]})
            geometry = {
                "type": "LineString",
                "coordinates": [[point["lon"], point["lat"]] for point in points],
            }
        elif tags.get("amenity") in ("hospital", "clinic", "fire_station", "police", "shelter"):
            properties.update({"kind": "facility", "amenity": tags["amenity"]})
            if element.get("type") == "node":
                geometry = {"type": "Point", "coordinates": [element["lon"], element["lat"]]}
            elif element.get("center"):
                geometry = {
                    "type": "Point",
                    "coordinates": [element["center"]["lon"], element["center"]["lat"]],
                }
            else:
                continue
        elif element.get("type") == "way" and tags.get("building"):
            points = element.get("geometry", [])
            coordinates = [[point["lon"], point["lat"]] for point in points]
            if len(coordinates) < 4 or coordinates[0] != coordinates[-1]:
                continue
            properties.update({"kind": "building", "building": tags["building"]})
            geometry = {"type": "Polygon", "coordinates": [coordinates]}
        elif element.get("type") == "way" and tags.get("waterway"):
            points = element.get("geometry", [])
            if len(points) < 2:
                continue
            properties.update({"kind": "waterway", "waterway": tags["waterway"]})
            coordinates = [[point["lon"], point["lat"]] for point in points]
            if tags["waterway"] == "riverbank":
                if len(coordinates) < 4 or coordinates[0] != coordinates[-1]:
                    continue
                geometry = {"type": "Polygon", "coordinates": [coordinates]}
            else:
                geometry = {"type": "LineString", "coordinates": coordinates}
        elif element.get("type") == "way" and tags.get("natural") == "water":
            points = element.get("geometry", [])
            coordinates = [[point["lon"], point["lat"]] for point in points]
            if len(coordinates) < 4 or coordinates[0] != coordinates[-1]:
                continue
            properties.update({"kind": "waterbody", "natural": "water"})
            geometry = {"type": "Polygon", "coordinates": [coordinates]}
        elif element.get("type") == "node" and tags.get("place"):
            properties.update({"kind": "settlement", "place": tags["place"]})
            geometry = {"type": "Point", "coordinates": [element["lon"], element["lat"]]}
        else:
            continue
        features.append({"type": "Feature", "properties": properties, "geometry": geometry})
    return {"type": "FeatureCollection", "features": features}


def get_osm_context():
    with OSM_CACHE_LOCK:
        try:
            cached = json.loads(CACHE_FILE.read_text(encoding="utf-8"))
            if time.time() - cached["cachedAt"] < CACHE_TTL_SECONDS:
                return cached["data"]
        except (OSError, KeyError, TypeError, json.JSONDecodeError):
            pass

        query = urllib.parse.urlencode({"data": overpass_query()}).encode("utf-8")
        payload = upstream_json(
            OVERPASS_URL,
            data=query,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            timeout=40,
        )
        result = overpass_to_geojson(payload)
        CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        temporary = CACHE_FILE.with_suffix(".tmp")
        temporary.write_text(
            json.dumps({"cachedAt": time.time(), "data": result}),
            encoding="utf-8",
        )
        temporary.replace(CACHE_FILE)
        return result


def get_cdse_token():
    username = os.environ.get("CDSE_USERNAME")
    password = os.environ.get("CDSE_PASSWORD")
    if not username or not password:
        raise ServiceError(
            503,
            "Product download is disabled. Set CDSE_USERNAME and CDSE_PASSWORD in the API server environment.",
        )
    form = urllib.parse.urlencode({
        "client_id": "cdse-public",
        "grant_type": "password",
        "username": username,
        "password": password,
    }).encode("utf-8")
    payload = upstream_json(
        CDSE_TOKEN_URL,
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    token = payload.get("access_token")
    if not token:
        raise ServiceError(502, "CDSE authentication response did not contain an access token.")
    return token


class ApiHandler(BaseHTTPRequestHandler):
    server_version = "SENTINEL-Prototype/0.1"

    def log_message(self, format_string, *args):
        print(f"{self.address_string()} - {format_string % args}")

    def send_json(self, status, payload, headers=None):
        encoded = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        try:
            if parsed.path == "/api/status":
                self.send_json(200, {
                    "dataStatus": "REAL",
                    "cdseDownloadConfigured": bool(
                        os.environ.get("CDSE_USERNAME") and os.environ.get("CDSE_PASSWORD")
                    ),
                    "processingDependencies": {
                        name: importlib.util.find_spec(name) is not None
                        for name in ("numpy", "rasterio", "geopandas", "torch")
                    },
                })
                return
            if parsed.path == "/api/satellite/search":
                self.handle_search(urllib.parse.parse_qs(parsed.query))
                return
            if parsed.path == "/api/osm/context":
                self.send_json(200, get_osm_context(), {"Cache-Control": "public, max-age=300"})
                return
            if parsed.path.startswith("/api/satellite/download/"):
                self.handle_download(parsed.path.rsplit("/", 1)[-1])
                return
            if parsed.path == "/api/flood/geojson":
                output = ROOT / "outputs" / "flood_extent.geojson"
                if not output.is_file():
                    raise ServiceError(404, "No processed flood GeoJSON is available yet.")
                self.send_json(200, json.loads(output.read_text(encoding="utf-8")))
                return
            self.send_json(404, {"error": "API route not found."})
        except ServiceError as error:
            headers = {"Retry-After": str(error.retry_after)} if error.retry_after else None
            self.send_json(error.status, {"error": str(error)}, headers)
        except (OSError, json.JSONDecodeError) as error:
            self.send_json(500, {"error": f"Unable to read local data: {error}"})

    def handle_search(self, query):
        start_date = (query.get("startDate") or [""])[0]
        end_date = (query.get("endDate") or [""])[0]
        try:
            result = search_catalogue(start_date, end_date)
        except ServiceError as error:
            headers = {"Retry-After": str(error.retry_after)} if error.retry_after else None
            self.send_json(error.status, {"error": str(error)}, headers)
            return
        self.send_json(200, result, {"Cache-Control": "no-store"})

    def handle_download(self, product_id):
        if not re.fullmatch(r"[0-9a-fA-F-]{36}", product_id):
            self.send_json(400, {"error": "A valid Copernicus product UUID is required."})
            return
        try:
            token = get_cdse_token()
            request = urllib.request.Request(
                f"{CDSE_DOWNLOAD_URL}({product_id})/$value",
                headers={
                    "Authorization": f"Bearer {token}",
                    "User-Agent": "SENTINEL-Umargam-prototype/0.1",
                },
            )
            response = urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT)
        except ServiceError as error:
            headers = {"Retry-After": str(error.retry_after)} if error.retry_after else None
            self.send_json(error.status, {"error": str(error)}, headers)
            return
        except urllib.error.HTTPError as error:
            status = 429 if error.code == 429 else error.code if error.code in (401, 403) else 502
            message = (
                "CDSE rate limit reached; retry later."
                if error.code == 429
                else f"CDSE product download failed with HTTP {error.code}."
            )
            headers = {"Retry-After": error.headers["Retry-After"]} if error.headers.get("Retry-After") else None
            self.send_json(status, {"error": message}, headers)
            return
        except (TimeoutError, urllib.error.URLError):
            self.send_json(504, {"error": "CDSE product download timed out or could not be reached."})
            return

        with response:
            self.send_response(200)
            self.send_header("Content-Type", response.headers.get("Content-Type", "application/zip"))
            self.send_header("Content-Disposition", f'attachment; filename="sentinel-product-{product_id}.zip"')
            content_length = response.headers.get("Content-Length")
            if content_length:
                self.send_header("Content-Length", content_length)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True


def main():
    load_environment_file()
    host = os.environ.get("SENTINEL_API_HOST", "127.0.0.1")
    port = int(os.environ.get("SENTINEL_API_PORT", "8000"))
    server = ThreadingHTTPServer((host, port), ApiHandler)
    print(f"SENTINEL API listening on http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping SENTINEL API.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
