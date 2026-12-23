<p align="center"><img src="app/src/main/assets/icon-256.png" width="96" alt="CopyPaste simgesi"></p>
<h1 align="center">CopyPaste</h1>
<p align="center">Windows için yerel kopyalama geçmişi, site arşivi ve Chrome eklentisi.<br>
<a href="https://github.com/SelmTalha/CopyPaste/releases/latest"><b>Son sürümü indir (1.5 LTS)</b></a> · <a href="https://selmtalha.github.io/copypaste/">Tanıtım sayfası</a> · Windows 10/11 (64 bit) · MIT<br>
Geliştiren: <b>Selim Talha Çağlar</b></p>

![CopyPaste ana ekranı](docs/img/ana.png)

Kopyaladığın her şey (metin, bağlantı, görsel, video, dosya) ayrı bölümlerde birikir. Günler önce kopyaladığın
bir görseli, asıl dosyası silinmiş olsa bile, orijinal haliyle geri alabilirsin. Beğendiğin web sayfalarını da
**Site Galerisi**'nde saklarsın. Her şey kendi bilgisayarında durur; kopyaladıkların internete gönderilmez.

## Özellikler

- **Her kopyayı yakalar:** Ctrl+C, sağ tık > Kopyala, ekran alıntısı, dosya kopyalama. `Ctrl+Shift+V` pencereyi açar.
- **Geri alır:** öğeyi yeniden panoya koyar, farklı kaydeder ya da çöpten geri yükler.
- **Site Galerisi:** açık sayfayı tek tıkla, tek bir `.html` dosyası olarak kaydeder; site silinse de açılır.
- **Chrome eklentisi:** tüm geçmişini tarayıcıda canlı gösterir, tek tıkla yeniden kopyalatır; kopyaladıklarını sayfa adresiyle kaydeder; sağ tıkla görsel ve video ekler. Uygulama kapalıyken biriktirir, açılınca gönderir.
- **Otomatik temizlik:** varsayılan 3 gün (1 gün, 7 gün, 30 gün, süresiz ya da özel). Temizlik saatini sen seçersin; sabitlediklerin silinmez.
- **Depolama uyarısı:** boyut sınırı aşılınca haber verir, türlere göre dağılımı gösterir ve yer açmayı önerir.
- **Uygulama içi güncelleme:** yeni sürüm çıkınca haber verir; Güncelleme sekmesinden indirip kurarsın. Geçmişin ve ayarların korunur.

![Depolama ve temizlik ayarları](docs/img/ayarlar.png)

## Site Galerisi

![Site Galerisi](docs/img/galeri.png)

Chrome'da sayfaya sağ tıkla ve **Sayfayı Site Galerisi'ne kaydet** de ya da eklentideki **Bu sayfayı galeriye kaydet** düğmesine bas. Uygulama açık olmalı.

- Sayfa; yazıları, görselleri, stilleri ve yazı tipleriyle tek dosyaya gömülür. **Tarayıcıda aç** internetteki adresi değil bu dosyayı açar.
- Dosyalar aylara ayrılır: `Site Galerisi\2026-12 Aralık\Yazı başlığı.html`. **Klasöre git** ile ulaşırsın.
- Aynı sayfayı yeniden kaydedersen yeni bir kopya eklenir. Otomatik temizlik galeriye dokunmaz.
- Kayıtlı sayfada betikler çalışmaz ve internete bağlanılmaz; bu yüzden video oynatma, site içi arama gibi canlı özellikler olmaz.
- Sayfa, o an gördüğün haliyle saklanır. Giriş yaptığın bir sayfayı kaydedersen ekrandaki kişisel bilgilerin de dosyada yer alır; parola alanları alınmaz.

## Temalar

Ayarlar > Görünüm: Sistem, Açık, Koyu, Neon Yeşil, Yılbaşı ve Sonbahar. Kart köşeleri de buradan seçilir.

| Neon Yeşil | Yılbaşı | Sonbahar |
|---|---|---|
| ![Neon Yeşil teması](docs/img/neon.png) | ![Yılbaşı teması](docs/img/yilbasi.png) | ![Sonbahar teması](docs/img/sonbahar.png) |

## Kurulum

1. [Son sürümden](https://github.com/SelmTalha/CopyPaste/releases/latest) `CopyPaste-Setup-….exe` dosyasını indir ve çalıştır. Yönetici izni gerekmez.
2. Kurulum dosyası kod imzalı olmadığı için SmartScreen uyarabilir: **Ek bilgi > Yine de çalıştır**. Dosyayı sürümdeki `SHA256SUMS.txt` ile doğrulayabilirsin.

**Chrome eklentisi** (henüz mağazada değil):

1. CopyPaste'te **Ayarlar > Bağlı eklentiler > Eklentiyi indir**'e bas ve kaydedilecek yeri seç. Orada `CopyPaste-Eklentisi` klasörü oluşur.
2. `chrome://extensions` sayfasında **Geliştirici modu**'nu aç, **Paketlenmemiş öğe yükle**'ye bas ve bu klasörü seç.
3. Eklenti simgesine tıkla, **Bağlan** de ve uygulamadaki onayı kabul et. Açık sekmeleri yenile.

Klasörü silme; Chrome eklentiyi oradan çalıştırır. Uygulama güncellenince bu klasör de yenilenir (sonra Chrome'u yeniden başlat).

## Gizlilik

- Hesap ve telemetri yok. Yalnızca yeni sürüm denetimi için GitHub'a bağlanılır; Güncelleme sekmesinden kapatılabilir. Yerel sunucu yalnızca `127.0.0.1` üzerinde çalışır ve onayladığın eklentiyi kabul eder.
- Parola yöneticilerinin "geçmişe alma" işaretiyle kopyaladıkları kaydedilmez. Bu işareti koymayan programlardan kopyalanan parolalar **kaydedilir**; gerekirse yakalamayı duraklat.
- Geçmiş ve galeri (`%APPDATA%\CopyPaste`) **şifreli değildir**; Windows hesabına erişen biri okuyabilir. Uygulamayı kaldırmak bu klasörü silmez.
- *Çöpe at* geri alınabilir. *Kalıcı sil* ve otomatik temizlik içeriği diskten siler.

## Bilinen sınırlar

- 200 MB'tan (ayarlanabilir) büyük dosyaların yalnızca konumu kaydedilir.
- Akış videoları (YouTube gibi) indirilmez, bağlantı olarak kaydedilir.
- Donanım hızlandırma, bazı ekran kartlarında görüntüyü bozduğu için kapalı gelir; Ayarlar'dan açılabilir.

## Geliştirme

Node.js 22.12 ya da üstü gerekir.

```powershell
git clone https://github.com/SelmTalha/CopyPaste.git
cd CopyPaste/app
npm install
npm start
```

`npm test` testleri çalıştırır, `npm run dist` kurulum dosyasını `dist/` içine üretir. Eklenti testleri: kök klasörde
`node --test "extension/test/*.test.mjs"`. Modüller, veri biçimi ve yerel API: [docs/MIMARI.md](docs/MIMARI.md).

**Selim Talha Çağlar** tarafından geliştirildi · [selmtalha.github.io](https://selmtalha.github.io)

Lisans: [MIT](LICENSE)
