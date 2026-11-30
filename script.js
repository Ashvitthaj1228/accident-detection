
"use strict";

const $ = (id) => document.getElementById(id);
const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
const FALLBACK_CAMERA_VIDEO = "roadpulse-fallback.webm";

function getApiBaseUrl(location = window.location) {
  if (location.protocol === "https:" && location.port === "5000") {
    return location.origin;
  }
  return `https://${location.hostname || "127.0.0.1"}:5000`;
}

const API_BASE_URL = getApiBaseUrl();

function apiUrl(path) {
  return new URL(path, `${API_BASE_URL}/`).href;
}

async function readJsonResponse(response, operation) {
  const status = response.status;
  const ok = response.ok;
  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();
  const responseUrl = response.url || API_BASE_URL;

  if (!body.trim()) {
    throw new Error(`${operation} at ${responseUrl} returned an empty response (HTTP ${status}). Check that the Flask API is running at ${API_BASE_URL}.`);
  }
  if (!/application\/(?:[\w.-]+\+)?json\b/i.test(contentType)) {
    throw new Error(`${operation} at ${responseUrl} returned ${contentType || "an unknown content type"} (HTTP ${status}), not JSON. Check the API URL and Flask server.`);
  }

  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error(`${operation} at ${responseUrl} returned invalid JSON (HTTP ${status}).`);
  }
  return { payload, ok, status };
}

const cameraData = [
  {
    name: "CAMERA 01",
    place: "Anna salai Junction",
    videoUrl: "https://upload.wikimedia.org/wikipedia/commons/transcoded/f/f9/Ayalon_Freeway_Azriely_Towers_View_P1150161.ogv/Ayalon_Freeway_Azriely_Towers_View_P1150161.ogv.240p.vp9.webm"
  },
  {
    name: "CAMERA 02",
    place: "Marina beach road",
    videoUrl: "https://upload.wikimedia.org/wikipedia/commons/transcoded/c/c4/Hanoi_traffic.ogv/Hanoi_traffic.ogv.240p.vp9.webm"
  },
  {
    name: "CAMERA 03",
    place: "Central Railway Road",
    videoUrl: "https://upload.wikimedia.org/wikipedia/commons/transcoded/2/26/Ground_Level_View_of_Jalan_Teknika_Selatan.webm/Ground_Level_View_of_Jalan_Teknika_Selatan.webm.240p.vp9.webm"
  },
  {
    name: "CAMERA 04",
    place: "OMR Tech Corridor",
    videoUrl: "https://upload.wikimedia.org/wikipedia/commons/transcoded/d/d1/Galaktion_Bridge%2C_Tbilisi._17_January_2023.webm/Galaktion_Bridge%2C_Tbilisi._17_January_2023.webm.240p.vp9.webm"
  }
];

const cityNames = {
  Chennai: ["Anna Salai Junction", "Marina Beach Road", "Central Railway Area", "OMR Tech Corridor"],
  Bengaluru: ["MG Road Junction", "Outer Ring Road", "Electronic City", "Whitefield Crossing"],
  Mumbai: ["Bandra Link Road", "Marine Drive", "Andheri Junction", "Worli Sea Link"],
  Delhi: ["Connaught Place", "India Gate Road", "Ring Road Junction", "Dwarka Crossing"]
};

const cityCenters = {
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 }
};

let selectedCamera = 0;
const cameraLocalVideos = Array(cameraData.length).fill(null);
let activityItems = [];
let nextAlertId = 3;
let cameraStream = null;
let cameraRequestId = 0;
let capturedCameraImage = null;
let capturedPhoneImage = null;
let capturedImageUrl = null;
let phonePeerConnection = null;
let phoneSessionToken = null;
let phoneHeartbeatTimer = null;
let phoneAnalysisPollTimer = null;
let phoneAnalysisPollBusy = false;
let lastPhoneAnalysisId = null;
let roadMap = null;
let mapSearchMarker = null;
let mapLocationMarker = null;
let mapSearchCache = new Map();
let lastMapSearchAt = 0;
let mapSearchTimer = null;
let mapSearchRequestId = 0;
let analysisRequestId = 0;
let historyRequestId = 0;

let alerts = [
  {
    id: 1,
    title: "Sample collision alert",
    camera: "CAM-03",
    place: "Central Railway Area",
    time: "Demo record"
  },
  {
    id: 2,
    title: "Sample traffic anomaly",
    camera: "CAM-01",
    place: "Anna Salai Junction",
    time: "Demo record"
  }
];

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function getTime() {
  return new Date().toLocaleTimeString();
}

function logActivity(message) {
  activityItems.unshift({
    message,
    time: getTime()
  });

  activityItems = activityItems.slice(0, 6);

  $("activity").innerHTML = activityItems.map((item) => `
    <div class="activity-row">
      <i></i>
      <span>${escapeHTML(item.message)}</span>
      <time>${escapeHTML(item.time)}</time>
    </div>
  `).join("");
}

