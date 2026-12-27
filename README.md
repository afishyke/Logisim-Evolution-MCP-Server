# Logisim-evolution MCP Server

A local Model Context Protocol (MCP) server for working with saved
Logisim-evolution `.circ` projects. It provides structured project inspection,
guarded edits, validation, circuit analysis, test execution, format conversion,
and GUI launch. It also places and routes circuits, checks electrical widths,
and provides a stateful debugger for saved designs.

## Requirements

- Node.js 22 or later
- Java 21 or later with source-file support and the Logisim-evolution 4.0.0
  all-in-one JAR for the native tools
- Logisim-evolution 4.0.0. The native worker and component geometry were
  verified with this version. Other versions have not been verified.
- GNU coreutils `cp` at `/usr/bin/cp` on Linux, used to preserve metadata during
  atomic file replacement

By default, the server uses the Logisim launcher at
`/opt/logisim-evolution/bin/logisim-evolution` and the current user's home
directory as its workspace. Configure different locations with the environment
variables below.

## Install and build

```bash
git clone https://github.com/afishyke/Logisim-Evolution-MCP-Server.git
cd Logisim-Evolution-MCP-Server
npm ci
npm run build
```

The project includes three skills for saved projects, spatial routing, and
simulation tests. Install or refresh the copies in OpenCode and restart the client.

```bash
npm run install:skill
```

This writes each `SKILL.md` under
`${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-~/.config}/opencode}/skills`.
For Codex on Linux, link the same skills from the repository root.

```bash
mkdir -p "$HOME/.agents/skills"
ln -s -t "$HOME/.agents/skills" "$PWD"/skills/logisim-*
```

## MCP configuration

Build the project before configuring the client. Replace the placeholder paths
with locations on the machine running the server. The server communicates over
standard input and output.

### Codex

Run the following from the repository directory, using an existing workspace
folder containing your `.circ` projects. Set `LOGISIM_JAR` as well if the JAR
is installed outside its default location.

```bash
codex mcp add logisim \
  --env "LOGISIM_WORKSPACE=$HOME" \
  -- node "$PWD/dist/index.js"
```

Use `codex mcp get logisim` to inspect the registration. If Logisim is installed
at a different launcher path, add `--env "LOGISIM_EXECUTABLE=/path/to/logisim-evolution"`
before `--`. The configured workspace defaults to your home directory if omitted.

### OpenCode

The following example uses OpenCode's local MCP configuration format.

```json
{
  "mcp": {
    "logisim": {
      "type": "local",
      "command": [
        "node",
        "/absolute/path/to/Logisim-Evolution-MCP-Server/dist/index.js"
      ],
      "enabled": true,
      "environment": {
        "LOGISIM_EXECUTABLE": "/absolute/path/to/logisim-evolution",
        "LOGISIM_WORKSPACE": "/absolute/path/to/logisim-workspace"
      },
      "timeout": 120000
    }
  }
}
```

Restart the MCP client after changing its configuration.

### Environment variables

| Variable | Purpose |
| --- | --- |
| `LOGISIM_JAVA` | Java executable for the persistent headless worker. Defaults to `java`. |
| `LOGISIM_JAR` | Logisim 4.0.0 JAR. Defaults to `/opt/logisim-evolution/lib/app/logisim-evolution-4.0.0-all.jar`. |
| `LOGISIM_EXECUTABLE` | Path to the Logisim-evolution launcher. |
| `LOGISIM_WORKSPACE` | Root directory allowed for project and test-vector file operations. |
| `LOGISIM_VALIDATE_WRITES` | Set to `false` to skip post-edit Logisim validation. It is enabled by default. |
| `OPENCODE_CONFIG_DIR` | Optional OpenCode configuration root for the skill installer. |

## Capabilities

The server exposes these tool groups:

- **Status and inspection:** `logisim_get_status`,
  `logisim_describe_component`, `logisim_list_projects`, and
  `logisim_inspect_project`.
- **Project and circuit management:** `logisim_create_project`,
  `logisim_copy_circuit`, `logisim_add_circuit`, and
  `logisim_set_main_circuit`.
- **Edits:** `logisim_add_component`, `logisim_update_component`,
  `logisim_remove_component`, `logisim_add_wire`, `logisim_remove_wire`, and
  `logisim_apply_batch`.
- **Automatic layout:** `logisim_preview_layout` plans a graph in memory.
  `logisim_layout_graph` places and routes the same graph in an empty circuit.
  Both return the layout and a geometry certificate.
