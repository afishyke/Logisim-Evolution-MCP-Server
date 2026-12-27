import com.cburch.logisim.circuit.*;
import com.cburch.logisim.comp.*;
import com.cburch.logisim.data.*;
import com.cburch.logisim.file.*;
import com.cburch.logisim.instance.*;
import com.cburch.logisim.proj.Project;
import com.cburch.logisim.std.memory.*;
import com.cburch.logisim.std.wiring.Pin;
import com.formdev.flatlaf.json.Json;
import java.awt.Color;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.*;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.imageio.ImageIO;

/** Local, headless Logisim 4 worker. Only the Node service supplies snapshot paths. */
@SuppressWarnings("unchecked")
class LogisimBridge {
    static final Map<String,Session> sessions = new HashMap<>();
    static IllegalArgumentException invalid(String message) { return new IllegalArgumentException(message); }

    // The FlatLaf reader bundled with Logisim returns scalar values as strings.
    static String str(Map<String,Object> q,String key) { return (String)q.getOrDefault(key,""); }
    static int number(Map<String,Object> q,String key,int defaultValue) {
        return q.containsKey(key) ? Integer.parseInt(str(q,key)) : defaultValue;
    }
    static Map<String,String> values(Map<String,Object> q,String key) {
        return (Map<String,String>)q.getOrDefault(key,Map.of());
    }
    static Object point(Location p) { return Map.of("x",p.getX(),"y",p.getY()); }
    static Object box(Bounds b) {
        return Map.of("left",b.getX(),"top",b.getY(),"right",b.getX()+b.getWidth(),"bottom",b.getY()+b.getHeight());
    }
    static String label(Component c) {
        return Objects.toString(c.getAttributeSet().getValue(StdAttr.LABEL),"");
    }
    static String name(Component c) { return c.getFactory().getName(); }
    static String address(Component c) { return name(c)+"@"+c.getLocation().getX()+","+c.getLocation().getY(); }
    static Circuit circuit(LogisimFile file,String name) {
        Circuit c=name.isEmpty()?file.getMainCircuit():file.getCircuit(name);
        if(c==null)throw invalid("Unknown circuit "+name);
        return c;
    }
    static List<Object> errors(LogisimFile f) {
        var result=new ArrayList<Object>();
        for(var c:f.getCircuits()){
            var mismatches=c.getWidthIncompatibilityData();
            if(mismatches==null)continue;
            for(var issue:mismatches){
                var ports=new ArrayList<Object>();
                for(int i=0;i<issue.size();i++){
                    var p=issue.getPoint(i);
                    var names=new TreeSet<String>();
                    for(var part:c.getNonWires(p))names.add(address(part));
                    ports.add(Map.of("location",point(p),"width",issue.getBitWidth(i).getWidth(),"components",names));
                }
                result.add(Map.of("code","WIDTH_MISMATCH","circuit",c.getName(),"ports",ports));
            }
        }
        return result;
    }
    static Object component(Component c,java.awt.Graphics graphics) {
        var ends=new ArrayList<Object>();
        var inst=Instance.getInstanceFor(c);
        for(int i=0;i<c.getEnds().size();i++){
            var e=c.getEnd(i);
            String tip=inst!=null && i<inst.getPorts().size()?inst.getPorts().get(i).getToolTip():"";
            String role=e.isInput()?(e.isOutput()?"bidirectional":"sink"):"driver";
            ends.add(Map.of("index",i,"location",point(e.getLocation()),"role",role,
                "width",e.getWidth().getWidth(),"description",Objects.toString(tip,"")));
        }
        return Map.of("id",address(c),"name",name(c),"label",label(c),"location",point(c.getLocation()),
            "bounds",box(c.getBounds()),"visible",box(c.getBounds(graphics)),"ports",ends);
    }
    static Object inspect(Circuit c) {
        var graphics=new BufferedImage(1,1,BufferedImage.TYPE_INT_RGB).createGraphics();
        try {
            var parts=c.getNonWires().stream().sorted(Comparator.comparing(LogisimBridge::address))
                .map(part->component(part,graphics)).toList();
            var wires=c.getWires().stream().map(w->Map.of("from",point(w.getEnd0()),"to",point(w.getEnd1()))).toList();
            return Map.of("circuit",c.getName(),"components",parts,"wires",wires);
        } finally { graphics.dispose(); }
    }
    static Object symbol(Circuit c) {
        var factory=c.getSubcircuitFactory();
        var part=factory.createComponent(Location.create(0,0,true),factory.createAttributeSet());
        var ports=new ArrayList<Object>();
        var offsets=c.getAppearance().getPortOffsets(Direction.EAST);
        for(var e:part.getEnds()){
            var pin=offsets.get(e.getLocation());
            ports.add(Map.of("id",Objects.toString(pin.getAttributeValue(StdAttr.LABEL),""),
                "offset",point(e.getLocation()),"role",e.isInput()?"sink":"driver","width",e.getWidth().getWidth()));
        }
        return Map.of("name",c.getName(),"bounds",box(part.getBounds()),"ports",ports);
    }

