# RoadPulse — AI-Based Accident Detection Prototype

RoadPulse keeps the original dashboard layout and adds a single-photo analysis
flow. Users can keep selecting an existing image, capture a still from a
browser camera after granting permission, preview it, and submit it through the
same analysis API. The laptop webcam panel has a **Capture & Analyze Laptop
Frame** button that analyzes one current webcam frame directly; it does not use
the saved-image upload button. **Use camera** requests the laptop's front-facing
camera; access requires a secure browser context (localhost or HTTPS) and
browser permission. Starting laptop capture clears a previously selected file
so it cannot cancel or override the webcam stream. The dashboard also supports
a separate phone camera connection: the phone browser sends live video
directly to the laptop browser using WebRTC. The connected **Phone Camera**
panel provides **Capture & Analyze Phone Frame**, enabled only when a current
video frame is available. Either button analyzes a single frame on demand;
neither enables continuous video analysis. Flask relays short-lived pairing and WebRTC
offer/answer data, plus the latest image-analysis result for display on the
paired phone and dashboard; it does not relay video. The paired phone page can
also capture a camera frame or choose a gallery image and submit it to the same
Flask analysis endpoint. The result and available object detections are shown
on both devices, with the accident confidence score treated as a model score,
not a calibrated probability. Camera access requires localhost or HTTPS in browsers that
enforce secure contexts. The camera cards, traffic counters,
demo camera selectors, and “Simulate alert” button remain presentation-only
demos. The Leaflet/OpenStreetMap map supports location search and browser
geolocation, but does not show accident markers because the backend does not
store incident coordinates.
Uploaded images are used only for the
request and are not retained by the application; the web framework may
temporarily spool multipart request data to local temporary storage. SQLite
stores the generated image reference and analysis metadata only.

The AI result is a prototype assessment. It must not be used to confirm an
accident, assess injuries, determine a location, or decide whether emergency
services are needed.

## Project layout

```text
Backend/
  analysis.py          Local DETR inference and status/threshold logic
  app.py               Flask API and serves the existing frontend
  database.py          SQLite schema and parameterized operations
  download_model.py    Downloads the pinned model files
  image_metadata.py    EXIF capture-time extraction
  requirements.txt     Python dependencies
  test_app.py          API and persistence tests
  .venv/               Local Python environment (created during setup)
  data/                Generated SQLite database (not committed)
  models/              Downloaded model weights (not committed)
index.html
script.js
phone-camera.html
phone-camera.js
style.css
```

## Windows setup and run

Run these commands in PowerShell from the project root. The selected Python is
Python 3.13; the project environment is local to `Backend`.

```powershell
py -3.13 -m venv Backend\.venv
.\Backend\.venv\Scripts\python.exe -m pip install --upgrade pip
.\Backend\.venv\Scripts\python.exe -m pip install -r Backend\requirements.txt
.\Backend\.venv\Scripts\python.exe Backend\download_model.py
.\Backend\.venv\Scripts\python.exe Backend\app.py
```

The model download is about 166.5 MB. Keep the last command running, then open
the dashboard at the laptop's LAN URL. The server listens on the laptop's
network interfaces so a phone on the same Wi-Fi can reach it. This development
server is not intended for public or production deployment.

For the local HTTPS setup described below, the Flask API is available at
`https://127.0.0.1:5000`. If the dashboard is served separately at
`http://127.0.0.1:5500` (for example, by a VS Code static server), it sends
analysis, history, and laptop phone-signaling requests to that HTTPS API
instead of the static server. Flask allows the default local development
origins on port 5500. If using another frontend origin, set
`ROADPULSE_CORS_ORIGINS` to a comma-separated list of exact origins before
starting Flask; do not use `*`.

If you prefer activating the virtual environment first:

```powershell
.\Backend\.venv\Scripts\Activate.ps1
python -m pip install -r Backend\requirements.txt
python Backend\download_model.py
python Backend\app.py
```

PowerShell may block activation scripts due to local policy; the explicit
`.venv\Scripts\python.exe` commands above avoid changing that policy.

## Connect a phone camera with the QR code

The phone and laptop must be on the same Wi-Fi network. The phone uses browser
`getUserMedia`, which requires HTTPS on a phone; `http://localhost` is only a
secure-context exception on the device itself, not for another device on the
LAN. The dashboard's **Connect Phone Camera** button creates a random,
temporary pairing session and displays its QR code in a popup. The QR code
contains an HTTPS URL using the laptop's LAN address, the configured Flask
port, and the session token.
The signaling token expires after five idle minutes before the first
connection and the connected session expires after ten minutes without a
heartbeat. Flask relays signaling only; WebRTC sends media browser-to-browser.

