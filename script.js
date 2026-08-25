const BACKEND_URL = "https://meeting-notes-server.onrender.com"; // TODO: update once deployed to Render

const ACCESS_PIN_STORAGE = "meeting-notes-access-pin";
const HISTORY_STORAGE = "meeting-notes-history-v1";
const AUTOSAVE_INTERVAL_MS = 5000;
const LEVEL_BAR_COUNT = 10;

const STATUS_LABELS = {
  recording: "recording",
  review: "draft",
  organizing: "organizing",
  organized: "done",
  error: "error",
};

const els = {
  toggleSettings: document.getElementById("toggle-settings"),
  settingsPanel: document.getElementById("settings-panel"),
  accessPinInput: document.getElementById("access-pin-input"),
  savePinBtn: document.getElementById("save-pin"),
  pinStatus: document.getElementById("pin-status"),
  crossDeviceRow: document.getElementById("cross-device-row"),
  copyCrossDeviceLinkBtn: document.getElementById("copy-cross-device-link"),
  unsupportedBanner: document.getElementById("unsupported-banner"),

  toggleActionItems: document.getElementById("toggle-action-items"),
  actionItemsPanel: document.getElementById("action-items-panel"),
  actionItemsList: document.getElementById("action-items-list"),
  actionItemsEmpty: document.getElementById("action-items-empty"),

  recordingBar: document.getElementById("recording-bar"),
  recordingBarMain: document.getElementById("recording-bar-main"),
  recordingBarDot: document.getElementById("recording-bar-dot"),
  recordingBarTitle: document.getElementById("recording-bar-title"),
  recordingBarElapsed: document.getElementById("recording-bar-elapsed"),
  recordingBarPause: document.getElementById("recording-bar-pause"),
  recordingBarStop: document.getElementById("recording-bar-stop"),
  levelMeter: document.getElementById("level-meter"),

  recorderIdle: document.getElementById("recorder-idle"),
  recorderActive: document.getElementById("recorder-active"),
  recorderReview: document.getElementById("recorder-review"),
  recorderGenerating: document.getElementById("recorder-generating"),
  recorderError: document.getElementById("recorder-error"),
  notesView: document.getElementById("notes-view"),

  meetingTitleInput: document.getElementById("meeting-title"),
  startBtn: document.getElementById("start-btn"),
  liveTranscript: document.getElementById("live-transcript"),

  reviewTitleInput: document.getElementById("review-title-input"),
  reviewTranscript: document.getElementById("review-transcript"),
  reviewGenerateBtn: document.getElementById("review-generate-btn"),
  reviewDiscardBtn: document.getElementById("review-discard-btn"),

  errorText: document.getElementById("error-text"),
  errorSettingsBtn: document.getElementById("error-settings-btn"),
  errorRetryBtn: document.getElementById("error-retry-btn"),

  notesTitleInput: document.getElementById("notes-title"),
  notesBody: document.getElementById("notes-body"),
  rawTranscript: document.getElementById("raw-transcript"),
  copyNotesBtn: document.getElementById("copy-notes"),
  downloadNotesBtn: document.getElementById("download-notes"),
  newMeetingBtn: document.getElementById("new-meeting-btn"),
  regenerateInput: document.getElementById("regenerate-input"),
  regenerateBtn: document.getElementById("regenerate-btn"),

  historySearch: document.getElementById("history-search"),
  historyList: document.getElementById("history-list"),
  historyEmpty: document.getElementById("history-empty"),

  toast: document.getElementById("toast"),
};

const panelEls = {
  idle: els.recorderIdle,
  active: els.recorderActive,
  review: els.recorderReview,
  generating: els.recorderGenerating,
  error: els.recorderError,
  notes: els.notesView,
};

let meetings = loadHistory();
let activeMeeting = null;
let viewMeetingId = null;
let mainView = "idle";
let historyQuery = "";
let recognition = null;
let recordingPhase = "off"; // 'off' | 'recording' | 'paused'
let elapsedTimer = null;
let elapsedSeconds = 0;
let finalTranscriptBuffer = "";
let lastAutosaveAt = 0;

let audioStream = null;
let audioCtx = null;
let analyser = null;
let levelRafId = null;
let levelBars = [];

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveHistory() {
  localStorage.setItem(HISTORY_STORAGE, JSON.stringify(meetings));
}