function renderCameras() {
  $("cameraGrid").innerHTML = cameraData.map((cam, index) => `
    <article class="camera ${selectedCamera === index ? "selected" : ""}" data-camera="${index}">
      <div class="cam-head">
        <div>
          <div class="cam-name">${cam.name}</div>
          <div class="cam-loc">⌖ ${escapeHTML(cam.place)}</div>
        </div>
        <button class="camera-select" type="button" data-index="${index}" aria-pressed="${selectedCamera === index}">
          ${selectedCamera === index ? "Selected" : "Expand clip"}
        </button>
      </div>
      <div class="camera-upload-controls">
        <button class="btn secondary camera-choose-video" type="button" data-index="${index}">Choose Video</button>
        <input class="camera-file-input visually-hidden" id="cameraVideoInput${index}" type="file" accept=".mp4,.webm,video/mp4,video/webm" data-index="${index}" aria-label="Choose a local video for Camera ${index + 1}">
        <span class="camera-file-name" data-index="${index}">${cameraLocalVideos[index] ? escapeHTML(cameraLocalVideos[index].name) : "Demo feed"}</span>
      </div>
      <video class="camera-video" controls muted playsinline preload="none" aria-label="${cameraLocalVideos[index] ? `Local video ${escapeHTML(cameraLocalVideos[index].name)} for Camera ${index + 1}; not analyzed` : `Prerecorded demo video for ${escapeHTML(cam.name)}`}" data-video-url="${cam.videoUrl}" data-camera-index="${index}"></video>
      <p class="camera-fallback" role="status" aria-live="polite" hidden></p>
      <div class="camera-actions">
        <button class="video-action camera-play" type="button" data-index="${index}" aria-pressed="false">Play</button>
        <button class="video-action camera-mute" type="button" data-index="${index}" aria-pressed="true">Unmute</button>
        <button class="video-action camera-fullscreen" type="button" data-index="${index}">Fullscreen</button>
        <span class="prerecorded-label">${cameraLocalVideos[index] ? "LOCAL VIDEO · NOT ANALYZED" : "PRERECORDED · NOT LIVE"}</span>
      </div>
    </article>
  `).join("");

  document.querySelectorAll(".camera-select").forEach((button) => {
    button.addEventListener("click", () => selectCamera(Number(button.dataset.index)));
  });

  document.querySelectorAll(".camera-choose-video").forEach((button) => {
    button.addEventListener("click", () => {
      $(`cameraVideoInput${button.dataset.index}`).click();
    });
  });

  document.querySelectorAll(".camera-file-input").forEach((input) => {
    input.addEventListener("change", () => selectCameraVideo(input));
  });

  document.querySelectorAll(".camera-video").forEach((video) => {
    const localVideo = cameraLocalVideos[Number(video.dataset.cameraIndex)];
    video.dataset.localVideo = String(Boolean(localVideo));
    video.src = localVideo ? localVideo.url : video.dataset.videoUrl;
    video.addEventListener("error", () => handleCameraVideoError(video));
    video.addEventListener("loadedmetadata", () => {
      if (video.dataset.localVideo === "true") {
        const message = video.closest(".camera").querySelector(".camera-fallback");
        message.textContent = "";
        message.hidden = true;
      }
    });
    video.addEventListener("play", () => updateCameraPlayButton(video));
    video.addEventListener("pause", () => updateCameraPlayButton(video));
    video.addEventListener("ended", () => updateCameraPlayButton(video));
  });

  document.querySelectorAll(".camera-play").forEach((button) => {
    button.addEventListener("click", () => {
      const video = document.querySelector(`.camera-video[data-camera-index="${button.dataset.index}"]`);
      if (video.paused) {
        video.play().catch(() => {
          showCameraVideoMessage(video, "This video could not be played. Choose a browser-compatible MP4 or WebM file.");
        });
      } else {
        video.pause();
      }
    });
  });

  document.querySelectorAll(".camera-mute").forEach((button) => {
    button.addEventListener("click", () => {
      const video = document.querySelector(`.camera-video[data-camera-index="${button.dataset.index}"]`);
      video.muted = !video.muted;
      button.textContent = video.muted ? "Unmute" : "Mute";
      button.setAttribute("aria-pressed", String(video.muted));
    });
  });

  document.querySelectorAll(".camera-fullscreen").forEach((button) => {
    button.addEventListener("click", async () => {
      const video = document.querySelector(`.camera-video[data-camera-index="${button.dataset.index}"]`);
      try {
        if (document.fullscreenElement === video) {
          await document.exitFullscreen();
        } else if (document.fullscreenEnabled && typeof video.requestFullscreen === "function") {
          await video.requestFullscreen();
          if (document.fullscreenElement !== video) {
            throw new Error("The browser did not enter fullscreen for this camera.");
          }
        } else {
          throw new Error("Fullscreen is unavailable in this browser.");
        }
      } catch (error) {
        showCameraVideoMessage(video, `Could not open fullscreen: ${error.message}`);
      }
    });
  });

  document.querySelectorAll(".pin").forEach((pin) => {
    pin.classList.toggle(
      "selected",
      Number(pin.dataset.index) === selectedCamera
    );
  });
}

function selectCameraVideo(input) {
  const index = Number(input.dataset.index);
  const file = input.files[0];
  if (!file) return;

  const hasSupportedExtension = /\.(mp4|webm)$/i.test(file.name);
  const hasSupportedType = !file.type
    || file.type === "application/octet-stream"
    || ["video/mp4", "video/webm"].includes(file.type);
  const video = document.querySelector(`.camera-video[data-camera-index="${index}"]`);
  if (!hasSupportedExtension || !hasSupportedType) {
    showCameraVideoMessage(video, "Unsupported file. Choose a browser-compatible MP4 or WebM video.");
    input.value = "";
    return;
  }

  const previousVideo = cameraLocalVideos[index];
  const localVideo = { name: file.name, url: URL.createObjectURL(file) };
  cameraLocalVideos[index] = localVideo;
  if (previousVideo) URL.revokeObjectURL(previousVideo.url);

  const card = video.closest(".camera");
  card.querySelector(".camera-file-name").textContent = file.name;
  card.querySelector(".prerecorded-label").textContent = "LOCAL VIDEO · NOT ANALYZED";
  video.pause();
  video.dataset.localVideo = "true";
  video.setAttribute("aria-label", `Local video ${file.name} for Camera ${index + 1}; not analyzed`);
  video.src = localVideo.url;
  video.load();
  card.querySelector(".camera-fallback").hidden = true;
  input.value = "";
  updateCameraPlayButton(video);
  video.play().catch(() => {
    showCameraVideoMessage(video, `Could not play ${file.name}. Choose a browser-compatible MP4 or WebM video.`);
  });
}

function updateCameraPlayButton(video) {
  const button = video.closest(".camera").querySelector(".camera-play");
  const isPlaying = !video.paused;
  button.textContent = isPlaying ? "Pause" : "Play";
  button.setAttribute("aria-pressed", String(isPlaying));
}

function showCameraVideoMessage(video, message) {
  const status = video.closest(".camera").querySelector(".camera-fallback");
  status.textContent = message;
  status.hidden = false;
}

document.addEventListener("fullscreenchange", () => {
  document.querySelectorAll(".camera-video").forEach((video) => {
    video.classList.toggle("camera-fullscreen-active", document.fullscreenElement === video);
  });
});

function selectCamera(index) {
  selectedCamera = index;
  document.querySelectorAll(".camera").forEach((card) => {
    const selected = Number(card.dataset.camera) === selectedCamera;
    card.classList.toggle("selected", selected);
    const button = card.querySelector(".camera-select");
    button.setAttribute("aria-pressed", String(selected));
    button.textContent = selected ? "Selected" : "Expand clip";
  });
  document.querySelectorAll(".pin").forEach((pin) => {
    pin.classList.toggle("selected", Number(pin.dataset.index) === selectedCamera);
  });
  logActivity(`Selected ${cameraData[selectedCamera].name}: ${cameraData[selectedCamera].place}`);
}

function handleCameraVideoError(video) {
  if (video.dataset.localVideo === "true") {
    const filename = cameraLocalVideos[Number(video.dataset.cameraIndex)]?.name;
    showCameraVideoMessage(video, `Could not play ${filename || "this file"}. Choose a browser-compatible MP4 or WebM video.`);
    return;
  }

  const message = video.closest(".camera").querySelector(".camera-fallback");
  if (video.dataset.fallback === "true") {
    message.textContent = "The video source and the local fallback are unavailable. Check your connection and reload.";
    message.hidden = false;
    return;
  }

  video.dataset.fallback = "true";
  video.src = FALLBACK_CAMERA_VIDEO;
  video.load();
  message.textContent = "This demo source is unavailable. A prerecorded fallback is ready; press play to view it.";
  message.hidden = false;
}

