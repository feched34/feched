import { useEffect, useRef, useState } from 'react';
import { Ear, EarOff } from 'lucide-react';
import { GATE_OFF, micLevel, savedGateThreshold, setGateThreshold } from '@/lib/noise-processor';

// Gösterge -70 dB ile 0 dB arasını çizer.
const FLOOR = -70;
const toPercent = (db: number) => Math.max(0, Math.min(100, ((db - FLOOR) / -FLOOR) * 100));
const fromPercent = (percent: number) => Math.round(FLOOR + (percent / 100) * -FLOOR);

/**
 * Mikrofon testi: canlı seviye göstergesi, ses eşiği (bu seviyenin altı karşıya gitmez)
 * ve filtreden geçmiş kendi sesini kulaklıktan dinleme.
 */
export default function MicSettings({ getMonitorTrack }: { getMonitorTrack?: () => MediaStreamTrack | undefined }) {
  const barRef = useRef<HTMLDivElement>(null);
  const [threshold, setThreshold] = useState(savedGateThreshold);
  const [monitoring, setMonitoring] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Seviye React yeniden çizimi olmadan, doğrudan stil ile güncellenir.
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const { db, open } = micLevel();
      if (barRef.current) {
        barRef.current.style.width = `${toPercent(db)}%`;
        barRef.current.style.background = open ? '#4ade80' : '#9aa7d0';
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => () => {
    audioRef.current?.pause();
    audioRef.current = null;
  }, []);

  const toggleMonitor = () => {
    if (monitoring) {
      audioRef.current?.pause();
      audioRef.current = null;
      setMonitoring(false);
      return;
    }
    const track = getMonitorTrack?.();
    if (!track) return;
    const audio = new Audio();
    audio.srcObject = new MediaStream([track]);
    void audio.play().catch(() => {});
    audioRef.current = audio;
    setMonitoring(true);
  };

  const gateEnabled = threshold > GATE_OFF;
  const changeThreshold = (db: number) => {
    setThreshold(db);
    setGateThreshold(db);
  };

  return (
    <div className="border-t border-[#262c47] mt-2 pt-2 px-2">
      <p className="text-[10px] text-[#9aa7d0] pb-1.5 uppercase tracking-wider font-semibold">Mikrofon Testi</p>
      <div className="relative h-2.5 rounded-full bg-[#0b0e1a] border border-[#262c47] overflow-hidden" aria-hidden="true">
        <div ref={barRef} className="h-full rounded-full transition-[width] duration-75" style={{ width: 0 }} />
        {gateEnabled && (
          <div className="absolute top-0 bottom-0 w-0.5 bg-[#eac073]" style={{ left: `${toPercent(threshold)}%` }} />
        )}
      </div>

      <label className="flex items-center justify-between gap-2 mt-2.5 text-[11px] text-[#e8ecff]">
        <span>Ses eşiği</span>
        <input
          type="checkbox"
          checked={gateEnabled}
          onChange={(e) => changeThreshold(e.target.checked ? -50 : GATE_OFF)}
          className="accent-[#2ec8fa]"
        />
      </label>
      {gateEnabled && (
        <input
          type="range"
          min={0}
          max={100}
          value={toPercent(threshold)}
          onChange={(e) => changeThreshold(fromPercent(Number(e.target.value)))}
          aria-label="Ses eşiği"
          className="w-full mt-1 accent-[#eac073]"
        />
      )}
      <p className="text-[9px] text-[#9aa7d0] leading-snug mt-1">
        {gateEnabled
          ? `Çubuk sarı çizgiyi geçmezse sesin gitmez (${threshold} dB). Konuşurken yeşil olmalı.`
          : 'Açınca belirli seviyenin altındaki sesler (klavye, nefes) karşıya gitmez.'}
      </p>

      {getMonitorTrack && (
        <button
          type="button"
          onClick={toggleMonitor}
          className={`w-full mt-2 py-1.5 rounded-lg text-[11px] flex items-center justify-center gap-1.5 border transition-colors ${
            monitoring ? 'border-[#2ec8fa66] text-[#2ec8fa] bg-[#2ec8fa14]' : 'border-[#262c47] text-[#e8ecff] hover:bg-white/5'
          }`}
        >
          {monitoring ? <EarOff size={12} aria-hidden="true" /> : <Ear size={12} aria-hidden="true" />}
          {monitoring ? 'Dinlemeyi bırak' : 'Kendi sesimi dinle'}
        </button>
      )}
      {monitoring && <p className="text-[9px] text-[#eac073] mt-1">Yankı olmaması için kulaklık tak.</p>}
    </div>
  );
}
