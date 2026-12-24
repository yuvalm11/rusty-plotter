import { insidePolygon, Polyline, Vec2 } from "../geometry/vec";
import type { MachineConfig } from "../motion/config";
import { Kinematics } from "../motion/kinematics";
import { jobSteps, plan, resumePoint, ResumePoint, Step, Trajectory } from "../motion/planner";
import { SampleStream } from "../motion/stream";
import { BoardState, Fault, Flags, Role, ROLE_NAMES, Status } from "../protocol/messages";
import { Board } from "./board";
import { Boards, describeFault, RunResult, StreamRunner } from "./runner";
import { SimBoard, SimBus } from "./simulator";
import { SocketTransport } from "./socket";
import { USB_FILTER, WebSerialTransport, type Transport } from "./transport";

export type Activity = "idle" | "job" | "move" | "homing";

export interface BoardSnapshot {
  label: string;
  status: Status | null;
  firmware: string;
}

export interface JobProgress {
  fraction: number;
  elapsed: number;
  duration: number;
  /** Added to the current run's clock so a continuation keeps the original progress. */
  timeOffset: number;
  stroke: number;
  outcome: "running" | "done" | "stopped" | "failed";
}

export interface LogEntry {
  time: Date;
  level: "info" | "warn" | "error";
  text: string;
}

export interface MachineSnapshot {
  boards: Partial<Record<Role, BoardSnapshot>>;
  simulated: boolean;
  /** The page is talking to boards plugged into the computer that served it. */
  hosted: boolean;
  ready: boolean;
  position: Vec2 | null;
  penDown: boolean | null;
  motorsOn: boolean;
  homed: boolean;
  activity: Activity;
  job: JobProgress | null;
  canContinue: boolean;
  speed: number;
  paused: boolean;
  log: LogEntry[];
}

const ROLES = [Role.MotorA, Role.MotorB, Role.Pen] as const;

export class Machine {
  private boards: Partial<Record<Role, Board>> = {};
  private config: MachineConfig;
  private kinematics: Kinematics;
  private bus: SimBus | null = null;
  private runner: StreamRunner | null = null;
  private listeners = new Set<() => void>();
  private emitQueued = false;
  private speedBeforePause = 1;
  private unfinished: { strokes: Polyline[]; point: ResumePoint } | null = null;
  snapshot: MachineSnapshot = {
    boards: {},
    simulated: false,
    hosted: false,
    ready: false,
    position: null,
    penDown: null,
    motorsOn: false,
    homed: false,
    activity: "idle",
    job: null,
    canContinue: false,
    speed: 1,
    paused: false,
    log: [],
  };

