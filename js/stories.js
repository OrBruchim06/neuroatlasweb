'use strict';
/* Short looping stories that some scenes play once they are built.
   steps: [start second, caption]; at(v, t) poses the model v for second t. */
window.STORIES = (() => {
  const E = (t, a, b) => { const p = Math.max(0, Math.min(1, (t - a) / (b - a))); return p * p * (3 - 2 * p); };
  const part = (v, n) => (v.named ||= Object.fromEntries(v.parts.map(p => [p.name, p])))[n];
  const put = (v, n, x, y, z) => { const o = part(v, n).off ||= [0, 0, 0]; o[0] = x; o[1] = y; o[2] = z; };
  const seen = (v, n, on) => { part(v, n).hide = !on; };
  /* a name beside a part: text, part, and where the name sits relative to it in pixels */
  const tag = (text, p, x, y, at) => ({ text, p, x, y, at });
  const RNA = [0, 1, 2, 3, 4, 5, 6, 7];

  /* a monitor line: its points move up and down as the wave passes along it */
  const line = (v, n, wave) => {
    const p = part(v, n), base = p.flat ||= p.v.slice();
    for (let i = 0; i < base.length; i += 3) if (base[i + 1] < -4.05) p.v[i + 2] = base[i + 2] + wave(base[i + 1]);
  };
  const bump = (p, at, w, h) => { const d = Math.abs(p - at) / w; return d < 1 ? h * (1 - d) * (1 - d) * (1 + 2 * d) : 0; };
  const part1 = x => x - Math.floor(x);

  return {
    /* operating room monitor: 70 beats a minute, with no captions */
    theatre: {
      length: 1e9, steps: [],
      at(v, t) {
        const beat = t * 70 / 60;
        line(v, 'Heart rate', y => { const p = part1(y / 1.1 + beat); return bump(p, .2, .09, .07) - bump(p, .36, .05, .07) + bump(p, .42, .06, .5) - bump(p, .49, .05, .14) + bump(p, .68, .13, .12); });
        line(v, 'Oxygen', y => { const p = part1(y / 1.1 + beat - .2); return bump(p, .35, .3, .3) + bump(p, .62, .2, .1) - .08; });
        line(v, 'Breathing', y => .17 * Math.sin((y / 2.2 + t / 4) * 6.283));
        part(v, 'Heart rate').glow = .35 * bump(part1(beat - 4 / 1.1), .42, .25, 1);
      },
    },
    /* CRISPR interference: dCas9-KRAB blocks a gene without cutting it */
    knock: {
      length: 18,
      steps: [[0, 'The gene is on. RNA polymerase copies it into RNA.'], [5.2, 'A guide RNA leads dCas9 to the matching spot on the DNA.'], [10.4, 'dCas9-KRAB blocks the gene, so far less RNA is made. The DNA is never cut.']],
      at(v, t) {
        const s = t < 5.2 ? 0 : t < 10.4 ? 1 : 2;
        /* dCas9: waits above, picks up its guide, then lands */
        const away = t < 1 ? E(t, 0, 1) : 1 - E(t, 5.2, 6.4), hover = t < 1 ? 0 : 1 - E(t, 7.7, 9), join = t < 1 ? 0 : 1 - E(t, 6.3, 7.5);
        const y = -1.5 * hover, z = 11 * away + 4.2 * hover * (1 - away), gone = t >= 1 && t < 5.2;
        for (const n of ['dCas9', 'KRAB', 'Guide RNA']) { put(v, n, 0, y, z); seen(v, n, !gone); }
        if (join) put(v, 'Guide RNA', .8 * join, y + 7 * join, z - 1.5 * join);
        const open = t < .3 || t > 8.5, off = t < .3 || t > 10.4;
        seen(v, '~open', open); seen(v, 'Binding site', !open); seen(v, '~off', off); seen(v, 'Gene', !off);
        /* the polymerase reads the gene twice, and later cannot get past */
        const pass = t < 3.1 ? 0 : 1, run = (t - .8 - pass * 2.2) / 2.1;
        let go = -5 + 21 * run, on = s === 0 && run > 0 && run < 1;
        if (s === 2) { on = true; go = -5 * (1 - E(t, 10.6, 11.6)); for (const b of [11.6, 12.7, 13.8]) if (t > b && t < b + 1.1) go = -1.3 * Math.sin((t - b) / 1.1 * Math.PI); }
        seen(v, 'RNA polymerase', on); put(v, 'RNA polymerase', 0, go, 0);
        const made = s ? 0 : (go - 2.9) / 9 * 8;
        for (const i of RNA) { seen(v, '~rna' + i, on && !s && made > i && go < 12); put(v, '~rna' + i, 0, go, 0); }
        /* finished copies drift up; once the gene is blocked they run out */
        [[1, 2.6], [2, 4.75], [3, .05]].forEach(([i, born], k) => {
          const n = 'RNA copy ' + i, p = E(t, born, born + .8), home = part(v, n).mid, die = E(t, 11.6 + k * 1.1, 12.8 + k * 1.1);
          seen(v, n, t >= born && die < 1);
          put(v, n, 0, (4.5 - home[1]) * (1 - p) * (k < 2), (2.5 - home[2]) * (1 - p) * (k < 2) + die * 9);
        });
        v.tags = s === 0 ? [tag('BDNF-AS gene', 'Gene', 30, 78), on && go > 0 && go < 13 && tag('RNA polymerase', 'RNA polymerase', -10, 84), tag('RNA copies', 'RNA copy 3', 0, -46)]
          : s === 1 ? [t > 6 && tag('dCas9-KRAB', 'dCas9', -30, -92), t > 6.3 && tag('Guide RNA', 'Guide RNA', 92, t > 7.6 ? 62 : 46), tag('BDNF-AS gene', 'Gene', 95, 84)]
          : [tag('dCas9-KRAB', 'dCas9', 10, -104), t > 11.5 && tag('Blocked', 'RNA polymerase', -6, 84), tag('Gene off', 'Gene', 40, 78)];
      },
    },
    /* stereotaxic surgery on an anesthetized mouse */
    surgery: {
      length: 17,
      steps: [[0, 'The mouse is asleep under anesthesia, with its head held still.'], [4.8, 'The arm lines the electrode up with an exact spot in the brain.'], [9.6, 'The electrode is lowered into the brain, and its signals show up on the screen.']],
      at(v, t) {
        const s = t < 4.8 ? 0 : t < 9.6 ? 1 : 2, up = 2.5 * (t < 1 ? E(t, 0, 1) : 1 - E(t, 10, 13)), side = 1.9 * (t < 2 ? E(t, 1, 2) : 1 - E(t, 5.6, 8.2));
        put(v, 'Carriage', 0, 0, up); put(v, 'Arm', 0, side, up); put(v, 'Electrode', 0, side, up);
        put(v, 'Mouse body', 0, 0, .07 * Math.sin(t / 17 * 6 * 6.283));
        seen(v, '~target', t > 5 && t < 12.4); part(v, '~target').glow = .35 * Math.sin(t * 6);
        const live = t > 12.6 || t < .8, n = Math.floor(t * 5) % 3;
        seen(v, '~flat', !live); for (const i of [0, 1, 2]) seen(v, '~live' + i, live && i === n);
        v.tags = s === 0 ? [tag('Anesthesia mask', 'Anesthesia mask', -6, 74, [3.8, 0, 2.1]), tag('Mouse', 'Mouse body', -40, 92)]
          : s === 1 ? [tag('Electrode', 'Electrode', 92, -34, [.55, .4, 6]), tag('Target in the brain', '~target', 104, 24)]
          : [tag('Electrode', 'Electrode', 92, -34, [.55, .4, 6]), t > 12.6 && tag('Brain signals', 'Brain signal monitor', -6, -92, [-5.1, 3.6, 8.7]), tag('Brain', 'Brain', 96, 30)];
      },
    },
  };
})();
