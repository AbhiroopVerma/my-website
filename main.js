/* Abhiroop Verma, personal site.
   No framework, no build step. Everything here is plain canvas + DOM. */
(() => {
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const coarse = matchMedia("(pointer: coarse)").matches;
  const DPR = Math.min(window.devicePixelRatio || 1, 2);

  // Colour ramp shared by the hero and the project visuals.
  // 0 = resting dot, ~0.4 = cold indigo, ~0.8 = warm amber, 1 = near white.
  const STOPS = [
    [0.0, [38, 43, 56]],
    [0.35, [83, 97, 255]],
    [0.75, [255, 179, 71]],
    [1.0, [255, 240, 214]],
  ];
  function ramp(t) {
    t = Math.max(0, Math.min(1, t));
    for (let i = 1; i < STOPS.length; i++) {
      const [t1, c1] = STOPS[i];
      const [t0, c0] = STOPS[i - 1];
      if (t <= t1) {
        const k = (t - t0) / (t1 - t0);
        return [0, 1, 2].map((j) => Math.round(c0[j] + (c1[j] - c0[j]) * k));
      }
    }
    return STOPS[STOPS.length - 1][1];
  }
  const LUT = Array.from({ length: 64 }, (_, i) => {
    const [r, g, b] = ramp(i / 63);
    return `rgb(${r},${g},${b})`;
  });

  /* ================================================================
     HERO: value iteration on a grid world, solved live every frame.
     Reward sits under the cursor; walls are clickable; agents follow
     the greedy policy. Jacobi updates so the value visibly spreads.
  ================================================================= */
  const field = (() => {
    const canvas = $("#field");
    const hero = $(".hero");
    const ctx = canvas.getContext("2d");
    const gammaInput = $("#gamma");
    const gammaOut = $("#gamma-out");
    const sweepsEl = $("#sweeps");

    let W = 0, H = 0, S = 24, cols = 0, rows = 0, ox = 0, oy = 0;
    let V, Vn, wall;
    let gamma = parseFloat(gammaInput.value);
    let gammaD = Math.pow(gamma, Math.SQRT2);
    let goal = -1;
    let sweeps = 0;
    let running = false;
    let visible = true;
    let lastPointer = -1e9;
    let pointer = { x: 0, y: 0, inside: false, down: false, paint: 1 };
    let agents = [];
    const start = performance.now();

    // 8-neighbourhood: dx, dy, diagonal?
    const NB = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[1,1,1],[1,-1,1],[-1,1,1],[-1,-1,1]];

    const idx = (c, r) => r * cols + c;

    function resize() {
      const rect = hero.getBoundingClientRect();
      W = rect.width; H = rect.height;
      canvas.width = Math.round(W * DPR);
      canvas.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

      S = W < 600 ? 22 : W < 1200 ? 26 : 28;
      const nc = Math.floor(W / S) + 1;
      const nr = Math.floor(H / S) + 1;
      const oldWall = wall, oc = cols, or = rows;
      cols = nc; rows = nr;
      ox = (W - (cols - 1) * S) / 2;
      oy = (H - (rows - 1) * S) / 2;
      V = new Float32Array(cols * rows);
      Vn = new Float32Array(cols * rows);
      wall = new Uint8Array(cols * rows);
      if (oldWall) {
        for (let r = 0; r < Math.min(or, rows); r++)
          for (let c = 0; c < Math.min(oc, cols); c++)
            wall[idx(c, r)] = oldWall[r * oc + c];
      } else {
        seedWalls();
      }
      spawnAgents();
      if (reduceMotion) { converge(); draw(0); }
    }

    // A few short wall segments on the right so the policy has to bend.
    function seedWalls() {
      let seed = 7;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const n = Math.max(3, Math.round((cols * rows) / 500));
      for (let k = 0; k < n; k++) {
        const c0 = Math.floor(cols * (0.45 + rnd() * 0.5));
        const r0 = Math.floor(rows * (0.12 + rnd() * 0.55));
        const len = 4 + Math.floor(rnd() * 6);
        const horiz = rnd() > 0.5;
        for (let i = 0; i < len; i++) {
          const c = horiz ? c0 + i : c0, r = horiz ? r0 : r0 + i;
          if (c < cols && r < rows) wall[idx(c, r)] = 1;
        }
      }
    }

    function randomFreeCell() {
      for (let t = 0; t < 200; t++) {
        const i = Math.floor(Math.random() * cols * rows);
        if (!wall[i] && i !== goal) return i;
      }
      return 0;
    }

    function spawnAgents() {
      const n = W < 600 ? 3 : 5;
      agents = Array.from({ length: n }, () => {
        const i = randomFreeCell();
        return { from: i, to: i, t: 1, trail: [], rest: 0 };
      });
    }

    function cellAt(x, y) {
      const c = Math.round((x - ox) / S), r = Math.round((y - oy) / S);
      if (c < 0 || r < 0 || c >= cols || r >= rows) return -1;
      return idx(c, r);
    }

    // Where the reward goes when nobody is pointing: a slow Lissajous drift.
    function idleGoal(now) {
      const t = (now - start) / 1000;
      const x = W * (0.68 + 0.2 * Math.sin(t * 0.21));
      const y = H * (0.42 + 0.22 * Math.sin(t * 0.33 + 1.2));
      return cellAt(x, y);
    }

    function sweep() {
      const n = cols * rows;
      for (let i = 0; i < n; i++) {
        if (wall[i]) { Vn[i] = 0; continue; }
        if (i === goal) { Vn[i] = 1; continue; }
        const c = i % cols, r = (i / cols) | 0;
        let best = 0;
        for (let k = 0; k < 8; k++) {
          const nc = c + NB[k][0], nr = r + NB[k][1];
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          const j = nr * cols + nc;
          if (wall[j]) continue;
          // no corner cutting through walls
          if (NB[k][2] && (wall[r * cols + nc] || wall[nr * cols + c])) continue;
          const v = V[j] * (NB[k][2] ? gammaD : gamma);
          if (v > best) best = v;
        }
        Vn[i] = best;
      }
      const tmp = V; V = Vn; Vn = tmp;
      sweeps++;
    }

    function converge() { for (let k = 0; k < cols + rows; k++) sweep(); }

    function greedy(i) {
      const c = i % cols, r = (i / cols) | 0;
      let best = V[i], bj = -1, ties = 0;
      for (let k = 0; k < 8; k++) {
        const nc = c + NB[k][0], nr = r + NB[k][1];
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const j = nr * cols + nc;
        if (wall[j]) continue;
        if (NB[k][2] && (wall[r * cols + nc] || wall[nr * cols + c])) continue;
        const v = V[j];
        if (v > best + 1e-6) { best = v; bj = j; ties = 1; }
        else if (bj >= 0 && Math.abs(v - best) < 1e-6 && Math.random() < 1 / ++ties) bj = j;
      }
      return { j: bj, dir: bj };
    }

    function stepAgents(dt) {
      for (const a of agents) {
        if (a.rest > 0) { a.rest -= dt; continue; }
        a.t += dt / 110;
        if (a.t < 1) continue;
        a.t = 0;
        a.from = a.to;
        a.trail.push(a.from);
        if (a.trail.length > 6) a.trail.shift();
        if (a.from === goal) {
          // reached the reward: rest a moment, then respawn somewhere else
          a.rest = 500;
          const i = randomFreeCell();
          a.from = a.to = i; a.t = 1; a.trail = [];
          continue;
        }
        const g = greedy(a.from);
        if (g.j >= 0 && V[a.from] > 0.002) a.to = g.j;
        else {
          // no signal yet: wander
          const c = a.from % cols, r = (a.from / cols) | 0;
          const k = NB[Math.floor(Math.random() * 4)];
          const nc = c + k[0], nr = r + k[1];
          if (nc >= 0 && nr >= 0 && nc < cols && nr < rows && !wall[idx(nc, nr)]) a.to = idx(nc, nr);
        }
      }
    }

    const px = (i) => ox + (i % cols) * S;
    const py = (i) => oy + ((i / cols) | 0) * S;

    function draw(now) {
      ctx.clearRect(0, 0, W, H);
      const n = cols * rows;
      const intro = reduceMotion ? 1 : Math.min(1, (now - start) / 1400);

      // policy ticks (drawn first, under the dots)
      ctx.lineWidth = 1;
      for (let band = 0; band < 3; band++) {
        ctx.beginPath();
        ctx.strokeStyle = `rgba(255,179,71,${0.12 + band * 0.12})`;
        for (let i = 0; i < n; i++) {
          if (wall[i] || i === goal) continue;
          const v = V[i];
          if (v < 0.06) continue;
          const b = v < 0.25 ? 0 : v < 0.55 ? 1 : 2;
          if (b !== band) continue;
          const g = greedy(i);
          if (g.j < 0) continue;
          const x = px(i), y = py(i);
          const dx = px(g.j) - x, dy = py(g.j) - y;
          const L = Math.hypot(dx, dy) || 1;
          const len = S * 0.34;
          ctx.moveTo(x, y);
          ctx.lineTo(x + (dx / L) * len, y + (dy / L) * len);
        }
        ctx.stroke();
      }

      // dots
      for (let i = 0; i < n; i++) {
        const x = px(i), y = py(i);
        if (wall[i]) {
          ctx.fillStyle = "#3a4050";
          const s = S * 0.32;
          ctx.fillRect(x - s, y - s, s * 2, s * 2);
          continue;
        }
        const t = Math.pow(V[i], 1.6) * intro;
        ctx.fillStyle = LUT[Math.round(t * 63)];
        const rad = 1 + t * 2.4;
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, 6.2832);
        ctx.fill();
      }

      // reward
      if (goal >= 0) {
        const x = px(goal), y = py(goal);
        const pulse = reduceMotion ? 0 : (Math.sin(now / 260) + 1) / 2;
        ctx.strokeStyle = "rgba(255,240,214,0.9)";
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(x, y, 7 + pulse * 3, 0, 6.2832); ctx.stroke();
        ctx.fillStyle = "#fff0d6";
        ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 6.2832); ctx.fill();
      }

      // agents with short trails
      for (const a of agents) {
        if (a.rest > 0) continue;
        const k = Math.min(1, a.t);
        const ax = px(a.from) + (px(a.to) - px(a.from)) * k;
        const ay = py(a.from) + (py(a.to) - py(a.from)) * k;
        if (a.trail.length) {
          ctx.beginPath();
          ctx.moveTo(px(a.trail[0]), py(a.trail[0]));
          for (const j of a.trail) ctx.lineTo(px(j), py(j));
          ctx.lineTo(ax, ay);
          ctx.strokeStyle = "rgba(236,232,223,0.35)";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.fillStyle = "#ece8df";
        ctx.beginPath(); ctx.arc(ax, ay, 4, 0, 6.2832); ctx.fill();
      }
    }

    let last = performance.now();
    function frame(now) {
      if (!running) return;
      const dt = Math.min(64, now - last); last = now;

      const useIdle = coarse ? now - lastPointer > 6000 : (!pointer.inside && now - lastPointer > 2500);
      if (useIdle) {
        const g = idleGoal(now);
        if (g >= 0 && !wall[g]) goal = g;
      }

      sweep(); sweep();
      stepAgents(dt);
      draw(now);
      if ((sweeps & 7) === 0) sweepsEl.textContent = sweeps.toLocaleString();
      requestAnimationFrame(frame);
    }

    function setRunning(on) {
      if (reduceMotion) return;
      if (on && !running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
      if (!on) running = false;
    }

    function staticUpdate() {
      if (!reduceMotion) return;
      converge(); draw(performance.now());
      sweepsEl.textContent = sweeps.toLocaleString();
    }

    function local(e) {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    function onMove(e) {
      const p = local(e);
      pointer.x = p.x; pointer.y = p.y; pointer.inside = true;
      lastPointer = performance.now();
      const i = cellAt(p.x, p.y);
      if (i < 0) return;
      if (pointer.down && e.pointerType === "mouse") {
        wall[i] = pointer.paint;
        if (pointer.paint) V[i] = 0;
      } else if (!wall[i]) {
        goal = i;
      }
      staticUpdate();
    }

    // Mouse listens on the hero so the copy and panel don't block it.
    hero.addEventListener("pointermove", (e) => {
      if (e.target.closest(".hero-panel, a, button, input")) { pointer.inside = false; return; }
      if (e.pointerType !== "mouse" && !pointer.down) return;
      onMove(e);
    });
    hero.addEventListener("pointerleave", () => { pointer.inside = false; pointer.down = false; });
    hero.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".hero-panel, a, button, input")) return;
      const p = local(e);
      const i = cellAt(p.x, p.y);
      if (i < 0) return;
      lastPointer = performance.now();
      if (e.pointerType === "mouse") {
        pointer.down = true;
        pointer.paint = wall[i] ? 0 : 1;
        if (i === goal && !wall[i]) {
          // clicking the reward itself: walls go on the cell next to it instead of eating it
          pointer.paint = 1;
        } else {
          wall[i] = pointer.paint;
          if (pointer.paint) V[i] = 0;
        }
      } else {
        // touch / pen: tap moves the reward
        if (!wall[i]) goal = i;
      }
      staticUpdate();
    });
    window.addEventListener("pointerup", () => { pointer.down = false; });

    gammaInput.addEventListener("input", () => {
      gamma = parseFloat(gammaInput.value);
      gammaD = Math.pow(gamma, Math.SQRT2);
      gammaOut.textContent = gamma.toFixed(2);
      staticUpdate();
    });

    function clearWalls() { wall.fill(0); staticUpdate(); }
    $("#clear-walls").addEventListener("click", clearWalls);

    if (coarse) {
      $(".panel-body").textContent =
        "Every dot is a state. Tap to move the reward. The glow spreading out is value iteration solving for it live, and the bright dots are agents following the greedy policy.";
    }

    new IntersectionObserver(([en]) => { visible = en.isIntersecting; setRunning(visible && !document.hidden); })
      .observe(hero);
    document.addEventListener("visibilitychange", () => setRunning(visible && !document.hidden));

    let rt;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(resize, 150); });

    resize();
    goal = idleGoal(performance.now());
    if (reduceMotion) staticUpdate();
    else setRunning(true);

    return { clearWalls };
  })();

  /* ================================================================
     Intro: one orchestrated moment on load
  ================================================================= */
  const ready = document.fonts ? document.fonts.ready : Promise.resolve();
  Promise.race([ready, new Promise((r) => setTimeout(r, 1200))]).then(() =>
    requestAnimationFrame(() => document.body.classList.add("is-loaded"))
  );

  /* ================================================================
     Nav: scrolled state, active section, Singapore clock
  ================================================================= */
  const nav = $("#nav");
  const onScroll = () => nav.classList.toggle("is-scrolled", window.scrollY > 40);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  const links = new Map($$(".nav nav a").map((a) => [a.getAttribute("href").slice(1), a]));
  const spy = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const a = links.get(en.target.id);
      if (a && en.isIntersecting) {
        links.forEach((l) => l.classList.remove("is-active"));
        a.classList.add("is-active");
      }
    }
  }, { rootMargin: "-45% 0px -50% 0px" });
  links.forEach((_, id) => { const el = document.getElementById(id); if (el) spy.observe(el); });

  const clock = $("#clock");
  const fmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" });
  const tick = () => { clock.textContent = fmt.format(new Date()); };
  tick(); setInterval(tick, 15000);
  $("#year").textContent = new Date().getFullYear();

  /* ================================================================
     Projects: accordion + a small bespoke visual for each one
  ================================================================= */
  const vizzes = new Map();

  function sizeCanvas(c) {
    const r = c.getBoundingClientRect();
    c.width = Math.round(r.width * DPR);
    c.height = Math.round(r.height * DPR);
    const ctx = c.getContext("2d");
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }

  function makeRng(seed) {
    return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  }
  function gauss(rng) {
    let u = 0, v = 0;
    while (!u) u = rng();
    while (!v) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function axisLabel(ctx, text, x, y, align = "left") {
    ctx.fillStyle = "#8d93a2";
    ctx.font = "12px 'Instrument Sans', sans-serif";
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
  }

  const VIZ = {
    // Monte Carlo race sims: gap to rival per lap, coloured by outcome.
    pitwall(canvas) {
      const rng = makeRng(42);
      const laps = 57, sims = 70, paths = [];
      let wins = 0;
      for (let s = 0; s < sims; s++) {
        let gap = 0;
        const myPit = 19 + Math.floor(rng() * 4);
        const rivalPit = 21 + Math.floor(gauss(rng) * 3);
        const p = [0];
        for (let l = 1; l <= laps; l++) {
          const myAge = l < myPit ? l : l - myPit;
          const rvAge = l < rivalPit ? l : l - rivalPit;
          gap += (rvAge - myAge) * 0.045 + gauss(rng) * 0.35;
          if (l === myPit) gap -= 21 + gauss(rng) * 0.8;
          if (l === rivalPit) gap += 21 + gauss(rng) * 0.8;
          p.push(gap);
        }
        if (gap > 0) wins++;
        paths.push(p);
      }
      return (t) => {
        const { ctx, w, h } = sizeCanvas(canvas);
        const pad = { l: 36, r: 16, t: 34, b: 30 };
        const X = (l) => pad.l + (l / laps) * (w - pad.l - pad.r);
        const Y = (g) => pad.t + (1 - (g + 28) / 56) * (h - pad.t - pad.b);
        ctx.strokeStyle = "#1f2430"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(pad.l, Y(0)); ctx.lineTo(w - pad.r, Y(0)); ctx.stroke();
        const upto = Math.floor(laps * Math.min(1, t));
        for (const p of paths) {
          const win = p[laps] > 0;
          ctx.strokeStyle = win ? "rgba(255,179,71,0.28)" : "rgba(83,97,255,0.32)";
          ctx.beginPath();
          for (let l = 0; l <= upto; l++) l ? ctx.lineTo(X(l), Y(p[l])) : ctx.moveTo(X(l), Y(p[l]));
          ctx.stroke();
        }
        axisLabel(ctx, w < 460 ? "Gap to rival (s)" : "Gap to rival (s), 70 simulated races", pad.l, 20);
        axisLabel(ctx, "Lap 57", w - pad.r, h - 10, "right");
        axisLabel(ctx, "Lap 1", pad.l, h - 10);
        if (t >= 1) {
          ctx.fillStyle = "#ffb347";
          ctx.font = "600 13px 'Instrument Sans', sans-serif";
          ctx.textAlign = "right";
          ctx.fillText(`${w < 460 ? "Wins" : "Undercut wins"} ${Math.round((wins / sims) * 100)}% of sims`, w - pad.r, 20);
        }
      };
    },

    // Observed delay risk, then a forecast fan for 3 to 12 hours out.
    aerocast(canvas) {
      const rng = makeRng(9);
      const obs = [];
      let v = 0.22;
      for (let i = 0; i <= 24; i++) { v += gauss(rng) * 0.03 + (i > 16 ? 0.012 : 0); obs.push(Math.max(0.05, Math.min(0.9, v))); }
      const fc = [];
      let m = obs[obs.length - 1];
      for (let i = 0; i <= 24; i++) { m += 0.012 * Math.sin(i / 5) + 0.006; fc.push(Math.min(0.92, m)); }
      return (t) => {
        const { ctx, w, h } = sizeCanvas(canvas);
        const pad = { l: 36, r: 16, t: 34, b: 30 };
        const X = (hr) => pad.l + ((hr + 12) / 24) * (w - pad.l - pad.r);
        const Y = (p) => pad.t + (1 - p) * (h - pad.t - pad.b);
        // the 3 to 12h window the model is actually judged on
        ctx.fillStyle = "rgba(255,179,71,0.05)";
        ctx.fillRect(X(3), pad.t, X(12) - X(3), h - pad.t - pad.b);
        ctx.strokeStyle = "#1f2430";
        ctx.beginPath(); ctx.moveTo(X(0), pad.t); ctx.lineTo(X(0), h - pad.b); ctx.stroke();

        ctx.strokeStyle = "#ece8df"; ctx.lineWidth = 1.5;
        ctx.beginPath();
        obs.forEach((p, i) => { const x = X(-12 + i / 2); i ? ctx.lineTo(x, Y(p)) : ctx.moveTo(x, Y(p)); });
        ctx.stroke();

        const n = Math.floor(24 * Math.min(1, t));
        for (const [k, a] of [[0.22, 0.12], [0.11, 0.22]]) {
          ctx.fillStyle = `rgba(83,97,255,${a})`;
          ctx.beginPath();
          for (let i = 0; i <= n; i++) ctx.lineTo(X(i / 2), Y(fc[i] + k * Math.sqrt(i / 24)));
          for (let i = n; i >= 0; i--) ctx.lineTo(X(i / 2), Y(fc[i] - k * Math.sqrt(i / 24)));
          ctx.closePath(); ctx.fill();
        }
        ctx.strokeStyle = "#ffb347"; ctx.lineWidth = 2;
        ctx.beginPath();
        for (let i = 0; i <= n; i++) i ? ctx.lineTo(X(i / 2), Y(fc[i])) : ctx.moveTo(X(0), Y(fc[0]));
        ctx.stroke();

        axisLabel(ctx, "Severe-delay risk", pad.l, 20);
        axisLabel(ctx, "now", X(0), h - 10, "center");
        axisLabel(ctx, "-12h", pad.l, h - 10);
        axisLabel(ctx, "+12h", w - pad.r, h - 10, "right");
        axisLabel(ctx, "forecast window", (X(3) + X(12)) / 2, pad.t + 16, "center");
      };
    },

    // Causal attention pattern. Hover a row to read it.
    gpt(canvas) {
      const toks = ["The", " model", " learns", " which", " words", " matter", " to", " the", " next", " one"];
      const n = toks.length;
      const rng = makeRng(3);
      const A = [];
      for (let i = 0; i < n; i++) {
        const logits = [];
        for (let j = 0; j <= i; j++) logits.push(gauss(rng) * 0.9 + (j === i ? 1.2 : 0) + (j === 0 ? 0.8 : 0) + (i - j === 1 ? 0.6 : 0));
        const mx = Math.max(...logits);
        const ex = logits.map((x) => Math.exp(x - mx));
        const sum = ex.reduce((a, b) => a + b, 0);
        A.push(ex.map((x) => x / sum));
      }
      let hover = -1, geom = null;
      canvas.addEventListener("pointermove", (e) => {
        if (!geom) return;
        const r = canvas.getBoundingClientRect();
        const y = e.clientY - r.top;
        const row = Math.floor((y - geom.y0) / geom.cell);
        const nh = row >= 0 && row < n ? row : -1;
        if (nh !== hover) { hover = nh; render(1); }
      });
      canvas.addEventListener("pointerleave", () => { hover = -1; render(1); });

      function render(t) {
        const { ctx, w, h } = sizeCanvas(canvas);
        const labelW = 64;
        const cell = Math.min((w - labelW - 24) / n, (h - 70) / n);
        const x0 = labelW + 8, y0 = 34;
        geom = { cell, y0 };
        ctx.font = "12px 'Instrument Sans', sans-serif";
        for (let i = 0; i < n; i++) {
          ctx.fillStyle = hover === i ? "#ffb347" : "#8d93a2";
          ctx.textAlign = "right";
          ctx.fillText(toks[i].trim(), labelW, y0 + i * cell + cell * 0.65);
          for (let j = 0; j < n; j++) {
            const x = x0 + j * cell, y = y0 + i * cell;
            if (j > i) {
              ctx.fillStyle = "#0d1016";
              ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
              continue;
            }
            const show = (i * n + j) / (n * n) <= t;
            const v = show ? A[i][j] : 0;
            const dim = hover >= 0 && hover !== i ? 0.35 : 1;
            ctx.globalAlpha = dim;
            ctx.fillStyle = LUT[Math.round(Math.pow(v, 0.6) * 63)];
            ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
            ctx.globalAlpha = 1;
          }
        }
        axisLabel(ctx, hover >= 0 ? `"${toks[hover].trim()}" attends to the words before it` : "Causal self-attention, one head", x0, 20);
        axisLabel(ctx, "Upper triangle is masked: no peeking ahead", x0, y0 + n * cell + 22);
      }
      return render;
    },

    // A prompt, then generated bases arriving one at a time.
    dna(canvas) {
      const B = "ACGT";
      const COL = { A: "#ffb347", C: "#5361ff", G: "#ece8df", T: "#8d93a2" };
      const rng = makeRng(11);
      const seq = Array.from({ length: 400 }, () => B[Math.floor(rng() * 4)]);
      const prompt = 14;
      return (t, now = 0) => {
        const { ctx, w, h } = sizeCanvas(canvas);
        const cw = 17, ch = 24, perRow = Math.floor((w - 32) / cw);
        const rowsN = Math.floor((h - 70) / ch);
        const total = perRow * rowsN;
        const gen = Math.min(total, prompt + Math.floor((now / 70) % (total + 30)));
        ctx.font = "600 14px 'Instrument Sans', sans-serif";
        ctx.textAlign = "center";
        for (let k = 0; k < gen && k < total; k++) {
          const r = Math.floor(k / perRow), c = k % perRow;
          const base = seq[k % seq.length];
          ctx.globalAlpha = k < prompt ? 0.45 : k === gen - 1 ? 1 : 0.85;
          ctx.fillStyle = COL[base];
          ctx.fillText(base, 16 + c * cw + cw / 2, 46 + r * ch);
        }
        ctx.globalAlpha = 1;
        const k = gen, r = Math.floor(k / perRow), c = k % perRow;
        if (k < total && Math.floor(now / 400) % 2 === 0) {
          ctx.fillStyle = "#ffb347";
          ctx.fillRect(16 + c * cw + 3, 32 + r * ch, 2, 18);
        }
        axisLabel(ctx, "Faded: prompt. Bright: sampled one base at a time", 16, 20);
      };
    },

    // A route up a wall, climbed hold by hold.
    cliff(canvas) {
      const rng = makeRng(5);
      const holds = Array.from({ length: 34 }, () => ({ x: 0.08 + rng() * 0.84, y: 0.1 + rng() * 0.82, r: 3 + rng() * 6, a: rng() * 6.28 }));
      const route = holds.filter((hld) => Math.abs(hld.x - 0.5 - Math.sin(hld.y * 7) * 0.12) < 0.14).sort((a, b) => b.y - a.y);
      return (t, now = 0) => {
        const { ctx, w, h } = sizeCanvas(canvas);
        for (const hd of holds) {
          const on = route.includes(hd);
          ctx.fillStyle = on ? "#ffb347" : "#2a3040";
          ctx.beginPath();
          for (let k = 0; k < 5; k++) {
            const ang = hd.a + (k / 5) * 6.28;
            const rr = hd.r * (0.7 + 0.3 * Math.sin(k * 2.1 + hd.a));
            ctx.lineTo(hd.x * w + Math.cos(ang) * rr, hd.y * h + Math.sin(ang) * rr);
          }
          ctx.closePath(); ctx.fill();
        }
        if (route.length > 1) {
          ctx.setLineDash([3, 5]);
          ctx.strokeStyle = "rgba(236,232,223,0.35)";
          ctx.beginPath();
          route.forEach((hd, i) => (i ? ctx.lineTo(hd.x * w, hd.y * h) : ctx.moveTo(hd.x * w, hd.y * h)));
          ctx.stroke();
          ctx.setLineDash([]);
          const prog = ((now / 900) % (route.length - 1 + 1.5));
          const i = Math.min(route.length - 2, Math.floor(prog));
          const k = Math.min(1, prog - i);
          const a = route[i], b = route[i + 1];
          const x = (a.x + (b.x - a.x) * k) * w, y = (a.y + (b.y - a.y) * k) * h;
          ctx.fillStyle = "#ece8df";
          ctx.beginPath(); ctx.arc(x, y, 6, 0, 6.28); ctx.fill();
          ctx.strokeStyle = "rgba(236,232,223,0.25)";
          ctx.beginPath(); ctx.arc(x, y, 12, 0, 6.28); ctx.stroke();
        }
        axisLabel(ctx, "Highlighted route, practised in an immersive space", 16, 22);
      };
    },
  };

  let vizRaf = 0;
  const live = new Set();
  function loop(now) {
    for (const v of live) {
      const t = Math.min(1, (now - v.t0) / 1200);
      v.render(reduceMotion ? 1 : t, reduceMotion ? 1e5 : now - v.t0);
      if (!v.continuous && t >= 1) live.delete(v);
    }
    vizRaf = live.size ? requestAnimationFrame(loop) : 0;
  }

  $$(".project").forEach((li) => {
    const btn = $(".project-row", li);
    const body = $(".project-body", li);
    const canvas = $(".viz", li);
    const kind = li.dataset.viz;
    btn.addEventListener("click", () => {
      const open = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", String(!open));
      body.hidden = open;
      if (open) {
        const v = vizzes.get(li);
        if (v) live.delete(v);
        return;
      }
      body.classList.remove("is-opening"); void body.offsetWidth; body.classList.add("is-opening");
      let v = vizzes.get(li);
      if (!v) {
        v = { render: VIZ[kind](canvas), continuous: kind === "dna" || kind === "cliff" };
        vizzes.set(li, v);
      }
      v.t0 = performance.now();
      live.add(v);
      if (!vizRaf) vizRaf = requestAnimationFrame(loop);
    });
  });
  // open the first project so the section never looks empty
  $(".project .project-row")?.click();

  window.addEventListener("resize", () => {
    vizzes.forEach((v, li) => { if (!$(".project-body", li).hidden && !live.has(v)) v.render(1, 1e5); });
  });

  /* ================================================================
     Singing card: a voice-like envelope that only moves on hover
  ================================================================= */
  const wave = $(".wave");
  if (wave) {
    const bars = Array.from({ length: 56 }, () => wave.appendChild(document.createElement("i")));
    const rest = (i) => 18 + 30 * Math.sin(i * 0.23) ** 2 * Math.sin(i * 0.07 + 0.4) ** 2;
    bars.forEach((b, i) => b.style.setProperty("--h", rest(i) + "%"));
    let raf = 0, t0 = 0;
    const sing = (now) => {
      const t = (now - t0) / 1000;
      bars.forEach((b, i) => {
        const env = Math.sin(Math.PI * ((i / bars.length + t * 0.25) % 1));
        const h = 10 + 85 * env * (0.55 + 0.45 * Math.abs(Math.sin(t * 9 + i * 0.7)));
        b.style.setProperty("--h", h.toFixed(1) + "%");
      });
      raf = requestAnimationFrame(sing);
    };
    const card = wave.closest(".off-item");
    card.addEventListener("pointerenter", () => { if (reduceMotion) return; t0 = performance.now(); raf = requestAnimationFrame(sing); });
    card.addEventListener("pointerleave", () => { cancelAnimationFrame(raf); bars.forEach((b, i) => b.style.setProperty("--h", rest(i) + "%")); });
  }

  /* ================================================================
     Email copy + keyboard shortcuts
  ================================================================= */
  const emailBtn = $("#email");
  const hint = $("#email-hint");
  async function copyEmail() {
    const addr = emailBtn.dataset.email;
    try {
      await navigator.clipboard.writeText(addr);
      hint.textContent = "Copied";
      emailBtn.classList.add("is-copied");
      setTimeout(() => { hint.textContent = "Click to copy"; emailBtn.classList.remove("is-copied"); }, 1800);
    } catch {
      location.href = "mailto:" + addr;
    }
  }
  emailBtn.addEventListener("click", copyEmail);

  window.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest("input, textarea, [contenteditable]")) return;
    const k = e.key.toLowerCase();
    if (k === "g") window.open("https://github.com/AbhiroopVerma", "_blank", "noopener");
    else if (k === "l") window.open("https://www.linkedin.com/in/abhiroopverma", "_blank", "noopener");
    else if (k === "e") { $("#contact").scrollIntoView(); copyEmail(); }
    else if (k === "w") field.clearWalls();
  });
})();