function renderAlerts() {
  $("alerts").innerHTML = alerts.length
    ? alerts.map((alert) => `
      <div class="alert">
        <span class="alert-icon">⚠</span>
        <div class="alert-content">
          <b>${escapeHTML(alert.title)}</b>
          <small>${escapeHTML(alert.camera)} · ${escapeHTML(alert.place)}</small>
        </div>
        <time>${escapeHTML(alert.time)}</time>
      </div>
    `).join("")
    : '<div class="empty">No demo alerts. Your list is clear.</div>';

  const total = String(alerts.length).padStart(2, "0");

  $("incidentCount").textContent = total;
  $("navAlertCount").textContent = total;
  $("alertBadge").textContent = `${total} ALERTS`;
}

function updateCity() {
  const city = $("city").value;

  $("cityLabel").textContent = `${city.toUpperCase()}, INDIA`;
  $("mapCity").textContent = city.toUpperCase();
  if (roadMap) {
    const center = cityCenters[city] || cityCenters.Chennai;
    roadMap.setView([center.lat, center.lng], 12);
  }

  renderCameras();
  logActivity(`Switched monitoring city to ${city}`);
}

function setMapStatus(message) {
  $("mapStatus").textContent = message;
}

function initializeRoadPulseMap() {
  if (!window.L) {
    setMapStatus("Leaflet could not load. Check your internet connection and reload.");
    return;
  }

  roadMap = L.map("roadMap").setView(
    [cityCenters[$("city").value].lat, cityCenters[$("city").value].lng],
    12
  );
  const streetLayer = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap contributors</a>"
  });
  const terrainLayer = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxZoom: 17,
    attribution: "Map data: &copy; OpenStreetMap contributors, SRTM | Map style: &copy; <a href=\"https://opentopomap.org\">OpenTopoMap</a> (CC-BY-SA)"
  });
  streetLayer.addTo(roadMap);
  L.control.layers({ "Street map": streetLayer, Terrain: terrainLayer }).addTo(roadMap);
  $("mapSearch").disabled = false;
  $("mapSearchButton").disabled = false;
  $("locateMe").disabled = false;
  setMapStatus("OpenStreetMap is ready. Search for a location or explore the map.");
}

function renderMapSearchResults(locations) {
  const results = $("mapSearchResults");
  results.replaceChildren();
  locations.forEach((location) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "map-search-result";
    option.setAttribute("role", "option");
    option.textContent = location.display_name;
    option.addEventListener("click", () => selectMapLocation(location));
    results.append(option);
  });
  results.hidden = locations.length === 0;
}

async function searchMapLocations(event) {
  event?.preventDefault();
  clearTimeout(mapSearchTimer);
  const query = $("mapSearch").value.trim();
  const cacheKey = query.toLowerCase();
  const cachedLocations = mapSearchCache.get(cacheKey);
  const requestId = ++mapSearchRequestId;
  if (!query) {
    renderMapSearchResults([]);
    setMapStatus("Enter a place to search the map.");
    return;
  }
  if (!roadMap) return;
  if (cachedLocations) {
    renderMapSearchResults(cachedLocations);
    setMapStatus(cachedLocations.length ? "Select a search result." : "No matching places found.");
    return;
  }

  const wait = 1000 - (Date.now() - lastMapSearchAt);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  if (requestId !== mapSearchRequestId || query !== $("mapSearch").value.trim()) return;

  const searchButton = $("mapSearchButton");
  searchButton.disabled = true;
  renderMapSearchResults([]);
  setMapStatus("Searching OpenStreetMap locations…");
  lastMapSearchAt = Date.now();
  try {
    const url = new URL(NOMINATIM_SEARCH_URL);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "5");
    const response = await fetch(url, { referrerPolicy: "strict-origin-when-cross-origin" });
    if (!response.ok) throw new Error(`Search returned HTTP ${response.status}.`);
    const { payload: locations } = await readJsonResponse(response, "Location search");
    if (!Array.isArray(locations)) throw new Error("OpenStreetMap returned an unexpected response.");
    if (requestId !== mapSearchRequestId || query !== $("mapSearch").value.trim()) return;
    mapSearchCache.set(cacheKey, locations);
    renderMapSearchResults(locations);
    setMapStatus(locations.length ? "Select a search result." : "No matching places found.");
  } catch (error) {
    if (requestId === mapSearchRequestId) {
      renderMapSearchResults([]);
      setMapStatus(`Location search failed: ${error.message || "Try again later."}`);
    }
  } finally {
    if (requestId === mapSearchRequestId) searchButton.disabled = false;
  }
}

function scheduleMapLocationSearch() {
  clearTimeout(mapSearchTimer);
  mapSearchRequestId += 1;
  $("mapSearchButton").disabled = false;
  renderMapSearchResults([]);
  const query = $("mapSearch").value.trim();
  if (!query) {
    setMapStatus("Enter a place to search the map.");
    return;
  }
  setMapStatus("Type to search OpenStreetMap locations…");
  mapSearchTimer = setTimeout(() => searchMapLocations(), 500);
}

function selectMapLocation(location) {
  const coordinates = [Number(location.lat), Number(location.lon)];
  if (!coordinates.every(Number.isFinite)) {
    setMapStatus("OpenStreetMap did not return coordinates for that result.");
    return;
  }
  if (mapSearchMarker) roadMap.removeLayer(mapSearchMarker);
  mapSearchMarker = L.marker(coordinates).addTo(roadMap);
  const popup = document.createElement("span");
  popup.textContent = location.display_name;
  mapSearchMarker.bindPopup(popup).openPopup();
  roadMap.flyTo(coordinates, 16);
  $("mapSearch").value = location.display_name;
  $("mapSearchResults").replaceChildren();
  $("mapSearchResults").hidden = true;
  setMapStatus(`Showing ${location.display_name}.`);
}

function locateCurrentPosition() {
  if (!roadMap) return;
  if (!navigator.geolocation) {
    setMapStatus("This browser does not support location access.");
    return;
  }

  const button = $("locateMe");
  button.disabled = true;
  setMapStatus("Waiting for your location permission…");
  navigator.geolocation.getCurrentPosition((position) => {
    const coordinates = [position.coords.latitude, position.coords.longitude];
    roadMap.setView(coordinates, 16);
    if (mapLocationMarker) roadMap.removeLayer(mapLocationMarker);
    mapLocationMarker = L.marker(coordinates).addTo(roadMap);
    mapLocationMarker.bindPopup("Your current location").openPopup();
    setMapStatus("Showing your current location. This is not an incident marker.");
    button.disabled = false;
  }, (error) => {
    const messages = {
      1: "Location permission was denied.",
      2: "Your current location is unavailable.",
      3: "The location request timed out. Try again."
    };
    setMapStatus(messages[error.code] || "Could not determine your location.");
    button.disabled = false;
  }, { enableHighAccuracy: true, timeout: 10000 });
}

