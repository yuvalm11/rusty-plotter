import { useState } from "react";
import { DEFAULT_CONFIG, MachineConfig } from "../motion/config";

type NumberKey = { [K in keyof MachineConfig]: MachineConfig[K] extends number ? K : never }[keyof MachineConfig];
type BoolKey = { [K in keyof MachineConfig]: MachineConfig[K] extends boolean ? K : never }[keyof MachineConfig];

const GROUPS: { title: string; numbers: [NumberKey, string, string][]; flags?: [BoolKey, string][] }[] = [
  {
    title: "Motion",
    numbers: [
      ["drawSpeed", "Drawing speed", "mm/s"],
      ["travelSpeed", "Travel speed", "mm/s"],
      ["drawAccel", "Drawing acceleration", "mm/s²"],
      ["travelAccel", "Travel acceleration", "mm/s²"],
      ["junctionDeviation", "Corner rounding", "mm"],
      ["motorCurrent", "Motor current", "0–1"],
    ],
  },
  {
    title: "Pen",
    numbers: [
      ["penDownMs", "Wait after pen down", "ms"],
      ["penUpMs", "Wait after pen up", "ms"],
    ],
  },
  {
    title: "Machine",
    numbers: [
      ["mmPerRev", "Belt travel per motor turn", "mm"],
      ["armAngleDeg", "V-arm angle", "°"],
      ["paperWidth", "Paper width", "mm"],
      ["paperHeight", "Paper height", "mm"],
      ["homeSpeed", "Homing speed", "mm/s"],
      ["homeSpan", "Limit switch span", "mm"],
    ],
    flags: [
      ["flipX", "Flip X (paper u = width − x)"],
      ["flipY", "Flip Y (paper v = height − y)"],
      ["invertA", "Reverse motor A"],
      ["invertB", "Reverse motor B"],
    ],
  },
];

const PEN_FIELDS: [keyof MachineConfig["pen"], string][] = [
  ["stopUs", "Servo stop pulse (µs)"],
  ["raiseUs", "Servo raise pulse (µs)"],
  ["lowerUs", "Servo lower pulse (µs)"],
  ["lowerMs", "Lowering run time (ms)"],
  ["raiseTimeoutMs", "Raise timeout (ms)"],
];

interface Props {
  config: MachineConfig;
  onSave: (c: MachineConfig) => void;
  onClose: () => void;
  /** Reboot the connected boards into the USB bootloader, if possible now. */
  onFlash?: () => void;
}

export function Settings({ config, onSave, onClose, onFlash }: Props) {
  const [draft, setDraft] = useState(config);
  const setNumber = (key: NumberKey, value: string) => setDraft({ ...draft, [key]: Number(value) });

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <header>
          <h2>Settings</h2>
          <button className="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="settings-grid">
          {GROUPS.map((group) => (
            <section key={group.title}>
              <h3>{group.title}</h3>
              {group.numbers.map(([key, label, unit]) => (
                <label key={key} className="field">
                  <span>{label}</span>
                  <input type="number" step="any" value={draft[key]} onChange={(e) => setNumber(key, e.target.value)} />
                  <em>{unit}</em>
                </label>
              ))}
              {group.title === "Pen" &&
                PEN_FIELDS.map(([key, label]) => (
                  <label key={key} className="field">
                    <span>{label}</span>
                    <input
                      type="number"
                      value={draft.pen[key]}
                      onChange={(e) => setDraft({ ...draft, pen: { ...draft.pen, [key]: Number(e.target.value) } })}
                    />
                    <em />
                  </label>
                ))}
              {group.flags?.map(([key, label]) => (
                <label key={key} className="check">
                  <input type="checkbox" checked={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </section>
          ))}
        </div>
        <footer>
          <button className="ghost" onClick={() => setDraft(DEFAULT_CONFIG)}>
            Reset to defaults
          </button>
          {onFlash && (
            <button
              className="ghost"
              title="Reboot the connected boards as USB drives so new firmware can be copied on"
              onClick={() => {
                if (window.confirm("Reboot all connected boards into the bootloader for flashing?")) {
                  onFlash();
                  onClose();
                }
              }}
            >
              Update firmware…
            </button>
          )}
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
          >
            Save
          </button>
        </footer>
      </div>
    </div>
  );
}
