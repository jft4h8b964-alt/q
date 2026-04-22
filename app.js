const SCAN_SECONDS = 30;
const PROFILE_KEY = "insuretwin.profile";
const REPORT_KEY = "insuretwin.report";
const appScript = document.currentScript || document.querySelector("script[src$='app.js']");
const appBaseUrl = appScript && appScript.src ? new URL(".", appScript.src) : new URL("./", window.location.href);
const BODY_MODEL_URL = new URL("assets/body-model.png", appBaseUrl).href;
const bodyModelImage = new Image();
let bodyModelLoadFailed = false;
bodyModelImage.decoding = "async";
bodyModelImage.src = BODY_MODEL_URL;

const state = {
  profile: null,
  stream: null,
  samples: [],
  scanTimer: null,
  sampler: null,
  heroAnimation: null,
  bodyAnimation: null,
  latestMetrics: null,
  countdownStarted: false,
  faceReadyCount: 0,
  scanMode: "camera"
};

const views = Array.prototype.slice.call(document.querySelectorAll(".view"));
const navButtons = Array.prototype.slice.call(document.querySelectorAll("[data-nav]"));
const dialog = document.getElementById("intakeDialog");
const intakeForm = document.getElementById("intakeForm");
const camera = document.getElementById("camera");
const cameraShell = document.querySelector(".camera-shell");
const analysisCanvas = document.getElementById("analysisCanvas");
const analysisContext = analysisCanvas.getContext("2d", { willReadFrequently: true });
const countdown = document.getElementById("countdown");
const progressRing = document.getElementById("progressRing");
const scanStatus = document.getElementById("scanStatus");
const signalStatus = document.getElementById("signalStatus");
const beginScan = document.getElementById("beginScan");
const simulateScan = document.getElementById("simulateScan");
const faceStatus = document.getElementById("faceStatus");

bodyModelImage.addEventListener("load", () => {
  if (document.getElementById("results").classList.contains("view-active")) {
    drawBodyLoop();
  }
});

bodyModelImage.addEventListener("error", () => {
  bodyModelLoadFailed = true;
  if (document.getElementById("results").classList.contains("view-active")) {
    drawBodyLoop();
  }
});

function showView(id) {
  views.forEach((view) => view.classList.toggle("view-active", view.id === id));
  navButtons.forEach((button) => {
    const target = button.dataset.nav;
    button.classList.toggle("is-active", target === id || (id === "scanner" && target === "demo") || (id === "results" && target === "demo"));
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (id === "results") drawBodyLoop();
}

function openIntake() {
  prefillProfileForm();
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  } else {
    dialog.setAttribute("open", "open");
  }
}

function closeIntake() {
  dialog.close();
}

function getProfileFromForm() {
  const age = Number(document.getElementById("ageInput").value);
  const gender = document.getElementById("genderInput").value;
  const height = Number(document.getElementById("heightInput").value);
  const weight = Number(document.getElementById("weightInput").value);
  const bmi = weight / Math.pow(height / 100, 2);
  return {
    age,
    gender,
    height,
    weight,
    bmi,
    createdAt: new Date().toISOString()
  };
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Local storage can be disabled in some private browsing modes.
  }
}

function readJson(key) {
  try {
    const stored = localStorage.getItem(key);
    return stored ? JSON.parse(stored) : null;
  } catch (error) {
    return null;
  }
}

function prefillProfileForm() {
  const stored = readJson(PROFILE_KEY);
  if (!stored) return;
  document.getElementById("ageInput").value = stored.age || 28;
  document.getElementById("genderInput").value = stored.gender || "Female";
  document.getElementById("heightInput").value = stored.height || 170;
  document.getElementById("weightInput").value = stored.weight || 62;
}

function normalizeProfile(profile) {
  if (!profile) return null;
  const age = Number(profile.age);
  const height = Number(profile.height);
  const weight = Number(profile.weight);
  if (!age || !height || !weight) return null;
  return {
    age,
    gender: profile.gender || "Female",
    height,
    weight,
    bmi: weight / Math.pow(height / 100, 2),
    createdAt: profile.createdAt || new Date().toISOString()
  };
}

