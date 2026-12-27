import type { ComponentAttributeDescription as Attribute, ComponentCatalogDescription, ComponentGeometry, Facing, LayoutComponentInput, PortGeometry } from "./layout.js";

// Offsets follow the 4.0.0 east-facing factories. Restrict the catalog to
// configurations with verified endpoints (especially RAM's data bus mode).
const integer = (name: string, value: number, min: number, max: number): Attribute =>
  ({ name, type: "integer string", default: String(value), range: [min, max], affectsGeometry: true });
const flag = (name: string, value: boolean): Attribute =>
  ({ name, type: "boolean string", default: String(value), values: ["true", "false"], affectsGeometry: true });
const data = integer("width", 8, 1, 64);
const width = integer("width", 1, 1, 64);
const select = integer("select", 1, 1, 4);
const memory: Attribute[] = [integer("addrWidth", 8, 2, 16), integer("dataWidth", 8, 1, 32),
  { name: "appearance", type: "enum", default: "classic", values: ["classic"], affectsGeometry: true }];
export const datapathCatalog: ComponentCatalogDescription[] = [
  { library: "0", name: "Bit Extender", summary: "Extend or truncate a bus.", attributes: [
    integer("in_width", 8, 1, 64), integer("out_width", 16, 1, 64),
    { name: "type", type: "enum", default: "sign", values: ["sign","zero","one"] }] },
  { library: "2", name: "Multiplexer", summary: "Select one of 2, 4, 8 or 16 buses.", attributes: [width,select,flag("enable", false)] },
  { library: "2", name: "Decoder", summary: "One-hot decode with optional enable.", attributes: [select,flag("enable", true)] },
  { library: "2", name: "BitSelector", summary: "Read a selectable group of bits.", attributes: [data,integer("group", 1, 1, 32)] },
  { library: "3", name: "Subtractor", summary: "Binary subtraction with borrow.", attributes: [data] },
  { library: "3", name: "Comparator", summary: "Magnitude and equality comparisons.", attributes: [
    data,{ name: "mode", type: "enum", default: "twosComplement", values: ["twosComplement","unsigned"] }] },
  { library: "4", name: "ROM", summary: "Classic single-word program or lookup ROM.", attributes: [
    ...memory,{ name: "contents", type: "Logisim addr/data text" }] },
  { library: "4", name: "RAM", summary: "Classic RAM with separate data ports and rising-edge writes.", attributes: [
    ...memory,flag("asyncread",false)] },
  { library: "5", name: "Hex Digit Display", summary: "Hexadecimal monitor for a nibble.", attributes: [
    flag("decimalPoint",true)] },
];

export function datapathGeometry(component: LayoutComponentInput, a: Record<string,string>): ComponentGeometry {
  const ports: PortGeometry[] = [];
  const input = (id: string,x: number,y: number,bits: number,escape: Facing = "west",required = true) =>
    ports.push({ id, offset: {x,y}, width: bits, role: "sink", escape, required });
  const output = (id: string,x: number,y: number,bits: number,required = true) =>
    ports.push({ id, offset: {x,y}, width: bits, role: "driver", escape: "east", required });
  const shape = (left: number,top: number,right: number,bottom: number) =>
    ({ bounds: { left,top,right,bottom }, ports, attributes: a });
  const bits = Number(a.width ?? 8);
  const sel = Number(a.select ?? 1);
  const count = 2 ** sel;
  switch (component.name) {
    case "Multiplexer": {
      const w = Number(a.width ?? 1);
      const height = sel === 1 ? 20 : count * 5 + 10;
      const left = sel === 1 ? -30 : -40;
      for (let i = 0; i < count; i++) input("in"+i,left,sel === 1 ? i*20-10 : (i-count/2)*10,w);
      input("select",-20,Math.max(20,height-10),sel,"south");
      if (a.enable === "true") input("enable",-10,Math.max(20,height-10),1,"south");
      output("out",0,0,w);
      return shape(left,-height,0,height);
    }
    case "Decoder": {
      const right = sel === 1 ? 10 : 20;
      for (let i = 0; i < count; i++) output("out"+i,right,sel === 1 ? i*20-30 : (i-count)*10,1);
      input("select",0,0,sel,"south");
      if (a.enable !== "false") input("enable",-10,0,1,"south");
      return shape(-20,sel === 1 ? -45 : -count*10-10,right,sel === 1 ? 5 : 10);
    }
    case "BitSelector": {
      const group = Number(a.group ?? 1);
      if (group > bits) throw new Error("BitSelector group exceeds its input width");
      input("data",-30,0,bits);
      input("select",-10,10,Math.max(1,Math.ceil(Math.log2(bits/group))),"south");
      output("out",0,0,group);
      return shape(-30,-15,0,15);
    }
    case "Bit Extender":
      input("in",-40,0,Number(a.in_width ?? 8));
      output("out",0,0,Number(a.out_width ?? 16));
      return shape(-40,-20,0,20);
    case "Subtractor":
      input("a",-40,-10,bits); input("b",-40,10,bits);
      input("bin",-20,-20,1,"north",false);
      output("difference",0,0,bits); ports.push({ id:"bout", role:"driver", width:1, required:false, offset:{x:-20,y:20}, escape:"south" });
      return shape(-40,-20,0,20);
    case "Comparator":
      input("a",-40,-10,bits); input("b",-40,10,bits);
      output("gt",0,-10,1,false); output("eq",0,0,1,false); output("lt",0,10,1,false);
      return shape(-40,-20,0,20);
    case "ROM":
    case "RAM": {
      a.appearance = "classic";
      const n = Number(a.addrWidth ?? 8), w = Number(a.dataWidth ?? 8);
      input("address",0,10,n);
      if (component.name === "ROM") {
        if (a.contents !== undefined && !a.contents.startsWith(`addr/data: ${n} ${w}\n`)) throw new Error("ROM contents must start with the matching addr/data header");
        output("data",240,60,w);
        return shape(0,0,240,140);
      }
      input("store",0,50,1); input("load",0,60,1); input("clock",0,70,1); input("in",0,90,w);
      output("out",240,90,w);
      return shape(0,0,240,154);
    }
    case "Hex Digit Display":
      input("data",0,0,4,"south");
      if (a.decimalPoint !== "false") input("point",20,0,1,"south",false);
      return shape(-15,-60,25,0);
    default: throw new Error("Unknown datapath component");
  }
}
