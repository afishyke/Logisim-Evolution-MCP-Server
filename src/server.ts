import { analyzeNets } from "./electrical.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type LayoutGraphInput } from "./layout.js";
import { LogisimService } from "./logisim.js";

const projectPath = z.string().min(1).max(4096).describe(".circ path, absolute or relative to LOGISIM_WORKSPACE");
const circuitName = z.string().min(1).max(100).describe("Circuit name exactly as stored in the project");
const coordinate = z.number().int().min(-1_000_000).max(1_000_000);
const timeoutMs = z.number().int().min(1_000).max(120_000).default(30_000);
const stringAttributes = z.record(z.string().min(1).max(200), z.string().max(100_000));
const componentInputSchema = z.object({
  id: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/).optional(),
  library: z.string().max(100).optional(),
  name: z.string().min(1).max(200),
  x: coordinate,
  y: coordinate,
  attributes: stringAttributes.optional(),
});
const wireInputSchema = z.object({
  from_x: coordinate,
  from_y: coordinate,
  to_x: coordinate,
  to_y: coordinate,
});
const layoutEndpoint = z.object({
  component: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/).describe("Component id from the components array"),
  port: z.string().min(1).max(100).describe("Semantic catalog port such as port, in0, out, a, b, sum, cin, or cout"),
}).strict();
const layoutWeights = z.object({
  length: z.number().min(0).max(1_000_000).optional(),
  bends: z.number().min(0).max(1_000_000).optional(),
  crossings: z.number().min(0).max(1_000_000).optional(),
  overlap: z.number().min(0).max(1_000_000).optional(),
  spacing: z.number().min(0).max(1_000_000).optional(),
  alignment: z.number().min(0).max(1_000_000).optional(),
  congestion: z.number().min(0).max(1_000_000).optional(),
}).strict().optional();
const rectangle = z.object({ left: coordinate, top: coordinate, right: coordinate, bottom: coordinate }).strict();
const layoutOptions = z.object({
  keepouts: z.array(rectangle).max(64).optional().describe("Reserve rectangles for empty space. Component and wire clearances also apply around each rectangle."),
  grid: z.number().int().min(5).max(100).optional(),
  component_clearance: z.number().int().min(0).max(500).optional(),
  wire_clearance: z.number().int().min(0).max(200).optional(),
  wire_spacing: z.number().int().min(0).max(200).optional(),
  layer_spacing: z.number().int().min(10).max(1000).optional(),
  row_spacing: z.number().int().min(10).max(1000).optional(),
  minimum_distance: z.number().int().min(0).max(2000).optional(),
  maximum_distance: z.number().int().min(1).max(4000).optional(),
  congestion_region_size: z.number().int().min(10).max(500).optional(),
  congestion_limit: z.number().int().min(1).max(100).optional(),
  max_candidates: z.number().int().min(1).max(12).optional(),
  max_astar_states: z.number().int().min(1000).max(1_000_000).optional(),
  weights: layoutWeights,
}).strict().optional();
const previewSchema = z.object({
  path: projectPath.optional().describe("Required for library=subcircuit, using pin labels as port names"),
  components: z.array(z.object({
    anchor: z.object({ x: coordinate, y: coordinate }).strict().optional().describe("Exact on-grid Logisim loc. Omit to let the router place this component."),
    id: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/),
    library: z.string().min(1).max(100),
    name: z.string().min(1).max(200),
    attributes: stringAttributes.optional(),
  }).strict()).min(2).max(64),
  connections: z.array(z.object({
    from: layoutEndpoint,
    to: layoutEndpoint,
    net: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,99}$/).optional(),
  }).strict()).min(1).max(128),
  region: rectangle.optional(),
  options: layoutOptions,
}).strict();
const layoutGraphSchema = previewSchema.extend({ path: projectPath, circuit: circuitName });
type LayoutGraphToolInput = z.infer<typeof layoutGraphSchema>;
type PreviewInput = z.infer<typeof previewSchema>;

