// Standalone introduction. Only the two complete locales have translated subpages.
import { APP_ICON, BRAND_SVG, DL_ICON, esc, renderCookieUi, renderHead } from './render-pages.mjs';

const cookieBanner = {
  ariaLabel: 'Çerez tercihi',
  title: 'Çerez tercihiniz',
  body: 'Seçiminizi çerezle saklarız. İzin verirseniz ziyaretleri ve tıklamaları ölçeriz.',
  policyLink: 'Çerez politikası (İngilizce)',
  acceptBtn: 'İstatistiklere izin ver',
  necessaryBtn: 'Yalnızca gerekli',
  settingsTitle: 'Çerez ayarları',
  settingsDesc: 'Tercihinizi istediğiniz zaman değiştirebilirsiniz.',
  necessaryTitle: 'Gerekli çerez',
  necessaryDesc: 'Çerez tercihinizi kaydeder (d2d_consent).',
  necessaryBadge: 'Her zaman açık',
  analyticsTitle: 'İstatistikler',
  analyticsDesc: 'Ziyaretleri, yönlendiren sitenin alan adını ve tıklamaları ölçeriz. Oturum çerezi (d2d_sid) 30 dakika geçerlidir. Reklam veya siteler arası takip yoktur.',
  saveBtn: 'Tercihleri kaydet',
  closeAria: 'Çerez ayarlarını kapat',
};

const videos = [
  ['minute-draw', 'Ölçü girerek oda planı çizin', 'ORTHO ile yönü sabitleyin. LINE ile duvarları, RECTANG ile masayı çizin.'],
  ['minute-measure', 'Uzunluğu ve alanı ölçün', 'DIST ile duvarın iki ucunu seçin. AREA ile odanın köşelerini sırayla işaretleyin.'],
  ['minute-pdf', 'Planı PDF olarak alın', 'Kâğıt boyutunu ve yönünü seçin. Ölçeği 1:50 olarak ayarlayın ve önizlemeyi kontrol edin.'],
];

function renderLessons(catalog) {
  const links = videos.map(([id, title, summary]) => {
    const v = catalog.find(item => item.id === id && item.status === 'live' && item.youtubeId);
    if (!v) return '';
    return `<div><a href="https://www.youtube.com/watch?v=${encodeURIComponent(v.youtubeId)}" target="_blank" rel="noopener" data-track-event="youtube_click" data-track-label="${esc(id)}">
      <img src="${esc(v.posterSm || v.poster)}" width="640" height="360" loading="lazy" alt="">
      <span class="mono">YouTube ↗ · ${esc(v.duration)}</span>
      ${esc(title)}
    </a><p>${esc(summary)}</p></div>`;
  }).join('');
  return links ? `<section class="tr-section" id="videolar">
    <h2>Bir oda planı üzerinde çalışın</h2>
    <p>Videolarda Desk2D’nin İngilizce arayüzü gösterilir. YouTube’da ses ve altyazı seçenekleri videoya göre değişir. Ayarlar → Altyazılar menüsünde Türkçe varsa seçebilirsiniz.</p>
    <div class="tr-grid tr-lessons">${links}</div>
  </section>` : '';
}

