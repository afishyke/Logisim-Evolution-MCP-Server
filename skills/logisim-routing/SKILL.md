---
name: logisim-routing
description: Place and route Logisim-evolution graphs with the Logisim MCP. Use for fixed pin positions, reserved space, labels, wire crossings, fanout, feedback, and failed automatic layouts.
---

# Route a Logisim circuit

Use `logisim_preview_layout` to check a constrained design in memory. For built-in parts the graph alone is sufficient. Include the project path for subcircuits. For a simple unconstrained build, `logisim_layout_graph` does the same planning during the write.

## Build the graph

- Resolve ports with `logisim_describe_component` using the intended attributes. Offsets and escape directions rotate with facing. An input Pin drives `port`. A Pin with `type: "output"` receives on `port`.
- Connect equal-width driver and sink ports. Reuse the driver for fanout. If giving the net a name, use it on every branch of that driver.
- Use `anchor` only for locations that must stay fixed. It specifies Logisim's component location, often a port. The position, all ports, and spacing settings must fit the grid (default 10). Allow room for the entire footprint including labels.
- Use `options.keepouts` for blank space such as a future block or annotation. The router adds component and wire clearance around each rectangle. It can shift unlocked parts. Rectangles are planning constraints and are not saved as objects in the circuit.
- Omit `region` unless there is a hard canvas limit. An explicit region must include component margins and space for escape stubs, bends and feedback lanes.

This preview forces a detour between two locked pins.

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

## Diagnose a preview

Check `layout.certificate` for equal connected and acyclic net counts, the expected `keepoutsChecked`, and measured clearances. A null minimum means no pair was available. Compare wire length and bends only across plans that satisfy the requested constraints.

- A blocked escape requires space directly outside a port. Move an unlocked neighbor, change an optional label location, or increase spacing. More search states cannot fix a blocked stub.
- If a shared input traps another route, leave room around the outside of the gate pair. When designing the logic yourself, choose the input ordering on commutative gates to reduce crossings. Preserve explicit pin assignments, input inversion and bit order.
- For feedback, leave space beyond the entire group. Try a larger region or omit it before raising `max_astar_states`. A bounded search failure does not establish that a graph is impossible.

## Save and verify

Inspect the destination with `logisim_inspect_project`. For an empty circuit, pass the same preview request plus `path` and `circuit` to `logisim_layout_graph`. A preview checks geometry only. Confirm the saved project loads and test the logic.

## Existing circuits and hierarchy

1. Call `logisim_analyze_circuit` with `details: "geometry"`. Use native component IDs and zero-based port indexes. Match widths and verify direction. Do not reuse XML item indexes as port indexes.
2. Run `logisim_preview_route` with path, circuit and connections. A connection can be `{"from":{"component":"Pin@110,180","port":0},"to":{"component":"Pin@530,180","port":0}}`. Check the resulting path around fixed parts and existing wires. Add a larger region if the automatic margin is too small.
3. Pass the same arguments to `logisim_route_existing` to append the new wires atomically. Only free directional ports are supported. Include every branch of a new fanout in one call. Existing wire taps and passive endpoints require separate design decisions.
4. Analyze the saved result and check behavior. Render a live snapshot with `logisim_render` to inspect spacing.

Build child circuits first. Use `logisim_describe_subcircuits` with path to measure symbols. Specify `library: "subcircuit"` and the exact circuit name in a full graph. Use unique pin labels as ports and connect each input. Leave instance attributes empty.