function getAccessPin() {
  return localStorage.getItem(ACCESS_PIN_STORAGE) || "";
}

function defaultMeetingTitle() {
  return `Meeting — ${new Date().toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => els.toast.classList.remove("show"), 3000);
}

function escapeHtml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function inline(s) {
  return s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

function renderMarkdown(md) {
  const lines = escapeHtml(md).split("\n");
  let html = "";
  let inList = false;
  const closeList = () => {
    if (inList) {
      html += "</ul>";
      inList = false;
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^##\s+/.test(line)) {
      closeList();
      html += `<h3>${inline(line.replace(/^##\s+/, ""))}</h3>`;
    } else if (/^-\s+\[ \]\s+/.test(line)) {
      if (!inList) {
        html += '<ul class="checklist">';
        inList = true;
      }
      html += `<li><input type="checkbox" disabled> ${inline(line.replace(/^-\s+\[ \]\s+/, ""))}</li>`;
    } else if (/^-\s+\[x\]\s+/i.test(line)) {
      if (!inList) {
        html += '<ul class="checklist">';
        inList = true;
      }
      html += `<li><input type="checkbox" disabled checked> ${inline(line.replace(/^-\s+\[x\]\s+/i, ""))}</li>`;
    } else if (/^-\s+/.test(line)) {
      if (!inList) {
        html += "<ul>";
        inList = true;
      }
      html += `<li>${inline(line.replace(/^-\s+/, ""))}</li>`;
    } else if (line === "") {
      closeList();
    } else {
      closeList();
      html += `<p>${inline(line)}</p>`;
    }
  }
  closeList();
  return html;
}

function formatElapsed(totalSeconds) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// ---------- Main view switching ----------

function setMainView(name, meetingId = null) {
  mainView = name;
  if (meetingId !== null) viewMeetingId = meetingId;

  for (const el of Object.values(panelEls)) el.classList.add("hidden");
  panelEls[name].classList.remove("hidden");

  if (name === "idle") {
    viewMeetingId = null;
    els.meetingTitleInput.value = defaultMeetingTitle();
  } else if (name === "active") {
    updateLiveTranscript(finalTranscriptBuffer.trim(), "");
  } else if (name === "review") {
    const m = meetings.find((mm) => mm.id === viewMeetingId);
    if (m) {
      els.reviewTitleInput.value = m.title;
      els.reviewTranscript.value = m.transcript;
    }
  } else if (name === "error") {
    const m = meetings.find((mm) => mm.id === viewMeetingId);
    if (m) fillError(m);
  } else if (name === "notes") {
    const m = meetings.find((mm) => mm.id === viewMeetingId);
    if (m) fillNotes(m);
  }

  renderHistory();
}

function fillNotes(m) {
  els.notesTitleInput.value = m.title;
  els.notesTitleInput.onchange = () => {
    m.title = els.notesTitleInput.value.trim() || m.title;
    saveHistory();
    renderHistory();
  };
  els.notesBody.innerHTML = renderMarkdown(m.notesMarkdown || "");
  els.rawTranscript.textContent = m.transcript || "(empty transcript)";
  els.regenerateInput.value = "";
}

function fillError(m) {
  els.errorText.textContent = m.errorMessage || "Something went wrong while organizing your notes.";
  els.errorSettingsBtn.classList.toggle("hidden", m.errorType !== "no-pin" && m.errorType !== "auth");
}

function viewMeeting(id) {
  const m = meetings.find((mm) => mm.id === id);
  if (!m) return;
  if (m.status === "recording") {
    setMainView("active", id);
  } else if (m.status === "review") {
    setMainView("review", id);
  } else if (m.status === "organizing") {
    setMainView("generating", id);
  } else if (m.status === "error") {
    setMainView("error", id);
  } else {
    setMainView("notes", id);
  }
}

// ---------- History list ----------

function renderHistory() {
  const filtered = historyQuery
    ? meetings.filter(
        (m) =>
          m.title.toLowerCase().includes(historyQuery) ||
          (m.transcript || "").toLowerCase().includes(historyQuery)
      )
    : meetings;

  els.historyList.innerHTML = "";
  els.historyEmpty.classList.toggle("hidden", filtered.length > 0);
  if (meetings.length === 0) {
    els.historyEmpty.textContent = "Your meetings will show up here.";
  } else if (filtered.length === 0) {
    els.historyEmpty.textContent = "No meetings match your search.";
  }

  for (const m of filtered) {
    const li = document.createElement("li");
    li.className = "history-item" + (m.id === viewMeetingId ? " active" : "");

    const main = document.createElement("div");
    main.className = "history-item-main";
    const title = document.createElement("div");
    title.className = "history-item-title";
    title.textContent = m.title;
    const date = document.createElement("div");
    date.className = "history-item-date";
    date.textContent = new Date(m.createdAt).toLocaleString();
    main.append(title, date);

    const status = document.createElement("span");
    status.className = "history-item-status " + m.status;
    status.textContent = STATUS_LABELS[m.status] || m.status;

    const del = document.createElement("button");
    del.className = "history-delete";
    del.textContent = "✕";
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      if (activeMeeting && m.id === activeMeeting.id) {
        showToast("Stop recording before deleting this meeting.");
        return;
      }
      meetings = meetings.filter((mm) => mm.id !== m.id);
      saveHistory();
      if (viewMeetingId === m.id) setMainView("idle");
      renderHistory();
    });

    li.addEventListener("click", () => viewMeeting(m.id));
    li.append(main, status, del);
    els.historyList.appendChild(li);
  }
}

