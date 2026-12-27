import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [new URL("../dist/index.js", import.meta.url).pathname],
  env: { ...process.env },
});
const client = new Client({ name: "logisim-mcp-smoke", version: "0.5.0" });

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const requiredTools = ["logisim_apply_batch", "logisim_copy_circuit", "logisim_describe_component", "logisim_layout_graph", "logisim_preview_layout",
    "logisim_describe_subcircuits", "logisim_preview_route", "logisim_route_existing", "logisim_analyze_circuit",
    "logisim_simulation_open", "logisim_simulation_step", "logisim_simulation_memory", "logisim_simulation_load_memory", "logisim_render", "logisim_simulation_close"];
  for (const required of requiredTools) {
    if (!tools.tools.some((tool) => tool.name === required)) throw new Error(`${required} was not registered`);
  }
  const layoutTool = tools.tools.find((tool) => tool.name === "logisim_layout_graph");
  if (!JSON.stringify(layoutTool?.inputSchema).includes("wire_spacing")) throw new Error("logisim_layout_graph does not expose wire_spacing");
  const preview = tools.tools.find((tool) => tool.name === "logisim_preview_layout");
  assert.equal(preview.annotations.readOnlyHint, true);
  const graph = {
    components: [
      { id: "A", library: "0", name: "Pin", anchor: { x: 100, y: 120 } },
      { id: "Y", library: "0", name: "Pin", anchor: { x: 420, y: 120 }, attributes: { type: "output" } },
    ],
    connections: [{ from: { component: "A", port: "port" }, to: { component: "Y", port: "port" } }],
    options: { keepouts: [{ left: 200, top: 80, right: 320, bottom: 160 }], wire_clearance: 20 },
  };
  const result = await client.callTool({ name: preview.name, arguments: graph });
  assert.ok(!result.isError, JSON.stringify(result.content));
  const { layout } = result.structuredContent;
  assert.equal(layout.certificate.keepoutsChecked, 1);
  assert.equal(layout.certificate.wireClearance, 20);
  assert.equal(layout.objective.length, 440);
  assert.deepEqual(layout.components.map((c) => c.anchor), graph.components.map((c) => c.anchor));
  const status = await client.callTool({ name: "logisim_get_status", arguments: {} });
  const pinDescription = await client.callTool({ name: "logisim_describe_component", arguments: { library: "0", name: "Pin", attributes: { output: "true", width: "2" } } });
  assert.ok(!status.isError && status.structuredContent.version, "Logisim version check failed");
  assert.ok(!pinDescription.isError, "Pin description failed");
  console.log(JSON.stringify({ preview: layout.certificate, toolCount: tools.tools.length, toolNames: tools.tools.map((tool) => tool.name), status, pinDescription }, null, 2));
} finally {
  await client.close();
}