function simulateAlert() {
  const city = $("city").value;
  const place = (cityNames[city] || cityNames.Chennai)[selectedCamera];

  alerts.unshift({
    id: nextAlertId++,
    title: "Simulated accident alert",
    camera: cameraData[selectedCamera].name,
    place,
    time: getTime()
  });

  alerts = alerts.slice(0, 8);

  renderAlerts();
  logActivity(`Created a DEMO alert for ${cameraData[selectedCamera].name}`);
}

function clearAlerts() {
  alerts = [];
  renderAlerts();
  logActivity("Demo incident list cleared");
}

function formatCaptureTime(captureTime) {
  if (!captureTime || !captureTime.original) {
    return "Unknown (no usable EXIF capture time)";
  }
  const zone = captureTime.timezone_known
    ? "timezone included"
    : "timezone unknown";
  return `${captureTime.original} · ${captureTime.source} · ${zone}`;
}

function renderAnalysisResult(result) {
  const statusNames = {
    possible_accident: "⚠️ ACCIDENT DETECTED!",
    no_accident_detected: "🟢 NO ACCIDENT DETECTED",
    uncertain: "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED"
  };
  const status = ["possible_accident", "no_accident_detected"].includes(result.status)
    ? result.status
    : "uncertain";
  const fallbackMessages = {
    possible_accident: "⚠️ ACCIDENT DETECTED — Please review immediately.",
    no_accident_detected: "No accident detected in this image.",
    uncertain: "The analysis could not be completed reliably. Please review this image manually."
  };
  const message = result.status === status && typeof result.message === "string" && result.message.trim()
    ? result.message
    : fallbackMessages[status];
  const confidence = typeof result.detection_confidence === "number"
    ? `<small>Accident-region detection score: ${Math.round(result.detection_confidence * 100)}% (not a calibrated probability)</small>`
    : "";
  const detections = Array.isArray(result.detections)
    ? result.detections
      .filter((detection) => detection
        && typeof detection.label === "string"
        && Number.isFinite(detection.score)
        && Array.isArray(detection.bbox_xyxy_pixels)
        && detection.bbox_xyxy_pixels.length === 4
        && detection.bbox_xyxy_pixels.every(Number.isFinite))
      .map((detection) => `<small>${escapeHTML(detection.label)} · ${Math.round(detection.score * 100)}% · box [${detection.bbox_xyxy_pixels.map((coordinate) => Math.round(coordinate)).join(", ")}] px</small>`)
      .join("")
    : "";
  const capture = result.capture_time
    ? formatCaptureTime(result.capture_time)
    : null;

  $("analysisResult").dataset.state = status === "uncertain" ? "error" : status;
  $("analysisResult").innerHTML = `
    <strong>${escapeHTML(statusNames[status])}</strong>
    <span>${escapeHTML(message)}</span>
    ${confidence}
    ${detections}
    ${capture ? `<small>Capture time: ${escapeHTML(capture)}</small>` : ""}
    ${result.uploaded_at ? `<small>Uploaded to this server: ${escapeHTML(result.uploaded_at)}</small>` : ""}
    ${result.disclaimer ? `<small>${escapeHTML(result.disclaimer)}</small>` : ""}
  `;
  return status;
}

function stopCamera() {
  cameraRequestId += 1;
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }
  $("cameraPreview").srcObject = null;
  $("cameraPreview").hidden = true;
  $("captureBtn").hidden = true;
  $("captureAnalyzeLaptopBtn").hidden = true;
  $("captureAnalyzeLaptopBtn").disabled = true;
  $("laptopCaptureStatus").hidden = true;
  $("laptopCaptureStatus").textContent = "";
}

function updateLaptopCaptureAnalyzeButton() {
  const button = $("captureAnalyzeLaptopBtn");
  const video = $("cameraPreview");
  const streamActive = cameraStream
    && cameraStream.getTracks().some((track) => track.readyState !== "ended");
  const hasFrame = video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
  button.hidden = !streamActive;
  button.disabled = !streamActive || !hasFrame;
  const captureStatus = $("laptopCaptureStatus");
  captureStatus.hidden = !streamActive || hasFrame;
  captureStatus.textContent = captureStatus.hidden
    ? ""
    : "Webcam is on; waiting for a video frame before capture is available.";
}

function updatePhoneCaptureAnalyzeButton() {
  const button = $("captureAnalyzePhoneBtn");
  const video = $("phonePreview");
  const connected = phonePeerConnection?.connectionState === "connected";
  const hasFrame = video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
  button.hidden = !connected;
  button.disabled = !connected || !hasFrame;
  if (connected) {
    const status = $("phoneCameraStatus");
    status.textContent = hasFrame
      ? "Connected"
      : "Phone connected; waiting for a video frame before capture is available.";
    status.dataset.state = hasFrame ? "connected" : "";
  }
}

function waitForIceGathering(peerConnection, timeout = 15000) {
  if (peerConnection.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      peerConnection.removeEventListener("icegatheringstatechange", checkState);
      reject(new Error("ICE gathering timed out. Check the Wi-Fi connection and firewall."));
    }, timeout);
    function checkState() {
      if (peerConnection.iceGatheringState === "complete") {
        clearTimeout(timer);
        peerConnection.removeEventListener("icegatheringstatechange", checkState);
        resolve();
      }
    }
    peerConnection.addEventListener("icegatheringstatechange", checkState);
  });
}

async function phoneSignalRequest(token, path, options = {}) {
  const sessionUrl = apiUrl(`/api/phone/sessions/${encodeURIComponent(token)}`);
  const response = await fetch(path ? `${sessionUrl}/${path}` : sessionUrl, {
    cache: "no-store",
    ...options
  });
  if (response.status === 404) {
    throw new Error("The pairing session is invalid or expired. Create a new QR code.");
  }
  if (response.status === 204) return null;
  const { payload, ok } = await readJsonResponse(response, "Phone camera signaling");
  if (!ok) throw new Error(payload.error || "Phone camera pairing failed.");
  return payload;
}

async function sendPhoneAnalysisResult(result) {
  if (!phoneSessionToken || !result || !Number.isInteger(result.id)) return;
  lastPhoneAnalysisId = result.id;
  await phoneSignalRequest(phoneSessionToken, "result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ result })
  });
}

