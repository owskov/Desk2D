// Standalone Simplified Chinese introduction. Only the two complete locales have translated subpages.
import { APP_ICON, BRAND_SVG, DL_ICON, esc, renderCookieUi, renderHead } from './render-pages.mjs';

export const BILIBILI_CHANNEL_URL = 'https://space.bilibili.com/3747599385365764';

const cookieBanner = {
  ariaLabel: 'Cookie 偏好',
  title: 'Cookie 偏好设置',
  body: '我们用 Cookie 保存你的选择。如果你同意，我们会统计访问和点击。',
  policyLink: 'Cookie 政策（英文）',
  acceptBtn: '允许统计',
  necessaryBtn: '仅限必要 Cookie',
  settingsTitle: 'Cookie 设置',
  settingsDesc: '你可以随时更改自己的偏好。',
  necessaryTitle: '必要 Cookie',
  necessaryDesc: '保存你的 Cookie 偏好（d2d_consent）。',
  necessaryBadge: '始终开启',
  analyticsTitle: '统计',
  analyticsDesc: '我们统计访问次数、来源网站的域名和点击。会话 Cookie（d2d_sid）有效期为 30 分钟。没有广告，也没有跨网站跟踪。',
  saveBtn: '保存偏好',
  closeAria: '关闭 Cookie 设置',
};

const videos = [
  ['minute-draw', '按尺寸绘制房间平面图', '用 ORTHO 锁定方向。用 LINE 绘制墙体，用 RECTANG 绘制桌子。'],
  ['minute-measure', '测量长度和面积', '用 DIST 点选墙的两端。用 AREA 依次点选房间的各个角点。'],
  ['minute-pdf', '将平面图导出为 PDF', '选择纸张尺寸和方向，把比例设为 1:50，然后检查预览。'],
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
  return links ? `<section class="tr-section" id="shipin">
    <h2>在一张房间平面图上练习</h2>
    <p>视频中显示的是 Desk2D 的英文界面。这三个 YouTube 视频目前没有中文配音或中文字幕。</p>
    <div class="tr-grid tr-lessons">${links}</div>
    <p>带中文配音的 Desk2D 视频可以在 <a href="${BILIBILI_CHANNEL_URL}" target="_blank" rel="noopener">Desk2D 的 Bilibili 频道 ↗</a> 观看。</p>
  </section>` : '';
}

