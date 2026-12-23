# CopyPaste – Mimari ve modül sözleşmesi

Windows arka plan uygulaması (Electron) + Chrome eklentisi (MV3). Kopyalanan her şey yerel bir
klasörde saklanır; geçmişten geri alınır. Veri bilgisayardan çıkmaz. Lisans: MIT.

Kurallar: düz JavaScript, derleme adımı yok. app/ CommonJS, renderer ve extension tarayıcı JS'i.
Bağımlılıklar yalnızca `electron`, `electron-updater`, `koffi`. Arayüz dili Türkçe. Testler `node --test`.
Her modül yalnızca kendi klasörüne yazar.

## Item (meta)
```js
{
  id: '20261223T195701123-a1b2c3',   // zaman (UTC) + 6 hex; sıralanabilir; /^[0-9]{8}T[0-9]{9}-[0-9a-f]{6}$/
  type: 'text'|'link'|'image'|'video'|'file',
  createdAt: 1766519821123,          // ms; aynı içerik tekrar kopyalanırsa lastUsedAt güncellenir
  lastUsedAt: 1766519821123,
  hash: 'sha256 hex',                // içeriğin özeti; text için utf8 metin
  size: 1234,                        // bayt
  mime: 'text/plain',
  ext: 'txt',
  title: 'kısa başlık',              // metnin ilk 120 karakteri / dosya adı
  text: '...'|undefined,             // text ve link: ilk 2000 karakter (arama ve önizleme)
  html: true|undefined,              // <id>.html yan dosyası var
  width, height,                     // image
  fileName, originalPath,            // file/video/image dosyadan geldiyse
  contentMissing: true|undefined,    // boyut sınırı aşıldı: yalnızca originalPath/mediaUrl var
  source: { app?: 'chrome.exe', url?: 'https://…', pageTitle?: '…', mediaUrl?: '…', via: 'desktop'|'extension' },
  pinned: false,
  deletedAt: null                    // çöp kutusundaysa ms
}
```

## Depo düzeni (`<userData>/vault`)
`items/YYYY-MM/<id>.json` (meta), `items/YYYY-MM/<id>.<ext>` (orijinal içerik), isteğe bağlı `<id>.html`.
Çöpe atmak içerik ve html dosyalarını `trash/YYYY-MM/` altına taşır, meta yerinde kalır (deletedAt dolu); geri yükleme geri taşır.
Yarıda kalan işlem açılışta metaya göre toparlanır: metası olmayan dosya silinir, yanlış yerdeki dosya taşınır.

1.5 öncesinde klasör bir git deposuydu ve çöpteki içerik yalnızca `.git` içindeydi. `store/migrate.js` ilk açılışta bu içeriği
dosyalara çıkarır, her dosyayı özetiyle (`contentOid`, git blob SHA-1) doğrular ve ancak ondan sonra `.git`'i siler. Hata olursa `.git` kalır, sonraki açılışta yeniden denenir.

## 1) app/src/store/index.js
```js
const store = await openStore(dir, { maxItemBytes = 200*1024*1024 } = {}) 
await store.add({ type, content: Buffer|null, filePath?, html?: string, mime, ext, title?, text?, width?, height?, fileName?, originalPath?, contentMissing?, source }) // -> { item, duplicate }
   // id, hash, size, title burada üretilir. Çöpte olmayan aynı hash varsa yeni kayıt açılmaz: lastUsedAt güncellenir,
   // boş source alanları (url, pageTitle, mediaUrl, app) yeni bilgiyle tamamlanır.
store.list({ type?, query?, trash=false, pinned?, limit=100, offset=0 }) // -> { items, total } ; senkron, bellekten, lastUsedAt azalan
store.get(id); store.counts()       // counts -> { all,text,link,image,video,file,pinned,trash }
store.contentPath(id)               // mutlak yol veya null
await store.readContent(id)         // Buffer; dosya kaybolmuşsa hata
await store.readHtml(id)            // string|null
await store.setPinned(id, bool); await store.touch(id)
await store.trash(id); await store.restore(id)
await store.purge(ids | 'trash')    // KALICI: önce metayı, sonra içeriği siler
await store.stats()                 // 6. bölüm
await store.close()                 // kuyruğu bitirir
store.on('change', ({ reason, id }) => {})   // EventEmitter
```
Yazma işlemleri tek kuyrukta sıralı.

