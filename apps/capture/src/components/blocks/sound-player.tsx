// One sound file with a play button, its name, the place and the time. It is two things in a row (the round button, then
// the track) so the page puts its own parts beside them. Its words come as props, so any page can use it. One <audio>
// element plays; it stops when it goes away, when `src` changes and when `off` is set.
import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import { PauseIcon, PlayIcon } from "lucide-react";

export interface SoundPlayerWords { play: string; pause: string; place: string; noLength: string }

const pad = (n: number) => String(n).padStart(2, "0");
export function clock(total: number): string {
  const s = Math.max(0, Math.floor(total));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export function SoundPlayer({ src, title, seconds, words, off = false, control }: {
  src: string;
  title: string;
  /** The length, or null when it is not known. */
  seconds: number | null;
  words: SoundPlayerWords;
  /** Pauses the sound and disables the button. */
  off?: boolean;
  /** Gets `toggle`, so a key on the page can play and pause. */
  control?: MutableRefObject<{ toggle: () => void } | null>;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [place, setPlace] = useState(0);

  const start = () => { void Promise.resolve(audio.current?.play()).catch(() => {}); };
  const toggle = () => { if (off) return; if (playing) audio.current?.pause(); else start(); };
  if (control) control.current = { toggle };

  // A new sound starts at 0:00; being off only pauses, so the shown place stays the one the sound plays from.
  useEffect(() => {
    const el = audio.current;
    setPlace(0);
    setPlaying(false);
    return () => { el?.pause(); };
  }, [src]);
  useEffect(() => { if (off) audio.current?.pause(); }, [off]);

  const pct = seconds ? Math.min(100, (place / seconds) * 100) : 0;
  return (
    <>
      <button
        type="button"
        onClick={toggle}
        disabled={off}
        aria-label={playing ? words.pause : words.play}
        className="grid size-9 shrink-0 place-items-center rounded-full bg-foreground text-background transition-opacity disabled:opacity-35"
      >
        {playing ? <PauseIcon className="size-3.5 fill-current" /> : <PlayIcon className="size-3.5 fill-current" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex justify-between gap-3 text-[12.5px] leading-[1.35]">
          <span className="truncate font-medium" title={title}>{title}</span>
          <span className="shrink-0 font-mono text-[11.5px] leading-normal text-muted-foreground tabular-nums">
            {clock(place)} / {seconds ? clock(seconds) : words.noLength}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={seconds || 1}
          step="any"
          value={Math.min(place, seconds || 1)}
          disabled={!seconds}
          aria-label={words.place}
          onChange={(e) => { const v = Number(e.target.value); if (audio.current) audio.current.currentTime = v; setPlace(v); }}
          style={{ "--p": `${pct}%` } as CSSProperties}
          className="mt-0.5 block h-4 w-full cursor-pointer appearance-none rounded bg-transparent disabled:opacity-40
                     [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-sm
                     [&::-webkit-slider-runnable-track]:[background:linear-gradient(to_right,var(--primary)_var(--p),color-mix(in_oklab,var(--foreground)_16%,transparent)_var(--p))]
                     [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none
                     [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-foreground"
        />
      </div>
      <audio
        ref={audio}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setPlace(0); }}
        onTimeUpdate={(e) => setPlace(e.currentTarget.currentTime)}
      />
    </>
  );
}
