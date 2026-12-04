import { api } from "../api.js";
import { branding, setBranding } from "../branding.js";

const MAX_BYTES = 256 * 1024;
const ACCEPT = "image/png,image/svg+xml,image/webp,image/jpeg,image/gif,image/x-icon,image/vnd.microsoft.icon,.ico";
const SMALL_BTN = "bg-black/20 text-text hover:bg-white/10 rounded px-2.5 py-1.5 text-xs transition disabled:opacity-40";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("could not read the file"));
    reader.readAsDataURL(file);
  });
}

/**
 * One image setting: a preview, a file picker and a reset button.
 * `value()` is undefined while unchanged, null after a reset, or the new image as a data: URL.
 */
function imageRow(label: string, hint: string, currentUrl: string | null, defaultUrl: string, onChange: () => void, report: (msg: string) => void) {
  const row = el("div", "SettingsField");
  const span = el("span", "", label);
  const controls = el("div", "flex flex-wrap items-center gap-2");
  const preview = el("img", "h-8 w-8 rounded-sm bg-black/20 object-contain p-0.5");
  preview.alt = "";
  const picker = el("input", "hidden");
  picker.type = "file";
  picker.accept = ACCEPT;
  const choose = el("button", SMALL_BTN, "Upload…");
  choose.type = "button";
  const reset = el("button", SMALL_BTN, "Use default");
  reset.type = "button";
  const note = el("span", "text-xs text-muted", hint);
  controls.append(preview, choose, reset, picker, note);
  row.append(span, controls);

  let value: string | null | undefined;
  function show(url: string | null) {
    preview.src = url ?? defaultUrl;
    reset.disabled = url === null;
  }
  show(currentUrl);

  choose.addEventListener("click", () => picker.click());
  picker.addEventListener("change", async () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    if (file.size > MAX_BYTES) return report(`${label} is ${Math.ceil(file.size / 1024)} KB; the limit is ${MAX_BYTES / 1024} KB.`);
    try {
      value = await readAsDataUrl(file);
    } catch (err) {
      return report((err as Error).message);
    }
    show(value);
    onChange();
  });
  reset.addEventListener("click", () => {
    value = null;
    show(null);
    onChange();
  });

  return {
    row,
    value: () => value,
    saved: (url: string | null) => {
      value = undefined;
      show(url);
    },
  };
}

/** Settings > Branding: the app's name, navbar/login logo and browser-tab icon. Saves on its own. */
export function renderBrandingPanel(): HTMLElement {
  const panel = el("div", "p-4 sm:p-5 flex flex-col gap-3");
  const title = el("h3", "m-0 text-sm font-semibold", "Branding");
  const hint = el(
    "p",
    "m-0 text-xs text-muted",
    "Your own name, logo and browser-tab icon. They show everywhere, the login page included. Images up to 256 KB: SVG or PNG works best.",
  );

  const nameRow = el("label", "SettingsField");
  const nameInput = el("input", "");
  nameInput.maxLength = 40;
  nameInput.placeholder = "Stash Scout";
  nameInput.value = branding().customName ? branding().name : "";
  nameRow.append(el("span", "", "Name"), nameInput);

  const footer = el("div", "flex flex-wrap items-center justify-between gap-2");
  const status = el("span", "text-xs text-muted");
  const save = el("button", "bg-accent text-on-accent rounded px-4 py-2 text-sm font-medium hover:brightness-110 transition disabled:opacity-40 disabled:cursor-default disabled:hover:brightness-100", "Save branding");
  save.type = "button";
  save.disabled = true;
  footer.append(status, save);

  let nameChanged = false;
  function changed() {
    save.disabled = false;
    status.className = "text-xs text-muted";
    status.textContent = "Unsaved changes";
  }
  function report(msg: string) {
    status.className = "text-xs text-amber";
    status.textContent = msg;
  }
  nameInput.addEventListener("input", () => {
    nameChanged = true;
    changed();
  });

  const logo = imageRow("Logo", "Navbar and login page.", branding().logoUrl, "/favicon.svg", changed, report);
  const favicon = imageRow("Favicon", "Browser tab and home-screen icon.", branding().faviconUrl, "/favicon.svg", changed, report);

  save.addEventListener("click", async () => {
    save.disabled = true;
    save.textContent = "Saving…";
    try {
      const next = await api.updateBranding({
        name: nameChanged ? nameInput.value.trim() || null : undefined,
        logo: logo.value(),
        favicon: favicon.value(),
      });
      setBranding(next);
      nameChanged = false;
      logo.saved(next.logoUrl);
      favicon.saved(next.faviconUrl);
      status.className = "text-xs text-muted";
      status.textContent = "Saved. The navbar shows it after a reload.";
    } catch (err) {
      save.disabled = false;
      report((err as Error).message);
    }
    save.textContent = "Save branding";
  });

  panel.append(title, hint, nameRow, logo.row, favicon.row, footer);
  return panel;
}
