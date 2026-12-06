/** An on/off switch with its label in front, as used in the navbar (In Library, SFW Mode) and for view options. */
const TRACK_BASE = "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-150";
const THUMB_BASE = "inline-block h-4 w-4 rounded-full bg-white transition-transform duration-150";

export function renderToggle(label: string, isOn: () => boolean, setOn: (on: boolean) => void, onChange?: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("role", "switch");
  btn.className = "flex items-center gap-2 text-xs text-text-faint hover:text-muted transition-colors duration-150";

  const labelEl = document.createElement("span");
  labelEl.className = "whitespace-nowrap";
  labelEl.textContent = label;
  btn.appendChild(labelEl);

  const track = document.createElement("span");
  const thumb = document.createElement("span");
  track.appendChild(thumb);
  btn.appendChild(track);

  const apply = () => {
    const on = isOn();
    track.className = TRACK_BASE + " border" + (on ? " bg-accent border-accent" : " bg-white/5 border-line");
    thumb.className = THUMB_BASE + (on ? " translate-x-4" : " translate-x-0 bg-text-faint");
    btn.setAttribute("aria-checked", String(on));
  };
  btn.addEventListener("click", () => {
    setOn(!isOn());
    apply();
    onChange?.();
  });
  apply();
  return btn;
}
