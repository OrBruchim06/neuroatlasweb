'use strict';
/* Resume deck: a curved strip of cards moved by scrolling, and a small swarm of
   cursors that builds each card every time it is opened.
   Without this script the page is a normal vertical resume. */
{
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const root = document.documentElement, main = $('main'), cards = $$('.card'), nav = $('nav'), links = $$('a', nav);
const moving = () => root.classList.contains('motion');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---- 3D pictures ---- */
const viewers = new Map();
for (const fig of $$('[data-model]')) viewers.set(fig.closest('.card'), new Viewer(fig, MODELS[fig.dataset.model]));
/* each tile's reflection: a strip under it that moves with it */
const under = cards.map(c => {
  const u = document.createElement('div'), m = document.createElement('canvas');
  u.className = 'under'; u.setAttribute('aria-hidden', 'true'); u.style.setProperty('--c', getComputedStyle(c).getPropertyValue('--c'));
  u.append(document.createElement('i')); u.firstChild.append(m); main.prepend(u);
  if (viewers.has(c)) viewers.get(c).mirror = m;
  return u;
});
/* only the current card and its neighbours are ever drawn */
const paint = () => cards.forEach((c, i) => { if (Math.abs(i - target) < 2 && !(i === target && (sraf || told))) viewers.get(c)?.ask(); });
Viewer.sliding = () => raf;
/* each model is its own file; the open card's comes first and the rest follow in the background */
const fetched = new Map();
function fetchModel(v) {
  const k = v.fig.dataset.model, M = v.M;
  if (M.parts) return Promise.resolve();
  if (!fetched.has(k)) fetched.set(k, new Promise(ok => {
    const s = document.createElement('script');
    s.src = `js/models/${k}.js?v=${M.v}`; s.onload = ok; s.onerror = () => { M.gone = true; ok(); };
    document.head.append(s);
  }).then(paint));
  return fetched.get(k);
}
/* and is unpacked while nothing else is going on, not in the middle of a slide */
const spare = () => new Promise(ok => window.requestIdleCallback ? requestIdleCallback(ok, { timeout: 4000 }) : setTimeout(ok, 200));
async function fetchRest() {
  const near = [...viewers].sort((a, b) => Math.abs(cards.indexOf(a[0]) - target) - Math.abs(cards.indexOf(b[0]) - target));
  for (const [, v] of near) {
    await fetchModel(v);
    do await spare(); while (raf);
    if (v.M.parts) v.parts;
  }
}

/* ---- deck ---- */
/* if this computer cannot keep up while cards move, switch to a plainer look */
let lite = false, slow = 0;
function pace(ms) {
  if (lite || document.hidden || ms > 250) return;
  slow = slow * .85 + ms * .15;
  if (slow > 36) { lite = true; root.classList.add('lite'); draw(); paint(); }
}
let pos = 0, vel = 0, target = -1, step = 1, raf = 0, last = 0;
/* 3D pictures are drawn on every frame of an ordinary screen, and on every 2nd, 3rd or 4th of a faster
   one: always the same number, so the turning is even */
let hz = 16.7, skip = 0;
function beat(gap) {
  if (gap > 2 && gap < 40) hz = hz * .94 + gap * .06;
  if (++skip < Math.floor(16.7 / hz + .3)) return false;
  skip = 0;
  return true;
}
const wake = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };

