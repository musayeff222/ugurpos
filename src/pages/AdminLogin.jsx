import DesignSwitch from "../components/DesignSwitch";
import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import DesktopQuitButton from "../components/DesktopQuitButton";
import { useAuth } from "../context/AuthContext";
import { getPostLoginPath } from "../utils/authRedirect";
import "../styles/login.css";
import "../styles/admin.css";

export default function AdminLogin() {
  const { login, logout, isAuthenticated, isAdmin, isBranchUser, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");


  if (isAuthenticated && isAdmin) {
    return <Navigate to="/admin" replace />;
  }

  if (isAuthenticated && isBranchUser) {
    return <Navigate to={getPostLoginPath(user)} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email.trim() || !password.trim()) {
      setError("E-posta ve parola girin.");
      return;
    }
    setError("");
    try {
      const account = await login(email.trim(), password);
      if (account.role !== "admin") {
        logout();
        setError("Bu giriş yalnızca yöneticiler içindir. Şube girişi için POS sayfasını kullanın.");
        return;
      }
      navigate(location.state?.from?.pathname || "/admin", { replace: true });
    } catch (err) {
      setError(err.message === "Invalid credentials" ? "E-poçt və ya şifrə yanlışdır. Köhnə standart şifrələr qəbul edilmir." : err.message);
    }
  };

  return (
    <div className="crm-login">
      <form onSubmit={handleSubmit}>
        <div className="ugur-login-design"><DesignSwitch /></div>
        <div className="erp-brand crm-login__brand">
          <img className="erp-brand__mark" src="/icons/cigkofte-192.png" alt="İstanbul Çiğköfte" />
          <div>
            <strong>UgurPOS</strong>
            <span>Console</span>
          </div>
        </div>
        <h1>Yönetici oturumu</h1>
        <p className="crm-login__hint">Firma konsolu · şube POS’undan ayrıdır</p>
        <label className="erp-field">
          <span>Admin e-poçtu</span>
          <input
            type="text"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
          />
        </label>
        <label className="erp-field">
          <span>Parola</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        {error && <p className="login-error">{error}</p>}
        <button type="submit" className="btn-login admin-login-btn">
          Oturum aç
        </button>
        <Link className="crm-login__pos" to="/login/admin/recovery">Şifrəni unutmusunuz?</Link>
        <Link className="crm-login__pos" to="/login/sube">
          POS / şube girişi
        </Link>
        <DesktopQuitButton />
      </form>
    </div>
  );
}
