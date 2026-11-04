# Goccord sistem incelemesi — 25 Ekim 2026

Bu çalışma `feched34/feched` deposunun bu klasöre alınan kopyasında yapıldı.
Değişiklikler yereldir; GitHub'a gönderilmedi ve Render'a yayınlanmadı.

## Sistem nasıl çalışıyor?

- **Arayüz:** React ve TypeScript; Vite ile hazırlanıyor.
- **Sunucu:** Node.js ve Express; mesajlaşma, müzik ve ses efektleri WebSocket üzerinden iletiliyor.
- **Sesli görüşme:** LiveKit. Mesajlaşma bağlantısından ayrı bir servis.
- **Ses dosyaları:** Kişisel kopyalar tarayıcıdaki IndexedDB'de, paylaşılan dosyalar Cloudinary'de.
- **Oda ve mesaj kayıtları:** Şu anda RAM'de. PostgreSQL şemaları mevcut ama çalışan saklama katmanı `MemStorage`; veritabanına yazmıyor.
- **Masaüstü:** Başlanmış bir Electron kabuğu var. Her bilgisayarda yerel sunucu açıyor; ortak sunucu bağlantısı belirlenmeden dağıtıma hazır sayılmaz.

## Düzeltilen sorunlar

| Sorun | Neden önemliydi? | Yapılan düzeltme |
| --- | --- | --- |
| Hatalı istek sunucuyu kapatabiliyordu | Bir yanlış JSON isteği diğer kullanıcıları da etkiliyordu | Hata yanıtından sonra yeniden hata fırlatma kaldırıldı; hata yakalayıcı doğru sıraya taşındı |
| Sunucu kodu herkese açık dosya klasöründeydi | `/index.js` sunucu paketini açığa çıkarabiliyordu | Arayüz çıktısı `dist/public` içine ayrıldı |
| Geliştirme sunucusu Vite ayarlarını yanlış okuyordu | Ayar fonksiyonu çalıştırılmadığı için kök klasör ve yollar kayboluyordu | Ayarlar geliştirme moduyla çağrılıyor; başlangıç ve modül çözümleme test edildi |
| Müzik ve ses komutları karşı tarafta işlenmiyordu | Komutun `type` alanı, ileti zarfının `type` alanını eziyordu | İleti türü ve işlem adı `action` olarak ayrıldı |
| Uzak şarkı ekleme yeniden yayınlanıyordu | Aynı işlem istemciler arasında geri dönebiliyordu | Uzak komut yalnızca yerel kuyruğu güncelliyor |
| Yeni katılan kişi kuyruk ve tercihleri kaçırabiliyordu | Bazı HTTP işlemleri yalnızca yayınlanıyor, sunucuda saklanmıyordu | Kuyruk, karıştırma ve tekrar tercihleri oda belleğine yazılıyor |
| Şarkı sonu işlemi eski kuyruğa bakıyordu | YouTube olayları ilk açılıştaki değerleri tutuyordu | Olaylar güncel şarkı ve bitiş işleyicisine yönlendirildi; karıştırma sonucunun üzerine yazılması önlendi |
| Başarısız mesaj gönderiminde yazı kayboluyordu | Sunucu yanıtı beklenmeden kutu temizleniyordu | Mesaj onaylı HTTP isteğiyle gönderiliyor; hata durumunda metin korunup uyarı gösteriliyor |
| Geçersiz mesajlar ve oda adları tutarsız işleniyordu | Nesne biçiminde içerik, aşırı uzun mesaj ve farklı büyük/küçük harfler sorun çıkarabiliyordu | Metin ve uzunluk doğrulaması, oda adı normalizasyonu, geçmiş limiti eklendi |
| Ses dosyasının kimliği iki tarafta farklıydı | Yükleyen kişi yerel kimliği, diğerleri sunucu kimliğini kullanıyordu | Yüklemede aynı ses kimliği korunuyor; paylaşım başarısızlığı artık gizlenmiyor |
| Odadan çıkınca bağlantılar geri açılabiliyordu | Yeniden bağlanma zamanlayıcıları ve olaylar temizlenmiyordu | Müzik ve ses bağlantılarında kapanış temizliği düzeltildi |
| Mikrofon değişikliği sessiz durumunu bozabiliyordu | Eski ses kanalı yerine yeni, açık kanal oluşturuluyordu | Yayındaki kanal korunarak cihaz değiştiriliyor |
| Kulaklık seçimi kalıcı uygulanmıyordu | Sadece o an var olan ses öğeleri değiştiriliyordu | LiveKit oda düzeyinde çıkış cihazı seçiliyor |
| Sağırlaştırma yeni ses kanallarını kapsamıyordu | Sonradan bağlanan sesler varsayılan ses seviyesiyle açılıyordu | Yeni kanallar da sağırlaştırma durumuyla başlatılıyor |
| Bas-konuş durumu ve dinleyiciler birikebiliyordu | Görünürlük dinleyicisi kaldırılmıyordu; kapatınca mikrofonla arayüz ayrışabiliyordu | Temizlik, yazı alanında tuş filtresi ve mikrofon durum geçişleri düzeltildi |
| Yeniden bağlanmada oda sayacı çoğalabiliyordu | Her bağlantı olayında yeni sayaç başlıyordu | Tek sayaç korunuyor; başarısız bağlantı ve çıkış temizleniyor |
| Gizli ayarlar kaynakta ve masaüstü paket kuralındaydı | Sunucu anahtarlarının dağıtılması riski vardı | İzlenen `.env` dosyaları ve paketleme kuralı kaldırıldı; boş `.env.example` eklendi |
| API yanıtları günlükte yazılıyordu | Mesaj ve erişim belirteci parçaları günlüğe girebiliyordu | Günlükler yöntem, yol, yanıt kodu ve süreyle sınırlandı |
| YouTube araması uzun süre bekleyebiliyordu | Önce beş alternatif servise sırayla sekizer saniye ayrılıyordu | Varsa resmi anahtar önce kullanılıyor; tüm dış isteklere süre sınırı var |
| Electron preload biçimi uyumsuzdu | Ön yükleme dosyası ESM üretiliyordu | CommonJS `.cjs` çıktısına ayrıldı; yerel sunucu sürecinin Node olarak çalışması düzeltildi |
| Docker derlemesi eksik araçlarla çalışıyordu | Yalnızca üretim bağımlılıkları kurulup geliştirme aracıyla derleme isteniyordu | Derleme bağımlılıkları kuruluyor; Node tabanı ve proje gereksinimi 22 ile eşlendi |