async function pollPhoneAnalysisForDashboard(token) {
  if (phoneAnalysisPollBusy || phoneSessionToken !== token) return;
  phoneAnalysisPollBusy = true;
  try {
    const payload = await phoneSignalRequest(token, "result");
    const result = payload?.result;
    if (!result || !Number.isInteger(result.id)
      || (lastPhoneAnalysisId !== null && result.id <= lastPhoneAnalysisId)) return;
    lastPhoneAnalysisId = result.id;
    const status = renderAnalysisResult(result);
    logActivity(`Phone photo analysis received: ${status.replaceAll("_", " ")}`);
    await loadAnalysisHistory();
  } catch (error) {
    if (phoneSessionToken === token) {
      $("phoneCameraStatus").textContent = `Phone analysis sync failed: ${error.message}`;
      $("phoneCameraStatus").dataset.state = "error";
    }
  } finally {
    phoneAnalysisPollBusy = false;
  }
}

function startPhoneAnalysisPolling(token) {
  clearInterval(phoneAnalysisPollTimer);
  phoneAnalysisPollTimer = setInterval(
    () => pollPhoneAnalysisForDashboard(token),
    1000
  );
  pollPhoneAnalysisForDashboard(token);
}

async function acceptPhoneOffer(token) {
  try {
    while (phoneSessionToken === token) {
      const payload = await phoneSignalRequest(token, "offer");
      if (!payload?.description || phoneSessionToken !== token) continue;

      const nextPeerConnection = new RTCPeerConnection({ iceServers: [] });
      const previousPeerConnection = phonePeerConnection;
      phonePeerConnection = nextPeerConnection;
      previousPeerConnection?.close();
      nextPeerConnection.ontrack = (event) => {
        if (nextPeerConnection !== phonePeerConnection) return;
        const video = $("phonePreview");
        video.srcObject = event.streams[0] || new MediaStream([event.track]);
        video.hidden = false;
        video.play().catch((error) => {
          $("phoneCameraStatus").textContent = `Phone video arrived but could not play: ${error.message}`;
        });
        updatePhoneCaptureAnalyzeButton();
        if (nextPeerConnection.connectionState !== "connected") {
          $("phoneCameraStatus").textContent = "Phone video received; confirming the WebRTC connection…";
        }
      };
      nextPeerConnection.onconnectionstatechange = () => {
        if (nextPeerConnection !== phonePeerConnection) return;
        const status = $("phoneCameraStatus");
        if (nextPeerConnection.connectionState === "connected") {
          status.textContent = "Connected";
          status.dataset.state = "connected";
          $("capturePhoneBtn").hidden = false;
          updatePhoneCaptureAnalyzeButton();
          clearInterval(phoneHeartbeatTimer);
          phoneHeartbeatTimer = setInterval(() => {
            phoneSignalRequest(token, "heartbeat", { method: "POST" }).catch((error) => {
              clearInterval(phoneHeartbeatTimer);
              status.textContent = `Phone session expired: ${error.message}`;
              status.dataset.state = "error";
            });
          }, 60000);
          phoneSignalRequest(token, "heartbeat", { method: "POST" }).catch((error) => {
            status.textContent = `Connected; session renewal failed: ${error.message}`;
            status.dataset.state = "error";
          });
        } else if (nextPeerConnection.connectionState === "disconnected"
          || nextPeerConnection.connectionState === "failed"
          || nextPeerConnection.connectionState === "closed") {
          clearInterval(phoneHeartbeatTimer);
          $("capturePhoneBtn").hidden = true;
          updatePhoneCaptureAnalyzeButton();
          if (nextPeerConnection.connectionState !== "disconnected") {
            $("phonePreview").pause();
            $("phonePreview").srcObject = null;
            $("phonePreview").hidden = true;
          }
          status.textContent = nextPeerConnection.connectionState === "disconnected"
            ? "Phone connection interrupted. Waiting for it to recover…"
            : "Phone connection failed. Create a new QR code and reconnect.";
          status.dataset.state = "error";
        }
      };

      await nextPeerConnection.setRemoteDescription(payload.description);
      const answer = await nextPeerConnection.createAnswer();
      await nextPeerConnection.setLocalDescription(answer);
      await waitForIceGathering(nextPeerConnection);
      await phoneSignalRequest(token, "answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: nextPeerConnection.localDescription })
      });
      if (phoneSessionToken === token
        && nextPeerConnection.connectionState !== "connected"
        && $("phonePreview").hidden) {
        $("phoneCameraStatus").textContent = "Phone offer accepted. Waiting for its video stream…";
      }
    }
  } catch (error) {
    if (phoneSessionToken === token) {
      $("phoneCameraStatus").textContent = `Phone connection failed: ${error.message}`;
      $("phoneCameraStatus").dataset.state = "error";
    }
  }
}

async function connectPhoneCamera() {
  const dialog = $("phonePairDialog");
  $("phonePairStatus").dataset.state = "";
  $("phonePairStatus").textContent = "Creating a one-time pairing QR code…";
  $("phonePairQr").hidden = true;
  if (!dialog.open) dialog.showModal();
  try {
    await endPhonePairing();
    const response = await fetch(apiUrl("/api/phone/sessions"), { method: "POST" });
    const { payload, ok } = await readJsonResponse(response, "Phone pairing");
    if (!ok) throw new Error(payload.error || `Could not create phone pairing (HTTP ${response.status}).`);
    if (!payload.phone_url) {
      throw new Error("Could not determine the laptop network address. Open the dashboard using the laptop's Wi-Fi IP address and try again.");
    }

    phoneSessionToken = payload.token;
    lastPhoneAnalysisId = null;
    startPhoneAnalysisPolling(phoneSessionToken);
    $("phonePairUrl").value = payload.phone_url;
    $("phonePairQr").src = apiUrl(payload.qr_url);
    $("phonePairQr").hidden = false;
    $("phonePairStatus").textContent = payload.secure
      ? "Scan with the phone camera. The pairing link expires in 5 minutes."
      : "QR ready, but phone camera permission requires HTTPS. Configure a trusted local certificate before connecting.";
    if (typeof RTCPeerConnection !== "function") {
      throw new Error("This browser does not support WebRTC.");
    }
    $("phoneCameraPanel").hidden = false;
    $("phoneCameraStatus").textContent = "Waiting for the phone to scan the QR and connect.";
    $("phoneCameraStatus").dataset.state = "";
    acceptPhoneOffer(phoneSessionToken);
    logActivity("Created a phone camera pairing link");
  } catch (error) {
    $("phonePairStatus").textContent = error.message || "Could not create the pairing QR.";
    $("phonePairStatus").dataset.state = "error";
    $("phonePairQr").hidden = true;
  }
}

