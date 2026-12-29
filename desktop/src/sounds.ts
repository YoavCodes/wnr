import { catalogs } from "./language";

// The build supplies the original notification files as base64 by sound name.
declare const __WNR_AUDIO__: Record<string, string>;

type Store = {
  get(key: string): unknown;
  set(key: string, value: string): void;
  delete(key: string): void;
};
type SoundRequests = {
  chooseSound(): Promise<string | null>;
  readSound(request: { id: string }): Promise<{ mime: string; data: string } | null>;
};

// Match end-sound.js, including choices saved before wnr switched from
// translated strings to a stable "custom" key.
const CUSTOM_SOUND = "custom";
const BUILT_IN_SOUNDS = Object.freeze(["alarming", "beep", "clock", "tick", "trumpet", "whistle", "horns", "magic", "piano"]);
const customNames = new Set([CUSTOM_SOUND, ...Object.values(catalogs).map(c => c.custom?.trim())]);

function isCustomSound(value: unknown) {
  return typeof value === "string" && customNames.has(value.replace(/[\u2066-\u2069]/g, "").trim());
}
function normalizeSoundChoice(value: unknown, fallback: string) {
  if (isCustomSound(value)) return CUSTOM_SOUND;
  return typeof value === "string" && BUILT_IN_SOUNDS.includes(value) ? value : fallback;
}
function clipURL(data: string, mime: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; ++i) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

const slots = ["work", "rest", "all"].map(period => ({
  key: "custom-" + period + "-time-end-sound",
  input: "custom-notify-sound-" + period + "-time-end",
}));
function validId(id: unknown): id is string {
  return typeof id === "string" && /^wnr-sound:[a-f0-9]{64}$/.test(id);
}

export function createSounds(requests: SoundRequests, bundled?: Record<string, string>) {
  const builtIns = new Map<string, string>();
  const urls = new Map<string, string>();
  const loading = new Map<string, Promise<void>>();
  let active = new Set<string>();
  const redraw: Array<() => void> = [];

  // WebKitGTK's media backend can reject views: URLs. Decode each built-in
  // on first use and reuse its typed Blob URL for this document's lifetime.
  function bundledURL(name: string) {
    let url = builtIns.get(name);
    if (!url) {
      const data = (bundled ?? __WNR_AUDIO__)[name]!;
      url = clipURL(data, name === "only-one" ? "audio/wav" : "audio/mpeg");
      builtIns.set(name, url);
    }
    return url;
  }
  function builtInSoundPath(name: string) {
    return bundledURL(BUILT_IN_SOUNDS.includes(name) ? name : "tick");
  }

  // The original timer resolves its source synchronously. Preload just the
  // selected clips and release old URLs when settings change or are restored.
  async function load(id: string) {
    try {
      const clip = await requests.readSound({ id });
      if (!clip || !active.has(id)) return;
      urls.set(id, clipURL(clip.data, clip.mime));
    } catch {
      // A missing local clip (e.g. after sync) falls through to a built-in.
    }
  }
  async function refresh(store: Store) {
    active = new Set(slots.map(({ key }) => store.get(key)).filter(validId));
    for (const [id, url] of urls) {
      if (!active.has(id)) {
        URL.revokeObjectURL(url);
        urls.delete(id);
      }
    }
    await Promise.all([...active].map(id => {
      if (urls.has(id)) return;
      if (!loading.has(id)) loading.set(id, load(id).finally(() => loading.delete(id)));
      return loading.get(id);
    }));
    for (const update of redraw) update();
  }
  function resolveSoundSource(choice: unknown, customPaths: unknown[], fallback: string) {
    if (isCustomSound(choice)) {
      for (const id of customPaths || []) {
        if (validId(id) && urls.has(id)) return urls.get(id)!;
      }
      return builtInSoundPath(fallback);
    }
    return builtInSoundPath(normalizeSoundChoice(choice, fallback));
  }

  // Preserve wnr's localized labels, dropdowns and show/hide behavior. Only
  // replace the free-form path entry, which cannot work in a sandboxed view.
  function install(store: Store, translate: (key: string) => string) {
    for (const { key, input } of slots) {
      const field = document.getElementById(input);
      if (!(field instanceof HTMLInputElement)) continue;
      const choose = document.createElement("button");
      choose.type = "button";
      choose.id = input;
      choose.className = "btn btn-sm btn-outline-secondary";
      choose.title = "MP3, WAV, OGG, FLAC, M4A (≤ 8 MiB)";
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "btn btn-sm btn-link";
      reset.textContent = translate("positive-reset");
      const warning = document.createElement("small");
      warning.setAttribute("role", "alert");
      function update() {
        const id = store.get(key);
        const ready = validId(id) && urls.has(id);
        choose.textContent = (ready ? "✓ " : "") + translate("custom") + "…";
        reset.hidden = !id;
        warning.textContent = id && !ready ? " ⚠ " + choose.title : "";
      }
      choose.onclick = async () => {
        choose.disabled = reset.disabled = true;
        try {
          const id = await requests.chooseSound();
          if (!validId(id)) return;
          store.set(key, id);
          await refresh(store);
        } catch {
          warning.textContent = " ⚠ " + choose.title;
        } finally { choose.disabled = reset.disabled = false; }
      };
      reset.onclick = () => {
        store.delete(key);
        void refresh(store);
      };
      field.replaceWith(choose, reset, warning);
      redraw.push(update);
      update();
    }
  }
  return {
    endSound: { CUSTOM_SOUND, BUILT_IN_SOUNDS, isCustomSound, normalizeSoundChoice, builtInSoundPath, resolveSoundSource },
    reminderPath: () => bundledURL("only-one"),
    refresh,
    install,
  };
}
