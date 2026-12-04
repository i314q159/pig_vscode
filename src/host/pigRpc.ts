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

/**
 * A small client for `pig --mode rpc`: JSON Lines on stdin/stdout.
 * Responses are matched by `id`; every record without `type: "response"` is an event.
 */
export class PigRpcClient extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private stdoutBuffer = "";
  private stderrBuffer = "";
  private nextId = 1;
  private pending = new Map<string, PendingRequest>();
  private stopping = false;
  private started = false;

  get running(): boolean {
    return this.started && !!this.child && this.child.exitCode === null;
  }

  start(options: PigRpcOptions): void {
    if (this.child) return;

    const env = { ...process.env, ...options.env };
    // A GUI-launched VS Code can have a PATH that lacks common user bin dirs.
    const child = spawn(options.executable, ["--mode", "rpc", ...options.args], {
      cwd: options.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.child = child;
    this.started = true;
    this.stopping = false;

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
      this.started = false;
      this.failAll(new Error(`Could not start pig (${options.executable}): ${error.message}`));
      this.emit("error", error);
    });

    child.on("exit", (code, signal) => {
      this.started = false;
      this.child = undefined;
      this.failAll(
        new Error(
          `pig exited${code !== null ? ` with code ${code}` : ""}${
            signal ? ` (${signal})` : ""
          }.${this.stderrTail() ? `\n${this.stderrTail()}` : ""}`
        )
      );
      this.emit("exit", code, signal);
    });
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

  /**
   * Send a command and wait for its response.
   * @param timeoutMs 0 disables the timeout (used by long-running commands).
   */
  request<T = any>(
    type: string,
    payload: Record<string, any> = {},
    timeoutMs = 120_000
  ): Promise<T> {
    return this.begin<T>(type, payload, timeoutMs).promise;
  }

  /**
   * Like request(), but also exposes the command id so streamed events
   * (for example `bash_execution_update`) can be correlated with it.
   */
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

  /** Answer an extension UI dialog. */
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
    this.stopping = true;
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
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
      /* ignore */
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
