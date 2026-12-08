// Shared bits for the loading placeholders ("skeletons") each chart draws
// before its data arrives. Every chart draws its own skeleton with the same
// layout code as the real thing, so nothing jumps when the data lands.

const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// one clock for every shimmer, so they sweep in step and a restarted one doesn't jump
const T0 = performance.now();

/**
 * Calls frame(t) on every animation frame until stop() is called.
 * t is seconds on the shared clock. With reduced motion it draws a single frame.
 * draw() repaints right away, e.g. after the canvas was resized (which clears it).
 */
export function startShimmer(frame) {
  let id = 0, alive = true;
  const tick = now => {
    if (!alive) return;
    frame((now - T0) / 1000);
    if (!reduced) id = requestAnimationFrame(tick);
  };
  tick(performance.now());
  return {
    stop() { alive = false; cancelAnimationFrame(id); },
    draw() { if (alive) frame((performance.now() - T0) / 1000); },
  };
}

/** A soft light band sweeping left to right across a box, once every ~1.6s. */
export function drawShimmer(ctx, x, y, w, h, t) {
  if (reduced) return;
  const period = 1.6, band = Math.max(120, w * 0.35);
  const p = (t % period) / period;
  const cx = x - band + p * (w + band * 2);
  const g = ctx.createLinearGradient(cx - band, y, cx + band, y + h * 0.25);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.045)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
}

/** A smooth made-up wiggle in [0,1], for placeholder lines. Deterministic. */
export function wiggle(f) {
  return 0.5 + 0.22 * Math.sin(f * 5.1 + 0.6) + 0.12 * Math.sin(f * 13.3 + 2) + 0.06 * Math.sin(f * 31 + 1);
}
