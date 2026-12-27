import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test, { type TestContext } from "node:test";
import { nativeAvailable } from "./bridge.js";
import { datapathCatalog } from "./datapath.js";
import { analyzeNets } from "./electrical.js";
import { layoutInternals } from "./layout.js";
import { LogisimService } from "./logisim.js";

const file = "demo.circ";
const native = {skip:!nativeAvailable};
async function setup(t: TestContext) {
  const workspaceRoot = await mkdtemp(join(tmpdir(),"logisim-check-"));
  t.after(() => rm(workspaceRoot,{recursive:true,force:true}));
  const s = new LogisimService({workspaceRoot});
  await s.initialize();
  await s.createProject(file);
  return {s, xml:() => readFile(join(workspaceRoot,file),"utf8")};
}
const pin = (id:string, output=false,width="1") => ({
  id, library:"0", name:"Pin", attributes:{label:id, width, ...(output ? {type:"output",facing:"west"} : {})},
});
const link = (a:string,b:string,from="port",to="port") => ({from:{component:a,port:from},to:{component:b,port:to}});

test("width conflicts at a default register cannot replace the original",native,async t => {
  const {s,xml} = await setup(t);
  const before = await xml();
  await assert.rejects(s.applyBatch(file,"main",[
    {...pin("A"),x:100,y:100}, {name:"Register",library:"4",x:300,y:100},
  ],[{fromX:100,fromY:100,toX:270,toY:100}]),/Electrical width mismatch/);
  assert.equal(await xml(),before);
});

test("real Logisim ports match datapath geometry and nontrivial splitter mapping",native,async t => {
  const {s} = await setup(t);
  const specs: {name:string;library:string;attributes?:Record<string,string>}[] = [
    ...datapathCatalog.map(({name,library}) => ({name,library})),
    {name:"Splitter",library:"0",attributes:{fanout:"2",incoming:"4",appear:"legacy",bit0:"0",bit1:"0",bit2:"1",bit3:"1"}},
    {name:"Splitter",library:"0",attributes:{fanout:"7",incoming:"13",appear:"legacy",spacing:"2",
      ...Object.fromEntries([0,0,0,1,1,2,3,4,5,6,6,6,6].map((v,i)=>["bit"+i,String(v)]))}},
    {name:"Multiplexer",library:"2",attributes:{select:"2",width:"2",enable:"true"}},
    {name:"Decoder",library:"2",attributes:{select:"3",enable:"false"}},
    {name:"BitSelector",library:"2",attributes:{width:"16",group:"4"}},
    {name:"ROM",library:"4",attributes:{appearance:"classic",addrWidth:"4",dataWidth:"2",contents:"addr/data: 4 2\n1 2 3\n"}},
  ];
  for (const spec of specs) {
    const expected = layoutInternals.resolveComponent({...spec,id:"X"}).geometry;
    const attributes = spec.name === "Splitter" ? spec.attributes : expected.attributes;
    await s.applyBatch(file,"main",[{...spec,attributes,x:400,y:300}],[],true);
    const part = (await s.inspectElectrical(file)).geometry.components[0]!;
    const actual = part.ports.map(p => [p.location.x-400,p.location.y-300,p.width]).sort();
    assert.deepEqual(actual,expected.ports.map(p => [p.offset.x,p.offset.y,p.width]).sort(),spec.name);
  }
  const {session} = await s.openSimulation(file);
  assert.deepEqual((await s.readMemory(session,"ROM","",0,4)).words,["01","10","11","00"]);
  assert.equal((await s.loadMemory(session,"ROM",["11","01"])).loaded,2);
  assert.deepEqual((await s.readMemory(session,"ROM","",0,2)).words,["11","01"]);
  await s.closeSimulation(session);
  const again = await s.openSimulation(file);
  assert.deepEqual((await s.readMemory(again.session,"ROM","",0,2)).words,["01","10"]);
  await s.closeSimulation(again.session);
});

test("route around existing components and wires, guard occupied ports",native,async t => {
  const {s,xml} = await setup(t);
  await s.applyBatch(file,"main",[
    {...pin("A"),x:110,y:180}, {...pin("Y",true),x:530,y:180},
    {library:"1",name:"AND Gate",x:330,y:180},
  ],[{fromX:390,fromY:100,toX:390,toY:260}]);
  const before = await xml();
  const edges = [{from:{component:"Pin@110,180",port:0},to:{component:"Pin@530,180",port:0}}];
  const plan = await s.routeExisting(file,"main",edges);
  assert.equal(await xml(),before);
  assert.ok(plan.layout.objective.length >= 600);
  const built = await s.routeExisting(file,"main",edges,undefined,true);
  assert.deepEqual(built.layout.wires,plan.layout.wires);
  const after = await xml();
  await assert.rejects(s.routeExisting(file,"main",edges,undefined,true),/already connected/);
  assert.equal(await xml(),after);
  const {geometry} = await s.inspectElectrical(file);
  const {warnings} = analyzeNets(geometry);
  assert.equal(warnings.filter(w => w.code==="DANGLING_WIRE").length,1);
  assert.equal(warnings.filter(w => w.code==="UNDRIVEN_INPUT").length,2);
  const {session} = await s.openSimulation(file);
  assert.equal((await s.trace(session,{steps:[{inputs:{A:"1"},expect:{Y:"1"}}]})).passed,true);
  await s.closeSimulation(session);
});