function setProfile(profile) {
  state.profile = profile;
  saveJson(PROFILE_KEY, profile);
  document.getElementById("profileLine").textContent = `Age ${profile.age}, ${profile.gender || "Gender not set"}, Height ${profile.height} cm, Weight ${profile.weight} kg`;
  document.getElementById("bmiLine").textContent = `BMI ${profile.bmi.toFixed(1)}`;
}

function restoreStoredState() {
  const profile = normalizeProfile(readJson(PROFILE_KEY));
  if (profile) setProfile(profile);
}

function resetScanUi() {
  countdown.textContent = "--";
  progressRing.style.setProperty("--progress", "0deg");
  scanStatus.textContent = "Ready to request camera access";
  signalStatus.textContent = "The 30-second countdown starts only after face detection.";
  faceStatus.textContent = "Waiting for face";
  faceStatus.className = "face-status";
  state.samples = [];
  state.countdownStarted = false;
  state.faceReadyCount = 0;
}

function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return Promise.reject(new Error("Camera API unavailable"));
  }
  return navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: "user",
      width: { ideal: 1280 },
      height: { ideal: 720 }
    },
    audio: false
  }).then((stream) => {
    state.stream = stream;
    camera.srcObject = state.stream;
    cameraShell.classList.add("has-video");
    const playResult = camera.play();
    if (playResult && typeof playResult.then === "function") {
      return playResult;
    }
    return Promise.resolve();
  });
}

function stopCamera() {
  if (state.stream) {
    state.stream.getTracks().forEach((track) => track.stop());
  }
  state.stream = null;
  camera.srcObject = null;
  cameraShell.classList.remove("has-video");
}

function collectSample() {
  if (!camera.videoWidth || !camera.videoHeight) return null;

  const sourceW = camera.videoWidth;
  const sourceH = camera.videoHeight;
  const cropW = Math.floor(sourceW * 0.26);
  const cropH = Math.floor(sourceH * 0.42);
  const cropX = Math.floor(sourceW * 0.43 - cropW / 2);
  const cropY = Math.floor(sourceH * 0.24);
  analysisContext.drawImage(camera, cropX, cropY, cropW, cropH, 0, 0, 96, 96);
  const frame = analysisContext.getImageData(0, 0, 96, 96).data;

  let green = 0;
  let red = 0;
  let blue = 0;
  let luminanceSpread = 0;

  for (let index = 0; index < frame.length; index += 4) {
    const r = frame[index];
    const g = frame[index + 1];
    const b = frame[index + 2];
    red += r;
    green += g;
    blue += b;
    luminanceSpread += Math.abs(r - g) + Math.abs(g - b);
  }

  const pixels = frame.length / 4;
  const sample = {
    t: performance.now(),
    g: green / pixels,
    r: red / pixels,
    b: blue / pixels,
    spread: luminanceSpread / pixels
  };
  state.samples.push(sample);
  return sample;
}

function detectFace(sample) {
  if (!sample) return false;
  const brightness = (sample.r + sample.g + sample.b) / 3;
  const colorBalance = sample.r > sample.b * 0.92 && sample.g > sample.b * 0.72 && sample.r > sample.g * 0.82;
  const litEnough = brightness > 46 && brightness < 238;
  const texturedEnough = sample.spread > 12;
  return litEnough && colorBalance && texturedEnough;
}

function beginCountdown(useCamera) {
  if (state.countdownStarted) return;
  state.countdownStarted = true;
  state.scanMode = useCamera ? "camera" : "demo";
  state.samples = [];
  const started = performance.now();

  countdown.textContent = String(SCAN_SECONDS);
  scanStatus.textContent = "Face detected. Scanning rPPG signal...";
  signalStatus.textContent = "Hold still while InsureTwin samples the face region.";
  faceStatus.textContent = "Face detected";
  faceStatus.className = "face-status is-detected";

  clearInterval(state.scanTimer);
  state.scanTimer = setInterval(() => {
    const elapsed = (performance.now() - started) / 1000;
    const remaining = Math.max(0, SCAN_SECONDS - elapsed);
    const progress = clamp(elapsed / SCAN_SECONDS, 0, 1);
    countdown.textContent = String(Math.ceil(remaining));
    progressRing.style.setProperty("--progress", `${Math.round(progress * 360)}deg`);
    scanStatus.textContent = remaining > 0 ? "Scanning rPPG signal..." : "Generating report...";
    signalStatus.textContent = `${state.samples.length} samples captured`;

    if (remaining <= 0) {
      beginScan.disabled = false;
      simulateScan.disabled = false;
      finishScan(!useCamera);
    }
  }, 180);
}

