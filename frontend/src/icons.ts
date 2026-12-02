const NS = "http://www.w3.org/2000/svg";

function svg(paths: string[], viewBox = "0 0 16 16", size = 12): SVGSVGElement {
  const el = document.createElementNS(NS, "svg");
  el.setAttribute("viewBox", viewBox);
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  el.setAttribute("fill", "none");
  el.setAttribute("stroke", "currentColor");
  el.setAttribute("stroke-width", "2");
  el.setAttribute("stroke-linecap", "round");
  el.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    el.appendChild(p);
  }
  return el;
}

export function iconClose(): SVGSVGElement {
  return svg(["M4 4l8 8", "M12 4l-8 8"]);
}

export function iconPlus(): SVGSVGElement {
  return svg(["M8 3v10", "M3 8h10"]);
}

export function iconMinus(): SVGSVGElement {
  return svg(["M3 8h10"]);
}

export function iconCheckCircle(): SVGSVGElement {
  return svg(["M6 10l2.5 2.5L14 7", "M10 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16z"], "0 0 20 20", 32);
}

export function iconRefresh(): SVGSVGElement {
  return svg(["M23 4v6h-6", "M20.49 15a9 9 0 1 1-2.12-9.36L23 10"], "0 0 24 24", 12);
}

export function iconPlay(): SVGSVGElement {
  const el = document.createElementNS(NS, "svg");
  el.setAttribute("viewBox", "0 0 16 16");
  el.setAttribute("width", "12");
  el.setAttribute("height", "12");
  el.setAttribute("fill", "currentColor");
  el.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", "M4 3l9 5-9 5V3z");
  el.appendChild(p);
  return el;
}

export function iconUndo(): SVGSVGElement {
  return svg(["M6 3L3 6l3 3", "M3 6h6.5a3.5 3.5 0 0 1 0 7H6"], "0 0 16 16", 16);
}

/** Bottom tab bar and mobile menu icons: drawn on the same 16-unit grid, shown at 20px. */
const NAV_ICON_SIZE = 20;

export function iconFeed(): SVGSVGElement {
  return svg(["M3 3.5h10", "M3 8h10", "M3 12.5h6"], undefined, NAV_ICON_SIZE);
}

export function iconBookmark(): SVGSVGElement {
  return svg(["M4.5 2.5h7v11L8 10.5l-3.5 3z"], undefined, NAV_ICON_SIZE);
}

export function iconFilm(): SVGSVGElement {
  return svg(["M2.5 3.5h11v9h-11z", "M2.5 6.5h11", "M5.5 3.5v3", "M10.5 3.5v3"], undefined, NAV_ICON_SIZE);
}

export function iconPerson(): SVGSVGElement {
  return svg(["M8 2.5a2.75 2.75 0 1 1 0 5.5a2.75 2.75 0 1 1 0-5.5z", "M3 13.5c.6-2.4 2.6-3.75 5-3.75s4.4 1.35 5 3.75"], undefined, NAV_ICON_SIZE);
}

export function iconBuilding(): SVGSVGElement {
  return svg(["M3.5 13.5v-10h6v10", "M9.5 6.5h3v7", "M2 13.5h12", "M5.5 6h2", "M5.5 9h2"], undefined, NAV_ICON_SIZE);
}

export function iconChart(): SVGSVGElement {
  return svg(["M3 13.5v-4", "M8 13.5v-10", "M13 13.5v-7"], undefined, NAV_ICON_SIZE);
}

export function iconMenu(): SVGSVGElement {
  return svg(["M2.5 4h11", "M2.5 8h11", "M2.5 12h11"], undefined, NAV_ICON_SIZE);
}
