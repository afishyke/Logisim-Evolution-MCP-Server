import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Point, Rect } from "./layout.js";

const source = fileURLToPath(new URL("../native/LogisimBridge.java", import.meta.url));
const jar = resolve(process.env.LOGISIM_JAR ?? "/opt/logisim-evolution/lib/app/logisim-evolution-4.0.0-all.jar");
export const nativeAvailable = existsSync(jar) && existsSync(source);
export type NativePort = { index: number; location: Point; width: number; role: "sink" | "driver" | "bidirectional"; description: string };
export type NativePart = { id: string; name: string; label: string; location: Point; bounds: Rect; visible: Rect; ports: NativePort[] };
export type Geometry = { circuit: string; components: NativePart[]; wires: { from: Point; to: Point }[] };
export type ElectricalIssue = { code: string; circuit: string; ports: { width: number; location: Point; components: string[] }[] };
export type Inspection = { issues: ElectricalIssue[]; geometry: Geometry };
export type SimulationStep = { cycles?: number; inputs?: Record<string,string>; expect?: Record<string,string> };
export type TraceOptions = { clock?: string; watch?: string[]; until?: Record<string,string>; steps: SimulationStep[] };
export type Trace = { cycle: number; passed: boolean; breakpointHit: boolean; trace: {cycle:number; signals:Record<string,string>}[]; failures: unknown[] };
export type Render = { circuit: string; cycle: number; width: number; height: number; png: string };

// A single serialized stream avoids races in Logisim's process-wide caches.
// Idle pipes do not keep a CLI client alive. EOF terminates the Java worker.
class Bridge {
  private child?: ChildProcessWithoutNullStreams;
  private queued: Promise<unknown> = Promise.resolve();
  private idle?: NodeJS.Timeout;

  request<T>(payload: object, timeout = 30_000): Promise<T> {
    const result = this.queued.then(() => this.exchange<T>(JSON.stringify(payload), timeout));
    this.queued = result.catch(() => undefined);
    return result;
  }

  private start() {
    if (!nativeAvailable) throw new Error("Logisim 4.0.0 JAR unavailable. Set LOGISIM_JAR to its absolute path.");
    const child = spawn(process.env.LOGISIM_JAVA ?? "java", [
      "-Xmx512m", "-Djava.awt.headless=true", "-Duser.language=en", "-Dfile.encoding=UTF-8",
      "-cp", jar, source,
    ], { stdio: "pipe" });
    this.child = child;
    child.unref();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.on("exit", () => { if (this.child === child) this.child = undefined; });
    child.stdin.on("error", () => {}); // Reported by the exit or write callback.
    return child;
  }

  private exchange<T>(message: string, timeout: number): Promise<T> {
    clearTimeout(this.idle);
    const child = this.child ?? this.start();
    const pipes = [child.stdin, child.stdout, child.stderr];
    for (const pipe of pipes) if ("ref" in pipe) (pipe as import("node:net").Socket).ref();
    return new Promise<T>((resolveRequest, reject) => {
      let output = "", stderr = "", done = false;
      const timer = setTimeout(() => fail(new Error("Native Logisim timed out. Active sessions must be reopened.")), timeout);
      const cleanup = () => {
        done = true;
        clearTimeout(timer);
        child.off("error", fail).off("close", closed);
        child.stdout.off("data", data);
        child.stderr.off("data", errors);
        for (const pipe of pipes) if ("unref" in pipe) (pipe as import("node:net").Socket).unref();
        this.idle = setTimeout(() => {
          if (this.child === child) { this.child = undefined; child.stdin.end(); }
        }, 600_000).unref();
      };
      const fail = (error: Error) => {
        if (done) return;
        cleanup();
        this.child = undefined;
        child.kill("SIGKILL");
        reject(error);
      };
      const closed = () => fail(new Error("Logisim worker exited. Check Java 21+ and LOGISIM_JAR. " + stderr));
      const errors = (chunk: string) => { stderr = (stderr + chunk).slice(-2000); };
      const data = (chunk: string) => {
        output += chunk;
        if (output.length > 16_000_000) return fail(new Error("Native response exceeded 16 MB"));
        if (!output.endsWith("\n")) return;
        try {
          const response = JSON.parse(output);
          cleanup();
          if (response.error) reject(new Error(response.error));
          else resolveRequest(response.result);
        } catch { fail(new Error("Malformed response from Logisim worker")); }
      };
      child.once("error", fail).once("close", closed);
      child.stderr.on("data", errors);
      child.stdout.on("data", data);
      child.stdin.write(message + "\n", (error) => { if (error) fail(error); });
    });
  }
}
export const bridge = new Bridge();
