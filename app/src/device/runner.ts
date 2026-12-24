import { SampleStream, StreamSample } from "../motion/stream";
import { BoardState, Fault, FAULT_TEXT, MAX_SAMPLES_PER_MESSAGE, Nack, Role, ROLE_NAMES } from "../protocol/messages";
import type { Board } from "./board";

// The board holds 1024 samples. Stay near that, so a stall on the way from
// the browser (a network hop, then USB) does not empty the buffer.
const PRELOAD = 800;
const LEAD = 900;
const START_DELAY_FRAMES = 120;
const SILENCE_MS = 600;

export type Boards = Record<Role, Board>;

export type RunResult =
  | { kind: "done" }
  | { kind: "fault"; role: Role; fault: Fault }
  | { kind: "stopped" };

export class RunError extends Error {}

interface Mark {
  index: number;
  time: number;
  stroke: number;
}

/** Preload, start all three boards on one future USB frame, then keep their buffers topped up. */
export class StreamRunner {
  private sent = 0;
  private finishSent = false;
  private stopRequested = false;
  private marks: Mark[] = [];
  private settle: ((result: RunResult) => void) | null = null;
  private fail: ((error: Error) => void) | null = null;
  private pumping = false;
  private maxPlayed = 0;

  constructor(
    private readonly boards: Boards,
    readonly stream: SampleStream,
  ) {}

  private get all(): [Role, Board][] {
    return [Role.MotorA, Role.MotorB, Role.Pen].map((role) => [role, this.boards[role]]);
  }

  get played(): number {
    // Halting resets the board cursors, so never move backwards.
    const slowest = Math.min(...this.all.map(([, board]) => board.status?.cursor ?? 0));
    this.maxPlayed = Math.max(this.maxPlayed, slowest);
    return this.maxPlayed;
  }

  playhead(): { time: number; stroke: number } {
    const played = this.played;
    let lo = 0;
    let hi = this.marks.length - 1;
    if (hi < 0) return { time: 0, stroke: -1 };
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.marks[mid].index <= played) lo = mid;
      else hi = mid - 1;
    }
    return { time: this.marks[lo].time, stroke: this.marks[lo].stroke };
  }

  stop() {
    this.stopRequested = true;
  }

  async run(): Promise<RunResult> {
    for (const [role, board] of this.all) {
      if (!board.status || board.status.state === BoardState.Armed || board.status.state === BoardState.Running) {
        throw new RunError(`${ROLE_NAMES[role]} is busy`);
      }
    }
    await Promise.all(this.all.map(([, board]) => board.command({ type: "halt" }, (s) => s.state === BoardState.Idle)));

    await this.fill(PRELOAD);
    if (this.stream.done) await this.sendFinish();

    const unsubscribe: (() => void)[] = [];
    const result = new Promise<RunResult>((resolve, reject) => {
      this.settle = resolve;
      this.fail = reject;
    });
    for (const [role, board] of this.all) {
      unsubscribe.push(board.onStatus(() => void this.pump()));
      unsubscribe.push(
        board.onNack((nack) => this.abort(new RunError(`${ROLE_NAMES[role]} rejected a command: ${Nack[nack.reason] ?? nack.reason}`))),
      );
    }
    const watchdog = setInterval(() => void this.pump(), 20);

    try {
      const { frame } = await this.boards[Role.MotorA].requestStatus();
      const start = (frame + START_DELAY_FRAMES) & 2047;
      await Promise.all(this.all.map(([, board]) => board.send({ type: "start", frame: start })));
      return await result;
    } catch (error) {
      await this.haltAll();
      throw error;
    } finally {
      clearInterval(watchdog);
      unsubscribe.forEach((u) => u());
    }
  }

  private async pump() {
    if (this.pumping || !this.settle) return;
    this.pumping = true;
    try {
      const now = performance.now();
      for (const [role, board] of this.all) {
        const status = board.status!;
        if (status.state === BoardState.Faulted) {
          await this.haltAll();
          return this.finish({ kind: "fault", role, fault: status.fault });
        }
        if (now - board.statusAt > SILENCE_MS) {
          return this.abort(new RunError(`${ROLE_NAMES[role]} stopped responding`));
        }
      }
      if (this.stopRequested) {
        await this.haltAll();
        return this.finish({ kind: "stopped" });
      }
      if (this.finishSent && this.all.every(([, b]) => b.status!.state === BoardState.Idle && b.status!.cursor === this.sent)) {
        return this.finish({ kind: "done" });
      }
      await this.fill(this.played + LEAD);
      if (this.stream.done && !this.finishSent) await this.sendFinish();
    } catch (error) {
      this.abort(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.pumping = false;
    }
  }

  /** Samples we may still send without overflowing a board. Status lags the bytes in flight. */
  private space(): number {
    let space = Infinity;
    for (const [, board] of this.all) {
      const status = board.status;
      if (!status) return 0;
      space = Math.min(space, status.free - (this.sent - status.received));
    }
    return Math.max(0, space);
  }

  private async fill(target: number) {
    while (this.sent < target && !this.stream.done) {
      const room = this.space();
      if (room < 1) return;
      const chunk: StreamSample[] = [];
      const limit = Math.min(MAX_SAMPLES_PER_MESSAGE, room);
      while (chunk.length < limit && this.sent + chunk.length < target) {
        const sample = this.stream.next();
        if (!sample) break;
        chunk.push(sample);
      }
      if (chunk.length === 0) break;
      this.marks.push({ index: this.sent, time: this.stream.elapsed, stroke: chunk[0].stroke });
      const first = this.sent;
      this.sent += chunk.length;
      await Promise.all([
        this.boards[Role.MotorA].send({ type: "samples", first, values: chunk.map((s) => s.a) }),
        this.boards[Role.MotorB].send({ type: "samples", first, values: chunk.map((s) => s.b) }),
        this.boards[Role.Pen].send({ type: "samples", first, values: chunk.map((s) => s.pen) }),
      ]);
    }
  }

  private async sendFinish() {
    this.finishSent = true;
    await Promise.all(this.all.map(([, board]) => board.send({ type: "finish" })));
  }

  private async haltAll() {
    await Promise.allSettled(this.all.map(([, board]) => board.send({ type: "halt" })));
  }

  private finish(result: RunResult) {
    this.settle?.(result);
    this.settle = null;
  }

  private abort(error: Error) {
    if (!this.settle) return;
    this.settle = null;
    void this.haltAll();
    this.fail?.(error);
  }
}

export function describeFault(role: Role, fault: Fault): string {
  return `${ROLE_NAMES[role]}: ${FAULT_TEXT[fault] || `fault ${fault}`}`;
}
