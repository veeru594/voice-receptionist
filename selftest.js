// Quick check of the booking engine for every business template: node selftest.js
const assert = require("assert");

global.FunctionCallDefinition = class {
  constructor(name, description, parameters, required, behavior) { Object.assign(this, { name, description, parameters, required, behavior }); }
};
Object.assign(global, require("./frontend/businesses.js"));
const engine = require("./frontend/receptionist.js");

for (const id of Object.keys(BUSINESS_TEMPLATES)) {
  engine.setBusiness(id);
  const biz = engine.getBiz();
  const tools = Object.fromEntries(engine.createTools().map((t) => [t.name, t.functionToCall]));
  const day = engine.bookData().days.at(-1); // last day: never "already passed"
  const svc = biz.services[0];

  const avail = tools.check_availability({ date: day, service: svc.name });
  assert(!avail.error, `${id}: ${avail.error}`);
  assert(avail.free_start_times.length, `${id}: no free times on ${day}`);
  const time = avail.free_start_times[0];

  const booked = tools.book_appointment({ date: day, time, service: svc.name.toLowerCase(), customer_name: "Asha Rao", phone: "98765 43210" });
  assert(booked.booked, `${id}: booking failed ${JSON.stringify(booked)}`);
  assert.equal(tools.find_booking({ name_or_phone: "43210" }).bookings.length, 1, `${id}: find by phone`);

  // fill the slot to capacity: the next booking at that time must fail
  for (let i = 1; i < biz.capacity; i++) tools.book_appointment({ date: day, time, service: svc.name, customer_name: "Filler " + i, phone: "1" });
  assert(tools.book_appointment({ date: day, time, service: svc.name, customer_name: "Late", phone: "2" }).error, `${id}: overbooked`);

  assert(tools.cancel_appointment({ date: day, time, customer_name: "asha rao" }).cancelled, `${id}: cancel`);
  assert(tools.check_availability({ date: "2020-01-01", service: svc.name }).error, `${id}: old date accepted`);
  assert(tools.check_availability({ date: day, service: "Skydiving" }).error, `${id}: unknown service accepted`);
  assert(engine.buildSystemPrompt("hi").includes("Speak Hindi"), `${id}: language rule`);
  assert(tools.end_call({ reason: "booked" }).ending, `${id}: end_call`);
  assert(engine.buildSystemPrompt().includes("end_call"), `${id}: prompt tells the AI to hang up`);
  console.log(`ok  ${id.padEnd(10)} ${engine.slotTimes().length} slots/day, capacity ${biz.capacity}, booked ${time} on ${day}`);
}

// A phone gets bookings without names: slots stay taken, and its own bookings keep their details.
engine.setBusiness("dental");
const day = engine.bookData().days.at(-1);
const tools = Object.fromEntries(engine.createTools().map((t) => [t.name, t.functionToCall]));
const [t1, t2] = tools.check_availability({ date: day, service: "Filling" }).free_start_times;
const own = tools.book_appointment({ date: day, time: t1, service: "Filling", customer_name: "Own Caller", phone: "99999 11111" });
const redacted = [{ date: day, slots: [t1], code: own.confirmation_code, service: "Filling" }, { date: day, slots: [t2], code: "XX-0001", service: "Filling" }];
engine.applyShared({ rev: 1, overrides: {}, bookings: { dental: redacted } });
assert.equal(tools.find_booking({ name_or_phone: "Own Caller" }).bookings.length, 1, "own booking lost its name");
assert(!tools.check_availability({ date: day, service: "Filling" }).free_start_times.includes(t2), "someone else's slot shown free");
assert.equal(tools.find_booking({ name_or_phone: "11111" }).bookings.length, 1, "redacted booking matched a search");
console.log("ok  phone view keeps slots taken without names");
