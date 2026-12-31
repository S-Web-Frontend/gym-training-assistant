'use strict';
/* All state and rules, without the page, so they can be tested alone (tests/web_test.js).
   Same rules as app/…/Model.kt. Everything lives in one object that is stored after each change. */
var BREAKS = false; // the break screen after a set. Off since 2026-12-30 (the user does not need it yet); true brings it back
var UNDO = 5000, GUARD = 1000, HOLD_SEND = 500, MAX_TRIES = 5, LIGHT = 'Light day';
// Real weights of the machines in the user's gym, from photos and logged sets. Not listed: buttons of 2.5 and 0.5 kg.
var CABLE = [13, 21, 29, 37, 45, 53, 61, 69, 77, 85, 93, 101], STACKS = { 'lat pulldown': CABLE, 'seated row': CABLE };

var Times = { // the Sheet uses India time everywhere
  stamp: function (ms) { var x = new Date(ms + 19800000).toISOString(); return x.slice(0, 10) + ' ' + x.slice(11, 19); },
  date: function (ms) { return Times.stamp(ms).slice(0, 10); },
  parse: function (s) { var v = Date.parse(String(s).replace(' ', 'T') + '+05:30'); return isNaN(v) ? null : v; },
  clock: function (hhmm) {
    var m = /^(\d\d?):(\d\d)/.exec(hhmm || ''); if (!m) return hhmm || '';
    return (m[1] % 12 || 12) + ':' + m[2] + (m[1] < 12 ? ' am' : ' pm');
  },
  at: function (date) { return new Date(date + 'T00:00:00Z'); },
  day: function (date) { return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Times.at(date).getUTCDay()]; },
  longDay: function (date) {
    var d = Times.at(date);
    return Times.day(date) + ' ' + d.getUTCDate() + ' ' + 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[d.getUTCMonth()];
  }
};

function num(o, k) { return o && typeof o[k] === 'number' ? o[k] : null; }
function same(a, b) { return String(a).toLowerCase() === String(b).toLowerCase(); }
function copy(o) { return JSON.parse(JSON.stringify(o)); }
function isTimed(label) { return /^(seconds|minutes)/.test(label || ''); }
function isLight(o) { return String(o.note || '').indexOf(LIGHT) === 0; }
function isWeights(i) { return num(i, 'weight') !== null || i.weight_label === 'seconds'; }
function isTreadmill(name) { return /^treadmill/i.test(name); }
function found(re, text) { var m = re.exec(text || ''); return m ? +m[1] : null; }
function setsIn(i) { return num(i, 'sets') || 1; }