/* the tiles stand around the outside of a ring: the open one faces you, its neighbours turn away and fall back */
let ring = 0, turn = 0;
const dims = cards.map(c => { const d = document.createElement('div'); d.className = 'dim'; d.setAttribute('aria-hidden', 'true'); c.append(d); return d; });
function layout() {
  const w = cards[0].offsetWidth, gap = Math.max(16, innerWidth * .018);
  step = w + gap;
  turn = innerWidth < 700 ? 20 : 26;
  ring = step / 2 / Math.tan(turn * Math.PI / 360);
  const h = $('.now>h2'), u = $('.now>ul');
  h.style.setProperty('--tall', u.offsetTop + u.offsetHeight - h.offsetTop + 24 + 'px');
  draw();
}
function draw() {
  const reach = innerWidth > 2300 ? 2.95 : 1.95;
  cards.forEach((c, i) => {
    const d = i - pos, far = Math.abs(d) > reach;
    c.style.visibility = under[i].style.visibility = far ? 'hidden' : 'visible';
    if (far) return;
    c.style.transform = under[i].style.transform = Math.abs(d) < .001 ? 'none'
      : lite ? `translate3d(${(d * step).toFixed(2)}px,0,0)`
      : `translateZ(${-ring.toFixed(1)}px) rotateY(${(d * turn).toFixed(3)}deg) translateZ(${ring.toFixed(1)}px)`;
    dims[i].style.opacity = Math.min(.8, Math.abs(d) * .62).toFixed(3);
    dims[i].classList.toggle('r', d > 0);
  });
}
/* the room takes on the open tile's colour */
const lamps = $$('#light i');
let lamp = 0;
function glow(c) {
  lamps[lamp].classList.remove('on'); lamp ^= 1;
  lamps[lamp].style.setProperty('--l', getComputedStyle(c).getPropertyValue('--a'));
  lamps[lamp].classList.add('on');
}
function tick(now) {
  raf = 0;
  /* critically damped spring: starts softly, settles without overshoot */
  pace(now - last);
  let dt = Math.min(.25, (now - last) / 1000); last = now;
  for (; dt > 0; dt -= .008) { const h = Math.min(.008, dt); vel += ((target - pos) * 120 - vel * 21.9) * h; pos += vel * h; }
  if (Math.abs(target - pos) < .0008 && Math.abs(vel) < .01) { pos = target; vel = 0; }
  draw();
  if (pos !== target) wake(); else prepare();
}
function go(i, jump) {
  i = clamp(i, 0, cards.length - 1);
  const changed = i !== target;
  if (changed) {
    finish();
    target = i;
    const c = cards[i], key = c.dataset.nav || c.id;
    cards.forEach(o => o.classList.toggle('now-on', o === c));
    for (const a of links) {
      const on = a.hash === '#' + key;
      a.classList.toggle('on', on);
      on ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current');
      if (on) nav.scrollTo({ left: a.offsetLeft - innerWidth / 3, behavior: moving() ? 'smooth' : 'auto' });
    }
    try { history.replaceState(null, '', i ? '#' + c.id : location.pathname + location.search); } catch {}
  }
  if (jump || !moving()) { pos = target; vel = 0; draw(); } else wake();
  if (changed) { paint(); build(cards[i]); visited(cards[i]); glow(cards[i]); }
}
/* open the card that holds an id, and the entry itself if it is one */
function show(id, jump) {
  const el = id && document.getElementById(id), card = el && el.closest('.card');
  if (!card) return false;
  go(cards.indexOf(card), jump);
  if (el.tagName === 'DETAILS') {
    el.open = true;
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1400);
    const b = $('.body', card);
    b.scrollTo({ top: el.offsetTop - b.offsetTop - 12 });
  }
  return true;
}

/* one scroll gesture moves one card; a card taller than the screen scrolls first */
const canScroll = dir => {
  const b = $('.body', cards[target]);
  return dir > 0 ? b.scrollTop + b.clientHeight < b.scrollHeight - 2 : b.scrollTop > 1;
};
let lastT = 0, lastAbs = 0, acc = 0, spent = false, lock = 0;
addEventListener('wheel', e => {
  if (e.ctrlKey) return;
  const side = Math.abs(e.deltaX) > Math.abs(e.deltaY), d = (side ? e.deltaX : e.deltaY) * (e.deltaMode ? 32 : 1);
  const abs = Math.abs(d), t = performance.now();
  /* trackpad momentum fades, so a pause or a steady push means a new gesture */
  const fresh = t - lastT > 140 || (abs >= lastAbs && abs >= 50);
  const paused = t - lastT > 140;
  lastT = t; lastAbs = abs;
  if (!side && canScroll(Math.sign(d)) && e.target.closest('.card')) { spent = true; lock = t + 250; return; }
  e.preventDefault();
  if (t < lock && !paused) return;
  if (fresh) { spent = false; acc = 0; }
  if (spent) return;
  acc += d;
  if (Math.abs(acc) > 20) { spent = true; lock = t + 380; go(target + Math.sign(acc)); }
}, { passive: false });

addEventListener('keydown', e => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const k = e.key, to = k === 'ArrowRight' || k === 'PageDown' ? target + 1 : k === 'ArrowLeft' || k === 'PageUp' ? target - 1 : k === 'Home' ? 0 : k === 'End' ? cards.length - 1 : null;
  if (to !== null) { e.preventDefault(); go(to); }
});

