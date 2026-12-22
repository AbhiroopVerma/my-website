/* Things I've built: one small playable canvas per project.
   Each block below is self-contained. stage() handles sizing, the draw loop
   (only while on screen) and the buttons and note under the canvas. */
(() => {
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const coarse = matchMedia("(pointer: coarse)").matches;
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const BONE = "#f1ece4", MIST = "#9a98ad", PINK = "#ff4fa3", WARM = "#ff8a3d", COLD = "#6254ff";
  const YOU = "#7fd4ff", GOOD = "#5ae696", BAD = "#ff5c5c", INK = "#0c0c16", LINE = "#2c2a41";
  const TAU = Math.PI * 2;

  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, k) => a + (b - a) * k;
  const ease = (k) => { k = clamp(k); return k * k * (3 - 2 * k); };
  const pct = (p) => Math.round(p * 100) + "%";
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n);
  function rngFrom(seed) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647); }

  // draw(now, dt) returns true while it still has something to animate.
  function stage(id, draw) {
    const box = document.getElementById(id);
    const canvas = $("canvas", box), ctx = canvas.getContext("2d"), note = $(".fun-note", box);
    let raf = 0, last = 0, visible = false;
    const s = {
      canvas, ctx, W: 0, H: 0, k: 1,
      font(size, weight = 600, face = "Instrument Sans") { ctx.font = `${weight} ${Math.max(10.5, size * s.k)}px '${face}', sans-serif`; },
      text(str, x, y, size, col = MIST, align = "left", weight = 600, face) {
        s.font(size, weight, face); ctx.textAlign = align; ctx.textBaseline = "alphabetic"; ctx.fillStyle = col; ctx.fillText(str, x, y);
      },
      big(str, x, y, size, col) {
        s.font(size, 700, "Bricolage Grotesque"); ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
        ctx.lineWidth = 5; ctx.lineJoin = "round"; ctx.strokeStyle = "rgba(10,10,18,0.9)"; ctx.strokeText(str, x, y);
        ctx.fillStyle = col; ctx.fillText(str, x, y);
      },
      rect(x, y, w, h, r, fill, stroke, lw = 1.5) {
        ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
      },
      disc(x, y, r, fill) { ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); },
      say(t) { if (note.textContent !== t) note.textContent = t; },
      button: (name) => $(`[data-do="${name}"]`, box),
      on(name, fn) { s.button(name).addEventListener("click", () => { fn(); s.wake(); }); },
      press(name, on) { s.button(name).setAttribute("aria-pressed", String(on)); },
      tap(fn) {
        canvas.addEventListener("click", (e) => { const r = canvas.getBoundingClientRect(); fn(e.clientX - r.left, e.clientY - r.top); s.wake(); });
      },
      keys(map) {
        canvas.addEventListener("keydown", (e) => {
          const fn = map[e.key.toLowerCase()];
          if (!fn || e.metaKey || e.ctrlKey || e.altKey) return;
          e.preventDefault(); e.stopPropagation();       // no page scroll, no site shortcuts
          fn(); s.wake();
        });
      },
      wake() { if (!raf && s.W && visible && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); } },
      hide() { box.hidden = true; box.closest(".fun-card").classList.add("no-canvas"); },
    };
    function paint(now, dt) { ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.clearRect(0, 0, s.W, s.H); return draw(now, dt); }
    function frame(now) {
      raf = 0;
      const more = paint(now, last ? Math.min(0.05, (now - last) / 1000) : 0.016);
      last = now;
      if (more && visible && !document.hidden) raf = requestAnimationFrame(frame);
    }
    new ResizeObserver(() => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || (r.width === s.W && r.height === s.H)) return;
      s.W = r.width; s.H = r.height; s.k = clamp(Math.min(s.W / 500, s.H / 375), 0.72, 1.25);
      canvas.width = Math.round(s.W * DPR); canvas.height = Math.round(s.H * DPR);
      if (s.resized) s.resized();
      paint(performance.now(), 0); s.wake();
    }).observe(canvas);
    new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) s.wake(); }, { threshold: 0.15 }).observe(canvas);
    document.addEventListener("visibilitychange", () => s.wake());
    return s;
  }

  // Load a JSON file once the card is close to the screen.
  function loadNear(s, url, ok) {
    const io = new IntersectionObserver(([en]) => {
      if (!en.isIntersecting) return;
      io.disconnect();
      fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((d) => { ok(d); s.wake(); }).catch(s.hide);
    }, { rootMargin: "600px" });
    io.observe(s.canvas);
  }

  /* ================================================================
     CFR Market Maker: play Kuhn poker against a bot that trains itself
     with alternating-update CFR, in this tab, before the first hand.
     Same rules and algorithm as cfrmm/games/kuhn.py + solvers/cfr.py.
     Histories: p = check or fold, b = bet or call.
  ================================================================= */
  (() => {
    const CARDS = "JQK", DEALS = [[0, 1], [0, 2], [1, 0], [1, 2], [2, 0], [2, 1]], TRAIN = 10000;
    const OVER = { pp: 1, bp: 1, bb: 1, pbp: 1, pbb: 1 };
    const nodes = new Map();
    let iters = 0;

    function payoff(h, d) {                // chips won by whoever acted first
      if (h === "bp") return 1;
      if (h === "pbp") return -1;
      return (h.includes("b") ? 2 : 1) * (d[0] > d[1] ? 1 : -1);
    }
    function node(card, h) {
      const key = card + h;
      let n = nodes.get(key);
      if (!n) nodes.set(key, n = { reg: [0, 0], sum: [0, 0], now: [0.5, 0.5] });
      return n;
    }
    function walk(d, h, me, mine, theirs) {
      if (OVER[h]) return payoff(h, d) * (me ? -1 : 1);
      const p = h.length % 2, n = node(d[p], h), [a, b] = n.now;
      if (p !== me) return a * walk(d, h + "p", me, mine, theirs * a) + b * walk(d, h + "b", me, mine, theirs * b);
      const u = walk(d, h + "p", me, mine * a, theirs), v = walk(d, h + "b", me, mine * b, theirs), ev = a * u + b * v;
      n.reg[0] += theirs * (u - ev); n.reg[1] += theirs * (v - ev);
      n.sum[0] += mine * a; n.sum[1] += mine * b;
      return ev;
    }
    function train(k) {
      while (k-- && iters < TRAIN) {
        for (const me of [0, 1]) {
          for (const d of DEALS) walk(d, "", me, 1, 1);
          nodes.forEach((n) => {           // regret matching
            const a = Math.max(0, n.reg[0]), b = Math.max(0, n.reg[1]), t = a + b;
            n.now = t > 0 ? [a / t, b / t] : [0.5, 0.5];
          });
        }
        iters++;
      }
    }
    const betP = (card, h) => { const n = nodes.get(card + h); if (!n) return 0.5; const t = n.sum[0] + n.sum[1]; return t ? n.sum[1] / t : 0.5; };

    let hand = null, chips = 0, played = 0, seat = 1, brain = false, botAt = 0, dealtAt = 0;

    const s = stage("mini-cfr", draw);
    const [pass, bet] = [s.button("pass"), s.button("bet")];

    function deal() {
      seat = 1 - seat;                     // take turns going first
      const deck = [0, 1, 2].sort(() => Math.random() - 0.5);
      hand = { cards: [deck[0], deck[1]], h: "", end: null, bot: "" };
      dealtAt = performance.now();
      next();
    }
    const myTurn = () => hand && !hand.end && hand.h.length % 2 === seat;
    function next() {
      const h = hand.h;
      if (OVER[h]) return finish();
      const facing = h.endsWith("b");
      pass.textContent = facing ? "Fold" : "Check"; bet.textContent = facing ? "Call" : "Bet 1";
      pass.disabled = bet.disabled = !myTurn();
      if (myTurn()) {
        s.say(h === "" ? "You go first. One chip each is already in the pot."
          : facing ? "It bets. Real thing or a bluff? One more chip to find out."
          : "It checks. Bet, or just turn the cards over?");
      } else { botAt = performance.now() + (reduceMotion ? 0 : 850); s.say("It's thinking."); }
    }
    function act(a) {
      if (!hand) return;
      if (hand.end) { deal(); return; }
      if (!myTurn()) return;
      hand.h += a; next();
    }
    function botAct() {
      const h = hand.h;
      hand.saw = h; hand.h += Math.random() < betP(hand.cards[1 - seat], h) ? "b" : "p"; next();
    }
    function finish() {
      const h = hand.h, win = payoff(h, hand.cards) * (seat ? -1 : 1), its = hand.cards[1 - seat];
      chips += win; played++;
      const fold = h === "bp" || h === "pbp", iFolded = fold && (h.length - 1) % 2 === seat;
      hand.end = { win };
      const card = ["Jack", "Queen", "King"][its];
      const story = iFolded ? (its < hand.cards[seat] ? `It had the ${card}. You just got bluffed.` : `It had the ${card}. Good fold.`)
        : fold ? `It folded the ${card}.`
        : `It had the ${card}.`;
      s.say(`${story} You're ${chips === 0 ? "even" : signed(chips)} after ${played} ${played === 1 ? "hand" : "hands"}.`);
      pass.textContent = "Next hand"; bet.textContent = "Bet 1"; pass.disabled = false; bet.disabled = true;
    }

    function drawCard(x, y, w, card, up, glow) {
      const { ctx } = s, h = w * 1.4;
      if (glow) { ctx.save(); ctx.shadowColor = glow; ctx.shadowBlur = 26; }
      s.rect(x - w / 2, y - h / 2, w, h, w * 0.1, up ? BONE : "#241a33", up ? null : PINK);
      if (glow) ctx.restore();
      if (up) {
        const col = card === 2 ? "#d4297d" : card === 1 ? "#4a3fd0" : "#2a2438";
        ctx.fillStyle = col; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.font = `700 ${w * 0.72}px 'Bricolage Grotesque', sans-serif`; ctx.fillText(CARDS[card], x, y + w * 0.05);
      } else {
        ctx.save(); ctx.beginPath(); ctx.roundRect(x - w / 2 + 5, y - h / 2 + 5, w - 10, h - 10, w * 0.06); ctx.clip();
        ctx.strokeStyle = "rgba(255,79,163,0.35)"; ctx.lineWidth = 1;
        for (let i = -h; i < w + h; i += 9) {
          ctx.beginPath(); ctx.moveTo(x - w / 2 + i, y - h / 2); ctx.lineTo(x - w / 2 + i - h, y + h / 2); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(x - w / 2 + i - h, y - h / 2); ctx.lineTo(x - w / 2 + i, y + h / 2); ctx.stroke();
        }
        ctx.restore();
      }
    }
    function chipStack(x, y, n, col) {
      const r = 11 * s.k;
      for (let i = 0; i < n; i++) {
        const yy = y - i * r * 0.55;
        s.ctx.fillStyle = "rgba(0,0,0,0.35)"; s.ctx.beginPath(); s.ctx.ellipse(x, yy + 3, r, r * 0.55, 0, 0, TAU); s.ctx.fill();
        s.ctx.fillStyle = col; s.ctx.beginPath(); s.ctx.ellipse(x, yy, r, r * 0.55, 0, 0, TAU); s.ctx.fill();
        s.ctx.strokeStyle = "rgba(255,255,255,0.6)"; s.ctx.lineWidth = 1.5; s.ctx.setLineDash([3, 4]);
        s.ctx.beginPath(); s.ctx.ellipse(x, yy, r * 0.72, r * 0.36, 0, 0, TAU); s.ctx.stroke(); s.ctx.setLineDash([]);
      }
    }
    function draw(now) {
      const { ctx, W, H, k } = s;
      ctx.fillStyle = INK; ctx.fillRect(0, 0, W, H);
      const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W * 0.55);
      g.addColorStop(0, "#2a1a3c"); g.addColorStop(1, "#15111f");
      ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(W / 2, H / 2, W * 0.47, H * 0.44, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = "rgba(255,138,61,0.35)"; ctx.lineWidth = 2; ctx.stroke();

      if (!hand) {                         // train first: a second of self-play
        train(reduceMotion ? TRAIN : 130);
        const f = iters / TRAIN;
        s.big(iters.toLocaleString("en"), W / 2, H * 0.48, 40, BONE);
        s.text("rounds against itself, from scratch", W / 2, H * 0.48 + 26 * k, 14, MIST, "center", 400);
        s.rect(W * 0.3, H * 0.62, W * 0.4, 6, 3, LINE); s.rect(W * 0.3, H * 0.62, W * 0.4 * f, 6, 3, WARM);
        if (iters >= TRAIN) deal();
        return true;
      }

      if (!hand.end && !myTurn() && now >= botAt) botAct();
      const cw = Math.min(W * 0.16, H * 0.2), inn = reduceMotion ? 1 : ease((now - dealtAt) / 350);
      const h = hand.h, cx = brain ? W * 0.3 : W / 2;
      const facingBet = h.includes("b"), called = h.endsWith("bb");
      const first = facingBet ? h.indexOf("b") % 2 : -1;
      const paid = (p) => 1 + (facingBet && (p === first || called) ? 1 : 0);
      const winner = hand.end && hand.end.win > 0;

      drawCard(cx, lerp(-cw, H * 0.21, inn), cw, hand.cards[1 - seat], !!hand.end, hand.end && !winner ? BAD : null);
      drawCard(cx, lerp(H + cw, H * 0.79, inn), cw, hand.cards[seat], true, hand.end && winner ? GOOD : null);
      s.text("CFR bot", cx - cw * 0.7, H * 0.21, 13, MIST, "right"); s.text("You", cx - cw * 0.7, H * 0.79 + 4, 13, YOU, "right");
      chipStack(cx - 22 * k, H * 0.52, paid(1 - seat), PINK); chipStack(cx + 22 * k, H * 0.52, paid(seat), "#3a9fd0");
      if (hand.end) s.big(`${signed(hand.end.win)}`, cx + cw * 1.05, H * 0.54, 30, winner ? GOOD : BAD);
      s.text(`${played ? signed(chips) || "0" : "0"} chips`, W - 14, 22 * k, 13, chips < 0 ? BAD : chips > 0 ? GOOD : MIST, "right");

      if (brain) {
        // how often it puts a chip in, for each card it could be holding
        const at = hand.saw !== undefined && hand.saw !== null ? hand.saw : seat === 0 ? (h[0] || "p") : "";
        const title = at === "" ? "Opens with a bet" : at === "p" ? "Bets if you check" : "Calls your bet";
        const x0 = W * 0.6, bw = W * 0.24;
        s.text(title, x0, H * 0.28, 14, BONE);
        [2, 1, 0].forEach((c, i) => {
          const y = H * (0.38 + i * 0.13), p = betP(c, at);
          s.text(CARDS[c], x0, y + 5, 16, BONE, "left", 700, "Bricolage Grotesque");
          s.rect(x0 + 22 * k, y - 5 * k, bw, 10 * k, 3, "#2c2440");
          if (p > 0.004) s.rect(x0 + 22 * k, y - 5 * k, bw * p, 10 * k, 3, c === 0 ? PINK : WARM);
          s.text(pct(p), x0 + 22 * k + bw + 8, y + 5, 12, MIST);
        });
        if (at !== "b" && at !== "pb") s.text("Betting a Jack is a bluff", x0, H * 0.75, 12, PINK, "left", 400);
      }
      return (!hand.end && !myTurn()) || now - dealtAt < 400;
    }
    pass.disabled = bet.disabled = true;
    s.on("pass", () => act("p")); s.on("bet", () => act("b"));
    s.on("brain", () => { brain = !brain; s.press("brain", brain); });
    s.tap(() => { if (hand && hand.end) deal(); });
  })();

  /* ================================================================
     Pitwall: a 24-lap duel. Pit loss, new-tyre gain, wear, passing odds
     and the rival's habits come from pitwall/assets/params.json; the
     tyre cliff is made up, so that stopping too early costs something.
     gap > 0 means we are behind.
  ================================================================= */
  (() => {
    const LAPS = 24, LAP_S = 90, LAP_MS = 1150, PIT = 21.7, CLIFF = 13, NORM = 10;
    const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(TAU * Math.random());
    const sig = (z) => 1 / (1 + Math.exp(-z));
    const fresh = () => ({ lap: 0, gap: 1.6, me: { age: 2, since: -1 }, rv: { age: 2, since: -1 }, follow: 0 });
    const copy = (r) => ({ ...r, me: { ...r.me }, rv: { ...r.rv } });

    function lapTime(c) {
      const old = c.since < 0 ? 1.13 + 0.013 * c.age : c.since > 2 ? 0.13 : 0;
      return old + 0.044 * c.age + 0.35 * Math.max(0, c.age - CLIFF) + 0.3 * gauss();
    }
    // One lap. box: do we stop at the end of it? Returns true if the rival stopped.
    function lap(r, box) {
      r.lap++;
      const left = LAPS - r.lap;
      const rivalBoxes = r.rv.since < 0 && left > 0 &&
        (left <= 4 || Math.random() < (r.me.since >= 0 ? 0.14 : 0) + sig(-5.5 + 4.81 * r.rv.age / NORM - 1.33 * (r.rv.age / NORM) ** 2));
      const was = r.gap, wasPit = r.me.since === 0 || r.rv.since === 0;
      let g = r.gap + lapTime(r.me) - lapTime(r.rv);
      if (box) g += PIT;
      if (rivalBoxes) g -= PIT;
      if (!box && !rivalBoxes && !wasPit && was * g <= 0) {
        // on track the faster car still has to get past
        const newer = (was > 0 ? 1 : -1) * (r.rv.age - r.me.age);
        const p = sig(-2.57 + 1.95 * clamp(newer, -15, 15) / 10) * 8.9 / (8.9 + r.follow);
        if (Math.random() > p) { g = was > 0 ? 0.35 : -0.35; r.follow++; } else r.follow = 0;
      }
      r.gap = g;
      for (const [c, stop] of [[r.me, box], [r.rv, rivalBoxes]]) {
        if (stop) { c.age = 0; c.since = 0; } else { c.age++; if (c.since >= 0) c.since++; }
      }
      return rivalBoxes;
    }
    // Play the rest of the race many times: stop `wait` laps from now, how often do we win?
    function odds(r, wait, n = 500) {
      let w = 0;
      for (let i = 0; i < n; i++) {
        const q = copy(r), at = Math.min(LAPS - 2, r.lap + 1 + wait);
        while (q.lap < LAPS) lap(q, q.me.since < 0 && q.lap + 1 === at);
        if (q.gap < 0) w++;
      }
      return w / n;
    }

    // the circuit, as evenly spaced points on a closed curve
    const CTRL = [[.12, .62], [.1, .3], [.22, .14], [.4, .2], [.47, .4], [.6, .42], [.64, .2], [.8, .1], [.92, .26], [.88, .52], [.72, .66], [.4, .7], [.24, .74]];
    const path = [];
    CTRL.forEach((_, i) => {
      const [a, b, c, d] = [-1, 0, 1, 2].map((o) => CTRL[(i + o + CTRL.length) % CTRL.length]);
      for (let j = 0; j < 40; j++) {
        const t = j / 40, f = (n) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t * t * t);
        path.push([f(0), f(1)]);
      }
    });
    const len = [0];
    path.forEach((p, i) => { const q = path[(i + 1) % path.length]; len.push(len[i] + Math.hypot(q[0] - p[0], (q[1] - p[1]) * 0.7)); });
    const START = 400;
    function spot(u) {
      const L = len[len.length - 1];
      let d = (((u % 1) + 1) % 1) * L + len[START]; if (d > L) d -= L;
      let lo = 0, hi = path.length;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (len[m] <= d) lo = m; else hi = m; }
      const p = path[lo], q = path[(lo + 1) % path.length], f = (d - len[lo]) / (len[lo + 1] - len[lo] || 1);
      return [lerp(p[0], q[0], f) * s.W, lerp(p[1], q[1], f) * s.H];
    }

    let race, prev, hist, auto = true, order = false, show = false, call = null, lapAt = 0, overAt = 0, mePit, rvPit, going = !reduceMotion;
    const s = stage("mini-pitwall", draw);
    const box = s.button("box");

    function restart() {
      race = fresh(); prev = race.gap; hist = [race.gap]; order = false; overAt = 0; mePit = rvPit = false; lapAt = performance.now();
      think();
    }
    const where = () => `${Math.abs(race.gap).toFixed(1)}s ${race.gap > 0 ? "behind" : "ahead"}`;
    function think() {
      call = race.me.since < 0 && race.lap < LAPS - 2 ? [0, 2, 4].filter((w) => race.lap + 1 + w <= LAPS - 2 || !w).map((w) => [w, odds(race, w)]) : null;
      if (auto && call && call[0][1] >= Math.max(...call.map((c) => c[1])) && race.lap > 0) order = true;
      box.disabled = !auto && race.me.since >= 0;       // while Pitwall drives, the button means "take over"
      const head = `Lap ${race.lap + 1} of ${LAPS}, ${where()}. `;
      if (auto) s.say(head + (order ? "Pitwall says box this lap." : race.me.since < 0 ? "Pitwall says stay out." : "Fresh tyres on. Now hold on."));
      else s.say(head + (race.me.since >= 0 ? "Stop done, nothing left but to race." : "You need one stop. When?"));
    }
    function draw(now) {
      const { ctx, W, H, k } = s;
      if (!race) restart();
      if (going && !overAt && now - lapAt >= LAP_MS) {
        prev = race.gap; mePit = order && race.me.since < 0; order = false;
        if (race.lap === LAPS - 3 && race.me.since < 0) mePit = true;   // the rules say you must stop
        rvPit = lap(race, mePit); hist.push(race.gap); lapAt = now;
        if (race.lap >= LAPS) {
          overAt = now; call = null; box.disabled = false; box.textContent = "Race again";
          const won = race.gap < 0;
          s.say(`${won ? "You win" : "You lose"} by ${Math.abs(race.gap).toFixed(1)}s. ${auto ? "Think you'd call it better?" : won ? "Get that call on the radio." : "Stopped too early, too late, or just unlucky?"}`);
        } else think();
      }
      const f = going && !overAt ? clamp((now - lapAt) / LAP_MS) : 1;
      const g = lerp(prev, race.gap, f);

      ctx.fillStyle = INK; ctx.fillRect(0, 0, W, H);
      const trace = () => { ctx.beginPath(); path.forEach(([x, y], i) => (i ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H))); ctx.closePath(); };
      ctx.lineJoin = "round";
      trace(); ctx.strokeStyle = "#3a3654"; ctx.lineWidth = 20 * k; ctx.stroke();
      trace(); ctx.strokeStyle = "#1b1929"; ctx.lineWidth = 16 * k; ctx.stroke();
      const [sx, sy] = spot(0);
      ctx.fillStyle = BONE; for (let i = 0; i < 6; i++) ctx.fillRect(sx + (i % 2) * 3 * k - 3 * k, sy - 8 * k + i * 2.7 * k, 3 * k, 2.7 * k);

      // cars: gap in seconds becomes distance around the lap, never closer than a car length
      const u = overAt ? 0.02 : f, sep = Math.sign(g || 1) * Math.max(0.03, Math.abs(g) / LAP_S);
      const car = (v, col, name, pit, up) => {
        const [x, y] = spot(v), [x2, y2] = spot(v + 0.006);
        ctx.save(); ctx.translate(x, y); ctx.rotate(Math.atan2(y2 - y, x2 - x));
        ctx.shadowColor = col; ctx.shadowBlur = 14;
        s.rect(-10 * k, -4 * k, 20 * k, 8 * k, 3 * k, col); ctx.shadowBlur = 0;
        ctx.fillStyle = "#0a0a12"; for (const wx of [-7, 4]) for (const wy of [-6, 4]) ctx.fillRect(wx * k, wy * k, 4 * k, 2.4 * k);
        ctx.restore();
        s.text(pit ? name + " in the pits" : name, x, y + (up ? -12 : 21) * k, 12, col, "center");
      };
      car(u + sep, WARM, "Rival", rvPit && f < 1, true);
      car(u, YOU, "You", mePit && f < 1, false);

      // gap so far
      const x0 = 14, x1 = W - 14, y0 = H * 0.9, hh = H * 0.075;
      ctx.strokeStyle = LINE; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); ctx.stroke();
      s.text("ahead", x0, y0 - 5, 10.5, MIST, "left", 400); s.text("behind", x0, y0 + 14, 10.5, MIST, "left", 400);
      const px = (i) => lerp(x0 + 48, x1, i / LAPS), py = (v) => y0 + clamp(v / 8, -1, 1) * hh;
      ctx.lineWidth = 2; ctx.strokeStyle = YOU; ctx.beginPath();
      hist.forEach((v, i) => { const e = i === hist.length - 1 && i ? f : 1; const xx = px(i - 1 + e), yy = py(i ? lerp(hist[i - 1], v, e) : v); i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); });
      ctx.stroke();

      s.text(`Lap ${Math.min(LAPS, race.lap + (overAt ? 0 : 1))}/${LAPS}`, W * 0.5, H * 0.09, 13, BONE, "center");
      const wear = clamp(1 - race.me.age / 20);
      s.text("tyres", W * 0.5, H * 0.09 + 17 * k, 11, MIST, "center", 400);
      s.rect(W * 0.5 - 24 * k, H * 0.09 + 22 * k, 48 * k, 5 * k, 2, LINE);
      s.rect(W * 0.5 - 24 * k, H * 0.09 + 22 * k, Math.max(2, 48 * k * wear), 5 * k, 2, wear > 0.5 ? GOOD : wear > 0.3 ? WARM : BAD);
      if (show && call && !overAt) {
        const top = Math.max(...call.map((c) => c[1]));
        call.forEach(([w, p], i) => {
          const y = H * 0.5 + i * 20 * k;
          s.text(w ? `box in ${w} laps` : "box now", W * 0.27, y, 12, p === top ? BONE : MIST, "left", p === top ? 700 : 400);
          s.text(pct(p), W * 0.27 + 112 * k, y, 12, p === top ? WARM : MIST, "right", 700);
        });
      }
      if (overAt) {
        ctx.fillStyle = "rgba(10,10,18,0.55)"; ctx.fillRect(0, 0, W, H);
        s.big(race.gap < 0 ? "P1" : "P2", W / 2, H * 0.55, 74, race.gap < 0 ? GOOD : BAD);
        if (auto && going && now - overAt > 3500) restart();
        return auto && going;
      }
      if (order) s.big("BOX BOX", W * 0.42, H * 0.6, 24, WARM);
      return going;
    }
    function mine() { auto = false; s.press("auto", false); }
    s.on("box", () => {
      const fromAuto = auto; mine(); going = true; box.textContent = "Box, box!";
      if (overAt || fromAuto) { restart(); return; }
      if (race.me.since < 0) { order = true; s.say("Copy, box this lap."); }
    });
    s.on("auto", () => { auto = true; going = true; box.textContent = "Take over"; s.press("auto", true); restart(); });
    s.on("odds", () => { show = !show; s.press("odds", show); });
  })();

  /* ================================================================
     Orchestration OS: a toy container terminal. Cranes unload ships onto
     AGVs, AGVs drive to the yard and back. Same spare budget, different
     splits, and a headless copy of the same simulation to compare them.
     Positions are in canvas widths; time is in seconds.
  ================================================================= */
  (() => {
    const BASE = { c: 2, a: 4 }, BUDGET = 8, LIFT = 2, SPEED = 0.24, QUAY = 0.31, YARD = 0.6, BOX = ["#ff4fa3", "#ff8a3d", "#6254ff", "#7fd4ff", "#5ae696"];

    class Port {
      constructor(c, a, seed) {
        this.rng = rngFrom(seed); this.t = 0; this.done = []; this.cranes = []; this.agvs = [];
        this.ships = [0, 1, 2].map((i) => ({ n: 16 + i * 6, off: 0 }));
        for (let i = 0; i < c; i++) this.crane();
        for (let i = 0; i < a; i++) this.agv();
      }
      crane() {
        this.cranes.push({ x: 0.5, busy: 0, agv: null, idle: 0, col: 0 });
        const n = this.cranes.length; this.cranes.forEach((c, i) => { c.home = (i + 0.5) / n; if (this.t === 0) c.x = c.home; });
      }
      agv() { const v = { x: 0.1 + this.rng() * 0.8, y: YARD, st: "go", box: null }; this.agvs.push(v); this.send(v); }
      send(v) {
        let best = null, few = 1e9;
        for (const c of this.cranes) {
          const n = this.agvs.filter((o) => o !== v && o.to === c && o.st !== "haul" && o.st !== "drop").length + Math.abs(c.home - v.x) * 0.5;
          if (n < few) { few = n; best = c; }
        }
        v.to = best; v.st = "go";
      }
      move(v, x, y, dt) {                       // along the road, then up or down
        let d = SPEED * dt;
        const dx = x - v.x, a = Math.min(Math.abs(dx), d * 0.75);
        v.x += Math.sign(dx) * a; const dy = y - v.y; v.y += Math.sign(dy) * Math.min(Math.abs(dy), d * 0.75);
        return Math.abs(x - v.x) < 0.004 && Math.abs(y - v.y) < 0.004;
      }
      step(dt) {
        this.t += dt;
        for (const c of this.cranes) {
          c.x += (c.home - c.x) * Math.min(1, dt * 4);
          if (c.agv) {
            c.busy += dt;
            if (c.busy >= LIFT) {
              const v = c.agv, ship = this.ships[Math.min(2, Math.floor(c.home * 3))];
              v.box = c.col; v.st = "haul"; v.yx = 0.08 + this.rng() * 0.84; c.agv = null; this.done.push(this.t);
              if (--ship.n <= 0) { ship.n = 28; ship.off = 1; }
            }
          }
          if (!c.agv) {
            const v = this.agvs.find((o) => o.to === c && o.st === "queue");
            if (v) { c.agv = v; v.st = "load"; c.busy = 0; c.col = Math.floor(this.rng() * BOX.length); }
          }
          c.idle += ((c.agv ? 0 : 1) - c.idle) * Math.min(1, dt / 4);
        }
        for (const v of this.agvs) {
          if (v.st === "go") {
            const line = this.agvs.filter((o) => o.to === v.to && (o.st === "queue" || o.st === "load")).length;
            if (this.move(v, v.to.home, QUAY + 0.05 + line * 0.035, dt)) v.st = "queue";
          } else if (v.st === "queue") {
            const line = this.agvs.filter((o) => o !== v && o.to === v.to && (o.st === "load" || (o.st === "queue" && o.y < v.y))).length;
            this.move(v, v.to.home, QUAY + 0.05 + line * 0.035, dt);
          } else if (v.st === "load") this.move(v, v.to.home, QUAY + 0.05, dt);
          else if (v.st === "haul") { if (this.move(v, v.yx, YARD, dt)) { v.st = "drop"; v.wait = 0.4; } }
          else if ((v.wait -= dt) <= 0) { v.box = null; this.send(v); }
        }
        for (const sh of this.ships) sh.off = Math.max(0, sh.off - dt * 0.8);
        while (this.done.length && this.done[0] < this.t - 20) this.done.shift();
      }
    }
    // The twin: run a plan with nobody watching, a few seeds, and count boxes per minute.
    function twin(c, a) {
      let n = 0;
      for (const seed of [11, 222, 3333]) {
        const p = new Port(c, a, seed); let from = 0;
        for (let i = 0; i < 1400; i++) { const d = p.done.length ? p.done[p.done.length - 1] : 0; p.step(0.05); if (i > 200 && p.done[p.done.length - 1] !== d) from++; }
        n += from;
      }
      return Math.round(n / 3);
    }

    let port = new Port(BASE.c, BASE.a, 42), going = !reduceMotion;
    const s = stage("mini-oos", draw);
    const spent = () => (port.cranes.length - BASE.c) * 2 + (port.agvs.length - BASE.a);
    function report(lead = "") {
      const c = port.cranes.length, a = port.agvs.length, left = BUDGET - spent();
      s.say(`${lead}${c} cranes and ${a} AGVs move ${twin(c, a)} boxes a minute.${left ? ` ${left} coins left. A crane costs 2, an AGV costs 1.` : " Budget gone."}`);
      s.button("crane").disabled = left < 2; s.button("agv").disabled = left < 1;
    }
    function plan(c, a) {
      const seed = 42, warm = new Port(c, a, seed);
      for (let i = 0; i < 160; i++) warm.step(0.05);
      port = warm;
    }
    function add(kind) {
      if (BUDGET - spent() < (kind === "crane" ? 2 : 1)) return;
      port[kind](); going = true; report();
    }
    function draw(now, dt) {
      const { ctx, W, H, k } = s, Y = (y) => y / 0.75 * H;      // layout is 4:3, stretch to fit
      if (going) port.step(dt);
      ctx.fillStyle = "#0d1626"; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "rgba(127,212,255,0.12)"; ctx.lineWidth = 1.5;
      for (let i = 0; i < 5; i++) {
        ctx.beginPath();
        for (let x = 0; x <= W; x += 8) { const y = Y(0.03 + i * 0.045) + Math.sin(x / 22 + i * 2 + (going ? now / 900 : 0)) * 2.5; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
        ctx.stroke();
      }
      ctx.fillStyle = "#1b1929"; ctx.fillRect(0, Y(0.235), W, H);
      ctx.fillStyle = "#3a3654"; ctx.fillRect(0, Y(0.235), W, 3);
      // ships
      port.ships.forEach((sh, i) => {
        const x = (i / 3 + 0.025) * W - ease(sh.off) * W * 0.02, w = W * 0.283, y = Y(0.075) - ease(sh.off) * Y(0.2), h = Y(0.14);
        ctx.fillStyle = "#4a4664"; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w * 0.88, y); ctx.lineTo(x + w, y + h / 2); ctx.lineTo(x + w * 0.88, y + h); ctx.lineTo(x, y + h); ctx.closePath(); ctx.fill();
        for (let j = 0; j < sh.n; j++) {
          ctx.fillStyle = BOX[(j * 7 + i) % 5]; ctx.globalAlpha = 0.85;
          ctx.fillRect(x + 6 + (j % 7) * w * 0.115, y + 4 + Math.floor(j / 7) * (h - 8) / 4, w * 0.1, (h - 8) / 4 - 2);
        }
        ctx.globalAlpha = 1;
      });
      // yard
      for (let i = 0; i < 12; i++) for (let j = 0; j < 2; j++) {
        ctx.fillStyle = BOX[(i * 3 + j * 2) % 5]; ctx.globalAlpha = 0.28;
        ctx.fillRect((i / 12 + 0.012) * W, Y(0.645 + j * 0.045), W / 12 * 0.75, Y(0.034));
      }
      ctx.globalAlpha = 1;
      ctx.setLineDash([6, 8]); ctx.strokeStyle = "rgba(154,152,173,0.25)"; ctx.beginPath(); ctx.moveTo(0, Y(0.52)); ctx.lineTo(W, Y(0.52)); ctx.stroke(); ctx.setLineDash([]);
      // AGVs
      for (const v of port.agvs) {
        const w = 0.034 * W, h = 0.02 * W + 2, x = v.x * W, y = Y(v.y);
        s.rect(x - w / 2, y - h / 2, w, h, 3, "#8d8aab");
        if (v.box !== null) s.rect(x - w * 0.4, y - h * 0.4, w * 0.8, h * 0.8, 1.5, BOX[v.box]);
      }
      // cranes: amber when lifting, red when there is nothing to load
      for (const c of port.cranes) {
        const x = c.x * W, col = c.agv ? WARM : BAD, reach = Y(0.13), base = Y(QUAY + 0.02);
        ctx.strokeStyle = col; ctx.lineWidth = 3.5 * k;
        if (!c.agv) { ctx.shadowColor = BAD; ctx.shadowBlur = 12; }
        ctx.beginPath(); ctx.moveTo(x - 9 * k, base); ctx.lineTo(x - 9 * k, reach); ctx.moveTo(x + 9 * k, base); ctx.lineTo(x + 9 * k, reach); ctx.moveTo(x - 9 * k, Y(0.25)); ctx.lineTo(x + 9 * k, Y(0.25)); ctx.stroke();
        ctx.shadowBlur = 0;
        if (c.agv) { const b = clamp(c.busy / LIFT), y = lerp(reach, Y(QUAY + 0.04), ease(b)); s.rect(x - 7 * k, y - 4 * k, 14 * k, 8 * k, 1.5, BOX[c.col]); }
        else s.text("waiting", x, base + 13 * k, 11, BAD, "center");
      }
      const idle = port.cranes.reduce((n, c) => n + c.idle, 0) / port.cranes.length;
      s.rect(8, H - 26 * k, 176 * k, 20 * k, 6, "rgba(10,10,18,0.8)");
      s.text(`cranes idle ${pct(idle)} of the time`, 15, H - 12 * k, 12, idle > 0.35 ? BAD : GOOD);
      return going;
    }
    s.on("crane", () => add("crane")); s.on("agv", () => add("agv"));
    s.on("cranes", () => {
      going = true; plan(BASE.c + BUDGET / 2, BASE.a);
      report(`Everything on cranes. Before: ${twin(BASE.c, BASE.a)} a minute. Now: `);
    });
    s.on("twin", () => {
      going = true;
      const tried = []; for (let c = 0; c <= BUDGET / 2; c++) tried.push([BASE.c + c, BASE.a + BUDGET - 2 * c]);
      const [c, a] = tried.map((p) => [...p, twin(...p)]).sort((x, y) => y[2] - x[2])[0];
      plan(c, a); report(`The twin simulated ${tried.length} ways to spend the same coins. Best: `);
    });
    s.on("reset", () => { plan(BASE.c, BASE.a); report(); });
    s.tap((x, y) => add(y / s.H < 0.45 ? "crane" : "agv"));
    report();
  })();

  /* ================================================================
     AeroCast: ten real flights from the 2025 test set on a radar, two of
     which landed 45+ minutes late. assets/aerocast-flights.json holds
     40 rounds of [airport, ten flights], each flight being
     [code, from, due, miles, bearing, was late, model picked it].
  ================================================================= */
  (() => {
    let rounds, order = [], round, cur = -1, picks = new Set(), done = false, you = 0, model = 0, total = 0, spots = [], peek = false;
    const s = stage("mini-aerocast", draw);
    const main = s.button("check");
    const late = (n) => `${n} of 2`;

    function next() {
      if (!order.length) order = rounds.map((_, i) => i).sort(() => Math.random() - 0.5);
      round = rounds[order.pop()]; picks = new Set(); done = false; peek = false; cur = -1; layout();
      main.textContent = "Check my picks"; main.disabled = true; s.button("model").disabled = false; s.press("model", false);
      s.say(`Ten real flights into ${round[0] === "ATL" ? "Atlanta" : "Dallas"}. Two landed 45+ minutes late. ${coarse ? "Tap" : "Click"} the two you'd flag.`);
    }
    function layout() {
      if (!round) return;
      const R = Math.min(s.W, s.H) * 0.45, pad = 44 * s.k;
      spots = round[1].map((f) => { const a = (f[4] - 90) * Math.PI / 180, r = R * clamp(Math.sqrt(f[3] / 2400), 0.3, 0.97); return [s.W / 2 + Math.cos(a) * r * 1.15, s.H / 2 + Math.sin(a) * r]; });
      for (let n = 0; n < 120; n++) {                  // push overlapping labels apart
        spots.forEach((p, i) => spots.forEach((q, j) => {
          if (j <= i) return;
          const dx = (q[0] - p[0]) / (70 * Math.max(s.k, 0.95)), dy = (q[1] - p[1]) / (36 * Math.max(s.k, 0.9)), d = Math.hypot(dx, dy) || 0.01;
          if (d < 1) { const m = (1 - d) * 7; p[0] -= dx / d * m; q[0] += dx / d * m; p[1] -= dy / d * m; q[1] += dy / d * m; }
        }));
        for (const p of spots) {
          const dx = p[0] - s.W / 2, dy = p[1] - s.H / 2, d = Math.hypot(dx, dy) || 1, min = 40 * s.k;
          if (d < min) { p[0] += dx / d * (min - d); p[1] += dy / d * (min - d); }
          p[0] = clamp(p[0], pad, s.W - pad); p[1] = clamp(p[1], 16, s.H - 28 * s.k);
        }
      }
    }
    function toggle(i) {
      if (!round || done || i < 0) return;
      cur = i;
      if (picks.has(i)) picks.delete(i); else { if (picks.size === 2) picks.delete([...picks][0]); picks.add(i); }
      const f = round[1][i];
      s.say(`${f[0]} from ${f[1]}, ${f[3].toLocaleString("en")} miles, due ${f[2]}. ${picks.has(i) ? "Flagged." : "Unflagged."}${picks.size === 2 ? " That's your two." : ""}`);
      main.disabled = picks.size !== 2;
    }
    function check() {
      if (!round) return;
      if (done) { next(); return; }
      if (picks.size !== 2) return;
      const got = [...picks].filter((i) => round[1][i][5]).length, ai = round[1].filter((f) => f[5] && f[6]).length;
      done = true; you += got; model += ai; total += 2; main.textContent = "Next ten"; s.button("model").disabled = true;
      s.say(`You caught ${late(got)}, the model caught ${late(ai)}. Running score: you ${you}, model ${model}, out of ${total}. A random guess is right 1 time in 5.`);
    }
    function draw(now) {
      const { ctx, W, H, k } = s, cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.47;
      ctx.fillStyle = INK; ctx.fillRect(0, 0, W, H);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.2); g.addColorStop(0, "rgba(98,84,255,0.22)"); g.addColorStop(1, "rgba(98,84,255,0.02)");
      ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(cx, cy, R * 1.15, R, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = "rgba(98,84,255,0.35)"; ctx.lineWidth = 1;
      for (const r of [0.33, 0.66, 1]) { ctx.beginPath(); ctx.ellipse(cx, cy, R * 1.15 * r, R * r, 0, 0, TAU); ctx.stroke(); }
      const a = reduceMotion ? -1 : (now / 1000) % TAU;
      if (!reduceMotion) {
        ctx.save(); ctx.translate(cx, cy); ctx.scale(1.15, 1);
        for (let i = 0; i < 26; i++) { ctx.fillStyle = `rgba(255,79,163,${0.2 * (1 - i / 26)})`; ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, a - (i + 1) * 0.03, a - i * 0.03); ctx.fill(); }
        ctx.restore();
      }
      if (!round) return true;
      // the two parallel runways
      ctx.save(); ctx.translate(cx, cy); ctx.rotate((round[0] === "ATL" ? 80 : 180) * Math.PI / 180);
      ctx.fillStyle = BONE; ctx.fillRect(-6 * k, -13 * k, 3 * k, 26 * k); ctx.fillRect(3 * k, -13 * k, 3 * k, 26 * k); ctx.restore();
      s.text(round[0], cx, cy + 29 * k, 12, BONE, "center", 700);
      round[1].forEach((f, i) => {
        const [x, y] = spots[i], on = picks.has(i), sinceSweep = ((a - Math.atan2(y - cy, (x - cx) / 1.15)) % TAU + TAU) % TAU;
        const lit = reduceMotion ? 0.9 : 0.6 + 0.4 * Math.exp(-sinceSweep * 1.4);
        const col = done && f[5] ? BAD : done ? "#6b6888" : on ? WARM : BONE;
        ctx.globalAlpha = on || done ? 1 : lit;
        ctx.save(); ctx.translate(x, y); ctx.rotate(Math.atan2(cy - y, cx - x));      // nose towards the airport
        ctx.fillStyle = col; ctx.beginPath();
        for (const [px, py] of [[9, 0], [2, 1.6], [-2, 8], [-4, 8], [-2, 1.6], [-6, 1.4], [-8, 4], [-9, 4], [-8, 0], [-9, -4], [-8, -4], [-6, -1.4], [-2, -1.6], [-4, -8], [-2, -8], [2, -1.6]]) ctx.lineTo(px * k, py * k);
        ctx.fill(); ctx.restore();
        if (on) { ctx.strokeStyle = WARM; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 14 * k, 0, TAU); ctx.stroke(); }
        if ((done || peek) && f[6]) { ctx.strokeStyle = PINK; ctx.lineWidth = 2; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.arc(x, y, 18 * k, 0, TAU); ctx.stroke(); ctx.setLineDash([]); }
        if (i === cur && document.activeElement === s.canvas) { ctx.strokeStyle = BONE; ctx.lineWidth = 1; ctx.strokeRect(x - 21 * k, y - 21 * k, 42 * k, 42 * k); }
        s.text(done && f[5] ? "45+ late" : `${f[1]} ${f[2].slice(-5)}`, x, y + (on || ((done || peek) && f[6]) ? 31 : 22) * k, 11, col, "center");
        ctx.globalAlpha = 1;
      });
      if (done || peek) { ctx.strokeStyle = PINK; ctx.lineWidth = 2; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.arc(16, 17, 7, 0, TAU); ctx.stroke(); ctx.setLineDash([]); s.text("model's picks", 29, 21, 11.5, PINK); }
      return !reduceMotion;
    }
    s.resized = layout;
    main.disabled = true; s.button("model").disabled = true;
    s.on("check", check);
    s.on("model", () => { peek = !peek; s.press("model", peek); });
    s.tap((x, y) => {
      if (done) { next(); return; }
      let best = -1, d = 34;
      spots.forEach((p, i) => { const q = Math.hypot(p[0] - x, p[1] - y); if (q < d) { d = q; best = i; } });
      toggle(best);
    });
    const step = (d) => { if (!round || done) return; cur = (cur + d + 10) % 10; const f = round[1][cur]; s.say(`${f[0]} from ${f[1]}, ${f[3].toLocaleString("en")} miles, due ${f[2]}. Enter to flag it.`); };
    s.keys({ arrowright: () => step(1), arrowleft: () => step(-1), enter: () => (done ? next() : toggle(cur)) });
    loadNear(s, "assets/aerocast-flights.json", (d) => { rounds = d; next(); });
  })();

  /* ================================================================
     GPT-2: pick the next word. assets/gpt2-next-words.json holds, for a
     few openings, the real GPT-2 (124M) model's top 3 next tokens at every
     branch, 8 tokens deep, stored breadth first (children of i are
     3i+1..3i+3), plus what the last token attends to (block 6, mean of
     its 12 heads).
  ================================================================= */
  (() => {
    let data, opening = -1, P, words = [], at = 0, path = [], auto = !reduceMotion, nextAt = 0, grewAt = 0, rows = [], hot = -1, luck = 1;
    const s = stage("mini-gpt", draw);
    const bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
    function start() {
      opening = (opening + 1) % data.prompts.length; P = data.prompts[opening];
      words = [...P.tokens]; at = 0; path = []; luck = 1; grewAt = performance.now(); nextAt = grewAt + 1500; tell();
    }
    const full = () => path.length >= data.depth;
    const options = () => (full() ? [] : [0, 1, 2].map((j) => [data.vocab[P.next[at * 3 + j]], P.p[at * 3 + j] / 1000]));
    function tell() {
      if (full()) s.say(`"${words.join("").trim()}..." GPT-2 would write those exact words about 1 time in ${Math.max(1, Math.round(1 / luck)).toLocaleString("en")}.`);
      else s.say(auto ? "Writing by itself, one word at a time. Pick a word to take over." : "Pick the next word. The bars are how likely GPT-2 thinks each one is.");
      s.canvas.setAttribute("aria-label", `The sentence so far: ${words.join("")}. ${options().map(([w, p], i) => `${i + 1}: ${w.trim()}, ${pct(p)}`).join(". ")}`);
    }
    function choose(j) {
      if (!P || full()) return;
      const [w, p] = options()[j];
      words.push(w); path.push(j); at = at * 3 + 1 + j; luck *= p; grewAt = performance.now(); nextAt = grewAt + 1300; tell();
    }
    function draw(now) {
      const { ctx, W, H, k } = s;
      ctx.fillStyle = INK; ctx.fillRect(0, 0, W, H);
      if (!P) { s.text("Loading GPT-2's opinions", W / 2, H / 2, 14, MIST, "center", 400); return false; }
      if (auto && now > nextAt) {
        if (full()) { if (now > nextAt + 2600) start(); }
        else { let r = Math.random() * options().reduce((n, o) => n + o[1], 0), j = 0; for (const o of options()) { r -= o[1]; if (r <= 0) break; j++; } choose(Math.min(2, j)); }
      }
      // sentence, wrapped, one chip per token
      const size = Math.max(14, 19 * k), lh = size * 2.55, pad = 16; let x = pad, y = pad + lh * 0.72;
      ctx.font = `600 ${size}px 'Instrument Sans', sans-serif`;
      const chips = words.map((w) => {
        const t = w.trim(), cw = ctx.measureText(t).width + 14;
        if (x + cw > W - pad) { x = pad; y += lh; }
        const c = { t, x, y, w: cw }; x += cw + 4; return c;
      });
      const grow = reduceMotion ? 1 : ease((now - grewAt) / 450), tip = chips[chips.length - 1];
      if (!full()) {
        // arcs from the newest token to what it looks at; the first token is a dumping ground, so scale without it
        const n = chips.length, att = Array.from(P.att.subarray(at * data.att, at * data.att + n - 1)), top = Math.max(1, ...att.slice(1));
        att.forEach((v, i) => {
          const c = chips[i], f = clamp(v / top);
          if (f < 0.12) return;
          const x0 = tip.x + tip.w / 2, x1 = c.x + c.w / 2, y0 = tip.y - size * 1.05, y1 = c.y - size * 1.05;
          ctx.strokeStyle = PINK; ctx.globalAlpha = f * 0.85 * grow; ctx.lineWidth = 1 + f * 2.5;
          ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo((x0 + x1) / 2, Math.min(y0, y1) - size * 0.95, x1, y1); ctx.stroke();
        });
        ctx.globalAlpha = 1;
      }
      chips.forEach((c, i) => {
        const mine = i >= P.tokens.length, last = i === chips.length - 1;
        ctx.globalAlpha = last ? 0.3 + 0.7 * grow : 1;
        s.rect(c.x, c.y - size * 1.02, c.w, size * 1.45, 6, mine ? "rgba(255,138,61,0.16)" : "#1b1929", last ? WARM : null);
        ctx.font = `600 ${size}px 'Instrument Sans', sans-serif`; ctx.textAlign = "left"; ctx.fillStyle = mine ? "#ffc39a" : BONE; ctx.fillText(c.t, c.x + 7, c.y);
        ctx.globalAlpha = 1;
      });
      // the three candidates
      const rh = Math.min(44 * k, H * 0.115), y0 = H - 3 * (rh + 7) - 8;
      rows = options().map(([w, p], j) => {
        const yy = y0 + j * (rh + 7), bw = W - pad * 2;
        s.rect(pad, yy, bw, rh, 8, hot === j ? "#26203a" : "#171524", hot === j ? WARM : LINE, 1);
        ctx.save(); ctx.beginPath(); ctx.roundRect(pad, yy, bw, rh, 8); ctx.clip();
        const gr = ctx.createLinearGradient(pad, 0, pad + bw, 0); gr.addColorStop(0, "rgba(255,79,163,0.6)"); gr.addColorStop(1, "rgba(255,138,61,0.6)");
        ctx.fillStyle = gr; ctx.fillRect(pad, yy, bw * p * grow, rh); ctx.restore();
        ctx.textBaseline = "middle";
        ctx.font = `600 ${Math.max(13, 16 * k)}px 'Instrument Sans', sans-serif`; ctx.fillStyle = BONE; ctx.textAlign = "left"; ctx.fillText(w.trim(), pad + 12, yy + rh / 2 + 1);
        ctx.textAlign = "right"; ctx.fillText(p < 0.01 ? "<1%" : pct(p), pad + bw - 12, yy + rh / 2 + 1); ctx.textBaseline = "alphabetic";
        return [yy, rh];
      });
      if (full()) s.text(auto ? "" : "New opening to go again", W / 2, H - 30, 14, MIST, "center", 400);
      return auto || now - grewAt < 500;
    }
    const over = (y) => rows.findIndex(([a, h]) => y >= a && y <= a + h);
    s.canvas.addEventListener("pointermove", (e) => { if (coarse) return; const j = over(e.clientY - s.canvas.getBoundingClientRect().top); if (j !== hot) { hot = j; s.canvas.style.cursor = j < 0 ? "default" : "pointer"; s.wake(); } });
    s.canvas.addEventListener("pointerleave", () => { hot = -1; s.wake(); });
    const manual = () => { auto = false; s.press("auto", false); };
    s.tap((x, y) => { const j = over(y); if (j >= 0) { manual(); choose(j); } });
    s.keys({ 1: () => { manual(); choose(0); }, 2: () => { manual(); choose(1); }, 3: () => { manual(); choose(2); } });
    s.on("auto", () => { if (!P) return; auto = !auto; s.press("auto", auto); if (auto && full()) start(); nextAt = performance.now() + 500; tell(); });
    s.on("new", () => { if (P) start(); });
    s.press("auto", auto);
    loadNear(s, "assets/gpt2-next-words.json", (d) => {
      for (const p of d.prompts) { p.next = new Uint16Array(bytes(p.next).buffer); p.p = new Uint16Array(bytes(p.p).buffer); p.att = bytes(p.att); }
      data = d; start();
    });
  })();

  /* ================================================================
     DNA Sequence Transformer: build the other half of a double helix.
     Letters can flip to the ids the model's tokenizer uses for them.
  ================================================================= */
  (() => {
    const PAIR = { A: "T", T: "A", G: "C", C: "G" }, ID = { A: 4, T: 5, G: 6, C: 7 };
    const COL = { A: WARM, T: YOU, G: PINK, C: "#9d94ff" };
    let strand = [], n = 0, pos = 0, spin = 0, ids = false, auto = !reduceMotion, nextAt = 0, streak = 0, best = 0, wrong = null;
    const s = stage("mini-dna", draw);
    const base = (i) => { while (strand.length <= i) strand.push(pick("ATGC")); return strand[i]; };
    n = 9; pos = 9;

    function add(b) {
      const want = PAIR[base(n)];
      if (b !== want) {
        wrong = { b, at: performance.now() }; streak = 0;
        s.say(`${b} doesn't fit there. ${base(n)} only holds on to ${want}.`);
        return;
      }
      n++; streak++; best = Math.max(best, streak);
      if (!auto) s.say(`${streak} in a row${best > streak ? `, best ${best}` : ""}. Next up: ${base(n)}.`);
    }
    function draw(now, dt) {
      const { ctx, W, H, k } = s;
      if (auto && now > nextAt) { add(PAIR[base(n)]); nextAt = now + 620; }
      const dp = n - pos; pos += dp * Math.min(1, dt * 9); if (Math.abs(dp) < 0.002 || reduceMotion) pos = n;
      if (!reduceMotion) spin += dt * 0.5;
      ctx.fillStyle = INK; ctx.fillRect(0, 0, W, H);
      const gap = 36 * k, X = W * 0.6, cy = H * 0.5, amp = H * 0.25, r = 13 * k;
      const shake = wrong && now - wrong.at < 400 ? Math.sin(now / 18) * 5 : 0;
      const items = [];
      for (let i = Math.max(0, Math.floor(pos - X / gap - 1)); i < pos + (W - X) / gap + 1; i++) {
        const x = X + (i - pos) * gap, paired = i < n, open = clamp((i - pos + 2.5) / 3);   // 0 = wound up, 1 = unzipped
        const a = i * 0.55 + spin, wound = Math.cos(a) * amp, flat = -amp * 0.72;
        const y1 = cy + lerp(wound, flat, ease(open)), z1 = lerp(Math.sin(a), 0.6, ease(open));
        const y2 = cy + lerp(-wound, -flat, ease(open)), z2 = lerp(-Math.sin(a), 0.6, ease(open));
        items.push({ i, x, y1, y2, z1, z2, paired });
      }
      const rope = (key, zkey, list) => { for (let j = 1; j < list.length; j++) { const p = list[j - 1], q = list[j]; ctx.globalAlpha = 0.3 + 0.35 * (p[zkey] + 1) / 2; ctx.strokeStyle = "#8d8aab"; ctx.lineWidth = 4 * k; ctx.beginPath(); ctx.moveTo(p.x, p[key]); ctx.lineTo(q.x, q[key]); ctx.stroke(); } ctx.globalAlpha = 1; };
      rope("y1", "z1", items); rope("y2", "z2", items.filter((o) => o.paired));
      const bead = (x, y, z, b, alpha = 1) => {
        const f = 0.78 + 0.22 * z; ctx.globalAlpha = alpha * (0.5 + 0.5 * (z + 1) / 2);
        s.disc(x, y, r * f, COL[b]); ctx.fillStyle = "#14111f"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.font = `700 ${r * f * 1.2}px 'Bricolage Grotesque', sans-serif`; ctx.fillText(ids ? ID[b] : b, x, y + 1); ctx.textBaseline = "alphabetic"; ctx.globalAlpha = 1;
      };
      for (const o of items) {
        const b = base(o.i), p = PAIR[b];
        if (o.paired) {
          const m = (o.y1 + o.y2) / 2; ctx.lineWidth = 3 * k; ctx.globalAlpha = 0.55;
          ctx.strokeStyle = COL[b]; ctx.beginPath(); ctx.moveTo(o.x, o.y1); ctx.lineTo(o.x, m); ctx.stroke();
          ctx.strokeStyle = COL[p]; ctx.beginPath(); ctx.moveTo(o.x, m); ctx.lineTo(o.x, o.y2); ctx.stroke(); ctx.globalAlpha = 1;
          const front = o.z1 > o.z2;
          if (front) { bead(o.x, o.y2, o.z2, p); bead(o.x, o.y1, o.z1, b); } else { bead(o.x, o.y1, o.z1, b); bead(o.x, o.y2, o.z2, p); }
        } else {
          bead(o.x, o.y1, o.z1, b, o.i === n ? 1 : 0.6);
          if (o.i === n) {
            const x = o.x + shake, col = shake ? BAD : BONE;
            ctx.setLineDash([4, 4]); ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, o.y2, r * 1.1, 0, TAU); ctx.stroke();
            ctx.globalAlpha = 0.4; ctx.beginPath(); ctx.moveTo(o.x, o.y1 + r); ctx.lineTo(x, o.y2 - r * 1.1); ctx.stroke(); ctx.globalAlpha = 1; ctx.setLineDash([]);
            s.text(shake ? (ids ? ID[wrong.b] : wrong.b) : "?", x, o.y2 + 5 * k, 15, col, "center", 700);
          }
        }
      }
      s.text(ids ? "What the model sees: A=4  T=5  G=6  C=7" : "A holds T, G holds C", 14, 22 * k, 12.5, MIST, "left", 400);
      s.text(`${n - 9} paired`, W - 14, H - 14, 12.5, MIST, "right", 400);
      return !reduceMotion || pos !== n || !!shake;
    }
    function mine(b) { if (auto) { auto = false; streak = 0; s.press("auto", false); } add(b); }
    for (const b of "ATGC") s.on(b, () => mine(b));
    s.keys({ a: () => mine("A"), t: () => mine("T"), g: () => mine("G"), c: () => mine("C") });
    s.on("auto", () => { auto = !auto; s.press("auto", auto); s.say(auto ? "Zipping itself up. Press a letter to take over." : `Your turn. What goes with ${base(n)}?`); });
    s.on("ids", () => { ids = !ids; s.press("ids", ids); });
    s.press("auto", auto);
  })();

  /* ================================================================
     Cliffhanger: climb a wall hold by hold, in a place of your choosing.
     Units are canvas widths, y goes up from the ground.
  ================================================================= */
  (() => {
    const REACH = 0.36, WORLDS = ["gym", "canyon", "peak"];
    let holds, route, hands, side, body, grip, state, cam = 0, auto = true, nextAt = 0, world = 1, fall = 0, topY, from, movedAt = 0, moves = 0, going = !reduceMotion, sky = 1;
    const s = stage("mini-cliff", draw);

    function build() {
      holds = []; route = [];
      let x = 0.5, y = 0.34;
      for (let i = 0; i < 15; i++) {
        const h = { x, y, r: i % 5 === 4 ? 0.036 : 0.018 + Math.random() * 0.01, a: Math.random() * 6, rest: i % 5 === 4, on: true };
        holds.push(h); route.push(h);
        x = clamp(x + (Math.random() - 0.5) * 0.44, 0.16, 0.84); y += 0.15 + Math.random() * 0.05;
      }
      topY = route[14].y; route[14].top = true; route[14].r = 0.04;
      for (let n = 0; n < 60; n++) {                 // tempting little edges off the route
        const h = { x: 0.06 + Math.random() * 0.88, y: 0.2 + Math.random() * (topY - 0.2), r: 0.009 + Math.random() * 0.005, a: Math.random() * 6 };
        if (holds.every((o) => Math.hypot(o.x - h.x, o.y - h.y) > 0.11)) holds.push(h);
      }
    }
    function start(self) {
      build(); auto = self; hands = [route[0], route[0]]; side = 0; body = { x: 0.5, y: route[0].y - 0.17 }; from = { ...body };
      grip = 1; state = "climb"; fall = 0; moves = 0; cam = 0; nextAt = performance.now() + 900; movedAt = 0;
      s.press("watch", self); s.press("climb", !self);
      s.say(self ? "Watching the route first. Bright holds are the way up." : `${coarse ? "Tap" : "Click"} a hold inside the circle. Tiny ones burn your grip, big ones let you rest.`);
    }
    const chest = () => ({ x: body.x, y: body.y + 0.1 });
    const reachable = (h) => { const c = chest(); return !hands.includes(h) && Math.hypot(h.x - c.x, h.y - c.y) < REACH; };
    function grab(h) {
      if (state !== "climb") return;
      if (!reachable(h)) { if (!auto && !hands.includes(h)) s.say("Too far. Move up to something closer first."); return; }
      side = Math.abs(h.x - hands[0].x) + Math.abs(h.y - hands[0].y) * 2 > Math.abs(h.x - hands[1].x) + Math.abs(h.y - hands[1].y) * 2 ? 0 : 1;
      if (hands[0] !== hands[1]) side = hands[0].y < hands[1].y ? 0 : 1;      // the lower hand moves
      hands[side] = h; from = { ...body }; movedAt = performance.now(); moves++;
      if (h.top) { state = "top"; s.say(auto ? "Topped out. Your turn?" : `Topped out in ${moves} moves with ${pct(grip)} grip left.`); nextAt = movedAt + 2600; }
    }
    const goal = () => { const m = { x: (hands[0].x + hands[1].x) / 2, y: (hands[0].y + hands[1].y) / 2 }; return { x: lerp(m.x, hands[side].x, 0.3), y: Math.max(hands[0].y, hands[1].y) - 0.19 }; };

    function backdrop(now, base) {
      const { ctx, W, H } = s, w = WORLDS[world], g = ctx.createLinearGradient(0, 0, 0, H), up = cam / (topY || 1);
      const [a, b] = { gym: ["#1d1830", "#2b2140"], canyon: ["#3a1d4d", "#d9653f"], peak: ["#070a1c", "#25306b"] }[w];
      g.addColorStop(0, a); g.addColorStop(1, b); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      const rnd = rngFrom(77);
      if (w === "gym") {
        ctx.strokeStyle = "rgba(255,255,255,0.05)"; ctx.lineWidth = 1.5;
        for (let i = 0; i <= 5; i++) { ctx.beginPath(); ctx.moveTo(i * W / 5, 0); ctx.lineTo(i * W / 5, H); ctx.stroke(); }
        for (let y = base % (W / 5); y < H; y += W / 5) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
      } else if (w === "canyon") {
        s.disc(W * 0.78, H * (0.3 + up * 0.35), W * 0.075, "#ffd9a0");
        for (const [y, c, m] of [[0.55, "#a5464c", 0.35], [0.72, "#6d2c4b", 0.6]]) {
          ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(0, H);
          for (let i = 0; i <= 9; i++) { const h = H * (y + up * m) - rnd() * H * 0.16; ctx.lineTo(i * W / 9 - W * 0.02, h); ctx.lineTo(i * W / 9 + W * 0.06, h); }
          ctx.lineTo(W, H); ctx.fill();
        }
      } else {
        for (let i = 0; i < 60; i++) { ctx.globalAlpha = 0.25 + rnd() * 0.6; ctx.fillStyle = "#fff"; const z = rnd() * 1.4 + 0.4; ctx.fillRect(rnd() * W, rnd() * H * 0.8, z, z); }
        ctx.globalAlpha = 1; ctx.fillStyle = "rgba(190,200,255,0.16)";
        for (let i = 0; i < 9; i++) { const x = ((rnd() * W * 1.4 + (going ? now / 90 : 0) * (0.5 + rnd())) % (W * 1.4)) - W * 0.2; ctx.beginPath(); ctx.ellipse(x, H * (0.82 + up * 0.25) + rnd() * H * 0.12, W * 0.2, H * 0.06, 0, 0, TAU); ctx.fill(); }
      }
      // the rock itself
      ctx.fillStyle = { gym: "rgba(98,84,255,0.10)", canyon: "rgba(60,22,40,0.72)", peak: "rgba(24,28,58,0.85)" }[w];
      ctx.beginPath(); ctx.moveTo(W * 0.02, H); 
      const r2 = rngFrom(5); for (let i = 0; i < 40; i++) ctx.lineTo(W * (0.015 + r2() * 0.03), base - i * W * 0.09);
      const r3 = rngFrom(9); for (let i = 39; i >= 0; i--) ctx.lineTo(W * (0.955 + r3() * 0.03), base - i * W * 0.09);
      ctx.lineTo(W * 0.98, H); ctx.closePath(); ctx.fill();
    }
    function draw(now, dt) {
      const { ctx, W, H, k } = s;
      if (!holds) start(true);
      if (auto && going && now > nextAt) {
        if (state !== "climb") start(true);
        else { const i = Math.max(route.indexOf(hands[0]), route.indexOf(hands[1])); if (route[i + 1]) grab(route[i + 1]); if (state === "climb") nextAt = now + 950; }
      }
      if (state === "climb") {
        const m = going ? ease((now - movedAt) / 320) : 1, g = goal();
        body.x = lerp(from.x, g.x, movedAt ? m : 1); body.y = lerp(from.y, g.y, movedAt ? m : 1);
        if (!auto && moves) {
          const worst = Math.min(hands[0].r, hands[1].r), rest = hands.some((h) => h.rest);
          grip = clamp(grip + dt * (rest ? 0.3 : worst < 0.015 ? -0.24 : -0.1));
          if (grip <= 0) { state = "fall"; fall = 0; s.say("Pumped out. The rope's got you, that's what practice is for. Press You climb to go again."); }
        }
      } else if (state === "top") { const g = goal(); body.x = lerp(body.x, g.x, 0.2); body.y = lerp(body.y, g.y + 0.06, 0.2); }
      else if (fall < 0.3) { fall += dt * 0.9; body.y = Math.max(0.12, body.y - dt * 0.9); }
      const want = clamp(body.y - (H / W) * 0.42, 0, 9); cam += (want - cam) * (reduceMotion ? 1 : Math.min(1, dt * 5));
      const base = H + cam * W, X = (x) => x * W, Y = (y) => base - y * W;
      backdrop(now, base);
      ctx.fillStyle = "#0f0d18"; ctx.fillRect(0, Y(0.03), W, H);

      if (!auto && state === "climb") {
        const c = chest(); ctx.setLineDash([4, 6]); ctx.strokeStyle = "rgba(127,212,255,0.45)"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(X(c.x), Y(c.y), REACH * W, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      }
      for (const h of holds) {
        const y = Y(h.y); if (y < -30 || y > H + 30) continue;
        const near = !auto && state === "climb" && reachable(h);
        ctx.fillStyle = h.top ? GOOD : h.on ? (h.rest ? WARM : PINK) : world === 1 ? "#c79a8f" : "#7d7a9c";
        if (near) { ctx.shadowColor = YOU; ctx.shadowBlur = 12; }
        ctx.beginPath();
        for (let i = 0; i < 7; i++) { const a = h.a + i / 7 * TAU, r = h.r * W * (0.82 + 0.25 * Math.sin(i * 2.1 + h.a)); ctx.lineTo(X(h.x) + Math.cos(a) * r * 1.2, y + Math.sin(a) * r); }
        ctx.closePath(); ctx.fill(); ctx.shadowBlur = 0;
        if (h.top) s.text("top", X(h.x), y - h.r * W - 7, 12, GOOD, "center", 700);
      }
      // rope, then the climber: two-bone arms and legs
      const cx = X(body.x), hip = Y(body.y), neck = Y(body.y + 0.105), t = 0.021 * W;
      ctx.strokeStyle = "rgba(241,236,228,0.45)"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(cx, hip); ctx.quadraticCurveTo(lerp(cx, X(route[14].x), 0.5) + 6, (hip + Y(topY)) / 2, X(route[14].x), Y(topY + 0.03)); ctx.stroke();
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      const limb = (x0, y0, x1, y1, L, bend, col, w) => {
        const dx = x1 - x0, dy = y1 - y0, d = Math.min(Math.hypot(dx, dy) || 1, L * 1.99), q = Math.sqrt(Math.max(0, L * L - d * d / 4)) * bend, dd = Math.hypot(dx, dy) || 1;
        ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo((x0 + x1) / 2 - dy / dd * q, (y0 + y1) / 2 + dx / dd * q); ctx.lineTo(x1, y1); ctx.stroke();
      };
      const m = going ? ease((now - movedAt) / 260) : 1, dangling = state === "fall", sway = dangling && going ? Math.sin(now / 300) * 0.02 * W : 0;
      [0, 1].forEach((i) => {
        const h = hands[i], sgn = i === (hands[0].x <= hands[1].x ? 0 : 1) ? -1 : 1;
        let hx = X(h.x), hy = Y(h.y);
        if (i === side && movedAt) { hx = lerp(cx + sgn * 0.05 * W, hx, m); hy = lerp(neck, hy, m); }
        if (dangling) { hx = cx + sgn * 0.07 * W + sway; hy = neck + 0.08 * W; }
        limb(cx + sgn * t * 0.8, neck + t * 0.6, hx, hy, 0.105 * W, sgn, "#e9b48f", t * 0.75);
        const step = dangling ? 0 : Math.sin(moves * 1.9 + i * 2.4) * 0.03 * W;
        limb(cx + sgn * t * 0.5, hip, cx + sgn * 0.075 * W + sway, hip + 0.13 * W + step, 0.085 * W, -sgn, "#3f3a63", t * 0.95);
      });
      ctx.strokeStyle = COLD; ctx.lineWidth = t * 2; ctx.beginPath(); ctx.moveTo(cx, hip); ctx.lineTo(cx, neck + t * 0.7); ctx.stroke();
      ctx.strokeStyle = WARM; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(cx - t, hip); ctx.lineTo(cx + t, hip); ctx.stroke();
      s.disc(cx, neck - t * 1.1, t * 1.15, "#e9b48f"); ctx.fillStyle = PINK; ctx.beginPath(); ctx.arc(cx, neck - t * 1.3, t * 1.25, Math.PI, 0); ctx.fill();
      ctx.lineCap = "butt";

      s.rect(8, 8, 104 * k, (auto ? 24 : 42) * k, 7, "rgba(10,10,18,0.65)");
      s.text(`${Math.max(0, body.y * 9 - 1).toFixed(1)} m up`, 16, 8 + 17 * k, 12.5, BONE);
      if (!auto) { s.rect(16, 8 + 26 * k, 88 * k, 6 * k, 3, "#3a3654"); s.rect(16, 8 + 26 * k, Math.max(1, 88 * k * grip), 6 * k, 3, grip > 0.5 ? GOOD : grip > 0.25 ? WARM : BAD); }
      if (state === "top") s.big("Topped out", W / 2, H * 0.24, 34, GOOD);
      return going && (auto || state === "climb" || state === "top" ? now - movedAt < 3000 || auto || (state === "climb" && moves > 0) || world === 2 : true);
    }
    s.on("watch", () => { going = true; start(true); });
    s.on("climb", () => { going = true; start(false); });
    s.on("world", () => { world = (world + 1) % 3; });
    s.tap((x, y) => {
      if (auto || state !== "climb") { going = true; start(false); return; }
      const wx = x / s.W, wy = (s.H + cam * s.W - y) / s.W;
      let best = null, d = 0.08;
      for (const h of holds) { const q = Math.hypot(h.x - wx, h.y - wy) - h.r; if (q < d) { d = q; best = h; } }
      if (best) grab(best);
    });
    // keyboard: up takes the easiest reachable hold above, left and right lean that way
    const lean = (dir) => () => {
      if (auto || state !== "climb") { going = true; start(false); return; }
      const c = chest(), ok = holds.filter((h) => reachable(h) && h.y > Math.min(hands[0].y, hands[1].y) - 0.02 && (!dir || (h.x - c.x) * dir > 0));
      const score = (h) => h.y + h.r * 6 - (dir ? 0 : Math.abs(h.x - c.x) * 0.3);
      ok.sort((p, q) => score(q) - score(p)); if (ok[0]) grab(ok[0]);
    };
    s.keys({ arrowup: lean(0), arrowleft: lean(-1), arrowright: lean(1) });
  })();
})();
