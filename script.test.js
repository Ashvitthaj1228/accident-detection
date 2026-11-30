"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "script.js"), "utf8");
const phoneSource = fs.readFileSync(path.join(__dirname, "phone-camera.js"), "utf8");
const apiSource = source.slice(
  source.indexOf("function getApiBaseUrl("),
  source.indexOf("const cameraData")
);
const renderSource = source.slice(
  source.indexOf("function renderAnalysisResult("),
  source.indexOf("\nfunction stopCamera")
);
const analyzeSource = source.slice(
  source.indexOf("async function analyzeImage("),
  source.indexOf("\nfunction handleImageSelection")
);
const captureAndAnalyzePhoneSource = source.slice(
  source.indexOf("async function captureAndAnalyzePhoneFrame("),
  source.indexOf("\nfunction capturePhonePhoto")
);
const videoFrameSource = source.slice(
  source.indexOf("async function captureVideoFrame("),
  source.indexOf("\nasync function captureAndAnalyzeLaptopFrame")
);
const captureAndAnalyzeLaptopSource = source.slice(
  source.indexOf("async function captureAndAnalyzeLaptopFrame("),
  source.indexOf("\nasync function captureAndAnalyzePhoneFrame")
);
const cameraButtonStateSource = source.slice(
  source.indexOf("function updateLaptopCaptureAnalyzeButton("),
  source.indexOf("\nfunction waitForIceGathering")
);
const historySource = source.slice(
  source.indexOf("async function loadAnalysisHistory("),
  source.indexOf("\nasync function analyzeImage")
);
const publishSource = source.slice(
  source.indexOf("async function sendPhoneAnalysisResult("),
  source.indexOf("\nasync function acceptPhoneOffer")
);
const dashboardPhoneResultSource = source.slice(
  source.indexOf("async function pollPhoneAnalysisForDashboard("),
  source.indexOf("\nasync function acceptPhoneOffer")
);
const phoneAnalysisSource = phoneSource.slice(
  phoneSource.indexOf("const analysisStatusNames"),
  phoneSource.indexOf("\nasync function connectPhoneCamera")
);
const phoneResultUiSource = phoneSource.slice(
  phoneSource.indexOf("const analysisStatusNames"),
  phoneSource.indexOf("\nasync function waitForAnswer")
);
const cameraCleanupSource = source.slice(
  source.indexOf("function stopCamera("),
  source.indexOf("\nfunction waitForIceGathering")
);
const clearPreviewSource = source.slice(
  source.indexOf("function clearCapturedPreview("),
  source.indexOf("\nasync function startCamera")
);
const startCameraSource = source.slice(
  source.indexOf("async function startCamera("),
  source.indexOf("\nfunction retakeCameraPhoto")
);
const captureCameraSource = source.slice(
  source.indexOf("function captureCameraPhoto("),
  source.indexOf("\nasync function loadAnalysisHistory")
);
const selectionSource = source.slice(
  source.indexOf("function handleImageSelection("),
  source.indexOf("\nfunction updateClock")
);

