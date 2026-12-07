import { api } from "../api.js";
import { renderBrandingPanel } from "../components/BrandingPanel.js";
import { renderThemePanel } from "../components/ThemePanel.js";
import {
  GENDERS,
  getShownGenders,
  setGenderShown,
  getHideGayScenes,
  setHideGayScenes,
  getHideLesbianScenes,
  setHideLesbianScenes,
  getHideStraightScenes,
  setHideStraightScenes,
} from "../genderPrefs.js";
import { renderExcludeTagsPanel } from "../components/ExcludeTagsPanel.js";
import { renderAboutPanel } from "../components/AboutPanel.js";
import { renderPreferencePanel } from "../components/PreferencePanel.js";

function statusPill(ok: boolean | null): HTMLElement {
  const pill = document.createElement("span");
  pill.className = "flex items-center gap-1.5 text-xs font-medium shrink-0";
  const dot = document.createElement("span");
  const label = document.createElement("span");
  pill.appendChild(dot);
  pill.appendChild(label);
  setStatusPill(pill, ok);
  return pill;
}

/** `undefined` while the connection test is still running. */
function statusKind(ok: boolean | null | undefined): "checking" | "unknown" | "connected" | "offline" {
  if (ok === undefined) return "checking";
  if (ok === null) return "unknown";
  return ok ? "connected" : "offline";
}

function setStatusPill(pill: HTMLElement, ok: boolean | null | undefined): void {
  const dot = pill.children[0] as HTMLElement;
  const label = pill.children[1] as HTMLElement;
  const kind = statusKind(ok);
  const dotColor = { checking: "bg-text-faint", unknown: "bg-text-faint", connected: "bg-success", offline: "bg-danger" }[kind];
  const textColor = { checking: "text-text-faint", unknown: "text-text-faint", connected: "text-success", offline: "text-danger" }[kind];
  const text = { checking: "Checking…", unknown: "Unknown", connected: "Connected", offline: "Offline" }[kind];
  dot.className = `inline-block w-[7px] h-[7px] rounded-full shrink-0 ${dotColor}`;
  label.className = textColor;
  label.textContent = text;
}

const SECRET_HINT = "Encrypted at rest and never sent back to the browser. Leave blank to keep the current value.";

function fieldRow(label: string, opts: { type?: string; value?: string; placeholder?: string } = {}): { row: HTMLElement; input: HTMLInputElement } {
  const row = document.createElement("label");
  row.className = "SettingsField";
  const span = document.createElement("span");
  span.textContent = label;
  const input = document.createElement("input");
  input.type = opts.type ?? "text";
  input.value = opts.value ?? "";
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.type === "password") input.title = SECRET_HINT;
  row.appendChild(span);
  row.appendChild(input);
  return { row, input };
}

function section(title: string, subtitle: string): { section: HTMLElement; body: HTMLElement; pill: HTMLElement; note: HTMLElement } {
  const el = document.createElement("section");
  el.className = "p-4 sm:p-5 flex flex-col gap-3";
  const header = document.createElement("div");
  header.className = "flex flex-wrap items-start justify-between gap-3";
  const titleBlock = document.createElement("div");
  const h = document.createElement("h3");
  h.className = "m-0 text-sm font-semibold";
  h.textContent = title;
  const sub = document.createElement("p");
  sub.className = "m-0 mt-0.5 text-xs text-muted";
  sub.textContent = subtitle;
  titleBlock.appendChild(h);
  titleBlock.appendChild(sub);
  const statusBlock = document.createElement("div");
  statusBlock.className = "flex flex-col items-end gap-1";
  const pill = statusPill(null);
  const note = document.createElement("span");
  note.className = "text-xs text-amber";
  statusBlock.appendChild(pill);
  statusBlock.appendChild(note);
  header.appendChild(titleBlock);
  header.appendChild(statusBlock);
  const body = document.createElement("div");
  body.className = "flex flex-col gap-2";
  el.appendChild(header);
  el.appendChild(body);
  return { section: el, body, pill, note };
}