export function renderTurkishPage({ config, youtubeData }) {
  const demo = config.demo?.url;
  const setup = config.downloads?.primary;
  const store = config.downloads?.microsoftStore;
  const lessons = renderLessons(youtubeData.videos);
  const title = 'Desk2D – Ücretsiz 2B CAD programı | DWG ve DXF';
  const description = 'DWG ve DXF dosyalarını açın, ölçülü teknik çizimler oluşturun ve PDF olarak dışa aktarın. Desk2D ile ilk çiziminizi Türkçe adım adım kılavuzla yapın.';
  const head = renderHead({
    t: { locale: 'tr_TR', otherLocale: 'en_US', ogImage: '/media/og-card.png', ogImageAlt: 'Desk2D ile teknik çizim' },
    lang: 'tr', slug: '', title, description, config, jsonLdTag: '',
  });
  return `${head}
<body class="tr-page" id="top">
  <a class="skip-link" href="#main">İçeriğe geç</a>
  <header class="container tr-bar">
    <a class="brand-lockup" href="/tr/">${BRAND_SVG}<span class="brand-lockup__name">Desk2D</span></a>
    <nav aria-label="Sayfa bölümleri">
      <a href="#baslangic">İlk çizim</a>
      ${lessons ? '<a href="#videolar">Videolar</a>' : ''}
      <a href="#sorular">Sorular</a>
    </nav>
    <nav aria-label="Dil">
      <a class="topbar__lang mono" href="/" lang="en" hreflang="en" aria-label="English" data-track-event="lang_switch" data-track-label="en">EN</a>
      <a class="topbar__lang mono" href="/da/" lang="da" hreflang="da" aria-label="Dansk" data-track-event="lang_switch" data-track-label="da">DA</a>
      <span class="topbar__lang mono" aria-current="page" lang="tr">TR</span>
      <a class="topbar__lang topbar__lang--zh" href="/zh/" lang="zh-Hans" hreflang="zh-Hans" aria-label="简体中文" data-track-event="lang_switch" data-track-label="zh">中文</a>
    </nav>
  </header>
  <main class="container" id="main">
    <section class="tr-hero">
      <div>
        <p class="tr-label mono">Ücretsiz 2B CAD · Açık kaynak</p>
        <h1>Ölçülü çizime hemen başlayın.</h1>
        <p class="tr-intro">DWG ve DXF dosyalarını açın, ölçülü çizimler yapın ve PDF olarak paylaşın.</p>
        <p class="tr-note">Uygulamada henüz Türkçe yok. Bu Türkçe kılavuzda İngilizce menüleri kullanacağız.</p>
        ${demo ? '<p class="tr-device">Bilgisayarda Chrome veya Edge kullanın.</p>' : ''}
        <div class="tr-actions">
          ${demo ? `<a class="btn btn--primary btn--lg" href="${esc(demo)}" target="_blank" rel="noopener" data-track-event="cta_launch_app" data-track-label="tr-browser">${APP_ICON} Tarayıcıda aç<span class="sr-only"> (yeni sekme)</span></a>` : ''}
          ${setup?.url ? `<a class="btn btn--quiet btn--lg" href="${esc(setup.redirectPath || setup.url)}" data-track-event="cta_download" data-track-label="tr-windows">${DL_ICON} Windows için indir (.exe)</a>` : ''}
        </div>
        ${setup?.url ? `<p class="tr-meta">${esc(config.release.platform)} · ${esc(setup.size)} · v${esc(config.release.version)}<br>
          Bu düğme kurulum dosyasını doğrudan indirir. ${store?.enabled && store.url ? 'İngilizce sayfada Windows için önerilen Microsoft Store, aynı programı kurmanın başka bir yoludur. İkisinden birini seçmeniz yeterli.<br>' : ''}
          <a href="/#download" hreflang="en">Diğer indirme seçenekleri (İngilizce)</a></p>` : ''}
      </div>
      <figure>
        <img src="/media/arch-plan-960.webp" srcset="/media/arch-plan-960.webp 960w, /media/arch-plan-1600.webp 1600w" width="960" height="540" sizes="(max-width: 900px) 100vw, 55vw" fetchpriority="high" alt="Desk2D’de duvarları ve kapı açıklıklarını gösteren kat planı">
        <figcaption class="mono">Desk2D · Kat planı</figcaption>
      </figure>
    </section>
    <section id="baslangic" class="tr-section">
      <h2>İlk çiziminiz: 100 × 60 birimlik bir dikdörtgen</h2>
      <p><strong lang="en">Quick setup</strong> penceresi açılırsa <strong lang="en">Start with</strong> listesinden <strong lang="en">Blank drawing</strong> seçeneğini seçin ve <strong lang="en">Start drawing</strong> düğmesine tıklayın. Örnek çizim zaten açıksa sol üstteki <strong lang="en">+ New</strong> ile boş bir çizim açın.</p>
      <ol class="tr-grid">
        <li><span class="tr-label mono">01</span><h3>Dikdörtgeni çizin</h3>
          <p>Alttaki <strong lang="en">Command</strong> satırına sırasıyla <code>RECTANG</code>, <code>0,0</code> ve <code>@100,60</code> yazın. Her girişten sonra <kbd>Enter</kbd> tuşuna basın.</p>
          <p>İlk köşeden sağa 100, yukarı 60 birim uzanan bir dikdörtgen göreceksiniz.</p></li>
        <li><span class="tr-label mono">02</span><h3>F2D olarak kaydedin</h3>
          <p><kbd>Esc</kbd> tuşuna basın. Sol üstten <strong lang="en">File</strong> → <strong lang="en">Save As…</strong> yolunu izleyin. DWG seçili gelebilir. Çalışma dosyanız için <strong lang="en">Desk2D Project</strong> (.F2D) kartını seçin.</p>
          <p>Düğmedeki adın <code>.f2d</code> ile bittiğini kontrol edip tıklayın (örneğin <strong lang="en">Save Drawing1.f2d</strong>). Kayıt penceresi açılırsa bir klasör seçip kaydedin.</p></li>
        <li><span class="tr-label mono">03</span><h3>Dosyayı kontrol edin</h3>
          <p>İndirme tamamlanana kadar bekleyin. <code>.f2d</code> dosyasını seçtiğiniz klasörde veya İndirilenler’de bulun.</p>
          <p><strong lang="en">Did the download finish?</strong> sorusu çıkarsa yalnızca dosyayı bulduktan sonra <strong lang="en">Download verified</strong> seçeneğine tıklayın. Emin değilseniz <strong lang="en">Not verified</strong> seçeneğini seçin ve çizimi açık tutun.</p></li>
      </ol>
      <div class="tr-grid tr-checks">
        <div><h3>Kaydı doğrulayın</h3>
          <p>Onay beklerken sekmede <code>.dwg *</code> yazabilir. <strong>*</strong> kaydedilmemiş değişiklikleri gösterir. Onaydan sonra dosya adı <code>.f2d</code> ile biter ve yıldız kaybolur.</p>
          <p><strong lang="en">Open</strong> ile dosyayı yeniden açın. Aynı adlı iki sekme varsa yeni açılan sekmede çalışın.</p></div>
        <div><h3>100 × 60 ölçüsünü kontrol edin</h3>
          <p><strong lang="en">Home</strong> sekmesinde <strong lang="en">Dist</strong> düğmesine tıklayın. Önce dikdörtgenin sol alt, sonra sağ üst köşesine tıklayın. İmlecin her köşeye tam oturmasını bekleyin.</p>
          <p>Komut satırının üstünde genişlik <code>dX = 100.00</code>, yükseklik <code>dY = 60.00</code> olmalı. <strong lang="en">Distance</strong> ise köşegen uzunluğudur (116,62).</p></div>
        <div><h3>Çalışma dosyanızı saklayın</h3>
          <p><strong>F2D</strong> düzenlemeye devam edeceğiniz çalışma dosyasıdır. <strong>DWG</strong> başka CAD programlarıyla paylaşabileceğiniz bir kopyadır.</p>
          <p>DWG kopyasında bazı renkler değişebilir veya proje bilgileri kaybolabilir. Komut satırının hemen üzerindeki uyarıları kontrol edin ve F2D dosyanızı saklayın.</p></div>
      </div>
      ${demo ? `<a class="btn btn--primary tr-start" href="${esc(demo)}" target="_blank" rel="noopener" data-track-event="cta_launch_app" data-track-label="tr-browser">Çizime başla <span class="sr-only">(yeni sekme)</span></a>` : ''}
    </section>
    ${lessons}
    <section id="sorular" class="tr-section">
      <h2>Sık sorulan sorular</h2>
      <details><summary>Üyelik veya abonelik gerekiyor mu?</summary><p>Hayır. Desk2D ücretsiz ve açık kaynaklıdır. Çizim yapmak için hesap açmanız gerekmez. <a href="${esc(config.links?.repository || "https://github.com/owskov/Desk2D")}" hreflang="en">Kaynak kodu (İngilizce)</a></p></details>
      <details><summary>Çizimim nereye kaydedilir?</summary><p>Dosyalarınız cihazınızda işlenir. Tarayıcıda çalışıyorsanız sekmeyi kapatmadan önce kaydettiğiniz dosyanın bilgisayarınızda olduğunu kontrol edin. Tarayıcınız dosyayı İndirilenler klasörüne kaydedebilir.</p></details>
      <details><summary>Bu sayfada hangi veriler toplanır?</summary><p>Çerez tercihinizi kaydederiz. İzin verirseniz bu sayfaya yapılan ziyaretleri ve tarayıcıda açma, indirme ve video bağlantılarına yapılan tıklamaları ölçeriz. Çizimleriniz bu istatistiklere dahil edilmez. YouTube bağlantıları ayrı bir sitede açılır.</p><a href="/cookies/" hreflang="en">Çerez politikası (İngilizce)</a></details>
    </section>
  </main>
  <footer class="container tr-bar"><a href="#top">Başa dön ↑</a>
    <a href="/feedback/" hreflang="en">Geri bildirim (İngilizce)</a>
    <a href="${esc(config.links?.repository || "https://github.com/owskov/Desk2D")}" hreflang="en">Kaynak kodu (İngilizce)</a>
    <div class="tr-preferences">
      <span role="status" data-cookie-status data-msg-pending="Henüz seçim yapılmadı" data-msg-accepted="İstatistikler açık" data-msg-declined="Yalnızca gerekli çerezler"></span>
      <button class="btn btn--quiet" type="button" data-cookie-settings-open>Çerez ayarları</button>
    </div>
  </footer>
  ${renderCookieUi({ cookieBanner }, config, '/cookies/')}
  <script src="/assets/main.js" defer></script>
  <script src="/assets/analytics.js" defer></script>
</body>
</html>`;
}