function createHarness(fetchImplementation, location = {
  protocol: "http:",
  hostname: "127.0.0.1",
  port: "5500",
  origin: "http://127.0.0.1:5500"
}) {
  const formUploads = [];
  const elements = {
    analysisImage: {
      files: [{ name: "road.png" }],
      value: "C:\\fakepath\\road.png",
      required: true
    },
    analyzeBtn: { disabled: false, textContent: "Analyze image" },
    analysisResult: { dataset: {}, textContent: "", innerHTML: "" },
    analysisHistory: { textContent: "", innerHTML: "" },
    retakePhoneBtn: { hidden: false },
    retakeBtn: { hidden: false },
    cameraStartBtn: { hidden: true },
    captureAnalyzePhoneBtn: { hidden: true, disabled: true, textContent: "Capture & Analyze Phone Frame" },
    captureAnalyzeLaptopBtn: { hidden: true, disabled: true, textContent: "Capture & Analyze Laptop Frame" },
    laptopCaptureStatus: { hidden: true, textContent: "" },
    cameraPreview: { readyState: 4, videoWidth: 640, videoHeight: 480 },
    phonePreview: { readyState: 4, videoWidth: 640, videoHeight: 480 },
    phoneCameraStatus: { dataset: {}, textContent: "Connected" }
  };
  const context = vm.createContext({
    $: (id) => elements[id],
    escapeHTML: (value) => String(value),
    formatCaptureTime: () => "Unknown",
    FormData: class {
      append(name, image) {
        formUploads.push({ name, image });
      }
    },
    File,
    document: {
      createElement(name) {
        assert.equal(name, "canvas");
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage() {} }),
          toBlob(callback, type) {
            callback(new Blob(["captured phone frame"], { type }));
          }
        };
      }
    },
    fetch: fetchImplementation,
    URL,
    window: { location },
    stopCamera() {},
    clearCapturedPreview() {},
    loadAnalysisHistory: async () => {},
    phoneSignalMock: async (...args) => args,
    logActivity() {},
    phoneSessionToken: null,
    phonePeerConnection: { connectionState: "connected" },
    capturedPhoneImage: null,
    capturedCameraImage: null
  });

  vm.runInContext("let analysisRequestId = 0; let historyRequestId = 0;", context);
  vm.runInContext(
    "async function phoneSignalRequest(...args) { return phoneSignalMock(...args); }",
    context
  );
  vm.runInContext(
    `${apiSource}\n${renderSource}\n${publishSource}\n${historySource}\n${analyzeSource}\n${videoFrameSource}\n${captureAndAnalyzeLaptopSource}\n${captureAndAnalyzePhoneSource}\n${cameraButtonStateSource}\n${selectionSource}`,
    context
  );
  return { context, elements, formUploads };
}

function response(payload, status = 201) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    url: "https://127.0.0.1:5000/api/test",
    headers: {
      get: (name) => name.toLowerCase() === "content-type" ? "application/json; charset=utf-8" : null
    },
    text: async () => body
  };
}

test("frontend sends analysis to Flask on HTTPS and displays its actual response", async () => {
  const apiResult = {
    id: 1,
    status: "possible_accident",
    detection_confidence: 0.82,
    message: "⚠️ ACCIDENT DETECTED — Please review immediately."
  };
  const requestUrls = [];
  const { context, elements, formUploads } = createHarness(async (url) => {
    requestUrls.push(url);
    return response(apiResult);
  });

  await context.analyzeImage({ preventDefault() {} });

  assert.equal(formUploads.length, 1);
  assert.equal(formUploads[0].name, "image");
  assert.equal(formUploads[0].image.name, "road.png");
  assert.deepEqual(requestUrls, [
    "https://127.0.0.1:5000/api/analyze",
    "https://127.0.0.1:5000/api/history?limit=8"
  ]);
  assert.equal(elements.analysisResult.dataset.state, "possible_accident");
  assert.match(elements.analysisResult.innerHTML, /⚠️ ACCIDENT DETECTED!/);
  assert.match(elements.analysisResult.innerHTML, /Please review immediately/);
  assert.match(elements.analysisResult.innerHTML, /82%/);
});

test("phone frame capture sends JPEG to analysis API and relays the real result", async () => {
  const analysisResult = {
    id: 71,
    status: "uncertain",
    detection_confidence: 0.32,
    message: "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED.",
    disclaimer: "Prototype assessment only."
  };
  const requestUrls = [];
  let publishedResult;
  const { context, elements, formUploads } = createHarness(async (url) => {
    requestUrls.push(url);
    return response(analysisResult, 201);
  });
  context.phoneSessionToken = "paired-phone";
  context.updatePhoneCaptureAnalyzeButton();
  context.phoneSignalMock = async (_token, endpoint, request) => {
    if (endpoint === "result") publishedResult = JSON.parse(request.body).result;
    return {};
  };
  let laptopCameraStopped = false;
  context.stopCamera = () => {
    laptopCameraStopped = true;
  };

  await context.captureAndAnalyzePhoneFrame();

  assert.deepEqual(requestUrls, [
    "https://127.0.0.1:5000/api/analyze",
    "https://127.0.0.1:5000/api/history?limit=8"
  ]);
  assert.equal(formUploads.length, 1);
  assert.equal(formUploads[0].name, "image");
  assert.equal(formUploads[0].image.name, "roadpulse-phone-capture.jpg");
  assert.equal(formUploads[0].image.type, "image/jpeg");
  assert.equal(elements.analysisImage.value, "C:\\fakepath\\road.png");
  assert.equal(elements.analysisResult.dataset.state, "error");
  assert.match(elements.analysisResult.innerHTML, /UNCERTAIN — MANUAL REVIEW REQUIRED/);
  assert.deepEqual(publishedResult, analysisResult);
  assert.equal(laptopCameraStopped, false);
  assert.equal(elements.captureAnalyzePhoneBtn.disabled, false);
});

