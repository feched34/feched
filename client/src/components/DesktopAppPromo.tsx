import { useState } from 'react';
import { Download, X, AudioLines, Gamepad2, Zap, MonitorSmartphone } from 'lucide-react';
import { isDesktopApp } from '@/lib/desktop';

// GitHub Releases'ta en son sürümün kurulum dosyası; sürüm adı değişse de link sabit kalır.
export const DESKTOP_DOWNLOAD_URL = 'https://github.com/feched34/feched/releases/latest/download/Goccord-Setup.exe';

const ADVANTAGES = [
  {
    icon: AudioLines,
    title: 'Gürültü engelleme hep tam güçte',
    text: 'DPDFNet tarayıcıda da açık; uygulamada oyun ya da başka pencere öndeyken bile yavaşlatılmadan çalışır. Öksürük, klavye ve fan sesi karşıya gitmez.',
    soon: false,
  },
  {
    icon: Gamepad2,
    title: 'Oyundayken bas-konuş',
    text: 'Pencere arkada kalsa bile bas-konuş tuşun çalışır. Oyundan çıkmadan konuş.',
    soon: false,
  },
  {
    icon: Zap,
    title: 'Kesintisiz ve hızlı',
    text: 'Tarayıcı sekmesi gibi arka planda yavaşlatılmaz; ses takılmaz, tek tıkla açılır.',
    soon: false,
  },
  {
    icon: MonitorSmartphone,
    title: 'Kendi penceresi',
    text: 'Masaüstü ve başlat menüsü kısayolu. Sekmeler arasında kaybolmaz.',
    soon: false,
  },
];

function PromoContent() {
  return (
    <>
      <div className="flex items-center gap-2 mb-1">
        <span className="gc-badge">Windows</span>
        <span className="text-[11px] text-[#9aa7d0]">Ücretsiz</span>
      </div>
      <h2 className="text-lg font-bold text-[#e8ecff]">Goccord masaüstü uygulaması</h2>
      <p className="text-sm text-[#9aa7d0] mt-1 mb-4">Sesin daha temiz, oyunun daha rahat. Tarayıcıdaki her şey burada da var, üstüne daha fazlası.</p>

      <ul className="space-y-3 mb-5">
        {ADVANTAGES.map(({ icon: Icon, title, text, soon }) => (
          <li key={title} className="flex gap-3">
            <span className="w-8 h-8 rounded-lg bg-[#2ec8fa15] text-[#2ec8fa] flex items-center justify-center flex-shrink-0">
              <Icon size={16} aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-2 text-sm font-semibold text-[#e8ecff]">
                {title}
                {soon && <span className="text-[10px] font-medium text-[#eac073] border border-[#eac07344] rounded px-1.5">Yakında</span>}
              </span>
              <span className="block text-xs text-[#9aa7d0] mt-0.5 leading-relaxed">{text}</span>
            </span>
          </li>
        ))}
      </ul>

      <a href={DESKTOP_DOWNLOAD_URL} className="gc-primary w-full py-3 text-base flex items-center justify-center gap-2" rel="noopener">
        <Download size={18} aria-hidden="true" />
        Uygulamayı İndir
      </a>
      <p className="text-[11px] text-[#9aa7d0] text-center mt-2">Windows 10 ve 11 · Kurulum dosyası, açınca birkaç saniyede kurulur</p>
      <details className="mt-3 text-[11px] text-[#9aa7d0] rounded-lg border border-[#262c47] bg-[#0b0e1a] px-3 py-2">
        <summary className="cursor-pointer text-[#c3cdee]">"Windows bilgisayarınızı korudu" uyarısı çıkarsa</summary>
        <p className="mt-1.5 leading-relaxed">
          Uygulama yeni olduğu için Windows henüz tanımıyor. Uyarıda <span className="text-[#e8ecff]">Ek bilgi</span>'ye,
          sonra <span className="text-[#e8ecff]">Yine de çalıştır</span>'a bas. Microsoft Store sürümü yakında; o sürümde bu uyarı çıkmayacak.
        </p>
      </details>
    </>
  );
}

// Giriş ekranlarının altında duran kart.
export function DesktopAppCard() {
  if (isDesktopApp()) return null;
  return (
    <section className="gc-panel w-full max-w-md p-6 mt-4" aria-label="Masaüstü uygulaması">
      <PromoContent />
    </section>
  );
}

// Sohbet ekranının üst çubuğundaki düğme; tıklayınca aynı tanıtım açılır.
export function DesktopAppButton() {
  const [open, setOpen] = useState(false);
  if (isDesktopApp()) return null;
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="hidden sm:flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-[#2ec8fa] hover:bg-[#2ec8fa15] transition-colors text-sm"
        aria-label="Masaüstü uygulamasını indir"
      >
        <Download size={16} aria-hidden="true" />
        <span className="hidden md:inline">Uygulamayı İndir</span>
      </button>
      {open && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setOpen(false)} role="dialog" aria-modal="true" aria-label="Masaüstü uygulaması">
          <div className="gc-panel relative w-full max-w-md p-6 shadow-2xl" onClick={e => e.stopPropagation()}>
            <button onClick={() => setOpen(false)} className="absolute top-3 right-3 p-1.5 rounded-lg text-[#9aa7d0] hover:bg-white/5" aria-label="Kapat">
              <X size={16} />
            </button>
            <PromoContent />
          </div>
        </div>
      )}
    </>
  );
}
