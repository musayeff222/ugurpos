import DesignSwitch from "./DesignSwitch";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useWebOrders } from "../context/WebOrdersContext";
import { useLocale } from "../context/LocaleContext";
import { mobileMenuItems } from "../data/mobileMenu";
import { useOffline } from "../offline/OfflineContext";
import { offlineNavigation } from "../offline/paths";
import { loginPathForAccount } from "../utils/authRedirect";
import "../styles/mobile-menu.css";

export default function MobileMenu({ overlay = false, onClose }) {
  const navigate = useNavigate();
  const { user, logout, isStaffUser, activeStaffRole, canCashExpense } = useAuth();
  const { pendingCount } = useWebOrders();
  const { t } = useLocale();
  const { isOnline } = useOffline();
  const isCashier = isStaffUser && String(activeStaffRole || "").toLocaleLowerCase("tr").includes("kasiyer");
  const gridItems = !isOnline
    ? offlineNavigation.filter((item) => item.path !== "/sales")
    : mobileMenuItems.filter((item) => item.path !== "/sales");

  const handleItem = (path) => {
    navigate(path);
    onClose?.();
  };

  const handleLogout = () => {
    const next = loginPathForAccount(user);
    logout();
    navigate(next);
  };

  return (
    <div className={`mobile-menu ${overlay ? "mobile-menu-overlay" : "mobile-menu-page"}`}>
      <div className="mobile-hero">
        <div className="mobile-hero-top">
          {overlay ? (
            <button type="button" className="mobile-hero-icon-btn" onClick={onClose} aria-label="Kapat">
              <i className="fa fa-arrow-left" />
            </button>
          ) : (
            <span className="mobile-hero-spacer" />
          )}
          <h1 className="mobile-hero-title">UgurPOS</h1>
          <div className="mobile-hero-actions">
            <DesignSwitch compact />
            <Link to="/profile" className="mobile-hero-icon-btn" onClick={onClose}>
              <i className="fa fa-user-circle-o" />
            </Link>
            <Link to="/notices" className="mobile-hero-icon-btn" onClick={onClose}>
              <i className="fa fa-bell-o" />
            </Link>
            <button type="button" className="mobile-hero-icon-btn" onClick={handleLogout} aria-label="Çıkış">
              <i className="fa fa-sign-out" />
            </button>
          </div>
        </div>
        <p className="mobile-hero-firm">{user?.firmName || "Firma"}</p>
        <p className="mobile-hero-role">{user?.staffRole || "Yönetici"}</p>
      </div>

      <div className="mobile-menu-body">
        <button
          type="button"
          className="mobile-menu-sales-cta"
          onClick={() => handleItem("/sales")}
        >
          <i className="fa fa-calculator" />
          <span>{t("nav.sales")}</span>
        </button>
        {(isCashier || !isOnline) && canCashExpense && (
          <button
            type="button"
            className="mobile-menu-sales-cta mobile-menu-sales-cta--secondary"
            onClick={() => handleItem("/cash-expense")}
          >
            <i className="fa fa-money" />
            <span>Kassadan Xərc</span>
          </button>
        )}
        {(!isCashier || !isOnline) && (
          <div className="mobile-menu-grid">
            {gridItems.map((item) => (
            <button
              key={item.path + item.label}
              type="button"
              className="mobile-menu-card"
              onClick={() => handleItem(item.path)}
            >
              <i className={`fa ${item.icon} mobile-menu-card-icon`} />
              <span className="mobile-menu-card-label">{item.labelKey ? t(item.labelKey) : item.label}</span>
              {item.badge === "webOrders" && pendingCount > 0 && (
                <span className="mobile-menu-badge">{pendingCount}</span>
              )}
            </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