test("phone frame analysis shows backend network failures without inventing a result", async () => {
  const { context, elements } = createHarness(async () => {
    throw new TypeError("offline");
  });
  context.updatePhoneCaptureAnalyzeButton();

  await context.captureAndAnalyzePhoneFrame();

  assert.equal(elements.analysisResult.dataset.state, "error");
  assert.match(elements.analysisResult.innerHTML, /UNCERTAIN — MANUAL REVIEW REQUIRED/);
  assert.match(elements.analysisResult.innerHTML, /offline/);
  assert.equal(elements.captureAnalyzePhoneBtn.disabled, false);
});

test("phone frame analysis handles disconnected and unavailable video frames without an API request", async (t) => {
  await t.test("phone disconnected", async () => {
    let requestCount = 0;
    const { context, elements } = createHarness(async () => {
      requestCount += 1;
      return response({});
    });
    context.phonePeerConnection = null;

    await context.captureAndAnalyzePhoneFrame();

    assert.equal(requestCount, 0);
    assert.equal(elements.analysisResult.dataset.state, "error");
    assert.match(elements.analysisResult.textContent, /not connected/);
  });

  await t.test("video frame not ready", async () => {
    let requestCount = 0;
    const { context, elements } = createHarness(async () => {
      requestCount += 1;
      return response({});
    });
    elements.phonePreview.videoWidth = 0;

    await context.captureAndAnalyzePhoneFrame();

    assert.equal(requestCount, 0);
    assert.equal(elements.analysisResult.dataset.state, "error");
    assert.match(elements.analysisResult.textContent, /No phone video frame is available/);
  });
});

test("camera capture buttons are enabled only when their source has a live frame", () => {
  const { context, elements } = createHarness(async () => response({}));

  context.updatePhoneCaptureAnalyzeButton();
  assert.equal(elements.captureAnalyzePhoneBtn.hidden, false);
  assert.equal(elements.captureAnalyzePhoneBtn.disabled, false);

  elements.phonePreview.videoWidth = 0;
  context.updatePhoneCaptureAnalyzeButton();
  assert.equal(elements.captureAnalyzePhoneBtn.hidden, false);
  assert.equal(elements.captureAnalyzePhoneBtn.disabled, true);

  elements.phonePreview.videoWidth = 640;
  context.phonePeerConnection = { connectionState: "disconnected" };
  context.updatePhoneCaptureAnalyzeButton();
  assert.equal(elements.captureAnalyzePhoneBtn.hidden, true);
  assert.equal(elements.captureAnalyzePhoneBtn.disabled, true);
});

test("frontend displays no-accident and uncertain API statuses without a positive fallback", async (t) => {
  const scenarios = [
    {
      result: {
        id: 2,
        status: "no_accident_detected",
        detection_confidence: null,
        message: "No accident detected in this image."
      },
      state: "no_accident_detected",
      text: "No accident detected in this image."
    },
    {
      result: {
        id: 3,
        status: "uncertain",
        detection_confidence: null,
        message: "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED. Analysis could not be completed reliably. Model missing."
      },
      status: 503,
      state: "error",
      text: "UNCERTAIN — MANUAL REVIEW REQUIRED"
    },
    {
      result: { error: "The uploaded file is not a valid supported image." },
      status: 400,
      state: "error",
      text: "not a valid supported image"
    },
    {
      result: "<!DOCTYPE html><html><body>Not Found</body></html>",
      status: 404,
      contentType: "text/html",
      state: "error",
      text: "not JSON"
    },
    {
      result: "",
      status: 500,
      contentType: "text/html",
      state: "error",
      text: "empty response"
    }
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.state, async () => {
      const { context, elements } = createHarness(async () => ({
        ...response(scenario.result, scenario.status || 201),
        headers: {
          get: (name) => name.toLowerCase() === "content-type"
            ? scenario.contentType || "application/json"
            : null
        }
      }));

      await context.analyzeImage({ preventDefault() {} });

      assert.equal(elements.analysisResult.dataset.state, scenario.state);
      assert.match(elements.analysisResult.innerHTML, new RegExp(scenario.text));
      if (scenario.result.status === "uncertain") {
        assert.match(
          elements.analysisResult.innerHTML,
          /<strong>⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED<\/strong>/
        );
      }
      assert.doesNotMatch(elements.analysisResult.innerHTML, /🔴 ACCIDENT DETECTED/);
    });
  }
});

