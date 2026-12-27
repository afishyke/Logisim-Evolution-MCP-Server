import type { LayoutGraphInput } from "./layout.js";

export const andGraph: LayoutGraphInput = {
  components: [
    { id: "A", library: "0", name: "Pin", attributes: { label: "A" } },
    { id: "B", library: "0", name: "Pin", attributes: { label: "B" } },
    { id: "gate", library: "1", name: "AND Gate" },
    { id: "Y", library: "0", name: "Pin", attributes: { label: "Y", type: "output", facing: "west" } },
  ],
  connections: [
    { from: { component: "A", port: "port" }, to: { component: "gate", port: "in0" } },
    { from: { component: "B", port: "port" }, to: { component: "gate", port: "in1" } },
    { from: { component: "gate", port: "out" }, to: { component: "Y", port: "port" } },
  ],
};

export const ringGraph: LayoutGraphInput = {
  components: [
    { id: "CLK", library: "0", name: "Clock" },
    { id: "RST", library: "0", name: "Pin" },
    ...["FF0", "FF1", "FF2"].map((id) => ({ id, library: "4", name: "D Flip-Flop" })),
    ...["Q0", "Q1", "Q2"].map((id) => ({ id, library: "0", name: "Pin", attributes: { type: "output" } })),
  ],
  connections: [
    ...["FF0", "FF1", "FF2"].map((component) => ({ net: "clock", from: { component: "CLK", port: "out" }, to: { component, port: "clock" } })),
    { net: "reset_init", from: { component: "RST", port: "port" }, to: { component: "FF0", port: "preset" } },
    { net: "reset_init", from: { component: "RST", port: "port" }, to: { component: "FF1", port: "reset" } },
    { net: "reset_init", from: { component: "RST", port: "port" }, to: { component: "FF2", port: "reset" } },
    ...[0, 1, 2].flatMap((index) => {
      const next = (index + 1) % 3;
      return [
        { net: `q${index}`, from: { component: `FF${index}`, port: "q" }, to: { component: `FF${next}`, port: "d" } },
        { net: `q${index}`, from: { component: `FF${index}`, port: "q" }, to: { component: `Q${index}`, port: "port" } },
      ];
    }),
  ],
};
