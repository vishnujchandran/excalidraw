import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";
import type { LocalPoint } from "@excalidraw/math";

// Holm-only presentation smoothing for received room updates. The authoritative
// scene, checkpoint saves and exports still use the real element objects.
interface Reveal {
  from: number;
  to: number;
  start: number;
  duration: number;
  nonce: number;
  packet: number;
  cadence: number;
  jitter: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
}

interface TransformReveal {
  from: Box;
  to: Box;
  start: number;
  duration: number;
  nonce: number;
  packet: number;
  cadence: number;
  jitter: number;
}

const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));
const reveals = new WeakMap<ExcalidrawElement, Reveal>();
const transforms = new WeakMap<ExcalidrawElement, TransformReveal>();
const extent = (r: Reveal, now: number) =>
  r.from + (r.to - r.from) * Math.min(1, Math.max(0, (now - r.start) / r.duration));
const boxOf = (el: ExcalidrawElement): Box => ({
  x: el.x,
  y: el.y,
  width: el.width,
  height: el.height,
  angle: el.angle,
});
const mix = (a: number, b: number, f: number) => a + (b - a) * f;
const boxAt = (r: TransformReveal, now: number): Box => {
  const f = Math.min(1, Math.max(0, (now - r.start) / r.duration));
  return {
    x: mix(r.from.x, r.to.x, f),
    y: mix(r.from.y, r.to.y, f),
    width: mix(r.from.width, r.to.width, f),
    height: mix(r.from.height, r.to.height, f),
    angle: mix(r.from.angle, r.to.angle, f),
  };
};
const animatesBox = (el: ExcalidrawElement) =>
  el.type === "rectangle" || el.type === "diamond" || el.type === "ellipse";

export function markRemoteInk(
  prev: ExcalidrawElement | undefined,
  next: ExcalidrawElement,
  now: number,
  activeInkId?: string | null,
) {
  markRemoteTransform(prev, next, now);

  if (
    !prev &&
    next.type === "freedraw" &&
    next.id === activeInkId &&
    !next.isDeleted &&
    !next.angle &&
    next.points.length > 1 &&
    next.points.length <= 32
  ) {
    reveals.set(next, {
      from: 1,
      to: next.points.length,
      start: now,
      duration: 80,
      nonce: next.versionNonce,
      packet: now,
      cadence: 100,
      jitter: 0,
    });
    return;
  }

  if (
    prev?.type !== "freedraw" ||
    next.type !== "freedraw" ||
    prev.isDeleted ||
    next.isDeleted ||
    prev.id !== next.id ||
    next.version <= prev.version ||
    prev.angle ||
    next.angle ||
    prev.x !== next.x ||
    prev.y !== next.y
  ) {
    return;
  }

  const n = prev.points.length;
  const end = next.points.length;
  if (
    !n ||
    end <= n ||
    end - n > 96 ||
    end > 4096 ||
    !prev.points.every(
      ([x, y], i) => next.points[i][0] === x && next.points[i][1] === y,
    )
  ) {
    return;
  }

  const previous = reveals.get(prev);
  const prior = previous?.nonce === prev.versionNonce ? previous : undefined;
  const from = prior ? extent(prior, now) : n;
  const gap = prior ? now - prior.packet : 0;
  const burst = !!prior && gap < 32;
  const sample = clamp(gap, 50, 360);
  const cadence = !prior
    ? 100
    : burst
      ? prior.cadence
      : prior.cadence + 0.4 * (sample - prior.cadence);
  const jitter = !prior
    ? 0
    : burst
      ? prior.jitter
      : 0.65 * prior.jitter + 0.35 * Math.abs(sample - prior.cadence);
  const windowMs = burst
    ? Math.max(1, prior.start + prior.duration - now)
    : clamp(cadence + jitter, 65, 300);
  const duration =
    activeInkId !== undefined && activeInkId !== next.id
      ? Math.min(65, windowMs)
      : windowMs;

  reveals.set(next, {
    from,
    to: end,
    start: now,
    duration,
    nonce: next.versionNonce,
    cadence,
    jitter,
    packet: burst ? prior.packet : now,
  });
}

export function markRemoteTransform(
  prev: ExcalidrawElement | undefined,
  next: ExcalidrawElement,
  now: number,
) {
  if (
    !prev ||
    !animatesBox(next) ||
    prev.type !== next.type ||
    prev.isDeleted ||
    next.isDeleted ||
    prev.id !== next.id ||
    next.version <= prev.version
  ) {
    return;
  }

  const to = boxOf(next);
  if (
    prev.x === to.x &&
    prev.y === to.y &&
    prev.width === to.width &&
    prev.height === to.height &&
    prev.angle === to.angle
  ) {
    return;
  }

  const previous = transforms.get(prev);
  const prior = previous?.nonce === prev.versionNonce ? previous : undefined;
  const from = prior ? boxAt(prior, now) : boxOf(prev);
  const pixels =
    Math.hypot(to.x - from.x, to.y - from.y) +
    Math.abs(to.width - from.width) +
    Math.abs(to.height - from.height);

  // Treat very large jumps as recovery/snapshot catch-up and render them
  // immediately instead of animating across the whole canvas.
  if (pixels > 2400) {
    return;
  }

  const gap = prior ? now - prior.packet : 0;
  const burst = !!prior && gap < 32;
  const sample = clamp(gap, 50, 280);
  const cadence = !prior
    ? 90
    : burst
      ? prior.cadence
      : prior.cadence + 0.45 * (sample - prior.cadence);
  const jitter = !prior
    ? 0
    : burst
      ? prior.jitter
      : 0.6 * prior.jitter + 0.4 * Math.abs(sample - prior.cadence);

  transforms.set(next, {
    from,
    to,
    start: now,
    duration: burst
      ? Math.max(1, prior.start + prior.duration - now)
      : clamp(cadence + jitter, 70, 190),
    nonce: next.versionNonce,
    cadence,
    jitter,
    packet: burst ? prior.packet : now,
  });
}

export function hasActiveRemoteInk(el: ExcalidrawElement, now: number) {
  const r = reveals.get(el);
  const t = transforms.get(el);
  return (
    (!!r && r.nonce === el.versionNonce && now < r.start + r.duration) ||
    (!!t && t.nonce === el.versionNonce && now < t.start + t.duration)
  );
}

export function visibleRemoteInk(
  el: NonDeletedExcalidrawElement,
  now: number,
): NonDeletedExcalidrawElement {
  let view = el;
  const t = transforms.get(el);
  if (t && t.nonce === el.versionNonce && now < t.start + t.duration) {
    view = { ...view, ...boxAt(t, now) } as NonDeletedExcalidrawElement;
  }

  const r = reveals.get(el);
  if (
    !r ||
    view.type !== "freedraw" ||
    r.nonce !== view.versionNonce ||
    now >= r.start + r.duration
  ) {
    return view;
  }

  const count = extent(r, now);
  const whole = Math.floor(count);
  const fraction = count - whole;
  const points = view.points.slice(0, whole);
  const pressures = view.pressures.slice(0, whole);

  if (fraction > 0 && whole < r.to) {
    const [x, y] = points[whole - 1];
    const [nx, ny] = view.points[whole];
    points.push([x + (nx - x) * fraction, y + (ny - y) * fraction] as LocalPoint);
    if (view.pressures.length === r.to) {
      pressures.push(
        view.pressures[whole - 1] +
          (view.pressures[whole] - view.pressures[whole - 1]) * fraction,
      );
    }
  }

  return { ...view, points, pressures };
}