test("frontend marks a network failure uncertain", async () => {
  const { context, elements } = createHarness(async () => {
    throw new TypeError("offline");
  });

  await context.analyzeImage({ preventDefault() {} });

  assert.equal(elements.analysisResult.dataset.state, "error");
  assert.match(elements.analysisResult.innerHTML, /UNCERTAIN — MANUAL REVIEW REQUIRED/);
  assert.match(elements.analysisResult.innerHTML, /offline/);
});

test("analysis history renders the stored status, message, and score", async () => {
  const history = {
    analyses: [{
      status: "possible_accident",
      message: "⚠️ ACCIDENT DETECTED — Please review immediately.",
      detection_confidence: 0.82,
      capture_time: null,
      uploaded_at: "2026-10-23T12:00:00Z"
    }]
  };
  let requestUrl;
  const { context, elements } = createHarness(async (url) => {
    requestUrl = url;
    return response(history);
  });

  await context.loadAnalysisHistory();

  assert.equal(requestUrl, "https://127.0.0.1:5000/api/history?limit=8");
  assert.match(elements.analysisHistory.innerHTML, /🔴 ACCIDENT DETECTED/);
  assert.match(elements.analysisHistory.innerHTML, /Please review immediately/);
  assert.match(elements.analysisHistory.innerHTML, /82%/);
});

test("frontend rejects unexpected history HTML and empty API responses", async (t) => {
  for (const invalidResponse of [
    {
      response: response("<!DOCTYPE html><html></html>", 404),
      expected: "not JSON"
    },
    {
      response: response("", 502),
      expected: "empty response"
    }
  ]) {
    await t.test(invalidResponse.expected, async () => {
      const { context, elements } = createHarness(async () => ({
        ...invalidResponse.response,
        headers: { get: () => "text/html" }
      }));
      await context.loadAnalysisHistory();
      assert.match(elements.analysisHistory.textContent, new RegExp(invalidResponse.expected));
    });
  }
});

test("API base uses the current HTTPS Flask origin for phone pages", () => {
  const { context } = createHarness(async () => response({}));
  const baseUrl = vm.runInContext(
    'getApiBaseUrl({ protocol: "https:", hostname: "192.168.1.23", port: "5000", origin: "https://192.168.1.23:5000" })',
    context
  );
  assert.equal(baseUrl, "https://192.168.1.23:5000");
  assert.equal(
    vm.runInContext(
      'getApiBaseUrl({ protocol: "http:", hostname: "localhost", port: "5500", origin: "http://localhost:5500" })',
      context
    ),
    "https://localhost:5000"
  );
});

test("laptop publishes the unchanged backend result to the active phone session", async () => {
  let published;
  const { context } = createHarness(async () => response({}), {
    protocol: "https:",
    hostname: "127.0.0.1",
    port: "5000",
    origin: "https://127.0.0.1:5000"
  });
  context.phoneSessionToken = "pair-token";
  context.phoneSignalMock = async (...args) => {
    published = args;
  };
  const result = {
    id: 41,
    status: "possible_accident",
    detection_confidence: 0.82,
    message: "⚠️ ACCIDENT DETECTED — Please review immediately."
  };

  await context.sendPhoneAnalysisResult(result);

  assert.equal(published[0], "pair-token");
  assert.equal(published[1], "result");
  assert.equal(published[2].method, "POST");
  assert.deepEqual(JSON.parse(published[2].body), { result });
});

