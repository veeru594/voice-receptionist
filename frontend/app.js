/**
 * Page logic: business switcher, owner settings, the live call (audio, transcript,
 * tools, mic meter), booking cards, after-call summaries, call history and KPIs.
 *
 * geminilive.js and mediaUtils.js come from Google's official Live API example.
 * businesses.js holds the templates; receptionist.js the booking engine.
 */

const MODEL = "gemini-4-live";
const VOICE = "Fola"; // the default voice in Google's example; AI Studio lists others
const MAX_CALL_SECONDS = 5 * 60;
const IDLE_HANGUP_SECONDS = 45; // nobody has spoken for this long: the call is over
const PLAYBACK_RATE = 24000; // Gemini audio: 24 kHz, 16-bit mono
// US$ per 1M tokens for gemini-4-live, paid Standard tier, verified against
// aistudio.google.com/docs/pricing on 2026-12-10. Re-check if MODEL changes.
const LIVE_PRICES = { in: { AUDIO: 3, TEXT: 0.75, IMAGE: 1, VIDEO: 1 }, out: { AUDIO: 12, TEXT: 4.5 } };
const INR_PER_USD = 88; // assumption: update to today's rate

// Add one usage report from Gemini to the call's running totals, by direction and modality.
// ponytail: assumes each report covers one turn (summed); if Google's reports turn out to
// be running totals, keep the largest instead.
function addUsage(rec, u) {
  rec.tokens ||= { in: {}, out: {}, reports: 0 };
  const add = (side, details, total) => {
    if (details?.length) for (const d of details) side[d.modality] = (side[d.modality] || 0) + (d.tokenCount || 0);
    else if (total) side.TEXT = (side.TEXT || 0) + total;
  };
  add(rec.tokens.in, u.promptTokensDetails, u.promptTokenCount);
  add(rec.tokens.out, u.responseTokensDetails, u.responseTokenCount);
  rec.tokens.reports++;
}

function costUsd(tokens) {
  let usd = 0;
  for (const [side, prices] of Object.entries(LIVE_PRICES))
    for (const [modality, count] of Object.entries(tokens?.[side] || {})) usd += (count / 1e6) * (prices[modality] ?? prices.TEXT);
  return usd;
}
const ADMIN_MINUTES_PER_CALL = 2; // staff wrap-up time a human call would also need
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Opened from a QR code (?call=<business>&lang=<code>): the caller sees only the receptionist.
const params = new URLSearchParams(location.search);
const CALLER = params.has("call");
// The owner opens the dashboard once as ?owner=<OWNER_KEY>: keep the key in this browser, drop it from the address bar.
if (params.has("owner")) {
  localStorage.setItem(OWNER_KEY_STORE, params.get("owner"));
  params.delete("owner");
  history.replaceState(null, "", location.pathname + (params.size ? "?" + params : ""));
}
const START_LABEL = CALLER ? "Call now" : "Start call";

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries(
  [
    "callBtn", "statusDot", "statusText", "timer", "caption", "transcript", "emptyNote", "toolLog", "bookGrid", "wave",
    "bizSelect", "langSelect", "settingsBtn", "bizName", "bizKind", "openPill", "tryLines", "capacityNote", "serviceList", "serviceCount",
    "tabLive", "tabHistory", "livePane", "historyPane", "historyList", "historyEmpty", "historyCount", "clearHistory",
    "kpiCalls", "kpiBookings", "kpiConversion", "kpiRevenue", "kpiMinutes", "kpiAfter",
    "settingsDialog", "settingsForm", "dayChecks", "svcRows", "addSvc", "resetSettings", "tips",
    "qrBtn", "qrDialog", "qrCanvas", "qrLang", "qrUrl", "qrNote", "qrDownload", "qrCopy", "qrOpen",
    "callDialog", "callDialogTitle", "callDialogMeta", "callDialogBody",
  ].map((id) => [id, $(id)])
);

const call = {
  client: null,
  streamer: null,
  player: null,
  active: false,
  startedAt: 0,
  tick: null,
  speakingTimer: null,
  open: { caller: null, assistant: null }, // { div, line } of the bubble still being spoken
  record: null, // the call being written to history
  meter: null,
  playUntil: 0, // when the audio queued so far finishes playing (ms)
  lastActivity: 0, // last time anyone spoke or a tool ran (ms)
  hangup: null, // timer that ends the call once the goodbye has played
  byeTimer: null, // backup hang-up when the receptionist says goodbye but never calls end_call
  wakeLock: null, // keeps the phone screen on during the call
};

// ponytail: keyword match on the receptionist's words; misses goodbyes in languages not listed. end_call stays the main path.
const GOODBYE = /\b(good ?bye|bye|take care|have a (great|good|nice|lovely|wonderful) (day|evening|one))\b|अलविदा|फिर मिलेंगे|మళ్ళీ కలుద్దాం|மீண்டும் சந்திப்போம்|ಮತ್ತೆ ಸಿಗೋಣ/i;

// Phones suspend a web page (mic + connection) once the screen goes dark, so keep it lit during a call.
async function keepScreenOn() {
  try {
    if (call.active && !call.wakeLock && document.visibilityState === "visible") {
      call.wakeLock = await navigator.wakeLock?.request("screen");
      call.wakeLock?.addEventListener("release", () => (call.wakeLock = null));
    }
  } catch {} // unsupported or refused (e.g. battery saver): the call still runs
}
document.addEventListener("visibilitychange", keepScreenOn); // the browser drops the lock whenever the tab is hidden

// How long a base64 PCM16 chunk plays, without decoding it.
function chunkMs(b64) {
  const bytes = (b64.length * 3) / 4 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
  return (bytes / 2 / PLAYBACK_RATE) * 1000;
}

// The receptionist asked to hang up: wait until its goodbye has finished playing.
function hangUpAfterGoodbye() {
  if (call.hangup) return;
  const askedAt = Date.now();
  call.hangup = setInterval(() => {
    const now = Date.now();
    const quiet = now > call.playUntil + 700 && now - call.lastAudioAt > 1200;
    if (quiet || now - askedAt > 15000) endCall("The receptionist ended the call.");
  }, 250);
}

