/**
 * Business templates. Everything the receptionist knows about a business lives
 * here: switching template turns the same booking engine into a different
 * front desk. Owners can override any field from the Settings panel.
 *
 * Times are 24-hour "HH:MM". workDays uses JS day numbers (0 = Sunday).
 * capacity = how many bookings one slot can hold (chairs, stylists, tables, bays).
 */

const BUSINESS_TEMPLATES = {
  dental: {
    id: "dental",
    kind: "Dental clinic",
    name: "Greenleaf Family Dental",
    // brand = colour fields, accent = text/marks on the page, soft = second colour, bandInk = text on the brand band
    palette: { brand: "#00a86b", accent: { light: "#00704a", dark: "#3ddc97" }, soft: "#ffd6e0", bandInk: "#04140d" },
    icon: "M7 3C4.5 3 3 5 3 7.5c0 3 1.5 4.5 2 7 .5 3 1 6.5 2.5 6.5S9.5 18 10 16c.4-1.5 1-2 2-2s1.6.5 2 2c.5 2 1 5 2.5 5S18.5 17.5 19 14.5c.5-2.5 2-4 2-7C21 5 19.5 3 17 3c-2 0-3 1-5 1S9 3 7 3z",
    bookingNoun: "appointment",
    customerNoun: "patient",
    capacityLabel: "dental chairs",
    open: "10:00", close: "17:00", breakStart: "13:00", breakEnd: "14:00",
    workDays: [1, 2, 3, 4, 5],
    capacity: 1,
    services: [
      { name: "Check-up & cleaning", minutes: 60, price: 800 },
      { name: "Filling", minutes: 60, price: 1200 },
      { name: "Root canal (first sitting)", minutes: 120, price: 4500 },
      { name: "Teeth whitening", minutes: 60, price: 6000 },
      { name: "Child check-up", minutes: 30, price: 500 },
      { name: "Emergency visit", minutes: 30, price: 1000 },
    ],
    extraAsk: "",
    location: "12 Garden Road, near the central library. Free parking behind the building.",
    payment: "Cash, UPI and all cards. Insurance claims supported for major providers.",
    policies: "Please arrive 10 minutes early. Cancel at least 4 hours before to avoid a 200 rupee fee.",
    faqs: "Do you treat children? Yes, from age 3.\nIs whitening safe? Yes, done by a dentist after a check-up.",
    emergency: "For severe pain, swelling or bleeding after hours, call the emergency line on 040 5550 0123.",
    limits: "Never give medical advice or diagnoses. For heavy bleeding, swelling that affects breathing or severe pain, tell the caller to call emergency services or the clinic's emergency line right away.",
    tryLines: ["I'd like a cleaning tomorrow afternoon.", "How much does whitening cost?"],
  },

  salon: {
    id: "salon",
    kind: "Salon & spa",
    name: "Lotus Salon & Spa",
    palette: { brand: "#7a1f5c", accent: { light: "#7a1f5c", dark: "#f08fc6" }, soft: "#f9dbe7", bandInk: "#ffffff" },
    icon: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12",
    bookingNoun: "appointment",
    customerNoun: "client",
    capacityLabel: "stylists",
    open: "10:00", close: "20:00", breakStart: "", breakEnd: "",
    workDays: [0, 2, 3, 4, 5, 6],
    capacity: 2,
    services: [
      { name: "Haircut & styling", minutes: 60, price: 600 },
      { name: "Hair colour", minutes: 120, price: 2200 },
      { name: "Facial", minutes: 60, price: 1500 },
      { name: "Manicure & pedicure", minutes: 60, price: 900 },
      { name: "Head massage", minutes: 30, price: 400 },
      { name: "Bridal makeup", minutes: 180, price: 12000 },
    ],
    extraAsk: "Ask if they have a preferred stylist and note it.",
    location: "2nd floor, Orchid Mall, Banjara Hills. Valet parking at the mall entrance.",
    payment: "Cash, UPI and cards. Bridal bookings need a 25% advance.",
    policies: "Arrive 5 minutes early. Late arrivals over 15 minutes may need to be rescheduled.",
    faqs: "Do you use organic products? Yes, we offer an organic range on request.\nDo you do men's grooming? Yes, haircuts, beard styling and facials.",
    emergency: "For allergic reactions to a treatment, seek medical help and call the manager on 040 5550 0456.",
    limits: "Do not promise specific results for treatments. Recommend a free consultation for colour or bridal services.",
    tryLines: ["Can I book a haircut this Saturday evening?", "What does bridal makeup cost?"],
  },

  restaurant: {
    id: "restaurant",
    kind: "Restaurant",
    name: "Spice Route Kitchen",
    palette: { brand: "#c8361d", accent: { light: "#b02c15", dark: "#ff8a6b" }, soft: "#ffd27a", bandInk: "#ffffff" },
    icon: "M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2M7 2v20M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3zm0 0v7",
    bookingNoun: "table reservation",
    customerNoun: "guest",
    capacityLabel: "tables",
    open: "12:00", close: "23:00", breakStart: "15:00", breakEnd: "19:00",
    workDays: [0, 1, 2, 3, 4, 5, 6],
    capacity: 4,
    priceNote: "avg. bill",
    services: [
      { name: "Table for 2", minutes: 90, price: 1500 },
      { name: "Table for 4", minutes: 90, price: 3000 },
      { name: "Table for 6 to 8", minutes: 120, price: 5500 },
      { name: "Private dining room", minutes: 180, price: 12000 },
    ],
    extraAsk: "Ask for the number of guests and pick the matching table. Ask about any occasion or dietary needs and put them in notes.",
    location: "45 Jubilee Hills Road No. 10, opposite the park. Valet parking available.",
    payment: "Cash, UPI and cards. Private dining needs a 2,000 rupee deposit.",
    policies: "Tables are held for 15 minutes. Groups over 8 should call the manager.",
    faqs: "Do you have vegan options? Yes, marked on the menu.\nIs there live music? Friday and Saturday from 8 pm.\nDo you allow outside cake? Yes, with a small plating charge.",
    emergency: "For anything urgent about an existing booking, call the manager on 040 5550 0789.",
    limits: "Do not promise specific tables or window seats; say you will add a request in the notes.",
    tryLines: ["Table for four tonight at eight?", "Do you have vegan food?"],
  },

  car: {
    id: "car",
    kind: "Car service centre",
    name: "TurboFix Car Care",
    palette: { brand: "#1d4ed8", accent: { light: "#1d4ed8", dark: "#86a8ff" }, soft: "#ffd400", bandInk: "#ffffff" },
    icon: "M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9L18 10l-2.7-3.6A2 2 0 0 0 13.7 6H7.3a2 2 0 0 0-1.6.8L3 10.5l-.4.5c-.4.4-.6.9-.6 1.4V16c0 .6.4 1 1 1h2M9 17h6M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    bookingNoun: "service booking",
    customerNoun: "customer",
    capacityLabel: "service bays",
    open: "09:00", close: "18:00", breakStart: "", breakEnd: "",
    workDays: [1, 2, 3, 4, 5, 6],
    capacity: 2,
    services: [
      { name: "General service", minutes: 180, price: 3500 },
      { name: "Oil & filter change", minutes: 60, price: 1500 },
      { name: "AC check & gas top-up", minutes: 60, price: 1200 },
      { name: "Wheel alignment & balancing", minutes: 60, price: 800 },
      { name: "Wash & polish", minutes: 120, price: 900 },
      { name: "Breakdown inspection", minutes: 60, price: 500 },
    ],
    extraAsk: "Ask for the car's make and model and put it in notes.",
    location: "Plot 7, Industrial Estate, Kukatpally. Free pick-up and drop within 5 km.",
    payment: "Cash, UPI and cards. Estimates shared on WhatsApp before any extra work.",
    policies: "Drop the car at the booked time. We call before doing anything outside the booked service.",
    faqs: "Do you service all brands? Yes, all Indian and most imported brands.\nIs there a pick-up service? Free within 5 km, 200 rupees beyond.",
    emergency: "For a breakdown on the road, call the 24-hour helpline on 040 5550 0999.",
    limits: "Do not diagnose faults over the phone. Suggest a breakdown inspection instead.",
    tryLines: ["I need a general service on Monday morning.", "Do you do pick-up?"],
  },
};

// Voice names tested with a real call to gemini-4-live on 5 Dec 2026. All cost the same.
const VOICES = ["Fola", "Kore", "Puck", "Charon", "Aoede", "Fenrir", "Leda", "Orus", "Zephyr", "Achernar", "Sulafat", "Gacrux", "Despina", "Algieba"];

const LANGUAGES = {
  auto: "Auto (match the caller)",
  en: "English",
  hi: "Hindi",
  te: "Telugu",
  ta: "Tamil",
  kn: "Kannada",
  ml: "Malayalam",
  mr: "Marathi",
  bn: "Bengali",
  gu: "Gujarati",
  pa: "Punjabi",
  ur: "Urdu",
  or: "Odia",
};

if (typeof module !== "undefined") module.exports = { BUSINESS_TEMPLATES, LANGUAGES, VOICES };
