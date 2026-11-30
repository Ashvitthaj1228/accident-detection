"use strict";

const $ = (id) => document.getElementById(id);
const token = new URLSearchParams(window.location.hash.slice(1)).get("pair");
const status = $("phoneStatus");
const localPreview = $("phoneLocalPreview");
let phoneStream = null;
let peerConnection = null;
let heartbeatTimer = null;
let sessionValid = false;
let facingMode = "environment";
let resultPollTimer = null;
let resultPollBusy = false;
let lastDisplayedAnalysisId = null;
let phoneAnalysisBusy = false;

const analysisStatusNames = {
  possible_accident: "🔴 ACCIDENT DETECTED",
  no_accident_detected: "🟢 NO ACCIDENT DETECTED",
  uncertain: "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED"
};

const analysisStatusMessages = {
  possible_accident: "⚠️ ACCIDENT DETECTED — Please review immediately.",
  no_accident_detected: "No accident detected in this image.",
  uncertain: "The analysis could not be completed reliably. Please review this image manually."
};

function setStatus(message, state = "") {
  status.textContent = message;
  status.dataset.state = state;
}

function waitForIceGathering(peer, timeout = 15000) {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      peer.removeEventListener("icegatheringstatechange", checkState);
      reject(new Error("ICE gathering timed out. Check the Wi-Fi connection and firewall."));
    }, timeout);
    function checkState() {
      if (peer.iceGatheringState === "complete") {
        clearTimeout(timer);
        peer.removeEventListener("icegatheringstatechange", checkState);
        resolve();
      }
    }
    peer.addEventListener("icegatheringstatechange", checkState);
  });
}