/* ---------- small helpers ---------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function row(dl, label, value) {
  if (!value) return;
  dl.append(el("dt", "", label), el("dd", "", value));
}

function fmtDuration(sec) {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

function endTime(entry) {
  const last = entry.slots[entry.slots.length - 1];
  const [h, m] = last.split(":").map(Number);
  return `${String(h + 1).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function scrollDown() {
  els.transcript.scrollTop = els.transcript.scrollHeight;
}

/* ---------- business, theme and header ---------- */

function applyTheme() {
  const p = biz.palette;
  const root = document.documentElement.style;
  root.setProperty("--brand", p.brand);
  root.setProperty("--band-ink", p.bandInk);
  root.setProperty("--soft", p.soft);
  root.setProperty("--accent", p.accent.light);
  root.setProperty("--accent-bright", p.accent.dark); // marks on the dark handset
}

function applyBusiness() {
  applyTheme();
  $("bizIcon").setAttribute("d", biz.icon);
  els.bizName.textContent = biz.name;
  els.bizKind.textContent = biz.kind;
  document.title = `${biz.name}: AI receptionist demo`;
  fillBizSelect();
  els.tryLines.replaceChildren(...biz.tryLines.flatMap((line, i) => [i ? " or " : "", el("q", "", line)]));
  els.capacityNote.textContent = `${biz.capacity} ${biz.capacity === 1 ? biz.capacityLabel.replace(/s$/, "") : biz.capacityLabel} · hourly slots`;
  updateOpenPill();
  renderServices();
  renderBook();
  renderKpis();
  renderHistory();
}

function fillBizSelect() {
  els.bizSelect.replaceChildren(
    ...Object.values(BUSINESS_TEMPLATES).map((t) => {
      const opt = el("option", "", store.overrides[t.id]?.name || t.name);
      opt.value = t.id;
      return opt;
    })
  );
  els.bizSelect.value = biz.id;
}

function updateOpenPill() {
  const open = isOpenNow();
  els.openPill.textContent = open ? "Open now" : "Closed now, the AI still answers";
  els.openPill.className = "open-state " + (open ? "open" : "closed");
}

function resetLivePane() {
  els.transcript.replaceChildren(els.emptyNote);
  els.toolLog.replaceChildren();
  els.caption.textContent = "";
}

/* ---------- services and appointment book ---------- */

function renderServices() {
  els.serviceCount.textContent = `${biz.services.length} services${biz.priceNote ? ", " + biz.priceNote : ""}`;
  els.serviceList.replaceChildren(
    ...biz.services.map((s) => {
      const li = el("li");
      const line = el("div", "price-line");
      const price = el("span", "price", money(s.price));
      line.append(el("span", "svc-name", s.name), el("span", "leader"), price);
      li.append(line, el("span", "svc-meta", `${s.minutes} min${biz.priceNote ? " · " + biz.priceNote : ""}`));
      return li;
    })
  );
}

let freshCode = null; // highlight the slot booked most recently

function renderBook() {
  const { days } = bookData();
  const grid = els.bookGrid;
  grid.style.setProperty("--days", days.length);
  grid.replaceChildren(el("div", "corner"));
  const today = isoDate(new Date());

  for (const iso of days) {
    const head = el("div", "day-head" + (iso === today ? " today" : ""));
    head.append(el("span", "wd", iso === today ? "Today" : weekdayName(iso).slice(0, 3)), el("span", "dn", String(Number(iso.slice(8)))));
    grid.appendChild(head);
  }

  for (const time of slotTimes()) {
    grid.appendChild(el("div", "row-time", time));
    for (const iso of days) {
      const mine = mineAt(iso, time);
      const n = used(iso, time);
      const left = biz.capacity - n;
      const cell = el("div", "slot");
      if (mine) {
        const first = mine.slots[0] === time;
        cell.classList.add("mine", first ? "first" : "cont");
        if (mine.slots.at(-1) === time) cell.classList.add("last");
        if (mine.code === freshCode) cell.classList.add("fresh");
        if (first) cell.append(el("strong", "", mine.name.split(" ")[0] || "Booked"), el("span", "", mine.service));
        cell.title = `${mine.name}: ${mine.service} (${mine.code})`;
      } else if (slotHasPassed(iso, time)) {
        cell.classList.add("past");
        cell.title = "Passed";
      } else if (left <= 0) {
        cell.classList.add("full");
        cell.title = "Full";
      } else if (n > 0) {
        // one dot per chair/table/bay: filled = taken
        cell.classList.add("seats");
        for (let i = 0; i < biz.capacity; i++) cell.appendChild(el("i", i < n ? "" : "o"));
        cell.title = `${left} of ${biz.capacity} free`;
      } else {
        cell.classList.add("free");
        cell.title = "Free";
      }
      cell.setAttribute("aria-label", `${weekdayName(iso)} ${time}: ${cell.title}`);
      grid.appendChild(cell);
    }
  }
}

/* ---------- KPIs and history ---------- */

function callsForBiz() {
  return store.calls.filter((c) => c.bizId === biz.id);
}

