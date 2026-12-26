export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

const ICONS = {
  restart: "M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  soundOn: "M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12",
  soundOff: "M4 9v6h4l5 4V5L8 9zM17 9l5 6M22 9l-5 6",
  play: "M7 4.5v15l12-7.5z",
  bin: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  close: "M6 6l12 12M18 6 6 18",
  pencil: "M4 20l1-5L16 4l4 4L9 19zM13.5 6.5l4 4",
  star: "M12 3.500l2.600 5.400 5.900.8-4.300 4.100 1 5.900-5.200-2.800-5.200 2.800 1-5.900L3.500 9.700l5.900-.8z",
  plus: "M12 5v14M5 12h14",
  down: "M5 9l7 7 7-7",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z",
  turn: "M20.5 9c-1-2.300-4.500-4-8.500-4-5 0-9 2.600-9 5.800 0 2.700 3 5 7 5.600M13 13l-3 3.500 3.500 3M20.500 13c-.8 1.300-2.200 2.300-4 2.900",
};

export function icon(name: keyof typeof ICONS): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("class", "i");
  s.setAttribute("aria-hidden", "true");
  p.setAttribute("d", ICONS[name]);
  s.append(p);
  return s;
}

/** A button that is only an icon: the label is for tooltips and screen readers. */
export function iconButton(name: keyof typeof ICONS, label: string, onclick: () => void, className = ""): HTMLButtonElement {
  return el("button", { type: "button", className: `icon ${className}`, title: label, ariaLabel: label, onclick }, icon(name));
}

/** localStorage, which throws in some private modes. */
export const store = {
  get(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, v: string) { try { localStorage.setItem(key, v); } catch { /* not remembered, then */ } },
};