  constructor(config: MachineConfig) {
    this.config = config;
    this.kinematics = new Kinematics(config);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private update(patch: Partial<MachineSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    if (this.emitQueued) return;
    this.emitQueued = true;
    requestAnimationFrameOrTimeout(() => {
      this.emitQueued = false;
      this.listeners.forEach((l) => l());
    });
  }

  log(text: string, level: LogEntry["level"] = "info") {
    this.update({ log: [...this.snapshot.log.slice(-199), { time: new Date(), level, text }] });
  }

  get kin(): Kinematics {
    return this.kinematics;
  }

  setConfig(config: MachineConfig) {
    const kinematicsChanged =
      config.mmPerRev !== this.config.mmPerRev ||
      config.armAngleDeg !== this.config.armAngleDeg ||
      config.invertA !== this.config.invertA ||
      config.invertB !== this.config.invertB;
    this.config = config;
    this.kinematics = new Kinematics(config);
    if (kinematicsChanged && this.snapshot.homed) {
      this.update({ homed: false });
      this.log("Kinematics changed: home the machine again.", "warn");
    }
    void this.configureBoards();
    this.refreshDerived();
  }

  get hasWebSerial(): boolean {
    return typeof navigator !== "undefined" && "serial" in navigator;
  }

  async connectSerial() {
    const port = await navigator.serial.requestPort({ filters: [USB_FILTER] });
    await this.attachPort(port);
  }

  /** Boards are on the server. Returns false when this page was not served by that host. */
  async connectHost(): Promise<boolean> {
    let ports: string[] = [];
    try {
      const response = await fetch("/api/host");
      if (!response.ok) return false;
      const body = await response.json();
      if (!body || !Array.isArray(body.ports)) return false;
      ports = body.ports;
    } catch {
      return false;
    }
    if (ports.length === 0) throw new Error("no plotter boards on the server");
    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.update({ hosted: true });
    await Promise.all(
      ports.map(async (id) => {
        const transport = await SocketTransport.open(`${proto}://${location.host}/serial/${encodeURIComponent(id)}`, id);
        await this.attach(transport);
      }),
    );
    return true;
  }

  async reconnect() {
    if (!this.hasWebSerial) return;
    const ports = await navigator.serial.getPorts();
    await Promise.all(
      ports.map((port) =>
        this.attachPort(port).catch((error: Error) => this.log(`Could not open a saved port: ${error.message}`, "warn")),
      ),
    );
  }

  private async attachPort(port: SerialPort) {
    await this.attach(await WebSerialTransport.open(port));
  }

  connectSimulator() {
    this.disconnectAll();
    const [aMin] = this.kinematics.toMotors([-150, 0]);
    const [, bMax] = this.kinematics.toMotors([400, 0]);
    const bus = new SimBus();
    const limits = { motorAMin: Math.round(aMin), motorBMax: Math.round(bMax) };
    this.bus = bus;
    bus.start();
    this.update({ simulated: true });
    for (const role of ROLES) void this.attach(new SimBoard(role, bus, limits));
  }

  disconnectAll() {
    this.runner?.stop();
    for (const board of Object.values(this.boards)) void board?.transport.close();
    this.boards = {};
    this.bus?.stop();
    this.bus = null;
    this.unfinished = null;
    this.update({
      boards: {},
      simulated: false,
      hosted: false,
      ready: false,
      homed: false,
      position: null,
      penDown: null,
      canContinue: false,
    });
  }

  private async attach(transport: Transport) {
    const board = new Board(transport);
    let info;
    try {
      info = await board.hello();
    } catch (error) {
      await transport.close();
      throw new Error(`${transport.label} is not a plotter board (${(error as Error).message})`);
    }
    const role = info.role;
    if (!ROLES.includes(role)) {
      await transport.close();
      throw new Error(`unknown board role ${role}`);
    }
    const previous = this.boards[role];
    if (previous && previous !== board) void previous.transport.close();
    this.boards[role] = board;
    transport.onClose = () => {
      if (this.boards[role] !== board) return;
      delete this.boards[role];
      this.runner?.stop();
      this.log(`${ROLE_NAMES[role]} disconnected`, "warn");
      this.update({ homed: false });
      this.refreshDerived();
    };
    board.onStatus(() => this.refreshDerived());
    this.log(`${ROLE_NAMES[role]} connected (${transport.label}, firmware ${info.firmware.join(".")})`);
    await this.configureBoard(role, board);
    this.refreshDerived();
  }

  private async configureBoards() {
    await Promise.allSettled(
      ROLES.map((role) => {
        const board = this.boards[role];
        return board ? this.configureBoard(role, board, this.snapshot.motorsOn) : Promise.resolve();
      }),
    );
  }

  private async configureBoard(role: Role, board: Board, energize = true) {
    if (role === Role.Pen) {
      await board.send({ type: "penConfig", timing: this.config.pen });
    } else if (energize) {
      await board.send({ type: "setCurrent", amplitude: Math.round(this.config.motorCurrent * 1024) });
    }
    await board.send({ type: "getStatus" });
  }

  private refreshDerived() {
    const boards: Partial<Record<Role, BoardSnapshot>> = {};
    for (const role of ROLES) {
      const board = this.boards[role];
      if (board?.info) {
        boards[role] = { label: board.transport.label, status: board.status, firmware: board.info.firmware.join(".") };
      }
    }
    const a = this.boards[Role.MotorA]?.status;
    const b = this.boards[Role.MotorB]?.status;
    const pen = this.boards[Role.Pen]?.status;
    const ready = ROLES.every((role) => this.boards[role]?.status);
    const patch: Partial<MachineSnapshot> = {
      boards,
      ready,
      position: a && b ? this.kinematics.motorsToPaper([a.position, b.position]) : null,
      penDown: pen ? pen.position !== 0 : null,
      motorsOn: !!(a && b && a.flags & Flags.Enabled && b.flags & Flags.Enabled),
    };
    const job = this.snapshot.job;
    if (this.runner && job?.outcome === "running") {
      const { time, stroke } = this.runner.playhead();
      const elapsed = job.timeOffset + time;
      patch.job = {
        ...job,
        fraction: job.duration ? Math.min(1, elapsed / job.duration) : 1,
        elapsed,
        stroke: stroke < 0 ? job.stroke : stroke,
      };
    }
    this.update(patch);
  }

  private requireBoards(): Boards {
    const missing = ROLES.filter((role) => !this.boards[role]?.status);
    if (missing.length) throw new Error(`not connected: ${missing.map((r) => ROLE_NAMES[r]).join(", ")}`);
    return this.boards as Boards;
  }

  private requireIdle() {
    if (this.snapshot.activity !== "idle") throw new Error(`machine is busy (${this.snapshot.activity})`);
  }

  private currentPosition(): Vec2 {
    const position = this.snapshot.position;
    if (!position) throw new Error("position unknown: connect both motors");
    return position;
  }

  unreachable(points: Iterable<Vec2>): Vec2[] {
    if (!this.snapshot.homed) return [];
    const reach = this.kinematics.reachOnPaper();
    const out: Vec2[] = [];
    for (const p of points) if (!insidePolygon(p, reach, 0.01)) out.push(p);
    return out;
  }

  private async execute(
    activity: Activity,
    trajectory: Trajectory,
    job?: { timeOffset: number; duration: number; stroke: number },
  ): Promise<RunResult> {
    const boards = this.requireBoards();
    const stream = new SampleStream(trajectory, this.kinematics, activity === "job" ? this.snapshot.speed : 1);
    const runner = new StreamRunner(boards, stream);
    const previous = this.snapshot.activity;
    this.runner = runner;
    this.update({
      activity: previous === "idle" ? activity : previous, // homing calls this for each leg
      paused: false,
      job: job
        ? {
            fraction: job.duration ? Math.min(1, job.timeOffset / job.duration) : 0,
            elapsed: job.timeOffset,
            duration: job.duration,
            timeOffset: job.timeOffset,
            stroke: job.stroke,
            outcome: "running",
          }
        : this.snapshot.job,
    });
    try {
      return await runner.run();
    } finally {
      this.runner = null;
      this.update({ activity: previous, paused: false });
      this.refreshDerived();
    }
  }

  private async runSteps(
    activity: Activity,
    steps: Step[],
    job?: { timeOffset: number; duration: number; stroke: number },
  ): Promise<RunResult> {
    const start = this.currentPosition();
    const trajectory = plan(steps, start, !!this.snapshot.penDown, this.config.junctionDeviation);
    const timeOffset = job?.timeOffset ?? 0;
    const planned = job && job.duration > 0 ? job.duration : trajectory.duration;
    const progress =
      activity === "job"
        ? { timeOffset, duration: Math.max(planned, timeOffset + trajectory.duration), stroke: job?.stroke ?? -1 }
        : undefined;
    const result = await this.execute(activity, trajectory, progress);
    if (result.kind === "fault") throw new Error(describeFault(result.role, result.fault));
    return result;
  }

  async moveTo(target: Vec2) {
    this.requireIdle();
    const outside = this.unreachable([target]);
    if (outside.length) throw new Error("that position is outside the reachable area");
    const down = !!this.snapshot.penDown;
    await this.runSteps("move", [
      {
        kind: "path",
        points: [target],
        penDown: down,
        speed: down ? this.config.drawSpeed : this.config.travelSpeed,
        accel: down ? this.config.drawAccel : this.config.travelAccel,
        stroke: -1,
      },
    ]);
  }

  async jog(delta: Vec2) {
    const [x, y] = this.currentPosition();
    await this.moveTo([x + delta[0], y + delta[1]]);
  }

  async setPen(down: boolean) {
    this.requireIdle();
    await this.movePen(down);
  }

  async setMotors(on: boolean) {
    this.requireIdle();
    const boards = this.requireBoards();
    const amplitude = on ? Math.round(this.config.motorCurrent * 1024) : 0;
    await Promise.all([Role.MotorA, Role.MotorB].map((role) => boards[role].command({ type: "setCurrent", amplitude })));
    if (!on && this.snapshot.homed) {
      this.update({ homed: false });
      this.log("Motors off: the carriages can be moved by hand, so the machine needs homing again.", "warn");
    }
  }

  async setPosition(paperPosition: Vec2) {
    this.requireIdle();
    const boards = this.requireBoards();
    const [a, b] = this.kinematics.paperToMotors(paperPosition).map(Math.round);
    await boards[Role.MotorA].command({ type: "setPosition", position: a }, (s) => s.position === a);
    await boards[Role.MotorB].command({ type: "setPosition", position: b }, (s) => s.position === b);
    this.update({ homed: true });
    this.refreshDerived();
  }

  /** Same sequence as `vvelocity_motion.home`. The Y correction uses tan; the kinematics use sin. */
  async home() {
    this.requireIdle();
    this.update({ activity: "homing", homed: false });
    const cfg = this.config;
    const kin = this.kinematics;
    try {
      const machine = () => kin.fromPaper(this.currentPosition());
      const travel = async (target: Vec2, speed: number) => {
        const steps: Step[] = [{ kind: "path", points: [kin.toPaper(target)], penDown: false, speed, accel: cfg.travelAccel, stroke: -1 }];
        const trajectory = plan(steps, this.currentPosition(), false, cfg.junctionDeviation);
        return this.execute("homing", trajectory);
      };
      const seek = async (role: Role.MotorA | Role.MotorB, dx: number): Promise<Vec2> => {
        const board = this.requireBoards()[role];
        if (!(board.status!.flags & Flags.Switch)) {
          await board.command({ type: "setLimitHalt", enabled: true }, (s) => !!(s.flags & Flags.LimitHalt));
          try {
            const [x, y] = machine();
            const result = await travel([x + dx, y], cfg.homeSpeed);
            if (result.kind === "done") throw new Error(`${ROLE_NAMES[role]} limit switch not found within ${Math.abs(dx)} mm`);
            if (result.kind === "stopped") throw new Error("homing stopped");
            if (result.fault !== Fault.Limit || result.role !== role) throw new Error(describeFault(result.role, result.fault));
          } finally {
            await board.command({ type: "setLimitHalt", enabled: false }, (s) => !(s.flags & Flags.LimitHalt));
          }
        }
        await Promise.all([Role.MotorA, Role.MotorB].map((r) => this.boards[r]!.requestStatus()));
        this.refreshDerived();
        return machine();
      };

      if (this.snapshot.penDown) await this.movePen(false);
      this.log("Homing: seeking motor A switch");
      const [x1, y1] = await seek(Role.MotorA, -200);
      await travel([x1 + 250, y1], cfg.travelSpeed / 2);
      this.log("Homing: seeking motor B switch");
      const [x2, y2] = await seek(Role.MotorB, 400);
      const dx = (cfg.homeSpan - (x2 - x1)) / 2;
      const dy = dx / Math.tan((cfg.armAngleDeg * Math.PI) / 180);
      const ox = dx + cfg.homeOffset[0];
      const oy = dy + cfg.homeOffset[1];
      const pull = Math.hypot(ox, oy);
      const scale = pull > 1 ? (pull - 1) / pull : 0;
      await travel([x2 + ox * scale, y2 + oy * scale], cfg.travelSpeed / 2);

      const [a, b] = kin.toMotors(cfg.homePosition).map(Math.round);
      await this.boards[Role.MotorA]!.command({ type: "setPosition", position: a }, (s) => s.position === a);
      await this.boards[Role.MotorB]!.command({ type: "setPosition", position: b }, (s) => s.position === b);
      this.update({ homed: true });
      this.log(`Homed (switch span ${(x2 - x1).toFixed(1)} mm)`);
    } finally {
      this.update({ activity: "idle" });
      this.refreshDerived();
    }
  }

  private async movePen(down: boolean) {
    const pen = this.requireBoards()[Role.Pen];
    await pen.command({ type: "setPen", down }, (s) => (s.position !== 0) === down);
    await pen.waitFor((s) => !(s.flags & Flags.PenMoving), 3000, "the pen");
  }

  planJob(strokes: Polyline[]): Trajectory {
    const start = this.snapshot.position ?? this.kinematics.toPaper(this.config.park);
    const steps = jobSteps(strokes, !!this.snapshot.penDown, this.config, this.kinematics.toPaper(this.config.park));
    return plan(steps, start, !!this.snapshot.penDown, this.config.junctionDeviation);
  }

  async runJob(strokes: Polyline[]) {
    this.requireIdle();
    this.clearResume();
    await this.plotStrokes(strokes, null);
  }

  resumeMatches(strokes: Polyline[]): boolean {
    return this.unfinished?.strokes === strokes;
  }

  async continueJob() {
    this.requireIdle();
    const resume = this.unfinished;
    if (!resume) throw new Error("nothing to continue");
    const job = this.snapshot.job;
    const at = resume.point.fromStroke;
    this.log(at < resume.strokes.length ? `Continuing from stroke ${at + 1} of ${resume.strokes.length}` : "Continuing to the park position");
    await this.plotStrokes(resume.strokes, resume.point, {
      timeOffset: job?.elapsed ?? 0,
      duration: job?.duration || 0,
      stroke: resume.point.fromStroke,
    });
  }

  private async plotStrokes(
    strokes: Polyline[],
    resume: ResumePoint | null,
    progress?: { timeOffset: number; duration: number; stroke: number },
  ) {
    const steps = jobSteps(strokes, !!this.snapshot.penDown, this.config, this.kinematics.toPaper(this.config.park), resume);
    const drawn = steps.flatMap((step) => (step.kind === "path" && step.penDown ? step.points : []));
    const outside = this.unreachable(drawn);
    if (outside.length) throw new Error(`${outside.length} points are outside the reachable area`);
    if (!resume) this.log(`Plotting ${strokes.length} strokes`);
    const started = performance.now();
    let result: RunResult;
    try {
      result = await this.runSteps("job", steps, progress);
    } catch (error) {
      this.keepResume(strokes);
      this.endJob("failed");
      await this.liftPenAfterStop();
      throw error;
    }
    if (result.kind === "stopped") {
      this.keepResume(strokes);
      this.endJob("stopped");
      this.log("Plot stopped. Continue resumes from here.", "warn");
      await this.liftPenAfterStop();
    } else {
      this.clearResume();
      this.endJob("done");
      this.log(`Plot finished in ${formatDuration((performance.now() - started) / 1000)}`);
    }
  }

  private keepResume(strokes: Polyline[]) {
    const position = this.snapshot.position;
    const point = position ? resumePoint(strokes, this.snapshot.job?.stroke ?? -1, !!this.snapshot.penDown, position) : null;
    this.unfinished = point ? { strokes, point } : null;
    this.update({ canContinue: point !== null });
  }

  private clearResume() {
    this.unfinished = null;
    if (this.snapshot.canContinue) this.update({ canContinue: false });
  }

  private endJob(outcome: JobProgress["outcome"]) {
    const job = this.snapshot.job;
    if (!job) return;
    this.update({
      job: outcome === "done" ? { ...job, outcome, fraction: 1, elapsed: job.duration } : { ...job, outcome },
    });
  }

  async stop() {
    if (this.runner) {
      this.runner.stop();
      return;
    }
    await Promise.allSettled(ROLES.map((role) => this.boards[role]?.send({ type: "halt" })));
    await this.liftPenAfterStop();
  }

  private async liftPenAfterStop() {
    const pen = this.boards[Role.Pen];
    if (!pen) return;
    await pen.waitFor((s) => s.state !== BoardState.Running && s.state !== BoardState.Armed, 1000).catch(() => {});
    await pen.send({ type: "setPen", down: false });
  }

  setSpeed(factor: number) {
    if (this.snapshot.paused) {
      this.speedBeforePause = factor;
    } else {
      this.runner?.stream.setSpeed(factor);
    }
    this.update({ speed: factor });
  }

  pause() {
    if (!this.runner || this.snapshot.paused) return;
    this.speedBeforePause = this.snapshot.speed;
    this.runner.stream.setSpeed(0);
    this.update({ paused: true });
  }

  resume() {
    if (!this.runner || !this.snapshot.paused) return;
    this.runner.stream.setSpeed(this.speedBeforePause);
    this.update({ paused: false });
  }

  async bootloader(role: Role) {
    await this.boards[role]?.send({ type: "bootloader" });
  }
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${m}:${String(s % 60).padStart(2, "0")}`;
}

function requestAnimationFrameOrTimeout(callback: () => void) {
  if (typeof requestAnimationFrame === "function" && typeof document !== "undefined" && !document.hidden) {
    requestAnimationFrame(callback);
  } else {
    setTimeout(callback, 50);
  }
}
