import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { EventEmitter } from "node:events";

export interface PigRpcOptions {
  executable: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
}

interface PendingRequest {
  command: string;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}

export class PigRpcClient extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private stdoutBuffer = "";
  private stderrBuffer = "";
  private nextId = 1;
  private pending = new Map<string, PendingRequest>();
  private started = false;

  get running(): boolean {
    return this.started && !!this.child && this.child.exitCode === null;
  }

  /**
   * Spawn the PiG process. Resolves once the process has actually spawned;
   * rejects when it cannot be started (for example a missing executable).
   * Waiting for `spawn` avoids sending RPC requests into a dead pipe and
   * waiting for each of them to time out.
   */
  start(options: PigRpcOptions): Promise<void> {
    if (this.child) return Promise.resolve();

    const env = { ...process.env, ...options.env };

    const child = spawn(options.executable, ["--mode", "rpc", ...options.args], {
      cwd: options.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.child = child;
    this.started = true;

    let rejectReady: ((error: Error) => void) | undefined;
    const ready = new Promise<void>((resolve, reject) => {
      rejectReady = reject;
      child.once("spawn", () => {
        rejectReady = undefined;
        resolve();
      });
    });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.stderrBuffer += chunk;
      if (this.stderrBuffer.length > 64 * 1024) {
        this.stderrBuffer = this.stderrBuffer.slice(-32 * 1024);
      }
      this.emit("stderr", chunk);
    });

    child.on("error", (error) => {
      const wrapped = new Error(`Could not start pig (${options.executable}): ${error.message}`);
      this.started = false;
      this.child = undefined;
      this.failAll(wrapped);
      if (rejectReady) {
        const reject = rejectReady;
        rejectReady = undefined;
        reject(wrapped);
      } else {
        this.emit("error", error);
      }
    });

    child.on("exit", (code, signal) => {
      const wasRunning = this.started;
      this.started = false;
      this.child = undefined;
      this.failAll(
        new Error(
          `pig exited${code !== null ? ` with code ${code}` : ""}${
            signal ? ` (${signal})` : ""
          }.${this.stderrTail() ? `\n${this.stderrTail()}` : ""}`
        )
      );
      // A process that failed to spawn also emits "exit"; the start promise
      // already reported that error, so do not report it twice.
      if (wasRunning) this.emit("exit", code, signal);
    });

    return ready;
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newline: number;
    while ((newline = this.stdoutBuffer.indexOf("\n")) >= 0) {
      let line = this.stdoutBuffer.slice(0, newline);
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line.trim()) continue;
      let record: any;
      try {
        record = JSON.parse(line);
      } catch (error) {
        this.emit("protocolError", `Could not parse pig output: ${line.slice(0, 500)}`);
        continue;
      }
      this.dispatch(record);
    }
  }

  private dispatch(record: any): void {
    if (record && record.type === "response") {
      const id = record.id;
      if (id !== undefined && id !== null) {
        const pending = this.pending.get(String(id));
        if (pending) {
          this.pending.delete(String(id));
          if (pending.timer) clearTimeout(pending.timer);
          if (record.success === false) {
            pending.reject(new Error(record.error || `Command failed: ${pending.command}`));
          } else {
            pending.resolve(record.data ?? {});
          }
          return;
        }
      }
      this.emit("response", record);
      return;
    }
    this.emit("event", record);
  }

  request<T = any>(
    type: string,
    payload: Record<string, any> = {},
    timeoutMs = 120_000
  ): Promise<T> {
    return this.begin<T>(type, payload, timeoutMs).promise;
  }

  begin<T = any>(
    type: string,
    payload: Record<string, any> = {},
    timeoutMs = 120_000
  ): { id: string; promise: Promise<T> } {
    if (!this.child || !this.child.stdin.writable) {
      return { id: "", promise: Promise.reject(new Error("pig is not running")) };
    }
    const id = `req-${this.nextId++}`;
    const record = { id, type, ...payload };
    const promise = new Promise<T>((resolve, reject) => {
      const pending: PendingRequest = { command: type, resolve, reject };
      if (timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`pig did not answer "${type}" within ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      }
      this.pending.set(id, pending);
      try {
        this.child!.stdin.write(`${JSON.stringify(record)}\n`);
      } catch (error: any) {
        this.pending.delete(id);
        if (pending.timer) clearTimeout(pending.timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return { id, promise };
  }

  respondUi(response: Record<string, any>): void {
    if (!this.child || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(response)}\n`);
  }

  stderrTail(): string {
    return this.stderrBuffer.trim().split(/\r?\n/).slice(-12).join("\n");
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
        }
        resolve();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.child = undefined;
    this.started = false;
  }

  killNow(): void {
    try {
      this.child?.kill();
    } catch {
    }
  }

  private failAll(error: Error): void {
    for (const [, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
