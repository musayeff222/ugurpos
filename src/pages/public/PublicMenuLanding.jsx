import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import WhatsappFloatButton from "../../components/oses-site/WhatsappFloatButton";
import QrSocialLinks from "../../components/public/QrSocialLinks";
import { useLocale } from "../../context/LocaleContext";
import { findNearestBranch, requestUserLocation } from "../../utils/geo";
import { fetchPublicBranchMenu, fetchPublicFirmMenu, getPublicProductImageSrc } from "../../utils/qrMenuPublic";
import { getBranchLabel } from "../../utils/branchDisplay";
import { formatPublicMoney } from "../../utils/publicMoney";
import { getWebConfig, isWebItemEnabled, DEFAULT_MENU_WEB_CONFIG as defaults } from "../../utils/menuWebConfig";
import { getLastBranchId, loadBranchCart } from "../../utils/qrMenuStorage";
import { seedImageForProduct } from "../../utils/cigkofteSiteImages";
import { isGramUnit } from "../../utils/grams";
import { DEFAULT_LOGO_URL, BRAND_NAME } from "../../constants/brand";
import "../../styles/istanbul-home.css";

const paths = {
  pin: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  bag: "M4 7h16l1 14H3L4 7ZM8 10V6a4 4 0 0 1 8 0v4",
  menu: "M3 6h18M3 12h18M3 18h18",
  close: "m5 5 14 14M5 19 19 5",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-8 10 0 20 8-10 0-20",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  down: "m6 9 6 6 6-6",
};
function Icon({ name }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function Seal() {
  return (
    <svg className="ih-seal" viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <path id="ih-ring" d="M60 60m-41 0a41 41 0 1 1 82 0a41 41 0 1 1-82 0" />
      </defs>
      <circle
        cx="60"
        cy="60"
        r="55"
        fill="#b52b19"
        stroke="#b52b19"
        strokeWidth="7"
        strokeDasharray="1 6.2"
        strokeLinecap="round"
      />
      <text fill="#fff5d6" fontSize="11.8" fontWeight="800" letterSpacing="2.2">
        <textPath href="#ih-ring" textLength="255">
          İSTANBUL ✦ ÇİĞKÖFTE ✦{" "}
        </textPath>
      </text>
      <g fill="none" stroke="#fff5d6" strokeWidth="2.7" strokeLinejoin="round" strokeLinecap="round">
        <path d="M34 78q23-6 29-29c4-12 23-5 17 8Q70 80 34 78ZM72 44q0-9 11-10M62 51l8-1 3 6 8-1M54 70q8-4 13-12" />
      </g>
    </svg>
  );
}

// Keep merchant uploads, excluding legacy third-party sample artwork.
const custom = (item) => isWebItemEnabled(item) && item.imageUrl && !/^\/(images\/)?oses\//.test(item.imageUrl);
const lower = (text) =>
  String(text ?? "")
    .toLocaleLowerCase("az")
    .replace(/ı/g, "i");

export default function PublicMenuLanding() {
  const { lang, setLang, t } = useLocale();
  const tr = lang === "tr";
  const [data, setData] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [geo, setGeo] = useState("");
  const [nearest, setNearest] = useState(null);
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [slide, setSlide] = useState(0);

  const searchField = useRef(null);
  const { hash } = useLocation();
  const firm = data?.firm;
  const branches = data?.branches || [];
  const web = getWebConfig(firm);
  const last = getLastBranchId();
  const cart = last ? loadBranchCart(last) : [];
  const source =
    nearest?.branch ||
    branches.find((b) => b.id === last) ||
    branches.find((b) => b.menuAcceptOrders && b.isOpen) ||
    branches.find((b) => b.menuAcceptOrders) ||
    branches[0];
  const menuPath = source ? "/m/branch/" + source.id : "#subeler";
  const slides = web.showPromoSlider ? web.promoSlides.filter(custom) : [];
  const strips = web.showOrderStrip ? web.orderStrip.filter(custom) : [];
  const banners = web.showCampaigns ? web.campaignBanners.filter(custom) : [];
  if (web.showLezzetlerBanner && custom({ imageUrl: web.lezzetlerImageUrl }))
    banners.push({ imageUrl: web.lezzetlerImageUrl, action: "branches" });
  const features = web.showFeatures
    ? web.features.filter(
        (item, i) =>
          isWebItemEnabled(item) &&
          (item.title !== defaults.features[i].title ||
            item.desc !== defaults.features[i].desc ||
            item.iconUrl !== defaults.features[i].iconUrl),
      )
    : [];
  const title = firm?.menuTitle || BRAND_NAME;
  const menu = tr ? "Menü" : "Menyu";
  const branchLabel = t("qr.nav.branches");
  const order = t("qr.orderNow");
  const pick = tr ? "Şube seç" : "Filial seç";
  const products = preview?.products || [];
  const groups = preview?.groups?.filter((g) => products.some((p) => p.groupId === g.id)) || [];
  const shown = products.filter((p) => !group || p.groupId === group);
  const matches = branches
    .filter((b) => lower([b.name, b.address, b.branchNo].join(" ")).includes(lower(search.trim())))
    .sort((a, b) => Number(b.id === nearest?.branch.id) - Number(a.id === nearest?.branch.id));

  useEffect(() => {
    let current = true;
    fetchPublicFirmMenu()
      .then((result) => {
        if (!current) return;
        setData(result);
        if (!localStorage.getItem("ugurpos_lang") && result.firm?.defaultLang)
          setLang(result.firm.defaultLang === "tr" ? "tr" : "az");
      })
      .catch(() => current && setError("menu"));
    return () => {
      current = false;
    };
  }, [setLang]);

  useEffect(() => {
    if (!source) return;
    let current = true;
    setPreview(null);
    setGroup("");
    setExpanded(false);
    fetchPublicBranchMenu(source.id)
      .then((result) => current && setPreview(result))
      .catch(() => current && setPreview({}));
    return () => {
      current = false;
    };
  }, [source?.id]);

  useEffect(() => {
    const old = document.title;
    document.title = title + " · " + menu;
    return () => {
      document.title = old;
    };
  }, [title, menu]);
  useEffect(() => {
    if (data && hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash, data]);

  useEffect(() => {
    if (slides.length < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setSlide((i) => (i + 1) % slides.length), 6500);
    return () => clearInterval(timer);
  }, [slides.length]);

  async function locate() {
    setGeo("busy");
    try {
      const { lat, lng } = await requestUserLocation();
      const match = findNearestBranch(
        branches.filter((b) => b.lat != null && b.lng != null),
        lat,
        lng,
      );
      if (!match || match.distanceKm > 80) {
        setGeo("far");
        return;
      }
      setNearest(match);
      setSearch("");
      setGeo("");
    } catch {
      setGeo("error");
      searchField.current?.focus();
    }
  }

  const brand = (
    <a className="ih-brand" href="#top" onClick={() => setOpen(false)}>
      <img
        src={firm?.logoUrl || "/icons/cigkofte-192.png"}
        onError={(e) => {
          if (!e.currentTarget.src.endsWith(DEFAULT_LOGO_URL)) e.currentTarget.src = DEFAULT_LOGO_URL;
        }}
        alt=""
      />
      <span>{title}</span>
    </a>
  );
  const links = (
    <>
      <a href="#mehsullar">{menu}</a>
      <a href="#subeler">{branchLabel}</a>
      {banners.length > 0 && <a href="#kampanyalar">{t("qr.nav.campaigns")}</a>}
      {web.showFranchise && <Link to="/m/franchise">{tr ? "Franchise" : "Françayz"}</Link>}
      <a href="#iletisim">{t("qr.nav.contact")}</a>
    </>
  );

  return (
    <div
      className="ps-shell ih"
      id="top"
      lang={tr ? "tr" : "az"}
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <header>
        <div className="ih-wrap ih-bar">
          {brand}
          <nav id="ih-nav" className={open ? "is-open" : ""} onClick={() => setOpen(false)}>
            {links}
          </nav>
          <label className="ih-lang">
            <Icon name="globe" />
            {tr ? "TR" : "AZ"}
            <Icon name="down" />
            <select aria-label="Dil seçin" value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="az">Azərbaycan dili</option>
              <option value="tr">Türkçe</option>
            </select>
          </label>
          <Link
            className="ih-btn"
            to={cart.length ? "/m/branch/" + last + "/cart" : "/m#subeler"}
            onClick={() => {
              setOpen(false);
              if (!cart.length) document.getElementById("subeler")?.scrollIntoView();
            }}
          >
            <Icon name="bag" />
            {cart.length ? t("qr.myCart") + " (" + cart.length + ")" : order}
          </Link>
          <button
            className="ih-toggle"
            aria-label={menu}
            aria-expanded={open}
            aria-controls="ih-nav"
            onClick={() => setOpen(!open)}
          >
            <Icon name={open ? "close" : "menu"} />
          </button>
        </div>
      </header>

      <main onClick={() => setOpen(false)}>
        <section className="ih-hero">
          <div className="ih-wrap ih-grid">
            <div className="ih-copy">
              <div className="ih-kicker">İSTANBUL ÇİĞKÖFTE</div>
              <h1>
                {tr ? "İstanbul lezzeti" : "İstanbul ləzzəti"}
                <br />
                <em>
                  {tr ? "bir dürümde." : "bir dürümdə."}
                  <svg viewBox="0 0 355 22" aria-hidden="true">
                    <path fill="#eba124" d="M1 19Q108-9 322 6L301 7L355 14Q186 5 13 22L27 18Z" />
                  </svg>
                </em>
              </h1>
              <p>
                {tr
                  ? "İnce lavaş, taze yeşillikler, nar ekşisi ve bol baharatlı çiğköfte. Favorini seç, siparişini ver."
                  : "Nazik lavaş, təzə göyərti, narşərab və ədviyyatlı çiğköftə. Sevdiyin dadı seç, sifarişini ver."}
              </p>
              <div className="ih-actions">
                <a className="ih-btn" href="#mehsullar">
                  {tr ? "Menüyü incele" : "Menyuya bax"}
                  <Icon name="arrow" />
                </a>
                <a className="ih-btn ih-light" href="#subeler">
                  <Icon name="pin" />
                  {pick}
                </a>
              </div>
            </div>
            <div className="ih-photo">
              <img
                fetchPriority="high"
                src="/images/landing/durum.webp"
                alt={
                  tr ? "Çiğköfte dürüm ve limonlu çiğköfte tabağı" : "Çiğköftə dürümü və limonlu çiğköftə boşqabı"
                }
              />
              <Seal />
            </div>
          </div>
        </section>

        {slides.length > 0 && (
          <div className="ih-wrap ih-slides">
            <a href="#subeler">
              <img src={slides[slide].imageUrl} alt={slides[slide].alt || order} />
            </a>
            {slides.length > 1 && (
              <div>
                {slides.map((s, i) => (
                  <button
                    key={s.id}
                    aria-label={"Banner " + (i + 1)}
                    aria-pressed={i === slide}
                    onClick={() => setSlide(i)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        <section className="ih-wrap ih-section" id="mehsullar">
          <div className="ih-heading">
            <h2>{tr ? "Menümüz" : "Menyumuz"}</h2>
            {source && (
              <Link className="ih-link" to={menuPath}>
                {tr ? "Tüm menü" : "Tam menyu"}
                <Icon name="arrow" />
              </Link>
            )}
          </div>
          {source && (
            <a href="#subeler" className="ih-source">
              <Icon name="pin" />
              {getBranchLabel(source)}
              <Icon name="down" />
            </a>
          )}
          {groups.length > 0 && (
            <div className="ih-filters">
              {[{ id: "", name: tr ? "Tümü" : "Hamısı" }, ...groups].map((g) => (
                <button
                  key={g.id}
                  aria-pressed={group === g.id}
                  onClick={() => {
                    setGroup(g.id);
                    setExpanded(false);
                  }}
                >
                  {g.name}
                </button>
              ))}
            </div>
          )}
          {error ? (
            <button className="ih-link" onClick={() => window.location.reload()}>
              {tr ? "Tekrar dene" : "Yenidən yüklə"} ↻
            </button>
          ) : !data || (source && !preview) ? (
            <p role="status">{t("qr.loadingMenu")}</p>
          ) : !shown.length ? (
            <p className="ih-empty">
              {tr ? "Menü henüz hazır değil." : "Menyu hələ hazır deyil."} <a href="#subeler">{pick} →</a>
            </p>
          ) : (
            <div className="ih-products">
              {shown.slice(0, expanded ? undefined : 8).map((p) => {
                const image = getPublicProductImageSrc(source.id, p) || seedImageForProduct(p);
                return (
                  <Link key={p.id} to={menuPath} state={{ productName: p.name }} className="ih-product">
                    <div>
                      {image ? (
                        <img
                          src={image}
                          alt=""
                          loading="lazy"
                          onError={(e) => {
                            e.currentTarget.hidden = true;
                          }}
                        />
                      ) : null}
                    </div>
                    <h3>{p.name}</h3>
                    <span>
                      {formatPublicMoney(p.price1)}
                      {isGramUnit(p.unit) ? (tr ? " / kg" : " / kq") : ""}
                      <Icon name="arrow" />
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
          {shown.length > 8 && (
            <button className="ih-btn ih-light ih-more" onClick={() => setExpanded(!expanded)}>
              {expanded ? "Daha az" : tr ? "Tümünü göster" : "Hamısını göstər"}
            </button>
          )}
        </section>

        {strips.length > 0 && (
          <div className="ih-wrap ih-banners">
            {strips.map((item) => (
              <a key={item.id} href={item.action === "campaigns" && banners.length ? "#kampanyalar" : "#subeler"}>
                <img loading="lazy" src={item.imageUrl} alt={item.alt || order} />
              </a>
            ))}
          </div>
        )}
        {banners.length > 0 && (
          <section id="kampanyalar" className="ih-wrap ih-section">
            <h2>{t("qr.nav.campaigns")}</h2>
            <div className="ih-banners">
              {banners.map((b, i) => (
                <a key={i} href="#subeler">
                  <img loading="lazy" src={b.imageUrl} alt={b.alt || order} />
                </a>
              ))}
            </div>
          </section>
        )}

        <section id="subeler" className="ih-locations">
          <div className="ih-wrap ih-section">
            <div className="ih-heading">
              <h2>{branchLabel}</h2>
              <button className="ih-link" onClick={locate} disabled={!branches.length || geo === "busy"}>
                <Icon name="pin" />
                {geo === "busy" ? "…" : tr ? "En yakın şubeyi bul" : "Ən yaxın filialı tap"}
              </button>
            </div>
            <label className="ih-search">
              <Icon name="search" />
              <input
                type="search"
                ref={searchField}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("qr.searchBranch")}
                aria-label={t("qr.searchBranch")}
              />
            </label>
            {geo === "error" && (
              <p role="status">
                {tr ? "Konum alınamadı. Şube adını yazın." : "Məkan müəyyən edilmədi. Filialın adını yazın."}
              </p>
            )}
            {geo === "far" && (
              <p role="status">{tr ? "Yakında şube bulunamadı." : "Yaxınlıqda filial tapılmadı."}</p>
            )}
            {!matches.length && <p>{tr ? "Şube bulunamadı." : "Filial tapılmadı."}</p>}
            <div className="ih-stores">
              {matches.map((b) => (
                <Link key={b.id} to={"/m/branch/" + b.id}>
                  <span className={b.isOpen ? "ih-open" : ""}>
                    {b.isOpen ? t("qr.openNow") : t("qr.closedNow")}
                  </span>
                  <h3>{getBranchLabel(b)}</h3>
                  {b.address && <p>{b.address}</p>}
                  <strong>
                    {b.openTime} – {b.closeTime}
                    {b.id === nearest?.branch.id ? " · " + nearest.distanceKm.toFixed(1) + " km" : ""}
                    <Icon name="arrow" />
                  </strong>
                </Link>
              ))}
            </div>
          </div>
        </section>

        {features.length > 0 && (
          <div className="ih-wrap ih-features">
            {features.map((f, i) => (
              <div key={i}>
                {f.iconUrl && <img loading="lazy" src={f.iconUrl} alt="" />}
                <h3>{f.title}</h3>
                <p>{f.desc}</p>
              </div>
            ))}
          </div>
        )}
        {web.showFranchise && (
          <section id="franchise" className="ih-wrap ih-partner">
            <div>
              <h2>{tr ? "İstanbul Çiğköfte’ye ortak olun" : "İstanbul Çiğköftənin tərəfdaşı olun"}</h2>
              <Link className="ih-btn" to="/m/franchise">
                {t("franchise.cta")}
                <Icon name="arrow" />
              </Link>
            </div>
            <img src="/images/franchise/banner.jpg" loading="lazy" alt={BRAND_NAME} />
          </section>
        )}
      </main>
      <footer id="iletisim">
        <div className="ih-wrap">
          {brand}
          <nav>{links}</nav>
          <div className="ih-contact">
            {web.contactPhone && <a href={"tel:" + web.contactPhone}>{web.contactPhone}</a>}
            {web.contactEmail && <a href={"mailto:" + web.contactEmail}>{web.contactEmail}</a>}
            <QrSocialLinks social={firm?.social || {}} />
          </div>
          <small>
            © {new Date().getFullYear()} {title}
          </small>
        </div>
      </footer>
      {firm && <WhatsappFloatButton firm={firm} />}
    </div>
  );
}