// ---------- Action items rollup ----------

function collectActionItems() {
  const items = [];
  for (const m of meetings) {
    if (m.status !== "organized" || !m.notesMarkdown) continue;
    const lines = m.notesMarkdown.split("\n");
    lines.forEach((line, idx) => {
      const match = line.match(/^-\s+\[( |x)\]\s+(.+)$/i);
      if (!match) return;
      const text = match[2].trim();
      if (/^none recorded\.?$/i.test(text)) return;
      items.push({
        meetingId: m.id,
        meetingTitle: m.title,
        lineIndex: idx,
        checked: match[1].toLowerCase() === "x",
        text,
      });
    });
  }
  return items;
}

function renderActionItems() {
  const items = collectActionItems();
  els.actionItemsList.innerHTML = "";
  els.actionItemsEmpty.classList.toggle("hidden", items.length > 0);

  for (const item of items) {
    const li = document.createElement("li");
    li.className = "action-item" + (item.checked ? " checked" : "");

    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = item.checked;
    check.addEventListener("change", () => toggleActionItem(item, check.checked));

    const text = document.createElement("span");
    text.className = "action-item-text";
    text.textContent = item.text;

    const tag = document.createElement("span");
    tag.className = "action-item-tag";
    tag.textContent = item.meetingTitle;

    li.append(check, text, tag);
    els.actionItemsList.appendChild(li);
  }
}

function toggleActionItem(item, checked) {
  const m = meetings.find((mm) => mm.id === item.meetingId);
  if (!m) return;
  const lines = m.notesMarkdown.split("\n");
  lines[item.lineIndex] = lines[item.lineIndex].replace(/\[( |x)\]/i, checked ? "[x]" : "[ ]");
  m.notesMarkdown = lines.join("\n");
  saveHistory();
  renderActionItems();
  if (viewMeetingId === m.id && mainView === "notes") {
    els.notesBody.innerHTML = renderMarkdown(m.notesMarkdown);
  }
}

// ---------- Live transcript ----------

function updateLiveTranscript(finalText, interimText) {
  els.liveTranscript.innerHTML =
    (finalText ? `<span>${escapeHtml(finalText)}</span>` : '<span class="placeholder">Listening…</span>') +
    (interimText ? ` <span class="interim">${escapeHtml(interimText)}</span>` : "");
  els.liveTranscript.scrollTop = els.liveTranscript.scrollHeight;
}

// ---------- Recording bar ----------

function updateRecordingBar() {
  const show = recordingPhase !== "off" && activeMeeting;
  els.recordingBar.classList.toggle("hidden", !show);
  if (!show) return;
  els.recordingBarTitle.textContent = activeMeeting.title;
  els.recordingBarElapsed.textContent = formatElapsed(elapsedSeconds);
  els.recordingBarDot.classList.toggle("paused", recordingPhase === "paused");
  els.recordingBarPause.textContent = recordingPhase === "paused" ? "▶ Resume" : "⏸ Pause";
}