test("phone image analysis uploads to Flask and publishes the actual result to its paired laptop", async () => {
  const result = {
    id: 86,
    status: "possible_accident",
    detection_confidence: 0.82,
    message: "⚠️ ACCIDENT DETECTED — Please review immediately.",
    detections: [{
      label: "accident",
      score: 0.82,
      bbox_xyxy_pixels: [1, 2, 20, 24]
    }]
  };
  const elements = {
    phoneAnalysisStatus: { dataset: {}, textContent: "" },
    phoneAnalysisMessage: { textContent: "" },
    phoneAnalysisScore: { textContent: "" },
    phoneAnalysisDetections: { textContent: "" },
    phoneAnalysisDisclaimer: { textContent: "" },
    phoneAnalysisHistory: { textContent: "", innerHTML: "" },
    phoneImageInput: { files: [{ name: "accident.jpg" }] },
    analyzePhoneImage: { disabled: false },
    captureAnalyzePhoneFrame: { disabled: false },
    phoneStatus: { dataset: {}, textContent: "" }
  };
  const uploads = [];
  const signalRequests = [];
  let analysisResponse = result;
  let analysisHttpStatus = 201;
  const context = vm.createContext({
    $: (id) => elements[id],
    escapeHTML: (value) => String(value),
    setStatus: (message, state = "") => {
      elements.phoneStatus.textContent = message;
      elements.phoneStatus.dataset.state = state;
    },
    sessionValid: true,
    phoneAnalysisBusy: false,
    phoneStream: null,
    localPreview: { readyState: 0, videoWidth: 0, videoHeight: 0 },
    lastDisplayedAnalysisId: null,
    FormData: class {
      append(name, image) {
        uploads.push({ name, image });
      }
    },
    fetch: async (url, options = {}) => {
      if (url === "/api/analyze") {
        return {
          status: analysisHttpStatus,
          headers: { get: () => "application/json" },
          text: async () => JSON.stringify(analysisResponse)
        };
      }
      if (url.endsWith("/result")) {
        signalRequests.push({ url, options });
        return {
          status: 202,
          ok: true,
          headers: { get: () => "application/json" },
          text: async () => JSON.stringify({ status: "result received" })
        };
      }
      return {
        status: 200,
        ok: true,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ analyses: [] })
      };
    }
  });
  vm.runInContext(
    "const status = $(\"phoneStatus\"); const token = \"paired-phone\"; let phoneAnalysisBusy = false; let lastDisplayedAnalysisId = null; let sessionValid = true; let phoneStream = null;",
    context
  );
  vm.runInContext(phoneAnalysisSource, context);
  await vm.runInContext('analyzePhoneImageFile({ name: "accident.jpg" })', context);

  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].name, "image");
  assert.equal(uploads[0].image.name, "accident.jpg");
  assert.equal(elements.phoneAnalysisStatus.textContent, "🔴 ACCIDENT DETECTED");
  assert.match(elements.phoneAnalysisDetections.textContent, /accident.*82%/);
  assert.equal(signalRequests.length, 1, elements.phoneStatus.textContent);
  assert.equal(signalRequests[0].options.method, "POST");
  assert.deepEqual(JSON.parse(signalRequests[0].options.body), { result });

  analysisResponse = { error: "Unsupported file extension. Use JPEG, PNG, or WEBP." };
  analysisHttpStatus = 400;
  await vm.runInContext('analyzePhoneImageFile({ name: "unsupported.gif" })', context);
  assert.equal(elements.phoneAnalysisStatus.textContent, "Analysis Error");
  assert.match(elements.phoneAnalysisMessage.textContent, /Unsupported file extension/);
  assert.equal(signalRequests.length, 1);
});