/* the four projects, listed under their menu link */
const pbtn = $('#pbtn'), pmenu = $('#pmenu'), picks = $$('a', pmenu);
let pwait = 0, tapped = false, due = false;
function list(open) {
  clearTimeout(pwait); due = false;
  if (open === !pmenu.hidden) return;
  pmenu.hidden = !open; pbtn.setAttribute('aria-expanded', open);
  if (!open) return;
  const r = pbtn.getBoundingClientRect(), w = pmenu.offsetWidth;
  pmenu.style.top = nav.getBoundingClientRect().bottom + 8 + 'px';
  pmenu.style.left = clamp(r.left + r.width / 2 - w / 2, 10, innerWidth - w - 10) + 'px';
  for (const a of picks) a.classList.toggle('on', a.hash === '#' + cards[target]?.id);
}
const soon = (open, ms) => { clearTimeout(pwait); pwait = setTimeout(list, ms, open); };
/* a mouse opens it by pointing; a tap or Enter goes to the projects and opens it there */
for (const el of [pbtn, pmenu]) {
  el.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') soon(true, 90); });
  el.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') soon(false, 260); });
}
pbtn.addEventListener('pointerdown', e => { tapped = e.pointerType !== 'mouse'; });
/* on a phone the menu bar slides to the link first, so the list waits for it to stop */
pbtn.addEventListener('click', () => { const shut = tapped && !pmenu.hidden; due = tapped && !shut; soon(!shut, due ? 200 : 0); });
pmenu.addEventListener('click', () => list(false));
nav.addEventListener('scroll', () => due ? soon(true, 150) : list(false), { passive: true });
document.addEventListener('pointerdown', e => { if (!pmenu.contains(e.target) && !pbtn.contains(e.target)) list(false); });
addEventListener('wheel', () => list(false), { passive: true });
addEventListener('resize', () => list(false));
pbtn.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey && !pmenu.hidden)) { e.preventDefault(); list(true); picks[0].focus(); }
});
pmenu.addEventListener('keydown', e => {
  const i = picks.indexOf(document.activeElement), to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : null;
  if (to !== null) { e.preventDefault(); picks[(to + picks.length) % picks.length].focus(); }
  else if (e.key === 'Tab') { e.preventDefault(); list(false); (e.shiftKey ? pbtn : pbtn.nextElementSibling).focus(); }
});
addEventListener('keydown', e => {
  if (e.key !== 'Escape' || pmenu.hidden) return;
  const back = pmenu.contains(document.activeElement);
  list(false);
  if (back) pbtn.focus();
});

let touch = null;
main.addEventListener('touchstart', e => {
  const p = e.touches[0];
  if (e.target.closest('canvas')) { touch = null; return; }
  touch = e.touches.length > 1 ? null : { x: p.clientX, y: p.clientY, t: performance.now(), base: pos, up: canScroll(-1), down: canScroll(1), axis: '' };
}, { passive: true });
main.addEventListener('touchmove', e => {
  if (!touch) return;
  const p = e.touches[0], dx = p.clientX - touch.x, dy = p.clientY - touch.y;
  if (!touch.axis && Math.hypot(dx, dy) > 8) touch.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
  if (touch.axis !== 'x') return;
  e.preventDefault();
  cancelAnimationFrame(raf); raf = 0; vel = 0;
  pos = clamp(touch.base - dx / step, -.25, cards.length - .75);
  draw();
}, { passive: false });
main.addEventListener('touchend', e => {
  const s = touch; touch = null;
  if (!s || !s.axis) return;
  const p = e.changedTouches[0], dx = p.clientX - s.x, dy = p.clientY - s.y, quick = performance.now() - s.t < 350;
  if (s.axis === 'x') go(target + (Math.abs(dx) > (quick ? 30 : step * .3) ? -Math.sign(dx) : 0));
  else if (Math.abs(dy) > 60 && !(dy < 0 ? s.down : s.up)) go(target - Math.sign(dy));
});
main.addEventListener('touchcancel', () => { if (touch) { touch = null; go(target); } });