// ---------- Audio level meter ----------

function initLevelBars() {
  els.levelMeter.innerHTML = "";
  levelBars = [];
  for (let i = 0; i < LEVEL_BAR_COUNT; i++) {
    const b = document.createElement("span");
    b.className = "level-bar";
    els.levelMeter.appendChild(b);
    levelBars.push(b);
  }
}

function renderLevelMeter(rms) {
  const activeCount = Math.max(0, Math.min(LEVEL_BAR_COUNT, Math.round(rms * 40)));
  levelBars.forEach((b, i) => b.classList.toggle("active", i < activeCount));
}

function tickLevelMeter() {
  if (!analyser) return;
  const data = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteTimeDomainData(data);
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] - 128) / 128;
    sum += v * v;
  }
  renderLevelMeter(Math.sqrt(sum / data.length));
  levelRafId = requestAnimationFrame(tickLevelMeter);
}

async function startLevelMeter() {
  try {
    audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(audioStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    tickLevelMeter();
  } catch {
    // Level meter is cosmetic only — recognition has its own mic handling.
  }
}

function stopLevelMeterLoop() {
  if (levelRafId) cancelAnimationFrame(levelRafId);
  levelRafId = null;
  renderLevelMeter(0);
}

function teardownLevelMeter() {
  stopLevelMeterLoop();
  if (audioCtx) {
    audioCtx.close();
    audioCtx = null;
  }
  if (audioStream) {
    audioStream.getTracks().forEach((t) => t.stop());
    audioStream = null;
  }
  analyser = null;
}

// ---------- Speech recognition ----------

function setupRecognition() {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Ctor) {
    els.unsupportedBanner.classList.remove("hidden");
    els.startBtn.disabled = true;
    return null;
  }
  const r = new Ctor();
  r.continuous = true;
  r.interimResults = true;
  r.lang = "en-US";

  r.onresult = (event) => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      if (res.isFinal) {
        finalTranscriptBuffer += res[0].transcript + " ";
      } else {
        interim += res[0].transcript;
      }
    }
    if (activeMeeting) {
      activeMeeting.transcript = finalTranscriptBuffer.trim();
      const now = Date.now();
      if (now - lastAutosaveAt > AUTOSAVE_INTERVAL_MS) {
        lastAutosaveAt = now;
        saveHistory();
      }
    }
    if (mainView === "active") updateLiveTranscript(finalTranscriptBuffer.trim(), interim);
  };

  r.onerror = (event) => {
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      stopRecordingFinal(true, "Microphone permission denied — check your browser settings.");
    }
  };

  r.onend = () => {
    if (recordingPhase === "recording") {
      try {
        r.start();
      } catch {
        /* already running or transiently unavailable — ignore */
      }
    }
  };

  return r;
}

function recoverInterruptedMeetings() {
  let recovered = false;
  for (const m of meetings) {
    if (m.status === "recording" || m.status === "organizing") {
      m.status = "review";
      recovered = true;
    }
  }
  if (recovered) {
    saveHistory();
    showToast("Recovered an interrupted meeting — check your history.");
  }
}

function startRecording() {
  if (!recognition) return;
  const title = els.meetingTitleInput.value.trim() || defaultMeetingTitle();
  const meeting = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    createdAt: Date.now(),
    transcript: "",
    notesMarkdown: null,
    status: "recording",
    errorType: null,
    errorMessage: null,
  };

  activeMeeting = meeting;
  meetings.unshift(meeting);
  finalTranscriptBuffer = "";
  elapsedSeconds = 0;
  lastAutosaveAt = Date.now();
  recordingPhase = "recording";

  saveHistory();
  setMainView("active", meeting.id);
  updateLiveTranscript("", "");
  updateRecordingBar();

  elapsedTimer = setInterval(() => {
    elapsedSeconds += 1;
    updateRecordingBar();
  }, 1000);

  try {
    recognition.start();
  } catch (e) {
    showToast("Could not start microphone: " + e.message);
    recordingPhase = "off";
    clearInterval(elapsedTimer);
    meetings = meetings.filter((mm) => mm.id !== meeting.id);
    activeMeeting = null;
    saveHistory();
    setMainView("idle");
    return;
  }

  startLevelMeter();
}

