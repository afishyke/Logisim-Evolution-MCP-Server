import type { Geometry } from "./bridge.js";
import type { Point } from "./layout.js";

// Logisim splits wires at junctions. A bare crossing has no shared endpoint.
// Splitters are passive bit mappings, so do not infer a missing driver beyond one.
export function analyzeNets(geometry: Geometry) {
  const parent = new Map<string, string>();
  const ends = new Map<string, number>();
  const key = (p: Point) => p.x + "," + p.y;
  function root(p: string): string {
    let r = p;
    while (parent.has(r)) r = parent.get(r)!;
    while (p !== r) {
      const next = parent.get(p)!;
      parent.set(p, r);
      p = next;
    }
    return r;
  }
  function join(a: string, b: string) {
    a = root(a);
    b = root(b);
    if (a !== b) parent.set(a, b);
  }
  for (const {from, to} of geometry.wires) {
    join(key(from), key(to));
    for (const p of [key(from), key(to)]) ends.set(p, (ends.get(p) ?? 0) + 1);
  }
  const occupied = new Set<string>();
  for (const c of geometry.components) {
    for (const port of c.ports) {
      occupied.add(key(port.location));
      if (c.name === "Tunnel" && c.label) join(key(port.location), "tunnel:" + c.label);
    }
  }
  type Net = { drivers: string[]; sinks: string[]; passive: string[]; tunnels: string[]; dangling: string[] };
  const groups = new Map<string, Net>();
  function net(p: string) {
    const id = root(p);
    if (!groups.has(id)) groups.set(id, { drivers: [], sinks: [], passive: [], tunnels: [], dangling: [] });
    return groups.get(id)!;
  }
  for (const c of geometry.components) {
    for (const p of c.ports) {
      const n = net(key(p.location));
      const id = c.id + ":" + p.index;
      if (c.name === "Tunnel") n.tunnels.push(c.label);
      else if (p.role === "bidirectional" || c.name === "Splitter") n.passive.push(id);
      else if (p.role === "driver") n.drivers.push(id);
      else n.sinks.push(id);
    }
  }
  for (const [p, count] of ends) if (count === 1 && !occupied.has(p)) net(p).dangling.push(p);
  const nets = [...groups.values()];
  const warnings: { code: string; net: number }[] = [];
  nets.forEach((n, i) => {
    if (n.drivers.length > 1) warnings.push({code:"MULTIPLE_DRIVERS", net:i});
    if (!n.drivers.length && !n.passive.length && n.sinks.length) warnings.push({code:"UNDRIVEN_INPUT", net:i});
    if (n.dangling.length) warnings.push({code:"DANGLING_WIRE", net:i});
  });
  return { nets, warnings };
}
