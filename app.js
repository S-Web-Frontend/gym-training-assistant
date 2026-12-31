'use strict';
(function () {
  var app = document.getElementById('app'), store = localStorage, m = load(), moves = [], editing = null, warmOpen = false, shown = '', message = '';
  var bar = h('header'), stage = h('div', { className: 'stage' }), foot = h('footer'), body = null, seen = {}, move = '', lastDepth = 0;
  var scrolls = {}, syncing = false, again = false, online = true, updateReady = false, lock = null, lastRead = 0;

  // ---- storage: written at every tap, so nothing is lost when the phone closes the page ----
  function load() { try { return new Model(JSON.parse(store.getItem('model') || '{}')); } catch (e) { return new Model(); } }
  function save() { try { store.setItem('model', JSON.stringify(m.j)); } catch (e) { message = 'This phone cannot store entries. Free some space.'; } }
  function conf() { try { return JSON.parse(store.getItem('connection') || 'null'); } catch (e) { return null; } }

  // ---- small helpers. Text from the Sheet is always text, never markup ----
  function h(tag, o) {
    var svg = tag === 'svg' || tag === 'circle', el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    Object.keys(o || {}).forEach(function (k) {
      if (k === 'click') el.addEventListener('click', o[k]); else if (k in el && !svg && k !== 'list') el[k] = o[k]; else el.setAttribute(k, o[k]);
    });
    for (var i = 2; i < arguments.length; i++) [].concat(arguments[i]).forEach(function (c) { if (c !== null && c !== undefined && c !== '') el.append(c); });
    return el;
  }
  function btn(name, click, cls) { return h('button', { className: cls || '', type: 'button', click: click }, name); }
  function p(text, cls) { return h('p', { className: cls || '' }, text); }
  function grow() { return h('div', { className: 'grow' }); }
  function two(n) { return String(n).padStart(2, '0'); }
  function clock(ms) { var s = Math.max(0, Math.floor(ms / 1000)), x = Math.floor(s / 3600); return (x ? x + ':' + two(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ':' + two(s % 60); }
  function plain(s) { return s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }
  function find(name) { var w = plain(name); return moves.filter(function (x) { return [x.title].concat(x.names).some(function (n) { return plain(n) === w; }); })[0] || null; }

  // ---- pages: the phone's Back button works, and a list keeps its position ----
  function here() { var x = location.hash.slice(1); return x.indexOf('ex/') === 0 ? ['ex', decodeURIComponent(x.slice(3))] : [/^(list|other|info)$/.test(x) ? x : 'home']; }
  function open(hash) { scrolls[depth()] = body.scrollTop; history.pushState({ d: depth() + 1 }, '', '#' + hash); lastDepth = depth(); delete scrolls[lastDepth]; move = 'up'; render(0); }
  function depth() { return (history.state && history.state.d) || 0; }
  function home() { if (depth()) history.go(-depth()); else { history.replaceState({ d: 0 }, '', location.pathname); render(0); } }
  function back() { if (depth()) history.back(); else home(); }
  addEventListener('popstate', function () { editing = null; move = depth() < lastDepth ? 'right' : 'up'; lastDepth = depth(); render(scrolls[depth()] || 0); });

  function tap(action) {
    var now = Date.now(); if (!m.tap(action, now)) return;
    editing = null; save(); move = action === 'FINISH' ? 'fade' : /^UNDO/.test(action) ? 'right' : 'left';
    if (action === 'START') locate();
    after();
  }
  function change(f) { if (f(Date.now())) { save(); after(); return true; } return false; }
  function after() { render(); setTimeout(sync, UNDO + HOLD_SEND + 100); sync(); }

  // ---- screens ----
  function render(scroll) {
    var page = here(), kids;
    if (!conf()) kids = connect();
    else if (page[0] === 'list') kids = list();
    else if (page[0] === 'other') kids = other();
    else if (page[0] === 'info') kids = info();
    else if (page[0] === 'ex') kids = exercise(page[1]);
    else kids = { IDLE: idle, STARTED: started, GYM: gym, BREAK: rest, MMA: mma, DONE: done }[m.screen(Date.now())]();
    lay(kids.filter(Boolean), page, scroll);
    shown = key(); second();
    var i = body.querySelector('.step input'); if (i) { i.focus(); i.select(); }
    awake();
  }
  /** Top and bottom stay where they are; only the middle scrolls and moves. The first item is the top, what follows grow() is the bottom. */
  function lay(kids, page, scroll) {
    if (!stage.parentNode) app.replaceChildren(bar, stage, foot);
    var cut = kids.findIndex(function (k) { return k.className === 'grow'; }), act = kids.findIndex(function (k) { return k.className === 'act'; });
    var end = cut < 0 ? kids.length : cut, n = page[0] === 'home' && conf() ? m.current() : null, now = Date.now();
    var next = { id: !conf() ? 'connect' : page[0] === 'home' ? m.screen(now) + '|' + (n ? n.exercise : '') : location.hash, set: n ? n.set : 0 };
    bar.replaceChildren.apply(bar, kids.slice(0, act + 1 || 1));
    foot.replaceChildren.apply(foot, kids.slice(end + 1));
    var middle = kids.slice(act + 1 || 1, end), same = body && seen.id === next.id, how = move || (/^(DONE|IDLE)/.test(next.id) ? 'fade' : 'left');
    var y = scroll !== undefined ? scroll : same ? body.scrollTop : 0, old = body, ms = 200;
    move = '';
    var play = function (el, frames, time) { return el.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches ? el.animate(frames, { duration: time, easing: 'ease-out' }) : null; };
    if (same) { // the same page with new numbers: no movement, and one that is running goes on
      body.replaceChildren.apply(body, middle);
      if (seen.set !== next.set) body.querySelectorAll('.sn, .n').forEach(function (e) { play(e, [{ opacity: 0 }, { opacity: 1 }], 150); });
    } else {
      body = h('section', { id: 'body' }); body.append.apply(body, middle);
      [].slice.call(stage.children).forEach(function (e) { if (e !== old) e.remove(); });
      stage.append(body);
      var from = how === 'left' ? 100 : -100, out = null;
      if (old && (how === 'left' || how === 'right')) {
        old.id = ''; old.inert = true;
        out = play(old, [{ transform: 'none' }, { transform: 'translateX(' + -from + '%)' }], ms);
        play(body, [{ transform: 'translateX(' + from + '%)' }, { transform: 'none' }], ms);
      } else if (old) play(body, how === 'up' ? [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }] : [{ opacity: 0 }, { opacity: 1 }], ms);
      if (out) { out.onfinish = out.oncancel = function () { old.remove(); }; } else if (old) old.remove();
    }
    seen = next;
    app.classList.toggle('typing', !!editing);
    fit(); body.scrollTop = y;
  }
  /** The height that is really visible. Some phones report a page height that goes under their own bars. */
  function fit() {
    var v = Math.floor(Math.min(innerHeight, window.visualViewport ? visualViewport.height : innerHeight)) + 'px';
    if (app.style.height !== v) app.style.height = v;
    if (body) foot.classList.toggle('more', foot.childElementCount > 0 && body.scrollHeight > body.clientHeight + 1);
  }
  function key() { var n = Date.now(); return [m.screen(n), m.undoName(n), location.hash, m.j.rev, m.s && m.s.place, m.outbox.length + m.failed.length, message, online, m.j.todayAt].join('|'); }
  function top(left, right, start) { return h('div', { className: 'top' }, h('span', { 'data-run': start || (m.s ? m.s.start : '') }, left || ''), right || h('span')); }
  function quiet() { return h('div', { className: 'quiet' }, [].slice.call(arguments)); }
  function finish() { return btn('Finish', function () { tap('FINISH'); }, 'fin'); }
  function all() { return btn('All exercises', function () { open('list'); }); }

  function idle() {
    var now = Date.now(), l = m.planList(now), last = m.today.last_session, wait = m.outbox.length + m.failed.length;
    var note = message || (wait ? wait + ' not sent yet' + (online ? '' : ', no internet') : last ? 'Last session: ' + Times.day(last.date) + (num(last, 'minutes') !== null ? ', ' + last.minutes + ' min' : '') : '');
    var day = l ? (l.today ? 'Today' : 'Next') + ', ' + Times.longDay(l.date) + (l.time ? ', ' + Times.clock(l.time) : '') : '';
    return [top(day), h('h1', {}, m.doneToday(now) ? 'Done for today' : l && l.today ? 'Gym today' : m.j.today ? 'No plan for today' : 'Not loaded yet'),
      note && p(note, 'soft'), h('div', { style: 'height:14px' })].concat(rows(l ? l.rows : []), [grow(), quiet(all()), btn('START', function () { tap('START'); }, 'big')]);
  }
  function started() {
    return [top(''), h('h1', {}, m.s.type === 'mma' ? 'MMA started' : 'Gym started'), p(m.placeText(), 'soft'), grow(),
      btn(m.s.type === 'mma' ? 'Change to gym' : 'Change to MMA', function () { tap('SWITCH'); }, 'line'), btn('Undo start', function () { tap('UNDO_START'); }, 'line')];
  }
  function stepper(what, label, value, unit, fine) {
    if (editing === what) {
      var ok = function () { var v = parseFloat(String(i.value).replace(',', '.')); editing = null; if (!change(function () { return m.put(what, v); })) render(); };
      var i = h('input', { value: value, inputMode: what === 'reps' ? 'numeric' : 'decimal', enterKeyHint: 'done', autocomplete: 'off' });
      i.setAttribute('aria-label', label);
      i.addEventListener('keydown', function (e) { if (e.key === 'Enter') ok(); });
      return [p(label, 'lab'), h('div', { className: 'step' }, i, btn('OK', ok, 'rnd'))];
    }
    var b = function (sign, dir, say, size, cls) { var x = btn(sign, function () { change(function () { return m.step(what, dir, size); }); }, cls || 'rnd'); x.setAttribute('aria-label', say + ' ' + label.toLowerCase()); return x; };
    var n = btn([String(value), unit ? h('small', {}, unit) : ''], function () { editing = what; render(); }, 'n'); n.setAttribute('aria-label', label + ' ' + value + ' ' + unit + ', tap to type');
    if (fine) return [p(label, 'lab'), h('div', { className: 'step fine' }, b('−2.5', -1, 'Less', 2.5), n, b('+2.5', 1, 'More', 2.5), b('−0.5', -1, 'A little less', 0.5, 'half'), b('+0.5', 1, 'A little more', 0.5, 'half'))];
    return [p(label, 'lab'), h('div', { className: 'step' }, b('−', -1, 'Less'), n, b('+', 1, 'More'))];
  }
  function gym() {
    var n = m.current(), undo = m.undoName(Date.now());
    if (!n) {
      var skipped = (m.sessionList() || []).filter(function (x) { return x.state === 'Skipped'; }).length, some = m.s.items.length > 0;
      return [top('0:00', h('span', {}, m.placeText())), h('h1', {}, some ? 'All done' : 'Gym'), p(!some ? (m.s.cardio ? 'Cardio day. Press Finish at the end.' : 'No plan. Choose one from All exercises.') : skipped ? skipped + ' skipped. Open All exercises to go back.' : 'Well done. Press Finish.', 'soft'), grow(),
        quiet(undo && btn(undo, function () { tap('UNDO_SET'); }), all()), btn('FINISH', function () { tap('FINISH'); }, 'big')];
    }
    var min = /^minutes/.test(n.label), note = n.note.indexOf(LIGHT) === 0 ? '' : n.note;
    var t = n.timer, runs = t && !t.end, go = function (name, action, cls) { return btn(name, function () { tap(action); }, cls); };
    var time = runs ? [p('Time', 'lab'), h('div', { className: 'n watch', 'data-run': t.start }), /each side/.test(n.label) && p('Do both sides. Each side gets half of this time.', 'soft mid')].filter(Boolean)
      : stepper('reps', min ? 'Time' : n.hold ? 'Hold' : 'Reps', n.reps, min ? 'min' : n.hold ? 'sec' : '');
    var ready = n.sets > 1 || n.weight !== null ? 'SET DONE' : 'DONE';
    return [top('0:00', finish()), h('h1', {}, n.exercise), n.sets > 1 && p('Set ' + n.set + ' of ' + n.sets, 'sn'), p(n.info, 'soft'), note && p(note, 'soft')]
      .concat(n.weight === null ? [] : stepper('weight', 'Weight', n.weight, n.label === 'each' ? 'kg each' : 'kg', !n.stack), time,
        n.tread ? h('div', { className: 'pair' }, h('div', {}, stepper('speed', 'Speed, km/h', n.tread.speed, '')), h('div', {}, stepper('incline', t && t.end ? 'Highest incline' : 'Incline', n.tread.incline, ''))) : [],
        [grow(), quiet(btn('Photos', function () { open('ex/' + encodeURIComponent(n.exercise)); }),
          undo ? go(undo, 'UNDO_SET') : t ? go('Cancel timer', 'TIMER_CANCEL') : m.canDoLater() ? go('Do later', 'LATER') : null, all()),
        !n.hold ? go(ready, 'SET_DONE', 'big') : runs ? go('END TIMER', 'TIMER_END', 'big')
          : h('div', { className: 'duo' }, t ? [go(ready, 'SET_DONE', 'big'), go('Time again', 'TIMER_START', 'line')] : [go('START TIMER', 'TIMER_START', 'big'), go(n.sets > 1 ? 'Set done' : 'Done', 'SET_DONE', 'line')])]);
  }
  function rest() {
    var n = m.current(), undo = m.undoName(Date.now());
    return [top('0:00', finish()), h('div', { className: 'ring' }, h('svg', { viewBox: '0 0 270 270', 'aria-hidden': 'true' }, h('circle', { cx: 135, cy: 135, r: 118 }), h('circle', { cx: 135, cy: 135, r: 118, class: 'run' })), h('div', { className: 'time' })),
      h('div', { className: 'mid', style: 'margin-top:28px' }, p('Break. Next:', 'soft'), h('h2', {}, n.exercise + (n.sets > 1 ? ', set ' + n.set : '')), p((n.weight === null ? '' : n.weight + ' kg, ') + n.reps + (/^minutes/.test(n.label) ? ' min' : n.hold ? ' sec' : ' reps'), 'soft')),
      grow(), quiet(undo && btn(undo, function () { tap('UNDO_SET'); }), all()), btn('START NEXT SET', function () { tap('BREAK_OVER'); }, 'big')];
  }
  function mma() { return [top(''), h('h1', {}, 'MMA class'), p(m.placeText(), 'soft'), h('div', { className: 'ring' }, h('div', { className: 'time', 'data-run': m.s.start })), grow(), btn('FINISH', function () { tap('FINISH'); }, 'big')]; }
  function done() { var d = m.j.done; var undo = btn(['Undo finish ', h('span', { 'data-left': d.until })], function () { tap('UNDO_FINISH'); }, 'line'); undo.setAttribute('aria-label', 'Undo finish');
    return [top('', null, d.session.start), /* runs on while undo is possible; the saved time is when Finish was pressed */ h('h1', {}, d.minutes + ' min'), p(m.doneText(), 'pre'), grow(), undo]; }

  /** Warm-up is one line that opens. */
  function rows(l) {
    var warm = l.filter(function (x) { return x.part === 'warm'; }), other = l.filter(function (x) { return x.part !== 'warm'; }), out = [];
    var one = function (x, sub) {
      var over = x.state === 'Done' || x.state === 'Skipped', b = btn([h('span', {}, x.name), h('span', { className: x.state === 'Done' ? 'tick' : '' }, x.state === 'Done' ? '✓' : x.state === 'Now' || over ? x.state : x.state || x.amount)], function () { open('ex/' + encodeURIComponent(x.name)); }, 'row' + (sub ? ' sub' : '') + (over ? ' over' : '') + (x.state === 'Now' ? ' now' : ''));
      if (x.state === 'Done') b.setAttribute('aria-label', x.name + ', done');
      return b;
    };
    if (warm.length > 1) {
      var ready = warm.filter(function (x) { return x.state === 'Done'; }).length, left = warm.some(function (x) { return x.state !== 'Done' && x.state !== 'Skipped'; }), isNow = warm.some(function (x) { return x.state === 'Now'; });
      var b = btn([h('span', {}, 'Warm-up'), h('span', { className: left ? '' : 'tick' }, !left ? '✓' : ready ? ready + ' of ' + warm.length : warm.length + ' parts')], function () { warmOpen = !warmOpen; render(); }, 'row' + (left ? '' : ' over') + (isNow && !warmOpen ? ' now' : ''));
      b.setAttribute('aria-expanded', warmOpen); out.push(b);
      if (warmOpen) warm.forEach(function (x) { out.push(one(x, true)); });
    } else other = l;
    return out.concat(other.map(function (x) { return one(x); }));
  }
  function list() {
    var l = m.sessionList(), plan = l ? null : m.planList(Date.now());
    return [h('div', { className: 'top' }, btn('← Back', back)), h('h1', {}, l ? 'This session' : plan ? (plan.today ? 'Today' : Times.longDay(plan.date)) : 'All exercises')]
      .concat(rows(l || (plan ? plan.rows : [])), [h('div', { className: 'cut' }), btn([h('span', {}, 'Other exercises'), h('span', {}, '›')], function () { open('other'); }, 'row'), btn([h('span', {}, 'App and connection'), h('span', {}, '›')], function () { open('info'); }, 'row'),
        grow(), m.s && m.screen(Date.now()) !== 'STARTED' ? btn('Finish session', function () { tap('FINISH'); home(); }, 'line') : null]);
  }
  function other() {
    var out = [h('div', { className: 'top' }, btn('← Back', back)), h('h1', {}, 'All exercises')], group = '', box;
    moves.filter(function (x) { return x.group; }).forEach(function (x) {
      if (x.group !== group) {
        group = x.group;
        out.push(h('h3', { className: 'gr' }, group, h('small', {}, String(moves.filter(function (y) { return y.group === group; }).length))), box = h('div', { className: 'card' }));
      }
      box.append(btn([h('span', {}, x.title), h('span', {}, '›')], function () { open('ex/' + encodeURIComponent(x.title)); }, 'row'));
    });
    return out;
  }
  function exercise(name) {
    var x = find(name), names = [name].concat(x ? x.names.concat(x.title) : []), group = x ? x.group : '', o = m.offer(names, Date.now());
    var out = [h('div', { className: 'top' }, btn('← Back', back)), h('h1', {}, x ? x.title : name)];
    var go = function () { var fresh = !m.s; if (change(function (now) { return m.doNow(names, group, now); })) { if (fresh) locate(); home(); } };
    var main = o === 'start' ? btn('START WITH THIS', go, 'big') : o === 'done' ? btn('ONE MORE SET', go, 'big') : o === 'todo' || o === 'skipped' || o === 'new' ? btn('DO THIS NOW', go, 'big') : o === 'now' ? btn('BACK TO THE SET', home, 'big') : null;
    var skip = o === 'now' || o === 'todo' ? btn('Skip today', function () { if (change(function (now) { return m.skipToday(names, now); })) back(); }, 'line') : null;
    if (main) out.push(h('div', { className: 'act' }, main, skip));
    var pic = function (f, alt) { return h('img', { src: 'guide/' + f, alt: alt, loading: 'lazy' }); };
    var item = m.s && m.itemOf(m.s, names); if (item && item.note) out.push(p(item.note, 'warn'));
    if (!x) out.push(p('No photo yet. Ask in chat to add one.', 'soft'));
    else {
      out.push(h('div', { className: 'pics' }, [x.start, x.end].map(function (t, i) { return h('figure', {}, pic(x.id + '_' + (i + 1) + '.webp', t), h('figcaption', {}, t)); })),
        h('ol', {}, x.steps.map(function (t) { return h('li', {}, t); })), h('h3', {}, 'Muscles'), p('Main (dark red): ' + x.main), x.helps && p('Helps (light red): ' + x.helps));
      var muscles = h('img', { src: 'guide/' + x.id + '_body.webp', alt: 'Muscles used', className: 'wide', loading: 'lazy' }); muscles.addEventListener('error', function () { muscles.remove(); }); out.push(muscles);
      if (x.checks.length) out.push(h('h3', {}, x.checks.length === 1 ? 'Common mistake' : 'Common mistakes'));
      x.checks.forEach(function (q, i) { var c = pic(x.id + '_check' + (i + 1) + '.webp', 'Right and wrong. ' + q); c.className = 'wide'; out.push(c); });
      out.push(p('Stop if you feel sharp pain, or ' + x.stop + '.', 'warn'));
    }
    return out;
  }

  // ---- connection ----
  /** The code is made by bin/connect-code: the Sheet's address and the key, as one text. It stays on this phone. */
  function accept(code) {
    try {
      var c = JSON.parse(atob(String(code).trim().replace(/-/g, '+').replace(/_/g, '/')));
      var good = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(c.url) || (location.hostname === 'localhost' && /^http:\/\/localhost:8765\/exec$/.test(c.url));
      if (!good || !c.key) return false;
      store.setItem('connection', JSON.stringify({ url: c.url, key: c.key })); return true;
    } catch (e) { return false; }
  }
  function connect() {
    var i = h('input', { type: 'password', autocomplete: 'off', id: 'code' }), out = p(message, 'soft');
    var go = function () { if (accept(i.value)) { message = ''; if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); render(0); sync(); } else out.textContent = 'This code is not right. Copy it again.'; };
    return [h('div', { className: 'top' }), h('h1', {}, 'Connect'), p('Paste your connection code once. It stays on this phone.', 'soft'), h('div', { style: 'height:16px' }), h('label', { htmlFor: 'code' }, 'Connection code'), i, out, grow(), btn('CONNECT', go, 'big')];
  }
  function info() {
    var wait = m.outbox.length, f = m.failed;
    return [h('div', { className: 'top' }, btn('← Back', back)), h('h1', {}, 'App and connection'),
      p(message || (online ? 'Connected to the Sheet.' : 'No connection now. Entries are kept and sent later.')), p('Last checked: ' + (m.j.todayAt ? Times.stamp(m.j.todayAt).slice(5, 16) : 'never'), 'soft'), p('Waiting to be sent: ' + wait, 'soft'),
      f.length ? p('Refused by the Sheet: ' + f.map(function (o) { return o.key + ' (' + o.error + ')'; }).join(', '), 'warn') : null, p('Version ' + VERSION, 'soft'), grow(),
      btn('Check now', function () { lastRead = 0; sync(); if (reg) reg.update(); }, 'line'),
      btn('Remove the connection from this phone', function () {
        if (confirm((wait ? wait + ' entries are not in the Sheet yet and will be lost. ' : '') + 'Remove the key and all data of this app from this phone? The Sheet stays as it is.')) { store.removeItem('connection'); store.removeItem('model'); m = load(); home(); render(0); }
      }, 'line')];
  }
  function post(c, body) {
    var stop = new AbortController(), t = setTimeout(function () { stop.abort(); }, 40000); body.key = c.key;
    // text/plain: a browser may send this to the Sheet's script without asking it first.
    return fetch(c.url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body), signal: stop.signal, credentials: 'omit' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).finally(function () { clearTimeout(t); });
  }
  async function sync() {
    var c = conf(); if (!c) return; if (syncing) { again = true; return; }
    syncing = true; var sent = false;
    try {
      for (var op; (op = m.nextToSend(Date.now()));) {
        var a = await post(c, { action: 'save', tab: op.tab, rows: [op.row] });
        if (a.error === 'not allowed') throw new Error('key');
        m.sent(op, a.ok ? null : a.error || 'refused'); save(); sent = true;
        if (!a.ok) break;
      }
      if (sent || Date.now() - lastRead > 300000) {
        var rev = m.j.rev || 0, b = await post(c, { action: 'today' });
        if (b.error === 'not allowed') throw new Error('key');
        if (b.ok) { m.fromSheet(b, rev, Date.now()); save(); lastRead = Date.now(); }
      }
      online = true; message = '';
    } catch (e) { online = false; message = e.message === 'key' ? 'The Sheet does not accept this key. Connect again.' : ''; }
    syncing = false;
    if (shown !== key() && !editing) render();
    if (again) { again = false; sync(); }
  }

  // ---- place: only after START ----
  function locate() {
    var id = m.s && m.s.id, best = null, watch, over = false; if (!id) return;
    var end = function () { if (over) return; over = true; clearTimeout(t); if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      m.position(id, best ? best.latitude : null, best ? best.longitude : null, best ? best.accuracy : 0, Date.now()); save(); if (!editing) render(); sync(); };
    var t = setTimeout(end, 40000);
    if (!navigator.geolocation) return end();
    watch = navigator.geolocation.watchPosition(function (g) { if (!best || g.coords.accuracy < best.accuracy) best = g.coords; if (best.accuracy <= 60) end(); }, function (e) { if (e.code === 1) end(); }, { enableHighAccuracy: true, maximumAge: 30000 });
  }

  // ---- time ----
  function second() {
    var now = Date.now(), s = m.s;
    document.querySelectorAll('[data-run]').forEach(function (e) { var v = +e.getAttribute('data-run'); if (v) e.textContent = clock(now - v); });
    document.querySelectorAll('[data-left]').forEach(function (e) { e.textContent = String(Math.max(1, Math.ceil((+e.getAttribute('data-left') - now) / 1000))); });
    fit();
    var run = body && body.querySelector('.run');
    if (run && s) { var left = Math.max(0, s.restUntil - now), c = 2 * Math.PI * 118; run.setAttribute('stroke-dasharray', c * left / (s.restTotal || 90000) + ' ' + c); body.querySelector('.time').textContent = clock(left + 999); }
  }
  var wasBreak = false;
  setInterval(function () {
    var isBreak = m.screen(Date.now()) === 'BREAK';
    if (wasBreak && !isBreak && m.s && now0(m.s.restUntil) && navigator.vibrate) navigator.vibrate(300); // the break ended by itself
    wasBreak = isBreak;
    if (editing) return;
    if (shown !== key()) render(); else second();
    if (updateReady && (document.hidden || (m.screen(Date.now()) === 'IDLE' && here()[0] === 'home'))) location.reload();
  }, 250);
  function now0(t) { return t && Date.now() - t < 1500; }
  setInterval(function () { if (!document.hidden) sync(); }, 20000);
  function awake() { // the screen stays on during a break only
    var want = m.screen(Date.now()) === 'BREAK' && !document.hidden;
    if (want && !lock && navigator.wakeLock) { lock = navigator.wakeLock.request('screen'); lock.then(function (l) { l.addEventListener('release', function () { lock = null; }); }, function () { lock = null; }); }
    else if (!want && lock) { var l = lock; lock = null; l.then(function (x) { x.release(); }, function () {}); }
  }
  addEventListener('visibilitychange', function () {
    if (document.hidden) { m.endUndo(Date.now()); save(); sync(); } else { lastRead = Math.min(lastRead, Date.now() - 240000); m = load(); render(); sync(); }
  });
  addEventListener('resize', fit); if (window.visualViewport) visualViewport.addEventListener('resize', fit);
  addEventListener('online', function () { sync(); });
  addEventListener('storage', function (e) { if (e.key === 'model') { m = load(); render(); } });

  // ---- start ----
  var VERSION = 'web931fab', reg = null;
  history.scrollRestoration = 'manual';
  var code = /^#connect=(.+)$/.exec(location.hash);
  if (code) { if (!accept(code[1])) message = 'This link is not right.'; history.replaceState({ d: 0 }, '', location.pathname); } // the key does not stay in the address
  else if (!history.state) history.replaceState({ d: 0 }, '', location.pathname);
  render(0);
  fetch('guide/guide.json').then(function (r) { return r.json(); }).then(function (g) { moves = g; render(); }).catch(function () {});
  lastRead = 0; sync();
  if ('serviceWorker' in navigator) {
    var had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () { if (had) updateReady = true; had = true; });
    navigator.serviceWorker.register('sw.js').then(function (r) { reg = r; }).catch(function () {});
  }
})();
