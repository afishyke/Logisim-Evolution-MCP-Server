import type { Point, Rect } from "./layout.js";

interface State {
  id: number;
  cost: number;
  estimate: number;
}

// Prefer progress toward the target on equal estimates. The state id is a
// deterministic final tie-breaker, independent of the input graph's order.
function earlier(a: State, b: State): boolean {
  return a.estimate < b.estimate || (a.estimate === b.estimate &&
    (a.cost > b.cost || (a.cost === b.cost && a.id < b.id)));
}

class Frontier {
  private readonly items: State[] = [];

  push(item: State): void {
    let index = this.items.length;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!earlier(item, this.items[parent]!)) break;
      this.items[index] = this.items[parent]!;
      index = parent;
    }
    this.items[index] = item;
  }

  pop(): State | undefined {
    const first = this.items[0];
    const last = this.items.pop();
    if (this.items.length && last) {
      let index = 0;
      while (index * 2 + 1 < this.items.length) {
        let child = index * 2 + 1;
        if (child + 1 < this.items.length && earlier(this.items[child + 1]!, this.items[child]!)) child++;
        if (!earlier(this.items[child]!, last)) break;
        this.items[index] = this.items[child]!;
        index = child;
      }
      this.items[index] = last;
    }
    return first;
  }
}

interface Costs {
  length: number;
  bends: number;
  congestion: number;
}

/** One bounded grid per routing attempt. Directions are east, south, west, north. */
export class RoutingGrid {
  private readonly left: number;
  private readonly top: number;
  private readonly columns: number;
  private readonly rows: number;
  private readonly offsets: number[];
  private readonly blocked: Uint8Array;
  private readonly owners: Uint16Array;
  private readonly exclusion: Int16Array;
  private readonly goals: Uint32Array;
  private readonly seen: Uint32Array;
  private readonly best: Float64Array;
  private readonly previous: Int32Array;
  private generation = 0;

  constructor(region: Rect, private readonly step: number, private readonly spacing: number) {
    this.left = Math.ceil(region.left / step) * step;
    this.top = Math.ceil(region.top / step) * step;
    this.columns = Math.floor((region.right - this.left) / step) + 1;
    this.rows = Math.floor((region.bottom - this.top) / step) + 1;
    this.offsets = [1, this.columns, -1, -this.columns];
    const size = this.columns * this.rows;
    this.blocked = new Uint8Array(size);
    this.owners = new Uint16Array(size);
    this.exclusion = new Int16Array(size);
    this.goals = new Uint32Array(size);
    this.seen = new Uint32Array(size * 4);
    this.best = new Float64Array(size * 4);
    this.previous = new Int32Array(size * 4);
    for (let x = 0; x < this.columns; x++) {
      this.blocked[x]! |= 8;
      this.blocked[size - this.columns + x]! |= 2;
    }
    for (let y = 0; y < size; y += this.columns) {
      this.blocked[y]! |= 4;
      this.blocked[y + this.columns - 1]! |= 1;
    }
  }

  private index(p: Point): number {
    return (p.y - this.top) / this.step * this.columns + (p.x - this.left) / this.step;
  }

  private point(index: number): Point {
    return { x: this.left + (index % this.columns) * this.step, y: this.top + Math.floor(index / this.columns) * this.step };
  }

  // Rasterize edges, not just nodes. Even a narrow label between two coarse
  // grid points must block traversal. Touching a clearance boundary is legal.
  block(rect: Rect): void {
    const x0 = (rect.left - this.left) / this.step;
    const x1 = (rect.right - this.left) / this.step;
    const y0 = (rect.top - this.top) / this.step;
    const y1 = (rect.bottom - this.top) / this.step;
    const startX = Math.max(0, Math.floor(x0));
    const endX = Math.min(this.columns - 1, Math.ceil(x1));
    const startY = Math.max(0, Math.floor(y0));
    const endY = Math.min(this.rows - 1, Math.ceil(y1));
    for (let y = startY; y <= endY; y++) {
      for (let x = startX; x <= endX; x++) {
        const index = y * this.columns + x;
        if (y > y0 && y < y1 && x < endX) {
          this.blocked[index]! |= 1;
          this.blocked[index + 1]! |= 4;
        }
        if (x > x0 && x < x1 && y < endY) {
          this.blocked[index]! |= 2;
          this.blocked[index + this.columns]! |= 8;
        }
      }
    }
  }