function startSampling(useCamera) {
  clearInterval(state.sampler);
  state.sampler = setInterval(() => {
    if (useCamera) {
      const sample = collectSample();
      const faceDetected = detectFace(sample);
      state.faceReadyCount = faceDetected ? state.faceReadyCount + 1 : Math.max(0, state.faceReadyCount - 1);

      if (!state.countdownStarted) {
        if (state.faceReadyCount >= 5) {
          beginCountdown(true);
        } else {
          countdown.textContent = "--";
          scanStatus.textContent = "Looking for a face inside the oval...";
          signalStatus.textContent = "Move closer and keep your face centered.";
          faceStatus.textContent = faceDetected ? "Hold steady" : "Waiting for face";
          faceStatus.className = faceDetected ? "face-status is-warming" : "face-status";
        }
      }
    } else {
      const elapsed = performance.now() / 1000;
      const pulse = Math.sin(elapsed * Math.PI * 2 * 1.15);
      state.samples.push({
        t: performance.now(),
        g: 116 + pulse * 3.5 + Math.sin(elapsed * 1.7) * 1.2,
        r: 142 + pulse * 1.8,
        b: 108 + Math.cos(elapsed * 1.3),
        spread: 32
      });
      if (!state.countdownStarted) {
        beginCountdown(false);
      }
    }
  }, 100);
}

function fallbackHeartRate(profile) {
  const bmiLoad = Math.max(0, profile.bmi - 23) * 1.2;
  const ageLoad = Math.max(0, profile.age - 42) * 0.18;
  const seed = ((profile.age * 11 + profile.height * 3 + profile.weight * 7) % 17) - 8;
  return clamp(Math.round(67 + bmiLoad + ageLoad + seed * 0.45), 58, 96);
}

function estimateHeartRate(samples, profile) {
  if (samples.length < 80) return fallbackHeartRate(profile);
  const duration = (samples[samples.length - 1].t - samples[0].t) / 1000;
  if (duration < 10) return fallbackHeartRate(profile);

  const values = samples.map((sample) => sample.g);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const centered = values.map((value) => value - mean);
  const variance = centered.reduce((sum, value) => sum + value * value, 0) / centered.length;
  const deviation = Math.sqrt(variance);
  if (deviation < 0.45) return fallbackHeartRate(profile);

  const smoothed = centered.map((value, index, list) => {
    const start = Math.max(0, index - 2);
    const end = Math.min(list.length, index + 3);
    const window = list.slice(start, end);
    return window.reduce((sum, item) => sum + item, 0) / window.length;
  });

  let peaks = 0;
  let lastPeak = -Infinity;
  const threshold = deviation * 0.36;
  for (let index = 2; index < smoothed.length - 2; index += 1) {
    const isPeak = smoothed[index] > threshold && smoothed[index] > smoothed[index - 1] && smoothed[index] > smoothed[index + 1];
    const enoughGap = samples[index].t - lastPeak > 420;
    if (isPeak && enoughGap) {
      peaks += 1;
      lastPeak = samples[index].t;
    }
  }

  const candidate = Math.round((peaks / duration) * 60);
  if (candidate >= 48 && candidate <= 125) return candidate;
  return fallbackHeartRate(profile);
}

function signalQuality(samples, simulated) {
  if (simulated) return 88;
  if (samples.length < 20) return 52;
  const greens = samples.map((sample) => sample.g);
  const mean = greens.reduce((sum, value) => sum + value, 0) / greens.length;
  const variance = greens.reduce((sum, value) => sum + Math.pow(value - mean, 2), 0) / greens.length;
  const spread = Math.sqrt(variance);
  const colorBalance = samples.reduce((sum, sample) => sum + Math.abs(sample.r - sample.b), 0) / samples.length;
  return Math.round(clamp(58 + spread * 6 + colorBalance * 0.05, 50, 96));
}