## Kontrol sonuçları

- TypeScript denetimi geçti: `npm run check`.
- Web arayüzü ve sunucu üretim derlemesi geçti: `npm run build`.
- Electron ana süreç ve preload derlemesi geçti: `npm run build:electron`.
- **10 otomatik test geçti:** geliştirme başlangıcı; hatalı JSON sonrası sunucunun ayakta kalması; bilinmeyen API ve sunucu dosyasının yayınlanmaması; eksik LiveKit ayarları; iki istemciye mesaj yayını ve oda ayrımı; müzik/ses komutları; geçersiz girdiler; yeni katılana kuyruk; mikrofon sessizliği ve çıkış seçimi; sağırlaştırma sonrası yeni ses kanalı.
- Yerel üretim arayüzü tarayıcıda açılarak giriş ekranı görsel olarak kontrol edildi.
- Mikrofon ve sağırlaştırma testleri gerçek servis sınıfını sahte cihazlarla çalıştırır. Gerçek iki bilgisayarlı ses görüşmesi, Cloudinary yüklemesi ve YouTube oynatımı bu testlerin kapsamında değildir.
- Windows kurulum paketi ve otomatik güncelleme denenmedi. Electron dosyalarının derlenmesi, dağıtıma hazır uygulama anlamına gelmez.

## Kalan eksikler ve etkileri

