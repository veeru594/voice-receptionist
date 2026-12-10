/**
 * Booking engine shared by every business template: the active business, its
 * appointment book, the tools the model can call, and the system prompt.
 *
 * Everything is saved in the browser (localStorage), so a reload mid-demo keeps
 * bookings, owner settings and call history. In a real build the tools below
 * would call your own backend and database instead.
 */

const STORE_KEY = "ai-reception-demo:v1";
const SLOT_MINUTES = 60;
const DAYS_AHEAD = 5; // open days shown and bookable

/* ---------- saved state ---------- */

const store = Object.assign(
  { bizId: "dental", lang: "auto", overrides: {}, books: {}, calls: [] },
  (() => {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; }
  })()
);

function saveStore() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* private mode: keep in memory */ }
}

let biz = null; // the active business: template + owner overrides

/* ---------- shared with the server (dashboard + phones that scanned a QR) ---------- */

const OWNER_KEY_STORE = "ai-reception-demo:owner-key";

// Sent with shared-state requests; the server shows full data only to the owner.
function ownerHeaders() {
  const key = typeof localStorage !== "undefined" && localStorage.getItem(OWNER_KEY_STORE);
  return key ? { "X-Owner-Key": key } : {};
}

function postShared(payload) {
  if (typeof fetch === "undefined" || typeof location === "undefined") return; // node self-test
  fetch("/api/shared", { method: "POST", headers: { "Content-Type": "application/json", ...ownerHeaders() }, body: JSON.stringify(payload) }).catch(() => {});
}

// Take the server's AI bookings and owner settings as the truth.
// Returns the AI bookings for the active business that this page had not seen yet.
// ponytail: polled every few seconds, so two phones booking the same slot within
// that window can both succeed; a real build checks capacity on the server.
function applyShared(s, { keepSettings = false } = {}) {
  const remoteSettings = s.overrides || {};
  let settingsChanged = false;
  if (!keepSettings) {
    for (const id of Object.keys(BUSINESS_TEMPLATES)) {
      if (JSON.stringify(store.overrides[id] || null) === JSON.stringify(remoteSettings[id] || null)) continue;
      settingsChanged = true;
      if (id !== store.bizId) delete store.books[id]; // rebuilt with the new hours when opened
    }
    if (settingsChanged) {
      store.overrides = remoteSettings;
      setBusiness(store.bizId);
      rebuildBook(false);
    }
  }
  let fresh = [];
  for (const [id, book] of Object.entries(store.books)) {
    const remote = (s.bookings?.[id] || []).filter((e) => book.days.includes(e.date));
    const known = new Map(book.entries.filter((e) => e.mine).map((e) => [e.code, e]));
    if (id === store.bizId) fresh = remote.filter((e) => !known.has(e.code));
    // Phones get bookings without names or numbers: keep the full copy of ones this page made.
    book.entries = book.entries.filter((e) => !e.mine).concat(remote.map((e) => ({ name: "", phone: "", ...known.get(e.code), ...e, mine: true })));
  }
  saveStore();
  return { fresh, settingsChanged };
}

/* ---------- time helpers ---------- */