interface SettingsPage {
  id: string;
  group: string;
  label: string;
  el: HTMLElement;
  saves: boolean;
}

const SAVED_PAGE_KEY = "settingsPage";

function renderNav(nav: HTMLElement, pages: SettingsPage[], saveBar: HTMLElement): void {
  const navButtons = new Map<string, HTMLButtonElement>();
  // Phones pick the page from a menu; from `md` up the pages are listed down the side.
  const picker = document.createElement("select");
  picker.className = "md:hidden w-full text-sm px-3 py-2";
  picker.setAttribute("aria-label", "Settings page");
  picker.addEventListener("change", () => showPage(picker.value));
  const sideList = document.createElement("div");
  sideList.className = "hidden md:flex flex-col gap-6";
  nav.append(picker, sideList);
  function showPage(id: string) {
    const target = pages.find((pg) => pg.id === id) ?? pages[0];
    for (const pg of pages) pg.el.hidden = pg !== target;
    saveBar.hidden = !target.saves;
    for (const [bid, b] of navButtons) {
      const on = bid === target.id;
      // Labels start where the navbar's app name does (22px logo + 8px gap); the selected page gets an accent bar in that gutter.
      b.className =
        "relative text-left text-sm pl-[30px] pr-3 py-1.5 rounded transition-colors " +
        "before:absolute before:left-3 before:top-2 before:bottom-2 before:w-[3px] before:rounded-full before:content-[''] " +
        (on ? "bg-surface-2 text-text font-medium before:bg-accent" : "text-text/80 hover:text-text hover:bg-surface-2/60 before:bg-transparent");
      b.setAttribute("aria-current", on ? "page" : "false");
    }
    picker.value = target.id;
    localStorage.setItem(SAVED_PAGE_KEY, target.id);
  }
  for (const group of new Set(pages.map((pg) => pg.group))) {
    const heading = document.createElement("div");
    // Headings sit out at the logo's edge, apart from the indented pages, so they don't read as one.
    heading.className = "select-none text-[11px] font-semibold uppercase tracking-wider text-text-faint border-b border-line pb-1.5 mb-1.5";
    heading.setAttribute("role", "heading");
    heading.setAttribute("aria-level", "3");
    heading.textContent = group;
    const list = document.createElement("div");
    list.className = "flex flex-col gap-0.5";
    const optgroup = document.createElement("optgroup");
    optgroup.label = group;
    picker.appendChild(optgroup);
    for (const pg of pages.filter((p) => p.group === group)) {
      optgroup.appendChild(new Option(pg.label, pg.id));
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = pg.label;
      b.addEventListener("click", () => showPage(pg.id));
      navButtons.set(pg.id, b);
      list.appendChild(b);
    }
    const block = document.createElement("div");
    block.append(heading, list);
    sideList.appendChild(block);
  }
  showPage(localStorage.getItem(SAVED_PAGE_KEY) ?? pages[0].id);
}