function pauseRecording() {
  if (recordingPhase !== "recording") return;
  recordingPhase = "paused";
  clearInterval(elapsedTimer);
  try {
    recognition.stop();
  } catch {
    /* ignore */
  }
  stopLevelMeterLoop();
  if (activeMeeting) saveHistory();
  updateRecordingBar();
}

function resumeRecording() {
  if (recordingPhase !== "paused") return;
  recordingPhase = "recording";
  try {
    recognition.start();
  } catch {
    /* ignore */
  }
  if (analyser) tickLevelMeter();
  elapsedTimer = setInterval(() => {
    elapsedSeconds += 1;
    updateRecordingBar();
  }, 1000);
  updateRecordingBar();
}

function stopRecordingFinal(discard = false, discardMessage = null) {
  if (recordingPhase === "off") return;
  recordingPhase = "off";
  clearInterval(elapsedTimer);
  teardownLevelMeter();
  try {
    recognition.stop();
  } catch {
    /* ignore */
  }

  const meeting = activeMeeting;
  activeMeeting = null;
  updateRecordingBar();

  if (!meeting) {
    setMainView("idle");
    return;
  }

  if (discard || !meeting.transcript) {
    meetings = meetings.filter((mm) => mm.id !== meeting.id);
    saveHistory();
    showToast(discardMessage || "No speech detected — meeting discarded.");
    setMainView("idle");
    return;
  }

  meeting.status = "review";
  saveHistory();
  setMainView("review", meeting.id);
}

// ---------- Note generation ----------