function layoutRequest({ components, connections, region, options }: PreviewInput): LayoutGraphInput {
  return {
    components,
    connections,
    region,
    options: options ? {
      keepouts: options.keepouts,
      grid: options.grid,
      componentClearance: options.component_clearance,
      wireClearance: options.wire_clearance,
      wireSpacing: options.wire_spacing,
      layerSpacing: options.layer_spacing,
      rowSpacing: options.row_spacing,
      minimumDistance: options.minimum_distance,
      maximumDistance: options.maximum_distance,
      congestionRegionSize: options.congestion_region_size,
      congestionLimit: options.congestion_limit,
      maxCandidates: options.max_candidates,
      maxAStarStates: options.max_astar_states,
      weights: options.weights,
    } : undefined,
  };
}

function response(payload: unknown) {
  const structured = payload as Record<string, unknown>;
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }], structuredContent: structured };
}

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text" as const, text: `Logisim operation failed: ${message}` }] };
}

function annotations(readOnly: boolean, destructive = false): ToolAnnotations {
  return { readOnlyHint: readOnly, destructiveHint: destructive, idempotentHint: readOnly, openWorldHint: false };
}

export class LogisimMcpServer {
  private readonly server = new McpServer({ name: "logisim-evolution-mcp-server", version: "0.5.0" });

  constructor(readonly service = new LogisimService()) {
    this.registerTools();
  }

