// Gizlilik politikası. Microsoft Store mikrofon ve kamera kullanan uygulamalar için ister.
const UPDATED = '6 Aralık 2026';

const SECTIONS: Array<{ title: string; body: string[] }> = [
  {
    title: 'Kısaca',
    body: [
      'Goccord hesap açtırmaz; e-posta, telefon ya da gerçek ad istemez. Reklam ve takip aracı kullanmaz, verini satmaz ya da paylaşmaz.',
    ],
  },
  {
    title: 'Mikrofon ve kamera',
    body: [
      'Mikrofon, kamera ve ekran paylaşımı yalnızca sen açtığında kullanılır. Ses ve görüntü, odadaki kişilere LiveKit Cloud üzerinden canlı iletilir; kaydedilmez ve saklanmaz.',
      'Gürültü engelleme (DPDFNet, DeepFilterNet3, RNNoise) tamamen senin cihazında çalışır; sesin bu işlem için hiçbir sunucuya gönderilmez.',
    ],
  },
  {
    title: 'Sunucuda tutulanlar',
    body: [
      'Takma adın ve girdiğin oda adı, oturum süresince kimliğin olarak kullanılır.',
      'Sohbet mesajları: odanın son 500 mesajı veritabanında (Neon, AB-Frankfurt) tutulur. Yazdığın mesajı düzenleyebilir ya da silebilirsin; oda sahibi de silebilir.',
      'Sohbete gönderdiğin resimler ve ses paneline yüklediğin sesler Cloudinary üzerinde saklanır. Sesi yükleyen ya da oda sahibi sildiğinde kaldırılır.',
      'Oda şifreleri düz metin olarak değil, geri çevrilemeyen bir özet (scrypt) olarak saklanır.',
    ],
  },
  {
    title: 'Cihazında tutulanlar',
    body: [
      'Takma adın, kayıtlı odaların, ses ayarların, kişi ses seviyeleri, oda sahibi anahtarın ve oda şifrelerin yalnızca bu cihazın tarayıcı depolamasında tutulur. Tarayıcı verilerini silerek ya da uygulamada "Çıkış"a basarak kaldırabilirsin.',
    ],
  },
  {
    title: 'Üçüncü taraf hizmetler',
    body: [
      'LiveKit (ses ve görüntü iletimi), Neon (veritabanı), Cloudinary (resim ve ses dosyaları), Render (sunucu barındırma), YouTube (müzik çalar; şarkı açtığında YouTube oynatıcısı yüklenir) ve GitHub (masaüstü uygulaması güncellemeleri). Bu hizmetler kendi gizlilik politikalarına tabidir.',
    ],
  },
  {
    title: 'Masaüstü uygulaması',
    body: [
      'Bas-konuş tuşunun oyun içindeyken de çalışması için uygulama yalnızca senin seçtiğin tek tuşun basılıp bırakıldığını dinler. Başka hiçbir tuş kaydedilmez ya da gönderilmez.',
    ],
  },
  {
    title: 'Çocuklar',
    body: ['Goccord 13 yaşın altındaki çocuklara yönelik değildir.'],
  },
  {
    title: 'İletişim',
    body: ['Soruların ve silme taleplerin için: github.com/feched34/feched adresinden "Issues" bölümüne yazabilirsin.'],
  },
];

export default function Privacy() {
  return (
    <div className="min-h-[100dvh] flex justify-center p-4 sm:p-8">
      <main className="gc-panel w-full max-w-2xl p-6 sm:p-8">
        <a href="/" className="text-sm text-[#2ec8fa] hover:underline">← Goccord</a>
        <h1 className="text-2xl font-bold text-[#e8ecff] mt-3">Gizlilik Politikası</h1>
        <p className="text-xs text-[#9aa7d0] mt-1">Son güncelleme: {UPDATED}</p>
        {SECTIONS.map(section => (
          <section key={section.title} className="mt-6">
            <h2 className="text-base font-semibold text-[#eac073]">{section.title}</h2>
            {section.body.map(text => (
              <p key={text} className="text-sm text-[#c3cdee] leading-relaxed mt-2">{text}</p>
            ))}
          </section>
        ))}
      </main>
    </div>
  );
}