async function generateNotesFor(meeting, customInstructions = "") {
  meeting.status = "organizing";
  saveHistory();
  setMainView("generating", meeting.id);

  const pin = getAccessPin();
  if (!pin) {
    meeting.status = "error";
    meeting.errorType = "no-pin";
    meeting.errorMessage = "No access PIN set. Add it in Settings, then try again.";
    saveHistory();
    setMainView("error", meeting.id);
    return;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 75000);

  try {
    const res = await fetch(`${BACKEND_URL}/api/organize-notes`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-access-pin": pin,
      },
      body: JSON.stringify({ transcript: meeting.transcript, customInstructions }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Server error (${res.status})`);
      err.status = res.status;
      throw err;
    }
    meeting.notesMarkdown = data.notesMarkdown || "";
    meeting.status = "organized";
    meeting.errorType = null;
    meeting.errorMessage = null;
    saveHistory();
    setMainView("notes", meeting.id);
    renderActionItems();
    showToast("Notes ready! 📝");
  } catch (err) {
    clearTimeout(timeoutId);
    meeting.status = "error";
    if (err.name === "AbortError") {
      meeting.errorType = "timeout";
      meeting.errorMessage = "The notes server took too long to respond — it may be waking up from sleep (free tier). Try again in about a minute.";
    } else if (err.status === 401) {
      meeting.errorType = "auth";
      meeting.errorMessage = "Incorrect access PIN. Check it in Settings and try again.";
    } else if (err.status === 429) {
      meeting.errorType = "rate-limit";
      meeting.errorMessage = err.message || "Rate limited. Wait a moment and try again.";
    } else if (err.status) {
      meeting.errorType = "api";
      meeting.errorMessage = err.message;
    } else {
      meeting.errorType = "network";
      meeting.errorMessage = "Couldn't reach the notes server: " + err.message;
    }
    saveHistory();
    setMainView("error", meeting.id);
  }
}

// ---------- Event wiring ----------

function refreshPinStatus() {
  const pin = getAccessPin();
  els.pinStatus.textContent = pin ? "PIN saved ✓" : "";
  els.crossDeviceRow.classList.toggle("hidden", !pin);
}

els.toggleSettings.addEventListener("click", () => {
  els.actionItemsPanel.classList.add("hidden");
  els.settingsPanel.classList.toggle("hidden");
  refreshPinStatus();
});

els.toggleActionItems.addEventListener("click", () => {
  els.settingsPanel.classList.add("hidden");
  els.actionItemsPanel.classList.toggle("hidden");
  if (!els.actionItemsPanel.classList.contains("hidden")) renderActionItems();
});

els.settingsPanel.addEventListener("submit", (e) => {
  e.preventDefault();
  const val = els.accessPinInput.value.trim();
  if (!val) return;
  localStorage.setItem(ACCESS_PIN_STORAGE, val);
  refreshPinStatus();
  showToast("Access PIN saved.");
});

els.copyCrossDeviceLinkBtn.addEventListener("click", async () => {
  const pin = getAccessPin();
  if (!pin) return;
  const link = `${location.origin}${location.pathname}#pin=${encodeURIComponent(pin)}`;
  await navigator.clipboard.writeText(link);
  showToast("Link copied — open it on another device to save the PIN there.");
});

function bootstrapPinFromHash() {
  const match = location.hash.match(/[#&]pin=([^&]+)/);
  if (!match) return;
  localStorage.setItem(ACCESS_PIN_STORAGE, decodeURIComponent(match[1]));
  history.replaceState(null, "", location.pathname + location.search);
  showToast("Access PIN loaded from link and saved to this browser.");
}

els.startBtn.addEventListener("click", startRecording);

els.recordingBarMain.addEventListener("click", () => {
  if (activeMeeting) setMainView("active", activeMeeting.id);
});
els.recordingBarPause.addEventListener("click", (e) => {
  e.stopPropagation();
  if (recordingPhase === "recording") pauseRecording();
  else if (recordingPhase === "paused") resumeRecording();
});
els.recordingBarStop.addEventListener("click", (e) => {
  e.stopPropagation();
  stopRecordingFinal(false);
});

els.reviewGenerateBtn.addEventListener("click", () => {
  const m = meetings.find((mm) => mm.id === viewMeetingId);
  if (!m) return;
  m.title = els.reviewTitleInput.value.trim() || m.title;
  m.transcript = els.reviewTranscript.value.trim();
  if (!m.transcript) {
    showToast("Transcript is empty.");
    return;
  }
  saveHistory();
  generateNotesFor(m);
});
els.reviewDiscardBtn.addEventListener("click", () => {
  meetings = meetings.filter((mm) => mm.id !== viewMeetingId);
  saveHistory();
  setMainView("idle");
});

els.errorSettingsBtn.addEventListener("click", () => {
  els.settingsPanel.classList.remove("hidden");
});
els.errorRetryBtn.addEventListener("click", () => {
  const m = meetings.find((mm) => mm.id === viewMeetingId);
  if (m) generateNotesFor(m);
});

els.copyNotesBtn.addEventListener("click", async () => {
  const m = meetings.find((mm) => mm.id === viewMeetingId);
  if (!m || !m.notesMarkdown) return;
  await navigator.clipboard.writeText(m.notesMarkdown);
  showToast("Notes copied to clipboard.");
});

els.downloadNotesBtn.addEventListener("click", () => {
  const m = meetings.find((mm) => mm.id === viewMeetingId);
  if (!m || !m.notesMarkdown) return;
  const blob = new Blob([`# ${m.title}\n\n${m.notesMarkdown}`], { type: "text/markdown" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${m.title.replace(/[^\w\- ]/g, "")}.md`;
  a.click();
  URL.revokeObjectURL(url);
});

els.regenerateBtn.addEventListener("click", () => {
  const m = meetings.find((mm) => mm.id === viewMeetingId);
  if (!m) return;
  const instructions = els.regenerateInput.value.trim();
  generateNotesFor(m, instructions);
});

els.newMeetingBtn.addEventListener("click", () => {
  if (recordingPhase !== "off") {
    showToast("Finish or stop the current recording first.");
    setMainView("active", activeMeeting.id);
    return;
  }
  setMainView("idle");
});

els.historySearch.addEventListener("input", () => {
  historyQuery = els.historySearch.value.trim().toLowerCase();
  renderHistory();
});

localStorage.removeItem("meeting-notes-api-key"); // old architecture — raw Anthropic keys no longer live client-side

bootstrapPinFromHash();
recognition = setupRecognition();
initLevelBars();
recoverInterruptedMeetings();
els.meetingTitleInput.value = defaultMeetingTitle();
renderHistory();
setMainView("idle");