export function renderSettingsView(): HTMLElement {
  const container = document.createElement("div");
  container.className = "flex flex-col gap-4 md:flex-row md:gap-8 md:items-start";
  container.dataset.ss = "settings";
  const loading = document.createElement("p");
  loading.className = "text-muted text-sm";
  loading.textContent = "Loading…";
  container.appendChild(loading);

  async function render() {
    // Started alongside the page's own requests so the scorer toggles don't wait for them first.
    const preference = api.preferenceScoring();
    preference.catch(() => {});
    // The connection test talks to every upstream, so the page is drawn first and the pills fill in after.
    const test = api.testSettings();
    test.catch(() => {});
    const [cfg, settings] = await Promise.all([api.getConfig(), api.settings()]);
    container.innerHTML = "";

    const nav = document.createElement("nav");
    nav.className = "w-full md:w-52 shrink-0 md:sticky md:top-16 lg:top-4";
    const content = document.createElement("div");
    content.className = "flex-1 min-w-0 flex flex-col gap-4";
    container.append(nav, content);

    const pages: SettingsPage[] = [];
    /** Forms stay a readable width; `wide` pages (charts, long lists) lay out in columns on desktop. */
    const WIDE_PAGES = new Set(["preference", "exclude", "about"]);
    function addPage(group: string, id: string, label: string, el: HTMLElement, saves: boolean) {
      el.classList.add("bg-surface", "border", "border-line", "rounded-lg", "w-full", WIDE_PAGES.has(id) ? "max-w-7xl" : "max-w-2xl");
      pages.push({ id, group, label, el, saves });
      content.appendChild(el);
    }

    let dirty = false;
    function markDirty() {
      if (dirty) return;
      dirty = true;
      saveBtn.disabled = false;
      bottomNote.textContent = "Unsaved changes";
    }

    const stashdbS = section("StashDB", "Scene & performer metadata.");
    setStatusPill(stashdbS.pill, undefined);
    const stashdbUrl = fieldRow("URL", { value: cfg.stashdbUrl });
    const stashdbKey = fieldRow("API Key", { type: "password", placeholder: cfg.stashdbApiKeySet ? "(unchanged)" : "not set" });
    stashdbS.body.appendChild(stashdbUrl.row);
    stashdbS.body.appendChild(stashdbKey.row);
    addPage("Connections", "stashdb", "StashDB", stashdbS.section, true);

    const stashS = section("Local Stash", "Checks your library.");
    setStatusPill(stashS.pill, undefined);
    if (!settings.localStashConfigured) stashS.note.textContent = "not configured";
    const stashGqlUrl = fieldRow("GraphQL URL", { value: cfg.localStashUrl, placeholder: "http://localhost:9999/graphql" });
    stashGqlUrl.input.title = "Used to connect and query your library — can be a remote/tunneled address.";
    const stashRootUrl = fieldRow("Playback URL", { value: cfg.localStashRootUrl, placeholder: "http://localhost:9999" });
    stashRootUrl.input.title = "Used to open scenes in your browser. Can differ from the GraphQL URL — e.g. localhost:9999 for playback even if you connect through a remote host.";
    const stashKey = fieldRow("API Key", { type: "password", placeholder: cfg.localStashApiKeySet ? "(unchanged)" : "not set" });
    stashS.body.appendChild(stashGqlUrl.row);
    stashS.body.appendChild(stashRootUrl.row);
    stashS.body.appendChild(stashKey.row);
    addPage("Connections", "stash", "Local Stash", stashS.section, true);

    const whisparrS = section("Whisparr", "Auto-downloads monitored scenes. Requires Whisparr v3 (Eros).");
    setStatusPill(whisparrS.pill, undefined);
    void test.then(
      (t) => {
        setStatusPill(stashdbS.pill, t.stashdb);
        setStatusPill(stashS.pill, t.localStash);
        setStatusPill(whisparrS.pill, t.whisparr);
      },
      () => [stashdbS, stashS, whisparrS].forEach((x) => setStatusPill(x.pill, null)),
    );
    if (!settings.whisparrConfigured) whisparrS.note.textContent = "not configured";
    else if (!settings.whisparrFullyConfigured) whisparrS.note.textContent = "missing root folder / quality profile";
    const whisparrUrl = fieldRow("Base URL", { value: cfg.whisparrBaseUrl, placeholder: "http://localhost:6969" });
    const whisparrKey = fieldRow("API Key", { type: "password", placeholder: cfg.whisparrApiKeySet ? "(unchanged)" : "not set" });
    whisparrS.body.appendChild(whisparrUrl.row);
    whisparrS.body.appendChild(whisparrKey.row);

    const rootFolderRow = document.createElement("label");
    rootFolderRow.className = "SettingsField";
    const rootFolderSpan = document.createElement("span");
    rootFolderSpan.textContent = "Root folder";
    const rootFolderSelect = document.createElement("select");
    const rootFolderManual = document.createElement("input");
    rootFolderManual.value = cfg.whisparrRootFolderPath;
    rootFolderManual.placeholder = "/data";
    rootFolderRow.appendChild(rootFolderSpan);
    rootFolderRow.appendChild(rootFolderManual);
    whisparrS.body.appendChild(rootFolderRow);

    const qualityRow = document.createElement("label");
    qualityRow.className = "SettingsField";
    const qualitySpan = document.createElement("span");
    qualitySpan.textContent = "Quality profile";
    const qualityManual = document.createElement("input");
    qualityManual.type = "number";
    qualityManual.value = cfg.whisparrQualityProfileId != null ? String(cfg.whisparrQualityProfileId) : "";
    qualityManual.placeholder = "1";
    qualityRow.appendChild(qualitySpan);
    qualityRow.appendChild(qualityManual);
    whisparrS.body.appendChild(qualityRow);

    const loadOptionsBtn = document.createElement("button");
    loadOptionsBtn.type = "button";
    loadOptionsBtn.className = "bg-black/20 text-text hover:bg-white/10 rounded px-2.5 py-1.5 text-xs self-start transition";
    loadOptionsBtn.textContent = "Load from Whisparr…";
    loadOptionsBtn.addEventListener("click", async () => {
      try {
        const options = await api.whisparrOptions();
        rootFolderManual.replaceWith(rootFolderSelect);
        rootFolderSelect.innerHTML = "";
        for (const rf of options.rootFolders) {
          const opt = document.createElement("option");
          opt.value = rf.path;
          opt.textContent = rf.path;
          if (rf.path === cfg.whisparrRootFolderPath) opt.selected = true;
          rootFolderSelect.appendChild(opt);
        }
        const qualitySelect = document.createElement("select");
        for (const qp of options.qualityProfiles) {
          const opt = document.createElement("option");
          opt.value = String(qp.id);
          opt.textContent = qp.name;
          if (qp.id === cfg.whisparrQualityProfileId) opt.selected = true;
          qualitySelect.appendChild(opt);
        }
        qualityManual.replaceWith(qualitySelect);
        rootFolderSelect.addEventListener("change", markDirty);
        qualitySelect.addEventListener("change", markDirty);
        markDirty();
      } catch (err) {
        alert(`Couldn't load Whisparr options: ${(err as Error).message}. Save the base URL/API key first.`);
      }
    });
    whisparrS.body.appendChild(loadOptionsBtn);
    addPage("Connections", "whisparr", "Whisparr", whisparrS.section, true);

    const headersS = section("Custom headers", "Sent with every Stash/Whisparr request, e.g. for an auth proxy.");
    headersS.pill.remove();
    const headerRows = document.createElement("div");
    headerRows.className = "flex flex-col gap-2";
    function addHeaderRow(name = "", saved = false) {
      const row = document.createElement("div");
      row.className = "flex gap-2 items-center";
      const nameIn = document.createElement("input");
      nameIn.className = "flex-1 min-w-0 text-xs px-2 py-1";
      nameIn.placeholder = "Header name";
      nameIn.value = name;
      nameIn.setAttribute("aria-label", "Header name");
      const valueIn = document.createElement("input");
      valueIn.type = "password";
      valueIn.className = "flex-1 min-w-0 text-xs px-2 py-1";
      valueIn.placeholder = saved ? "(unchanged)" : "Secret";
      valueIn.title = SECRET_HINT;
      valueIn.setAttribute("aria-label", "Header value");
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "text-muted hover:text-text px-1.5 text-sm";
      remove.textContent = "×";
      remove.setAttribute("aria-label", "Remove header");
      remove.addEventListener("click", () => {
        row.remove();
        markDirty();
      });
      for (const el of [nameIn, valueIn]) el.addEventListener("input", markDirty);
      row.append(nameIn, valueIn, remove);
      headerRows.appendChild(row);
    }
    const readHeaderRows = () =>
      [...headerRows.children].map((row) => {
        const [n, v] = row.querySelectorAll("input");
        return { name: n.value.trim(), value: v.value, row };
      }).filter((h) => h.name || h.value);
    for (const n of cfg.extraHeaderNames) addHeaderRow(n, true);
    if (!cfg.extraHeaderNames.length) addHeaderRow();
    const addHeaderBtn = document.createElement("button");
    addHeaderBtn.type = "button";
    addHeaderBtn.className = "bg-black/20 text-text hover:bg-white/10 rounded px-2.5 py-1.5 text-xs self-start transition";
    addHeaderBtn.textContent = "Add another";
    addHeaderBtn.addEventListener("click", () => addHeaderRow());
    headersS.body.append(headerRows, addHeaderBtn);
    addPage("Connections", "headers", "Custom headers", headersS.section, true);

    const authS = section("Authentication", "Require a login to use this app.");
    authS.pill.remove();
    const modeRow = document.createElement("label");
    modeRow.className = "SettingsField";
    const modeLabel = document.createElement("span");
    modeLabel.textContent = "Mode";
    const modeSel = document.createElement("select");
    for (const [v, t] of [["off", "Off"], ["local", "Username & password"], ["oidc", "OIDC (SSO)"]]) {
      modeSel.appendChild(new Option(t, v, false, v === cfg.authMode));
    }
    modeRow.append(modeLabel, modeSel);
    const authUser = fieldRow("Username", { value: cfg.authUsername });
    const authPass = fieldRow("Password", { type: "password", placeholder: cfg.authPasswordSet ? "(unchanged)" : "not set" });
    const oidcIssuer = fieldRow("Issuer URL", { value: cfg.oidcIssuer, placeholder: "https://auth.example.com/realms/main" });
    const oidcId = fieldRow("Client ID", { value: cfg.oidcClientId });
    const oidcSecret = fieldRow("Client Secret", { type: "password", placeholder: cfg.oidcClientSecretSet ? "(unchanged)" : "not set" });
    const oidcAllowed = fieldRow("Allowed email / sub", { value: cfg.oidcAllowed, placeholder: "blank = anyone the provider authenticates" });
    const oidcHint = document.createElement("p");
    oidcHint.className = "m-0 text-xs text-muted";
    oidcHint.append(
      "Add this as an allowed redirect URI in your OIDC provider (not here) — it must match exactly: ",
    );
    const oidcUri = document.createElement("code");
    oidcUri.className = "text-text break-all select-all";
    oidcUri.textContent = `${location.origin}/api/auth/oidc/callback`;
    oidcHint.appendChild(oidcUri);
    const localRows = [authUser.row, authPass.row];
    const oidcRows = [oidcIssuer.row, oidcId.row, oidcSecret.row, oidcAllowed.row, oidcHint];
    authS.body.append(modeRow, ...localRows, ...oidcRows);
    const syncAuthRows = () => {
      localRows.forEach((r) => (r.hidden = modeSel.value !== "local"));
      oidcRows.forEach((r) => (r.hidden = modeSel.value !== "oidc"));
    };
    modeSel.addEventListener("change", syncAuthRows);
    syncAuthRows();
    addPage("System", "auth", "Authentication", authS.section, true);

    const backupPanel = document.createElement("div");
    backupPanel.className = "bg-surface border border-line rounded-lg p-4 sm:p-5 flex flex-col gap-3";
    const backupTitle = document.createElement("h3");
    backupTitle.className = "m-0 text-sm font-semibold";
    backupTitle.textContent = "Backup";
    const backupHint = document.createElement("p");
    backupHint.className = "m-0 text-xs text-muted";
    backupHint.textContent =
      "Downloads your saved filters, exclude tags and settings. Skipped scenes live in Whisparr (tagged scout-skip), so back that up too. Stored API keys are encrypted with data/.secret-key, which is not included: restoring on this install keeps them, restoring elsewhere means re-entering them. To restore, stop the container, replace data/app.db, and start it again.";
    const backupBtn = document.createElement("button");
    backupBtn.type = "button";
    backupBtn.className = "bg-black/20 text-text hover:bg-white/10 rounded px-2.5 py-1.5 text-xs self-start transition disabled:opacity-40";
    backupBtn.textContent = "Export backup";
    const backupNote = document.createElement("p");
    backupNote.className = "m-0 text-xs text-amber";
    backupBtn.addEventListener("click", async () => {
      backupBtn.disabled = true;
      backupBtn.textContent = "Exporting…";
      backupNote.textContent = "";
      try {
        await api.downloadBackup();
      } catch (err) {
        backupNote.textContent = (err as Error).message;
      } finally {
        backupBtn.disabled = false;
        backupBtn.textContent = "Export backup";
      }
    });
    backupPanel.append(backupTitle, backupHint, backupBtn, backupNote);
    addPage("System", "backup", "Backup", backupPanel, false);
    addPage("System", "about", "Version & changelog", renderAboutPanel(), false);

    pages.forEach((pg) => pg.el.querySelectorAll("input, select, textarea").forEach((input) => {
      input.addEventListener("input", markDirty);
      input.addEventListener("change", markDirty);
    }));

    // Added after the dirty-tracking above: Branding has its own Save button.
    addPage("System", "branding", "Branding", renderBrandingPanel(), false);
    addPage("System", "theme", "Theme", renderThemePanel(), false);

    const gendersPanel = document.createElement("div");
    gendersPanel.className = "bg-surface border border-line rounded-lg p-4 sm:p-5 flex flex-col gap-3";
    const gendersTitle = document.createElement("h3");
    gendersTitle.className = "m-0 text-sm font-semibold";
    gendersTitle.textContent = "Genders on Cards";
    gendersTitle.title = "A performer with no gender recorded always shows, regardless of these.";
    gendersPanel.appendChild(gendersTitle);
    const gendersGrid = document.createElement("div");
    gendersGrid.className = "grid grid-cols-2 sm:grid-cols-3 gap-2";
    const shown = getShownGenders();
    for (const g of GENDERS) {
      const row = document.createElement("label");
      row.className = "flex items-center gap-2 text-sm";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = shown.has(g.id);
      checkbox.addEventListener("change", () => setGenderShown(g.id, checkbox.checked));
      const text = document.createElement("span");
      text.textContent = g.label;
      row.appendChild(checkbox);
      row.appendChild(text);
      gendersGrid.appendChild(row);
    }
    gendersPanel.appendChild(gendersGrid);
    addPage("Browsing", "genders", "Genders on Cards", gendersPanel, false);

    const sceneFilterPanel = document.createElement("div");
    sceneFilterPanel.className = "bg-surface border border-line rounded-lg p-4 sm:p-5 flex flex-col gap-3";
    const sfTitle = document.createElement("h3");
    sfTitle.className = "m-0 text-sm font-semibold";
    sfTitle.textContent = "Hide Scenes by Gender";
    sceneFilterPanel.appendChild(sfTitle);
    const sfRow = document.createElement("div");
    sfRow.className = "flex flex-wrap gap-4";
    for (const [label, get, set] of [
      ["Gay", getHideGayScenes, setHideGayScenes],
      ["Lesbian", getHideLesbianScenes, setHideLesbianScenes],
      ["Straight", getHideStraightScenes, setHideStraightScenes],
    ] as const) {
      const row = document.createElement("label");
      row.className = "flex items-center gap-2 text-sm";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = get();
      checkbox.addEventListener("change", () => set(checkbox.checked));
      const text = document.createElement("span");
      text.textContent = label;
      row.appendChild(checkbox);
      row.appendChild(text);
      sfRow.appendChild(row);
    }
    sceneFilterPanel.appendChild(sfRow);
    addPage("Browsing", "hide", "Hide Scenes by Gender", sceneFilterPanel, false);

    addPage("Browsing", "preference", "Preference Scorer", renderPreferencePanel(preference), false);

    const excludePanel = document.createElement("div");
    excludePanel.className = "bg-surface border border-line rounded-lg p-4 sm:p-5 flex flex-col gap-3";
    const excludeTitle = document.createElement("h3");
    excludeTitle.className = "m-0 text-sm font-semibold";
    excludeTitle.textContent = "Global Exclusion Filters";
    const excludeHint = document.createElement("p");
    excludeHint.className = "m-0 text-xs text-muted";
    excludeHint.textContent = "Scenes with these tags are hidden everywhere: Scenes, Charts and the Feed. One list instead of the same exclude on every saved filter.";
    excludePanel.append(excludeTitle, excludeHint);
    addPage("Browsing", "exclude", "Global Exclusion Filters", excludePanel, false);
    void renderExcludeTagsPanel().then((p) => excludePanel.appendChild(p));

    const saveBar = document.createElement("div");
    saveBar.className = "flex flex-wrap items-center justify-between gap-2 w-full max-w-2xl";
    const bottomNote = document.createElement("span");
    bottomNote.className = "text-xs text-muted";
    const saveBtn = document.createElement("button");
    saveBtn.className = "bg-accent text-on-accent rounded px-4 py-2 text-sm font-medium hover:brightness-110 shrink-0 max-sm:flex-1 transition disabled:opacity-40 disabled:cursor-default disabled:hover:brightness-100";
    saveBtn.textContent = "Save changes";
    saveBtn.disabled = true;
    saveBar.appendChild(bottomNote);
    saveBar.appendChild(saveBtn);
    content.appendChild(saveBar);

    renderNav(nav, pages, saveBar);

    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving…";
      const rootFolderPath = (rootFolderRow.querySelector("select, input") as HTMLSelectElement | HTMLInputElement).value;
      const qualityProfileId = (qualityRow.querySelector("select, input") as HTMLSelectElement | HTMLInputElement).value;
      try {
      await api.updateConfig({
        authMode: modeSel.value,
        authUsername: authUser.input.value,
        authPassword: authPass.input.value,
        oidcIssuer: oidcIssuer.input.value,
        oidcClientId: oidcId.input.value,
        oidcClientSecret: oidcSecret.input.value,
        oidcAllowed: oidcAllowed.input.value,
        stashdbUrl: stashdbUrl.input.value,
        stashdbApiKey: stashdbKey.input.value,
        localStashUrl: stashGqlUrl.input.value,
        localStashRootUrl: stashRootUrl.input.value,
        localStashApiKey: stashKey.input.value,
        whisparrBaseUrl: whisparrUrl.input.value,
        whisparrApiKey: whisparrKey.input.value,
        whisparrRootFolderPath: rootFolderPath,
        whisparrQualityProfileId: qualityProfileId ? Number(qualityProfileId) : null,
        extraHeaders: readHeaderRows().map(({ name, value }) => ({ name, value })),
      });
      } catch (err) {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save changes";
        bottomNote.textContent = (err as Error).message;
        return;
      }
      authPass.input.value = "";
      oidcSecret.input.value = "";
      stashdbKey.input.value = "";
      stashKey.input.value = "";
      whisparrKey.input.value = "";
      for (const { row } of readHeaderRows()) {
        const v = row.querySelectorAll("input")[1];
        v.value = "";
        v.placeholder = "(unchanged)";
      }
      dirty = false;
      saveBtn.textContent = "Save changes";
      bottomNote.textContent = "Saved ✓";

      const [s, t] = await Promise.all([api.settings(), api.testSettings()]);
      setStatusPill(stashdbS.pill, t.stashdb);
      setStatusPill(stashS.pill, t.localStash);
      setStatusPill(whisparrS.pill, t.whisparr);
      stashS.note.textContent = s.localStashConfigured ? "" : "not configured";
      let whisparrNote = "";
      if (!s.whisparrConfigured) whisparrNote = "not configured";
      else if (!s.whisparrFullyConfigured) whisparrNote = "missing root folder / quality profile";
      whisparrS.note.textContent = whisparrNote;
    });
  }

  void render();
  return container;
}