test("laptop displays a phone analysis once and ignores duplicate result polls", async () => {
  const elements = {
    analysisResult: { dataset: {}, textContent: "", innerHTML: "" }
  };
  const result = {
    id: 87,
    status: "possible_accident",
    detection_confidence: 0.82,
    message: "⚠️ ACCIDENT DETECTED — Please review immediately."
  };
  let activityCount = 0;
  const context = vm.createContext({
    $: (id) => elements[id],
    escapeHTML: (value) => String(value),
    formatCaptureTime: () => "Unknown",
    logActivity: () => { activityCount += 1; },
    loadAnalysisHistory: async () => {},
    phoneSessionToken: "paired-phone",
    phoneAnalysisPollBusy: false,
    lastPhoneAnalysisId: null,
    phoneSignalRequest: async () => ({ result })
  });
  vm.runInContext("let phoneAnalysisPollBusy = false; let lastPhoneAnalysisId = null; let phoneSessionToken = 'paired-phone';", context);
  vm.runInContext(`${renderSource}\n${dashboardPhoneResultSource}`, context);

  await vm.runInContext('pollPhoneAnalysisForDashboard("paired-phone")', context);
  await vm.runInContext('pollPhoneAnalysisForDashboard("paired-phone")', context);

  assert.equal(elements.analysisResult.dataset.state, "possible_accident");
  assert.match(elements.analysisResult.innerHTML, /ACCIDENT DETECTED!/);
  assert.equal(activityCount, 1);
});

test("phone displays backend outcomes and flags uncertain results for manual review", () => {
  const elements = {
    phoneAnalysisStatus: { dataset: {}, textContent: "" },
    phoneAnalysisMessage: { textContent: "" },
    phoneAnalysisScore: { textContent: "" },
    phoneAnalysisDetections: { textContent: "" },
    phoneAnalysisDisclaimer: { textContent: "" },
    phoneAnalysisHistory: { textContent: "", innerHTML: "" }
  };
  const context = vm.createContext({
    $: (id) => elements[id],
    escapeHTML: (value) => String(value)
  });
  vm.runInContext(phoneResultUiSource, context);

  vm.runInContext(
    `renderPhoneAnalysis({
      status: "possible_accident",
      message: "⚠️ ACCIDENT DETECTED — Please review immediately.",
      detection_confidence: 0.82
    })`,
    context
  );
  assert.equal(elements.phoneAnalysisStatus.textContent, "🔴 ACCIDENT DETECTED");
  assert.equal(elements.phoneAnalysisStatus.dataset.state, "possible_accident");
  assert.equal(elements.phoneAnalysisScore.textContent.includes("82%"), true);

  vm.runInContext(
    `renderPhoneAnalysis({
      status: "no_accident_detected",
      message: "No accident detected in this image.",
      detection_confidence: null
    })`,
    context
  );
  assert.equal(elements.phoneAnalysisStatus.textContent, "🟢 NO ACCIDENT DETECTED");
  assert.equal(elements.phoneAnalysisMessage.textContent, "No accident detected in this image.");

  vm.runInContext(
    `renderPhoneAnalysis({
      status: "uncertain",
      message: "Model unavailable.",
      detection_confidence: null
    })`,
    context
  );
  assert.equal(elements.phoneAnalysisStatus.textContent, "⚠️ UNCERTAIN — MANUAL REVIEW REQUIRED");
  assert.equal(elements.phoneAnalysisStatus.dataset.state, "error");

  vm.runInContext(
    `renderPhoneAnalysisHistory([{
      status: "possible_accident",
      message: "⚠️ ACCIDENT DETECTED — Please review immediately.",
      detection_confidence: 0.82,
      uploaded_at: "2026-10-23T17:30:00Z"
    }])`,
    context
  );
  assert.match(elements.phoneAnalysisHistory.innerHTML, /🔴 ACCIDENT DETECTED/);
  assert.match(elements.phoneAnalysisHistory.innerHTML, /82%/);
});

test("choosing a new image clears the previous result and rejects its late response", async () => {
  let resolveFetch;
  const { context, elements } = createHarness(() => new Promise((resolve) => {
    resolveFetch = resolve;
  }));
  const pending = context.analyzeImage({ preventDefault() {} });

  context.handleImageSelection();
  resolveFetch(response({
    id: 4,
    status: "possible_accident",
    detection_confidence: 0.95,
    message: "⚠️ ACCIDENT DETECTED — Please review immediately."
  }));
  await pending;

  assert.equal(elements.analysisResult.dataset.state, "");
  assert.equal(elements.analysisResult.textContent, "Image selected. Analyze it to get an AI assessment.");
});

