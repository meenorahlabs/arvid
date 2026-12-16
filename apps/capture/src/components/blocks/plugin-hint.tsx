// The Claude hint: one muted link line, at the bottom of Home and under the Meetings search box. Pure display: the words
// and the one action come in as props; it opens nothing itself and holds no address.
export function PluginHint({ link, onOpen, className }: { link: string; onOpen: () => void; className?: string }) {
  return (
    <p data-slot="plugin-hint" className={className}>
      <button type="button" onClick={onOpen} className="text-xs text-muted-foreground hover:underline">
        {link}
      </button>
    </p>
  );
}
