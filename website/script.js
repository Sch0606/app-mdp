document.documentElement.classList.add("js");

// Bordure de la barre de navigation après défilement
const nav = document.querySelector(".nav");
const onScroll = () => nav.classList.toggle("scrolled", window.scrollY > 8);
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

// Apparition progressive des blocs
const revealed = document.querySelectorAll(".reveal");
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("in");
      observer.unobserve(entry.target);
    }
  }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
  revealed.forEach((el, i) => {
    el.style.transitionDelay = `${(i % 3) * 70}ms`;
    observer.observe(el);
  });
} else {
  revealed.forEach((el) => el.classList.add("in"));
}

// Met en avant le téléchargement adapté au système du visiteur
const platform = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent).toLowerCase();
const os = platform.includes("mac") ? "mac" : platform.includes("win") ? "windows" : null;
if (os) {
  const link = document.querySelector(`.os[data-os="${os}"]`);
  link?.classList.add("recommended");
  const label = document.querySelector("#hero-download span");
  if (label) label.textContent = `Télécharger pour ${os === "mac" ? "macOS" : "Windows"}`;
}
const syncHeroDownload = () => {
  const link = os && document.querySelector(`.os[data-os="${os}"]`);
  if (link) document.querySelector("#hero-download").href = link.href;
};
syncHeroDownload();

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Barre de progression de lecture
const progress = document.querySelector(".scroll-progress");
const onProgress = () => {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  progress?.style.setProperty("--progress", max > 0 ? (window.scrollY / max).toFixed(4) : 0);
};
window.addEventListener("scroll", onProgress, { passive: true });
onProgress();

// Inclinaison de la maquette selon la souris
const mock = document.querySelector(".mock");
const finePointer = window.matchMedia("(hover: hover) and (min-width: 981px)").matches;
if (mock && finePointer && !reduceMotion) {
  const hero = document.querySelector(".hero");
  hero.addEventListener("pointermove", (event) => {
    const rect = mock.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    mock.style.setProperty("--ry", `${(x * 10 - 3).toFixed(2)}deg`);
    mock.style.setProperty("--rx", `${(-y * 6).toFixed(2)}deg`);
  });
  hero.addEventListener("pointerleave", () => {
    mock.style.removeProperty("--ry");
    mock.style.removeProperty("--rx");
  });
}

// Halo qui suit le curseur sur les cartes
document.querySelectorAll(".card").forEach((card) => {
  card.addEventListener("pointermove", (event) => {
    const rect = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${event.clientX - rect.left}px`);
    card.style.setProperty("--my", `${event.clientY - rect.top}px`);
  });
});

// Compteurs animés et saisie simulée lorsqu'ils deviennent visibles
const formatNumber = (n) => n.toLocaleString("fr-FR").replace(/ /g, " ");
const countUp = (el) => {
  const target = Number(el.dataset.count);
  const start = performance.now();
  const duration = 1400;
  const frame = (now) => {
    const t = Math.min((now - start) / duration, 1);
    el.textContent = formatNumber(Math.round(target * (1 - Math.pow(1 - t, 3))));
    if (t < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
const typeText = (el) => {
  const text = el.dataset.text;
  let i = 0;
  el.textContent = "";
  const step = () => {
    el.textContent = text.slice(0, ++i);
    if (i < text.length) setTimeout(step, 55 + Math.random() * 40);
  };
  setTimeout(step, 400);
};
if ("IntersectionObserver" in window && !reduceMotion) {
  const once = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const el = entry.target;
      if (el.dataset.count) countUp(el);
      if (el.classList.contains("browser")) {
        el.classList.add("in-view");
        el.querySelectorAll(".typed").forEach(typeText);
      }
      once.unobserve(el);
    }
  }, { threshold: 0.4 });
  document.querySelectorAll("[data-count], .browser").forEach((el) => once.observe(el));
}

// Liens vers les installateurs de la dernière version publiée
const RELEASE_API = "https://api.github.com/repos/Sch0606/app-mdp/releases/latest";
fetch(RELEASE_API, { headers: { Accept: "application/vnd.github+json" } })
  .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
  .then((release) => {
    const find = (pattern) => release.assets?.find((asset) => pattern.test(asset.name))?.browser_download_url;
    const windows = find(/x64-setup\.exe$/i) || find(/\.msi$/i);
    const mac = find(/universal\.dmg$/i) || find(/\.dmg$/i);
    if (windows) document.querySelector('.os[data-os="windows"]').href = windows;
    if (mac) document.querySelector('.os[data-os="mac"]').href = mac;
    syncHeroDownload();
    const changelog = document.querySelector("#changelog-link");
    if (changelog && release.html_url) changelog.href = release.html_url;
    const version = document.querySelector("#version-label");
    if (version && release.tag_name) version.textContent = `Version ${release.tag_name.replace(/^v/, "")}`;
  })
  .catch(() => { /* les liens statiques restent valides */ });

// Surligne dans le menu la section en cours de lecture
const navLinks = [...document.querySelectorAll(".nav-links a")];
const sections = [...document.querySelectorAll("main section[id]")];
const onSpy = () => {
  const line = window.innerHeight * 0.35;
  let current = null;
  for (const section of sections) if (section.getBoundingClientRect().top <= line) current = section;
  navLinks.forEach((link) => {
    const active = current && link.getAttribute("href") === `#${current.id}`;
    link.classList.toggle("active", Boolean(active));
    if (active) link.setAttribute("aria-current", "true"); else link.removeAttribute("aria-current");
  });
};
window.addEventListener("scroll", onSpy, { passive: true });
onSpy();