async function endPhonePairing() {
  clearInterval(phoneHeartbeatTimer);
  phoneHeartbeatTimer = null;
  clearInterval(phoneAnalysisPollTimer);
  phoneAnalysisPollTimer = null;
  lastPhoneAnalysisId = null;
  const token = phoneSessionToken;
  phoneSessionToken = null;
  phonePeerConnection?.close();
  phonePeerConnection = null;
  $("phonePreview").pause();
  $("phonePreview").srcObject = null;
  $("phonePreview").hidden = true;
  $("capturePhoneBtn").hidden = true;
  updatePhoneCaptureAnalyzeButton();
  if (token) {
    const response = await fetch(apiUrl(`/api/phone/sessions/${encodeURIComponent(token)}`), {
      method: "DELETE"
    });
    if (!response.ok) {
      const { payload } = await readJsonResponse(response, "Phone pairing cleanup");
      throw new Error(payload.error || `Could not close the previous phone pairing (HTTP ${response.status}).`);
    }
  }
}

async function disconnectPhoneCamera() {
  try {
    await endPhonePairing();
    $("phoneCameraStatus").textContent = "Disconnected";
    $("phoneCameraStatus").dataset.state = "";
    $("phonePairUrl").value = "";
    $("phonePairQr").hidden = true;
    $("phonePairDialog").close();
  } catch (error) {
    $("phoneCameraStatus").textContent = `Disconnected locally; server cleanup failed: ${error.message}`;
    $("phoneCameraStatus").dataset.state = "error";
  }
}

async function captureVideoFrame(video, filename) {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error("No video frame is available yet. Wait for the live preview, then try again.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not prepare an image from the camera.");
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => {
    canvas.toBlob(resolve, "image/jpeg", 0.92);
  });
  if (!blob) {
    throw new Error("The browser could not encode the captured camera frame.");
  }
  return new File([blob], filename, {
    type: "image/jpeg",
    lastModified: Date.now()
  });
}

async function captureAndAnalyzeLaptopFrame() {
  const button = $("captureAnalyzeLaptopBtn");
  const video = $("cameraPreview");
  if (button.textContent === "Capturing & analyzing…") return;
  const streamActive = cameraStream
    && cameraStream.getTracks().some((track) => track.readyState !== "ended");
  if (!streamActive) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent =
      "Laptop camera is not connected. Start the webcam before capturing a frame.";
    return;
  }
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent =
      "No laptop webcam frame is available yet. Wait for the preview, then try again.";
    return;
  }

  button.disabled = true;
  button.textContent = "Capturing & analyzing…";
  try {
    const image = await captureVideoFrame(video, "roadpulse-laptop-capture.jpg");
    capturedCameraImage = null;
    capturedPhoneImage = null;
    clearCapturedPreview();
    await analyzeImageFile(image, { stopLaptopCamera: false });
  } catch (error) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent =
      `Laptop frame analysis could not be completed: ${error.message}`;
  } finally {
    button.textContent = "Capture & Analyze Laptop Frame";
    updateLaptopCaptureAnalyzeButton();
  }
}

async function captureAndAnalyzePhoneFrame() {
  const button = $("captureAnalyzePhoneBtn");
  const video = $("phonePreview");
  if (button.disabled && phonePeerConnection?.connectionState === "connected"
    && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) return;
  if (!phonePeerConnection || phonePeerConnection.connectionState !== "connected") {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent =
      "Phone camera is not connected. Reconnect the phone before capturing a frame.";
    return;
  }
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent =
      "No phone video frame is available yet. Wait for the live preview, then try again.";
    return;
  }

  button.disabled = true;
  button.textContent = "Capturing & analyzing…";
  try {
    const image = await captureVideoFrame(video, "roadpulse-phone-capture.jpg");
    capturedPhoneImage = null;
    capturedCameraImage = null;
    clearCapturedPreview();
    await analyzeImageFile(image, { stopLaptopCamera: false });
  } catch (error) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent =
      `Phone frame analysis could not be completed: ${error.message}`;
  } finally {
    button.textContent = "Capture & Analyze Phone Frame";
    updatePhoneCaptureAnalyzeButton();
  }
}

function capturePhonePhoto() {
  const requestId = ++analysisRequestId;
  const video = $("phonePreview");
  if (!phonePeerConnection || !video.videoWidth || !video.videoHeight) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent = "The phone video is not ready yet. Wait for the live preview, then try again.";
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent = "Could not prepare an image from the phone camera.";
    return;
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((blob) => {
    if (requestId !== analysisRequestId) return;
    if (!blob) {
      $("analysisResult").dataset.state = "error";
      $("analysisResult").textContent = "Could not capture a phone-camera frame. Please try again.";
      return;
    }
    capturedCameraImage = null;
    capturedPhoneImage = new File([blob], "roadpulse-phone-capture.png", {
      type: "image/png",
      lastModified: Date.now()
    });
    clearCapturedPreview();
    capturedImageUrl = URL.createObjectURL(blob);
    $("capturedPreview").src = capturedImageUrl;
    $("capturedPreview").hidden = false;
    $("analysisImage").value = "";
    $("analysisImage").required = false;
    $("retakePhoneBtn").hidden = false;
    $("analysisResult").dataset.state = "";
    $("analysisResult").textContent = "Phone frame captured. Analyze it now, retake it, or continue using the live phone preview.";
  }, "image/png");
}

function clearPhoneCaptureForOtherInput() {
  if (!capturedPhoneImage) return;
  capturedPhoneImage = null;
  $("retakePhoneBtn").hidden = true;
  $("analysisImage").required = true;
  clearCapturedPreview();
}

function retakePhonePhoto() {
  analysisRequestId += 1;
  capturedPhoneImage = null;
  clearCapturedPreview();
  $("analysisImage").required = true;
  $("retakePhoneBtn").hidden = true;
  $("analysisResult").dataset.state = "";
  $("analysisResult").textContent = "Capture another phone frame or choose an image file.";
}

function clearCapturedPreview() {
  if (capturedImageUrl) {
    URL.revokeObjectURL(capturedImageUrl);
    capturedImageUrl = null;
  }
  $("capturedPreview").removeAttribute("src");
  $("capturedPreview").hidden = true;
}

