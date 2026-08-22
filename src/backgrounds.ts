// Fondos de tarjeta. El backend no guarda este dato, así que la elección
// se persiste en localStorage (id de perfil → id de fondo).
export interface CardBg {
  id: string;
  css: string;
}

export const CARD_BACKGROUNDS: CardBg[] = [
  { id: "slate", css: "linear-gradient(120deg, #232332 0%, #1a1a20 70%)" },
  { id: "steel", css: "linear-gradient(120deg, #1e2430 0%, #171a20 70%)" },
  { id: "violet", css: "linear-gradient(120deg, #2a2233 0%, #1c1822 70%)" },
  { id: "wine", css: "linear-gradient(120deg, #2b1c22 0%, #1f161a 70%)" },
  { id: "moss", css: "linear-gradient(120deg, #1c2a26 0%, #16201c 70%)" },
  { id: "umber", css: "linear-gradient(120deg, #2e2620 0%, #201b17 70%)" },
  { id: "abyss", css: "linear-gradient(120deg, #202c33 0%, #171f24 70%)" },
  { id: "orchid", css: "linear-gradient(120deg, #2d1e2c 0%, #1f1620 70%)" },
  { id: "indigo", css: "linear-gradient(120deg, #252533 0%, #1a1a24 70%)" },
  { id: "plum", css: "linear-gradient(120deg, #29222b 0%, #1c171e 70%)" },
  { id: "teal", css: "linear-gradient(120deg, #1f2b2b 0%, #171f1f 70%)" },
];

// Un color elegido por el usuario se guarda como hex ("#rrggbb") y se
// convierte al mismo degradado oscuro que los presets: mismo tono,
// luminosidad de tarjeta, para no romper la estética.
function mixToCardBase(hex: string, weight: number): string {
  const base = [0x13, 0x13, 0x18];
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#1a1a20";
  const rgb = [0, 1, 2].map((i) => parseInt(m[1].slice(i * 2, i * 2 + 2), 16));
  const out = rgb.map((c, i) => Math.round(c * weight + base[i] * (1 - weight)));
  return "#" + out.map((c) => c.toString(16).padStart(2, "0")).join("");
}

export function customBg(hex: string): CardBg {
  return {
    id: hex,
    css: `linear-gradient(120deg, ${mixToCardBase(hex, 0.42)} 0%, ${mixToCardBase(hex, 0.22)} 70%)`,
  };
}

export function resolveBg(id: string | null | undefined): CardBg {
  if (id && id.startsWith("#")) return customBg(id);
  return CARD_BACKGROUNDS.find((b) => b.id === id) ?? CARD_BACKGROUNDS[0];
}

const STORAGE_KEY = "card-backgrounds";

function loadMap(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export function setProfileBackground(profileId: string, bgId: string) {
  const map = loadMap();
  map[profileId] = bgId;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
}

export function getProfileBackground(profileId: string): CardBg {
  const map = loadMap();
  const stored = map[profileId];
  if (stored) {
    if (stored.startsWith("#")) return customBg(stored);
    const found = CARD_BACKGROUNDS.find((b) => b.id === stored);
    if (found) return found;
  }
  // Sin elección guardada: fondo estable derivado del id.
  let hash = 0;
  for (let i = 0; i < profileId.length; i++) {
    hash = (hash * 31 + profileId.charCodeAt(i)) >>> 0;
  }
  return CARD_BACKGROUNDS[hash % CARD_BACKGROUNDS.length];
}