main.addEventListener('focusin', e => { const c = e.target.closest('.card'); if (c) go(cards.indexOf(c)); });
document.addEventListener('click', e => {
  const c = e.target.closest('.card'), a = e.target.closest('a[href^="#"]');
  if (c && !c.classList.contains('now-on')) { e.preventDefault(); go(cards.indexOf(c)); }
  else if (a && show(a.hash.slice(1))) e.preventDefault();
});
addEventListener('hashchange', () => show(location.hash.slice(1)));
addEventListener('resize', () => { layout(); paint(); });

/* ---- swarm ---- */
const UNITS = 'header h2,header button,h1,.lead,.links a,.now h2,.now li,figure:not(.scene),.facts>div,.part,.p3,.txt>*,details,.pubs li,.tip,.skills>div,.hours>div,.edu>h3,.edu>p,.edu>h4,.edu>ul';
const swarm = document.createElement('div');
swarm.id = 'swarm'; swarm.setAttribute('aria-hidden', 'true'); document.body.append(swarm);
const agents = [['Axon', 'motor'], ['Dendrite', 'occipital'], ['Synapse', 'parietal'], ['Soma', 'temporal'], ['Glia', 'cerebellum'], ['Myelin', 'frontal'], ['Vesicle', 'brainstem']].map(([name, c]) => {
  swarm.insertAdjacentHTML('beforeend', `<div class="box" style="--a:var(--${c});opacity:0"><i></i></div><div class="cur" style="--a:var(--${c});opacity:0"><svg viewBox="0 0 20 22"><path d="M2 2l16 7.5-7.2 2.3L7.2 19z" fill="currentColor" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><b>${name}</b></div>`);
  const [box, cur] = [...swarm.children].slice(-2);
  return { name, box, cur, x: 0, y: 0, el: null, t: 0 };
});
/* seconds for each move; raise them to slow the swarm down */
const FLY = .26, DRAW = .34, SIZE = .5, DRAG = .5, PICK = .16, TYPE = .6, CARRY = .6, CLICK = .2, MOVE = .42, SPIN = .36;
const SIZED = 'h1,h2,h3';
let missed = false;
let queue = [], left = new Set(), total = 0, sraf = 0, slast = 0;