test("hierarchy uses measured symbol pins and exposes live state, assertions and PNG",native,async t => {
  const {s} = await setup(t);
  await s.addCircuit(file,"LatchBank");
  await s.layoutGraph(file,"LatchBank",{
    components:[pin("D",false,"2"),pin("CK"),{id:"R",library:"4",name:"Register",attributes:{width:"2"}},pin("Q",true,"2")],
    connections:[link("D","R","port","d"),link("CK","R","port","clock"),link("R","Q","q")],
  });
  const request = {
    components:[pin("X",false,"2"),pin("CLK"),{id:"U",library:"subcircuit",name:"LatchBank"},pin("Y",true,"2")],
    connections:[link("X","U","port","D"),link("CLK","U","port","CK"),link("U","Y","Q")],
  };
  const plan = await s.previewLayout(request,file);
  assert.deepEqual((await s.layoutGraph(file,"main",request)).layout.wires,plan.wires);
  const {session} = await s.openSimulation(file);
  const watch = ["Y","LatchBank/Q"];
  const first = await s.trace(session,{clock:"CLK",watch,steps:[{inputs:{X:"10"},cycles:1,expect:{Y:"10"}}]});
  assert.equal(first.passed,true,JSON.stringify(first));
  const next = await s.trace(session,{clock:"CLK",watch,until:{Y:"01"},steps:[
    {inputs:{X:"01"},expect:{"LatchBank/Q":"10"}},{cycles:5,expect:{Y:"01"}},
  ]});
  assert.equal(next.cycle,2);
  assert.equal(next.passed,true);
  const failed = await s.trace(session,{steps:[{expect:{Y:"11"}}]});
  assert.equal(failed.passed,false);
  assert.equal(failed.failures.length,1);
  const image = await s.render(session,"LatchBank");
  assert.equal(image.cycle,2);
  assert.equal(Buffer.from(image.png,"base64").subarray(1,4).toString(),"PNG");
  assert.ok((await s.closeSimulation(session)).closed);
  await assert.rejects(s.trace(session,{steps:[{}]}),/expired/);
});

test("clocked two-bit RAM writes survive steps and remain private",native,async t => {
  const {s} = await setup(t);
  await s.layoutGraph(file,"main",{
    components:[
      pin("ADDR",false,"2"),pin("WE"),pin("OE"),pin("CLK"),pin("DATA",false,"2"),pin("Q",true,"2"),
      {id:"M",name:"RAM",library:"4",attributes:{addrWidth:"2",dataWidth:"2",asyncread:"true"}},
    ],
    connections:[link("ADDR","M","port","address"),link("WE","M","port","store"),
      link("OE","M","port","load"),link("CLK","M","port","clock"),
      link("DATA","M","port","in"),link("M","Q","out")],
  });
  const {session} = await s.openSimulation(file);
  const write = await s.trace(session,{clock:"CLK",watch:["Q"],steps:[
    {inputs:{ADDR:"10",DATA:"11",WE:"1",OE:"0"}, cycles:1},
    {inputs:{WE:"0",OE:"1"},expect:{Q:"11"}},
  ]});
  assert.equal(write.passed,true,JSON.stringify(write));
  assert.equal((await s.readMemory(session,"RAM","",2,1)).words[0],"11");
  const other = await s.openSimulation(file);
  assert.equal((await s.readMemory(other.session,"RAM","",2,1)).words[0],"00");
  await s.closeSimulation(session);
  await s.closeSimulation(other.session);
});

test("two-bit mux exhaustively selects all 32 combinations",native,async t => {
  const {s} = await setup(t);
  await s.layoutGraph(file,"main",{
    components:[pin("A",false,"2"),pin("B",false,"2"),pin("S"),pin("Y",true,"2"),
      {id:"M",name:"Multiplexer",library:"2",attributes:{width:"2"}}],
    connections:[link("A","M","port","in0"),link("B","M","port","in1"),link("S","M","port","select"),link("M","Y","out")],
  });
  const {session} = await s.openSimulation(file);
  const steps = Array.from({length:32},(_,n) => {
    const [S,A,B] = [n >> 4, (n >> 2)&3,n&3].map((v,i) => v.toString(2).padStart(i?2:1,"0")) as [string,string,string];
    return {inputs:{S,A,B},expect:{Y:S==="0"?A:B}};
  });
  const result = await s.trace(session,{steps});
  assert.equal(result.passed,true,JSON.stringify(result.failures.slice(0,3)));
  await s.closeSimulation(session);
});