async function requestSignal(path, options = {}) {
  const sessionUrl = `/api/phone/sessions/${encodeURIComponent(token)}`;
  const response = await fetch(path ? `${sessionUrl}/${path}` : sessionUrl, {
    cache: "no-store",
    ...options
  });
  if (response.status === 404) {
    throw new Error("This pairing session is invalid or expired. Scan a new QR code from the laptop.");
  }
  if (response.status === 204) return null;
  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();
  if (!body.trim()) {
    throw new Error(`Phone pairing returned an empty response (HTTP ${response.status}).`);
  }
  if (!/application\/(?:[\w.-]+\+)?json\b/i.test(contentType)) {
    throw new Error(`Phone pairing returned ${contentType || "an unknown content type"} (HTTP ${response.status}), not JSON.`);
  }
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error(`Phone pairing returned invalid JSON (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(payload.error || `Phone pairing failed (HTTP ${response.status}).`);
  }
  return payload;
}

function renderPhoneAnalysis(result) {
  const status = analysisStatusNames[result.status]
    ? result.status
    : "uncertain";
  const statusElement = $("phoneAnalysisStatus");
  statusElement.dataset.state = status === "uncertain" ? "error" : status;
  statusElement.textContent = analysisStatusNames[status];
  $("phoneAnalysisMessage").textContent =
    typeof result.message === "string" && result.message.trim()
      ? result.message
      : analysisStatusMessages[status];
  $("phoneAnalysisScore").textContent =
    typeof result.detection_confidence === "number"
      ? `Accident-region detection score: ${Math.round(result.detection_confidence * 100)}% (not a calibrated probability)`
      : "";
  const detections = Array.isArray(result.detections)
    ? result.detections
      .filter((detection) => detection
        && typeof detection.label === "string"
        && Number.isFinite(detection.score)
        && Array.isArray(detection.bbox_xyxy_pixels)
        && detection.bbox_xyxy_pixels.length === 4
        && detection.bbox_xyxy_pixels.every(Number.isFinite))
      .map((detection) => `${detection.label} · ${Math.round(detection.score * 100)}% · box [${detection.bbox_xyxy_pixels.map((coordinate) => Math.round(coordinate)).join(", ")}] px`)
      .join("; ")
    : "";
  $("phoneAnalysisDetections").textContent = detections
    ? `Detected objects: ${detections}`
    : "";
  $("phoneAnalysisDisclaimer").textContent = result.disclaimer || "";
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function renderPhoneAnalysisHistory(analyses) {
  const historyElement = $("phoneAnalysisHistory");
  historyElement.innerHTML = analyses.length
    ? analyses.map((analysis) => {
      const status = analysisStatusNames[analysis.status]
        ? analysis.status
        : "uncertain";
      const message = typeof analysis.message === "string" && analysis.message.trim()
        ? analysis.message
        : analysisStatusMessages[status];
      const score = typeof analysis.detection_confidence === "number"
        ? `<small>Accident-region detection score: ${Math.round(analysis.detection_confidence * 100)}% (not a calibrated probability)</small>`
        : "";
      const detections = Array.isArray(analysis.detections)
        ? analysis.detections
          .filter((detection) => detection
            && typeof detection.label === "string"
            && Number.isFinite(detection.score)
            && Array.isArray(detection.bbox_xyxy_pixels)
            && detection.bbox_xyxy_pixels.length === 4
            && detection.bbox_xyxy_pixels.every(Number.isFinite))
          .map((detection) => `<small>${escapeHTML(detection.label)} · ${Math.round(detection.score * 100)}% · box [${detection.bbox_xyxy_pixels.map((coordinate) => Math.round(coordinate)).join(", ")}] px</small>`)
          .join("")
        : "";
      return `
        <div class="history-item">
          <strong>${escapeHTML(analysisStatusNames[status])}</strong>
          <span>${escapeHTML(message)}</span>
          ${score}
          ${detections}
          <small>Upload time: ${escapeHTML(analysis.uploaded_at || "Unknown")}</small>
        </div>
      `;
    }).join("")
    : "No image analyses yet.";
}

async function loadPhoneAnalysisHistory() {
  const response = await fetch("/api/history?limit=8", { cache: "no-store" });
  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();
  if (!body.trim()) {
    throw new Error(`Analysis history returned an empty response (HTTP ${response.status}).`);
  }
  if (!/application\/(?:[\w.-]+\+)?json\b/i.test(contentType)) {
    throw new Error(`Analysis history returned ${contentType || "an unknown content type"} instead of JSON.`);
  }
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error("Analysis history returned invalid JSON.");
  }
  if (!response.ok) {
    throw new Error(payload.error || `Analysis history failed (HTTP ${response.status}).`);
  }
  if (!Array.isArray(payload.analyses)) {
    throw new Error("Analysis history response did not include an analyses list.");
  }
  renderPhoneAnalysisHistory(payload.analyses);
}

async function pollPhoneAnalysisResult() {
  if (!sessionValid || resultPollBusy || phoneAnalysisBusy) return;
  resultPollBusy = true;
  try {
    const payload = await requestSignal("result");
    const result = payload?.result;
    if (result && !phoneAnalysisBusy
      && (lastDisplayedAnalysisId === null || result.id > lastDisplayedAnalysisId)) {
      renderPhoneAnalysis(result);
      lastDisplayedAnalysisId = result.id;
      try {
        await loadPhoneAnalysisHistory();
      } catch (error) {
        $("phoneAnalysisHistory").textContent =
          `Analysis history unavailable: ${error.message}`;
      }
    }
  } catch (error) {
    lastDisplayedAnalysisId = null;
    $("phoneAnalysisStatus").dataset.state = "error";
    $("phoneAnalysisStatus").textContent = "Analysis Sync Error";
    $("phoneAnalysisMessage").textContent = error.message;
    $("phoneAnalysisScore").textContent = "";
  } finally {
    resultPollBusy = false;
  }
}

function startPhoneAnalysisPolling() {
  clearInterval(resultPollTimer);
  resultPollTimer = setInterval(pollPhoneAnalysisResult, 1500);
  pollPhoneAnalysisResult();
}

async function waitForAnswer(peer) {
  while (peerConnection === peer && peer.signalingState !== "closed") {
    const payload = await requestSignal("answer");
    if (payload?.description) return payload.description;
  }
  throw new Error("Phone connection was stopped.");
}

async function openPhoneCamera(facingMode) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Phone camera access requires HTTPS. Open the secure laptop pairing link.");
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { exact: facingMode } }
    });
  } catch (error) {
    if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
      throw new Error("Camera permission was denied. Allow camera access in the phone browser settings.");
    }
    if (error.name === "NotFoundError" || error.name === "OverconstrainedError") {
      throw new Error(`The selected ${facingMode === "user" ? "front" : "back"} camera is unavailable.`);
    }
    throw error;
  }
}

function updatePhoneAnalysisButtons() {
  const hasSelectedImage = $("phoneImageInput").files.length > 0;
  const videoReady = phoneStream
    && localPreview.readyState >= 2
    && localPreview.videoWidth > 0
    && localPreview.videoHeight > 0;
  $("analyzePhoneImage").disabled = !sessionValid || phoneAnalysisBusy || !hasSelectedImage;
  $("captureAnalyzePhoneFrame").disabled = !sessionValid || phoneAnalysisBusy || !videoReady;
}

async function analyzePhoneImageFile(image) {
  if (!sessionValid || phoneAnalysisBusy) return;
  if (!image) {
    setStatus("Take a photo or choose an image before analyzing.", "error");
    return;
  }

  phoneAnalysisBusy = true;
  updatePhoneAnalysisButtons();
  $("phoneAnalysisStatus").dataset.state = "waiting";
  $("phoneAnalysisStatus").textContent = "ANALYZING…";
  $("phoneAnalysisMessage").textContent = "Uploading the image to the RoadPulse backend for analysis.";
  $("phoneAnalysisScore").textContent = "";
  $("phoneAnalysisDetections").textContent = "";
  $("phoneAnalysisDisclaimer").textContent = "";
  setStatus("Analyzing image with the RoadPulse backend…");

  try {
    const body = new FormData();
    body.append("image", image);
    const response = await fetch("/api/analyze", {
      method: "POST",
      body
    });
    const contentType = response.headers.get("content-type") || "";
    const responseBody = await response.text();
    if (!responseBody.trim()) {
      throw new Error(`Image analysis returned an empty response (HTTP ${response.status}).`);
    }
    if (!/application\/(?:[\w.-]+\+)?json\b/i.test(contentType)) {
      throw new Error(`Image analysis returned ${contentType || "an unknown content type"} (HTTP ${response.status}), not JSON.`);
    }

    let result;
    try {
      result = JSON.parse(responseBody);
    } catch {
      throw new Error(`Image analysis returned invalid JSON (HTTP ${response.status}).`);
    }
    if (!result || !Number.isInteger(result.id)
      || !["possible_accident", "no_accident_detected", "uncertain"].includes(result.status)) {
      throw new Error(result?.error || result?.message || `Image analysis failed (HTTP ${response.status}).`);
    }

    renderPhoneAnalysis(result);
    lastDisplayedAnalysisId = result.id;
    try {
      await requestSignal("result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ result })
      });
      setStatus("Analysis complete. The result was shared with the paired laptop.", "connected");
    } catch (error) {
      setStatus(`Analysis complete, but could not sync the result to the laptop: ${error.message}`, "error");
    }
    try {
      await loadPhoneAnalysisHistory();
    } catch (error) {
      $("phoneAnalysisHistory").textContent = `Analysis history unavailable: ${error.message}`;
    }
  } catch (error) {
    $("phoneAnalysisStatus").dataset.state = "error";
    $("phoneAnalysisStatus").textContent = "Analysis Error";
    $("phoneAnalysisMessage").textContent = error.message || "The image could not be analyzed.";
    setStatus(`Image analysis failed: ${error.message || "Please try another image."}`, "error");
  } finally {
    phoneAnalysisBusy = false;
    updatePhoneAnalysisButtons();
  }
}

async function captureAndAnalyzePhoneFrame() {
  if (!phoneStream || localPreview.readyState < 2
    || !localPreview.videoWidth || !localPreview.videoHeight) {
    setStatus("Start the phone camera preview and wait for a frame before analyzing.", "error");
    return;
  }

  const canvas = document.createElement("canvas");
  canvas.width = localPreview.videoWidth;
  canvas.height = localPreview.videoHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    setStatus("Could not prepare an image from the phone camera.", "error");
    return;
  }
  context.drawImage(localPreview, 0, 0, canvas.width, canvas.height);
  const image = await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Could not capture a phone camera frame. Please try again."));
        return;
      }
      resolve(new File([blob], "roadpulse-phone-capture.jpg", {
        type: "image/jpeg",
        lastModified: Date.now()
      }));
    }, "image/jpeg");
  }).catch((error) => {
    setStatus(error.message, "error");
    return null;
  });
  if (image) await analyzePhoneImageFile(image);
}

async function startPhonePreview() {
  if (!sessionValid) {
    setStatus("Pairing session is invalid or expired. Scan a new QR code from the laptop.");
    return;
  }
  $("previewPhoneCamera").disabled = true;
  try {
    const stream = await openPhoneCamera(facingMode);
    phoneStream?.getTracks().forEach((track) => track.stop());
    phoneStream = stream;
    localPreview.srcObject = stream;
    localPreview.hidden = false;
    await localPreview.play();
    $("connectPhoneCamera").disabled = false;
    $("switchPhoneCamera").disabled = false;
    $("disconnectPhoneCamera").disabled = false;
    updatePhoneAnalysisButtons();
    setStatus("Camera preview ready. Tap Connect to stream it to the laptop.");
  } catch (error) {
    setStatus(error.message || "Could not start the phone camera.", "error");
  } finally {
    $("previewPhoneCamera").disabled = false;
  }
}

async function connectPhoneCamera() {
  if (!sessionValid || !phoneStream) {
    setStatus("Start a phone camera preview before connecting.");
    return;
  }
  $("connectPhoneCamera").disabled = true;
  setStatus("Connecting to the laptop dashboard…");
  let attemptPeer = null;
  try {
    peerConnection?.close();
    peerConnection = new RTCPeerConnection({ iceServers: [] });
    const peer = peerConnection;
    attemptPeer = peer;
    peer.onconnectionstatechange = () => {
      if (peerConnection !== peer) return;
      if (peer.connectionState === "connected") {
        setStatus("Connected to the RoadPulse laptop.", "connected");
        requestSignal("heartbeat", { method: "POST" }).catch((error) => {
          setStatus(`Connected, but pairing renewal failed: ${error.message}`, "error");
        });
        clearInterval(heartbeatTimer);
        heartbeatTimer = setInterval(() => {
          requestSignal("heartbeat", { method: "POST" }).catch((error) => {
            clearInterval(heartbeatTimer);
            sessionValid = false;
            $("previewPhoneCamera").disabled = true;
            $("connectPhoneCamera").disabled = true;
            setStatus(`Phone pairing expired: ${error.message}. Scan a new QR code.`, "error");
          });
        }, 60000);
      } else if (peer.connectionState === "failed") {
        clearInterval(heartbeatTimer);
        $("connectPhoneCamera").disabled = false;
        setStatus("Connection failed. Check same-Wi-Fi and firewall settings, then tap Connect to retry.", "error");
      } else if (peer.connectionState === "disconnected") {
        clearInterval(heartbeatTimer);
        $("connectPhoneCamera").disabled = false;
        setStatus("Laptop connection interrupted. Check Wi-Fi or reconnect with a new laptop QR.", "error");
      }
    };
    phoneStream.getTracks().forEach((track) => peer.addTrack(track, phoneStream));
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await waitForIceGathering(peer);
    await requestSignal("offer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: peer.localDescription })
    });
    setStatus("Offer sent. Waiting for the laptop to accept the video…");
    await peer.setRemoteDescription(await waitForAnswer(peer));
    $("disconnectPhoneCamera").disabled = false;
  } catch (error) {
    if (attemptPeer?.signalingState === "closed") return;
    if (peerConnection) {
      peerConnection.close();
      peerConnection = null;
    }
    $("connectPhoneCamera").disabled = false;
    if (error.message.includes("invalid or expired")) {
      sessionValid = false;
      $("previewPhoneCamera").disabled = true;
      $("connectPhoneCamera").disabled = true;
    }
    setStatus(error.message || "Could not connect the phone camera.", "error");
  }
}

async function selectPhoneCamera(nextFacingMode) {
  facingMode = nextFacingMode;
  $("frontCameraOption").setAttribute("aria-pressed", String(facingMode === "user"));
  $("backCameraOption").setAttribute("aria-pressed", String(facingMode === "environment"));
  if (!phoneStream) return;
  $("switchPhoneCamera").disabled = true;
  try {
    const nextStream = await openPhoneCamera(nextFacingMode);
    const nextTrack = nextStream.getVideoTracks()[0];
    const sender = peerConnection?.getSenders().find((item) => item.track?.kind === "video");
    if (sender) await sender.replaceTrack(nextTrack);
    phoneStream?.getTracks().forEach((track) => track.stop());
    phoneStream = nextStream;
    localPreview.srcObject = nextStream;
    await localPreview.play();
    setStatus(`Using the ${nextFacingMode === "user" ? "front" : "back"} camera${peerConnection?.connectionState === "connected" ? " · Connected" : " preview ready"}.`,
      peerConnection?.connectionState === "connected" ? "connected" : "");
  } catch (error) {
    setStatus(error.message || "Could not switch phone cameras.", "error");
  } finally {
    $("switchPhoneCamera").disabled = !phoneStream;
  }
}

function switchPhoneCamera() {
  selectPhoneCamera(facingMode === "environment" ? "user" : "environment");
}

async function disconnectPhoneCamera() {
  clearInterval(resultPollTimer);
  resultPollTimer = null;
  clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  peerConnection?.close();
  peerConnection = null;
  phoneStream?.getTracks().forEach((track) => track.stop());
  phoneStream = null;
  localPreview.srcObject = null;
  localPreview.hidden = true;
  $("connectPhoneCamera").disabled = true;
  $("switchPhoneCamera").disabled = true;
  $("previewPhoneCamera").disabled = false;
  $("disconnectPhoneCamera").disabled = true;
  updatePhoneAnalysisButtons();
  setStatus("Disconnected. Scan a new QR code to reconnect.");
  try {
    await requestSignal("", { method: "DELETE" });
    sessionValid = false;
    $("previewPhoneCamera").disabled = true;
  } catch (error) {
    setStatus(`Disconnected locally; server cleanup failed: ${error.message}`, "error");
  }
}

async function validatePairingSession() {
  if (!token || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
    setStatus("Pairing link is missing or invalid. Scan a new QR code from the laptop.", "error");
    return;
  }
  try {
    await requestSignal("");
    sessionValid = true;
    $("previewPhoneCamera").disabled = false;
    updatePhoneAnalysisButtons();
    setStatus("Pairing verified. Choose Front Camera or Back Camera, then allow camera preview.");
    try {
      await loadPhoneAnalysisHistory();
    } catch (error) {
      $("phoneAnalysisHistory").textContent =
        `Analysis history unavailable: ${error.message}`;
    }
    startPhoneAnalysisPolling();
  } catch (error) {
    setStatus(`Pairing link is invalid or expired: ${error.message}`, "error");
  }
}

$("previewPhoneCamera").addEventListener("click", startPhonePreview);
$("connectPhoneCamera").addEventListener("click", connectPhoneCamera);
$("phoneImageInput").addEventListener("change", updatePhoneAnalysisButtons);
$("analyzePhoneImage").addEventListener("click", () => {
  analyzePhoneImageFile($("phoneImageInput").files[0]);
});
$("captureAnalyzePhoneFrame").addEventListener("click", captureAndAnalyzePhoneFrame);
$("switchPhoneCamera").addEventListener("click", switchPhoneCamera);
$("disconnectPhoneCamera").addEventListener("click", disconnectPhoneCamera);
$("frontCameraOption").addEventListener("click", () => selectPhoneCamera("user"));
$("backCameraOption").addEventListener("click", () => selectPhoneCamera("environment"));
["loadeddata", "canplay", "playing", "resize"].forEach((eventName) => {
  localPreview.addEventListener(eventName, updatePhoneAnalysisButtons);
});
window.addEventListener("pagehide", () => {
  clearInterval(resultPollTimer);
  clearInterval(heartbeatTimer);
  peerConnection?.close();
  phoneStream?.getTracks().forEach((track) => track.stop());
  if (token) {
    fetch(`/api/phone/sessions/${encodeURIComponent(token)}`, {
      method: "DELETE",
      keepalive: true
    }).catch((error) => console.error("Phone pairing cleanup failed:", error));
  }
});

validatePairingSession();