- **Existing circuits:** `logisim_analyze_circuit`,
  `logisim_describe_subcircuits`, `logisim_preview_route`, and
  `logisim_route_existing`.
- **Stateful debugging:** `logisim_simulation_open`, `logisim_simulation_step`,
  `logisim_simulation_memory`, `logisim_simulation_load_memory`,
  `logisim_render`, and `logisim_simulation_close`.
- **Validation and execution:** `logisim_validate_project`,
  `logisim_truth_table`, `logisim_test_vector`, `logisim_test_bench`,
  `logisim_convert_project`, and `logisim_launch_gui`.

Use `logisim_describe_component` before supplying unfamiliar component
attributes or semantic ports. `logisim_apply_batch` is intended for known
coordinates; `logisim_layout_graph` is intended for a new, empty circuit.

### Preview a route around a reserved area

Call `logisim_preview_layout` with the following arguments to route a signal
between fixed Pins. The tool requires no project path and performs no file
operations or Logisim simulation.

```json
{
  "components": [
    {"id":"A","library":"0","name":"Pin","anchor":{"x":150,"y":120},"attributes":{"label":"A"}},
    {"id":"Y","library":"0","name":"Pin","anchor":{"x":420,"y":120},"attributes":{"type":"output","label":"Y"}}
  ],
  "connections": [
    {"from":{"component":"A","port":"port"},"to":{"component":"Y","port":"port"}}
  ],
  "options":{"keepouts":[{"left":200,"top":80,"right":320,"bottom":160}]}
}
```

The optional `anchor` fixes a component's Logisim location on the grid. Unlocked
components can move around fixed footprints and up to 64 keepout rectangles.
The router checks complete wire segments against bodies, labels and reserved
space, including obstacles thinner than one grid step. The default component
clearance is 30 units. Wire clearance and spacing default to 10 units on the
standard 10-unit grid. An explicit `region` bounds placement and routing.

Inspect `layout.wires`, `layout.objective` and `layout.certificate`. The certificate
reports the number of keepouts checked, minimum gaps and connected net counts.
To save, add `path` and `circuit` to the same request and call
`logisim_layout_graph`. Keepouts constrain this request only. Save the input
graph separately if you want to reuse the constraints. Validate the written
circuit and test its logic in Logisim.

### Work on an existing schematic

Use `logisim_analyze_circuit` with `path`, `circuit` and `details: "geometry"`.
The result includes Logisim's loaded component bounds, port positions, widths,
directions and normalized wire segments. Use `details: "nets"` for connectivity
or `"all"` for both. Width errors cover every circuit. Driver counts, floating
inputs and dangling ends are advisory for the selected circuit. Inspect
intentional unused controls and shared buses before changing them. Splitters
are passive boundaries in this connectivity view.

Pass native component IDs and port **indexes** from the geometry result to
`logisim_preview_route`. For example, given two unused, compatible pins,

```json
{
  "path": "demo.circ", "circuit": "main",
  "connections": [
    {"from":{"component":"Pin@110,180","port":0},"to":{"component":"Pin@530,180","port":0}}
  ]
}
```

Use the same arguments with `logisim_route_existing` to recompute under lock
and append the wires. This protects existing components, labels and wires.
It uses a 10-unit grid, permits fanout in the same request, and refuses taps
onto occupied ports, tunnels, splitters and bidirectional endpoints.
Use an explicit `region` to give the router more space for a detour.

For hierarchy, build the child first and call `logisim_describe_subcircuits`.
Use `"library":"subcircuit"` with the child's exact name in a new graph.
Pass `path` even for a preview so the server can measure the symbol.
The default orientation is supported. Use unique pin labels as semantic
ports, and connect every child input.

### Debug a saved design

`logisim_simulation_open` loads a private snapshot of `path` and an optional
`circuit`. Send its session UUID to `logisim_simulation_step`. The following
example uses a separate DUO-2 CPU project, which is not included in this
repository. It stops at halt and verifies the final PC and carry. Adjust the
signal paths and expected values for your circuit.

```json
{
  "session": "<UUID from open>",
  "watch": ["Engine/PC", "Engine/A", "Engine/OUT", "Engine/C"],
  "until": {"Engine/HALT":"1"},
  "steps": [{"cycles":32, "expect":{"Engine/PC":"1111","Engine/C":"1"}}]
}
```