  // Even at zero clearance, a free route must never tap a component port.
  // Required port stubs are checked and inserted separately by the caller.
  blockPort(p: Point): void {
    const index = this.index(p);
    for (let dir = 0; dir < 4; dir++) {
      if (!(this.blocked[index]! & (1 << dir))) this.blocked[index + this.offsets[dir]!]! |= 1 << (dir ^ 2);
    }
    this.blocked[index] = 15;
  }

  reserve(point: Point, net: number): number {
    const index = this.index(point);
    const existing = this.owners[index]!;
    if (existing) return existing === net ? 0 : existing;
    const exclusion = this.exclusion[index]!;
    if (exclusion && exclusion !== net) return -1;
    this.owners[index] = net;
    const radius = Math.ceil(this.spacing / this.step) - 1;
    if (radius < 1) return 0;
    const x = index % this.columns;
    const y = Math.floor(index / this.columns);
    for (let row = Math.max(0, y - radius); row <= Math.min(this.rows - 1, y + radius); row++) {
      for (let col = Math.max(0, x - radius); col <= Math.min(this.columns - 1, x + radius); col++) {
        const nearby = row * this.columns + col;
        const owner = this.exclusion[nearby];
        this.exclusion[nearby] = owner && owner !== net ? -1 : net;
      }
    }
    return 0;
  }

  search(start: Point, direction: number, targets: Point[], net: number, weights: Costs,
    budget: { used: number; limit: number }): Point[] | null {
    // Generations avoid clearing the entire search space for every fanout leg.
    const run = ++this.generation;
    const source = this.index(start);
    let left = this.columns, top = this.rows, right = -1, bottom = -1;
    for (const target of targets) {
      const index = this.index(target);
      if (index === source) return [start];
      if (this.blocked[index] === 15 || (this.owners[index] && this.owners[index] !== net)
        || (this.exclusion[index] && this.exclusion[index] !== net)) continue;
      this.goals[index] = run;
      const x = index % this.columns, y = Math.floor(index / this.columns);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (right < 0) return null;
    const length = Math.max(0.001, weights.length * this.step);
    const queue = new Frontier();
    const initial = source * 4 + direction;
    this.best[initial] = 0;
    this.seen[initial] = run;
    this.previous[initial] = -1;
    queue.push({ id: initial, cost: 0, estimate: 0 });
    for (let current = queue.pop(); current; current = queue.pop()) {
      if (current.cost !== this.best[current.id]) continue;
      if (++budget.used > budget.limit) return null;
      const cell = current.id >> 2;
      if (this.goals[cell] === run) {
        const path: Point[] = [];
        for (let id = current.id; id !== -1; id = this.previous[id]!) path.push(this.point(id >> 2));
        return path.reverse();
      }
      const mask = this.blocked[cell]!;
      for (let dir = 0; dir < 4; dir++) {
        if (mask & (1 << dir)) continue;
        const next = cell + this.offsets[dir]!;
        const owner = this.owners[next], exclusion = this.exclusion[next];
        if ((owner && owner !== net) || (exclusion && exclusion !== net)) continue;
        const id = next * 4 + dir;
        let cost = current.cost + length + ((current.id & 3) === dir ? 0 : weights.bends);
        if (this.seen[id] === run && cost >= this.best[id]!) continue;
        const x = next % this.columns, y = Math.floor(next / this.columns);
        if (weights.congestion) {
          for (let side = 0; side < 4; side++) {
            if ((side === 0 && x === this.columns - 1) || (side === 2 && x === 0)) continue;
            const nearby = this.owners[next + this.offsets[side]!];
            if (nearby && nearby !== net) cost += weights.congestion;
          }
          if (this.seen[id] === run && cost >= this.best[id]!) continue;
        }
        this.seen[id] = run;
        this.best[id] = cost;
        this.previous[id] = current.id;
        // The entire connected tree is a goal. Stop at first contact, so
        // each step to its bounding box costs at least one full grid length.
        const distance = Math.max(0, left - x, x - right) + Math.max(0, top - y, y - bottom);
        queue.push({ id, cost, estimate: cost + distance * length });
      }
    }
    return null;
  }
}