## 2) app/src/clipboard/index.js
```js
const cb = createClipboard({ electron /* {clipboard, nativeImage} */, pollMs = 250 })
cb.start(); cb.stop(); cb.setPaused(bool); cb.isPaused()
cb.on('copy', payload => {})        // payload = store.add() girdisi (source.via='desktop'); bir kopyada birden çok dosya varsa dosya başına bir olay
cb.on('error', err => {})
await cb.write({ item, content: Buffer|null, html: string|null, filePath: string|null }) // öğeyi panoya koyar; kendi yazdığımızı tekrar yakalamaz
```
koffi ile `GetClipboardSequenceNumber` yoklanır. `ExcludeClipboardContentFromMonitorProcessing`,
`Clipboard Viewer Ignore` biçimleri ya da `CanIncludeInClipboardHistory`=0 varsa (parola yöneticileri) YAKALANMAZ.
Öncelik: CF_HDROP dosyalar > görsel > metin. CF_HTML içindeki SourceURL ve `<img src>` source.url/mediaUrl olur.

## 3) app/src/main/ (index.js giriş, server.js, ipc.js, preload.js, settings.js)
Tepsi simgesi, tek örnek kilidi, genel kısayol `Ctrl+Shift+V`, pencere kapatınca tepside kalma, Windows ile başlatma.
Ayarlar `<userData>/settings.json`: `{ paused:false, theme:'system'|'light'|'dark'|'neon'|'yilbasi'|'sonbahar', corners:'theme'|'round'|'square'|'scoop'|'cut'|'step'|'leaf', hardwareAcceleration:false, launchAtLogin:false, shortcut:'CommandOrControl+Shift+V', maxItemMB:200, tokens:[{token,origin,createdAt}] }`

Medya protokolü: `clip://content/<id>` – Range destekli içerik. Pencere: contextIsolation, sandbox, nodeIntegration kapalı, sıkı CSP.

### window.api (preload)
```js
list(opts), get(id), readText(id), counts(), stats()
pages({query}), openPage(id), revealPage(id), removePage(id), openGalleryFolder()   // Site Galerisi
copy(id), pin(id,bool), trash(id), restore(id), purge(ids|'trash'), saveAs(id), reveal(id), openUrl(url)
getSettings(), setSettings(patch)   // tokens yerine { connectedExtensions: [{origin,createdAt}] } döner
revokeExtension(origin), hideWindow(), openExtensionFolder(), copyExtensionPath(), saveExtension()   // main/extension-copy.js
updateState(), updateCheck(), updateDownload(), updateInstall()   // main/updater.js; değişince onChange({reason:'update'})
onChange(cb)                        // -> aboneliği kaldıran fonksiyon
```
Hepsi Promise (onChange hariç).

### HTTP API – yalnızca `127.0.0.1:47615` (eklenti için)
Her istek: Host tam `127.0.0.1:47615`; Origin varsa `chrome-extension://` ile başlamalı. CORS yalnızca o origin'e.
- `GET /v1/ping` -> `{ app:'CopyPaste', version }` (tokensız)
- `POST /v1/pair` (Origin zorunlu, tokensız) -> uygulamada onay kutusu; `{ token }` ya da 403. Aynı anda tek onay.
- Diğerleri `Authorization: Bearer <token>`; token o origin'e bağlıdır. Hatalıysa 401.
- `POST /v1/items/text` JSON `{ text, html?, type:'text'|'link', source:{url,pageTitle} }` -> `{ id, duplicate }`
- `POST /v1/items/media?meta=<encodeURIComponent(JSON {type:'image'|'video', mime, fileName, source:{url,pageTitle,mediaUrl}})>`; gövde ham bayt -> `{ id, duplicate }`; sınır aşılırsa 413
- `POST /v1/pages?meta=<encodeURIComponent(JSON {url, title})>`; gövde tek dosyalık HTML (en çok 150 MB) -> `{ id }`
- `POST /v1/pages/:id/preview`; gövde JPEG (en çok 2 MB) -> `{ ok }`
- Hata gövdesi: `{ error: 'mesaj' }`

## 4) app/src/renderer/ (index.html, style.css, app.js)
Sol menü: Tümü, Metin, Bağlantı, Görsel, Video, Dosya, Sabitlenen, Site Galerisi, Çöp; altta Güncelleme ve Ayarlar. Arama, kart ızgarası, ayrıntı paneli.

## 5) extension/ (MV3)
Sayfalardaki copy/cut olaylarını ve sağ tık "CopyPaste'e kaydet" (görsel, video, bağlantı, seçim) işlemlerini yakalar.
Kendi yerel geçmişi (IndexedDB) ve popup'ı vardır; uygulama kapalıysa öğeler kuyrukta bekler, açılınca gönderilir.
Chrome'un kendi "Resmi kopyala" komutu eklentiye olay üretmez; onu masaüstü uygulaması panodan yakalar.

