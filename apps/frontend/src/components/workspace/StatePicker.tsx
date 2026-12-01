'use client';

import { STATE_LABEL } from './workspaceModel';

/** The portfolio's states as a row of buttons — one is always chosen. */
export default function StatePicker({ states, value, onPick }: {
  states: string[]; value: string; onPick: (t: string) => void;
}) {
  return (
    <div className="ws-states" role="group" aria-label="State">
      {states.map((t) => (
        <button key={t} type="button" aria-pressed={t === value}
          className={`ws-state${t === value ? ' is-on' : ''}`} onClick={() => onPick(t)}>
          {STATE_LABEL[t] ?? t}
        </button>
      ))}
    </div>
  );
}
