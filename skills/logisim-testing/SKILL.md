---
name: logisim-testing
description: Verify saved Logisim-evolution .circ circuits with the Logisim MCP. Use for truth tables, labeled test vectors, bus and carry checks, sequential test benches, and simulation failures.
---

# Verify a saved Logisim circuit

Inspect the target circuit and read Pin labels, widths and directions. Use `logisim_validate_project` to check loading. A successful load or layout certificate alone says nothing about the Boolean function.

For a small combinational design, compare `logisim_truth_table` against an independent specification. For explicit assertions, save a vector text file inside the configured workspace and call `logisim_test_vector` with `path`, `circuit` and `vector_path`. Use exact Pin labels and include bus widths in brackets.

For example, these cases check two-bit addition with a carry input and output.

```text
A[2] B[2] Cin Sum[2] Cout
00 00 0 00 0
01 10 1 00 1
11 11 1 11 1
```

For an exhaustive two-bit adder test, generate all 32 combinations. Compute the expected sum modulo four and the carry from the high bit. For wider inputs, include zero, maximum, carry transitions, alternating bits and independent bit toggles. Report the scope of coverage.

Check `success`, require `failed` to be zero and confirm `passed` equals the number of expected rows. Logisim can exit successfully after a failed vector. Inspect mismatches for label, direction, bus width, splitter mapping and carry errors before editing the circuit.

For sequential designs verify reset, active clock edges and state transitions over time. Use `logisim_test_bench` for projects implementing Logisim's `logisim_test_verif` convention with `test_bench_done_o` and `test_bench_ok_o`. If only structural checks ran, clearly identify the untested behavior.

## Stateful debugging

Check the status field `validationEngine`. Native validation rejects width mismatches across the project. CLI fallback checks inventory. Use `logisim_analyze_circuit` for detailed issues and advisory connectivity warnings. Confirm whether unused inputs or shared buses are intentional. Splitters are passive boundaries for driver analysis.

1. Call `logisim_simulation_open` with path and optional circuit. Reuse its session UUID. The simulation is a private copy of the saved design. Reopen after edits.
2. Use `logisim_simulation_step` with steps containing root pin inputs, cycles and expected values. Values are exact-width binary strings. A zero-cycle step settles once. Each cycle advances two native ticks or pulses the specified root input clock low-high-low.
3. Use `watch` for pin labels or slash-separated instance paths. For ambiguous components use the native ID with a port suffix such as `Engine/Register@220,920:0`. For DUO-2 use `watch: ["Engine/PC","Engine/OUT"]`, `until: {"Engine/HALT":"1"}` and `steps: [{"cycles":32,"expect":{"Engine/PC":"1111","Engine/C":"1"}}]`. Require `passed`, verify the stopping cycle and inspect the first mismatch in `failures`. A missed breakpoint fails the run.
4. Read live RAM or ROM with `logisim_simulation_memory`. Supply component, optional scope, offset and count. To try a different program use `logisim_simulation_load_memory` with binary words, then reset. This changes only the private simulation. A ROM definition can be shared by instances.
5. Use `logisim_render` with session and optional scope for a PNG of the current cycle. Close with `logisim_simulation_close` even after failed assertions. Reopen after invalid steps, worker restart or ten idle minutes.