function Model(j) { this.j = j || {}; }
Model.prototype = {
  get s() { return this.j.session || null; },
  get today() { return this.j.today || {}; },
  get outbox() { return this.j.outbox || (this.j.outbox = []); },
  get failed() { return this.j.failed || (this.j.failed = []); },

  // ---- screens ----
  startedUntil: function () { return !this.s || this.s.adopted ? 0 : this.s.start + UNDO; },
  screen: function (now) {
    var s = this.s;
    if (s) return now < this.startedUntil() ? 'STARTED' : s.type === 'mma' ? 'MMA' : BREAKS && now < (s.restUntil || 0) && this.current() ? 'BREAK' : 'GYM';
    return this.j.done && now < this.j.done.until ? 'DONE' : 'IDLE';
  },

  // ---- taps ----
  /** True when the tap was used. A second tap right after a change is ignored. */
  tap: function (action, now) {
    var screen = this.screen(now), s = this.s, self = this;
    var auto = [this.startedUntil(), (s && s.undoUntil) || 0, (s && s.restUntil) || 0, (this.j.done && this.j.done.until) || 0, this.j.changed || 0];
    if (auto.some(function (t) { return now - t >= 0 && now - t < GUARD; })) return false;
    var gym = screen === 'GYM' || screen === 'BREAK';
    var used = {
      START: function () { return screen === 'IDLE' && self.start(now); },
      UNDO_START: function () { return screen === 'STARTED' && self.undoStart(now); },
      SWITCH: function () { return screen === 'STARTED' && self.switchType(now); },
      SET_DONE: function () { return screen === 'GYM' && self.addSet(now, false); },
      TIMER_START: function () { return screen === 'GYM' && self.timerStart(now); },
      TIMER_END: function () { return screen === 'GYM' && self.timerEnd(now); },
      TIMER_CANCEL: function () { if (screen !== 'GYM' || !s.timer) return false; self.clear(s); self.j.changed = now; return true; },
      LATER: function () { return gym && self.later(now); },
      UNDO_SET: function () { return gym && self.undoSet(now); },
      BREAK_OVER: function () { if (screen !== 'BREAK') return false; s.restUntil = 0; self.j.changed = now; return true; },
      FINISH: function () { return !!s && self.finish(now); },
      UNDO_FINISH: function () { return screen === 'DONE' && self.undoFinish(now); }
    }[action]();
    if (used) this.bump();
    return used;
  },
  bump: function () { this.j.rev = (this.j.rev || 0) + 1; },

  start: function (now) {
    var date = Times.date(now), plan = this.planFor(date), planned = (plan[0] && plan[0].type) || '';
    var next = (this.today.next || [])[0];
    var type = [planned, next && next.type].filter(function (t) { return t === 'gym' || t === 'mma'; })[0] || 'gym';
    var s = this.j.session = { id: 'w-' + Times.stamp(now).replace(/\D/g, ''), type: type, start: now, place: 'finding', planned: planned,
      sets: [], cardio: this.cardioDay(date), last: this.today.last_results || {} };
    s.items = this.arrange(s, this.gymPlan(date));
    delete this.j.done;
    this.j.changed = now;
    this.sendSession(now, { type: type, date: date, start: Times.stamp(now), planned: planned, source: 'web' }, now + UNDO + HOLD_SEND);
    return true;
  },
  undoStart: function (now) {
    var key = 's:' + this.s.id;
    this.j.outbox = this.outbox.filter(function (o) { return o.key !== key; });
    delete this.j.session;
    this.j.changed = now;
    return true;
  },
  switchType: function (now) { this.setType(this.s.type === 'gym' ? 'mma' : 'gym', now); this.s.manual = true; return true; },
  setType: function (type, now) { this.s.type = type; this.sendSession(now, { type: type }, 0); },

  /** One step of weight, reps, speed or incline. A machine with known weights goes to its next real one; else `size` kg. */
  step: function (what, dir, size) {
    var n = this.current(), v; if (!n) return false;
    if (what === 'weight') {
      if (n.weight === null) return false;
      if (n.stack) { v = n.stack.filter(function (w) { return dir > 0 ? w > n.weight : w < n.weight; }); if (!v.length) return false; v = dir > 0 ? v[0] : v[v.length - 1]; }
      else v = n.weight + dir * (size || 2.5);
    } else if (n.tread && what === 'speed') v = n.tread.speed + dir * 0.5;
    else if (n.tread && what === 'incline') v = n.tread.incline + dir;
    else v = Math.max(1, n.reps + dir * (n.hold && !/^minutes/.test(n.label) ? 5 : 1));
    return this.put(what, Math.max(0, v));
  },
  put: function (what, value) {
    var n = this.current(), s = this.s, max = { speed: 25, incline: 20 }[what] || 999;
    if (!n || typeof value !== 'number' || !isFinite(value) || value < 0 || value > max || (what === 'weight' && n.weight === null) || (max < 999 && !n.tread)) return false;
    s[what] = what === 'reps' ? Math.max(1, Math.round(value)) : Math.round(value * 100) / 100;
    var t = n.timer;
    if (what === 'incline' && t) { // while walking the highest one counts; after END the number shown is the highest one
      if (t.end) { t.high = s.incline; t.low = Math.min(t.low, t.high); } else { t.low = Math.min(t.low, s.incline); t.high = Math.max(t.high, s.incline); }
    }
    this.bump(); return true;
  },

  // ---- timer of one timed exercise. Only times are stored, so it goes on while the phone is off ----
  timerStart: function (now) {
    var n = this.current(); if (!n || !n.hold || (n.timer && !n.timer.end)) return false;
    var i = n.tread ? n.tread.incline : 0;
    if (n.timer) i = n.timer.low; // timed again
    delete this.s.reps; if (n.tread) this.s.incline = i;
    this.s.timer = { exercise: n.exercise, set: n.set, start: now, low: i, high: i };
    this.j.changed = now; return true;
  },
  /** Fills in the time. "each side": one timer runs for both sides, so half of it counts for each. */
  timerEnd: function (now) {
    var n = this.current(), t = n && n.timer; if (!t || t.end) return false;
    t.end = now;
    var sec = (now - t.start) / 1000, v = /^minutes/.test(n.label) ? sec / 60 : /each side/.test(n.label) ? sec / 2 : sec;
    this.s.reps = Math.min(999, Math.max(1, Math.round(v)));
    if (n.tread) this.s.incline = t.high;
    this.j.changed = now; return true;
  },
  /** Going on to something else or finishing: what was timed is saved, not lost. */
  settle: function (now) {
    var n = this.current(); if (!n || !n.timer) return;
    if (!n.timer.end) this.timerEnd(now);
    this.addSet(now, false);
  },
  /** Forgets the numbers entered for the set that is on the screen. */
  clear: function (s) { ['weight', 'reps', 'speed', 'incline', 'timer'].forEach(function (k) { delete s[k]; }); },

  addSet: function (now, skipped, n) {
    var cur = this.current(); n = n || cur; if (!n) return false;
    var s = this.s, row = { exercise: n.exercise, set: n.set };
    if (n.note.indexOf(LIGHT) === 0) row.note = LIGHT;
    if (skipped) row.skipped = 'yes';
    else { row.skipped = ''; row.reps = n.reps; row.weight_label = n.label; if (n.weight !== null) row.weight = n.weight; if (n.tread) row.note = (row.note ? row.note + '. ' : '') + n.tread.text; }
    // A set that was skipped before and is done now takes the place of the skipped row, here and in the Sheet.
    var isIt = function (r) { return same(r.exercise, n.exercise) && r.set === n.set; };
    var before = s.sets.filter(isIt)[0];
    s.sets = s.sets.filter(function (r) { return !isIt(r); }).concat([row]);
    if (before) s.undoRow = before; else delete s.undoRow;
    if (skipped) s.unskip = (s.unskip || []).filter(function (x) { return x !== n.exercise.toLowerCase(); });
    var key = 'e:' + s.id + '|' + n.exercise + '|' + n.set;
    this.sendSet(key, row, now, now + UNDO + HOLD_SEND);
    delete s.undoInput;
    if (cur && cur.exercise === n.exercise) { if (!skipped && n.hold) s.undoInput = copy({ speed: s.speed, incline: s.incline, timer: s.timer }); this.clear(s); }
    s.undoKey = key; s.undoUntil = now + UNDO; s.undoName = skipped ? 'Undo skip' : 'Undo set';
    if (!skipped) { s.restTotal = n.rest * 1000; s.restUntil = BREAKS && this.current() ? now + s.restTotal : 0; } // a skip leaves a running break alone
    this.j.changed = now;
    return true;
  },
  sendSet: function (key, row, now, notBefore) {
    var o = { exercise: row.exercise, set: row.set, session_id: this.s.id, date: Times.date(this.s.start), source: 'web' };
    ['note', 'skipped', 'reps', 'weight_label', 'weight'].forEach(function (k) { if (k in row) o[k] = row[k]; });
    this.send(key, 'Exercises', o, now, notBefore);
  },
  undoName: function (now) { return this.s && now < (this.s.undoUntil || 0) ? this.s.undoName : null; },
  undoSet: function (now) {
    var s = this.s; if (!this.undoName(now)) return false;
    var key = s.undoKey, removed = s.sets.pop();
    this.j.outbox = this.outbox.filter(function (o) { return o.key !== key; });
    if (s.undoRow) { // it was skipped before: skipped again, but still the one to do now
      s.sets.push(s.undoRow); this.sendSet(key, s.undoRow, now, 0);
      s.unskip = (s.unskip || []).concat([removed.exercise.toLowerCase()]); delete s.undoRow;
    }
    this.clear(s);
    if (removed.skipped !== 'yes') {
      Object.assign(s, s.undoInput || {});
      if (num(removed, 'weight') !== null) s.weight = removed.weight;
      if (num(removed, 'reps') !== null) s.reps = removed.reps;
      s.restUntil = 0;
    }
    s.undoUntil = 0;
    this.j.changed = now;
    return true;
  },
  /** The page is being left: what was tapped counts, so it can be sent now. */
  endUndo: function (now) {
    if (this.screen(now) === 'STARTED') return;
    if (this.s) this.s.undoUntil = 0;
    this.outbox.forEach(function (o) { o.notBefore = 0; });
  },

  finish: function (now) {
    this.settle(now);
    var s = this.s; s.undoUntil = 0; s.restUntil = 0;
    var i = this.improvement(s);
    this.j.done = { session: s, finish: now, until: now + UNDO, minutes: Math.round((now - s.start) / 60000), improved: i[0], compared: i[1] };
    this.sendSession(now, { finish: Times.stamp(now) }, 0);
    delete this.j.session;
    this.j.changed = now;
    return true;
  },
  undoFinish: function (now) {
    this.j.session = this.j.done.session; delete this.j.done;
    this.j.changed = now;
    this.sendSession(now, { finish: '', status: 'open' }, 0);
    return true;
  },

  // ---- gym ----
  planFor: function (date) {
    var t = this.today;
    return [t.plan || [], t.next || []].filter(function (r) { return r[0] && r[0].date === date; })[0] || [];
  },
  /** Planned as a gym day without weights. */
  cardioDay: function (date) {
    var p = this.planFor(date);
    return !!p[0] && p[0].type === 'gym' && p.every(function (r) { return !r.exercise; });
  },
  /** Today's exercises, or the next gym day's when today has none. */
  gymPlan: function (date) {
    if (this.cardioDay(date)) return [];
    return [this.planFor(date), this.today.plan || [], this.today.next || []].map(function (r) { return r.filter(function (x) { return x.exercise; }); })
      .filter(function (r) { return r.length; })[0] || [];
  },
  setsOf: function (s, name) { return s.sets.filter(function (r) { return same(r.exercise, name); }); },
  current: function () {
    var s = this.s; if (!s) return null;
    for (var i = 0; i < s.items.length; i++) { var n = this.nowFor(s, s.items[i]); if (n) return n; }
    return null;
  },
  setToDo: function (s, item) {
    var mine = this.setsOf(s, item.exercise), skipped = mine.some(function (r) { return r.skipped === 'yes'; });
    if (skipped && (s.unskip || []).indexOf(item.exercise.toLowerCase()) < 0) return null;
    var done = mine.filter(function (r) { return r.skipped !== 'yes'; }).map(function (r) { return r.set; });
    for (var i = 1; i <= setsIn(item); i++) if (done.indexOf(i) < 0) return i;
    return null;
  },
  /** The next set of one exercise, or null when it is done or skipped. */
  nowFor: function (s, item) {
    var no = this.setToDo(s, item); if (!no) return null;
    var mine = this.setsOf(s, item.exercise).filter(function (r) { return r.skipped !== 'yes'; });
    var label = item.weight_label || '', hold = isTimed(label), fixed = hold && label !== 'seconds'; // stretches and cardio do not grow by themselves
    var last = (s.last && s.last[item.exercise]) || [], light = isLight(item), afterLight = last.some(isLight);
    var prev = last.filter(function (r) { return r.set === no; })[0] || last[last.length - 1] || null;
    var weight = hold ? null : num(s, 'weight') !== null ? s.weight : mine.length && num(mine[mine.length - 1], 'weight') !== null ? mine[mine.length - 1].weight : num(item, 'weight');
    var plan = num(item, 'reps') || 10, lastReps = num(prev, 'reps');
    var target = fixed || light || afterLight || lastReps === null || (!hold && num(prev, 'weight') !== weight) ? plan
      : hold ? lastReps + 5 : Math.min(lastReps + 1, Math.max(12, plan));
    var unit = hold ? ' ' + label : '', aim = 'Aim for ' + target + unit;
    // Say what was lifted with this weight, when there is such a set.
    var shown = last.filter(function (r) { return num(r, 'weight') === weight; }).pop() || prev;
    var info = fixed ? aim : light ? 'Light day. ' + aim : afterLight ? 'Last time was a light day. ' + aim
      : lastReps === null ? (weight === 0 ? 'First time. Set the weight, aim for ' + target : 'First time. ' + aim)
      : 'Last time ' + (num(shown, 'weight') !== null ? shown.weight + ' kg, ' : '') + shown.reps + (hold ? unit : ' reps') + '. ' + aim;
    var t = s.timer && same(s.timer.exercise, item.exercise) && s.timer.set === no ? s.timer : null, tread = null;
    if (isTreadmill(item.exercise)) { // speed and incline are kept in the note of the set: "5 km/h, incline 0 to 12"
      var before = String((prev && prev.note) || ''), one = function (k, re, first) { var v = num(s, k); if (v === null) v = found(re, before); return v === null ? first : v; };
      tread = { speed: one('speed', /([\d.]+) km\/h/, 5), incline: one('incline', /incline (\d+(?:\.\d+)?)/, 0) };
      tread.text = tread.speed + ' km/h, incline ' + (t && t.low < t.high ? t.low + ' to ' + t.high : t ? t.high : tread.incline);
      if (lastReps !== null && !light) info = 'Last time ' + lastReps + unit + (before ? ', ' + before : '') + '. ' + aim;
    }
    return { timer: t, tread: tread, stack: STACKS[item.exercise.toLowerCase()] || null, exercise: item.exercise, set: no, sets: setsIn(item), weight: weight, reps: num(s, 'reps') !== null ? s.reps : target, hold: hold, label: label,
      rest: num(item, 'rest_sec') === null ? 90 : item.rest_sec, info: info, note: String(item.note || '') };
  },

  // ---- the order of this session ----
  /** The plan with this session's changes: own order, added exercises, extra sets. The Plan in the Sheet stays as it is. */
  arrange: function (s, plan) {
    var p = this.parts(plan), at = function (l, name) { return l.findIndex(function (x) { return same(x.exercise, name); }); };
    var all = plan.map(function (i) { var c = copy(i); c.part = p.warm.indexOf(i) >= 0 ? 'warm' : p.weights.indexOf(i) >= 0 ? 'weights' : 'end'; return c; });
    all = all.concat((s.extra || []).filter(function (x) { return at(all, x.exercise) < 0; }).map(copy));
    all.forEach(function (i) { var m = (s.more || {})[i.exercise.toLowerCase()]; if (m) i.sets = setsIn(i) + m; });
    if (!s.order) return all;
    var sorted = s.order.map(function (n) { return all[at(all, n)]; }).filter(Boolean);
    // An exercise added to the plan in chat meanwhile goes behind the one before it in the plan.
    all.forEach(function (i, k) { if (sorted.indexOf(i) < 0) sorted.splice(k ? sorted.indexOf(all[k - 1]) + 1 : 0, 0, i); });
    return sorted;
  },
  reorder: function (s, items) { s.items = items; s.order = items.map(function (i) { return i.exercise; }); },
  moved: function (s, now) { this.clear(s); s.undoUntil = 0; this.j.changed = now; return true; },
  open: function (s) { var self = this; return s.items.filter(function (i) { return self.setToDo(s, i); }); },
  canDoLater: function () { return !!this.s && this.open(this.s).length > 1; },
  /** The machine is busy: to the end of its part (warm-up or weights). Already last there: to the very end. */
  later: function (now) {
    var s = this.s, open = this.open(s), item = open.shift(); if (!open.length) return false;
    var behind = open.filter(function (i) { return i.part === item.part; }).pop() || open[open.length - 1];
    var items = s.items.filter(function (i) { return i !== item; });
    items.splice(items.indexOf(behind) + 1, 0, item);
    this.reorder(s, items);
    return this.moved(s, now);
  },
  itemOf: function (s, names) { return s.items.filter(function (i) { return names.some(function (n) { return same(n, i.exercise); }); })[0] || null; },
  /** What the exercise page can offer: start, now, todo, skipped, done, new, or '' for nothing. */
  offer: function (names, now) {
    var s = this.s; if (!s) return this.screen(now) === 'IDLE' ? 'start' : '';
    if (s.type !== 'gym') return '';
    var item = this.itemOf(s, names); if (!item) return 'new';
    var cur = this.current();
    if (cur && cur.exercise === item.exercise) return 'now';
    if (this.setToDo(s, item)) return 'todo';
    return this.setsOf(s, item.exercise).some(function (r) { return r.skipped === 'yes'; }) ? 'skipped' : 'done';
  },
  /** Makes an exercise the one to do now. After it the order goes on as before. Starts a session when none runs. */
  doNow: function (names, group, now) {
    if (!this.s) {
      if (this.screen(now) !== 'IDLE' || !this.start(now)) return false;
      if (this.s.type !== 'gym') { this.setType('gym', now); this.s.manual = true; }
    }
    var s = this.s, self = this; if (s.type !== 'gym') return false;
    this.settle(now);
    var item = this.itemOf(s, names);
    if (!item) { item = this.extra(names, group); s.extra = (s.extra || []).concat([copy(item)]); }
    var low = item.exercise.toLowerCase();
    if (!this.setToDo(s, item)) {
      if (this.setsOf(s, low).some(function (r) { return r.skipped === 'yes'; })) s.unskip = (s.unskip || []).concat([low]);
      if (!this.setToDo(s, item)) { s.more = s.more || {}; s.more[low] = (s.more[low] || 0) + 1; item.sets = setsIn(item) + 1; } // all done: one more set
    }
    var rest = s.items.filter(function (i) { return !same(i.exercise, low); }), at = rest.findIndex(function (i) { return self.setToDo(s, i); });
    rest.splice(at < 0 ? rest.length : at, 0, item);
    this.reorder(s, rest);
    this.bump();
    return this.moved(s, now);
  },
  /** Not today. It stays in the Plan and comes back on its next day. */
  skipToday: function (names, now) {
    var s = this.s, item = s && this.itemOf(s, names), n = item && this.nowFor(s, item);
    if (!n || !this.addSet(now, true, n)) return false;
    this.bump(); return true;
  },
  /** Not in this session's plan: as planned on another day, else as last time, else a simple start. */
  extra: function (names, group) {
    var is = function (n) { return names.some(function (x) { return same(x, n); }); }, t = this.today;
    var planned = (t.plan || []).concat(t.next || []).filter(function (r) { return r.exercise && is(r.exercise); })[0], i;
    if (planned) { i = copy(planned); i.extra = true; i.part = isWeights(i) ? 'weights' : 'end'; return i; }
    var known = Object.keys(t.last_results || {}).filter(is)[0], last = known ? t.last_results[known].slice(-1)[0] : null;
    i = { exercise: known || names[0], extra: true };
    var fill = function (sets, reps, rest, label, weight) { i.sets = sets; i.reps = reps; i.rest_sec = rest; i.weight_label = label || ''; if (weight !== undefined) i.weight = weight; };
    if (group === 'Stretching') fill(1, 20, 0, is("Child's pose") ? 'seconds, both sides together' : 'seconds each side');
    else if (is('Jumping jacks')) fill(1, 50, 30);
    else if (group === 'Warm-up and cardio') fill(1, 10, 0, 'minutes');
    else if (is('Plank')) fill(2, 20, 60, 'seconds');
    else if (names.some(function (n) { return /push-up/i.test(n); })) fill(2, 10, 60);
    else fill(2, 10, 90, last ? last.weight_label : /dumbbell/i.test(i.exercise) ? 'each' : '', num(last, 'weight') || 0);
    i.part = isWeights(i) ? 'weights' : 'end';
    return i;
  },
  /** Every exercise of the session in its order, with Done, Now, Next, Skipped or how far. */
  sessionList: function () {
    var s = this.s, self = this; if (!s || s.type !== 'gym') return null;
    var open = this.open(s);
    return s.items.map(function (i) {
      var mine = self.setsOf(s, i.exercise), done = mine.filter(function (r) { return r.skipped !== 'yes'; }).length;
      return { name: i.exercise, part: i.part, amount: self.amount(i), state: i === open[0] ? 'Now' : i === open[1] ? 'Next'
        : open.indexOf(i) >= 0 ? (done ? done + ' of ' + setsIn(i) : '') : done < mine.length ? 'Skipped' : 'Done' };
    });
  },
  /** Warm-up = everything before the first weights exercise. End = everything without weight after it. */
  parts: function (items) {
    var by = function (p) { return items.filter(function (i) { return i.part === p; }); };
    if (items.some(function (i) { return i.part; })) return { warm: by('warm'), weights: by('weights'), end: by('end') };
    var first = items.findIndex(isWeights); if (first < 0) first = items.length;
    var rest = items.slice(first);
    return { warm: items.slice(0, first), weights: rest.filter(isWeights), end: rest.filter(function (i) { return !isWeights(i); }) };
  },
  doneToday: function (now) { var l = this.today.last_session; return !this.s && !!l && l.date === Times.date(now); },
  /** The plan of today, or of the next training day once today is done or free. */
  planList: function (now) {
    var date = Times.date(now), self = this, real = function (r) { return r.filter(function (x) { return x.exercise; }); };
    var mine = this.doneToday(now) ? [] : real(this.planFor(date));
    var rows = mine.length ? mine : real(this.today.next || []).filter(function (r) { return r.date > date; });
    if (!rows.length) return null;
    var p = this.parts(rows), list = [];
    ['warm', 'weights', 'end'].forEach(function (k) { p[k].forEach(function (i) { list.push({ name: i.exercise, part: k, amount: self.amount(i), state: '' }); }); });
    return { today: mine.length > 0, date: rows[0].date, time: rows[0].time || '', rows: list };
  },
  amount: function (i) {
    var l = i.weight_label || '', w = num(i, 'weight'), r = num(i, 'reps');
    if (w !== null) return w + ' kg' + (l === 'each' ? ' each' : '');
    return r === null ? '' : (setsIn(i) > 1 ? setsIn(i) + ' × ' : '') + r + (/^minutes/.test(l) ? ' min' : /^seconds/.test(l) ? ' sec' : '');
  },
  /** Lifts better than last time, and lifts that could be compared at all. */
  improvement: function (s) {
    var better = 0, compared = 0, self = this, seen = {};
    s.items.filter(function (i) { return isWeights(i) && !isLight(i); }).forEach(function (i) {
      if (seen[i.exercise]) return; seen[i.exercise] = 1;
      var mine = self.setsOf(s, i.exercise).filter(function (r) { return r.skipped !== 'yes'; }), last = (s.last && s.last[i.exercise]) || [];
      if (!mine.length || !last.length || last.some(isLight)) return;
      compared++;
      var best = function (rows) {
        var w = Math.max.apply(null, rows.map(function (r) { return num(r, 'weight') || 0; }));
        return [w, rows.filter(function (r) { return (num(r, 'weight') || 0) === w; }).reduce(function (a, r) { return a + (num(r, 'reps') || 0); }, 0)];
      }, a = best(mine), b = best(last);
      if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) better++;
    });
    return [better, compared];
  },

  // ---- place: one check for one session, after START ----
  position: function (id, lat, lng, accuracy, now) {
    var run = this.s && this.s.id === id, s = run ? this.s : this.j.done && this.j.done.session.id === id ? this.j.done.session : null;
    if (!s || (s.place !== 'finding' && s.place !== 'none')) return;
    var near = lat === null || accuracy > 300 ? [] : (this.today.places || []).map(function (p) { return [p, metres(lat, lng, p.lat || 0, p.lng || 0)]; })
      .filter(function (x) { return x[1] <= (num(x[0], 'radius_m') || 150) + Math.min(accuracy, 50); }).sort(function (a, b) { return a[1] - b[1]; });
    var place = near[0] && near[0][0];
    s.place = place ? place.name : 'none';
    var row = { place: place ? place.name : 'not confirmed' };
    if (run && place && !s.manual && (place.type === 'gym' || place.type === 'mma') && place.type !== s.type && !s.sets.length) {
      s.type = row.type = place.type; this.j.changed = now;
    }
    this.sendSession(now, row, 0, id);
    this.bump();
  },
  placeText: function () {
    var s = this.s;
    return !s ? '' : s.place === 'finding' ? 'Finding place…' : !s.place || s.place === 'none' || s.place === 'not confirmed' ? 'Place not confirmed' : s.type === 'mma' ? 'MMA centre found' : 'Gym found';
  },

  // ---- outbox: entries wait here until the Sheet has them ----
  sendSession: function (now, row, notBefore, id) { row.id = id || this.s.id; this.send('s:' + row.id, 'Sessions', row, now, notBefore); },
  send: function (key, tab, row, now, notBefore) {
    row.at = Times.stamp(now);
    var w = this.outbox.filter(function (o) { return o.key === key; })[0];
    if (w) { Object.assign(w.row, row); w.ver++; return; }
    this.outbox.push({ key: key, tab: tab, row: row, notBefore: notBefore, ver: 0 });
  },
  /** First entry, if its undo time has passed. Order is always kept. */
  nextToSend: function (now) { var o = this.outbox[0]; return o && o.notBefore <= now ? copy(o) : null; },
  /** Records the Sheet's answer. An entry refused 5 times is set aside so it cannot block the others. */
  sent: function (op, error) {
    var i = this.outbox.findIndex(function (o) { return o.key === op.key; }), o = this.outbox[i]; if (!o) return;
    if (!error) { if (o.ver === op.ver) this.outbox.splice(i, 1); return; }
    o.tries = (o.tries || 0) + 1; o.error = error;
    if (o.tries >= MAX_TRIES) this.failed.push(this.outbox.splice(i, 1)[0]);
  },

  // ---- what the Sheet says ----
  /** Takes over changes made in chat. Skipped while something here is newer than the answer. */
  fromSheet: function (b, revAsked, now) {
    this.j.today = b; this.j.todayAt = now;
    if ((this.j.rev || 0) !== revAsked || this.outbox.length) return;
    var d = this.j.done, o = b.open_session, s = this.s, start = o && Times.parse(o.start);
    if (d && (!b.last_session || b.last_session.id !== d.session.id)) { delete this.j.done; this.j.changed = now; } // deleted or changed in chat
    if (s && (!o || o.id !== s.id)) { delete this.j.session; this.j.changed = now; s = null; }
    if (!o || !start) return;
    if (!s) {
      if (now - start < 0 || now - start > 6 * 3600000 || this.failed.some(function (f) { return f.key === 's:' + o.id; })) return;
      s = this.j.session = { id: o.id, adopted: true, planned: o.planned, place: o.place || 'none', sets: [] };
      s.items = this.arrange(s, this.gymPlan(Times.date(start)));
      delete this.j.done; this.j.changed = now;
    }
    s.type = o.type === 'mma' ? 'mma' : 'gym'; s.start = start; s.sets = b.open_sets || []; s.last = b.last_results || {};
    var own = s.items.filter(function (i) { return !i.extra; })[0];
    var plan = this.planFor(own ? own.date : Times.date(start)).filter(function (r) { return r.exercise; });
    if (plan.length) s.items = this.arrange(s, plan);
  },

  doneText: function () {
    var d = this.j.done, s = d && d.session; if (!s) return '';
    if (s.type !== 'gym') return 'Class done';
    var names = s.sets.filter(function (r) { return r.skipped !== 'yes'; }).map(function (r) { return r.exercise.toLowerCase(); });
    if (!names.length) return 'No sets logged';
    var p = this.parts(s.items), low = function (i) { return i.exercise.toLowerCase(); };
    var warm = p.warm.filter(function (i) { return names.indexOf(low(i)) >= 0; }).length, easy = p.warm.concat(p.end).map(low);
    if (!p.weights.length && p.warm.length) return warm + ' of ' + p.warm.length + ' steps done';
    var n = names.filter(function (x) { return easy.indexOf(x) < 0; }).length;
    return (!p.warm.length ? '' : warm === p.warm.length ? 'Warm-up done, ' : 'Warm-up ' + warm + ' of ' + p.warm.length + ', ') + n + ' weight ' + (n === 1 ? 'set' : 'sets') +
      (d.improved ? '\n' + d.improved + (d.improved === 1 ? ' lift' : ' lifts') + ' improved' : '');
  }
};

function metres(a, b, c, d) {
  var r = Math.PI / 180, h = Math.pow(Math.sin((c - a) * r / 2), 2) + Math.cos(a * r) * Math.cos(c * r) * Math.pow(Math.sin((d - b) * r / 2), 2);
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