    static class Session implements AutoCloseable {
        final Project project;
        final CircuitState root;
        final Propagator prop;
        long cycles;
        Session(LogisimFile file,Circuit circuit) {
            project=new Project(file);
            root=CircuitState.createRootState(project,circuit);
            prop=root.getPropagator();
            try { settle(); } catch(RuntimeException ex){close();throw ex;}
        }
        public void close(){project.getSimulator().shutDown();}
        void settle(){
            prop.propagate();
            if(prop.isOscillating())throw invalid("Circuit oscillates. Check combinational feedback.");
        }
        Component find(CircuitState s,String key,Class<?> type) {
            Component match=null;
            int best=0; boolean ambiguous=false;
            for(var c:s.getCircuit().getNonWires()){
                if(!type.isInstance(c.getFactory()))continue;
                int score=address(c).equals(key)?3:key.equals(label(c))?2:key.equals(name(c))?1:0;
                if(score==0 || score<best)continue;
                ambiguous=score==best;
                best=score; match=c;
            }
            if(match==null||key.isEmpty())throw invalid("Unknown component '"+key+"' in "+s.getCircuit().getName());
            if(ambiguous)throw invalid("Ambiguous "+key+". Use a component ID such as "+address(match));
            return match;
        }
        CircuitState scope(String path) {
            var s=root;
            if(!path.isEmpty())for(String key:path.split("/",-1)){
                var sub=find(s,key,SubcircuitFactory.class);
                s=((SubcircuitFactory)sub.getFactory()).getSubstate(s,sub);
            }
            return s;
        }
        Component input(String key) {
            var c=find(root,key,Pin.class);
            if(!c.getEnd(0).isOutput())throw invalid("Not a root input pin: "+key);
            return c;
        }
        void drive(Component c,String bits){
            if(bits.length()!=c.getEnd(0).getWidth().getWidth()||!bits.matches("[01]+"))
                throw invalid("Expected "+c.getEnd(0).getWidth()+" binary digits for "+label(c));
            ((Pin)c.getFactory()).driveInputPin(root.getInstanceState(c),
                Value.createKnown(c.getEnd(0).getWidth(),new BigInteger(bits,2).longValue()));
            root.markComponentAsDirty(c);
        }
        // Wiring never changes within a snapshot. Resolve each watched signal
        // once per trace so sampling does not scan the circuit on every tick.
        record Signal(CircuitState state, Location location) {}
        final Map<String,Signal> signals=new HashMap<>();
        String read(String key) {
            var p=signals.computeIfAbsent(key,this::resolve);
            return p.state().getValue(p.location()).toBinaryString().replace(" ","");
        }
        Signal resolve(String key) {
            int slash=key.lastIndexOf('/');
            var s=scope(slash<0?"":key.substring(0,slash));
            String leaf=key.substring(slash+1);
            // A pin and its same-named local tunnel often coexist.
            for(var part:s.getCircuit().getNonWires()){
                if(part.getFactory() instanceof Pin && label(part).equals(leaf) && !leaf.isEmpty())
                    return new Signal(s,find(s,leaf,Pin.class).getLocation());
            }
            int colon=leaf.lastIndexOf(':');
            String id=colon<0?leaf:leaf.substring(0,colon);
            var c=find(s,id,ComponentFactory.class);
            int port=colon<0?0:Integer.parseInt(leaf.substring(colon+1));
            if(port<0||port>=c.getEnds().size())throw invalid("Invalid port "+key);
            return new Signal(s,c.getEnd(port).getLocation());
        }
        Object trace(Map<String,Object> q) {
            signals.clear();
            var watch=(List<String>)q.getOrDefault("watch",List.of());
            var steps=(List<Map<String,Object>>)q.getOrDefault("steps",List.of());
            if(watch.isEmpty()) {
                watch=root.getCircuit().getNonWires().stream().filter(c->c.getFactory() instanceof Pin)
                    .map(c->label(c).isEmpty()?address(c):label(c)).sorted().limit(64).toList();
            }
            var stop=values(q,"until");
            var ck=str(q,"clock").isEmpty()?null:input(str(q,"clock"));
            if(ck!=null && ck.getEnd(0).getWidth().getWidth()!=1)throw invalid("Clock must be a one-bit input");
            var history=new ArrayList<Object>();
            var failures=new ArrayList<Object>();
            boolean hit=false;
            for(var step:steps){
                var drives=values(step,"inputs");
                for(var d:drives.entrySet()){
                    var pin=input(d.getKey());
                    if(ck==pin)throw invalid("Drive the clock with cycles only");
                    drive(pin,d.getValue());
                }
                settle();
                int count=number(step,"cycles",0);
                for(int i=0;i<Math.max(1,count);i++){
                    if(count>0){
                        if(ck==null){
                            prop.toggleClocks();settle();prop.toggleClocks();settle();
                        } else {
                            drive(ck,"0");settle();drive(ck,"1");settle();drive(ck,"0");settle();
                        }
                        cycles++;
                    }
                    var frame=new LinkedHashMap<String,String>();
                    for(String key:watch)frame.put(key,read(key));
                    history.add(Map.of("cycle",cycles,"signals",frame));
                    hit=!stop.isEmpty() && stop.entrySet().stream().allMatch(d->read(d.getKey()).equals(d.getValue()));
                    if(hit)break;
                }
                for(var d:values(step,"expect").entrySet()){
                    var actual=read(d.getKey());
                    if(!actual.equals(d.getValue()))failures.add(Map.of("cycle",cycles,"signal",d.getKey(),"expected",d.getValue(),"actual",actual));
                }
                if(hit)break;
            }
            return Map.of("cycle",cycles,"trace",history,"breakpointHit",hit,"failures",failures,"passed",failures.isEmpty()&&(stop.isEmpty()||hit));
        }
        Object memory(Map<String,Object> q) {
            var s=scope(str(q,"scope"));
            var c=find(s,str(q,"component"),ComponentFactory.class);
            MemContents data;
            if(c.getFactory() instanceof Rom)data=Rom.getMemContents(Instance.getInstanceFor(c));
            else if(c.getFactory() instanceof Ram r)data=r.getContents(s.getInstanceState(c));
            else throw invalid("Select RAM or ROM");
            int start=number(q,"offset",0);
            if(start<0||start>data.getLastOffset())throw invalid("Address out of range");
            if(str(q,"op").equals("loadMemory")){
                var words=(List<String>)q.get("words");
                if((long)start+words.size()-1>data.getLastOffset())throw invalid("Image exceeds memory capacity");
                for(String word:words)if(word.length()!=data.getWidth() || !word.matches("[01]+"))
                    throw invalid("Each word must have "+data.getWidth()+" binary digits");
                int next=start;
                for(String word:words)data.set(next++,new BigInteger(word,2).longValue());
                s.markComponentAsDirty(c);
                settle();
                return Map.of("loaded",words.size(),"width",data.getWidth(),"offset",start,"cycle",cycles);
            }
            var words=new ArrayList<String>();
            for(long i=start;i<=data.getLastOffset()&&words.size()<number(q,"count",16);i++)
                words.add(Value.createKnown(data.getWidth(),data.get(i)).toBinaryString().replace(" ",""));
            return Map.of("offset",start,"width",data.getWidth(),"words",words);
        }
        Object render(Map<String,Object> q) throws Exception {
            var s=scope(str(q,"scope"));
            var c=s.getCircuit();
            var frame=new BufferedImage(1,1,BufferedImage.TYPE_INT_RGB).createGraphics();
            Bounds b;
            try{b=c.getBounds(frame);}finally{frame.dispose();}
            double scale=Math.min(2,Math.min(number(q,"width",1400)/(b.getWidth()+48.0),2000/(b.getHeight()+48.0)));
            int width=(int)Math.ceil((b.getWidth()+48.0)*scale),height=(int)Math.ceil((b.getHeight()+48.0)*scale);
            var image=new BufferedImage(width,height,BufferedImage.TYPE_INT_RGB);
            var g=image.createGraphics();
            try {
                g.setColor(Color.WHITE);g.fillRect(0,0,width,height);g.setColor(Color.BLACK);
                g.scale(scale,scale);g.translate(24-b.getX(),24-b.getY());
                g.setRenderingHint(RenderingHints.KEY_ANTIALIASING,RenderingHints.VALUE_ANTIALIAS_ON);
                var context=new ComponentDrawContext(new javax.swing.JPanel(),c,s,g,g);
                context.setShowColor(true);context.setShowState(true);c.draw(context,null);
            } finally {g.dispose();}
            var bytes=new ByteArrayOutputStream();
            ImageIO.write(image,"png",bytes);
            return Map.of("circuit",c.getName(),"cycle",cycles,"width",width,"height",height,
                "png",Base64.getEncoder().encodeToString(bytes.toByteArray()));
        }
    }