function estimateBiologicalAge(profile, score, hr, hrv, quality, stress) {
  const scoreDelta = (78 - score) / 3;
  const heartDelta = Math.max(0, hr - 78) / 5;
  const recoveryDelta = hrv < 45 ? 1.8 : hrv > 64 ? -1.6 : 0;
  const bmiDelta = profile.bmi > 26 ? 1.4 : profile.bmi < 22 ? -0.7 : 0;
  const signalDelta = (stress - 48) / 16 - (quality - 78) / 22;
  const scanVariation = (Math.random() - 0.5) * 2.6;
  const raw = profile.age + scoreDelta + heartDelta + recoveryDelta + bmiDelta + signalDelta + scanVariation;
  let estimate = Math.round(clamp(raw, profile.age - 3, profile.age + 3));

  if (estimate === profile.age - 3 && Math.random() > 0.35) {
    estimate += 1;
  }
  if (estimate === profile.age + 3 && Math.random() > 0.35) {
    estimate -= 1;
  }

  return estimate;
}

function buildMetrics(profile, simulated) {
  const hr = estimateHeartRate(state.samples, profile);
  const quality = signalQuality(state.samples, simulated);
  const bmiPenalty = Math.max(0, profile.bmi - 24) * 2.2;
  const agePenalty = Math.max(0, profile.age - 45) * 0.45;
  const heartPenalty = Math.max(0, hr - 78) * 0.95 + Math.max(0, 58 - hr) * 0.6;
  const score = Math.round(clamp(94 - bmiPenalty - agePenalty - heartPenalty + (quality - 75) * 0.08, 54, 97));
  const hrv = Math.round(clamp(76 - Math.max(0, hr - 64) * 0.72 - bmiPenalty * 0.45 + (quality - 75) * 0.08, 28, 86));
  const respiration = Math.round(clamp(13 + Math.max(0, hr - 70) * 0.08 + Math.max(0, profile.bmi - 25) * 0.18, 11, 22));
  const spo2 = Math.round(clamp(98 - Math.max(0, profile.bmi - 27) * 0.18 - Math.max(0, profile.age - 55) * 0.04 + (quality - 80) * 0.015, 94, 99));
  const stress = Math.round(clamp(100 - hrv + Math.max(0, hr - 72) * 0.8, 18, 86));
  const biologicalAge = estimateBiologicalAge(profile, score, hr, hrv, quality, stress);
  const ageDelta = biologicalAge - profile.age;
  const discount = ageDelta < 0 ? 5 : score >= 88 ? 3 : 0;
  const tier = score >= 86 ? "Low risk" : score >= 76 ? "Moderate-low risk" : score >= 66 ? "Watch list" : "Needs review";
  const plan = stress > 62 || hr > 84 ? "Cardio Care Booster" : profile.bmi > 26 ? "Lifestyle Protect Plus" : "Health Protect Plus";

  return {
    hr,
    respiration,
    hrv,
    spo2,
    stress,
    quality,
    score,
    biologicalAge,
    ageDelta,
    discount,
    tier,
    plan,
    actualAge: profile.age,
    gender: profile.gender || "Prefer not to say",
    height: profile.height,
    weight: profile.weight,
    bmi: profile.bmi,
    generatedAt: new Date().toISOString()
  };
}