function countUp(node, value, format) {
  const from = Number(node.dataset.value || 0);
  node.dataset.value = value;
  if (from === value || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    node.textContent = format(value);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / 700);
    node.textContent = format(Math.round(from + (value - from) * (1 - (1 - t) ** 3)));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function renderKpis() {
  const calls = callsForBiz();
  const bookings = calls.flatMap((c) => c.bookings);
  const seconds = calls.reduce((sum, c) => sum + c.durationSec, 0);
  countUp(els.kpiCalls, calls.length, String);
  countUp(els.kpiBookings, bookings.length, String);
  countUp(els.kpiRevenue, bookings.reduce((sum, b) => sum + (b.price || 0), 0), money);
  countUp(els.kpiMinutes, Math.round(seconds / 60 + calls.length * ADMIN_MINUTES_PER_CALL), (n) => `${n} min`);
  countUp(els.kpiAfter, calls.filter((c) => c.afterHours).length, String);
  els.kpiConversion.textContent = calls.length ? `· ${Math.round((bookings.length / calls.length) * 100)}% of calls` : "";
}

function outcomeOf(rec) {
  return rec.summary?.outcome || (rec.bookings.length && rec.cancellations.length ? "Rescheduled" : rec.bookings.length ? "Booked" : rec.cancellations.length ? "Cancelled" : "Enquiry");
}

function renderHistory() {
  const calls = callsForBiz();
  els.historyCount.textContent = calls.length;
  els.historyEmpty.hidden = calls.length > 0;
  els.clearHistory.hidden = calls.length === 0 && !bookData().entries.some((e) => e.mine);
  els.historyList.replaceChildren(
    ...calls.map((rec) => {
      const li = el("li");
      const btn = el("button", "history-item");
      btn.type = "button";
      const main = el("div");
      main.append(
        el("strong", "", rec.summary?.caller_name || rec.bookings[0]?.name || "Caller"),
        el("span", "muted small", rec.summary?.summary || rec.transcript.find((l) => l.role === "caller")?.text || "No speech captured")
      );
      const side = el("div", "history-side");
      const outcome = outcomeOf(rec);
      side.append(
        el("span", `badge ${outcome.toLowerCase()}`, outcome),
        el("span", "muted small", `${new Date(rec.startedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · ${fmtDuration(rec.durationSec)}`)
      );
      btn.append(main, side);
      btn.addEventListener("click", () => openCallDialog(rec));
      li.appendChild(btn);
      return li;
    })
  );
}

function openCallDialog(rec) {
  els.callDialogTitle.textContent = rec.summary?.caller_name || rec.bookings[0]?.name || "Call";
  els.callDialogMeta.textContent = `${new Date(rec.startedAt).toLocaleString("en-GB")} · ${fmtDuration(rec.durationSec)} · ${LANGUAGES[rec.lang] || "Auto"}${rec.afterHours ? " · after hours" : ""}`;
  const body = els.callDialogBody;
  body.replaceChildren();
  if (rec.summary) body.appendChild(summaryCard(rec.summary));
  rec.bookings.forEach((b) => body.appendChild(bookingCard(b)));
  rec.cancellations.forEach((b) => body.appendChild(cancelCard(b)));
  body.appendChild(usageCard(rec));
  const transcript = el("div", "transcript static");
  rec.transcript.forEach((line) => transcript.appendChild(el("div", "msg " + line.role, line.text)));
  body.append(el("h3", "", "Transcript"), transcript);
  els.callDialog.showModal();
}

els.clearHistory.addEventListener("click", () => {
  if (!els.clearHistory.dataset.armed) {
    els.clearHistory.dataset.armed = "1";
    els.clearHistory.textContent = "Click again to clear everything for this business";
    setTimeout(() => {
      delete els.clearHistory.dataset.armed;
      els.clearHistory.textContent = "Clear history and bookings for this business";
    }, 4000);
    return;
  }
  store.calls = store.calls.filter((c) => c.bizId !== biz.id);
  bookData().entries = bookData().entries.filter((e) => !e.mine);
  saveStore();
  postShared({ kind: "clear", bizId: biz.id });
  delete els.clearHistory.dataset.armed;
  els.clearHistory.textContent = "Clear history and bookings for this business";
  renderBook();
  renderKpis();
  renderHistory();
});

/* ---------- cards: booking, cancellation, summary ---------- */

function icsFor(entry) {
  const stamp = (date, time) => date.replace(/-/g, "") + "T" + time.replace(":", "") + "00";
  const esc = (s) => String(s || "").replace(/[\\,;]/g, (c) => "\\" + c).replace(/\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AI Receptionist Demo//EN", "BEGIN:VEVENT",
    `UID:${entry.code}@ai-receptionist-demo`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
    `DTSTART:${stamp(entry.date, entry.slots[0])}`,
    `DTEND:${stamp(entry.date, endTime(entry))}`,
    `SUMMARY:${esc(`${entry.service} at ${biz.name}`)}`,
    `LOCATION:${esc(biz.location)}`,
    `DESCRIPTION:${esc(`Confirmation code ${entry.code}. Booked by the AI receptionist.`)}`,
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
}

function downloadIcs(entry) {
  const url = URL.createObjectURL(new Blob([icsFor(entry)], { type: "text/calendar" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${entry.code}.ics` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bookingCard(entry) {
  const card = el("article", "card booking");
  const head = el("header", "card-head");
  head.append(el("span", "card-title", "✓ Booking confirmed"), el("span", "code", entry.code));
  const dl = el("dl", "facts");
  row(dl, "Service", entry.service);
  row(dl, "When", `${niceDate(entry.date)}, ${niceTime(entry.slots[0])} – ${niceTime(endTime(entry))}`);
  row(dl, "Name", entry.name);
  row(dl, "Phone", entry.phone);
  row(dl, biz.priceNote ? "Est. bill" : "Price", money(entry.price));
  row(dl, "Notes", entry.notes);

  const wa = el("div", "wa");
  wa.appendChild(el("span", "wa-label", `WhatsApp confirmation to ${entry.phone || "the caller"} (preview)`));
  const bubble = el(
    "p",
    "wa-bubble",
    `Hi ${entry.name.split(" ")[0]}! ✅ Your ${entry.service} at ${biz.name} is confirmed for ${niceDate(entry.date)} at ${niceTime(entry.slots[0])}. Code: ${entry.code}. 📍 ${biz.location.split(".")[0]}. Reply C to cancel.`
  );
  bubble.appendChild(el("span", "wa-time", new Date(entry.createdAt || Date.now()).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) + " ✓✓"));
  wa.appendChild(bubble);

  const actions = el("div", "card-actions");
  const ics = el("button", "ghost-btn small-btn", "Add to calendar");
  ics.type = "button";
  ics.addEventListener("click", () => downloadIcs(entry));
  actions.appendChild(ics);

  card.append(head, dl, wa, actions);
  return card;
}

function cancelCard(entry) {
  const card = el("article", "card cancelled");
  card.append(el("span", "card-title", "Booking cancelled"), el("p", "", `${entry.service} for ${entry.name}, ${niceDate(entry.date)} at ${niceTime(entry.slots[0])} (${entry.code}). The slot is free again.`));
  return card;
}

function summaryCard(s) {
  const card = el("article", "card summary");
  const head = el("header", "card-head");
  const badges = el("span", "badges");
  badges.append(el("span", `badge ${String(s.outcome).toLowerCase()}`, s.outcome), el("span", `badge mood ${String(s.sentiment).toLowerCase()}`, s.sentiment));
  head.append(el("span", "card-title", "Call summary" + (s.ai ? " · AI" : "")), badges);
  const dl = el("dl", "facts");
  row(dl, "Caller", s.caller_name);
  row(dl, "Wanted", s.intent);
  card.append(head, el("p", "summary-text", s.summary), dl);
  if (s.follow_ups?.length) {
    card.appendChild(el("span", "card-sub", "Follow-ups"));
    const ul = el("ul", "follow-ups");
    s.follow_ups.forEach((f) => ul.appendChild(el("li", "", f)));
    card.appendChild(ul);
  }
  return card;
}

// What this call cost in Gemini tokens (measured from Google's usage reports).
function usageCard(rec) {
  const card = el("article", "card usage");
  const head = el("header", "card-head");
  head.appendChild(el("span", "card-title", "Gemini usage for this call"));
  card.appendChild(head);
  if (!rec.tokens?.reports) {
    card.appendChild(el("p", "muted", "Not measured: this call was made before usage tracking was added."));
    return card;
  }
  const t = rec.tokens;
  const n = (v) => (v || 0).toLocaleString("en-IN");
  const usd = costUsd(t);
  const minutes = Math.max(rec.durationSec, 1) / 60;
  const dl = el("dl", "facts");
  row(dl, "Input audio", `${n(t.in.AUDIO)} tokens`);
  row(dl, "Input text", `${n(t.in.TEXT)} tokens`);
  row(dl, "Output audio", `${n(t.out.AUDIO)} tokens`);
  row(dl, "Output text", `${n(t.out.TEXT)} tokens`);
  row(dl, "Estimated cost", `$${usd.toFixed(4)} (₹${(usd * INR_PER_USD).toFixed(2)})`);
  row(dl, "Per minute", `₹${((usd * INR_PER_USD) / minutes).toFixed(2)} over ${fmtDuration(rec.durationSec)}`);
  card.append(dl, el("p", "muted small", `From ${t.reports} usage reports. Prices are estimates; see LIVE_PRICES in app.js.`));
  return card;
}

function addCard(card) {
  els.emptyNote?.remove();
  els.transcript.appendChild(card);
  scrollDown();
}

onToolEvent((type, entry) => {
  if (!call.record) return;
  if (type === "booked") {
    call.record.bookings.push(entry);
    freshCode = entry.code;
    renderBook();
    addCard(bookingCard(entry));
  } else if (type === "cancelled") {
    call.record.cancellations.push(entry);
    addCard(cancelCard(entry));
  } else if (type === "end_call") {
    hangUpAfterGoodbye();
  }
});

/* ---------- conversation ---------- */

function setStatus(text, mode = "") {
  els.statusText.textContent = text;
  els.statusDot.className = "dot " + mode;
  document.body.dataset.call = mode; // drives the handset's wave and timer in styles.css
}

function addBubble(role, text) {
  els.emptyNote?.remove();
  const div = el("div", "msg " + role, text);
  els.transcript.appendChild(div);
  scrollDown();
  return div;
}

function appendTranscript(role, text) {
  if (!text) return;
  const other = role === "caller" ? "assistant" : "caller";
  call.open[other] = null; // a new speaker starts a new bubble
  let open = call.open[role];
  if (open) {
    open.line.text += text;
    open.div.textContent = open.line.text;
    scrollDown();
  } else {
    const line = { role, text: text.trimStart() };
    call.record?.transcript.push(line);
    open = call.open[role] = { div: addBubble(role, line.text), line };
  }
  const t = open.line.text;
  els.caption.textContent = (role === "caller" ? "You: " : "") + (t.length > 110 ? "…" + t.slice(-110) : t);
  els.caption.dataset.role = role;
}

function closeBubbles() {
  call.open.caller = null;
  call.open.assistant = null;
}

function logTool(kind, text) {
  const li = el("li", kind, text.length > 300 ? text.slice(0, 300) + "…" : text);
  els.toolLog.appendChild(li);
  els.toolLog.scrollTop = els.toolLog.scrollHeight;
}

/* ---------- mic and speaker level meter ---------- */

function startMeter() {
  const m = { buf: new Float32Array(512), level: 0, analysers: [], raf: 0 };
  const tap = (ctx, node) => {
    try {
      const a = ctx.createAnalyser();
      a.fftSize = 512;
      node.connect(a);
      m.analysers.push(a);
    } catch { /* meter is decoration; the call works without it */ }
  };
  if (call.streamer?.audioSource) tap(call.streamer.audioContext, call.streamer.audioSource);
  if (call.player?.gainNode) tap(call.player.audioContext, call.player.gainNode);
  const loop = () => {
    let peak = 0;
    for (const a of m.analysers) {
      a.getFloatTimeDomainData(m.buf);
      let sum = 0;
      for (const v of m.buf) sum += v * v;
      peak = Math.max(peak, Math.sqrt(sum / m.buf.length));
    }
    const target = Math.min(1, peak * 6);
    m.level += (target - m.level) * (target > m.level ? 0.5 : 0.1);
    // each bar rides the level with its own slow ripple, so speech looks like a voice, not a block
    const t = performance.now() / 140;
    waveBars.forEach((bar, i) => {
      const ripple = 0.45 + 0.55 * Math.abs(Math.sin(t + i * 0.55) * Math.cos(t * 0.37 + i * 0.21));
      bar.style.height = `${6 + m.level * 94 * ripple}%`;
    });
    m.raf = requestAnimationFrame(loop);
  };
  loop();
  call.meter = m;
}

function stopMeter() {
  if (!call.meter) return;
  cancelAnimationFrame(call.meter.raf);
  call.meter.analysers.forEach((a) => a.disconnect());
  call.meter = null;
  waveBars.forEach((bar) => (bar.style.height = ""));
}

const waveBars = Array.from({ length: 32 }, () => el("i"));
els.wave.append(...waveBars);

/* ---------- messages from the model ---------- */

function markSpeaking() {
  setStatus("Assistant is speaking", "speaking");
  clearTimeout(call.speakingTimer);
  call.speakingTimer = setTimeout(() => {
    if (call.active) setStatus("Listening", "live");
  }, 700);
}

async function runToolCalls(functionCalls) {
  const responses = await Promise.all(
    functionCalls.map(async ({ id, name, args }) => {
      logTool("call", `${name}(${JSON.stringify(args)})`);
      let response;
      try {
        const result = await call.client.callFunction(name, args || {});
        response = { result: result ?? "ok" };
        logTool("result", JSON.stringify(result));
      } catch (err) {
        response = { error: err.message };
        logTool("result", "Error: " + err.message);
      }
      call.record?.events.push({ name, args, response });
      call.lastActivity = Date.now();
      return { id, name, response };
    })
  );
  call.client?.sendToolResponse(responses);
}

function handleMessage(msg) {
  switch (msg.type) {
    case MultimodalLiveResponseType.SETUP_COMPLETE:
      beginConversation();
      break;
    case MultimodalLiveResponseType.AUDIO: {
      if (!call.startedAt) markConnected();
      const now = Date.now();
      call.player?.play(msg.data);
      call.playUntil = Math.max(call.playUntil, now) + chunkMs(msg.data);
      call.lastAudioAt = call.lastActivity = now;
      markSpeaking();
      break;
    }
    case MultimodalLiveResponseType.INPUT_TRANSCRIPTION:
      call.lastActivity = Date.now();
      if (msg.data.text?.trim()) clearTimeout(call.byeTimer); // the caller kept talking
      if (msg.data.finished) call.open.caller = null;
      else appendTranscript("caller", msg.data.text);
      break;
    case MultimodalLiveResponseType.OUTPUT_TRANSCRIPTION:
      if (msg.data.finished) call.open.assistant = null;
      else appendTranscript("assistant", msg.data.text);
      break;
    case MultimodalLiveResponseType.TOOL_CALL:
      runToolCalls(msg.data.functionCalls || []);
      break;
    case MultimodalLiveResponseType.INTERRUPTED:
      call.player?.interrupt();
      call.playUntil = Date.now(); // the queue was just emptied
      closeBubbles();
      break;
    case MultimodalLiveResponseType.TURN_COMPLETE: {
      closeBubbles();
      const last = call.record?.transcript.at(-1);
      if (last?.role === "assistant" && GOODBYE.test(last.text)) {
        clearTimeout(call.byeTimer);
        call.byeTimer = setTimeout(hangUpAfterGoodbye, 4000); // give the caller a moment to add something
      }
      break;
    }
  }
}

/* ---------- call lifecycle ---------- */

function lockControls(locked) {
  els.bizSelect.disabled = els.langSelect.disabled = els.settingsBtn.disabled = locked;
}

async function beginConversation() {
  const streamer = call.streamer;
  // Ask for the greeting first, so the receptionist speaks while the mic is still starting.
  setStatus("Ringing…", "connecting");
  call.client.sendTextMessage("The caller has just connected. Greet them now.");
  try {
    await streamer.start(); // permission was already granted when the call was tapped
    stopWarmMic();
    // The call may have ended while the microphone was starting.
    if (call.streamer !== streamer) return streamer.destroy();
    startMeter();
  } catch (err) {
    if (call.streamer !== streamer) return streamer.destroy();
    failCall(err.name === "NotAllowedError" ? "Microphone access was blocked." : err.message);
  }
}

async function startCall() {
  els.callBtn.disabled = true;
  lockControls(true);
  showTab("live");
  resetLivePane();
  setStatus("Dialling…", "connecting");
  els.timer.textContent = "0:00";
  ensureBook(); // starts a fresh book when the day has changed
  renderBook();
  call.dialedAt = Date.now();
  let micRequest = null;

  try {
    // All at once, not one after another: the voice key, the speaker (needs this tap),
    // and the microphone prompt, so the caller answers the prompt while we connect.
    call.player = new AudioPlayer();
    micRequest = navigator.mediaDevices.getUserMedia({ audio: true });
    const [res, , warmMic] = await Promise.all([fetch("/api/token", { method: "POST" }), call.player.init(), micRequest]);
    call.warmMic = warmMic; // kept open until the real mic stream starts, so phones don't ask twice
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Token request failed (${res.status})`);

    const client = new GeminiLiveAPI(body.token, MODEL);
    client.systemInstructions = buildSystemPrompt();
    client.responseModalities = ["AUDIO"];
    client.voiceName = biz.voice || VOICE;
    client.thinkingLevel = "MINIMAL"; // fast mode: lowest delay, supports BLOCKING tools
    client.inputAudioTranscription = true;
    client.outputAudioTranscription = true;
    client.automaticActivityDetection.silence_duration_ms = 1000; // wait 1s of silence before replying
    createTools().forEach((t) => client.addFunction(t));

    client.onReceiveResponse = handleMessage;
    client.onUsage = (u) => call.record && addUsage(call.record, u);
    client.onOpen = () => setStatus("Connecting…", "connecting");
    client.onClose = (event) => endCall("The connection closed." + (event?.reason ? " Reason: " + event.reason : ""));
    client.onError = (message) => failCall(String(message));

    call.client = client;
    call.streamer = new AudioStreamer(client);
    call.active = true;
    call.startedAt = 0; // set when the receptionist first speaks: the timer starts there
    call.playUntil = call.lastAudioAt = 0;
    call.record = {
      id: call.dialedAt,
      bizId: biz.id,
      lang: store.lang,
      startedAt: call.dialedAt,
      afterHours: !isOpenNow(),
      durationSec: 0,
      transcript: [],
      events: [],
      bookings: [],
      cancellations: [],
      summary: null,
    };
    call.tick = setInterval(updateTimer, 500);
    keepScreenOn();
    els.callBtn.textContent = "End call";
    els.callBtn.classList.add("end");
    els.callBtn.disabled = false;
    client.connect();
  } catch (err) {
    // If something else failed first, the mic may still be granted later: switch it off.
    micRequest?.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {});
    failCall(err.name === "NotAllowedError" ? "Microphone access was blocked. Allow it and try again." : err.message);
  }
}

function stopWarmMic() {
  call.warmMic?.getTracks().forEach((t) => t.stop());
  call.warmMic = null;
}

// The receptionist has started speaking: the call is connected and the clock starts.
function markConnected() {
  const now = Date.now();
  call.startedAt = call.lastActivity = now;
  if (call.record) call.record.startedAt = now;
}

function updateTimer() {
  if (!call.startedAt) {
    if (Date.now() - call.dialedAt > 20000) failCall("The receptionist did not pick up. Please try again.");
    return;
  }
  const seconds = Math.floor((Date.now() - call.startedAt) / 1000);
  els.timer.textContent = fmtDuration(seconds);
  if (seconds >= MAX_CALL_SECONDS) endCall("The 5 minute demo limit was reached.");
  else if (Date.now() - Math.max(call.lastActivity, call.playUntil) > IDLE_HANGUP_SECONDS * 1000) endCall("Call ended after a long silence.");
}

function cleanup() {
  stopWarmMic();
  clearInterval(call.tick);
  clearInterval(call.hangup);
  call.hangup = null;
  clearTimeout(call.byeTimer);
  call.wakeLock?.release().catch(() => {});
  call.wakeLock = null;
  clearTimeout(call.speakingTimer);
  stopMeter();
  call.streamer?.destroy();
  call.player?.destroy();
  if (call.client?.webSocket) {
    // Ignore anything the old connection still reports.
    call.client.onClose = call.client.onError = call.client.onReceiveResponse = () => {};
    call.client.webSocket.close();
  }
  Object.assign(call, { client: null, streamer: null, player: null, active: false });
  closeBubbles();
  els.caption.textContent = "";
  els.callBtn.textContent = START_LABEL;
  els.callBtn.classList.remove("end");
  els.callBtn.disabled = false;
  lockControls(false);
}

// Save the finished call to history, update the KPIs and ask for a summary.
function finishRecord() {
  const rec = call.record;
  call.record = null;
  if (!rec) return;
  rec.durationSec = Math.round((Date.now() - rec.startedAt) / 1000);
  if (!rec.transcript.length && !rec.bookings.length) return; // never connected: nothing to keep
  store.calls.unshift(rec);
  store.calls = store.calls.slice(0, 50);
  saveStore();
  renderKpis();
  renderHistory();
  summarize(rec);
}

function fallbackSummary(rec) {
  const outcome = outcomeOf(rec);
  const first = rec.transcript.find((l) => l.role === "caller")?.text || "";
  const b = rec.bookings[0];
  return {
    caller_name: b?.name || rec.cancellations[0]?.name || "Unknown caller",
    intent: first.length > 90 ? first.slice(0, 90) + "…" : first || "Not captured",
    outcome,
    sentiment: "Neutral",
    summary: b
      ? `Booked ${b.service} on ${niceDate(b.date)} at ${niceTime(b.slots[0])} (${b.code}).`
      : `${outcome} call lasting ${fmtDuration(rec.durationSec)}.`,
    follow_ups: [],
    ai: false,
  };
}

async function summarize(rec) {
  const placeholder = el("article", "card summary loading", "Writing the call summary…");
  addCard(placeholder);
  let summary;
  try {
    const res = await fetch("/api/summary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(35000), // the server tries two models, 15 s each
      body: JSON.stringify({
        business: `${biz.name} (${biz.kind})`,
        transcript: rec.transcript.map((l) => `${l.role === "caller" ? "Caller" : "Receptionist"}: ${l.text}`).join("\n"),
        bookings: rec.bookings.map((b) => `${b.service} on ${b.date} ${b.slots[0]} for ${b.name} (${b.code})`),
        cancellations: rec.cancellations.map((b) => `${b.service} on ${b.date} ${b.slots[0]} for ${b.name}`),
      }),
    });
    const body = await res.json();
    if (!res.ok || !body.summary) throw new Error(body.error || "no summary");
    summary = { ...fallbackSummary(rec), ...body.summary, ai: true };
  } catch (err) {
    console.warn("AI summary unavailable, using a simple one:", err.message);
    summary = fallbackSummary(rec);
  }
  rec.summary = summary;
  saveStore();
  if (CALLER) postShared({ kind: "call", bizId: rec.bizId, record: rec }); // shows up on the owner's dashboard
  placeholder.replaceWith(summaryCard(summary));
  scrollDown();
  renderHistory();
}

function endCall(reason = "Call ended.") {
  if (!call.active) return;
  cleanup();
  addBubble("system", reason);
  setStatus("Ready");
  finishRecord();
}

function failCall(message) {
  cleanup();
  addBubble("system", "Could not run the call: " + message);
  setStatus("Something went wrong", "error");
  finishRecord();
}

els.callBtn.addEventListener("click", () => (call.active ? endCall() : startCall()));

/* ---------- tabs ---------- */

function showTab(which) {
  const live = which === "live";
  els.tabLive.setAttribute("aria-selected", live);
  els.tabHistory.setAttribute("aria-selected", !live);
  els.livePane.hidden = !live;
  els.historyPane.hidden = live;
}
els.tabLive.addEventListener("click", () => showTab("live"));
els.tabHistory.addEventListener("click", () => showTab("history"));

/* ---------- business and language pickers ---------- */

els.bizSelect.addEventListener("change", () => {
  setBusiness(els.bizSelect.value);
  freshCode = null;
  resetLivePane();
  applyBusiness();
});

els.langSelect.replaceChildren(
  ...Object.entries(LANGUAGES).map(([code, name]) => Object.assign(el("option", "", name), { value: code }))
);
els.langSelect.value = store.lang;
els.langSelect.addEventListener("change", () => {
  store.lang = els.langSelect.value;
  saveStore();
});

/* ---------- owner settings ---------- */

function svcRow(s = { name: "", minutes: 60, price: 0 }) {
  const tr = el("tr");
  const cell = (input) => { const td = el("td"); td.appendChild(input); return td; };
  const name = Object.assign(el("input"), { value: s.name, required: true, placeholder: "Service name" });
  name.setAttribute("aria-label", "Service name");
  const minutes = Object.assign(el("input"), { type: "number", min: 15, max: 480, step: 15, value: s.minutes, required: true });
  minutes.setAttribute("aria-label", "Minutes");
  const price = Object.assign(el("input"), { type: "number", min: 0, step: 50, value: s.price, required: true });
  price.setAttribute("aria-label", "Price in rupees");
  const remove = el("button", "icon-btn", "×");
  remove.type = "button";
  remove.setAttribute("aria-label", "Remove service");
  remove.addEventListener("click", () => {
    if (els.svcRows.children.length > 1) tr.remove();
  });
  tr.append(cell(name), cell(minutes), cell(price), cell(remove));
  return tr;
}

function openSettings() {
  const f = els.settingsForm.elements;
  f.voice.replaceChildren(...VOICES.map((v) => Object.assign(el("option", "", v), { value: v })));
  biz.voice ||= VOICE;
  for (const key of ["name", "kind", "voice", "capacity", "open", "close", "breakStart", "breakEnd", "location", "payment", "policies", "faqs", "emergency"]) {
    f[key].value = biz[key] ?? "";
  }
  els.dayChecks.replaceChildren(
    ...[1, 2, 3, 4, 5, 6, 0].map((d) => {
      const label = el("label", "day");
      const box = Object.assign(el("input"), { type: "checkbox", value: d, checked: biz.workDays.includes(d) });
      label.append(box, el("span", "", DAY_NAMES[d]));
      return label;
    })
  );
  els.svcRows.replaceChildren(...biz.services.map(svcRow));
  els.settingsDialog.showModal();
}

els.settingsBtn.addEventListener("click", openSettings);
els.addSvc.addEventListener("click", () => {
  const tr = svcRow();
  els.svcRows.appendChild(tr);
  tr.querySelector("input").focus();
});

els.settingsForm.addEventListener("submit", (event) => {
  if (event.submitter?.value !== "save") return;
  const f = els.settingsForm.elements;
  const days = [...els.dayChecks.querySelectorAll("input:checked")].map((b) => Number(b.value));
  const problems = [];
  if (toMin(f.close.value) <= toMin(f.open.value)) problems.push([f.close, "Closing time must be after opening time."]);
  if ((f.breakStart.value || f.breakEnd.value) && !(f.breakStart.value && f.breakEnd.value && toMin(f.breakEnd.value) > toMin(f.breakStart.value)))
    problems.push([f.breakEnd, "Give both break times, with the end after the start."]);
  [f.close, f.breakEnd].forEach((input) => input.setCustomValidity(""));
  if (problems.length || !days.length) {
    event.preventDefault();
    if (!days.length) return els.dayChecks.querySelector("input").setCustomValidity("Pick at least one open day."), els.dayChecks.querySelector("input").reportValidity();
    problems[0][0].setCustomValidity(problems[0][1]);
    problems[0][0].reportValidity();
    return;
  }
  els.dayChecks.querySelector("input").setCustomValidity("");
  saveOverrides({
    name: f.name.value.trim(),
    kind: f.kind.value.trim(),
    voice: f.voice.value,
    capacity: Number(f.capacity.value),
    open: f.open.value,
    close: f.close.value,
    breakStart: f.breakStart.value,
    breakEnd: f.breakEnd.value,
    workDays: days,
    location: f.location.value.trim(),
    payment: f.payment.value.trim(),
    policies: f.policies.value.trim(),
    faqs: f.faqs.value.trim(),
    emergency: f.emergency.value.trim(),
    services: [...els.svcRows.children].map((tr) => {
      const [name, minutes, price] = tr.querySelectorAll("input");
      return { name: name.value.trim(), minutes: Number(minutes.value), price: Number(price.value) };
    }),
  });
  applyBusiness();
});

els.dayChecks.addEventListener("change", (e) => e.target.setCustomValidity(""));
els.settingsForm.addEventListener("input", (e) => e.target.setCustomValidity?.(""));

els.resetSettings.addEventListener("click", () => {
  resetOverrides();
  els.settingsDialog.close();
  applyBusiness();
});

/* ---------- live sync with phones ---------- */

function toast(text) {
  const t = el("div", "toast", text);
  t.setAttribute("role", "status");
  document.body.appendChild(t);
  setTimeout(() => t.classList.add("out"), 5500);
  setTimeout(() => t.remove(), 6000);
}

// Bookings this dashboard made before sharing existed: send them up once.
function pushLocalBookings(s) {
  s.bookings ||= {};
  for (const [id, book] of Object.entries(store.books)) {
    const remote = (s.bookings[id] ||= []);
    for (const e of book.entries.filter((e) => e.mine && !remote.some((r) => r.code === e.code))) {
      remote.push(e);
      postShared({ kind: "book", bizId: id, entry: e });
    }
  }
}

function mergeCalls(calls, announce) {
  let changed = false;
  for (const rec of calls) {
    const i = store.calls.findIndex((c) => c.id === rec.id);
    if (i >= 0) {
      if (store.calls[i].remote && store.calls[i].summary?.summary !== rec.summary?.summary) {
        store.calls[i] = { ...rec, remote: true };
        changed = true;
      }
      continue;
    }
    store.calls.push({ ...rec, remote: true });
    changed = true;
    if (announce && rec.bizId === biz.id) toast(`Phone call finished: ${rec.summary?.caller_name || "a caller"} · ${outcomeOf(rec)}`);
  }
  if (!changed) return;
  store.calls.sort((a, b) => b.startedAt - a.startedAt);
  store.calls = store.calls.slice(0, 50);
  saveStore();
  renderKpis();
  renderHistory();
}

let sharedRev = -1;
let firstSync = true;
async function pullShared() {
  try {
    const s = await (await fetch("/api/shared", { cache: "no-store", headers: ownerHeaders() })).json();
    if (s.rev === sharedRev) return;
    sharedRev = s.rev;
    if (firstSync && !CALLER) pushLocalBookings(s);
    const { fresh, settingsChanged } = applyShared(s, { keepSettings: call.active });
    if (settingsChanged) applyBusiness();
    if (!CALLER) {
      mergeCalls(s.calls || [], !firstSync);
      if (!firstSync) {
        for (const e of fresh) {
          freshCode = e.code;
          toast(`New booking by phone: ${e.name}, ${e.service}, ${niceDate(e.date)} at ${niceTime(e.slots[0])}`);
        }
      }
    }
    renderBook();
    firstSync = false;
  } catch {
    /* server unreachable: keep working from this browser's copy */
  }
}

/* ---------- QR code for callers ---------- */

let qrBase = location.origin;

async function openQr() {
  els.qrLang.replaceChildren(...Object.entries(LANGUAGES).map(([code, name]) => Object.assign(el("option", "", name), { value: code })));
  els.qrLang.value = store.lang;
  let cfg = {};
  try { cfg = await (await fetch("/api/config")).json(); } catch { /* use this page's address */ }
  qrBase = cfg.public_url || cfg.lan_url || location.origin;
  const secure = qrBase.startsWith("https://");
  els.qrNote.className = "qr-note" + (secure ? "" : " warn");
  els.qrNote.textContent = secure && !cfg.public_url
    ? "Phones on the same Wi-Fi open this link. The first time, the phone says the connection is not private: tap Advanced, then Proceed. The microphone then works."
    : secure
    ? "Phones open this secure link, so the microphone works."
    : cfg.lan_url
      ? "Phones on the same Wi-Fi can open this, but they block the microphone on http links. Set PUBLIC_URL to an https link before the demo (see README)."
      : "This link only works on this computer. To let phones use it, give the server a public https link with PUBLIC_URL (see README).";
  els.qrDialog.showModal();
  drawQrCard();
}

function qrLink() {
  return `${qrBase}/?call=${encodeURIComponent(biz.id)}&lang=${encodeURIComponent(els.qrLang.value)}`;
}

function fitFont(ctx, text, weight, size, maxWidth, min) {
  while (size > min) {
    ctx.font = `${weight} ${size}px "Schibsted Grotesk", system-ui, sans-serif`;
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 2;
  }
  return size;
}

// A printable desk card: brand band, the code, and one instruction.
async function drawQrCard() {
  const url = qrLink();
  els.qrUrl.value = url;
  els.qrOpen.href = url;
  const c = els.qrCanvas;
  const x = c.getContext("2d");
  const W = c.width, H = c.height, pad = 48;
  await document.fonts.ready;
  x.textAlign = "left";
  x.fillStyle = "#ffffff";
  x.fillRect(0, 0, W, H);
  x.fillStyle = biz.palette.brand;
  x.fillRect(0, 0, W, 200);
  x.fillStyle = biz.palette.bandInk;
  x.font = '500 26px "Schibsted Grotesk", system-ui, sans-serif';
  x.fillText(biz.kind, pad, 76);
  fitFont(x, biz.name, 800, 50, W - pad * 2, 28);
  x.fillText(biz.name, pad, 140);

  if (typeof qrcode !== "function") {
    x.fillStyle = "#c4320a";
    x.font = '600 24px "Schibsted Grotesk", system-ui, sans-serif';
    x.fillText("QR library did not load. Check the internet.", pad, 400);
    return;
  }
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  const cell = Math.floor(420 / n);
  const side = cell * n;
  const ox = Math.round((W - side) / 2), oy = 240; // the white margin around it is the quiet zone scanners need
  x.fillStyle = "#0d0f0e";
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (qr.isDark(r, col)) x.fillRect(ox + col * cell, oy + r * cell, cell, cell);

  x.textAlign = "center";
  x.fillStyle = "#0d0f0e";
  x.font = '800 36px "Schibsted Grotesk", system-ui, sans-serif';
  x.fillText("Scan, tap Call, and talk", W / 2, oy + side + 72);
  x.fillStyle = "#5f6663";
  x.font = '400 24px "Schibsted Grotesk", system-ui, sans-serif';
  const lang = els.qrLang.value;
  x.fillText(`Our AI receptionist books for you${lang !== "auto" ? ", in " + LANGUAGES[lang] : ""}.`, W / 2, oy + side + 112);
  x.fillText("Answers day and night. No app needed.", W / 2, oy + side + 146);
  x.fillStyle = biz.palette.brand;
  x.fillRect(0, H - 14, W, 14);
}

els.qrBtn.addEventListener("click", openQr);
els.qrLang.addEventListener("change", drawQrCard);
els.qrDownload.addEventListener("click", () =>
  els.qrCanvas.toBlob((blob) => {
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement("a"), { href: url, download: `${biz.id}-caller-qr.png` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  })
);
els.qrCopy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(els.qrUrl.value);
    els.qrCopy.textContent = "Copied";
  } catch {
    els.qrUrl.select();
    els.qrCopy.textContent = "Press Ctrl+C";
  }
  setTimeout(() => (els.qrCopy.textContent = "Copy link"), 2000);
});

/* ---------- start ---------- */

if (CALLER) {
  document.body.classList.add("caller");
  setBusiness(params.get("call"));
  if (LANGUAGES[params.get("lang")]) store.lang = params.get("lang");
  els.callBtn.textContent = START_LABEL;
  els.tips.replaceChildren(
    el("li", "", "Tap Call now and allow the microphone."),
    el("li", "", "Speak normally. The receptionist answers and can book for you."),
    el("li", "", "Calls stop after 5 minutes.")
  );
}
onBookChange(renderBook);
setInterval(updateOpenPill, 60 * 1000);
applyBusiness();
pullShared();
setInterval(pullShared, 3000);