async function startCamera() {
  analysisRequestId += 1;
  const resultElement = $("analysisResult");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    resultElement.dataset.state = "error";
    resultElement.textContent =
      "Camera capture is unavailable in this browser. Open RoadPulse on localhost or HTTPS, or choose an image file.";
    return;
  }

  $("analysisImage").value = "";
  capturedCameraImage = null;
  clearCapturedPreview();
  stopCamera();
  const requestId = cameraRequestId;
  try {
    $("cameraStartBtn").hidden = true;
    $("retakeBtn").hidden = true;
    resultElement.dataset.state = "loading";
    resultElement.textContent = "Waiting for camera permission…";
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "user" } }
    });
    if (requestId !== cameraRequestId || $("analysisImage").files.length) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    cameraStream = stream;
    const video = $("cameraPreview");
    video.srcObject = cameraStream;
    video.hidden = false;
    $("captureBtn").hidden = false;
    updateLaptopCaptureAnalyzeButton();
    resultElement.dataset.state = "";
    resultElement.textContent =
      "Camera preview is ready. Capture a still image to analyze.";
    await video.play();
  } catch (error) {
    if (cameraRequestId !== requestId) return;
    stopCamera();
    $("cameraStartBtn").hidden = false;
    resultElement.dataset.state = "error";
    const errors = {
      NotAllowedError: "Camera permission was denied. Allow access in your browser settings, or choose an image file.",
      NotFoundError: "No built-in camera is available to this browser. Check that the webcam is enabled, or choose an image file.",
      NotReadableError: "The built-in camera could not be opened. Close other apps using the webcam and check your system camera permission.",
      SecurityError: "Camera access requires a secure page. Open RoadPulse on localhost or HTTPS and allow camera access.",
      OverconstrainedError: "The built-in front-facing camera is unavailable. Check your camera settings, or choose an image file."
    };
    resultElement.textContent = errors[error.name]
      || `Could not start the built-in camera: ${error.message || "Camera unavailable."}`;
  }
}

function retakeCameraPhoto() {
  capturedCameraImage = null;
  $("analysisImage").value = "";
  $("analysisImage").required = true;
  clearCapturedPreview();
  $("retakeBtn").hidden = true;
  $("cameraStartBtn").hidden = false;
  $("analysisResult").dataset.state = "";
  $("analysisResult").textContent = "Capture another photo or choose an image file.";
  startCamera();
}

function captureCameraPhoto() {
  const requestId = ++analysisRequestId;
  const video = $("cameraPreview");
  if (!cameraStream || !video.videoWidth || !video.videoHeight) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent =
      "The camera is not ready yet. Wait for the preview, then try again.";
    return;
  }

  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    $("analysisResult").dataset.state = "error";
    $("analysisResult").textContent =
      "Could not prepare an image from the camera. Please try again.";
    return;
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((blob) => {
    if (requestId !== analysisRequestId) return;
    if (!blob) {
      $("analysisResult").dataset.state = "error";
      $("analysisResult").textContent =
        "Could not capture an image from the camera. Please try again.";
      return;
    }

    capturedCameraImage = new File([blob], "roadpulse-capture.png", {
      type: "image/png",
      lastModified: Date.now()
    });
    clearCapturedPreview();
    capturedImageUrl = URL.createObjectURL(blob);
    $("capturedPreview").src = capturedImageUrl;
    $("capturedPreview").hidden = false;
    $("analysisImage").value = "";
    $("analysisImage").required = false;
    $("cameraStartBtn").hidden = true;
    $("retakeBtn").hidden = false;
    stopCamera();
    $("analysisResult").dataset.state = "";
    $("analysisResult").textContent =
      "Photo captured. Analyze it now or retake the photo.";
  }, "image/png");
}

async function loadAnalysisHistory() {
  const requestId = ++historyRequestId;
  const historyElement = $("analysisHistory");
  try {
    const response = await fetch(apiUrl("/api/history?limit=8"));
    const { payload, ok, status } = await readJsonResponse(response, "Analysis history");
    if (requestId !== historyRequestId) return;
    if (!ok) {
      throw new Error(payload.error || `Could not load analysis history (HTTP ${status}).`);
    }
    if (!Array.isArray(payload.analyses)) {
      throw new Error("Analysis history response did not include an analyses list.");
    }

    historyElement.innerHTML = payload.analyses.length
      ? payload.analyses.map((analysis) => {
        const status = ["possible_accident", "no_accident_detected", "uncertain"].includes(analysis.status)
          ? analysis.status
          : "uncertain";
        const statusNames = {
          possible_accident: "🔴 ACCIDENT DETECTED",
          no_accident_detected: "🟢 NO ACCIDENT DETECTED",
          uncertain: "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED"
        };
        const fallbackMessages = {
          possible_accident: "⚠️ ACCIDENT DETECTED — Please review immediately.",
          no_accident_detected: "No accident detected in this image.",
          uncertain: "The analysis could not be completed reliably. Please review this image manually."
        };
        const message = typeof analysis.message === "string" && analysis.message.trim()
          ? analysis.message
          : fallbackMessages[status];
        const confidence = typeof analysis.detection_confidence === "number"
          ? `<small>Accident-region detection score: ${Math.round(analysis.detection_confidence * 100)}% (not a calibrated probability)</small>`
          : "";
        return `
          <div class="history-item" data-state="${status}">
            <strong>${escapeHTML(statusNames[status])}</strong>
            <span>${escapeHTML(message)}</span>
            ${confidence}
            <small>Capture: ${escapeHTML(formatCaptureTime(analysis.capture_time))}</small>
            <small>Upload time: ${escapeHTML(analysis.uploaded_at)}</small>
          </div>
        `;
      }).join("")
      : "No image analyses yet.";
  } catch (error) {
    if (requestId === historyRequestId) {
      historyElement.textContent = `History unavailable: ${error.message}`;
    }
  }
}

async function analyzeImage(event) {
  event.preventDefault();
  const image = capturedPhoneImage || capturedCameraImage || $("analysisImage").files[0];
  return analyzeImageFile(image);
}

async function analyzeImageFile(image, { stopLaptopCamera = true } = {}) {
  if (!image) {
    renderAnalysisResult({
      status: "uncertain",
      message: "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED. Choose a valid image before analysis can be completed."
    });
    return;
  }
  if (stopLaptopCamera) stopCamera();

  const requestId = ++analysisRequestId;
  const button = $("analyzeBtn");
  button.disabled = true;
  button.textContent = "Analyzing…";
  $("analysisResult").dataset.state = "loading";
  $("analysisResult").textContent = "Uploading and analyzing the selected image…";

  try {
    const body = new FormData();
    body.append("image", image);
    const response = await fetch(apiUrl("/api/analyze"), { method: "POST", body });
    const { payload: result, ok, status } = await readJsonResponse(response, "Image analysis");
    if (requestId !== analysisRequestId) return;
    const hasKnownStatus = result && [
      "possible_accident",
      "no_accident_detected",
      "uncertain"
    ].includes(result.status);
    const displayResult = hasKnownStatus && result.id
      ? result
      : {
        status: "uncertain",
        message: result && result.status === "uncertain" && result.message
          ? result.message
          : result && (result.message || result.error)
            ? `⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED. ${ok ? "The result could not be determined reliably." : `Analysis request failed (HTTP ${status}).`} ${result.message || result.error}`
            : `⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED. Analysis could not be completed reliably (HTTP ${status}).`
      };
    const displayedStatus = renderAnalysisResult(displayResult);
    if (hasKnownStatus && result.id) {
      try {
        await sendPhoneAnalysisResult(result);
      } catch (error) {
        logActivity(`Could not sync result to paired phone: ${error.message}`);
      }
      capturedCameraImage = null;
      capturedPhoneImage = null;
      $("retakePhoneBtn").hidden = true;
      $("analysisImage").required = true;
      clearCapturedPreview();
      $("retakeBtn").hidden = true;
      $("cameraStartBtn").hidden = false;
      await loadAnalysisHistory();
      logActivity(`Photo analysis completed: ${displayedStatus.replaceAll("_", " ")}`);
    }
    if (!ok) {
      logActivity(`Photo analysis returned HTTP ${status}`);
    }
  } catch (error) {
    const message = error instanceof TypeError
      ? `Could not reach the RoadPulse backend: ${error.message}`
      : `Photo analysis request failed: ${error.message}`;
    if (requestId === analysisRequestId) {
      renderAnalysisResult({
        status: "uncertain",
        message: `⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED. Analysis could not be completed reliably. ${message}`
      });
    }
  } finally {
    button.disabled = false;
    button.textContent = "Analyze image";
  }
}