    static Object handle(Map<String,Object> q)throws Exception{
        String op=str(q,"op"),id=str(q,"session");
        if(op.equals("close")){
            var session=sessions.remove(id);
            if(session!=null)session.close();
            return Map.of("closed",session!=null);
        }
        if(Set.of("trace","render","memory","loadMemory").contains(op)){
            var session=sessions.get(id);
            if(session==null)throw invalid("Unknown or expired session. Start a new simulation.");
            try {
                return switch(op){
                    case "trace" -> session.trace(q);
                    case "render" -> session.render(q);
                    default -> session.memory(q);
                };
            }catch(Exception e){
                if(op.equals("trace") || op.equals("loadMemory")){sessions.remove(id);session.close();throw invalid(e.getMessage()+" (simulation closed)");}
                throw e;
            }
        }
        var loader=new Loader(null);
        var file=loader.openLogisimFile(new File(str(q,"snapshot")));
        if(file==null)throw invalid("Unable to load project");
        var issues=errors(file);
        if(op.equals("validate")){
            if(!loader.save(file,new File(str(q,"normalized"))))throw invalid("Normalization failed");
            return Map.of("issues",issues,"circuits",file.getCircuitCount());
        }
        if(op.equals("symbols"))return file.getCircuits().stream().map(LogisimBridge::symbol).toList();
        var c=circuit(file,str(q,"circuit"));
        if(op.equals("inspect"))return Map.of("issues",issues,"geometry",inspect(c));
        if(!op.equals("open"))throw invalid("Unknown operation");
        if(!issues.isEmpty())throw invalid("Width mismatch: "+issues.getFirst());
        if(sessions.size()>=8)throw invalid("Eight active simulations. Close an unused session.");
        sessions.put(id,new Session(file,c));
        return Map.of("session",id,"circuit",c.getName(),"cycle",0);
    }
    static String json(Object value){
        if(value instanceof Map<?,?> m){
            var entries=new StringJoiner(",","{","}");
            m.forEach((k,v)->entries.add(json(k.toString())+":"+json(v)));
            return entries.toString();
        }
        if(value instanceof Collection<?> list){
            var items=new StringJoiner(",","[","]");
            for(Object item:list)items.add(json(item));
            return items.toString();
        }
        if(!(value instanceof String s))return String.valueOf(value);
        var out=new StringBuilder("\"");
        for(int i=0;i<s.length();i++){
            char ch=s.charAt(i);
            if(ch=='"'||ch=='\\')out.append('\\').append(ch);
            else if(ch<32)out.append(String.format("\\u%04x",(int)ch));
            else out.append(ch);
        }
        return out.append('"').toString();
    }
    public static void main(String[] args)throws Exception{
        var input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8));
        var output=System.out;
        System.setOut(System.err);
        for(String line;(line=input.readLine())!=null;){
            try{
                var request=(Map<String,Object>)Json.parse(new StringReader(line));
                output.println(json(Map.of("result",handle(request))));
            }catch(Exception e){output.println(json(Map.of("error",e.toString())));}
        }
        System.exit(0);
    }
}
