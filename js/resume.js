'use strict';
/* Resume deck: a curved strip of cards moved by scrolling, and a small swarm of
   cursors that builds each card the first time it is seen.
   Without this script the page is a normal vertical resume. */
{
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const root = document.documentElement, main = $('main'), cards = $$('.card'), nav = $('nav'), links = $$('a', nav);
const moving = () => root.classList.contains('motion');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---- deck ---- */
let pos = 0, vel = 0, target = -1, step = 1, raf = 0, last = 0;
const wake = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };

function layout() { step = cards[0].offsetWidth + Math.max(14, innerWidth * .018); draw(); }
function draw() {
  const tilt = innerWidth < 700 ? 7 : 13;
  cards.forEach((c, i) => {
    const d = i - pos, far = Math.abs(d) > 1.95;
    c.style.visibility = far ? 'hidden' : 'visible';
    if (far) return;
    c.style.transform = Math.abs(d) < .001 ? 'none'
      : `translate3d(${(d * step).toFixed(2)}px,0,${(Math.abs(d) * 46).toFixed(1)}px) rotateY(${(-d * tilt).toFixed(3)}deg)`;
  });
}
function tick(now) {
  raf = 0;
  /* critically damped spring: starts softly, settles without overshoot */
  let dt = Math.min(.25, (now - last) / 1000); last = now;
  for (; dt > 0; dt -= .008) { const h = Math.min(.008, dt); vel += ((target - pos) * 120 - vel * 21.9) * h; pos += vel * h; }
  if (Math.abs(target - pos) < .0008 && Math.abs(vel) < .01) { pos = target; vel = 0; }
  draw();
  if (pos !== target) wake();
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
    $('#count').textContent = `${i + 1} of ${cards.length}`;
    $('#prev').disabled = !i; $('#next').disabled = i === cards.length - 1;
    try { history.replaceState(null, '', i ? '#' + c.id : location.pathname + location.search); } catch {}
  }
  if (jump || !moving()) { pos = target; vel = 0; draw(); } else wake();
  if (changed) build(cards[i]);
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

let touch = null;
main.addEventListener('touchstart', e => {
  const p = e.touches[0];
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
$('#prev').addEventListener('click', () => go(target - 1));
$('#next').addEventListener('click', () => go(target + 1));
addEventListener('hashchange', () => show(location.hash.slice(1)));
addEventListener('resize', layout);

/* ---- swarm ---- */
const UNITS = 'header h2,header button,h1,.lead,.links a,.now h2,.now li,figure,.txt>*,details,.pubs li,.tip,.skills>div,.hours>div,.edu>h3,.edu>p,.edu>h4,.edu>ul';
const swarm = document.createElement('div'), replay = $('#replay');
swarm.id = 'swarm'; swarm.setAttribute('aria-hidden', 'true'); document.body.append(swarm);
const agents = [['Axon', 'motor'], ['Dendrite', 'occipital'], ['Synapse', 'parietal'], ['Soma', 'temporal'], ['Glia', 'cerebellum'], ['Myelin', 'frontal'], ['Vesicle', 'brainstem']].map(([name, c]) => {
  swarm.insertAdjacentHTML('beforeend', `<div class="box" style="--a:var(--${c});opacity:0"><i></i></div><div class="cur" style="--a:var(--${c});opacity:0"><svg viewBox="0 0 20 22"><path d="M2 2l16 7.5-7.2 2.3L7.2 19z" fill="currentColor" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><b>${name}</b></div>`);
  const [box, cur] = [...swarm.children].slice(-2);
  return { box, cur, x: 0, y: 0, el: null, t: 0 };
});
const FLY = .16, DRAW = .2, built = new Set();
let queue = [], total = 0, done = 0, sraf = 0, slast = 0;

const clear = el => { el.classList.remove('todo'); el.style.opacity = el.style.maskImage = ''; };
function label() { replay.textContent = total ? `Building ${done} of ${total}` : moving() ? 'Replay build' : 'Play build'; }
function finish() {
  for (const a of agents) { if (a.el) clear(a.el); a.el = null; a.box.style.opacity = a.cur.style.opacity = 0; }
  queue.forEach(clear);
  queue = []; total = done = 0;
  cancelAnimationFrame(sraf); sraf = 0;
  label();
}
function build(card) {
  /* a card must never stay blank because its build was skipped */
  if (!moving() || document.hidden) { $$(UNITS, card).forEach(clear); return; }
  if (built.has(card)) return;
  built.add(card);
  /* whatever is below the fold is simply there when you scroll to it */
  const fold = $('.body', card).getBoundingClientRect().bottom, all = $$(UNITS, card);
  queue = all.filter(el => el.getBoundingClientRect().top < fold);
  all.forEach(el => { if (!queue.includes(el)) clear(el); });
  queue.forEach(el => el.classList.add('todo'));
  total = queue.length; done = 0;
  agents.forEach((a, i) => { const s = i / agents.length * 6.28; a.x = innerWidth * (.5 + .42 * Math.cos(s)); a.y = innerHeight * (.5 + .46 * Math.sin(s)); take(a, -i * .03); });
  label();
  slast = performance.now(); cancelAnimationFrame(sraf); sraf = requestAnimationFrame(work);
}
function take(a, t = 0) {
  a.el = queue.shift() || null; a.t = t; a.fx = a.x; a.fy = a.y;
  a.cur.style.opacity = a.el ? 1 : 0;
}
const ease = p => p < .5 ? 2 * p * p : 1 - (2 - 2 * p) ** 2 / 2;
function work(now) {
  const dt = Math.min(.2, (now - slast) / 1000); slast = now;
  let busy = false;
  for (const a of agents) {
    if (!a.el) continue;
    busy = true;
    a.t += dt;
    const r = a.el.getBoundingClientRect();
    if (a.t < FLY) {
      const p = ease(clamp(a.t / FLY, 0, 1)), bend = Math.sin(p * Math.PI) * 26;
      a.x = a.fx + (r.left - a.fx) * p; a.y = a.fy + (r.top - a.fy) * p - bend;
    } else {
      const p = ease(clamp((a.t - FLY) / DRAW, 0, 1));
      a.x = r.left + r.width * p; a.y = r.top + r.height * p;
      a.box.style.opacity = 1;
      a.box.style.transform = `translate(${r.left}px,${r.top}px)`;
      a.box.style.width = r.width * p + 'px'; a.box.style.height = r.height * p + 'px';
      /* a mask, unlike a clip, leaves the whole element clickable */
      a.el.style.opacity = 1;
      a.el.style.maskImage = `linear-gradient(90deg,#000 ${p * 110 - 10}%,transparent ${p * 110}%)`;
      if (p >= 1) { clear(a.el); done++; a.box.style.opacity = 0; take(a); label(); }
    }
    a.cur.style.transform = `translate(${a.x.toFixed(1)}px,${a.y.toFixed(1)}px)`;
  }
  if (busy) sraf = requestAnimationFrame(work); else finish();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); });
/* also turns motion on for people whose system asks for less of it: pressing the button is their choice */
replay.addEventListener('click', () => {
  if (!moving()) { root.classList.add('motion'); try { localStorage.motion = 'on'; } catch {} }
  finish(); built.clear(); prepare(); build(cards[target]);
});
/* cards not visited yet wait as blank canvases beside the current one */
function prepare() { if (moving()) cards.forEach((c, i) => { if (i !== target) $$(UNITS, c).forEach(el => el.classList.add('todo')); }); }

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

/* ---- start ---- */
prepare();
layout();
if (!show(location.hash.slice(1), true)) go(0, true);
}
