'use strict';
/* Interactive resume: section tracking and expanding entries.
   Everything here is an enhancement; the resume reads fully without it. */
{
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const still = matchMedia('(prefers-reduced-motion:reduce)').matches;

const nav = $('nav'), links = $$('a', nav);
let active = null;
function setActive(id) {
  if (id === active) return;
  active = id;
  for (const a of links) {
    const on = a.hash === '#' + id;
    a.classList.toggle('on', on);
    on ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current');
    if (on) nav.scrollTo({ left: a.offsetLeft - 60, behavior: still ? 'auto' : 'smooth' });
  }
}
function track() {
  const line = innerHeight * .4;
  let now = null;
  for (const el of $$('main > section')) if (el.getBoundingClientRect().top < line) now = el.id;
  if (scrollY > 40 && innerHeight + scrollY >= document.documentElement.scrollHeight - 4) now = 'clinical';
  setActive(now);
}
let queued = false;
addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; track(); }); } }, { passive: true });
track();

/* expanding entries */
for (const b of $$('[data-all]')) {
  const all = $$('details', b.closest('section'));
  b.addEventListener('click', () => { const open = !all.every(d => d.open); all.forEach(d => d.open = open); });
  all.forEach(d => d.addEventListener('toggle', () => b.textContent = all.every(d => d.open) ? 'Close all' : 'Open all'));
}
function reveal(id) {
  const d = id && document.getElementById(id);
  if (!d || d.tagName !== 'DETAILS') return;
  d.open = true;
  d.classList.add('flash');
  setTimeout(() => d.classList.remove('flash'), 1400);
}
document.addEventListener('click', e => { const a = e.target.closest('a[href^="#"]'); if (a) reveal(a.hash.slice(1)); });
reveal(location.hash.slice(1));
addEventListener('beforeprint', () => $$('details').forEach(d => d.open = true));
}
