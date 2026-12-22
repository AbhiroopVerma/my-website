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
        ctx.strokeStyle = `rgba(255,${79 + band * 30},${163 - band * 50},${0.12 + band * 0.12})`;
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
        "Every dot is a state. Tap to move the reward. The glow is value iteration running Bellman updates live, and the bright dots are agents following the greedy policy to it.";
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
    // Exploitability of the average strategy on Kuhn poker, log-log.
    cfr(canvas) {
      const curve = (T, a, p, wob) => a * Math.pow(T / 10, -p) * (1 + wob * Math.sin(Math.log(T) * 7.3));
      return (t) => {
        const { ctx, w, h } = sizeCanvas(canvas);
        const pad = { l: 44, r: 16, t: 40, b: 34 };
        const lx = (T) => pad.l + (Math.log10(T) - 1) / 3 * (w - pad.l - pad.r);
        const ly = (e) => pad.t + (Math.log10(0.3) - Math.log10(e)) / (Math.log10(0.3) - Math.log10(5e-5)) * (h - pad.t - pad.b);
        ctx.strokeStyle = "#1f2430"; ctx.lineWidth = 1;
        for (const e of [1e-1, 1e-2, 1e-3, 1e-4]) {
          ctx.beginPath(); ctx.moveTo(pad.l, ly(e)); ctx.lineTo(w - pad.r, ly(e)); ctx.stroke();
          axisLabel(ctx, `10${["⁻¹", "⁻²", "⁻³", "⁻⁴"][Math.round(-Math.log10(e)) - 1]}`, pad.l - 8, ly(e) + 4, "right");
        }
        const end = 1 + 3 * Math.min(1, t);
        const line = (a, p, wob, style, width, dash) => {
          ctx.setLineDash(dash || []); ctx.strokeStyle = style; ctx.lineWidth = width;
          ctx.beginPath();
          for (let k = 1; k <= end + 1e-9; k += 0.02) { const T = 10 ** k; const x = lx(T), y = ly(curve(T, a, p, wob)); k === 1 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
          ctx.stroke(); ctx.setLineDash([]);
        };
        line(0.08, 0.5, 0, "rgba(141,147,162,0.6)", 1, [4, 4]);
        line(0.08, 0.514, 0.05, "#5361ff", 2);
        line(0.08, 0.954, 0.06, "#ff8a3d", 2);
        axisLabel(ctx, "Exploitability on Kuhn poker, chips per hand", pad.l, 20);
        axisLabel(ctx, "10 iterations", pad.l, h - 10);
        axisLabel(ctx, "10,000", w - pad.r, h - 10, "right");
        if (t >= 1) {
          ctx.font = "600 12px 'Instrument Sans', sans-serif"; ctx.textAlign = "left";
          const T2 = 10 ** 2.7;
          ctx.fillStyle = "#ff8a3d"; ctx.fillText("alternating updates, ends at 1.1×10⁻⁴", pad.l + 8, ly(2.5e-4));
          ctx.fillStyle = "#8f9aff"; ctx.fillText("simultaneous, ends at 2.3×10⁻³", lx(T2), ly(curve(T2, 0.08, 0.514, 0)) - 14);
        }
        axisLabel(ctx, "Dashed: the 1/√T bound", w - pad.r, 20, "right");
      };
    },

    // Who leads after the pit cycle, real vs model, by laps between stops.
    pitwall(canvas) {
      const buckets = ["1", "2", "3-4", "5-8", "9-20"];
      const real = [43, 59, 75, 82, 74], model = [51, 67, 73, 78, 72];
      return (t) => {
        const { ctx, w, h } = sizeCanvas(canvas);
        const pad = { l: 40, r: 16, t: 48, b: 46 };
        const ih = h - pad.t - pad.b, gw = (w - pad.l - pad.r) / buckets.length;
        const Y = (p) => pad.t + (1 - p / 100) * ih;
        ctx.strokeStyle = "#1f2430"; ctx.lineWidth = 1;
        for (const p of [0, 50, 100]) {
          ctx.beginPath(); ctx.moveTo(pad.l, Y(p)); ctx.lineTo(w - pad.r, Y(p)); ctx.stroke();
          axisLabel(ctx, p + "%", pad.l - 6, Y(p) + 4, "right");
        }
        const k = Math.min(1, t);
        buckets.forEach((b, i) => {
          const x0 = pad.l + i * gw, bw = Math.min(26, gw * 0.3);
          const cx = x0 + gw / 2;
          ctx.fillStyle = "#ece8df"; ctx.fillRect(cx - bw - 2, Y(real[i] * k), bw, Y(0) - Y(real[i] * k));
          ctx.fillStyle = "#ff8a3d"; ctx.fillRect(cx + 2, Y(model[i] * k), bw, Y(0) - Y(model[i] * k));
          axisLabel(ctx, b, cx, h - 26, "center");
        });
        axisLabel(ctx, "laps between the two stops", (pad.l + w - pad.r) / 2, h - 8, "center");
        axisLabel(ctx, "First stopper ahead after the cycle, 992 real cycles", pad.l, 20);
        ctx.fillStyle = "#ece8df"; ctx.fillRect(pad.l, 30, 9, 9); axisLabel(ctx, "real", pad.l + 14, 39);
        ctx.fillStyle = "#ff8a3d"; ctx.fillRect(pad.l + 52, 30, 9, 9); axisLabel(ctx, "model", pad.l + 66, 39);
      };
    },

    // Weighted lateness of each plan in the digital twin.
    oos(canvas) {
      const rows = [
        ["Current plan", 4945, "#8d93a2"],
        ["Berth + crane optimiser alone", 68807, "#5361ff"],
        ["Joint planner", 9192, "#8d93a2"],
        ["Twin-guided search", 4557, "#ff8a3d"],
      ];
      return (t) => {
        const { ctx, w, h } = sizeCanvas(canvas);
        const pad = { l: 16, r: 16, t: 46 };
        const rowH = (h - pad.t - 40) / rows.length;
        const max = 68807, k = Math.min(1, t);
        rows.forEach(([name, v, col], i) => {
          const y = pad.t + i * rowH;
          axisLabel(ctx, name, pad.l, y + 14);
          const bw = Math.max(3, (v / max) * (w - pad.l - pad.r - 70) * k);
          ctx.fillStyle = col; ctx.fillRect(pad.l, y + 22, bw, Math.min(16, rowH * 0.3));
          ctx.fillStyle = col === "#8d93a2" ? "#ece8df" : col;
          ctx.font = "600 12px 'Instrument Sans', sans-serif"; ctx.textAlign = "left";
          ctx.fillText(Math.round(v * k).toLocaleString(), pad.l + bw + 8, y + 34);
        });
        axisLabel(ctx, "Weighted lateness in the digital twin, lower is better", pad.l, 20);
        axisLabel(ctx, "Synthetic port scenario, 20 paired simulations", pad.l, h - 12);
      };
    },

    // The risk model's catch rate against picking flights at random.
    aerocast(canvas) {
      const groups = [
        ["Severe delays caught, reviewing the top 20% of flights", [["model", 55, "#ff8a3d"], ["random pick", 20, "#5361ff"]], (v) => v + "%", 100],
        ["Precision-recall AUC", [["model", 0.18, "#ff8a3d"], ["base rate", 0.12, "#5361ff"]], (v) => v.toFixed(2), 0.3],
      ];
      return (t) => {
        const { ctx, w, h } = sizeCanvas(canvas);
        const pad = 16, k = Math.min(1, t);
        const gh = (h - 40) / groups.length;
        groups.forEach(([title, bars, fmt, max], gi) => {
          const y0 = 24 + gi * gh;
          axisLabel(ctx, title, pad, y0 + 6);
          bars.forEach(([lab, v, col], bi) => {
            const y = y0 + 22 + bi * 34;
            axisLabel(ctx, lab, pad, y + 13);
            const x = pad + 84, bw = Math.max(3, (v / max) * (w - x - pad - 50) * k);
            ctx.fillStyle = col; ctx.fillRect(x, y + 2, bw, 14);
            ctx.fillStyle = col; ctx.font = "600 12px 'Instrument Sans', sans-serif"; ctx.textAlign = "left";
            ctx.fillText(fmt(v), x + bw + 8, y + 14);
          });
        });
        axisLabel(ctx, "Leakage-safe, calibrated, tested on unseen 2025 data", pad, h - 12);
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
          ctx.fillStyle = hover === i ? "#ff8a3d" : "#8d93a2";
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
      const COL = { A: "#ff8a3d", C: "#5361ff", G: "#ece8df", T: "#8d93a2" };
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
          ctx.fillStyle = "#ff8a3d";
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
          ctx.fillStyle = on ? "#ff8a3d" : "#2a3040";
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
      v.render(reduceMotion ? 1 : Math.max(0, t), reduceMotion ? 1e5 : Math.max(0, now - v.t0));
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
     Turn-Image: the 16,384 pixels of The Starry Night, which can also
     stand as a cat or line up from dark to light. The places come from
     a finished run of the real app (assets/turn-image.bin: a uint16
     source pixel per target place, then the source's RGB bytes). The
     walk here is a light stand-in for the app's crowd simulation.
     Hover shoves the pixels, click sends them to the other picture.
  ================================================================= */
  (() => {
    const canvas = $("#turn-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const note = $("#turn-note");
    const buttons = $$("#turn .fun-modes button");
    const SIDE = 128, N = SIDE * SIDE, WALK = 3400, SPREAD = 0.3, REACH = 11;
    const TEXT = {
      painting: ["The Starry Night, drawn with 16,384 loose pixels", "16,384 pixels, minding their own business."],
      cat: ["A cat made from the pixels of The Starry Night", "Same 16,384 pixels, now a cat. Not one was recoloured."],
      sorted: ["The same pixels sorted from dark to light", "Sort the painting or sort the cat, you get exactly this. Same pixels, new order."],
    };
    const homes = {};                      // mode -> x, y of every pixel, in cells
    const from = new Float32Array(N * 2), pos = new Float32Array(N * 2);
    const push = new Float32Array(N * 2), vel = new Float32Array(N * 2);
    const bend = new Float32Array(N), delay = new Float32Array(N);
    const colour = new Uint32Array(N);
    let mode = "painting", t0 = -1e9, cell = 0, size = 0, img, buf;
    let loaded = false, running = false, visible = false, greeted = false, last = 0;
    const hover = { x: 0, y: 0, on: false };

    function unpack(buffer) {
      const places = new Uint16Array(buffer, 0, N), rgb = new Uint8Array(buffer, N * 2, N * 3);
      const at = (order) => {
        const out = new Float32Array(N * 2);
        for (let k = 0; k < N; k++) { out[order[k] * 2] = k % SIDE; out[order[k] * 2 + 1] = (k / SIDE) | 0; }
        return out;
      };
      const order = Array.from({ length: N }, (_, i) => i);
      const light = (i) => rgb[i * 3] * 0.3 + rgb[i * 3 + 1] * 0.59 + rgb[i * 3 + 2] * 0.11;
      homes.painting = at(order);
      homes.cat = at(places);
      homes.sorted = at(order.sort((a, b) => light(a) - light(b) || a - b));
      const bytes = new Uint8Array(colour.buffer);
      for (let i = 0; i < N; i++) {
        bytes.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255], i * 4);
        // neighbours leave together and curve the same way, so the crowd flows
        const x = i % SIDE, y = (i / SIDE) | 0;
        bend[i] = 0.34 * Math.sin(x * 0.055 + 1) * Math.cos(y * 0.06);
        delay[i] = SPREAD * (0.5 + 0.4 * Math.sin(x * 0.07 + y * 0.04) + 0.1 * Math.random());
      }
      pos.set(homes[mode]); from.set(pos);
      loaded = true;
    }

    function resize() {
      const w = canvas.getBoundingClientRect().width;
      const c = Math.max(3, Math.min(8, Math.round((w * DPR) / SIDE)));
      if (!w || c === cell) return;
      cell = c; size = SIDE * cell;
      canvas.width = canvas.height = size;
      img = ctx.createImageData(size, size);
      buf = new Uint32Array(img.data.buffer);
    }

    const walking = (now) => now - t0 < WALK;

    function place(now) {
      const home = homes[mode], t = Math.min(1, (now - t0) / WALK);
      for (let i = 0; i < N; i++) {
        const a = i * 2, b = a + 1;
        let k = Math.max(0, Math.min(1, (t - delay[i]) / (1 - SPREAD)));
        k = k * k * k * (k * (k * 6 - 15) + 10);
        const dx = home[a] - from[a], dy = home[b] - from[b], s = Math.sin(Math.PI * k) * bend[i];
        pos[a] = from[a] + dx * k - dy * s;
        pos[b] = from[b] + dy * k + dx * s;
      }
    }

    // The cursor pushes, a spring brings everyone back. True while anything still moves.
    function shove(dt) {
      const f = dt / 16.7, drag = Math.pow(0.86, f);
      let moving = false;
      for (let a = 0; a < N * 2; a += 2) {
        if (hover.on) {
          const dx = pos[a] + push[a] - hover.x, dy = pos[a + 1] + push[a + 1] - hover.y;
          const d = Math.hypot(dx, dy);
          if (d < REACH) {
            const g = ((1 - d / REACH) * 0.9 * f) / (d || 1);
            vel[a] += dx * g; vel[a + 1] += dy * g;
          }
        }
        if (!vel[a] && !vel[a + 1] && !push[a] && !push[a + 1]) continue;
        for (let b = a; b < a + 2; b++) {
          vel[b] = (vel[b] - push[b] * 0.045 * f) * drag;
          push[b] += vel[b] * f;
        }
        if (Math.abs(push[a]) + Math.abs(push[a + 1]) + Math.abs(vel[a]) + Math.abs(vel[a + 1]) < 0.04)
          push[a] = push[a + 1] = vel[a] = vel[a + 1] = 0;
        else moving = true;
      }
      return moving;
    }

    function draw() {
      if (!cell) return;
      buf.fill(0);
      const max = size - cell;
      for (let i = 0; i < N; i++) {
        const x = Math.max(0, Math.min(max, Math.round((pos[i * 2] + push[i * 2]) * cell)));
        const y = Math.max(0, Math.min(max, Math.round((pos[i * 2 + 1] + push[i * 2 + 1]) * cell)));
        for (let r = 0, o = y * size + x; r < cell; r++, o += size) buf.fill(colour[i], o, o + cell);
      }
      ctx.putImageData(img, 0, 0);
    }

    function frame(now) {
      if (!running) return;
      const dt = Math.min(34, now - last); last = now;
      place(now);
      const moving = shove(dt);
      draw();
      if (walking(now) || moving || hover.on) requestAnimationFrame(frame);
      else running = false;
    }
    function wake() {
      if (reduceMotion || running || !loaded || !visible || document.hidden) return;
      running = true; last = performance.now(); requestAnimationFrame(frame);
    }

    function show(next) {
      greeted = true;
      if (!loaded || next === mode) return;
      from.set(pos);
      mode = next;
      t0 = reduceMotion ? -1e9 : performance.now();
      canvas.setAttribute("aria-label", TEXT[mode][0]);
      note.textContent = TEXT[mode][1];
      buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
      if (reduceMotion) { place(performance.now()); draw(); } else wake();
    }

    buttons.forEach((b) => b.addEventListener("click", () => show(b.dataset.mode)));
    canvas.addEventListener("click", () => show(mode === "cat" ? "painting" : "cat"));
    canvas.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      const r = canvas.getBoundingClientRect();
      hover.x = ((e.clientX - r.left) / r.width) * SIDE; hover.y = ((e.clientY - r.top) / r.height) * SIDE;
      hover.on = true; wake();
    });
    canvas.addEventListener("pointerleave", () => { hover.on = false; });

    // Fetch when the card is close, then turn into the cat once it is properly on screen.
    const near = new IntersectionObserver(([en]) => {
      if (!en.isIntersecting) return;
      near.disconnect();
      fetch("assets/turn-image.bin")
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then((b) => { unpack(b); resize(); draw(); greet(); wake(); })
        .catch(() => { $("#turn").hidden = true; $("#turn-image").classList.add("no-canvas"); });
    }, { rootMargin: "600px" });
    near.observe(canvas);

    let centred = false;
    function greet() {
      if (!centred || !loaded || greeted || reduceMotion) return;
      greeted = true;
      setTimeout(() => { if (mode === "painting") show("cat"); }, 900);
    }
    new IntersectionObserver(([en]) => {
      visible = en.isIntersecting; centred = en.intersectionRatio > 0.6;
      if (visible) { greet(); wake(); } else running = false;
    }, { threshold: [0, 0.65] }).observe(canvas);
    document.addEventListener("visibilitychange", () => { if (document.hidden) running = false; else wake(); });
    window.addEventListener("resize", () => { if (loaded) { resize(); draw(); } });
  })();

  /* ================================================================
     Midnight Heist: the game's first museum, with its real trained thief.
     assets/midnight-heist.bin is exported from the Midnight-Heist repo:
       36 x [guard x, guard y, guard direction, searchlight direction]
       36 x [one byte per floor tile: 1 = guard sees it, 2 = searchlight does]
       int16 Q-values x 1000 as [floor tile][clock][has gold][action]
     Floor tiles run left to right, top to bottom. One move = one tick.
  ================================================================= */
  (() => {
    const canvas = $("#heist-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const note = $("#heist-note");
    const btn = Object.fromEntries($$("[data-heist]").map((b) => [b.dataset.heist, b]));
    const MAP = [
      "####################",
      "#S.....#.....#....E#",
      "#......#..PP.#.....#",
      "###.####.....###.###",
      "#..................#",
      "#.CC.CC.CCCC.CC.CC.#",
      "#..................#",
      "###.####.....###.###",
      "#......#..PP.#.....#",
      "#......#.....#..K..#",
      "#......#.....#.....#",
      "#......#.....#..$..#",
      "####################",
    ];
    const C = 20, R = 13, L = 36, WAIT = 4;
    const MOVES = [[0, -1], [0, 1], [-1, 0], [1, 0], [0, 0]];   // up, down, left, right, wait
    const FACING = [0, 2, 3, 1];                                 // action -> N E S W
    const KEYS = { arrowup: 0, w: 0, arrowdown: 1, s: 1, arrowleft: 2, a: 2, arrowright: 3, d: 3, " ": WAIT };
    const NAMES = ["up", "down", "left", "right", "wait"];
    const YOU = "#7fd4ff", AI = "#ff4fa3", GOLD = "#ffc94d", GUARD = "#ff5c5c";
    const GRADE = {
      Brilliant: ["#7fe3ff", "The only move that kept you alive."],
      Best: ["#5ae696", "Exactly what the AI would do."],
      Good: ["#aadc96", "Close enough."],
      Risky: ["#ffb446"], Blunder: ["#ff5c5c"],
      Uncharted: ["#9a98ad", "The AI never practised this spot, so no grade."],
    };

    const floor = [], tileId = new Map();
    let S, G, E, K;
    MAP.forEach((row, y) => [...row].forEach((ch, x) => {
      if (ch === "K") K = [x, y];
      if ("#CPK".includes(ch)) return;
      tileId.set(y * C + x, floor.length); floor.push([x, y]);
      if (ch === "S") S = [x, y]; else if (ch === "$") G = [x, y]; else if (ch === "E") E = [x, y];
    }));
    const id = (x, y) => tileId.get(y * C + x);

    let clockwork, seen, Q;                  // the three parts of the .bin
    let mode = "watch", brain = false, w = 0, prevW = 0, over = null, overAt = 0;
    let you, ai, tally, tag = null, queued = -1, stepAt = -1e9;
    let W = 0, H = 0, cell = 0, backdrop, running = false, visible = false, autoplay = !reduceMotion;

    const lit = (x, y, k) => seen[k * floor.length + id(x, y)];
    const qs = (p, k) => { const o = ((id(p.x, p.y) * L + k) * 2 + p.gold) * 5; return Q.subarray(o, o + 5); };
    const greedy = (p) => { const q = qs(p, w); let a = 0; for (let i = 1; i < 5; i++) if (q[i] > q[a]) a = i; return a; };
    const thief = () => ({ x: S[0], y: S[1], px: S[0], py: S[1], gold: 0, dir: 2, end: "", steps: 0 });

    function newNight() {
      do w = Math.floor(Math.random() * L); while (lit(S[0], S[1], w));
      prevW = w; over = null; tag = null; queued = -1; stepAt = -1e9;
      ai = thief(); you = mode === "play" ? thief() : null;
      tally = { match: 0, graded: 0 };
      say(mode === "watch" ? "Grab the gold, reach the hatch, stay out of the light."
        : coarse ? "Tap where you want to go, or tap yourself to wait. Nothing moves until you do."
        : "Arrow keys to move, space to wait. Nothing moves until you do. The pink ghost is the AI.");
    }
    const say = (text) => { if (note.textContent !== text) note.textContent = text; };

    // Move, pick up, escape, get caught: same order as the real game.
    function walk(p, a) {
      p.px = p.x; p.py = p.y;
      if (p.end) return;
      p.steps++;
      if (a !== WAIT) {
        p.dir = FACING[a];
        const x = p.x + MOVES[a][0], y = p.y + MOVES[a][1];
        if (id(x, y) !== undefined) { p.x = x; p.y = y; }
      }
      if (p.x === G[0] && p.y === G[1]) p.gold = 1;
      if (p.gold && p.x === E[0] && p.y === E[1]) { p.end = "out"; return; }
      const by = lit(p.x, p.y, w) || lit(p.x, p.y, (w + 1) % L);
      if (by) p.end = by & 1 ? "guard" : "searchlight";
    }

    function grade(a) {
      const q = [...qs(you, w)].map((v) => v / 1000), best = Math.max(...q), gap = q[a] - best;
      if (q.every((v) => v === 0)) return "Uncharted";
      if (gap >= -0.002) return best > 0 && best - [...q].sort((m, n) => n - m)[1] > 4 ? "Brilliant" : "Best";
      if (gap > -0.5) return "Good";
      return q[a] < -4 && best > -4 ? "Blunder" : "Risky";
    }

    function step(a) {
      const now = performance.now();
      const had = you && you.gold, move = greedy(ai);
      if (you) {
        const g = grade(a), want = greedy(you);
        if (g !== "Uncharted") { tally.graded++; if (g === "Best" || g === "Brilliant") tally.match++; }
        tag = { text: g, at: now };
        say(`${g}. ${GRADE[g][1] || `The AI would have gone for "${NAMES[want]}".`}`);
        walk(you, a);
      }
      walk(ai, move);
      prevW = w; w = (w + 1) % L; stepAt = now;
      if (you) {
        if (you.end) finish(now);
        else if (you.gold && !had) say("Got the gold. Now get to the hatch, top right.");
      } else {
        if (ai.end) finish(now);
        else if (ai.gold) say("Got the gold. Now for the hatch, top right.");
      }
    }

    function finish(now) {
      over = you || ai; overAt = now;
      const again = coarse ? "Tap to go again." : "Press any arrow to go again.";
      const score = tally.graded ? ` You matched the AI on ${tally.match} of ${tally.graded} moves.` : "";
      if (!you) say(`Out in ${ai.steps} steps, never seen. Your turn?`);
      else if (you.end === "out") say(`You escaped in ${you.steps} steps.${ai.end === "out" ? ` The AI took ${ai.steps}.` : " You beat the AI out!"}${score} ${again}`);
      else say(`Busted by the ${you.end}.${score} ${again}`);
    }

    function resize() {
      const r = canvas.getBoundingClientRect();
      if (!r.width) return;
      W = r.width; H = r.height; cell = W / C;
      canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
      backdrop = document.createElement("canvas");
      backdrop.width = canvas.width; backdrop.height = canvas.height;
      const b = backdrop.getContext("2d");
      b.setTransform(DPR, 0, 0, DPR, 0, 0);
      b.fillStyle = "#0c0c16"; b.fillRect(0, 0, W, H);
      const box = (x, y, pad, col) => { b.fillStyle = col; const e = pad ? 0 : 0.6; b.fillRect((x + pad) * cell, (y + pad) * cell, (1 - 2 * pad) * cell + e, (1 - 2 * pad) * cell + e); };
      const disc = (x, y, rad, col) => { b.fillStyle = col; b.beginPath(); b.arc((x + 0.5) * cell, (y + 0.5) * cell, rad * cell, 0, 6.29); b.fill(); };
      for (let y = 0; y < R; y++) for (let x = 0; x < C; x++) {
        const ch = MAP[y][x];
        if (ch === "#") {
          box(x, y, 0, "#12111d");
          // a lit edge wherever a wall looks down on floor
          if (y + 1 < R && MAP[y + 1][x] !== "#") { b.fillStyle = "#4a4570"; b.fillRect(x * cell, (y + 0.82) * cell, cell + 0.5, cell * 0.18); }
          continue;
        }
        const hall = y >= 4 && y <= 6, vault = x >= 14 && y >= 8;
        box(x, y, 0, hall ? ((x + y) % 2 ? "#38364f" : "#2b293f") : vault ? "#202a3f" : y % 2 ? "#3a2a31" : "#35262d");
        if (vault) box(x, y, 0.04, "#28344c");
      }
      for (const [x0, y0, x1, y1] of [[2, 9, 5, 10], [2, 1, 5, 2], [8, 9, 11, 10]]) {
        b.fillStyle = "#5e1b40"; b.fillRect((x0 + 0.1) * cell, (y0 + 0.1) * cell, (x1 - x0 + 0.8) * cell, (y1 - y0 + 0.8) * cell);
        b.strokeStyle = "#8a4a3a"; b.lineWidth = 1; b.strokeRect((x0 + 0.25) * cell, (y0 + 0.25) * cell, (x1 - x0 + 0.5) * cell, (y1 - y0 + 0.5) * cell);
      }
      MAP.forEach((row, y) => [...row].forEach((ch, x) => {
        if (ch === "C") { box(x, y, 0.06, "#2c2a41"); disc(x, y, 0.36, "#6b6888"); disc(x, y, 0.25, "#8d8aab"); }
        if (ch === "P") { box(x, y, 0.1, "#3a3650"); disc(x, y, 0.22, "#d9c9a8"); disc(x - 0.04, y - 0.06, 0.12, "#f4ead2"); }
        if (ch === "S") {
          const g = b.createRadialGradient((x + 0.5) * cell, (y + 0.5) * cell, 0, (x + 0.5) * cell, (y + 0.5) * cell, 2.2 * cell);
          g.addColorStop(0, "rgba(140,180,255,0.28)"); g.addColorStop(1, "rgba(140,180,255,0)");
          b.fillStyle = g; b.fillRect(cell, cell, 3 * cell, 2 * cell);
        }
      }));
    }

    // The lit tiles are the truth, so the beam is a soft glow clipped to exactly those tiles.
    function beam(k, bit, x, y, rgb, alpha) {
      if (alpha <= 0) return;
      ctx.save();
      ctx.beginPath();
      floor.forEach(([fx, fy], i) => { if (seen[k * floor.length + i] & bit) ctx.rect(fx * cell, fy * cell, cell, cell); });
      ctx.clip();
      const cx = (x + 0.5) * cell, cy = (y + 0.5) * cell;
      const g = ctx.createRadialGradient(cx, cy, cell * 0.3, cx, cy, cell * 4.2);
      g.addColorStop(0, `rgba(${rgb},${0.85 * alpha})`); g.addColorStop(1, `rgba(${rgb},${0.16 * alpha})`);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    function person(x, y, dir, body, face, alpha = 1) {
      const cx = (x + 0.5) * cell, cy = (y + 0.5) * cell, [dx, dy] = [[0, -1], [1, 0], [0, 1], [-1, 0]][dir];
      ctx.globalAlpha = alpha;
      ctx.fillStyle = "rgba(0,0,0,0.4)"; ctx.beginPath(); ctx.ellipse(cx, cy + cell * 0.3, cell * 0.32, cell * 0.14, 0, 0, 6.29); ctx.fill();
      ctx.fillStyle = body; ctx.beginPath(); ctx.arc(cx, cy, cell * 0.36, 0, 6.29); ctx.fill();
      ctx.fillStyle = face; ctx.beginPath(); ctx.arc(cx + dx * cell * 0.08, cy + dy * cell * 0.08, cell * 0.24, 0, 6.29); ctx.fill();
      ctx.fillStyle = body;
      for (const s of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(cx + dx * cell * 0.17 - dy * s * cell * 0.1, cy + dy * cell * 0.17 + dx * s * cell * 0.1, cell * 0.06, 0, 6.29);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    function draw(now) {
      if (!backdrop) return;
      const f = reduceMotion ? 1 : Math.min(1, (now - stepAt) / (you ? 120 : 210)), k = f * f * (3 - 2 * f);
      const mix = (a, b) => a + (b - a) * k;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(backdrop, 0, 0); ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      const star = you || ai;

      if (brain) {
        // max Q of every tile right now: indigo = shaky, amber to white = nearly out
        for (const [x, y] of floor) {
          const q = qs({ x, y, gold: star.gold }, w);
          if (q.every((v) => v === 0)) continue;       // never stood here at this moment
          const v = Math.max(...q) / 1000;
          ctx.fillStyle = LUT[Math.round(Math.max(0, Math.min(1, (v - 2) / 8)) * 63)];
          ctx.globalAlpha = 0.6; ctx.fillRect(x * cell + 1, y * cell + 1, cell - 2, cell - 2);
        }
        ctx.globalAlpha = 1;
      }

      // hatch, gold
      const open = star.gold;
      ctx.fillStyle = open ? "rgba(90,230,150,0.25)" : "rgba(255,92,92,0.14)";
      ctx.fillRect(E[0] * cell, E[1] * cell, cell, cell);
      ctx.strokeStyle = open ? "#5ae696" : "#a14a5c"; ctx.lineWidth = Math.max(1.5, cell * 0.08);
      ctx.strokeRect((E[0] + 0.15) * cell, (E[1] + 0.15) * cell, cell * 0.7, cell * 0.7);
      if (!star.gold) {
        const gx = (G[0] + 0.5) * cell, gy = (G[1] + 0.5) * cell;
        const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, cell * 1.4);
        g.addColorStop(0, "rgba(255,201,77,0.5)"); g.addColorStop(1, "rgba(255,201,77,0)");
        ctx.fillStyle = g; ctx.fillRect(gx - cell * 1.4, gy - cell * 1.4, cell * 2.8, cell * 2);
        ctx.fillStyle = GOLD; ctx.fillRect(gx - cell * 0.26, gy - cell * 0.16, cell * 0.52, cell * 0.32);
        ctx.fillStyle = "#fff0c4"; ctx.fillRect(gx - cell * 0.18, gy - cell * 0.1, cell * 0.36, cell * 0.08);
      }

      // security
      const [ax, ay] = [clockwork[prevW * 4], clockwork[prevW * 4 + 1]], [bx, by, bd, sd] = clockwork.subarray(w * 4, w * 4 + 4);
      const ux = mix(ax, bx), uy = mix(ay, by);
      if (k < 1) { beam(prevW, 1, ux, uy, "255,224,102", 1 - k); beam(prevW, 2, K[0], K[1], "255,79,110", 1 - k); }
      beam(w, 1, ux, uy, "255,224,102", k); beam(w, 2, K[0], K[1], "255,79,110", k);
      const kx = (K[0] + 0.5) * cell, ky = (K[1] + 0.5) * cell;
      ctx.fillStyle = "#4a4664"; ctx.beginPath(); ctx.arc(kx, ky, cell * 0.42, 0, 6.29); ctx.fill();
      const [lx, ly] = [[0, -1], [1, 0], [0, 1], [-1, 0]][sd];
      ctx.fillStyle = "#ff4f6e"; ctx.beginPath(); ctx.arc(kx + lx * cell * 0.14, ky + ly * cell * 0.14, cell * 0.2, 0, 6.29); ctx.fill();
      person(ux, uy, bd, GUARD, "#2a2c4c");

      // thieves
      const drawThief = (p, col, alpha) => {
        const x = mix(p.px, p.x), y = mix(p.py, p.y);
        person(x, y, p.dir, col, "#16203a", alpha);
        if (p.gold) { ctx.globalAlpha = alpha; ctx.fillStyle = GOLD; ctx.fillRect((x + 0.62) * cell, (y + 0.08) * cell, cell * 0.3, cell * 0.22); ctx.globalAlpha = 1; }
      };
      if (you) { if (!ai.end) drawThief(ai, AI, 0.5); drawThief(you, YOU, 1); }
      else drawThief(ai, YOU, 1);

      const label = (text, x, y, size, col) => {
        ctx.font = `700 ${size}px 'Bricolage Grotesque', sans-serif`; ctx.textAlign = "center";
        const half = ctx.measureText(text).width / 2 + 4;
        x = Math.max(half, Math.min(W - half, x));
        ctx.lineWidth = 4; ctx.lineJoin = "round"; ctx.strokeStyle = "rgba(10,10,18,0.9)"; ctx.strokeText(text, x, y);
        ctx.fillStyle = col; ctx.fillText(text, x, y);
      };
      if (tag && !over && (reduceMotion || now - tag.at < 900)) {
        const up = reduceMotion ? 0 : (now - tag.at) / 900;
        ctx.globalAlpha = 1 - up * up;
        const above = you.y > 1 ? -0.25 - up * 0.4 : 1.6 + up * 0.4;
        label(tag.text, (you.x + 0.5) * cell, (you.y + above) * cell, Math.max(13, cell * 0.55), GRADE[tag.text][0]);
        ctx.globalAlpha = 1;
      }
      if (over) {
        const a = reduceMotion ? 1 : Math.min(1, (now - overAt) / 350);
        ctx.fillStyle = `rgba(10,10,18,${0.55 * a})`; ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = a;
        const out = over.end === "out";
        label(out ? "Escaped" : "Busted", W / 2, H / 2 + cell * 0.6, cell * 2.4, out ? "#5ae696" : "#ff5c5c");
        ctx.globalAlpha = 1;
      }
    }

    // Turns are driven by the clock when watching, by the player when playing.
    function frame(now) {
      if (!running) return;
      now = Math.max(now, stepAt);
      if (!you) {
        if (over) { if (now - overAt > 2200) newNight(); }
        else if (autoplay && now - stepAt > 230) step();
      } else if (queued >= 0 && !over && now - stepAt > 120) { const a = queued; queued = -1; step(a); }
      draw(now);
      const still = you ? queued < 0 && now - stepAt > 1200 : !autoplay;
      if (still) running = false; else requestAnimationFrame(frame);
    }
    function wake() {
      if (running || !Q || !visible || document.hidden) return;
      running = true; requestAnimationFrame(frame);
    }

    function act(a) {
      if (over) { if (performance.now() - overAt > 600) { newNight(); wake(); } return; }
      queued = a; wake();
    }
    function start(next) {
      if (!Q) return;
      mode = next; if (next === "watch") autoplay = true;
      btn.watch.setAttribute("aria-pressed", String(next === "watch"));
      btn.play.setAttribute("aria-pressed", String(next === "play"));
      newNight(); wake();
      if (next === "play") canvas.focus({ preventScroll: true });
    }
    btn.watch.addEventListener("click", () => start("watch"));
    btn.play.addEventListener("click", () => start("play"));
    btn.brain.addEventListener("click", () => {
      brain = !brain; btn.brain.setAttribute("aria-pressed", String(brain));
      if (brain) say("Brighter tile, better odds of getting out from there, if you ask the AI.");
      if (Q) { draw(performance.now()); wake(); }
    });
    canvas.addEventListener("keydown", (e) => {
      const a = KEYS[e.key.toLowerCase()];
      if (mode !== "play" || a === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault(); e.stopPropagation();       // no page scroll, no site shortcuts
      act(a);
    });
    canvas.addEventListener("click", (e) => {
      if (mode !== "play") { start("play"); return; }
      const r = canvas.getBoundingClientRect();
      const dx = (e.clientX - r.left) / cell - you.x - 0.5, dy = (e.clientY - r.top) / cell - you.y - 0.5;
      act(Math.hypot(dx, dy) < 0.7 ? WAIT : Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 3 : 2) : dy > 0 ? 1 : 0);
    });

    const near = new IntersectionObserver(([en]) => {
      if (!en.isIntersecting) return;
      near.disconnect();
      fetch("assets/midnight-heist.bin")
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then((b) => {
          const n = floor.length, end = L * 4 + L * n;
          clockwork = new Uint8Array(b, 0, L * 4); seen = new Uint8Array(b, L * 4, L * n);
          Q = new Int16Array(b, end + (end % 2), n * L * 2 * 5);
          resize(); newNight(); draw(performance.now()); wake();
        })
        .catch(() => { $("#heist").hidden = true; $("#midnight-heist").classList.add("no-canvas"); });
    }, { rootMargin: "600px" });
    near.observe(canvas);
    new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) wake(); else running = false; }, { threshold: 0.2 }).observe(canvas);
    document.addEventListener("visibilitychange", () => { if (document.hidden) running = false; else wake(); });
    window.addEventListener("resize", () => { if (Q) { resize(); draw(performance.now()); } });
  })();

  /* ================================================================
     Singing: a vintage radio mic drawn in 1s and 0s. Digit rain
     assembles it, and it sends out waves of digits as it "sings".
     Hover scrambles the digits, click makes it sing louder.
  ================================================================= */
  const mic = (() => {
    const canvas = $("#mic");
    if (!canvas) return null;
    const ctx = canvas.getContext("2d");
    const mask = document.createElement("canvas");
    const mctx = mask.getContext("2d", { willReadFrequently: true });
    const CW = 9, CH = 12, ASP = CH / CW;
    let W = 0, H = 0, cols = 0, rows = 0;
    let lum, solid, reveal, bits, heads = [], waves = [];
    let center = { x: 0, y: 0, r: 0 };
    let env = 0, nextNote = 0, notesLeft = 6;
    let running = false, visible = false, last = 0, lastDraw = 0;
    const hover = { c: -99, r: -99, on: false };

    function roundRect(m, x, y, w, h, r) {
      m.beginPath();
      m.moveTo(x + r, y); m.arcTo(x + w, y, x + w, y + h, r); m.arcTo(x + w, y + h, x, y + h, r);
      m.arcTo(x, y + h, x, y, r); m.arcTo(x, y, x + w, y, r); m.closePath();
    }

    // Draw the mic in grey levels at one pixel per character cell.
    // Units are square (cell width), so the y axis is squashed by ASP.
    function buildMask() {
      mask.width = cols; mask.height = rows;
      const m = mctx;
      m.setTransform(1, 0, 0, 1, 0, 0);
      m.fillStyle = "#000"; m.fillRect(0, 0, cols, rows);
      m.setTransform(1, 0, 0, 1 / ASP, 0, 0);
      const HS = rows * ASP, s = Math.min(cols, HS);
      const cx = cols / 2;
      const bw = s * 0.3, bh = s * 0.56, bx = cx - bw / 2, by = HS * 0.08;

      const metal = (x0, x1) => {
        const g = m.createLinearGradient(x0, 0, x1, 0);
        g.addColorStop(0, "#6a6a6a"); g.addColorStop(0.28, "#ffffff");
        g.addColorStop(0.6, "#a8a8a8"); g.addColorStop(1, "#3c3c3c");
        return g;
      };

      // yoke behind the capsule
      const yokeR = bw / 2 + s * 0.07, yokeY = by + bh * 0.52;
      m.strokeStyle = "#9a9a9a"; m.lineWidth = Math.max(2, s * 0.045);
      m.beginPath(); m.arc(cx, yokeY, yokeR, 0.02 * Math.PI, 0.98 * Math.PI); m.stroke();
      m.fillStyle = "#d8d8d8";
      for (const sx of [-1, 1]) { m.beginPath(); m.arc(cx + sx * yokeR, yokeY, s * 0.035, 0, 6.29); m.fill(); }

      // stem and base
      const stemTop = yokeY + yokeR, baseY = HS * 0.9;
      m.fillStyle = metal(cx - s * 0.03, cx + s * 0.03);
      m.fillRect(cx - s * 0.03, stemTop - 1, s * 0.06, baseY - stemTop);
      m.fillStyle = metal(cx - s * 0.24, cx + s * 0.24);
      m.beginPath(); m.ellipse(cx, baseY, s * 0.24, s * 0.05, 0, 0, 6.29); m.fill();
      m.fillStyle = "#555";
      m.fillRect(cx - s * 0.24, baseY, s * 0.48, s * 0.03);

      // capsule
      m.fillStyle = metal(bx, bx + bw);
      roundRect(m, bx, by, bw, bh, bw * 0.48); m.fill();
      m.save();
      roundRect(m, bx, by, bw, bh, bw * 0.48); m.clip();
      // bright centre spine
      m.fillStyle = "#f2f2f2";
      m.fillRect(cx - bw * 0.07, by, bw * 0.14, bh);
      m.restore();
      // rim
      m.strokeStyle = "#cfcfcf"; m.lineWidth = 1;
      roundRect(m, bx, by, bw, bh, bw * 0.48); m.stroke();

      const data = m.getImageData(0, 0, cols, rows).data;
      lum = new Float32Array(cols * rows);
      for (let i = 0; i < cols * rows; i++) lum[i] = data[i * 4] / 255;
      // capsule silhouette, so waves and rain leave the grille gaps dark
      m.setTransform(1, 0, 0, 1, 0, 0);
      m.fillStyle = "#000"; m.fillRect(0, 0, cols, rows);
      m.setTransform(1, 0, 0, 1 / ASP, 0, 0);
      m.fillStyle = "#fff";
      roundRect(m, bx - 0.5, by - 0.5, bw + 1, bh + 1, bw * 0.5); m.fill();
      const sd = m.getImageData(0, 0, cols, rows).data;
      solid = new Uint8Array(cols * rows);
      for (let i = 0; i < cols * rows; i++) solid[i] = sd[i * 4] > 60 ? 1 : 0;
      // grille ribs: every third row inside the capsule goes dark, except the spine
      const top = Math.round(by / ASP), bottom = Math.round((by + bh) / ASP);
      for (let r = top + 2; r < bottom - 1; r += 3)
        for (let c = 0; c < cols; c++)
          if (solid[r * cols + c] && Math.abs(c + 0.5 - cx) > bw * 0.08) lum[r * cols + c] = 0;
      center = { x: cx, y: by + bh * 0.45, r: bw / 2 + 2 };
    }

    function newHead(c, first) {
      return {
        y: first ? -Math.random() * rows * 0.9 - c % 3 : -Math.random() * rows * 1.5,
        v: 14 + Math.random() * 18,
        len: 5 + Math.floor(Math.random() * 14),
      };
    }

    function resize() {
      const r = canvas.getBoundingClientRect();
      if (!r.width) return;
      W = r.width; H = r.height;
      canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      cols = Math.floor(W / CW); rows = Math.floor(H / CH);
      buildMask();
      reveal = new Uint8Array(cols * rows);
      bits = new Uint8Array(cols * rows).map(() => (Math.random() < 0.5 ? 1 : 0));
      heads = Array.from({ length: cols }, (_, c) => newHead(c, true));
      waves = [];
      if (reduceMotion) {
        reveal.fill(1);
        waves = [0, 5, 10].map((d) => ({ r: center.r + 2 + d, a: 0.8 - d * 0.05 }));
        heads.forEach((hd) => { hd.y = -1e3; });
        draw();
      }
    }

    function sing(now, dt) {
      if (now >= nextNote) {
        const a = 0.55 + Math.random() * 0.45;
        waves.push({ r: center.r, a });
        env = Math.max(env, a);
        if (--notesLeft <= 0) { notesLeft = 5 + Math.floor(Math.random() * 6); nextNote = now + 900 + Math.random() * 700; }
        else nextNote = now + 240 + Math.random() * 380;
      }
      env *= Math.exp(-dt / 380);
      const maxR = Math.hypot(cols, rows * ASP);
      for (const w of waves) { w.r += dt * 0.016; w.a *= Math.exp(-dt / 1400); }
      waves = waves.filter((w) => w.r < maxR && w.a > 0.04);
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      ctx.font = `600 ${CH - 1}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      const glow = 0.85 + env * 0.3;
      for (let c = 0; c < cols; c++) {
        const hd = heads[c];
        for (let r = 0; r < rows; r++) {
          const i = r * cols + c;
          const d = hd.y - r;
          const rain = d >= 0 && d < hd.len ? 1 - d / hd.len : 0;
          if (d >= 0 && d < 1.2) { reveal[i] = 1; bits[i] = Math.random() < 0.5 ? 1 : 0; }

          const dx = c - hover.c, dy = (r - hover.r) * ASP;
          const near = hover.on ? Math.max(0, 1 - Math.hypot(dx, dy) / 6) : 0;
          if (near > 0 && Math.random() < 0.5) bits[i] ^= 1;

          const m = lum[i] * reveal[i];
          const ch = bits[i] ? "1" : "0";
          const x = c * CW, y = r * CH;

          if (m > 0.1) {
            // chrome: grey to white, warming slightly on loud notes and under the cursor
            const v = Math.min(1, m * glow + near * 0.5);
            const g = Math.round(110 + 145 * v);
            ctx.globalAlpha = 0.3 + 0.7 * v;
            ctx.fillStyle = near > 0.2 || (env > 0.7 && v > 0.9) ? "#fff0d6" : `rgb(${g},${g - 4},${g - 14})`;
            ctx.fillText(ch, x, y);
            continue;
          }
          if (solid[i]) continue;

          // waves of digits, left and right of the capsule
          let wv = 0;
          if (waves.length && lum[i] < 0.05) {
            const wx = c + 0.5 - center.x, wy = (r + 0.5) * ASP - center.y;
            if (Math.abs(wy) < Math.abs(wx) * 0.95) {
              const dist = Math.hypot(wx, wy);
              for (const w of waves) {
                const e = 1 - Math.abs(dist - w.r) / 0.9;
                if (e > 0) wv = Math.max(wv, e * w.a * Math.max(0, 1 - (dist - center.r) / (cols * 0.6)));
              }
            }
          }
          if (wv > 0.06) {
            ctx.globalAlpha = Math.min(1, wv + near * 0.4);
            ctx.fillStyle = (c + r) % 2 ? "#ff4fa3" : "#ff8a3d";
            ctx.fillText(ch, x, y);
          } else if (rain > 0 || near > 0) {
            const head = d >= 0 && d < 1;
            ctx.globalAlpha = head ? 0.9 : Math.max(rain * 0.4, near * 0.6);
            ctx.fillStyle = head ? "#ece8df" : "#5361ff";
            ctx.fillText(ch, x, y);
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    function frame(now) {
      if (!running) return;
      const dt = Math.min(64, now - last); last = now;
      for (let c = 0; c < cols; c++) {
        const hd = heads[c];
        hd.y += hd.v * dt / 1000;
        if (hd.y - hd.len > rows) heads[c] = newHead(c, false);
      }
      for (let k = 0; k < 6; k++) { const i = Math.floor(Math.random() * bits.length); bits[i] ^= 1; }
      sing(now, dt);
      if (now - lastDraw > 28) { draw(); lastDraw = now; }
      requestAnimationFrame(frame);
    }

    function setRunning(on) {
      if (reduceMotion) return;
      if (on && !running) { running = true; last = lastDraw = performance.now(); nextNote = last + 1200; requestAnimationFrame(frame); }
      if (!on) running = false;
    }

    if (coarse) { const hint = $(".sing-hint"); if (hint) hint.textContent = "The mic is drawn in ones and zeros. Tap it to make it sing louder."; }
    else { const hint = $(".sing-hint"); if (hint) hint.textContent = "The mic is drawn in ones and zeros. Hover to scramble it, click to make it sing louder."; }
    canvas.addEventListener("pointermove", (e) => {
      const r = canvas.getBoundingClientRect();
      hover.c = (e.clientX - r.left) / CW; hover.r = (e.clientY - r.top) / CH; hover.on = true;
      if (reduceMotion) draw();
    });
    canvas.addEventListener("pointerleave", () => { hover.on = false; if (reduceMotion) draw(); });
    canvas.addEventListener("click", () => {
      if (reduceMotion) return;
      waves.push({ r: center.r, a: 1 }, { r: center.r - 2.5, a: 1 });
      env = 1;
    });

    new IntersectionObserver(([en]) => { visible = en.isIntersecting; setRunning(visible && !document.hidden); })
      .observe(canvas);
    document.addEventListener("visibilitychange", () => setRunning(visible && !document.hidden));
    let rt;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(resize, 150); });
    (document.fonts ? document.fonts.ready : Promise.resolve()).then(resize);
    resize();
    return { resize };
  })();

  /* ================================================================
     About portrait: a background-removed photo rendered as 1s and 0s,
     assembled by digit rain, coloured pink to orange top to bottom.
     Hover scrambles it, click glitches it, and it glitches by itself
     now and then like a bad signal.
  ================================================================= */
  (() => {
    const canvas = $("#portrait");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const img = new Image();
    img.src = "assets/me-mask.png";
    const off = document.createElement("canvas");
    const octx = off.getContext("2d", { willReadFrequently: true });
    const CW = 5, CH = 7;
    let W = 0, H = 0, cols = 0, rows = 0, lum, alpha, bits, reveal, heads = [], rowShift;
    let running = false, visible = false, last = 0, lastDraw = 0, glitchUntil = 0, nextGlitch = 0;
    const hover = { c: -99, r: -99, on: false };
    const PINK = [255, 79, 163], ORANGE = [255, 138, 61], CREAM = [255, 236, 214];

    function build() {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !img.complete || !img.naturalWidth) return false;
      W = r.width; H = r.height;
      canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      cols = Math.floor(W / CW); rows = Math.floor(H / CH);
      // draw the cutout bottom-aligned, cells are taller than wide so squash y
      off.width = cols; off.height = rows;
      octx.clearRect(0, 0, cols, rows);
      const sx = cols / img.naturalWidth, sy = (rows * CH / CW) / img.naturalHeight;
      const s = Math.min(sx, sy) * 1.02;
      const dw = img.naturalWidth * s, dh = img.naturalHeight * s * (CW / CH);
      octx.drawImage(img, (cols - dw) / 2, rows - dh, dw, dh);
      const d = octx.getImageData(0, 0, cols, rows).data;
      lum = new Float32Array(cols * rows); alpha = new Float32Array(cols * rows);
      for (let i = 0; i < cols * rows; i++) { lum[i] = d[i * 4] / 255; alpha[i] = d[i * 4 + 3] / 255; }
      bits = new Uint8Array(cols * rows).map(() => (Math.random() < 0.5 ? 1 : 0));
      reveal = new Uint8Array(cols * rows);
      rowShift = new Int8Array(rows);
      heads = Array.from({ length: cols }, () => ({ y: -Math.random() * rows * 0.8, v: 22 + Math.random() * 26, len: 6 + Math.random() * 16 }));
      if (reduceMotion) { reveal.fill(1); heads.forEach((h) => (h.y = -1e4)); draw(performance.now()); }
      return true;
    }

    const mix = (a, b, k) => a.map((v, j) => Math.round(v + (b[j] - v) * k));

    function draw(now) {
      ctx.clearRect(0, 0, W, H);
      ctx.font = `700 ${CH}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      ctx.textBaseline = "top";
      const glitching = now < glitchUntil;
      for (let r = 0; r < rows; r++) {
        const base = r / rows < 0.55 ? mix(PINK, ORANGE, r / rows / 0.55) : mix(ORANGE, CREAM, (r / rows - 0.55) * 0.5);
        const shift = glitching ? rowShift[r] : 0;
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const hd = heads[c];
          const d = hd.y - r;
          if (d >= 0 && d < 1.3) { reveal[i] = 1; bits[i] = Math.random() < 0.5 ? 1 : 0; }
          const near = hover.on ? Math.max(0, 1 - Math.hypot(c - hover.c, (r - hover.r) * (CH / CW)) / 7) : 0;
          if (near > 0 && Math.random() < 0.45) bits[i] ^= 1;
          const ch = bits[i] ? "1" : "0";
          const x = (c + shift) * CW, y = r * CH;
          const a = alpha[i] * reveal[i];
          if (a > 0.35) {
            // the photo: brightness sets the ink, a floor keeps dark hair and shirt visible
            const v = Math.min(1, Math.pow(lum[i], 1.15) + near * 0.4);
            const col = mix(base, CREAM, v * v * 0.45);
            const fill = near > 0.35 ? "#ffffff" : `rgb(${col[0]},${col[1]},${col[2]})`;
            // a faint pixel underneath each digit so the face reads, digits on top for texture
            ctx.globalAlpha = 0.28 * v * v;
            ctx.fillStyle = fill;
            ctx.fillRect(x, y, CW, CH);
            ctx.globalAlpha = 0.07 + 0.93 * v;
            ctx.fillText(ch, x, y);
          } else {
            const rain = d >= 0 && d < hd.len ? 1 - d / hd.len : 0;
            if (rain > 0 || near > 0) {
              const head = d >= 0 && d < 1;
              ctx.globalAlpha = head ? 0.85 : Math.max(rain * 0.32, near * 0.4);
              ctx.fillStyle = head ? "#fff" : (c % 3 ? "#6254ff" : "#ff4fa3");
              ctx.fillText(ch, x, y);
            }
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    function glitch(now, strength) {
      glitchUntil = now + 140 + strength * 220;
      rowShift.fill(0);
      const bands = 2 + Math.floor(Math.random() * 3 * strength + 1);
      for (let b = 0; b < bands; b++) {
        const r0 = Math.floor(Math.random() * rows), len = 2 + Math.floor(Math.random() * 6);
        const s = Math.round((Math.random() - 0.5) * 8 * strength) || 1;
        for (let r = r0; r < Math.min(rows, r0 + len); r++) rowShift[r] = s;
      }
    }

    function frame(now) {
      if (!running) return;
      const dt = Math.min(64, now - last); last = now;
      for (let c = 0; c < cols; c++) {
        const hd = heads[c];
        hd.y += hd.v * dt / 1000;
        if (hd.y - hd.len > rows) { hd.y = -Math.random() * rows * 1.4; hd.v = 22 + Math.random() * 26; hd.len = 6 + Math.random() * 16; }
      }
      for (let k = 0; k < 10; k++) bits[Math.floor(Math.random() * bits.length)] ^= 1;
      if (now > nextGlitch) { glitch(now, 0.6); nextGlitch = now + 4000 + Math.random() * 5000; }
      if (now - lastDraw > 30) { draw(now); lastDraw = now; }
      requestAnimationFrame(frame);
    }

    function setRunning(on) {
      if (reduceMotion || !cols) return;
      if (on && !running) { running = true; last = lastDraw = performance.now(); nextGlitch = last + 3500; requestAnimationFrame(frame); }
      if (!on) running = false;
    }

    canvas.addEventListener("pointermove", (e) => {
      const r = canvas.getBoundingClientRect();
      hover.c = (e.clientX - r.left) / CW; hover.r = (e.clientY - r.top) / CH; hover.on = true;
      if (reduceMotion) draw(performance.now());
    });
    canvas.addEventListener("pointerleave", () => { hover.on = false; if (reduceMotion) draw(performance.now()); });
    canvas.addEventListener("click", () => { if (!reduceMotion) glitch(performance.now(), 1.6); });

    const start = () => { if (build()) setRunning(visible && !document.hidden); };
    img.addEventListener("load", start);
    if (img.complete) start();
    new IntersectionObserver(([en]) => { visible = en.isIntersecting; setRunning(visible && !document.hidden); }).observe(canvas);
    document.addEventListener("visibilitychange", () => setRunning(visible && !document.hidden));
    let rt;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { const was = running; running = false; build(); if (was) setRunning(true); }, 150); });
  })();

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

  // Buttons: cursor glow, a small magnetic pull, and a ripple on click
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)").matches;
  document.querySelectorAll(".btn").forEach((btn) => {
    btn.addEventListener("pointermove", (e) => {
      const r = btn.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      btn.style.setProperty("--mx", x + "px");
      btn.style.setProperty("--my", y + "px");
      if (finePointer && !reduceMotion) {
        btn.style.setProperty("--tx", ((x / r.width - 0.5) * 8).toFixed(2) + "px");
        btn.style.setProperty("--ty", ((y / r.height - 0.5) * 6).toFixed(2) + "px");
      }
    });
    btn.addEventListener("pointerleave", () => {
      btn.style.setProperty("--tx", "0px");
      btn.style.setProperty("--ty", "0px");
    });
    btn.addEventListener("pointerdown", (e) => {
      if (reduceMotion) return;
      const r = btn.getBoundingClientRect();
      const dot = document.createElement("span");
      dot.className = "ripple";
      dot.style.left = e.clientX - r.left + "px";
      dot.style.top = e.clientY - r.top + "px";
      btn.appendChild(dot);
      dot.addEventListener("animationend", () => dot.remove());
    });
  });

  window.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest("input, textarea, [contenteditable]")) return;
    const k = e.key.toLowerCase();
    if (k === "g") window.open("https://github.com/AbhiroopVerma", "_blank", "noopener");
    else if (k === "l") window.open("https://www.linkedin.com/in/abhiroopverma", "_blank", "noopener");
    else if (k === "e") { $("#contact").scrollIntoView(); copyEmail(); }
    else if (k === "w") field.clearWalls();
    else if (k === "r") window.open("assets/Abhiroop_Verma_Resume.pdf", "_blank", "noopener");
  });
})();