function createCameraHarness(getUserMedia, fetchImplementation = async () => response({
  id: 5,
  status: "no_accident_detected",
  detection_confidence: null,
  message: "No accident detected in this image."
})) {
  let selectedFile = { name: "previous-upload.png" };
  let selectedFileValue = "C:\\fakepath\\previous-upload.png";
  const elements = {
    analysisImage: {
      get files() {
        return selectedFile ? [selectedFile] : [];
      },
      get value() {
        return selectedFileValue;
      },
      set value(value) {
        selectedFileValue = value;
        if (!value) selectedFile = null;
      },
      required: true
    },
    analysisResult: { dataset: {}, textContent: "", innerHTML: "" },
    cameraStartBtn: { hidden: false },
    cameraPreview: {
      srcObject: null,
      hidden: true,
      readyState: 4,
      videoWidth: 640,
      videoHeight: 480,
      play: async () => {}
    },
    captureBtn: { hidden: true },
    captureAnalyzeLaptopBtn: {
      hidden: true,
      disabled: true,
      textContent: "Capture & Analyze Laptop Frame"
    },
    laptopCaptureStatus: { hidden: true, textContent: "" },
    retakeBtn: { hidden: true },
    capturedPreview: {
      src: "",
      hidden: true,
      removeAttribute(name) {
        if (name === "src") this.src = "";
      }
    },
    analyzeBtn: { disabled: false, textContent: "Analyze image" },
    retakePhoneBtn: { hidden: true },
    analysisHistory: { textContent: "", innerHTML: "" }
  };
  let appendedImage = null;
  let appendedName = null;
  const stream = {
    stopped: false,
    getTracks() {
      return [{
        readyState: this.stopped ? "ended" : "live",
        stop: () => {
          this.stopped = true;
        }
      }];
    }
  };
  const context = vm.createContext({
    $: (id) => elements[id],
    navigator: { mediaDevices: { getUserMedia } },
    document: {
      createElement(name) {
        assert.equal(name, "canvas");
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage() {} }),
          toBlob(callback, type = "image/png") {
            callback(new Blob(["captured frame"], { type }));
          }
        };
      }
    },
    URL: class extends URL {
      static createObjectURL() {
        return "blob:captured-frame";
      }
      static revokeObjectURL() {}
    },
    File,
    FormData: class {
      append(name, image) {
        appendedImage = image;
        appendedName = name;
      }
    },
    fetch: fetchImplementation,
    window: {
      location: {
        protocol: "http:",
        hostname: "127.0.0.1",
        port: "5500",
        origin: "http://127.0.0.1:5500"
      }
    },
    clearInterval() {},
    logActivity() {},
    loadAnalysisHistory: async () => {},
    escapeHTML: (value) => String(value),
    formatCaptureTime: () => "Unknown",
    phonePeerConnection: null
  });
  vm.runInContext(
    "let cameraRequestId = 0; let cameraStream = null; let analysisRequestId = 0; let capturedCameraImage = null; let capturedPhoneImage = null; let capturedImageUrl = null; let historyRequestId = 0;",
    context
  );
  vm.runInContext(
    `${apiSource}\n${renderSource}\n${cameraButtonStateSource}\n${videoFrameSource}\n${captureAndAnalyzeLaptopSource}\n${cameraCleanupSource}\n${clearPreviewSource}\n${startCameraSource}\n${captureCameraSource}\n${historySource}\n${analyzeSource}`,
    context
  );
  return {
    context,
    elements,
    stream,
    getAppendedImage: () => appendedImage,
    getAppendedName: () => appendedName
  };
}

test("laptop camera clears a prior file and requests the built-in front-facing camera", async () => {
  let constraints;
  const { context, elements, stream } = createCameraHarness(async (request) => {
    constraints = request;
    return stream;
  });

  await context.startCamera();

  assert.equal(elements.analysisImage.value, "");
  assert.deepEqual(JSON.parse(JSON.stringify(constraints)), {
    audio: false,
    video: { facingMode: { ideal: "user" } }
  });
  assert.equal(elements.cameraPreview.srcObject, stream);
  assert.equal(elements.cameraPreview.hidden, false);
  assert.equal(elements.captureBtn.hidden, false);
  assert.equal(elements.analysisResult.textContent, "Camera preview is ready. Capture a still image to analyze.");
});

