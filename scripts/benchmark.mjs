import { performance } from "node:perf_hooks";
import { layoutGraph } from "../dist/layout.js";
import { andGraph, ringGraph } from "../dist/layout-fixtures.js";

const fanout = { components: [{ id: "A", library: "0", name: "Pin" }], connections: [] };
for (let index = 0; index < 16; index++) {
  const id = `Q${index}`;
  fanout.components.push({ id, library: "0", name: "Pin", attributes: { type: "output" } });
  fanout.connections.push({ from: { component: "A", port: "port" }, to: { component: id, port: "port" } });
}

for (const [name, graph] of Object.entries({ andGraph, fanout, ringGraph })) {
  const samples = [];
  let plan;
  for (let run = 0; run < 3; run++) {
    const start = performance.now();
    plan = layoutGraph(graph);
    samples.push(performance.now() - start);
  }
  const median = samples.sort((a, b) => a - b)[1];
  const { length, bends, crossings } = plan.objective;
  console.log(`${name}  median ${median.toFixed(2)} ms  length ${length}  bends ${bends}  crossings ${crossings}`);
}