## 6) Saklama süresi, otomatik temizlik ve depolama uyarısı (1, 3 ve 4. bölümlere ek)
Ek ayarlar (varsayılanlar): `retentionDays: 3` (tam sayı 1..365; `0` = süresiz), `cleanupTime: '03:00'` (yerel saat, HH:MM),
`storageWarnMB: 2048` (100..1000000), `lastCleanupAt: null` (salt okunur).

**store**
```js
store.expired({ before })                 // -> { ids, bytes }; senkron. Sabitlenmemiş ve lastUsedAt < before olanlar;
                                          //    çöptekiler deletedAt < before ise (çöpteki sabitlenmişler dahil). Sabitlenen canlı öğeler ASLA.
await store.stats()                       // -> { items, bytes, totalBytes, byType: { text|link|image|video|file: { items, bytes } }, trash: { items, bytes }, pinned: { items, bytes } }
                                          //    items/bytes canlı öğelerin içeriği; totalBytes klasörün diskteki tamamı
```
Silme işi mevcut `purge(ids)` iledir. `purge([])` hiçbir şey yapmaz. purge yarıda kesilirse sahipsiz dosyalar sonraki açılışta silinir.

**main/cleanup.js** – electron'suz, saat enjekte edilebilir, test edilebilir:
`createCleanup({ store, settings, now, onDone, onWarning })` -> `{ start(), stop(), runNow(), preview(days), check() }`
- Her gün `cleanupTime`'da `now - retentionDays*24 saat` öncesi purge edilir. Bilgisayar o saatte kapalı ya da uykudaysa
  açılışta/uyanınca kaçırılan temizlik bir kez yapılır (lastCleanupAt ile son planlanan zaman karşılaştırılır; dakikada bir kontrol yeterli).
- İlk kurulumda lastCleanupAt = şimdi. Ayar değişikliği kendi başına hemen silme başlatmaz. `retentionDays: 0` ise otomatik silme yok.
- Temizlikten sonra ve en çok 10 dakikada bir depolama ölçülür; `totalBytes >= storageWarnMB` ise günde en çok bir Windows bildirimi
  (tıklanınca Ayarlar > Depolama açılır) ve arayüzde uyarı.

**window.api ekleri**
```js
storage()                 // -> { ...stats(), limitBytes, over: bool, nextCleanupAt: ms|null, lastCleanupAt, retentionDays }
cleanupPreview(days)      // -> { count, bytes }   silmeden önce gösterilir
runCleanup(days)          // şimdi temizle: days günden eski her şey (0 = sabitlenenler dışında hepsi) -> { count, bytes }
onNavigate(cb)            // ana süreç bir bölümü açtırır: 'settings'
```
**Arayüz**: Ayarlar içinde "Depolama ve temizlik": toplam kullanım/sınır çubuğu, türlere göre dağılım, saklama süresi
(1 gün, 3 gün, 7 gün, 30 gün, Süresiz, özel), temizlik saati seçici, uyarı sınırı, sonraki ve son temizlik zamanı,
"Şimdi temizle" (önizlemede öğe sayısı ve boyutla onay). Sınır aşılınca tüm bölümlerin üstünde uyarı şeridi:
"Saklamayı 1 güne düşür", "Şimdi temizle", "Ayarlar". Süre kısaltılınca bir sonraki temizlikte kaç öğenin silineceği söylenir.

Eklentinin okuma uçları (`Bearer` ister): `GET /v1/items?type&q&limit&offset`, `GET /v1/rev`, `GET /v1/items/:id/content` (görsel/video, en çok 20 MB), `POST /v1/items/:id/copy`, `POST /v1/items/:id/trash`. Dosya yolları gönderilmez.

## 7) Site Galerisi
Klasör: `<userData>/Site Galerisi/YYYY-MM <Ay>/<başlık>.html`; başlık, adres ve önizleme `.bilgi/<id>.json|jpg` içindedir. Otomatik temizliğe ve depolama sınırına girmez.

- **extension/snapshot.js** her çerçevede çalışır, canlı DOM'u betiksiz HTML'e çevirir (gölge DOM, CSSOM kuralları, canvas dahil; parola ve gizli alan değerleri hariç).
- **extension/page.js** sayfayı sonuna kadar gezdirir, önizleme alır, kaynakları gömer. Görseller önce `chrome.pageCapture` çıktısından, olmazsa ağdan alınır; yalnızca gerçekten yüklenmiş yazı tipleri ve arka planlar eklenir.
- **app/src/gallery/index.js** dosyaya katı bir CSP ekler: betik, form ve ağ kapalı. Silme, dosyayı Geri Dönüşüm Kutusu'na taşır.
- Uygulama içinde `clip://page/<id>` (sandbox'lı iframe) ve `clip://preview/<id>`. Kayıtlı sayfadaki bağlantılar varsayılan tarayıcıda açılır.
