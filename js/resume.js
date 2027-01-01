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
addEventListener('scroll', track, { passive: true });
addEventListener('scrollend', track);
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
/* email links copy the address; if copying is blocked, the mail app opens instead */
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  /* older browsers */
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
  e.preventDefault();
  if (!await copy(a.href.slice(7))) { location.href = a.href; return; }
  toast.textContent = '';
  toast.classList.add('show');
  toast.textContent = 'Email copied to clipboard';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
});

/* ease content in the first time it is seen; neighbours follow one another */
if (!still && 'IntersectionObserver' in window) {
  const seen = new IntersectionObserver(list => {
    list.filter(e => e.isIntersecting).forEach((e, i) => {
      e.target.style.setProperty('--d', Math.min(i * .07, .35) + 's');
      e.target.classList.add('in');
      seen.unobserve(e.target);
    });
  }, { rootMargin: '0px 0px -6% 0px' });
  for (const el of $$('#top h1,#top .lead,#top .links,.now li,section>header h2,details,.work article,.pubs li,.skills>div,.hours>div,.edu>*')) {
    el.classList.add('rise');
    seen.observe(el);
  }
}
addEventListener('beforeprint', () => $$('details').forEach(d => d.open = true));
}