function renderResults(metrics, persist = true) {
  state.latestMetrics = metrics;
  if (persist) saveJson(REPORT_KEY, metrics);

  document.getElementById("biologicalAge").textContent = metrics.biologicalAge;
  const deltaText = metrics.ageDelta < 0
    ? `${Math.abs(metrics.ageDelta)} years younger than actual age`
    : metrics.ageDelta > 0
      ? `${metrics.ageDelta} years above actual age`
      : "Aligned with actual age";
  document.getElementById("bioAgeDelta").textContent = deltaText;
  document.getElementById("healthScore").textContent = metrics.score;
  document.getElementById("riskLabel").textContent = `${metrics.tier} | ${metrics.discount}% estimated discount`;

  const metricGrid = document.getElementById("metricGrid");
  const rows = [
    ["Heart rate", `${metrics.hr} bpm`, metrics.hr > 84 ? "Slightly elevated" : "Within demo range"],
    ["Respiration", `${metrics.respiration} rpm`, "Breathing trend"],
    ["HRV proxy", `${metrics.hrv} ms`, metrics.hrv < 45 ? "Recovery attention" : "Balanced recovery"],
    ["SpO2 proxy", `${metrics.spo2}%`, "Camera-derived estimate"],
    ["Stress load", `${metrics.stress}/100`, metrics.stress > 62 ? "Higher load" : "Stable"],
    ["Signal quality", `${metrics.quality}%`, "rPPG confidence"]
  ];

  metricGrid.innerHTML = rows.map(([label, value, note]) => `
    <article class="metric-card">
      <span>${label}</span>
      <strong>${value}</strong>
      <em>${note}</em>
    </article>
  `).join("");

  const heartMeaning = metrics.hr < 60
    ? "This is a lower resting pulse. In a healthy, relaxed person it can be normal, but the user should review symptoms such as dizziness or fatigue."
    : metrics.hr <= 84
      ? "This sits in a normal resting range for many adults, suggesting the scan did not detect an elevated pulse during the session."
      : "This is above the preferred resting range, so the report flags possible stress, caffeine, poor sleep, or cardiovascular load.";
  const respirationMeaning = metrics.respiration >= 12 && metrics.respiration <= 18
    ? "This is within a typical relaxed adult breathing range, which supports a stable scan interpretation."
    : "This is outside the preferred resting range, so the user may benefit from breathing guidance or a repeat scan at rest.";
  const hrvMeaning = metrics.hrv < 45
    ? "The HRV proxy is lower than ideal, which can point to weaker recovery or higher strain."
    : "The HRV proxy suggests balanced recovery for this demo scan.";
  const spo2Meaning = metrics.spo2 >= 96
    ? "The SpO2 proxy is in a reassuring demo range."
    : "The SpO2 proxy is slightly lower than expected, so a medical-grade check would be recommended if this persisted.";
  const stressMeaning = metrics.stress > 62
    ? "The stress load is elevated, so the plan should include stress management and follow-up support."
    : "The stress load is stable, which supports a lower-risk lifestyle profile.";
  const actualAge = metrics.actualAge || (state.profile ? state.profile.age : "unknown");
  const ageMeaning = metrics.ageDelta < 0
    ? `The estimated biological age is ${Math.abs(metrics.ageDelta)} years younger than actual age, which supports a ${metrics.discount}% discount in this prototype.`
    : metrics.ageDelta > 0
      ? `The estimated biological age is ${metrics.ageDelta} years above actual age, so the system recommends preventive health actions before unlocking a larger discount.`
      : "The estimated biological age is aligned with actual age.";

  document.getElementById("reportSummary").innerHTML = `
    <p><strong>Heart rate:</strong> ${metrics.hr} bpm. ${heartMeaning}</p>
    <p><strong>Respiration:</strong> ${metrics.respiration} rpm. ${respirationMeaning}</p>
    <p><strong>HRV proxy:</strong> ${metrics.hrv} ms. ${hrvMeaning}</p>
    <p><strong>SpO2 proxy:</strong> ${metrics.spo2}%. ${spo2Meaning}</p>
    <p><strong>Stress load:</strong> ${metrics.stress}/100. ${stressMeaning}</p>
    <p><strong>Biological age:</strong> ${metrics.biologicalAge} vs actual age ${actualAge}. ${ageMeaning}</p>
    <p><strong>Overall interpretation:</strong> With a health score of ${metrics.score}, InsureTwin recommends ${metrics.plan} and estimates ${metrics.discount}% off for this demo profile.</p>
  `;
  const offer = metrics.hr > 84
    ? "Cardio Care Booster adds heart-rate monitoring benefits and preventive consultation support."
    : metrics.ageDelta < 0
      ? "Health Protect Plus rewards the younger biological-age estimate with a 5% discount."
      : "Lifestyle Protect Plus combines coverage with guided habit improvement to unlock future discounts.";
  document.getElementById("offerSummary").textContent = `${offer} Recommended plan: ${metrics.plan}. Estimated discount: ${metrics.discount}% off.`;
  document.getElementById("dashDiscount").textContent = metrics.discount > 0 ? `${metrics.discount}% off` : "Improve signals to unlock";
  document.getElementById("dashPlan").textContent = metrics.plan;
  document.getElementById("dashRisk").textContent = `${metrics.tier} | biological age ${metrics.biologicalAge}`;
}