1. **Anahtar yenileme:** Daha önce Git'e eklenmiş gizli değerleri dosyadan silmek eski Git geçmişinden kaldırmaz. İlgili LiveKit/YouTube ve varsa diğer servis anahtarları hesap panellerinden yenilenmeli. Yeni değerler yalnızca sunucu ortamında tutulmalı; masaüstü paketine konmamalı.
2. **Kalıcılık:** Sunucu yeniden başlarsa mesaj geçmişi, müzik kuyruğu ve paylaşılan ses listesi kaybolur. Cloudinary dosyaları kalabilir ama onları listeleyen metadata RAM'dedir. Veritabanı bağlantısı ve kalıcı saklama ayrıca uygulanmalı.
3. **Kimlik ve yetki:** Takma ad girmek doğrulanmış hesap anlamına gelmiyor. API ve WebSocket istekleri istemcinin gönderdiği kullanıcı kimliğine güveniyor; oda üyeliği ve silme/kontrol yetkileri doğrulanmıyor. CORS bunu çözmez. Genel kullanıma açmadan önce ortak oturum ve oda yetkisi eklenmeli.
4. **Hayalet katılımcılar:** Eski REST katılımcı kaydı, LiveKit bağlantısının gerçek yaşam döngüsüne bağlı değil. Ana arayüz LiveKit listesini kullanıyor fakat eski katılımcı API'si gerçek çevrimiçi durumun kaynağı sayılmamalı.
5. **Eksik sohbet özellikleri:** Resim/video ekleme ve emoji tepkileri şu anda yerel arayüzde kalıyor; diğer kullanıcılara paylaşılmıyor. Bunlar tam çalışan ortak özellikler olarak sunulmamalı.
6. **Ses paylaşımı testi:** Cloudinary ayarları olmadan dosya yalnızca kişisel belleğe kaydedilebilir. Gerçek dosya yükleme, tekrar giriş ve iki bilgisayar arasında çalma birlikte denenmeli.
7. **Bağımlılıklar:** Uyumlu aralıktaki güvenlik güncellemeleri kilit dosyasına işlendi. Son tüm-bağımlılık taramasında **12 uyarı (4 yüksek, 8 orta, 0 kritik)** kaldı. Drizzle ORM, Electron, Vite ve Zod başta olmak üzere sürüm geçişi ve uyumluluk testi gerekiyor; zorlayarak büyük sürüm güncellemesi yapılmadı.
8. **İlk yükleme boyutu:** LiveKit/Krisp paketi yaklaşık 6,15 MB, sıkıştırılmış yaklaşık 2 MB. Özellikle zayıf bağlantıda ilk giriş gecikebilir. Krisp'i gerektikçe yüklemek ayrıca değerlendirilmeli.
9. **Masaüstü mimarisi:** Her bilgisayarda bağımsız mesaj sunucusu açılması ortak sohbeti kendiliğinden sağlamaz. Masaüstü istemcileri tek ortak sunucuya bağlanmalı; sunucu anahtarları kullanıcı bilgisayarlarına dağıtılmamalı. Güncelleme, imzalama ve kurulum akışı da tamamlanmalı.

## Yerelde çalıştırma

Node.js 22+ ile `npm ci` çalıştır. Proje kökündeki `.env.example` dosyasını `.env` olarak kopyala ve kendi servis bilgilerinle doldur. `npm run dev` geliştirme sunucusunu açar. Varsayılan adres `http://localhost:5050`.

Arayüz ve sunucu aynı adresteyse `VITE_SERVER_URL` boş kalabilir. Farklı ortak sunucu kullanılacaksa bu adres derleme sırasında belirlenir. `VITE_` ile başlayan değerler arayüze gömülebileceğinden buraya gizli anahtar konulmamalı.

Öncelik sırası: anahtarları yenileme → ortak oturum/oda yetkisi → kalıcı veritabanı → gerçek iki bilgisayar testi → masaüstü dağıtımı.
