// Clave — site vitrine.
// Toutes les animations sont en CSS : ce script pose seulement des classes
// et tient à jour les liens de téléchargement.

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// Apparition des blocs au défilement : style.css anime la classe « is-in »
const revealed = document.querySelectorAll("[data-reveal]");
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("is-in");
      observer.unobserve(entry.target);
    }
  }, { rootMargin: "0px 0px -10% 0px", threshold: 0.2 });
  revealed.forEach((el) => observer.observe(el));
} else {
  revealed.forEach((el) => el.classList.add("is-in"));
}

// Met en avant l’installateur du système du visiteur (un iPad se présente comme un Mac tactile)
const platformName = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || "").toLowerCase();
const isTouchMac = platformName.includes("mac") && navigator.maxTouchPoints > 1;
const os = platformName.includes("win") ? "windows" : platformName.includes("mac") && !isTouchMac ? "mac" : null;
const installers = document.querySelectorAll(".download-actions [data-os]");
const recommended = os && document.querySelector(`.download-actions [data-os="${os}"]`);
if (recommended) {
  installers.forEach((link) => link.classList.toggle("is-secondary", link !== recommended));
  recommended.parentElement.prepend(recommended);
}
const heroDownload = document.querySelector("#hero-download");
const syncHeroDownload = () => {
  if (recommended && heroDownload) heroDownload.href = recommended.href;
};
syncHeroDownload();

// Liens vers les installateurs de la dernière version publiée ; en cas d’échec, les liens statiques restent valides
fetch("https://api.github.com/repos/Sch0606/app-mdp/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
  .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
  .then((release) => {
    const asset = (pattern) => release.assets?.find((item) => pattern.test(item.name))?.browser_download_url;
    const urls = {
      windows: asset(/x64-setup\.exe$/i) || asset(/\.msi$/i),
      mac: asset(/universal\.dmg$/i) || asset(/\.dmg$/i),
    };
    installers.forEach((link) => {
      const url = urls[link.dataset.os];
      if (url) link.href = url;
    });
    syncHeroDownload();
    const changelog = document.querySelector("#changelog-link");
    if (changelog && release.html_url) changelog.href = release.html_url;
    if (release.tag_name) {
      const label = `Version ${release.tag_name.replace(/^v/, "")}`;
      document.querySelectorAll("[data-version]").forEach((el) => { el.textContent = label; });
    }
  })
  .catch(() => {});

// Galerie : flèches précédent / suivant, désactivées aux extrémités
const gallery = document.querySelector(".gallery");
const paddles = [...document.querySelectorAll(".paddle")];
if (gallery && paddles.length === 2) {
  const step = () => {
    const card = gallery.querySelector(".card");
    const gap = parseFloat(getComputedStyle(card.parentElement).columnGap) || 0;
    return card.getBoundingClientRect().width + gap;
  };
  const update = () => {
    const end = gallery.scrollWidth - gallery.clientWidth - 2;
    paddles[0].disabled = gallery.scrollLeft <= 2;
    paddles[1].disabled = gallery.scrollLeft >= end;
  };
  for (const paddle of paddles) {
    paddle.addEventListener("click", () => {
      gallery.scrollBy({ left: Number(paddle.dataset.dir) * step(), behavior: reduceMotion.matches ? "auto" : "smooth" });
    });
  }
  gallery.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  update();
}

// Menu des petits écrans : se referme après un choix, ou si l’écran s’élargit
const menu = document.querySelector("#nav-menu");
if (menu && "hidePopover" in menu) {
  const close = () => {
    if (menu.matches(":popover-open")) menu.hidePopover();
  };
  menu.querySelectorAll("a").forEach((link) => link.addEventListener("click", close));
  window.matchMedia("(min-width: 735px)").addEventListener("change", (event) => {
    if (event.matches) close();
  });
}