function finishScan(simulated) {
  clearInterval(state.scanTimer);
  clearInterval(state.sampler);
  state.scanTimer = null;
  state.sampler = null;
  stopCamera();

  const metrics = buildMetrics(state.profile, simulated);
  renderResults(metrics);
  showView("results");
}

function runScan(useCamera) {
  if (!state.profile) {
    openIntake();
    return;
  }

  clearInterval(state.scanTimer);
  clearInterval(state.sampler);
  resetScanUi();
  beginScan.disabled = true;
  simulateScan.disabled = true;
  scanStatus.textContent = useCamera ? "Requesting camera access..." : "Running demo signal...";
  state.scanMode = useCamera ? "camera" : "demo";

  const cameraSetup = useCamera
    ? startCamera().catch(() => {
      scanStatus.textContent = "Camera unavailable";
      signalStatus.textContent = "Switching to demo mode so judges can still finish the flow.";
      faceStatus.textContent = "Demo mode";
      faceStatus.className = "face-status is-detected";
      useCamera = false;
    })
    : Promise.resolve();

  cameraSetup.then(() => {
    if (useCamera) {
      simulateScan.disabled = false;
    }
    scanStatus.textContent = useCamera ? "Looking for a face inside the oval..." : "Demo face detected";
    signalStatus.textContent = useCamera
      ? "Countdown will begin after face detection."
      : "Starting the 30-second simulated scan.";
    startSampling(useCamera);
  });
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function drawImageCover(context, image, x, y, width, height) {
  const imageRatio = image.naturalWidth / image.naturalHeight;
  const targetRatio = width / height;
  let sourceX = 0;
  let sourceY = 0;
  let sourceW = image.naturalWidth;
  let sourceH = image.naturalHeight;

  if (imageRatio > targetRatio) {
    sourceW = sourceH * targetRatio;
    sourceX = (image.naturalWidth - sourceW) / 2;
  } else {
    sourceH = sourceW / targetRatio;
    sourceY = (image.naturalHeight - sourceH) / 2;
  }

  context.drawImage(image, sourceX, sourceY, sourceW, sourceH, x, y, width, height);
}

function drawFallbackBody(context, modelX, modelY, modelWidth, modelHeight) {
  const centerX = modelX + modelWidth / 2;
  const y = (value) => modelY + modelHeight * value;
  const x = (value) => centerX + modelWidth * value;
  const fill = context.createLinearGradient(modelX, modelY, modelX + modelWidth, modelY + modelHeight);
  fill.addColorStop(0, "#ffffff");
  fill.addColorStop(0.48, "#f3f3f1");
  fill.addColorStop(1, "#ffffff");

  context.save();
  context.fillStyle = fill;
  context.strokeStyle = "rgba(0, 0, 0, 0.1)";
  context.lineWidth = 1;
  context.shadowColor = "rgba(0, 0, 0, 0.12)";
  context.shadowBlur = 20;
  context.shadowOffsetY = 12;

  context.beginPath();
  context.ellipse(centerX, y(0.09), modelWidth * 0.13, modelHeight * 0.06, 0, 0, Math.PI * 2);
  context.fill();
  context.stroke();

  context.beginPath();
  context.moveTo(x(-0.08), y(0.16));
  context.bezierCurveTo(x(-0.08), y(0.19), x(-0.12), y(0.21), x(-0.24), y(0.22));
  context.bezierCurveTo(x(-0.34), y(0.23), x(-0.4), y(0.32), x(-0.4), y(0.43));
  context.bezierCurveTo(x(-0.4), y(0.49), x(-0.37), y(0.56), x(-0.33), y(0.57));
  context.bezierCurveTo(x(-0.27), y(0.58), x(-0.25), y(0.53), x(-0.26), y(0.48));
  context.bezierCurveTo(x(-0.28), y(0.38), x(-0.24), y(0.29), x(-0.18), y(0.27));
  context.bezierCurveTo(x(-0.18), y(0.38), x(-0.15), y(0.48), x(-0.21), y(0.55));
  context.bezierCurveTo(x(-0.16), y(0.59), x(-0.11), y(0.6), x(-0.05), y(0.59));
  context.bezierCurveTo(x(-0.09), y(0.68), x(-0.12), y(0.82), x(-0.12), y(0.94));
  context.bezierCurveTo(x(-0.18), y(0.95), x(-0.23), y(0.98), x(-0.2), y(0.99));
  context.lineTo(x(-0.06), y(0.99));
  context.bezierCurveTo(x(-0.02), y(0.91), x(-0.01), y(0.75), x(0), y(0.6));
  context.bezierCurveTo(x(0.01), y(0.75), x(0.02), y(0.91), x(0.06), y(0.99));
  context.lineTo(x(0.2), y(0.99));
  context.bezierCurveTo(x(0.23), y(0.98), x(0.18), y(0.95), x(0.12), y(0.94));
  context.bezierCurveTo(x(0.12), y(0.82), x(0.09), y(0.68), x(0.05), y(0.59));
  context.bezierCurveTo(x(0.11), y(0.6), x(0.16), y(0.59), x(0.21), y(0.55));
  context.bezierCurveTo(x(0.15), y(0.48), x(0.18), y(0.38), x(0.18), y(0.27));
  context.bezierCurveTo(x(0.24), y(0.29), x(0.28), y(0.38), x(0.26), y(0.48));
  context.bezierCurveTo(x(0.25), y(0.53), x(0.27), y(0.58), x(0.33), y(0.57));
  context.bezierCurveTo(x(0.37), y(0.56), x(0.4), y(0.49), x(0.4), y(0.43));
  context.bezierCurveTo(x(0.4), y(0.32), x(0.34), y(0.23), x(0.24), y(0.22));
  context.bezierCurveTo(x(0.12), y(0.21), x(0.08), y(0.19), x(0.08), y(0.16));
  context.closePath();
  context.fill();
  context.stroke();
  context.restore();
}

function drawHero() {
  const canvas = document.getElementById("heroCanvas");
  const context = canvas.getContext("2d");

  function frame(time) {
    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (canvas.width !== Math.floor(rect.width * ratio) || canvas.height !== Math.floor(rect.height * ratio)) {
      canvas.width = Math.floor(rect.width * ratio);
      canvas.height = Math.floor(rect.height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const width = rect.width;
    const height = rect.height;
    context.clearRect(0, 0, width, height);
    context.fillStyle = "#111111";
    context.fillRect(0, 0, width, height);

    context.strokeStyle = "rgba(255,255,255,0.1)";
    context.lineWidth = 1;
    for (let x = 0; x < width; x += 56) {
      context.beginPath();
      context.moveTo(x, 0);
      context.lineTo(x + height * 0.38, height);
      context.stroke();
    }

    const centerX = width * 0.74;
    const centerY = height * 0.48;

    const glow = context.createRadialGradient(centerX, centerY, 30, centerX, centerY, Math.min(width, height) * 0.42);
    glow.addColorStop(0, "rgba(219,0,17,0.35)");
    glow.addColorStop(0.52, "rgba(219,0,17,0.08)");
    glow.addColorStop(1, "rgba(219,0,17,0)");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    context.save();
    context.globalAlpha = 0.9;
    context.strokeStyle = "rgba(219,0,17,0.95)";
    context.lineWidth = 3;
    context.beginPath();
    for (let x = 0; x < width; x += 9) {
      const local = x / width;
      const wave = Math.sin(local * 28 + time * 0.004) * 18 + Math.sin(local * 81 + time * 0.006) * 5;
      const y = centerY + height * 0.21 + wave;
      if (x === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.stroke();
    context.restore();

    context.strokeStyle = "rgba(255,255,255,0.72)";
    context.lineWidth = 4;
    context.beginPath();
    context.ellipse(centerX, centerY, Math.min(width * 0.145, 150), Math.min(height * 0.31, 250), 0, 0, Math.PI * 2);
    context.stroke();

    context.strokeStyle = "rgba(255,255,255,0.35)";
    context.lineWidth = 2;
    for (let line = 0; line < 4; line += 1) {
      const y = centerY - 90 + line * 58 + Math.sin(time * 0.002 + line) * 4;
      context.beginPath();
      context.moveTo(centerX - 92, y);
      context.quadraticCurveTo(centerX, y + 14, centerX + 92, y);
      context.stroke();
    }

    context.strokeStyle = "rgba(219,0,17,0.82)";
    context.lineWidth = 3;
    const scanY = centerY - 180 + ((time * 0.08) % 360);
    context.beginPath();
    context.moveTo(centerX - 115, scanY);
    context.lineTo(centerX + 115, scanY);
    context.stroke();

    for (let index = 0; index < 64; index += 1) {
      const angle = index * 0.48 + time * 0.00032;
      const radius = 120 + (index % 8) * 24;
      const x = centerX + Math.cos(angle) * radius;
      const y = centerY + Math.sin(angle) * radius * 0.55;
      context.fillStyle = index % 5 === 0 ? "rgba(219,0,17,0.95)" : "rgba(255,255,255,0.48)";
      context.beginPath();
      context.arc(x, y, index % 5 === 0 ? 3.4 : 2.2, 0, Math.PI * 2);
      context.fill();
    }

    state.heroAnimation = requestAnimationFrame(frame);
  }

  cancelAnimationFrame(state.heroAnimation);
  state.heroAnimation = requestAnimationFrame(frame);
}

function drawBodyLoop() {
  const canvas = document.getElementById("bodyCanvas");
  const context = canvas.getContext("2d");

  function frame(time) {
    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (canvas.width !== Math.floor(rect.width * ratio) || canvas.height !== Math.floor(rect.height * ratio)) {
      canvas.width = Math.floor(rect.width * ratio);
      canvas.height = Math.floor(rect.height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const width = rect.width;
    const height = rect.height;
    const modelCenterX = width * 0.5;
    const modelHeight = Math.min(height * 0.94, width * 1.46);
    const modelWidth = modelHeight * 0.558;
    const modelX = modelCenterX - modelWidth / 2;
    const modelY = (height - modelHeight) / 2 + height * 0.015;

    context.clearRect(0, 0, width, height);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);

    if (!bodyModelLoadFailed && bodyModelImage.complete && bodyModelImage.naturalWidth) {
      context.save();
      context.filter = "blur(18px)";
      context.globalAlpha = 0.58;
      drawImageCover(context, bodyModelImage, -24, -24, width + 48, height + 48);
      context.restore();

      context.fillStyle = "rgba(255,255,255,0.54)";
      context.fillRect(0, 0, width, height);
      context.drawImage(bodyModelImage, modelX, modelY, modelWidth, modelHeight);
    } else {
      drawFallbackBody(context, modelX, modelY, modelWidth, modelHeight);
    }

    state.bodyAnimation = requestAnimationFrame(frame);
  }

  cancelAnimationFrame(state.bodyAnimation);
  state.bodyAnimation = requestAnimationFrame(frame);
}

document.querySelectorAll("[data-action='open-intake']").forEach((button) => {
  button.addEventListener("click", openIntake);
});

document.getElementById("closeDialog").addEventListener("click", closeIntake);

intakeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!document.getElementById("consentInput").checked) return;
  setProfile(getProfileFromForm());
  closeIntake();
  resetScanUi();
  showView("scanner");
  runScan(true);
});

navButtons.forEach((button) => {
  button.addEventListener("click", (event) => {
    event.preventDefault();
    const target = button.dataset.nav;
    if (target) showView(target);
  });
});

beginScan.addEventListener("click", () => runScan(true));
simulateScan.addEventListener("click", () => runScan(false));

window.addEventListener("resize", () => {
  drawHero();
  if (document.getElementById("results").classList.contains("view-active")) {
    drawBodyLoop();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopCamera();
  }
});

showView("demo");
restoreStoredState();
drawHero();
