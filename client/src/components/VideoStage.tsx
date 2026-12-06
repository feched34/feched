import { memo, useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, MonitorUp, Video } from 'lucide-react';
import type { VideoTile } from '@/lib/livekit';

function displayName(identity: string): string {
  const index = identity.lastIndexOf('_');
  return index > 0 ? identity.slice(0, index) : identity;
}

const Tile = memo(({ tile, focused, onFocus }: { tile: VideoTile; focused: boolean; onFocus: () => void }) => {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    tile.track.attach(element);
    return () => { tile.track.detach(element); };
  }, [tile.track]);

  const fullscreen = () => {
    const element = videoRef.current;
    if (!element) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void element.requestFullscreen?.();
  };

  return (
    <div
      className={`relative rounded-xl overflow-hidden bg-black border border-[#262c47] group ${focused ? 'col-span-full' : ''}`}
      onDoubleClick={fullscreen}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`w-full h-full ${tile.source === 'screen' ? 'object-contain' : 'object-cover'} ${tile.isLocal && tile.source === 'camera' ? '-scale-x-100' : ''}`}
        style={{ aspectRatio: '16 / 9' }}
      />
      <div className="absolute left-2 bottom-2 flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-black/60 text-[11px] text-white">
        {tile.source === 'screen' ? <MonitorUp size={11} aria-hidden="true" /> : <Video size={11} aria-hidden="true" />}
        <span className="truncate max-w-[160px]">{tile.isLocal ? 'Sen' : displayName(tile.identity)}</span>
      </div>
      <div className="absolute right-2 top-2 flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
        <button
          type="button"
          onClick={onFocus}
          aria-label={focused ? 'Küçült' : 'Büyüt'}
          className="p-1.5 rounded-md bg-black/60 text-white hover:bg-black/80"
        >
          {focused ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      </div>
    </div>
  );
});
Tile.displayName = 'Tile';

/** Kamera ve ekran paylaşımları. Çift tıklayınca tam ekran olur. */
export default function VideoStage({ tiles }: { tiles: VideoTile[] }) {
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  if (tiles.length === 0) return null;
  const focused = tiles.some(t => t.key === focusedKey) ? focusedKey : null;

  return (
    <section
      aria-label="Görüntüler"
      className={`grid gap-2 mb-2 max-h-[55vh] overflow-y-auto scrollbar-thin ${tiles.length === 1 || focused ? 'grid-cols-1' : 'grid-cols-2'}`}
    >
      {(focused ? tiles.filter(t => t.key === focused) : tiles).map(tile => (
        <Tile
          key={tile.key}
          tile={tile}
          focused={tile.key === focused}
          onFocus={() => setFocusedKey(tile.key === focused ? null : tile.key)}
        />
      ))}
    </section>
  );
}