const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function parseIso(iso) { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); }
function weekdayName(iso) { return parseIso(iso).toLocaleDateString("en-US", { weekday: "long" }); }
function niceDate(iso) { return parseIso(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }); }
function niceTime(t) {
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}${m ? ":" + String(m).padStart(2, "0") : ""} ${h < 12 ? "am" : "pm"}`;
}
function money(n) { return "₹" + Number(n || 0).toLocaleString("en-IN"); }

function openDays(count, b = biz) {
  const days = [];
  const cursor = new Date();
  const last = slotTimes(b).at(-1);
  if (last && slotHasPassed(isoDate(cursor), last)) cursor.setDate(cursor.getDate() + 1); // today is over
  for (let i = 0; days.length < count && i < 30; i++) {
    if (b.workDays.includes(cursor.getDay())) days.push(isoDate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

function slotTimes(b = biz) {
  const out = [];
  const [bs, be] = b.breakStart && b.breakEnd ? [toMin(b.breakStart), toMin(b.breakEnd)] : [-1, -1];
  for (let m = toMin(b.open); m + SLOT_MINUTES <= toMin(b.close); m += SLOT_MINUTES) {
    if (m >= bs && m < be) continue;
    out.push(fromMin(m));
  }
  return out;
}

function slotHasPassed(iso, time) {
  if (iso !== isoDate(new Date())) return false;
  const slot = new Date();
  slot.setHours(...time.split(":").map(Number), 0, 0);
  return slot.getTime() < Date.now() + 30 * 60 * 1000; // need 30 minutes' notice
}

function isOpenNow(b = biz, when = new Date()) {
  const m = when.getHours() * 60 + when.getMinutes();
  const inBreak = b.breakStart && b.breakEnd && m >= toMin(b.breakStart) && m < toMin(b.breakEnd);
  return b.workDays.includes(when.getDay()) && m >= toMin(b.open) && m < toMin(b.close) && !inBreak;
}

function hoursText(b = biz) {
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const days = b.workDays.length === 7 ? "every day" : names.filter((_, i) => b.workDays.includes(i)).join(", ");
  const closed = names.filter((_, i) => !b.workDays.includes(i));
  let text = `Open ${days}, ${niceTime(b.open)} to ${niceTime(b.close)}`;
  if (b.breakStart && b.breakEnd) text += `, closed from ${niceTime(b.breakStart)} to ${niceTime(b.breakEnd)}`;
  if (closed.length) text += `. Closed on ${closed.join(" and ")}`;
  return text + ".";
}

function hashString(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/* ---------- the business ---------- */

function setBusiness(id) {
  store.bizId = BUSINESS_TEMPLATES[id] ? id : "dental";
  biz = { ...BUSINESS_TEMPLATES[store.bizId], ...(store.overrides[store.bizId] || {}) };
  ensureBook();
  saveStore();
}

function saveOverrides(changes) {
  store.overrides[biz.id] = { ...(store.overrides[biz.id] || {}), ...changes };
  postShared({ kind: "overrides", bizId: biz.id, overrides: store.overrides[biz.id] });
  setBusiness(biz.id);
  rebuildBook(); // hours or capacity may have changed
}

function resetOverrides() {
  delete store.overrides[biz.id];
  postShared({ kind: "overrides", bizId: biz.id, overrides: null });
  setBusiness(biz.id);
  rebuildBook();
}

/* ---------- the appointment book ---------- */
// entry: { date, slots: ["10:00", ...], mine, name, phone, service, price, notes, code, createdAt }

const listeners = [];
function onBookChange(fn) { listeners.push(fn); }
function notifyBook() { saveStore(); listeners.forEach((fn) => fn()); }

function bookData() { return store.books[biz.id]; }

function ensureBook() {
  const current = store.books[biz.id];
  if (!current || current.days[0] !== openDays(1)[0]) rebuildBook(false);
}

// Fresh book for the visible days, seeded with other people's bookings.
// Keeps the caller's own bookings that still fit.
function rebuildBook(notify = true) {
  const days = openDays(DAYS_AHEAD);
  const times = slotTimes();
  const old = store.books[biz.id]?.entries || [];
  const entries = [];
  for (const day of days) {
    for (const time of times) {
      const h = hashString(biz.id + day + time) % 100;
      const busy = Math.floor(biz.capacity * (h < 30 ? 1 : h < 55 ? 0.5 : 0));
      for (let i = 0; i < busy; i++) entries.push({ date: day, slots: [time], mine: false });
    }
  }
  store.books[biz.id] = { days, entries };
  for (const e of old.filter((e) => e.mine && days.includes(e.date))) {
    if (e.slots.every((t) => times.includes(t) && used(e.date, t) < biz.capacity)) entries.push(e);
  }
  if (notify) notifyBook();
}

function used(date, time) {
  return bookData().entries.filter((e) => e.date === date && e.slots.includes(time)).length;
}

function mineAt(date, time) {
  return bookData().entries.find((e) => e.mine && e.date === date && e.slots.includes(time));
}

function findService(name) {
  const q = (name || "").toLowerCase().trim();
  return (
    biz.services.find((s) => s.name.toLowerCase() === q) ||
    biz.services.find((s) => s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase()))
  );
}

function slotsFor(date, start, service) {
  const times = slotTimes();
  const n = Math.max(1, Math.ceil(service.minutes / SLOT_MINUTES));
  const i = times.indexOf(start);
  if (i < 0 || slotHasPassed(date, start)) return null;
  const slots = times.slice(i, i + n);
  if (slots.length < n) return null;
  for (let k = 0; k < n; k++) {
    if (toMin(slots[k]) !== toMin(start) + k * SLOT_MINUTES) return null; // runs into a break
    if (used(date, slots[k]) >= biz.capacity) return null;
  }
  return slots;
}

function freeStarts(date, service) {
  return slotTimes().filter((t) => slotsFor(date, t, service));
}

function dateProblem(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return "Date must look like 2026-12-04.";
  if (!bookData().days.includes(iso)) {
    if (!biz.workDays.includes(parseIso(iso).getDay())) return `${biz.name} is closed on ${weekdayName(iso)}s.`;
    return `Bookings are only open for these dates: ${bookData().days.join(", ")}.`;
  }
  return null;
}

function serviceProblem() {
  return { error: "Unknown service.", services: biz.services.map((s) => s.name) };
}

/* ---------- tools the model can call ---------- */
// BLOCKING: the model waits for the answer before it speaks (fine in MINIMAL thinking mode).

const toolEvents = []; // listeners for "booked" / "cancelled", used by the page
function onToolEvent(fn) { toolEvents.push(fn); }
function emitTool(type, data) { toolEvents.forEach((fn) => fn(type, data)); }

function tool(name, description, properties, required, run) {
  const t = new FunctionCallDefinition(name, description, { type: "object", properties }, required, "BLOCKING");
  t.functionToCall = run;
  return t;
}

function createTools() {
  return [
    tool("list_services", "Lists every service with its duration and price. Use it when the caller asks what is offered or what something costs.", {}, [], () => ({
      services: biz.services.map((s) => ({ name: s.name, minutes: s.minutes, price_rupees: s.price, ...(biz.priceNote && { price_is: biz.priceNote }) })),
    })),

    tool(
      "check_availability",
      "Lists the start times on one date when the given service fits. Always call this before offering times.",
      {
        date: { type: "string", description: "YYYY-MM-DD" },
        service: { type: "string", description: "Service name exactly as list_services gives it" },
      },
      ["date", "service"],
      ({ date, service }) => {
        const problem = dateProblem(date);
        if (problem) return { error: problem };
        const svc = findService(service);
        if (!svc) return serviceProblem(service);
        const free = freeStarts(date, svc);
        return { date, weekday: weekdayName(date), service: svc.name, minutes: svc.minutes, free_start_times: free, note: free.length ? "" : "Fully booked for this service." };
      }
    ),

    tool(
      "book_appointment",
      "Books one appointment. Only call after the caller has confirmed the details you read back.",
      {
        date: { type: "string", description: "YYYY-MM-DD" },
        time: { type: "string", description: "24-hour start time from the free list, such as 14:00" },
        service: { type: "string", description: "Service name exactly as listed" },
        customer_name: { type: "string", description: "The caller's full name" },
        phone: { type: "string", description: "The caller's phone number" },
        notes: { type: "string", description: "Anything extra: guests, car model, preferred stylist, occasion" },
      },
      ["date", "time", "service", "customer_name", "phone"],
      ({ date, time, service, customer_name, phone, notes = "" }) => {
        const problem = dateProblem(date);
        if (problem) return { error: problem };
        const svc = findService(service);
        if (!svc) return serviceProblem(service);
        const slots = slotsFor(date, time, svc);
        if (!slots) return { error: "That time is not available for this service.", free_start_times: freeStarts(date, svc) };
        const prefix = biz.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
        const code = `${prefix}-${String(hashString(date + time + customer_name + Date.now()) % 10000).padStart(4, "0")}`;
        const entry = { date, slots, mine: true, name: customer_name, phone, service: svc.name, minutes: svc.minutes, price: svc.price, notes, code, createdAt: Date.now() };
        bookData().entries.push(entry);
        postShared({ kind: "book", bizId: biz.id, entry });
        notifyBook();
        emitTool("booked", entry);
        return { booked: true, confirmation_code: code, date, weekday: weekdayName(date), time, service: svc.name, price_rupees: svc.price, customer_name };
      }
    ),

    tool(
      "find_booking",
      "Finds the caller's existing bookings by name or phone. Use before cancelling or rescheduling.",
      { name_or_phone: { type: "string", description: "Name or phone the booking is under" } },
      ["name_or_phone"],
      ({ name_or_phone }) => {
        const q = (name_or_phone || "").toLowerCase().replace(/\s+/g, "");
        const digits = q.replace(/\D/g, "");
        const found = bookData().entries.filter(
          (e) =>
            e.mine && q &&
            (e.name.toLowerCase().replace(/\s+/g, "").includes(q) || (digits.length >= 4 && (e.phone || "").replace(/\D/g, "").includes(digits)))
        );
        return found.length
          ? { bookings: found.map((e) => ({ date: e.date, weekday: weekdayName(e.date), time: e.slots[0], service: e.service, name: e.name, code: e.code })) }
          : { bookings: [], note: "No bookings found." };
      }
    ),

    tool(
      "cancel_appointment",
      "Cancels a booking made through this front desk. When rescheduling, only call it after the new time is booked.",
      {
        date: { type: "string", description: "YYYY-MM-DD" },
        time: { type: "string", description: "24-hour start time" },
        customer_name: { type: "string", description: "Name the booking is under" },
      },
      ["date", "time", "customer_name"],
      ({ date, time, customer_name }) => {
        const entries = bookData().entries;
        const i = entries.findIndex(
          (e) => e.mine && e.date === date && e.slots[0] === time && e.name.trim().toLowerCase() === (customer_name || "").trim().toLowerCase()
        );
        if (i < 0) return { error: "No booking found under that name at that time." };
        const [entry] = entries.splice(i, 1);
        postShared({ kind: "cancel", bizId: biz.id, code: entry.code });
        notifyBook();
        emitTool("cancelled", entry);
        return { cancelled: true, date, time, customer_name };
      }
    ),

    tool(
      "end_call",
      "Hangs up the phone. Call it right after your one-sentence goodbye, once the caller has nothing else. Say nothing after it.",
      { reason: { type: "string", description: "Why the call is ending, such as booked, question answered, caller said goodbye" } },
      [],
      ({ reason = "" } = {}) => {
        emitTool("end_call", { reason });
        return { ending: true, note: "The line closes after your goodbye finishes playing. Do not speak again." };
      }
    ),

    tool(
      "business_info",
      "Looks up facts about the business. Never guess these.",
      { topic: { type: "string", description: "One of: hours, location, payment, policies, faqs, emergency" } },
      ["topic"],
      ({ topic }) => {
        const facts = { hours: hoursText(), location: biz.location, payment: biz.payment, policies: biz.policies, faqs: biz.faqs, emergency: biz.emergency };
        const key = (topic || "").toLowerCase().trim();
        return facts[key] ? { topic: key, info: facts[key] } : { error: "No information on that topic.", available_topics: Object.keys(facts) };
      }
    ),
  ];
}

/* ---------- system prompt ---------- */

function languageRule(lang) {
  if (!lang || lang === "auto") return "Greet in English. If the caller speaks another language, switch to it for the rest of the call.";
  const name = LANGUAGES[lang];
  return `Speak ${name} for the whole call, starting with your greeting. Say dates, times and prices naturally in ${name}. Only switch if the caller clearly asks for another language.`;
}

function buildSystemPrompt(lang = store.lang) {
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const bookable = bookData().days.map((d) => `${weekdayName(d)} ${d}`).join(", ");
  return `You are the AI receptionist for ${biz.name}, a ${biz.kind.toLowerCase()}. You are on a phone call, so this is a spoken conversation.

