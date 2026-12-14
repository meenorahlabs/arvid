// The length of a sound file, read by the window from an audio element over the file itself (nothing is copied).
// `"unreadable"` means the window can't open it, `null` that no sensible length came.

const WAIT_MS = 10_000;

const TYPES: Record<string, string> = {
  m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", "3gp": "audio/3gpp",
  ogg: "audio/ogg", opus: "audio/ogg; codecs=opus",
};

export interface LengthDeps {
  element: () => HTMLAudioElement;
  url: (blob: Blob) => string;
  release: (url: string) => void;
}

const domDeps: LengthDeps = {
  element: () => new Audio(),
  url: (blob) => URL.createObjectURL(blob),
  release: (url) => URL.revokeObjectURL(url),
};

export function readSeconds(file: File, deps: LengthDeps = domDeps): Promise<number | "unreadable" | null> {
  const ext = file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase();
  const url = deps.url(file.slice(0, file.size, TYPES[ext] ?? ""));
  const audio = deps.element();
  return new Promise((resolve) => {
    const end = (answer: number | "unreadable" | null) => {
      clearTimeout(timer);
      deps.release(url);
      resolve(answer);
    };
    const timer = setTimeout(() => end(null), WAIT_MS);
    audio.addEventListener("loadedmetadata", () => end(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null));
    audio.addEventListener("error", () => end("unreadable"));
    audio.preload = "metadata";
    audio.src = url;
    audio.load();
  });
}
