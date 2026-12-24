import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { formatDuration, Machine } from "../device/machine";
import { calibrationPattern } from "../geometry/calibration";
import { DEFAULT_PLACEMENT, place, Placement } from "../geometry/layout";
import { cleanup, merge, order, stats } from "../geometry/optimize";
import { generateImage } from "../geometry/prompt";
import { parseSvg } from "../geometry/svg";
import { loadRaster, trace } from "../geometry/trace";
import type { Polyline, Vec2 } from "../geometry/vec";
import { loadConfig, MachineConfig, saveConfig } from "../motion/config";
import { BoardState, FAULT_TEXT, Role, ROLE_NAMES } from "../protocol/messages";
import { Preview } from "./Preview";
import { Settings } from "./Settings";

interface Drawing {
  name: string;
  paths: Polyline[];
  /** Already in paper millimetres; skip fitting. */
  exact?: boolean;
}

const JOG_STEPS = [0.5, 1, 10, 50];
const PROMPT_KEY = "rusty-plotter.openai";

export function App() {
  const [config, setConfig] = useState<MachineConfig>(loadConfig);
  const machine = useMemo(() => new Machine(config), []);
  const m = useSyncExternalStore(machine.subscribe, machine.getSnapshot);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [placement, setPlacement] = useState<Placement>(DEFAULT_PLACEMENT);
  const [jogStep, setJogStep] = useState(10);
  const [showTravel, setShowTravel] = useState(false);
  const [busyText, setBusyText] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [plotted, setPlotted] = useState<Polyline[] | null>(null);

  const act = useCallback(
    async (action: () => Promise<unknown> | unknown) => {
      try {
        await action();
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if ((error as Error)?.name === "NotFoundError") return; // port chooser cancelled
        machine.log(text, "error");
        setToast(text);
      }
    },
    [machine],
  );

  useEffect(() => {
    void act(async () => {
      if (await machine.connectHost()) return;
      await machine.reconnect();
    });
    const onDisconnect = () => machine.log("A USB device was unplugged", "warn");
    navigator.serial?.addEventListener("disconnect", onDisconnect);
    return () => navigator.serial?.removeEventListener("disconnect", onDisconnect);
  }, [machine, act]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const paper: Vec2 = [config.paperWidth, config.paperHeight];
  const reach = useMemo(() => machine.kin.reachOnPaper(), [machine, config]);
  const park = useMemo(() => machine.kin.toPaper(config.park), [machine, config]);

  const strokes = useMemo(() => {
    if (!drawing) return [];
    const placed = drawing.exact ? drawing.paths : place(drawing.paths, paper, placement);
    return merge(order(cleanup(placed, { tolerance: 0.03, minLength: 0.3 }), park), 0.15);
  }, [drawing, placement, paper[0], paper[1], park]);
  const deferredStrokes = useDeferredValue(strokes);
  const drawingStats = useMemo(() => stats(deferredStrokes, park), [deferredStrokes, park]);
  const estimate = useMemo(
    () => (deferredStrokes.length ? machine.planJob(deferredStrokes).duration : 0),
    [deferredStrokes, machine, config],
  );
  const outside = useMemo(() => machine.unreachable(deferredStrokes.flat()), [deferredStrokes, machine, m.homed, config]);

  const idle = m.activity === "idle";
  const canMove = m.ready && idle;
  const plotting = m.activity === "job";
  const continuing = m.canContinue && machine.resumeMatches(strokes);

  const saveSettings = (next: MachineConfig) => {
    saveConfig(next);
    setConfig(next);
    machine.setConfig(next);
  };

  const openFile = async (file: File) => {
    setBusyText(`Reading ${file.name}…`);
    try {
      if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")) {
        setDrawing({ name: file.name, paths: parseSvg(await file.text(), paper) });
      } else {
        setDrawing({ name: file.name, paths: trace(await loadRaster(file)) });
      }
      setPlacement(DEFAULT_PLACEMENT);
    } finally {
      setBusyText(null);
    }
  };

  const fileInput = useRef<HTMLInputElement>(null);
  const [prompt, setPrompt] = useState("");
  const [apiKey, setApiKey] = useState(() => localStorage.getItem(PROMPT_KEY) ?? "");

  const runPrompt = async () => {
    if (!prompt.trim()) return;
    let key = apiKey;
    if (!key) {
      key = window.prompt("OpenAI API key (stored only in this browser):") ?? "";
      if (!key) return;
      localStorage.setItem(PROMPT_KEY, key);
      setApiKey(key);
    }
    setBusyText("Generating image…");
    try {
      const image = await generateImage(prompt.trim(), key, "gpt-image-1");
      setDrawing({ name: `“${prompt.trim()}”`, paths: trace(await loadRaster(image)) });
      setPlacement(DEFAULT_PLACEMENT);
    } finally {
      setBusyText(null);
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest("input, textarea, select")) return;
      if (event.key === "Escape") {
        void act(() => machine.stop());
        return;
      }
      if (event.key === " " && plotting) {
        event.preventDefault();
        if (m.paused) machine.resume();
        else machine.pause();
        return;
      }
      const directions: Record<string, Vec2> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const d = directions[event.key];
      if (d && canMove) {
        event.preventDefault();
        const step = jogStep * (event.shiftKey ? 5 : 1);
        void act(() => machine.jog([d[0] * step, d[1] * step]));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [act, machine, plotting, m.paused, canMove, jogStep]);

  const job = plotted === strokes ? m.job : null;
  const remaining = job ? (job.duration - job.elapsed) / Math.max(m.speed, 0.01) : 0;

  return (
    <div
      className="app"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file && idle) void act(() => openFile(file));
      }}
    >
      <header className="topbar">
        <div className="brand">
          <span className="logo">✎</span> Rusty Plotter
        </div>
        <div className="boards">
          {[Role.MotorA, Role.MotorB, Role.Pen].map((role) => {
            const board = m.boards[role];
            const status = board?.status;
            const state = !board ? "off" : status?.state === BoardState.Faulted ? "fault" : status?.state === BoardState.Running ? "run" : "on";
            const title = !board
              ? "not connected"
              : `${board.label} · firmware ${board.firmware}${status?.fault ? ` · ${FAULT_TEXT[status.fault]}` : ""}`;
            return (
              <span key={role} className={`chip ${state}`} title={title}>
                <i /> {ROLE_NAMES[role]}
              </span>
            );
          })}
        </div>
        <div className="actions">
          {m.hosted ? (
            <button onClick={() => act(() => machine.connectHost())} disabled={m.simulated}>
              Reconnect
            </button>
          ) : machine.hasWebSerial ? (
            <button onClick={() => act(() => machine.connectSerial())} disabled={m.simulated}>
              Connect board…
            </button>
          ) : (
            <span className="muted">Web Serial needs Chrome or Edge</span>
          )}
          {m.simulated ? (
            <button onClick={() => machine.disconnectAll()}>Leave simulator</button>
          ) : (
            <button onClick={() => machine.connectSimulator()} title="Try the app without hardware">
              Simulator
            </button>
          )}
          <button className="ghost icon" onClick={() => setSettingsOpen(true)} aria-label="Settings" title="Settings">
            ⚙
          </button>
        </div>
      </header>

      <main>
        <section className="stage">
          <Preview
            paper={paper}
            reach={reach}
            strokes={deferredStrokes}
            doneStrokes={job?.outcome === "done" ? deferredStrokes.length : job ? Math.max(0, job.stroke) : 0}
            showTravel={showTravel}
            position={m.position}
            penDown={m.penDown}
            outside={outside}
            onPick={canMove ? (p) => void act(() => machine.moveTo(p)) : undefined}
          />
          {!m.ready && (
            <div className="banner">
              {Object.keys(m.boards).length === 0
                ? "Connect the three boards (motor A, motor B, pen) with “Connect board…”, or try the simulator."
                : `Waiting for ${[Role.MotorA, Role.MotorB, Role.Pen]
                    .filter((r) => !m.boards[r])
                    .map((r) => ROLE_NAMES[r])
                    .join(", ")}.`}
            </div>
          )}
          {m.ready && !m.homed && idle && <div className="banner warn">Not homed: positions are relative to where the carriages were at power-up.</div>}
        </section>

        <aside className="sidebar">
          <section className="panel">
            <h2>Machine</h2>
            <div className="row">
              <button className="primary" disabled={!canMove} onClick={() => act(() => machine.home())}>
                {m.activity === "homing" ? "Homing…" : m.homed ? "Home again" : "Home"}
              </button>
              <button disabled={!canMove} onClick={() => act(() => machine.setPen(!m.penDown))}>
                Pen {m.penDown ? "up" : "down"}
              </button>
              <button disabled={!m.ready || !idle} onClick={() => act(() => machine.setMotors(!m.motorsOn))}>
                Motors {m.motorsOn ? "off" : "on"}
              </button>
            </div>
            <div className="jog">
              <div className="pad">
                <span />
                <button disabled={!canMove} onClick={() => act(() => machine.jog([0, -jogStep]))} aria-label="Jog up">
                  ▲
                </button>
                <span />
                <button disabled={!canMove} onClick={() => act(() => machine.jog([-jogStep, 0]))} aria-label="Jog left">
                  ◀
                </button>
                <button disabled={!canMove} onClick={() => act(() => machine.moveTo(park))} title="Go to park position" aria-label="Park">
                  ⌂
                </button>
                <button disabled={!canMove} onClick={() => act(() => machine.jog([jogStep, 0]))} aria-label="Jog right">
                  ▶
                </button>
                <span />
                <button disabled={!canMove} onClick={() => act(() => machine.jog([0, jogStep]))} aria-label="Jog down">
                  ▼
                </button>
                <span />
              </div>
              <div className="steps">
                {JOG_STEPS.map((step) => (
                  <button key={step} className={step === jogStep ? "selected" : ""} onClick={() => setJogStep(step)}>
                    {step} mm
                  </button>
                ))}
              </div>
            </div>
            <p className="hint">Arrow keys jog (Shift ×5) · double-click the preview to move there</p>
            {m.ready && !m.homed && (
              <button
                className="link"
                disabled={!canMove}
                onClick={() => act(() => machine.setPosition(machine.kin.toPaper(config.homePosition)))}
                title="Use when the pen is already at the home position, e.g. without limit switches"
              >
                Pen is at the home position — mark as homed
              </button>
            )}
          </section>

          <section className="panel">
            <h2>Drawing</h2>
            <div className="row">
              <button disabled={!idle} onClick={() => fileInput.current?.click()}>
                Open SVG or image…
              </button>
              <button disabled={!idle} onClick={() => setDrawing({ name: "Calibration pattern", paths: calibrationPattern(paper), exact: true })}>
                Calibration
              </button>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept=".svg,image/*"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void act(() => openFile(file));
              }}
            />
            <form
              className="row prompt"
              onSubmit={(e) => {
                e.preventDefault();
                void act(runPrompt);
              }}
            >
              <input value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe a drawing (AI)…" disabled={!idle} />
              <button type="submit" disabled={!idle || !prompt.trim()}>
                Generate
              </button>
            </form>
            {busyText && <p className="hint">{busyText}</p>}
            {drawing && (
              <>
                <p className="drawing-name" title={drawing.name}>
                  {drawing.name}
                </p>
                {!drawing.exact && (
                  <div className="placement">
                    <label>
                      Size <input type="range" disabled={!idle} min={10} max={100} value={placement.scalePercent} onChange={(e) => setPlacement({ ...placement, scalePercent: Number(e.target.value) })} />
                      <span>{placement.scalePercent}%</span>
                    </label>
                    <label>
                      Margin <input type="range" disabled={!idle} min={0} max={40} value={placement.margin} onChange={(e) => setPlacement({ ...placement, margin: Number(e.target.value) })} />
                      <span>{placement.margin} mm</span>
                    </label>
                    <button disabled={!idle} onClick={() => setPlacement({ ...placement, rotation: ((placement.rotation + 1) % 4) as Placement["rotation"] })}>
                      Rotate 90°
                    </button>
                  </div>
                )}
                <dl className="stats">
                  <dt>Strokes</dt>
                  <dd>{drawingStats.strokes.toLocaleString()}</dd>
                  <dt>Drawing</dt>
                  <dd>{(drawingStats.drawLength / 1000).toFixed(2)} m</dd>
                  <dt>Pen-up travel</dt>
                  <dd>{(drawingStats.travelLength / 1000).toFixed(2)} m</dd>
                  <dt>Estimated time</dt>
                  <dd>{formatDuration(estimate)}</dd>
                </dl>
                <label className="check">
                  <input type="checkbox" checked={showTravel} onChange={(e) => setShowTravel(e.target.checked)} /> Show pen-up moves
                </label>
                {outside.length > 0 && <p className="error">{outside.length} points are outside the reachable area. Make the drawing smaller.</p>}
              </>
            )}
          </section>

          <section className="panel plot">
            <h2>Plot</h2>
            {!plotting ? (
              <>
                {continuing && (
                  <button className="primary big" disabled={!canMove} onClick={() => void act(() => machine.continueJob())}>
                    Continue
                  </button>
                )}
                <button
                  className={continuing ? "big" : "primary big"}
                  disabled={!canMove || !strokes.length || outside.length > 0}
                  onClick={() => {
                    setPlotted(strokes);
                    void act(() => machine.runJob(strokes));
                  }}
                >
                  {continuing ? "Start over" : "Start plot"}
                </button>
              </>
            ) : (
              <div className="row">
                <button className="big" onClick={() => (m.paused ? machine.resume() : machine.pause())}>
                  {m.paused ? "Resume" : "Pause"}
                </button>
              </div>
            )}
            <button className="danger big" disabled={!m.ready} onClick={() => act(() => machine.stop())} title="Escape">
              Stop
            </button>
            <label className="speed">
              Speed <input type="range" min={10} max={100} step={5} value={Math.round(m.speed * 100)} onChange={(e) => machine.setSpeed(Number(e.target.value) / 100)} />
              <span>{Math.round(m.speed * 100)}%</span>
            </label>
            {job && (
              <div className="progress">
                <div className="bar">
                  <div style={{ width: `${Math.min(100, job.fraction * 100).toFixed(1)}%` }} />
                </div>
                <div className="progress-text">
                  <span>{Math.floor(job.fraction * 100)}%</span>
                  <span>
                    {formatDuration(job.elapsed)} elapsed · {job.outcome === "running" ? `${formatDuration(remaining)} left` : job.outcome}
                  </span>
                </div>
              </div>
            )}
            <p className="hint">Space pauses on the path · Escape stops and lifts the pen · Continue picks up an unfinished plot</p>
          </section>

          <section className={`panel log ${logOpen ? "open" : ""}`}>
            <h2 onClick={() => setLogOpen(!logOpen)}>
              Log <span className="muted">{logOpen ? "▾" : "▸"}</span>
            </h2>
            {logOpen && (
              <ol>
                {m.log
                  .slice()
                  .reverse()
                  .map((entry, i) => (
                    <li key={i} className={entry.level}>
                      <time>{entry.time.toLocaleTimeString()}</time> {entry.text}
                    </li>
                  ))}
              </ol>
            )}
          </section>
        </aside>
      </main>

      {toast && (
        <div className="toast" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
      {settingsOpen && (
        <Settings
          config={config}
          onSave={saveSettings}
          onClose={() => setSettingsOpen(false)}
          onFlash={
            !m.simulated && idle && Object.keys(m.boards).length
              ? () => void act(() => Promise.all([Role.MotorA, Role.MotorB, Role.Pen].map((role) => machine.bootloader(role))))
              : undefined
          }
        />
      )}
    </div>
  );
}