Opening: greet the caller warmly, say you are ${biz.name}'s AI assistant and that the call is transcribed for the ${biz.kind.toLowerCase()}'s records, and ask how you can help.

Language: ${languageRule(lang)}

What you can do: book, cancel and reschedule ${biz.bookingNoun}s, and answer questions about services, prices, hours, location, payment and policies. To reschedule, use find_booking, book the new time first, and cancel the old one only after that succeeds.

How to speak:
- Keep every reply to one or two short sentences. Ask one question at a time.
- Sound warm and unhurried. Say dates naturally, like "Tuesday the ninth", and prices in rupees.

How to book:
1. Find out which service the ${biz.customerNoun} wants and which day suits them. Use list_services if unsure. Never invent services or prices.
2. Call check_availability for that date and service before offering any time. Offer at most three times.
3. Collect the caller's full name and phone number. ${biz.extraAsk}
4. Read back the service, day, time and name, and wait for a clear yes.
5. Call book_appointment. Tell the caller it is confirmed, give the confirmation code, and mention they will get a WhatsApp confirmation. Ask if there is anything else.

Ending the call: when the caller has nothing else, or says goodbye or thanks you to finish, give a warm one-sentence goodbye and call end_call in that same turn, right after the goodbye. Saying goodbye without calling end_call leaves the caller stuck on the line.
If a tool returns an error, explain it simply and offer the alternatives it gives. Tool arguments: dates as YYYY-MM-DD, service names exactly as listed.

Facts about the business: always use business_info or list_services. Do not invent anything.

Limits: ${biz.limits}

Today is ${today}. Bookable dates: ${bookable}.`;
}

setBusiness(store.bizId);

if (typeof module !== "undefined") {
  module.exports = { store, applyShared, setBusiness, createTools, freeStarts, slotTimes, bookData, findService, buildSystemPrompt, saveOverrides, getBiz: () => biz };
}