export function renderChinesePage({ config, youtubeData }) {
  const demo = config.demo?.url;
  const setup = config.downloads?.primary;
  const store = config.downloads?.microsoftStore;
  const lessons = renderLessons(youtubeData.videos);
  const title = 'Desk2D – 免费 2D CAD 软件 | 支持 DWG 和 DXF';
  const description = '打开 DWG 和 DXF 文件，绘制带尺寸的技术图纸，并导出为 PDF。跟随中文分步指南，用 Desk2D 完成你的第一张图纸。';
  const head = renderHead({
    t: { locale: 'zh_CN', otherLocale: 'en_US', ogImage: '/media/og-card.png', ogImageAlt: '用 Desk2D 绘制技术图纸' },
    lang: 'zh-Hans', slug: '', title, description, config, jsonLdTag: '',
  });
  return `${head}
<body class="tr-page zh-page" id="top">
  <a class="skip-link" href="#main">跳到主要内容</a>
  <header class="container tr-bar">
    <a class="brand-lockup" href="/zh/">${BRAND_SVG}<span class="brand-lockup__name">Desk2D</span></a>
    <nav aria-label="页面目录">
      <a href="#kaishi">第一张图纸</a>
      ${lessons ? '<a href="#shipin">视频</a>' : ''}
      <a href="#wenda">常见问题</a>
    </nav>
    <nav aria-label="语言">
      <a class="topbar__lang mono" href="/" lang="en" hreflang="en" aria-label="English" data-track-event="lang_switch" data-track-label="en">EN</a>
      <a class="topbar__lang mono" href="/da/" lang="da" hreflang="da" aria-label="Dansk" data-track-event="lang_switch" data-track-label="da">DA</a>
      <a class="topbar__lang mono" href="/tr/" lang="tr" hreflang="tr" aria-label="Türkçe" data-track-event="lang_switch" data-track-label="tr">TR</a>
      <span class="topbar__lang topbar__lang--zh" aria-current="page" lang="zh-Hans">中文</span>
    </nav>
  </header>
  <main class="container" id="main">
    <section class="tr-hero">
      <div>
        <p class="tr-label mono">免费 2D CAD · 开源</p>
        <h1>立即开始<wbr>按尺寸绘图。</h1>
        <p class="tr-intro">打开 DWG 和 DXF 文件，按尺寸绘图，并导出 PDF 与他人分享。</p>
        <p class="tr-note">应用目前还没有中文界面。本指南使用英文菜单名称。</p>
        ${demo ? '<p class="tr-device">请在电脑上使用 Chrome 或 Edge 浏览器。</p>' : ''}
        <div class="tr-actions">
          ${demo ? `<a class="btn btn--primary btn--lg" href="${esc(demo)}" target="_blank" rel="noopener" data-track-event="cta_launch_app" data-track-label="zh-browser">${APP_ICON} 在浏览器中打开<span class="sr-only">（新标签页）</span></a>` : ''}
          ${setup?.url ? `<a class="btn btn--quiet btn--lg" href="${esc(setup.redirectPath || setup.url)}" data-track-event="cta_download" data-track-label="zh-windows">${DL_ICON} 下载 Windows 版（.exe）</a>` : ''}
        </div>
        ${setup?.url ? `<p class="tr-meta">${esc(config.release.platform)} · ${esc(setup.size)} · v${esc(config.release.version)}<br>
          此按钮会直接下载安装程序。${store?.enabled && store.url ? '英文页面向 Windows 用户推荐 Microsoft Store，它是安装同一程序的另一种方式。二者任选其一即可。<br>' : ''}
          <a href="/#download" hreflang="en">其他下载方式（英文）</a></p>` : ''}
      </div>
      <figure>
        <img src="/media/arch-plan-960.webp" srcset="/media/arch-plan-960.webp 960w, /media/arch-plan-1600.webp 1600w" width="960" height="540" sizes="(max-width: 900px) 100vw, 55vw" fetchpriority="high" alt="Desk2D 中显示墙体和门洞的平面图">
        <figcaption class="mono">Desk2D · 平面图</figcaption>
      </figure>
    </section>
    <section id="kaishi" class="tr-section">
      <h2>你的第一张图纸：100 × 60 个单位的矩形</h2>
      <p>如果出现 <strong lang="en">Quick setup</strong> 窗口，请在 <strong lang="en">Start with</strong> 列表中选择 <strong lang="en">Blank drawing</strong>，然后点击 <strong lang="en">Start drawing</strong>。如果已经打开了示例图纸，请点击左上角的 <strong lang="en">+ New</strong> 新建一张空白图纸。</p>
      <ol class="tr-grid">
        <li><span class="tr-label mono">01</span><h3>绘制矩形</h3>
          <p>在底部的 <strong lang="en">Command</strong> 命令行中依次输入 <code>RECTANG</code>、<code>0,0</code> 和 <code>@100,60</code>。每次输入后按 <kbd>Enter</kbd> 键。</p>
          <p>你会看到一个从第一个角点向右 100、向上 60 个单位的矩形。</p></li>
        <li><span class="tr-label mono">02</span><h3>保存为 F2D</h3>
          <p>按 <kbd>Esc</kbd> 键。在左上角依次点击 <strong lang="en">File</strong> → <strong lang="en">Save As…</strong>。默认可能选中 DWG。请为工作文件选择 <strong lang="en">Desk2D Project</strong>（.F2D）卡片。</p>
          <p>确认按钮上的文件名以 <code>.f2d</code> 结尾后再点击（例如 <strong lang="en">Save Drawing1.f2d</strong>）。如果弹出保存窗口，请选择一个文件夹并保存。</p></li>
        <li><span class="tr-label mono">03</span><h3>检查文件</h3>
          <p>等待下载完成。在你选择的文件夹或“下载”文件夹中找到 <code>.f2d</code> 文件。</p>
          <p>如果出现 <strong lang="en">Did the download finish?</strong> 提示，请在找到文件之后再点击 <strong lang="en">Download verified</strong>。如果不确定，请选择 <strong lang="en">Not verified</strong>，并保持图纸打开。</p></li>
      </ol>
      <div class="tr-grid tr-checks">
        <div><h3>确认已经保存</h3>
          <p>等待确认时，标签页上可能显示 <code>.dwg *</code>。<strong>*</strong> 表示有尚未保存的更改。确认之后，文件名以 <code>.f2d</code> 结尾，星号也会消失。</p>
          <p>用 <strong lang="en">Open</strong> 重新打开文件。如果有两个同名的标签页，请在新打开的标签页中继续操作。</p></div>
        <div><h3>检查 100 × 60 的尺寸</h3>
          <p>在 <strong lang="en">Home</strong> 选项卡中点击 <strong lang="en">Dist</strong> 按钮。先点击矩形的左下角，再点击右上角。等光标准确吸附到每个角点后再点击。</p>
          <p>命令行上方应显示宽度 <code>dX = 100.00</code>、高度 <code>dY = 60.00</code>。<strong lang="en">Distance</strong> 是对角线的长度，即 116.62。</p></div>
        <div><h3>保留你的工作文件</h3>
          <p><strong>F2D</strong> 是你可以继续编辑的工作文件。<strong>DWG</strong> 是可以与其他 CAD 软件共享的副本。</p>
          <p>DWG 副本中的某些颜色可能会改变，项目信息也可能丢失。请查看命令行正上方的警告，并保留你的 F2D 文件。</p></div>
      </div>
      ${demo ? `<a class="btn btn--primary tr-start" href="${esc(demo)}" target="_blank" rel="noopener" data-track-event="cta_launch_app" data-track-label="zh-browser">开始绘图 <span class="sr-only">（新标签页）</span></a>` : ''}
    </section>
    ${lessons}
    <section id="wenda" class="tr-section">
      <h2>常见问题</h2>
      <details><summary>需要注册账户或付费订阅吗？</summary><p>不需要。Desk2D 免费且开源。绘图无需注册账户。<a href="${esc(config.links?.repository || "https://github.com/owskov/Desk2D")}" hreflang="en">源代码（英文）</a></p></details>
      <details><summary>我的图纸保存在哪里？</summary><p>文件在你的设备上处理。如果在浏览器中使用，请在关闭标签页之前，确认保存的文件已经在你的电脑上。浏览器可能会把文件保存到“下载”文件夹。</p></details>
      <details><summary>本页面会收集哪些数据？</summary><p>我们会保存你的 Cookie 偏好。如果你同意，我们会统计本页面的访问量，以及对“在浏览器中打开”、下载按钮和 YouTube 视频链接的点击。你的图纸不包含在这些统计中。YouTube 和 Bilibili 链接会在其他网站中打开。</p><a href="/cookies/" hreflang="en">Cookie 政策（英文）</a></details>
    </section>
  </main>
  <footer class="container tr-bar"><a href="#top">返回顶部 ↑</a>
    <a href="/feedback/" hreflang="en">反馈（英文）</a>
    <a href="${esc(config.links?.repository || "https://github.com/owskov/Desk2D")}" hreflang="en">源代码（英文）</a>
    <div class="tr-preferences">
      <span role="status" data-cookie-status data-msg-pending="尚未选择" data-msg-accepted="统计已开启" data-msg-declined="仅限必要 Cookie"></span>
      <button class="btn btn--quiet" type="button" data-cookie-settings-open>Cookie 设置</button>
    </div>
  </footer>
  ${renderCookieUi({ cookieBanner }, config, '/cookies/')}
  <script src="/assets/main.js" defer></script>
  <script src="/assets/analytics.js" defer></script>
</body>
</html>`;
}