const clear = el => { el.viewer?.rest(el.part); el.classList.remove('todo'); el.style.opacity = el.style.maskImage = el.style.transform = el.style.transformOrigin = ''; };
const ease = p => p < .5 ? 2 * p * p : 1 - (2 - 2 * p) ** 2 / 2;
const mix = (a, b, p) => a + (b - a) * p;
/* once built, a model keeps turning while its card is open, and some also act out a story */
let told = 0;
function hush() {
  cancelAnimationFrame(told); told = 0;
  const v = viewers.get(cards[target]);
  if (v && STORIES[v.fig.dataset.model]) { v.reset(); v.ask(); $('.tale', v.fig)?.classList.remove('on'); }
}
function tell(card) {
  const v = viewers.get(card);
  if (!v || !moving()) return;
  const S = STORIES[v.fig.dataset.model], say = $('.tale', v.fig), all = say ? $$('li', say) : [];
  let t = 0, was = performance.now(), prev = was;
  v.calm = !!say; v.busy = 0; v.ease(true);
  say?.classList.add('on');
  told = requestAnimationFrame(function play(now) {
    told = requestAnimationFrame(play);
    const due = beat(now - prev); prev = now;
    /* a slow computer keeps most of its time for everything else */
    if (!due || now - was < (lite ? Math.max(30, v.cost * 4) : v.cost > 5 ? v.cost * 3 : 0) - 2) return;
    const dt = Math.min(.2, (now - was) / 1000); t += dt; was = now;
    v.orbit(dt);
    if (S) {
      const at = t % S.length, s = S.steps.findLastIndex(q => at >= q[0]);
      all.forEach((l, i) => l.classList.toggle('on', i === s));
      S.at(v, at);
    } else if (v.busy === Infinity) return; /* being dragged: the drag draws it */
    v.draw(true);
  });
}
function finish() {
  hush();
  for (const a of agents) { drop(a); a.el = null; a.box.style.opacity = a.cur.style.opacity = 0; }
  left.forEach(clear); left.clear();
  $$('.plan').forEach(e => e.remove());
  queue = []; total = 0;
  cards.forEach(c => c.classList.remove('building'));
  cancelAnimationFrame(sraf); sraf = 0;
}
function build(card) {
  /* a card must never stay blank because its build was skipped */
  missed = document.hidden;
  if (!moving() || missed) { $$(UNITS, card).forEach(clear); return; }
  let view = viewers.get(card);
  if (view && !view.M.parts) {
    if (!view.M.gone) { fetchModel(view).then(() => { if (cards[target] === card && !sraf) build(card); }); return; }
    view = null; /* its file did not arrive, so the card does without */
  }
  /* whatever is below the fold is simply there when you scroll to it */
  const fold = $('.body', card).getBoundingClientRect().bottom, all = $$(UNITS, card).filter(el => view || !el.viewer);
  const now = all.filter(el => el.getClientRects().length && el.getBoundingClientRect().top < fold);
  all.forEach(el => { if (!now.includes(el)) clear(el); });
  now.forEach(el => el.classList.add('todo'));
  /* the first of a set of alike neighbours is drawn; the rest are copies of it */
  queue = now.map(el => ({ el, after: el.matches('.part,.p3') && el.closest('figure'), src: el.matches(SIZED + ',.part,.p3') ? null : now.find(o => o !== el && o.parentNode === el.parentNode && o.tagName === el.tagName && now.indexOf(o) < now.indexOf(el)) }));
  now.forEach(el => el.copies = 0);
  /* pictures start as a dashed plan of their parts */
  for (const el of now) if (el.matches('.part')) {
    const svg = el.ownerSVGElement;
    let plan = $('.plan', svg);
    if (!plan) { plan = document.createElementNS(svg.namespaceURI, 'g'); plan.setAttribute('class', 'plan'); svg.prepend(plan); }
    plan.append(el.firstElementChild.cloneNode());
  }
  card.classList.add('building');
  left = new Set(now); total = now.length;
  agents.forEach((a, i) => { const s = i / agents.length * 6.28; a.x = innerWidth * (.5 + .42 * Math.cos(s)); a.y = innerHeight * (.5 + .46 * Math.sin(s)); take(a, card, -i * .05); });
  if (view) { view.held = false; view.glideId = null; view.ease(false); view.yaw = view.M.yaw - 50; view.pitch = view.M.pitch + 8; }
  slast = performance.now(); cancelAnimationFrame(sraf);
  let drawn = slast;
  sraf = requestAnimationFrame(function work(t) {
    const due = beat(t - slast), dt = Math.min(.2, (t - slast) / 1000); slast = t;
    for (const a of agents) {
      if (!a.el) { if (queue.length) take(a, card); continue; }
      a.t += dt * clamp(total / 15, 1, 1.8); /* busy cards build a little faster */
      let s = a.steps[0];
      if (!s.on) { s.on = true; s.start?.(); }
      s.run(clamp(a.t / s.t, 0, 1));
      if (a.t >= s.t) { a.t = 0; a.steps.shift(); if (!a.steps.length) done(a); }
      a.cur.style.transform = `translate(${a.x.toFixed(1)}px,${a.y.toFixed(1)}px)`;
    }
    if (view && (due || !left.size)) { view.turn(left.size / total, Math.min(.2, (t - drawn) / 1000)); drawn = t; view.draw(true); }
    if (left.size) sraf = requestAnimationFrame(work); else { finish(); tell(card); }
  });
}
function drop(a) { a.ghost?.remove(); a.ghost = null; a.cur.classList.remove('click'); const b = a.cur.lastElementChild; if (b.textContent !== a.name) b.textContent = a.name; }
function done(a) { drop(a); clear(a.el); left.delete(a.el); a.el = null; a.box.style.opacity = 0; }
function take(a, card, t = 0) {
  const i = queue.findIndex(q => !left.has(q.src) && !left.has(q.after));
  a.cur.style.opacity = queue.length ? 1 : 0;
  if (i < 0) return;
  const { el, src } = queue.splice(i, 1)[0];
  /* copies of one thing leave one after another, so each can be seen */
  if (src) t -= .16 * (src.copies = (src.copies || 0) + 1) - .16;
  a.el = el; a.t = t; a.steps = src ? copySteps(a, el, src, card) : el.viewer ? modelSteps(a, el) : el.matches('.part') ? partSteps(a, el) : drawSteps(a, el);
}
function frame(a, x, y, w, h) {
  const s = a.box.style;
  s.opacity = 1; s.transform = `translate(${x}px,${y}px)`; s.width = w + 'px'; s.height = h + 'px';
}
function fly(a, to) {
  let x, y;
  return { t: FLY, start() { x = a.x; y = a.y; }, run(p) {
    const e = ease(p), [tx, ty] = to();
    a.x = mix(x, tx, e); a.y = mix(y, ty, e) - Math.sin(e * Math.PI) * 26;
  } };
}
/* draw a box, fill it in; headings and pictures go in small and are then pulled to size */
function drawSteps(a, el) {
  const rect = () => el.getBoundingClientRect(), sized = el.matches(SIZED);
  const scale = k => { el.style.transformOrigin = '0 0'; el.style.transform = `scale(${k})`; };
  const steps = [fly(a, () => { const r = rect(); return [r.left, r.top]; }), { t: DRAW, start() { if (sized) scale(.6); }, run(p) {
    const e = ease(p), r = rect();
    a.x = r.left + r.width * e; a.y = r.top + r.height * e;
    frame(a, r.left, r.top, r.width * e, r.height * e);
    /* a mask, unlike a clip, leaves the whole element clickable */
    el.style.opacity = 1;
    el.style.maskImage = `linear-gradient(90deg,#000 ${e * 110 - 10}%,transparent ${e * 110}%)`;
  } }];
  if (sized) steps.push({ t: SIZE, start() { el.style.maskImage = ''; }, run(p) {
    scale(p < .62 ? mix(.6, 1.07, ease(p / .62)) : mix(1.07, 1, ease((p - .62) / .38)));
    const r = rect();
    a.x = r.right; a.y = r.bottom;
    frame(a, r.left, r.top, r.width, r.height);
  } });
  return steps;
}
/* place a 3D part the way a modeller would: along one axis, along a second, then a turn about the third */
function modelSteps(a, el) {
  const v = el.viewer, i = el.part, p = v.parts[i], S = v.M.size, tag = a.cur.lastElementChild;
  const away = p.mid.map((m, d) => m - v.M.at[d]), order = [0, 1, 2].sort((a, b) => Math.abs(away[b]) - Math.abs(away[a]));
  const [A, B, C] = order, sign = d => Math.abs(away[d]) > S * .02 ? Math.sign(away[d]) : i % 2 ? 1 : -1;
  const far = [0, 0, 0]; far[A] = sign(A) * S * .24; far[B] = sign(B) * S * .16;
  const say = (d, n) => { const t = `${'XYZ'[d]} ${n}`; if (tag.textContent !== t) tag.textContent = t; };
  const move = d => ({ t: MOVE, start() { p.giz = { axis: d }; }, run(t) {
    p.off[d] = far[d] * (1 - ease(t));
    [a.x, a.y] = v.page(i, d, v.reach);
    say(d, (p.off[d] / S * 10).toFixed(1));
  } });
  return [
    { ...fly(a, () => v.page(i, A, v.reach)), start() {
      this.x0 = a.x; this.y0 = a.y; p.off = far.slice(); p.axis = C; p.ang = .9; p.giz = { axis: A };
      el.classList.remove('todo');
    }, run(t) {
      const e = ease(t), [x, y] = v.page(i, A, v.reach);
      a.x = mix(this.x0, x, e); a.y = mix(this.y0, y, e);
    } },
    move(A), move(B),
    { t: SPIN, start() { p.giz = { axis: C, ring: true }; }, run(t) {
      p.ang = .9 * (1 - ease(t));
      const c = v.page(i, C, 0), q = v.page(i, B, v.reach), w = p.ang * 1.5;
      /* the hand follows the ring */
      a.x = c[0] + (q[0] - c[0]) * Math.cos(w) - (q[1] - c[1]) * Math.sin(w); a.y = c[1] + (q[0] - c[0]) * Math.sin(w) + (q[1] - c[1]) * Math.cos(w);
      say(C, Math.round(p.ang * 57) + '°');
    } },
    { t: CLICK, start() { p.giz = null; p.ang = 0; a.cur.classList.add('click'); }, run(t) { p.glow = .28 * Math.sin(t * Math.PI); } },
  ];
}
/* fetch a part from the edge of the picture, carry it over and click it into place */
function partSteps(a, el) {
  const svg = el.ownerSVGElement, v = svg.viewBox.baseVal, b = el.getBBox(), n = $$('.part', svg).indexOf(el);
  let x = b.x + b.width / 2 - v.x - v.width / 2, y = b.y + b.height / 2 - v.y - v.height / 2;
  /* parts in the middle have no outward direction, so they take turns around the edge */
  if (Math.hypot(x, y) < v.width * .08) { x = Math.cos(n * 2.4); y = Math.sin(n * 2.4); }
  const k = v.width * .3 / Math.hypot(x, y), turn = n % 2 ? 14 : -14;
  const put = (far, size = 1) => { el.style.transform = `translate(${x * k * far}px,${y * k * far}px) rotate(${turn * far}deg) scale(${size})`; };
  const hold = () => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const box = () => { const r = el.getBoundingClientRect(); frame(a, r.left, r.top, r.width, r.height); };
  put(1);
  return [
    fly(a, hold),
    { t: CARRY, run(p) {
      /* most of the way by hand, then it snaps home */
      put(p < .82 ? 1 - .88 * ease(p / .82) : .12 * (1 - ((p - .82) / .18) ** 2));
      el.style.opacity = Math.min(1, p * 5);
      [a.x, a.y] = hold(); box();
    } },
    { t: CLICK, start() { a.cur.classList.add('click'); }, run(p) { put(0, 1 + .07 * Math.sin(p * Math.PI)); box(); } },
  ];
}
/* duplicate a finished neighbour, drag the copy into place, select its text and type the new text */
function copySteps(a, el, src, card) {
  let from, to, w, h, type;
  const follow = () => { const r = a.ghost.getBoundingClientRect(); frame(a, r.left, r.top, r.width, r.height); return r; };
  const hold = r => [r.left + Math.min(90, r.width * .5), r.top + Math.min(30, r.height * .5)];
  return [
    fly(a, () => hold(src.getBoundingClientRect())),
    { t: DRAG, start() { from = spot(src, card); to = spot(el, card); copyOf(a, src, card); }, run(p) {
      const e = ease(p);
      a.ghost.style.left = mix(from.x, to.x, e) + 'px'; a.ghost.style.top = mix(from.y, to.y, e) + 'px';
      [a.x, a.y] = hold(follow());
    } },
    { t: PICK, start() { a.ghost.classList.add('sel'); }, run: follow },
    { t: TYPE, start() {
      const r = a.ghost.getBoundingClientRect(); w = r.width; h = r.height;
      type = copyOf(a, el, card);
      a.ghost.style.left = to.x + 'px'; a.ghost.style.top = to.y + 'px';
    }, run(p) {
      type(p);
      const r = el.getBoundingClientRect(), e = ease(Math.min(1, p * 1.6));
      frame(a, r.left, r.top, mix(w, r.width, e), mix(h, r.height, e));
      a.x = r.left + mix(w, r.width, e); a.y = r.top + mix(h, r.height, e);
    } },
  ];
}
/* place inside the card, ignoring the tilt it has while sliding */
function spot(el, card) {
  let x = 0, y = -$('.body', card).scrollTop;
  for (let e = el; e && e !== card; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; }
  return { x, y };
}
/* a look-alike of an element; returns a function that shows its text up to a share p */
function copyOf(a, el, card) {
  drop(a);
  const g = el.parentNode.cloneNode(false), c = el.cloneNode(true), parts = [];
  for (const n of [g, c, ...$$('[id]', c)]) n.removeAttribute('id');
  c.removeAttribute('open'); c.removeAttribute('style'); c.classList.remove('todo');
  g.classList.add('ghost'); g.inert = true; g.setAttribute('aria-hidden', 'true');
  g.style.cssText = `width:${el.offsetWidth + 1}px;--a:${a.cur.style.getPropertyValue('--a')}`;
  g.append(c);
  const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT), nodes = [];
  while (walk.nextNode()) {
    const n = walk.currentNode, up = n.parentElement;
    if (n.data.trim() && (!up.closest('details') || up.closest('summary'))) nodes.push(n);
  }
  for (const n of nodes) {
    const t = document.createElement('x-t'), on = document.createElement('x-t'), off = document.createElement('x-t');
    on.textContent = n.data; off.className = 'off';
    t.append(on, off); parts.push([on, off, n.data]); n.replaceWith(t);
  }
  card.append(g); a.ghost = g;
  return p => { for (const [on, off, s] of parts) {
    const k = Math.round(s.length * p);
    on.className = p < 1 ? 'on' : ''; on.textContent = s.slice(0, k); off.textContent = s.slice(k);
  } };
}
/* using something that is still being built finishes it at once */
document.addEventListener('click', e => {
  for (const el of [...left]) if (el.contains(e.target)) {
    const a = agents.find(a => a.el === el);
    if (a) done(a); else { queue = queue.filter(q => q.el !== el); clear(el); left.delete(el); }
  }
}, true);
addEventListener('beforeprint', finish);
/* a build that could not be seen, because the page was in the background, plays once it can be */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (left.size) { missed = true; finish(); } }
  else if (missed) build(cards[target]);
});
/* every card but the current one waits as a blank canvas, so it is built again on each visit */
function prepare() { if (moving()) cards.forEach((c, i) => { if (i !== target) $$(UNITS, c).forEach(el => el.classList.add('todo')); }); paint(); }

