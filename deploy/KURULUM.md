# Goccord'u kendi domaininde, beklemesiz ve kotasız çalıştırma

Bu kurulum siteyi ve ses sunucusunu tek bir ücretsiz sunucuya taşır:

- Sunucu uyumaz, site girişinde bekleme olmaz.
- LiveKit Cloud'un aylık 5.000 dakika sınırı kalkar; ses kendi sunucunda akar.
- HTTPS sertifikası otomatik alınır ve yenilenir.

## 1. Ücretsiz sunucuyu aç

1. [Oracle Cloud](https://www.oracle.com/cloud/free/) hesabı aç. Kimlik doğrulaması için kart ister; **Always Free** kaynaklarda ücret alınmaz.
   Ana bölgeyi sonradan değiştiremezsin; Türkiye'ye yakın olduğu için Frankfurt veya Amsterdam uygundur.
2. **Compute > Instances > Create instance**:
   - Görüntü: **Ubuntu 24.04**
   - Tip: **VM.Standard.A1.Flex** (Ampere), 1 OCPU ve 6 GB bellek yeter
   - SSH anahtarını indir, herkese açık IP adresini not et
3. **Virtual Cloud Network > Security Lists > Default** bölümünde şu girişleri aç (kaynak `0.0.0.0/0`):

| Protokol | Port |
| --- | --- |
| TCP | 80, 443, 7881 |
| UDP | 443, 7882 |

Oracle "kapasite yok" derse başka bir erişim alanı (availability domain) seç veya birkaç saat sonra tekrar dene.

## 2. Cloudflare'de DNS kaydı aç

Domaini seç, **DNS > Records** bölümünde iki **A** kaydı ekle. İkisi de sunucunun IP adresini göstersin:

| Ad | Proxy durumu |
| --- | --- |
| `goccord` | **DNS only** (gri bulut) |
| `ses` | **DNS only** (gri bulut) |

Ses UDP ile aktığı için Cloudflare'in turuncu bulutundan geçemez. Sertifikayı Caddy aldığı için site kaydını da gri bırak.

## 3. Sunucuda kurulumu çalıştır

```bash
ssh -i anahtarin.key ubuntu@SUNUCU_IP
git clone https://github.com/feched34/feched.git goccord
cd goccord
sudo bash deploy/setup.sh goccord.alanadin.com ses.alanadin.com
```

Betik Docker'ı kurar, yeni anahtarlar üretir ve her şeyi başlatır. Birkaç dakika sonra `https://goccord.alanadin.com` açılır.

İstersen `deploy/.env` içine `YOUTUBE_API_KEY` (200 şarkılık playlist için) ve Cloudinary bilgilerini (ses paneli paylaşımı için) ekleyip şunu çalıştır:

```bash
cd ~/goccord/deploy && sudo docker compose up -d
```

## 4. Güncelleme

```bash
cd ~/goccord && git pull && cd deploy && sudo docker compose up -d --build
```

## Bilmen gerekenler

- **Gürültü engelleme:** Krisp yalnızca LiveKit Cloud'da çalışır. Kendi sunucunda tarayıcının gürültü engellemesi kullanılır; klavye gibi seslerde biraz daha zayıf kalabilir.
- **Kısıtlı ağlar:** UDP kapalıysa bağlantı TCP 7881 üzerinden sürer. Yalnızca 443'e izin veren şirket ağlarında ses bağlanmayabilir; bunun için TURN ayrıca eklenmelidir.
- **Oracle kuralları:** Oracle boşta kalan ücretsiz sunucuları geri alabileceğini ve ücretsiz kotaları değiştirebileceğini belirtiyor. Hesabı arada kullan, önemli veriyi yalnızca burada tutma.
- **Yedek:** Mesajlar ve müzik kuyruğu hâlâ bellekte durur; sunucu yeniden başlarsa silinir.

## Sunucu istemiyorsan: Render'da kal, yalnızca beklemeyi kaldır

Bu yol ses kotasını kaldırmaz ama domain ve beklemeyi çözer:

1. Render panelinde **Settings > Custom Domains** bölümünden `goccord.alanadin.com` ekle, verdiği CNAME kaydını Cloudflare'e **DNS only** olarak gir.
2. Render ortam değişkenlerine `ALLOWED_ORIGINS=https://goccord.alanadin.com` ekle.
3. Cloudflare **Workers & Pages** ile ücretsiz bir Worker oluştur, **Triggers > Cron** kısmına `*/10 * * * *` yaz:

```js
export default {
  async scheduled() {
    await fetch('https://goccord.alanadin.com/api/ping');
  },
};
```

Render'ın ücretsiz aylık çalışma süresi tek bir servisin ay boyunca açık kalmasına yetecek kadardır, ama yeniden başlatmalar yine kısa kesinti yaratabilir.
