import { useBranchRollover } from "../../hooks/useBusinessDay";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api/client";
import DataTable from "../../components/ui/DataTable";
import Modal from "../../components/ui/Modal";
import { formatDateTime, formatMoney, todayISO } from "../../utils/format";
import { getBranchLabel } from "../../utils/branchDisplay";
import { branchDate } from "../../utils/businessHours";

export default function AdminCashReports() {
  const [branches, setBranches] = useState([]);
  const [withdrawals, setWithdrawals] = useState([]);
  const [dayReports, setDayReports] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("withdrawals");
  const [editRow, setEditRow] = useState(null);
  const [editForm, setEditForm] = useState({ amount: "", reason: "", note: "" });
  const [filters, setFilters] = useState({
    branchId: "",
    from: todayISO().slice(0, 8) + "01",
    to: todayISO(),
    staffId: "",
  });

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const branchList = await api.getAdminBranches();
      setBranches(branchList);
      const params = {};
      if (!branches.length && branchList.length) {
        const days = branchList.map(branch => branchDate(branch)).sort();
        const from = days[0].slice(0,8)+"01";
        const to = days[days.length-1];
        setFilters(current => ({ ...current, from, to }));
        Object.assign(params,{from,to});
      }
      if (filters.branchId) params.branchId = filters.branchId;
      if (!params.from && filters.from) params.from = filters.from;
      if (!params.to && filters.to) params.to = filters.to;
      if (filters.staffId) params.staffId = filters.staffId;
      const [w, d] = await Promise.all([
        api.getAdminCashWithdrawals(params),
        api.getAdminBusinessDayReports(params),
      ]);
      setWithdrawals(w);
      setDayReports(d);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useBranchRollover(branches, load);
  useEffect(() => {
    load();
  }, []);

  const branchMap = useMemo(() => {
    const map = {};
    branches.forEach((b) => {
      map[b.id] = getBranchLabel(b);
    });
    return map;
  }, [branches]);

  const withdrawalTotal = withdrawals.reduce((sum, row) => sum + Number(row.amount || 0), 0);

  const openEdit = (row) => {
    setEditRow(row);
    setEditForm({
      amount: String(row.amount ?? ""),
      reason: row.reason || "",
      note: row.note || "",
    });
    setError("");
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!editRow) return;
    setError("");
    const amount = Number(editForm.amount);
    if (!amount || amount <= 0) {
      setError("Geçerli məbləğ girin");
      return;
    }
    if (!editForm.reason.trim()) {
      setError("Xərc səbəbi zəruridir");
      return;
    }
    try {
      await api.updateAdminCashWithdrawal(editRow.id, {
        amount,
        reason: editForm.reason.trim(),
        note: editForm.note.trim(),
      });
      setEditRow(null);
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="admin-page erp-page">
      <div className="crm-listbar">
        <div>
          <h2>Raporlar</h2>
          <span>Kasa çekimleri ve iş günü arşivi</span>
        </div>
        <div className="crm-listbar__tools">
          <button type="button" className="btn btn-default btn-sm" onClick={load}>
            Yenile
          </button>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <div className="erp-panel erp-filters">
        <select
          value={filters.branchId}
          onChange={(e) => {
            const branchId=e.target.value;
            const day=branchId ? branchDate(branches.find(b=>b.id===branchId)) : todayISO();
            setFilters({ ...filters, branchId,from:day.slice(0,8)+"01",to:day });
          }}
        >
          <option value="">Tüm şubeler</option>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>{getBranchLabel(b)}</option>
          ))}
        </select>
        <input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
        <input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
        <button type="button" className="btn btn-primary btn-sm" onClick={load}>
          Filtrele
        </button>
      </div>

      <div className="erp-kpi-grid erp-kpi-grid--2">
        <article className="erp-kpi erp-kpi--amber">
          <i className="fa fa-minus-circle" />
          <div>
            <span>Kassadan xərc</span>
            <strong>{formatMoney(withdrawalTotal)}</strong>
            <small>{withdrawals.length} əməliyyat</small>
          </div>
        </article>
        <article className="erp-kpi erp-kpi--navy">
          <i className="fa fa-calendar" />
          <div>
            <span>Arxiv iş günü</span>
            <strong>{dayReports.length}</strong>
            <small>gün sonu hesabat</small>
          </div>
        </article>
      </div>

      <ul className="admin-tabs erp-tabs">
        <li>
          <button type="button" className={tab === "withdrawals" ? "active" : ""} onClick={() => setTab("withdrawals")}>
            Kassadan çıxarılanlar
          </button>
        </li>
        <li>
          <button type="button" className={tab === "days" ? "active" : ""} onClick={() => setTab("days")}>
            Gün sonu hesabatları
          </button>
        </li>
      </ul>

      {loading && <p className="admin-empty-inline">Yükleniyor…</p>}

      {tab === "withdrawals" && !loading && (
        <div className="erp-panel">
          <div className="card-body">
            <DataTable
              columns={[
                { key: "createdAt", label: "Tarix", render: (r) => formatDateTime(r.createdAt) },
                {
                  key: "branchId",
                  label: "Filial",
                  render: (r) => branchMap[r.branchId] || r.branchId,
                },
                { key: "staffName", label: "Personal" },
                { key: "reason", label: "Səbəb" },
                { key: "note", label: "Qeyd" },
                { key: "amount", label: "Məbləğ", render: (r) => formatMoney(r.amount) },
                {
                  key: "actions",
                  label: "",
                  render: (r) => (
                    <button type="button" className="btn btn-default btn-sm" onClick={() => openEdit(r)}>
                      Düzəlt
                    </button>
                  ),
                },
              ]}
              rows={withdrawals}
            />
          </div>
        </div>
      )}

      {tab === "days" && !loading && (
        <div className="erp-panel">
          <div className="card-body">
            <DataTable
              columns={[
                { key: "businessDate", label: "İş günü" },
                {
                  key: "branchId",
                  label: "Filial",
                  render: (r) => branchMap[r.branchId] || r.branchId,
                },
                {
                  key: "hours",
                  label: "Saat",
                  render: (r) => `${r.openTime} – ${r.closeTime}`,
                },
                {
                  key: "openingCash",
                  label: "Açılış",
                  render: (r) => formatMoney(r.openingCash),
                },
                {
                  key: "closingCash",
                  label: "Bağlanış",
                  render: (r) => formatMoney(r.closingCash),
                },
                {
                  key: "totalSales",
                  label: "Satış",
                  render: (r) => formatMoney(r.stats?.totalSales || 0),
                },
                {
                  key: "closedAt",
                  label: "Bağlandı",
                  render: (r) => formatDateTime(r.closedAt),
                },
              ]}
              rows={dayReports}
            />
          </div>
        </div>
      )}
      <Modal open={!!editRow} title="Xərci düzəlt" onClose={() => setEditRow(null)}>
        <form className="erp-form" onSubmit={handleEditSubmit}>
          <div className="erp-form-grid">
            <label className="erp-field">
              <span>Məbləğ *</span>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={editForm.amount}
                onChange={(e) => setEditForm({ ...editForm, amount: e.target.value })}
                required
              />
            </label>
            <label className="erp-field">
              <span>Səbəb *</span>
              <input
                value={editForm.reason}
                onChange={(e) => setEditForm({ ...editForm, reason: e.target.value })}
                required
              />
            </label>
            <label className="erp-field erp-field--full">
              <span>Qeyd</span>
              <input value={editForm.note} onChange={(e) => setEditForm({ ...editForm, note: e.target.value })} />
            </label>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-default" onClick={() => setEditRow(null)}>
              Ləğv
            </button>
            <button type="submit" className="btn btn-success">
              Yadda saxla
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