function handleImageSelection() {
  if (!$("analysisImage").files.length) return;
  analysisRequestId += 1;
  capturedCameraImage = null;
  capturedPhoneImage = null;
  $("retakePhoneBtn").hidden = true;
  $("analysisImage").required = true;
  clearCapturedPreview();
  $("retakeBtn").hidden = true;
  $("cameraStartBtn").hidden = false;
  stopCamera();
  $("analysisResult").dataset.state = "";
  $("analysisResult").textContent = "Image selected. Analyze it to get an AI assessment.";
}

function updateClock() {
  $("clock").textContent = getTime();
}

function updateDemoStats() {
  $("vehicleCount").textContent =
    String(15 + Math.floor(Math.random() * 15)).padStart(3, "0");

  $("density").textContent =
    `${40 + Math.floor(Math.random() * 50)}%`;
}

function navigateTo(view) {
  const pages = {
    overview: {
      title: "Command Center",
      target: $("welcome")
    },
    cameras: {
      title: "Live Cameras",
      target: $("cameraSection")
    },
    incidents: {
      title: "Incident Center",
      target: $("incidentPanel")
    },
    analytics: {
      title: "Traffic Analytics",
      target: document.querySelector(".metrics")
    }
  };

  const page = pages[view];
  if (!page) return;

  $("pageTitle").textContent = page.title;

  document.querySelectorAll(".nav").forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle("active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });

  page.target.scrollIntoView({
    behavior: "smooth",
    block: "start"
  });

  logActivity(`Opened ${page.title}`);
}

$("city").addEventListener("change", updateCity);
$("addBtn").addEventListener("click", simulateAlert);
$("clearBtn").addEventListener("click", clearAlerts);
$("analysisForm").addEventListener("submit", analyzeImage);
$("cameraStartBtn").addEventListener("click", () => {
  clearPhoneCaptureForOtherInput();
  startCamera();
});
$("connectPhoneBtn").addEventListener("click", connectPhoneCamera);
$("disconnectPhoneBtn").addEventListener("click", disconnectPhoneCamera);
$("reconnectPhoneBtn").addEventListener("click", connectPhoneCamera);
$("newPhonePairBtn").addEventListener("click", connectPhoneCamera);
$("closePhonePairDialog").addEventListener("click", () => $("phonePairDialog").close());
$("capturePhoneBtn").addEventListener("click", capturePhonePhoto);
$("captureAnalyzePhoneBtn").addEventListener("click", captureAndAnalyzePhoneFrame);
$("captureAnalyzeLaptopBtn").addEventListener("click", captureAndAnalyzeLaptopFrame);
["loadeddata", "canplay", "playing", "resize"].forEach((eventName) => {
  $("cameraPreview").addEventListener(eventName, updateLaptopCaptureAnalyzeButton);
  $("phonePreview").addEventListener(eventName, updatePhoneCaptureAnalyzeButton);
});
$("copyPhoneLinkBtn").addEventListener("click", async () => {
  const field = $("phonePairUrl");
  try {
    await navigator.clipboard.writeText(field.value);
    $("phonePairStatus").textContent = "Pairing link copied. Open it on your phone.";
  } catch {
    field.focus();
    field.select();
    $("phonePairStatus").textContent = "Copy the selected pairing link and open it on your phone.";
  }
});
$("captureBtn").addEventListener("click", () => {
  clearPhoneCaptureForOtherInput();
  captureCameraPhoto();
});
$("retakePhoneBtn").addEventListener("click", retakePhonePhoto);
$("retakeBtn").addEventListener("click", retakeCameraPhoto);
$("analysisImage").addEventListener("change", handleImageSelection);
$("mapSearchForm").addEventListener("submit", searchMapLocations);
$("mapSearch").addEventListener("input", scheduleMapLocationSearch);
$("locateMe").addEventListener("click", locateCurrentPosition);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.fullscreenElement) {
    const video = document.fullscreenElement;
    document.exitFullscreen().catch(() => {
      showCameraVideoMessage(video, "Fullscreen could not be exited.");
    });
  }
});
window.addEventListener("pagehide", (event) => {
  stopCamera();
  clearInterval(phoneHeartbeatTimer);
  clearInterval(phoneAnalysisPollTimer);
  phonePeerConnection?.close();
  if (phoneSessionToken) {
    fetch(apiUrl(`/api/phone/sessions/${encodeURIComponent(phoneSessionToken)}`), {
      method: "DELETE",
      keepalive: true
    }).catch((error) => console.error("Phone pairing cleanup failed:", error));
  }
  clearCapturedPreview();
  if (!event.persisted) {
    cameraLocalVideos.forEach((localVideo) => {
      if (localVideo) URL.revokeObjectURL(localVideo.url);
    });
  }
});

document.querySelectorAll(".nav").forEach((button) => {
  button.addEventListener("click", () => {
    navigateTo(button.dataset.view);
  });
});

document.querySelectorAll(".pin").forEach((pin) => {
  pin.addEventListener("click", () => {
    selectedCamera = Number(pin.dataset.index);
    renderCameras();

    logActivity(`Selected map camera ${cameraData[selectedCamera].name}`);

    $("cameraSection").scrollIntoView({
      behavior: "smooth",
      block: "start"
    });
  });
});

renderCameras();
renderAlerts();
loadAnalysisHistory();
initializeRoadPulseMap();
updateClock();
updateDemoStats();
logActivity("RoadPulse frontend initialized");

setInterval(updateClock, 1000);
setInterval(updateDemoStats, 2500);