test("laptop camera permission errors explain how to recover", async () => {
  const { context, elements } = createCameraHarness(async () => {
    const error = new Error("permission denied");
    error.name = "NotAllowedError";
    throw error;
  });

  await context.startCamera();

  assert.equal(elements.analysisResult.dataset.state, "error");
  assert.match(elements.analysisResult.textContent, /Camera permission was denied/);
  assert.equal(elements.cameraStartBtn.hidden, false);
});

test("laptop Capture & Analyze sends the live webcam JPEG without opening upload or stopping the stream", async () => {
  const requests = [];
  const apiResult = {
    id: 72,
    status: "possible_accident",
    detection_confidence: 0.76,
    message: "⚠️ ACCIDENT DETECTED — Please review immediately."
  };
  const { context, elements, stream, getAppendedImage, getAppendedName } =
    createCameraHarness(
      async () => stream,
      async (url) => {
        requests.push(url);
        return response(apiResult);
      }
    );

  await context.startCamera();
  assert.equal(elements.captureAnalyzeLaptopBtn.disabled, false);
  await context.captureAndAnalyzeLaptopFrame();

  assert.equal(getAppendedName(), "image");
  assert.equal(getAppendedImage().name, "roadpulse-laptop-capture.jpg");
  assert.equal(getAppendedImage().type, "image/jpeg");
  assert.deepEqual(requests, [
    "https://127.0.0.1:5000/api/analyze",
    "https://127.0.0.1:5000/api/history?limit=8"
  ]);
  assert.equal(elements.analysisImage.value, "");
  assert.equal(elements.analysisResult.dataset.state, "possible_accident");
  assert.match(elements.analysisResult.innerHTML, /76%/);
  assert.equal(elements.cameraPreview.srcObject, stream);
  assert.equal(stream.stopped, false);
  assert.equal(elements.captureAnalyzeLaptopBtn.disabled, false);
});

test("laptop frame capture reports disconnected or unavailable video without an API request", async (t) => {
  await t.test("webcam disconnected", async () => {
    let requests = 0;
    const { context, elements } = createCameraHarness(
      async () => null,
      async () => {
        requests += 1;
        return response({});
      }
    );

    await context.captureAndAnalyzeLaptopFrame();

    assert.equal(requests, 0);
    assert.equal(elements.analysisResult.dataset.state, "error");
    assert.match(elements.analysisResult.textContent, /Laptop camera is not connected/);
  });

  await t.test("frame unavailable", async () => {
    let requests = 0;
    const { context, elements } = createCameraHarness(
      async () => ({
        getTracks: () => [{ readyState: "live", stop() {} }]
      }),
      async () => {
        requests += 1;
        return response({});
      }
    );
    await context.startCamera();
    elements.cameraPreview.readyState = 1;
    context.updateLaptopCaptureAnalyzeButton();

    await context.captureAndAnalyzeLaptopFrame();

    assert.equal(requests, 0);
    assert.equal(elements.analysisResult.dataset.state, "error");
    assert.match(elements.analysisResult.textContent, /No laptop webcam frame is available/);
  });
});

test("laptop camera capture is submitted to the existing image analysis flow", async () => {
  const { context, elements, stream, getAppendedImage } = createCameraHarness(async () => stream);

  await context.startCamera();
  context.captureCameraPhoto();

  assert.equal(elements.capturedPreview.src, "blob:captured-frame");
  assert.equal(elements.cameraPreview.srcObject, null);
  assert.equal(stream.stopped, true);
  assert.equal(elements.analysisImage.required, false);

  await context.analyzeImage({ preventDefault() {} });

  assert.equal(getAppendedImage().name, "roadpulse-capture.png");
  assert.equal(
    elements.analysisResult.dataset.state,
    "no_accident_detected",
    elements.analysisResult.innerHTML || elements.analysisResult.textContent
  );
});