### One-time local HTTPS setup

Install a trusted local certificate before using the phone camera. `mkcert`
is the simplest practical option for a private Wi-Fi test:

1. Install [mkcert](https://github.com/FiloSottile/mkcert) on the laptop and
   trust its local CA:

   ```powershell
   winget install FiloSottile.Mkcert
   mkcert -install
   ```

2. Create a certificate for the laptop's current Wi-Fi IPv4 address and run
   Flask with HTTPS. For this setup the address is `10.10.42.249`; if it
   changes, replace it in these commands and in `ROADPULSE_PHONE_HOST`. These
   PowerShell commands are from the project root:

   ```powershell
   mkcert -cert-file Backend\roadpulse-cert.pem -key-file Backend\roadpulse-key.pem 10.10.42.249 10.38.185.201 localhost 127.0.0.1
   $env:ROADPULSE_TLS_CERT = (Resolve-Path Backend\roadpulse-cert.pem).Path
   $env:ROADPULSE_TLS_KEY = (Resolve-Path Backend\roadpulse-key.pem).Path
   $env:ROADPULSE_PHONE_HOST = "10.10.42.249"
   $env:ROADPULSE_PORT = "5000"
   .\Backend\.venv\Scripts\python.exe Backend\app.py
   ```

   This includes the previous IP as an additional certificate name so old
   local links remain valid during the transition. Keep the certificate
   private key on the laptop; certificate files are ignored by Git. Flask
   listens on `0.0.0.0:5000` by default.

3. Trust mkcert's **public** `rootCA.pem` on the phone so its browser accepts
   the laptop certificate. Find the CA directory with `mkcert -CAROOT`; transfer
   only `rootCA.pem` over a trusted local method, never `rootCA-key.pem`.
   Install the certificate on the phone and enable full trust if its OS
   requires it. Android and iOS certificate installation steps differ by
   version. This local CA is for your own test devices; do not expose it as a
   public certificate authority.

4. Open `https://10.10.42.249:5000/` on the laptop. Click **Connect Phone
   Camera** and scan the QR code with the phone. On the phone page, choose
   **Front Camera** or **Back Camera**, tap **Allow Camera & Preview**, grant
   permission, then tap **Connect**. The laptop panel says **Connected** only
   after WebRTC reports a live peer connection. Use **Switch Front / Back** to
   change cameras while connected. In the laptop dashboard's **Phone Camera**
   panel, click **Capture & Analyze Phone Frame** to capture the current
   preview and submit that JPEG still to the existing Flask analysis API; the
   backend result is shown on the laptop and relayed to the paired phone.
   **Capture phone frame** remains available when you want to review a still
   before using the separate **Analyze image** upload flow. Analysis is
   button-triggered, not continuous. For a new pairing, click
   **Reconnect / show QR** on the laptop and scan its new code.
   Disconnect from either page when finished.

5. If Windows Firewall prompts, allow the Python process on **Private**
   networks only. If it does not prompt, run PowerShell as Administrator and
   add a scoped rule:

   ```powershell
   New-NetFirewallRule -DisplayName "RoadPulse Flask (Private)" -Direction Inbound -Action Allow -Program (Resolve-Path .\Backend\.venv\Scripts\python.exe).Path -Protocol TCP -LocalPort 5000 -Profile Private
   ```

   Flask signaling uses TCP port 5000; WebRTC media uses dynamically
   negotiated peer-to-peer UDP. Allow the browser on the laptop through the
   Windows Private-network firewall prompt as well. Ensure the Wi-Fi access
   point does not enable client/AP isolation. Some managed networks block
   direct UDP; this implementation does not include a public TURN relay.

The QR link must use the laptop's LAN address, not `localhost`. Set
`ROADPULSE_PHONE_HOST` to that address if the laptop has multiple network
interfaces. Camera frames sent through **Capture phone frame** or **Capture &
Analyze Phone Frame** use the same single-image upload and history behavior as
other photos; continuous video accident detection is not implemented. The QR session ID is a random bearer
token: scan it only with your own phone and do not share its link.
The phone page uses its QR-provided HTTPS origin for signaling, while the
dashboard's local development page uses `https://127.0.0.1:5000`; this keeps
phone signaling on the laptop's LAN address without routing it to port 5500.
The certificate must be trusted and valid for the hostname or IP in the URL
used by each browser.

## AI model and interpretation

- Model: [`hilmantm/detr-traffic-accident-detection`](https://huggingface.co/hilmantm/detr-traffic-accident-detection)
- Pinned revision: `38c6660dd2563da5eaf8ba62481b78ebec2fd5d6`
- The model repository declares the Apache-2.0 license and provides a
  `DetrForObjectDetection` model with `accident` and `vehicle` labels. Its
  metadata lists 41,608,392 float32 parameters; the weight file is 166,496,880
  bytes.
- The checkpoint config maps class IDs 0 and 1 to `accident` and class ID 2 to
  `vehicle`. DETR's image processor performs the configured resize and
  normalization; its object-detection postprocessor scales boxes to the
  original image dimensions. The app bases status on the returned accident
  class scores, not on filenames or upload success.
- RoadPulse uses the highest `accident` region detection score. A score of at
  least `0.50` yields `possible_accident`; the threshold is unchanged, and the
  score is a detector score, not a calibrated probability. If no accident
  region passes the threshold, including when inference returns only vehicle
  regions or no regions, the result is `uncertain` and the UI requests manual
  review. The detector has no validated negative criterion, so absence of an
  accident box is not treated as proof that no crash occurred. The API and UI
  still support an explicit `no_accident_detected` response from a detector
  that can provide a reliable negative result.
- The model card describes its training data at a high level and explicitly
  notes limitations, but does not provide independently verified accuracy
  measurements. The threshold is a documented prototype decision, not a
  validated operating point. It cannot guarantee detection of every crash.
- Each completed model inference logs one JSON record with its status,
  configured accident threshold, candidate score floor, and detections
  (label ID, mapped label, score, and bounding box in original-image pixel
  coordinates). Candidates use the existing postprocessing floor of `0.05`;
  the accident decision still uses `0.50`. Check the Flask terminal output
  after re-uploading an image to see whether it returned an `accident` region,
  only `vehicle` regions, or no candidates. Uploaded image pixels are not
  written to the log.
- The model and dependencies run locally. Inference does not send uploaded
  photos to an external service. The download script fetches only the pinned
  accident model files; the separately configured generic ResNet pretrained
  weights are disabled because the downloaded accident checkpoint already
  contains the full backbone.

To omit model files, the API still starts, but image analysis reports
`uncertain` with HTTP 503 and records the same status and message in analysis
history; it does not invent a prediction. The download script fetches only the
model config, processor config, and safetensors weights from the pinned
revision.

## API

The Flask app serves the existing `index.html`, `style.css`, and `script.js` as
well as the API, so no CORS configuration is needed.

### `GET /api/health`

Example response:

```json
{
  "status": "ok",
  "model_available": true,
  "max_upload_bytes": 10485760
}
```

`model_available` reports whether the expected local model files exist. The
first inference also loads the model into memory.

### `POST /api/analyze`

Send multipart form data with the field name `image`. Accepted formats are
JPEG, PNG, and WEBP; maximum size is 10 MB. The extension must match the actual
image format.

```powershell
curl.exe -F "image=@C:\path\to\road-photo.jpg" http://127.0.0.1:5000/api/analyze
```

Successful inference returns HTTP 201:

```json
{
  "id": 1,
  "image_reference": "generated-unique-reference.jpg",
  "status": "possible_accident",
  "model_available": true,
  "detection_confidence": 0.8231,
  "message": "⚠️ ACCIDENT DETECTED — Please review immediately.",
  "capture_time": {
    "original": "2026:10:22 10:15:00",
    "iso": "2026-10-22T10:15:00",
    "source": "EXIF DateTimeOriginal",
    "timezone_known": false
  },
  "uploaded_at": "2026-10-22T05:45:00Z",
  "disclaimer": "Prototype assessment only; not a confirmed diagnosis or an emergency-services decision."
}
```

The example values are illustrative. Missing or invalid capture metadata is
returned as `null`; an EXIF time with no offset is preserved as timezone
ambiguous. EXIF values can be missing, modified, or inaccurate.
`uploaded_at` is always the server's UTC time and is never substituted for
capture time. Validation errors return HTTP 400 or 413. Missing model files
return HTTP 503 with `status: "uncertain"`; inference failures return HTTP 500
with `status: "uncertain"`.

The dashboard displays `possible_accident` as **🔴 ACCIDENT DETECTED**,
`no_accident_detected` as **🟢 NO ACCIDENT DETECTED**, and `uncertain` as
**⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED**. While a phone pairing session is
active, the dashboard publishes the same API response to the session's result
endpoint. The phone page polls that session result and `/api/history`, showing
the same status, message, score, and recent history. It does not run a separate
prediction on the phone.

### `GET /api/history?limit=20`

Returns most recent database records first. `limit` must be from 1 through 100.
The database is created automatically at `Backend\data\roadpulse.sqlite3`.
Images are not saved; `image_reference` is a generated record identifier, not a
download URL.

## Testing

With the environment set up, run:

```powershell
.\Backend\.venv\Scripts\python.exe -m unittest discover -s Backend -v
```

The tests use a controlled detector stub for API behavior and do not claim to
validate model accuracy. They check upload validation, error handling, history,
phone signaling lifecycle, and persistence across app instances. A manual phone
test still requires a physical phone: trust the local certificate, open the
pair link, grant camera access, verify front/rear switching and live video,
then capture and analyze a frame. Browser automation can test WebRTC signaling
with a generated media stream but cannot grant a real phone camera permission.

Run the frontend response-handling tests with Node.js:

```powershell
node --test script.test.js
```

For a manual local integration check, start Flask with its trusted local TLS
certificate, open `http://127.0.0.1:5500`, and confirm
`https://127.0.0.1:5000/api/health` reports JSON. Choose and analyze a valid
image; confirm the request goes to port 5000 and the displayed result and
history match the API response. Then check history reload, phone QR creation,
and phone signaling. A 404 HTML response from port 5500 indicates the static
server was contacted instead of Flask; an HTTPS certificate error indicates
the certificate needs to be trusted or must match the backend hostname. Model
inference outcomes are prototype predictions, not verified accuracy.
 m
## Leaflet and OpenStreetMap

The map uses Leaflet 1.9.4 from its official CDN and OpenStreetMap tiles. It
requires no Google API key, Google Cloud project, or Google billing account.
Leaflet controls provide zoom, dragging, and Street/Terrain layer switching.
The search form sends a request only when submitted and caches results in
memory for the current page session. Search requests use the public
[Nominatim service](https://nominatim.openstreetmap.org/) and its
[usage policy](https://operations.osmfoundation.org/policies/nominatim/):
autocomplete is not used, requests are limited to at most one per second, and
search is for moderate, user-triggered use only. The endpoint is kept in the
`NOMINATIM_SEARCH_URL` constant in `script.js` so it can be replaced with a
provider suitable for your deployment. Do not use the public Nominatim service
for heavy or production-scale search; choose a hosted geocoder or operate your
own service. The standard OpenStreetMap tile server is also a community
resource with a [tile usage policy](https://operations.osmfoundation.org/policies/tiles/),
not a guaranteed production CDN.

Run the app as described above and open `http://127.0.0.1:5000/`. Search for a
road, street, or city, then choose one of the returned locations. Try map
zoom/drag and the Street/Terrain layer control. Click **My location** to prompt
for browser permission; geolocation requires localhost or HTTPS. Changing the
monitoring city recenters the map. OpenStreetMap and Nominatim attribution is
displayed in the map panel. Camera selectors remain demo-only, and no accident
markers appear until a verified backend source provides coordinates.

## Troubleshooting

- **`py` cannot find Python 3.13:** check `py -0p`, then choose an installed
  Python 3.13 interpreter before creating the venv.
- **Model download fails:** check internet access and rerun
  `python Backend\download_model.py` from the project root. The script uses the
  pinned Hugging Face revision and does not execute repository code.
- **`model_available` is false:** confirm that `Backend\models\detr-traffic-accident`
  contains `config.json`, `preprocessor_config.json`, and `model.safetensors`.
- **Browser cannot reach the backend:** start `Backend\app.py` and use
  `http://127.0.0.1:5000/`, not a `file:///` URL.
- **Image rejected:** select a valid JPEG, PNG, or WEBP under 10 MB. The file
  extension must match its actual encoding; HEIC/HEIF is not currently accepted.
- **No capture time:** many applications remove EXIF metadata. The system
  reports `Unknown` instead of substituting the upload time.

## College demo flow

1. Start the local Flask app and open the dashboard URL above.
2. Choose a JPEG/PNG/WEBP road photo in the Incident Center and select **Analyze
   image**.
3. Explain the possible-accident/no-accident/uncertain result, detector score
   limitation, EXIF capture time (if present), separate UTC upload time, and
   persistent analysis history.
4. Show that the sample camera feeds and **Simulate alert** are still
   presentation-only features, distinct from uploaded-photo inference.