  private tool<T>(
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema: z.ZodType<T>;
      annotations?: ToolAnnotations;
    },
    handler: (input: T) => Promise<unknown>,
  ): void {
    this.server.registerTool(name, config, async (input) => {
      try {
        return response(await handler(input));
      } catch (error) {
        return failure(error);
      }
    });
  }

  private registerTools(): void {
    const session = z.string().uuid();
    const signal = z.string().min(1).max(256);
    const scope = z.string().max(512).optional();
    const values = z.record(signal, z.string().regex(/^[01]{1,64}$/));
    const analysis = z.object({
      path: projectPath, circuit: circuitName.optional(), details: z.enum(["summary","nets","geometry","all"]).optional(),
    }).strict();
    this.tool<z.infer<typeof analysis>>("logisim_analyze_circuit", {
      description: "Check project-wide width errors and selected-circuit connectivity. Use details=geometry for native component IDs, bounds, ports, widths and wires, nets for driver/sink lists, all for both. Floating ports and driver counts are advisory.",
      inputSchema: analysis, annotations: annotations(true),
    }, async ({path, circuit, details}) => {
      const {geometry, issues} = await this.service.inspectElectrical(path, circuit);
      const {nets, warnings} = analyzeNets(geometry);
      return {circuit:geometry.circuit, issues, componentCount:geometry.components.length, wireCount:geometry.wires.length,
        netCount:nets.length, warnings: warnings.map(w => ({...w, connections:nets[w.net]})),
        ...(details === "all" || details === "nets" ? {nets} : {}),
        ...(details === "all" || details === "geometry" ? {geometry} : {})};
    });

    this.tool<{path:string}>("logisim_describe_subcircuits", {
      description: "Measure project symbols, pin labels, widths, and port offsets for library=subcircuit in preview_layout or layout_graph.",
      inputSchema: z.object({path:projectPath}).strict(), annotations: annotations(true),
    }, async ({path}) => ({symbols:await this.service.describeSubcircuits(path)}));

    const port = z.object({component:signal,port:z.number().int().nonnegative()}).strict();
    const route = z.object({path:projectPath, circuit:circuitName, region:rectangle.optional(),
      connections:z.array(z.object({from:port,to:port}).strict()).min(1).max(128),
    }).strict();
    this.tool<z.infer<typeof route>>("logisim_preview_route", {
      description: "Plan new wires around an existing schematic. Use unused directional component IDs and numeric port indexes from logisim_analyze_circuit with details=geometry. Existing parts and wires stay fixed.",
      inputSchema:route, annotations:annotations(true),
    }, async ({path,circuit,connections,region}) => this.service.routeExisting(path,circuit,connections,region));

    this.tool<z.infer<typeof route>>("logisim_route_existing", {
      description: "Route and append wires between unused directional ports in a populated circuit. Recomputes logisim_preview_route under the project lock. Only new wires are added.",
      inputSchema:route, annotations:annotations(false),
    }, async ({path,circuit,connections,region}) => this.service.routeExisting(path,circuit,connections,region,true));

    const open = z.object({path:projectPath, circuit:circuitName.optional()}).strict();
    this.tool<z.infer<typeof open>>("logisim_simulation_open", {
      description: "Start a private Logisim simulation of the saved main or named circuit at cycle zero. Retain the session UUID for stepping, rendering and memory. Close it when finished.",
      inputSchema: open, annotations: annotations(false),
    }, async ({path,circuit}) => this.service.openSimulation(path,circuit));

    const step = z.object({
      session, clock:signal.optional().describe("Optional one-bit root input pin to pulse low-high-low. Otherwise advance native clocks by two ticks per cycle."),
      watch:z.array(signal).max(64).optional().describe("Pin labels or component IDs with optional scope and port, e.g. Engine/PC or Engine/Register@220,920:0. Default is up to 64 root pins."),
      until:values.optional().describe("Stop after the first sample matching all signals. Missing the breakpoint fails the run."),
      steps:z.array(z.object({inputs:values.optional(), cycles:z.number().int().min(0).max(4096).optional(), expect:values.optional()}).strict()).min(1).max(512),
    }).strict();
    this.tool<z.infer<typeof step>>("logisim_simulation_step", {
      description: "Set root input pins using full-width binary strings, sample each cycle, check expect at each step end and return a trace. Zero or omitted cycles settles once. State persists. Inspect passed and failures. Invalid signal requests close the session.",
      inputSchema: step, annotations: annotations(false),
    }, async ({session,...options}) => this.service.trace(session,options));

    const memory = z.object({session, scope, component:signal, offset:z.number().int().min(0).max(2147483647).optional(), count:z.number().int().min(1).max(1024).optional()}).strict();
    this.tool<z.infer<typeof memory>>("logisim_simulation_memory", {
      description: "Read binary words from a live RAM or ROM by instance ID, unique label or unique type. Optional scope is a slash-separated subcircuit path.",
      inputSchema: memory, annotations: annotations(true),
    }, async ({session,component,scope,offset,count}) => this.service.readMemory(session,component,scope,offset,count));

    const loadMemory = memory.omit({count:true}).extend({words:z.array(z.string().regex(/^[01]{1,64}$/)).min(1).max(4096)});
    this.tool<z.infer<typeof loadMemory>>("logisim_simulation_load_memory", {
      description: "Load binary RAM or ROM words in the private simulation only. The saved project stays unchanged. Use full-width binary words. A ROM definition can be shared by instances in this session.",
      inputSchema: loadMemory, annotations: annotations(false),
    }, async ({session,component,words,scope,offset}) => this.service.loadMemory(session,component,words,scope,offset));

    this.server.registerTool("logisim_render", {
      description: "Render the current simulation state as a Logisim PNG. Optional scope selects a nested instance such as Engine/DataBank.",
      inputSchema: z.object({session,scope,width:z.number().int().min(256).max(2400).optional()}).strict(), annotations: annotations(true),
    }, async ({session,scope,width}) => {
      try {
        const {png,...info} = await this.service.render(session,scope,width);
        return {content:[{type:"image" as const,mimeType:"image/png",data:png}],structuredContent:info};
      } catch (error) { return failure(error); }
    });

    this.tool<{session:string}>("logisim_simulation_close", {
      description: "Release a private simulation and its register, RAM and clock state.",
      inputSchema: z.object({session}).strict(), annotations: annotations(false),
    }, async ({session}) => this.service.closeSimulation(session));

    this.tool<Record<string, never>>(
      "logisim_get_status",
      { title: "Get Logisim Status", description: "Get the installed Logisim-evolution version, configured workspace, write-validation setting, and running Logisim processes.", inputSchema: z.object({}), annotations: annotations(true) },
      async () => await this.service.status(),
    );

    this.tool<{ library?: string; name?: string; attributes?: Record<string, string> }>(
      "logisim_describe_component",
      {
        title: "Describe Logisim Component",
        description: "List the source-verified component catalog, or describe one component's accepted attributes, valid values, defaults, relative bounds, semantic ports, roles, widths, required status, and legacy aliases. Supply attributes to resolve dynamic geometry such as width, input count, appearance, facing, or Pin direction.",
        inputSchema: z.object({ library: z.string().max(100).optional(), name: z.string().min(1).max(200).optional(), attributes: stringAttributes.optional() }),
        annotations: annotations(true),
      },
      async ({ library, name, attributes }) => await this.service.describeComponent(library, name, attributes),
    );

    this.tool<{ directory: string; max_depth: number; limit: number }>(
      "logisim_list_projects",
      { title: "List Logisim Projects", description: "Find .circ projects below a directory in the configured workspace. Search is bounded by depth and result limit.", inputSchema: z.object({ directory: z.string().default("."), max_depth: z.number().int().min(0).max(8).default(3), limit: z.number().int().min(1).max(500).default(100) }), annotations: annotations(true) },
      async ({ directory, max_depth, limit }) => await this.service.listProjects(directory, max_depth, limit),
    );

    this.tool<{ path: string; circuit?: string; offset: number; limit: number }>(
      "logisim_inspect_project",
      { title: "Inspect Logisim Project", description: "Read a .circ project as structured data: libraries, circuits, component indexes, component attributes, and wire indexes. Use returned indexes for update/remove tools.", inputSchema: z.object({ path: projectPath, circuit: circuitName.optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(1000).default(200) }), annotations: annotations(true) },
      async ({ path, circuit, offset, limit }) => await this.service.inspectProject(path, circuit, offset, limit),
    );

    this.tool<{ path: string; circuit: string; overwrite: boolean }>(
      "logisim_create_project",
      { title: "Create Logisim Project", description: "Create a valid Logisim-evolution 4.0.0 .circ project with built-in libraries and one empty circuit.", inputSchema: z.object({ path: projectPath, circuit: circuitName.default("main"), overwrite: z.boolean().default(false) }), annotations: annotations(false, true) },
      async ({ path, circuit, overwrite }) => await this.service.createProject(path, circuit, overwrite),
    );

    this.tool<{ source_path: string; circuit: string; destination_path: string; overwrite: boolean }>(
      "logisim_copy_circuit",
      {
        title: "Copy Logisim Circuit",
        description: "Copy one circuit and its transitive subcircuit dependencies from an existing project into a new project in one operation. Project libraries and settings are preserved, unrelated circuits are removed, and the copied circuit becomes main. The destination is validated before atomic creation or replacement.",
        inputSchema: z.object({ source_path: projectPath, circuit: circuitName, destination_path: projectPath, overwrite: z.boolean().default(false) }),
        annotations: annotations(false, true),
      },
      async ({ source_path, circuit, destination_path, overwrite }) => await this.service.copyCircuit(source_path, circuit, destination_path, overwrite),
    );

    this.tool<{ path: string; circuit: string; set_main: boolean }>(
      "logisim_add_circuit",
      { title: "Add Logisim Circuit", description: "Add an empty subcircuit to a project, optionally making it the main circuit. The original project is backed up first.", inputSchema: z.object({ path: projectPath, circuit: circuitName, set_main: z.boolean().default(false) }), annotations: annotations(false, true) },
      async ({ path, circuit, set_main }) => await this.service.addCircuit(path, circuit, set_main),
    );

    this.tool<{ path: string; circuit: string }>(
      "logisim_set_main_circuit",
      { title: "Set Main Circuit", description: "Set an existing circuit as the project's main circuit.", inputSchema: z.object({ path: projectPath, circuit: circuitName }), annotations: annotations(false, true) },
      async ({ path, circuit }) => await this.service.setMainCircuit(path, circuit),
    );

    this.tool<{ path: string; circuit: string; library?: string; name: string; x: number; y: number; attributes?: Record<string, string> }>(
      "logisim_add_component",
      { title: "Add Logisim Component", description: "Add a component to a circuit using Logisim's library number, component name, location, and XML attributes. Omit library when placing a subcircuit component.", inputSchema: z.object({ path: projectPath, circuit: circuitName, library: z.string().max(100).optional(), name: z.string().min(1).max(200), x: coordinate, y: coordinate, attributes: stringAttributes.optional() }), annotations: annotations(false) },
      async ({ path, circuit, library, name, x, y, attributes }) => await this.service.addComponent(path, circuit, { library, name, x, y, attributes }),
    );

    this.tool<{ path: string; circuit: string; component_index: number; x?: number; y?: number; attributes?: Record<string, string | null> }>(
      "logisim_update_component",
      { title: "Update Logisim Component", description: "Move a component and set or remove component attributes. Use the componentIndex returned by logisim_inspect_project; null removes an attribute.", inputSchema: z.object({ path: projectPath, circuit: circuitName, component_index: z.number().int().min(0), x: coordinate.optional(), y: coordinate.optional(), attributes: z.record(z.string().min(1).max(200), z.string().max(100_000).nullable()).optional() }), annotations: annotations(false, true) },
      async ({ path, circuit, component_index, x, y, attributes }) => await this.service.updateComponent(path, circuit, component_index, { x, y, attributes }),
    );

    this.tool<{ path: string; circuit: string; component_index: number }>(
      "logisim_remove_component",
      { title: "Remove Logisim Component", description: "Remove one component by its current circuit-local component index. Wires are intentionally left unchanged for explicit review.", inputSchema: z.object({ path: projectPath, circuit: circuitName, component_index: z.number().int().min(0) }), annotations: annotations(false, true) },
      async ({ path, circuit, component_index }) => await this.service.removeComponent(path, circuit, component_index),
    );

    this.tool<{ path: string; circuit: string; from_x: number; from_y: number; to_x: number; to_y: number }>(
      "logisim_add_wire",
      { title: "Add Logisim Wire", description: "Add one horizontal or vertical wire segment between two circuit coordinates.", inputSchema: z.object({ path: projectPath, circuit: circuitName, from_x: coordinate, from_y: coordinate, to_x: coordinate, to_y: coordinate }), annotations: annotations(false) },
      async ({ path, circuit, from_x, from_y, to_x, to_y }) => await this.service.addWire(path, circuit, from_x, from_y, to_x, to_y),
    );

    this.tool<{ path: string; circuit: string; wire_index: number }>(
      "logisim_remove_wire",
      { title: "Remove Logisim Wire", description: "Remove one wire segment by its current circuit-local wire index.", inputSchema: z.object({ path: projectPath, circuit: circuitName, wire_index: z.number().int().min(0) }), annotations: annotations(false, true) },
      async ({ path, circuit, wire_index }) => await this.service.removeWire(path, circuit, wire_index),
    );

    this.tool<{
      path: string;
      circuit: string;
      components: Array<{ id?: string; library?: string; name: string; x: number; y: number; attributes?: Record<string, string> }>;
      wires: Array<{ from_x: number; from_y: number; to_x: number; to_y: number }>;
      replace: boolean;
    }>(
      "logisim_apply_batch",
      {
        title: "Apply Logisim Component and Wire Batch",
        description: "Atomically add arrays of components and orthogonal wires to one circuit in a single call and validation pass. Optional component ids are returned with their indexes. Set replace=true only to remove all existing components, wires, and stale custom appearance data before applying the batch; circuit attributes are preserved.",
        inputSchema: z.object({
          path: projectPath,
          circuit: circuitName,
          components: z.array(componentInputSchema).max(2000).default([]),
          wires: z.array(wireInputSchema).max(10000).default([]),
          replace: z.boolean().default(false),
        }),
        annotations: annotations(false, true),
      },
      async ({ path, circuit, components, wires, replace }) => await this.service.applyBatch(
        path,
        circuit,
        components,
        wires.map((wire) => ({ fromX: wire.from_x, fromY: wire.from_y, toX: wire.to_x, toY: wire.to_y })),
        replace,
      ),
    );

    this.tool<PreviewInput>(
      "logisim_preview_layout",
      {
        title: "Preview Logisim Layout",
        description: "Plan placement and orthogonal routing in memory. Optional component anchors lock positions and options.keepouts reserve rectangles. Returns geometry, score and clearance certificate without writing files. Supply path for library=subcircuit. Use the same graph with logisim_layout_graph to save.",
        inputSchema: previewSchema,
        annotations: annotations(true),
      },
      async (graph) => ({ layout: await this.service.previewLayout(layoutRequest(graph),graph.path) }),
    );

    this.tool<LayoutGraphToolInput>(
      "logisim_layout_graph",
      {
        title: "Layout and Build Logisim Graph",
        description: "Atomically populate an empty circuit from semantic components and directed connections. Supports fixed anchors and options.keepouts as in logisim_preview_layout. Every returned plan carries an independently recomputed geometric certificate covering visible component footprints, component and wire clearances, wire spacing, region and grid containment, exact directional port escapes, crossing-free orthogonal routing, and acyclic connected net trees; infeasible graphs fail without writing XML.",
        inputSchema: layoutGraphSchema,
        annotations: annotations(false),
      },
      async ({ path, circuit, ...graph }) => await this.service.layoutGraph(path, circuit, layoutRequest(graph)),
    );

    this.tool<{ path: string; timeout_ms: number }>(
      "logisim_validate_project",
      { title: "Validate Logisim Project", description: "Load and normalize in Logisim. The native engine also checks every circuit for electrical width conflicts.", inputSchema: z.object({ path: projectPath, timeout_ms: timeoutMs }), annotations: annotations(true) },
      async ({ path, timeout_ms }) => await this.service.validateProject(path, timeout_ms),
    );

    this.tool<{ path: string; circuit?: string; timeout_ms: number }>(
      "logisim_truth_table",
      { title: "Generate Truth Table", description: "Run Logisim's headless combinational truth-table analysis for the main circuit or a named circuit. Large input widths can produce exponential output and may time out.", inputSchema: z.object({ path: projectPath, circuit: circuitName.optional(), timeout_ms: timeoutMs }), annotations: annotations(true) },
      async ({ path, circuit, timeout_ms }) => await this.service.truthTable(path, circuit, timeout_ms),
    );

    this.tool<{ path: string; circuit: string; vector_path: string; timeout_ms: number }>(
      "logisim_test_vector",
      { title: "Run Test Vector", description: "Run a Logisim .txt test vector against matching labeled pins and return parsed passed/failed counts plus raw output.", inputSchema: z.object({ path: projectPath, circuit: circuitName, vector_path: z.string().min(1).max(4096), timeout_ms: timeoutMs.default(60_000) }), annotations: annotations(true) },
      async ({ path, circuit, vector_path, timeout_ms }) => await this.service.testVector(path, circuit, vector_path, timeout_ms),
    );

    this.tool<{ path: string; timeout_ms: number }>(
      "logisim_test_bench",
      { title: "Run Test Bench", description: "Run Logisim's built-in test-bench convention (logisim_test_verif with test_bench_done_o and test_bench_ok_o outputs).", inputSchema: z.object({ path: projectPath, timeout_ms: timeoutMs.default(60_000) }), annotations: annotations(true) },
      async ({ path, timeout_ms }) => await this.service.testBench(path, timeout_ms),
    );

    this.tool<{ path?: string; circuit?: string }>(
      "logisim_launch_gui",
      { title: "Launch Logisim GUI", description: "Launch Logisim-evolution detached from the MCP server, optionally opening a project and selecting a top-level circuit. This does not control an already-running window.", inputSchema: z.object({ path: projectPath.optional(), circuit: circuitName.optional() }), annotations: annotations(false) },
      async ({ path, circuit }) => await this.service.launchGui(path, circuit),
    );

    this.tool<{ path: string; output_path: string; overwrite: boolean; timeout_ms: number }>(
      "logisim_convert_project",
      { title: "Convert Logisim Project", description: "Open a project of an older supported Logisim format and save it in the installed Logisim-evolution version's current format.", inputSchema: z.object({ path: projectPath, output_path: projectPath, overwrite: z.boolean().default(false), timeout_ms: timeoutMs.default(60_000) }), annotations: annotations(false, true) },
      async ({ path, output_path, overwrite, timeout_ms }) => await this.service.convertProject(path, output_path, overwrite, timeout_ms),
    );
  }

  async start(): Promise<void> {
    await this.service.initialize();
    await this.server.connect(new StdioServerTransport());
    console.error(`Logisim-evolution MCP server ready; workspace=${this.service.workspaceRoot}`);
  }
}