/* ---- more below: a haze over the last lines until the end of the card is reached ---- */
for (const c of cards) {
  const b = $('.body', c), m = document.createElement('div');
  m.className = 'more'; m.innerHTML = '<button type="button" tabindex="-1" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M4 7l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
  const see = () => m.classList.toggle('on', b.scrollHeight - b.clientHeight - b.scrollTop > 8), size = new ResizeObserver(see);
  m.firstChild.addEventListener('click', () => b.scrollBy({ top: b.clientHeight * .7, behavior: moving() ? 'smooth' : 'auto' }));
  b.addEventListener('scroll', see, { passive: true });
  for (const e of [b, ...b.children]) size.observe(e);
  c.append(m);
}

/* ---- entries ---- */
for (const b of $$('[data-all]')) {
  const all = $$('details', b.closest('section'));
  b.addEventListener('click', () => { const open = !all.every(d => d.open); all.forEach(d => d.open = open); });
  all.forEach(d => d.addEventListener('toggle', () => b.textContent = all.every(d => d.open) ? 'Close all' : 'Open all'));
}
addEventListener('beforeprint', () => $$('details').forEach(d => d.open = true));

/* ---- email: copy the address; if copying is blocked, open the mail app ---- */
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const t = document.createElement('textarea');
  t.value = text; t.readOnly = true; t.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(t); t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  t.remove();
  return ok;
}
const toast = $('#toast');
let toastTimer;
for (const a of $$('a[href^="mailto:"]')) a.addEventListener('click', async e => {
  if (!a.closest('.now-on')) return;
  e.preventDefault();
  if (!await copy(a.href.slice(7))) { location.href = a.href; return; }
  toast.textContent = '';
  toast.classList.add('show');
  toast.textContent = 'Email copied to clipboard';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
});

