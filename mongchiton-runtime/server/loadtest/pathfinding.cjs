// A* over a scene's VMAP grid with the same step rule the server accepts (walk-guard canStep),
// walk timing, and the portal route between scenes.
'use strict';
const { canStep } = require('../src/movement/walk-guard.cjs');
const { DX, DY, directionOf } = require('./protocol.cjs');

const TILE_PX = 25;
const DEFAULT_SPEED = 150; // px per second, the server's base movement speed
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// Time the client takes to animate one step.
function stepMs(dx, dy, speed = DEFAULT_SPEED) {
  return (dx && dy ? TILE_PX * Math.SQRT2 : TILE_PX) / (speed || DEFAULT_SPEED) * 1000;
}

function heapPush(heap, node) {
  heap.push(node);
  let i = heap.length - 1;
  while (i > 0) {
    const up = (i - 1) >> 1;
    if (heap[up].f <= node.f) break;
    heap[i] = heap[up];
    i = up;
  }
  heap[i] = node;
}

function heapPop(heap) {
  const top = heap[0], last = heap.pop();
  if (!heap.length) return top;
  let i = 0;
  for (;;) {
    let child = i * 2 + 1;
    if (child >= heap.length) break;
    if (child + 1 < heap.length && heap[child + 1].f < heap[child].f) child++;
    if (heap[child].f >= last.f) break;
    heap[i] = heap[child];
    i = child;
  }
  heap[i] = last;
  return top;
}

// Tiles from `start` (included) to the first tile within `within` of `goal`, or null when unreachable.
function findPath(grid, start, goal, within = 0, maxExpanded = 120000) {
  if (chebyshev(start, goal) <= within) return [{ x: start.x, y: start.y }];
  const w = grid.w, key = (x, y) => y * w + x;
  const h = (x, y) => {
    const dx = Math.max(0, Math.abs(x - goal.x) - within), dy = Math.max(0, Math.abs(y - goal.y) - within);
    return Math.max(dx, dy) + 0.414 * Math.min(dx, dy);
  };
  const cost = new Map([[key(start.x, start.y), 0]]), parent = new Map();
  const heap = [{ x: start.x, y: start.y, g: 0, f: h(start.x, start.y) }];
  let expanded = 0;
  while (heap.length && expanded++ < maxExpanded) {
    const node = heapPop(heap), k = key(node.x, node.y);
    if (node.g > cost.get(k)) continue;
    if (chebyshev(node, goal) <= within) {
      const path = [];
      for (let at = k; at !== undefined; at = parent.get(at)) path.push({ x: at % w, y: Math.floor(at / w) });
      return path.reverse();
    }
    for (let d = 0; d < 8; d++) {
      const x = node.x + DX[d], y = node.y + DY[d];
      if (x < 0 || y < 0 || x >= grid.w || y >= grid.h || !canStep(grid, node.x, node.y, x, y)) continue;
      const g = node.g + (d % 2 ? 1 : 1.414), next = key(x, y);
      if (cost.has(next) && cost.get(next) <= g) continue;
      cost.set(next, g);
      parent.set(next, k);
      heapPush(heap, { x, y, g, f: g + h(x, y) });
    }
  }
  return null;
}

// Direction codes of a tile path (one per step).
function directions(path) {
  const out = [];
  for (let i = 1; i < path.length; i++) out.push(directionOf(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  return out;
}

// Portals to walk through from scene `from` to scene `to`, only into scenes `level` may enter.
function sceneRoute(scenes, from, to, level, levelLimit = () => 0) {
  if (from === to) return [];
  const queue = [{ id: from, route: [] }], seen = new Set([from]);
  for (let i = 0; i < queue.length; i++) {
    const { id, route } = queue[i];
    for (const portal of scenes(id)?.trans || []) {
      if (seen.has(portal.target) || !scenes(portal.target) || levelLimit(portal.target) > level) continue;
      seen.add(portal.target);
      const next = [...route, { from: id, ...portal }];
      if (portal.target === to) return next;
      queue.push({ id: portal.target, route: next });
    }
  }
  return null;
}

module.exports = { findPath, directions, sceneRoute, stepMs, chebyshev, DEFAULT_SPEED };