Use exact-width binary strings for `inputs`, `expect` and `until`.
A step with zero cycles settles once. Each cycle runs two native clock ticks
or pulses the specified one-bit root input `clock` low, high, low. A custom
clock duration can require more ticks per instruction. Each step checks its
expectations at the last sample reached. Read `passed`, `breakpointHit`,
`failures` and `trace`. A missed breakpoint fails the run. Each request allows
4,096 frames and 32,768 watched values. Watch a pin by label or a port by its
native ID and index such as `Engine/Register@220,920:0`.

- `logisim_simulation_memory` reads live RAM or ROM by `component`, optional
  `scope`, `offset` and `count`. Use `logisim_simulation_load_memory` with
  `words` to try an image in this session. Multiple instances can share a ROM
  definition. The saved file stays unchanged.
- `logisim_render` returns a PNG at the current cycle with optional `scope`
  such as `Engine/DataBank` and a target pixel `width`.
- `logisim_simulation_close` frees the session. Reopen after editing the file.
  Eight sessions may coexist per worker. The worker shuts down after ten
  idle minutes. A restart or timeout discards all its sessions. An invalid
  trace or memory write closes that session to prevent ambiguous state.

### Supported automatic-layout components

The source-verified layout catalog includes Wiring `Pin`, `Clock`, and legacy
`Splitter`; Gates `AND Gate`, `OR Gate`, `XOR Gate`, `NAND Gate`, `NOR Gate`,
`XNOR Gate`, `NOT Gate`, and `Buffer`; Arithmetic `Adder`; Memory `D Flip-Flop`,
`Register`, and `Counter`; and I/O `LED`. The datapath catalog also includes
`Bit Extender`, `Multiplexer`, `Decoder`, `BitSelector`, `Subtractor`,
`Comparator`, classic `ROM` and `RAM`, and `Hex Digit Display`.
Call `logisim_describe_component` for supported configurations.

The Splitter layout is decode-only: it accepts `appear="legacy"`, fanout 2--8,
incoming width 1--64, spacing 1--9, and an explicit non-`none` mapping for
each incoming bit. It does not support reverse-combine use or nonlegacy
appearances.

## Safety model

- File operations are restricted to `LOGISIM_WORKSPACE`; project paths must end
  in `.circ`.
- Mutations use per-project locks, write to a private temporary directory,
  validate the result by default, create a backup under
  `.logisim-mcp/backups/`, and atomically replace the original only after
  validation succeeds.
- The validation round trip checks that the circuit, component, and wire
  inventory survives Logisim normalization. With the default launcher and
  installed JAR, a persistent JVM also rejects electrical width mismatches
  before replacement. Check `validationEngine` in `logisim_get_status`.
  A missing JAR or a custom launcher without an explicit `LOGISIM_JAR`
  selects CLI inventory checks. Native inspection, simulation and incremental
  routing require the worker.
- Projects using external `jar#` or `file#` libraries, or `filePath`
  resources, are rejected before Logisim runs.
- GUI launches preflight the project and open a validated file descriptor to
  avoid a pathname replacement between validation and launch.

## Development

```bash
npm run build
npm test
npm run smoke
npm run benchmark
```

`npm test` builds the TypeScript source and runs the compiled Node.js tests.
`npm run smoke` starts the built server, checks tool registration, checks a constrained preview,
and queries server status and the Pin component description. It requires a
usable Logisim launcher and workspace configuration. The Logisim 4.0.0
launcher may require display access even for command-line normalization.

After building, `npm run benchmark` reports the median of three in-memory
layouts for an AND gate, a 16-output fanout and a three-flip-flop ring. It
also reports wire length, bends and crossings. Timings exclude file I/O,
MCP transport and Logisim startup.

## Limitations

- Edits apply to saved project files, not unsaved state in an already-open GUI
  window. Reopen a project after an external edit.
- Component names, library numbers, and XML attribute names must match
  Logisim's format. The component catalog covers only verified geometry.
- Full layout needs an empty destination. Incremental routing preserves
  existing placement. Both use a bounded deterministic search and may miss
  a feasible solution.
- Crossing-free routing is not possible for every graph. Non-planar graphs need
  an explicit crossover component or another supported design.
- Removing a component does not remove its connected wires.
- Project locks are not reaped automatically. After a crash, confirm the lock
  owner is no longer running before removing a reported lock file.
- Logisim 4.0.0 test-vector execution can report failures while exiting with
  status 0. The server parses the reported passed and failed counts.
- The server can launch Logisim but cannot control an already-running editor or
  simulator window.

## License

This project is licensed under the [MIT License](LICENSE).