/* ---- visitor counts: no cookies, nothing personal ---- */
const tally = o => { try { window.goatcounter?.count?.(o); } catch {} };
/* a section counts once someone stays on it for two seconds; Home is counted by the script itself */
let stay = 0;
function visited(c) {
  clearTimeout(stay);
  if (c.id !== 'top') stay = setTimeout(() => { if (!document.hidden) tally({ path: '/#' + c.id, title: $('h1,h2', c).textContent, referrer: '' }); }, 2000);
}
const CLICKS = [['resume.pdf', 'Resume PDF'], ['atlas.html', 'The Sectioned Brain'], ['archer-3d', 'Archer in 3D'], ['pilot-oral', 'Archer oral trainer'], ['chromewebstore', 'BetterDocs store page'], ['linkedin', 'LinkedIn'], ['scholar.google', 'Google Scholar'], ['ixaf027', 'Paper: dragonfly gene families'], ['1917241', 'Paper: dragonfly populations'], ['nchcureca', 'Paper: neurofeedback and stress'], ['ted.com', 'TEDx event'], ['mailto:', 'Email']];
const clicked = e => {
  const a = e.target.closest?.('.now-on a'), hit = a && e.button < 2 && CLICKS.find(([k]) => a.href.includes(k));
  if (hit) tally({ path: 'click: ' + hit[1], title: hit[1], referrer: '', event: true });
};
addEventListener('click', clicked); addEventListener('auxclick', clicked);

/* ---- start ---- */
const own = location.hash === '#toggle-goatcounter';
prepare();
layout();
if (!show(location.hash.slice(1), true)) go(0, true);
/* opening the site with #toggle-goatcounter leaves this browser out of the counts; once the script has read it, it goes */
if (own && !window.goatcounter?.count) {
  history.replaceState(null, '', '#toggle-goatcounter');
  addEventListener('load', () => history.replaceState(null, '', location.pathname));
}
fetchRest();
}
