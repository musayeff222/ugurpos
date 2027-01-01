import { useBusinessDay } from "../../hooks/useBusinessDay";
import { allocatedLines, pricePerUnit } from "../../../shared/ledger.js";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useStore } from "../../store/StoreContext";
import Modal from "../../components/ui/Modal";
import { formatDateTime, formatMoney } from "../../utils/format";
import {
  shiftDateISO,
  getInclusiveReportRangeForBusinessDate,
  isTimestampInReportRange,
  formatReportRangeLabel,
} from "../../utils/businessHours";
import { getSalePaymentParts, paymentLabel as salePaymentLabel, groupOtherPaymentTotals } from "../../utils/salePayments";
import "../../styles/report-mobile.css";

const PAGE_SIZE = 12;

function formatQty(value) {
  return Number(value || 0).toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function isDateInRange(date, startDate, endDate) {
  return date >= startDate && date <= endDate;
}

function paymentLabel(type, sale) {
  return salePaymentLabel(type, sale);
}

function ReportSummaryGrid({ cards }) {
  return (
    <div className="report-summary__grid">
      {cards.map((card) => (
        <article key={card.label} className="report-summary-card">
          <span>{card.label}</span>
          <strong>{card.value}</strong>
          {card.hint && <small>{card.hint}</small>}
        </article>
      ))}
    </div>
  );
}

export default function DailyReport() {
  const navigate = useNavigate();
  const { isStaffUser } = useAuth();
  const { state, updateSalePayment, deleteSale } = useStore();
  const canManageSales = !isStaffUser;
  const branchOpen = state.branchSettings?.businessOpenTime || "08:00";
  const branchClose = state.branchSettings?.businessCloseTime || "17:00";
  const day = useBusinessDay(state.branchSettings);
  const defaultApplied = getInclusiveReportRangeForBusinessDate(day.businessDate,branchOpen,branchClose);
  const [custom,setCustom] = useState(false);
  const [startBusinessDate, setStartBusinessDate] = useState(defaultApplied.businessDate);
  const [endBusinessDate, setEndBusinessDate] = useState(defaultApplied.businessDate);
  const [startTime, setStartTime] = useState(defaultApplied.startTime);
  const [endTime, setEndTime] = useState(defaultApplied.endTime);
  const [page, setPage] = useState(1);
  const [summarySheetOpen, setSummarySheetOpen] = useState(false);
  const [selectedSale, setSelectedSale] = useState(null);
  const [editPayment, setEditPayment] = useState("cash");
  const [actionLoading, setActionLoading] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [applied, setApplied] = useState(defaultApplied);

  useEffect(()=>{
    if(custom) return;
    setStartBusinessDate(day.businessDate);
    setEndBusinessDate(day.businessDate);
    setStartTime(day.openTime);
    setEndTime(day.closeTime);
    setApplied(getInclusiveReportRangeForBusinessDate(day.businessDate,day.openTime,day.closeTime));
    setPage(1);
  },[day,custom]);

  const syncRangeFromBusinessDates = (startDay, endDay, times = {}) => {
    const startRange = getInclusiveReportRangeForBusinessDate(startDay, branchOpen, branchClose);
    const endRange = getInclusiveReportRangeForBusinessDate(endDay, branchOpen, branchClose);
    setCustom(true);
    setStartBusinessDate(startDay);
    setEndBusinessDate(endDay);
    setStartTime(times.startTime ?? startRange.startTime);
    setEndTime(times.endTime ?? endRange.endTime);
  };

  const handleStartBusinessDateChange = (value) => {
    syncRangeFromBusinessDates(value, value);
  };

  const handleEndBusinessDateChange = (value) => {
    const nextStart = value < startBusinessDate ? value : startBusinessDate;
    syncRangeFromBusinessDates(nextStart, value);
  };

  const filteredSales = useMemo(
    () =>
      state.sales.filter((sale) =>
        isTimestampInReportRange(
          sale.createdAt,
          applied.startDate,
          applied.endDate,
          applied.startTime,
          applied.endTime
        )
      ),
    [state.sales, applied]
  );

  const productBuyMap = useMemo(() => {
    const map = {};
    state.products.forEach((product) => {
      map[product.id] = pricePerUnit(product.buyPrice,product.unit);
    });
    return map;
  }, [state.products]);

  const rows = useMemo(
    () =>
      filteredSales
        .filter((sale) => sale.paymentType !== "refund")
        .map((sale) => ({
          ...sale,
          itemCount: (sale.items || []).reduce((acc, item) => acc + item.qty, 0),
        }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [filteredSales]
  );

  const refundTotal = filteredSales
    .filter((sale) => sale.paymentType === "refund")
    .reduce((sum, sale) => sum + Math.abs(sale.total || 0), 0);

  const cashTotal = filteredSales.reduce((sum, row) => sum + getSalePaymentParts(row).cash, 0);
  const cardTotal = filteredSales.reduce((sum, row) => sum + getSalePaymentParts(row).pos, 0);
  const openTotal = rows.filter((row) => row.paymentType === "open").reduce((sum, row) => sum + row.total, 0);
  const partialTotal = rows.filter((row) => row.paymentType === "partial").reduce((sum, row) => sum + row.total, 0);
  const total = rows.reduce((sum, row) => sum + row.total, 0);

  const incomesTotal = state.income
    .filter((item) => isDateInRange(item.date, applied.businessDate, applied.lastBusinessDate || applied.businessDate))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const expensesTotal = state.expense
    .filter((item) => isDateInRange(item.date, applied.businessDate, applied.lastBusinessDate || applied.businessDate))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const withdrawalsTotal = (state.cashWithdrawals || [])
    .filter((item) =>
      isTimestampInReportRange(
        item.createdAt,
        applied.startDate,
        applied.endDate,
        applied.startTime,
        applied.endTime
      )
    )
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const firmPayments = state.purchaseInvoices
    .filter((invoice) => isDateInRange(invoice.date, applied.businessDate, applied.lastBusinessDate || applied.businessDate))
    .reduce((sum, invoice) => sum + Number(invoice.total || 0), 0);

  const productCost = filteredSales.reduce((sum, sale) => {
    return (
      sum +
      allocatedLines(sale).reduce((itemSum, item) => {
        const buyPrice = item.unitCost ?? productBuyMap[item.productId] ?? 0;
        return itemSum + item.signedQty * buyPrice;
      }, 0)
    );
  }, 0);

  const profit = total - refundTotal - productCost;
  const profitPct = productCost > 0 ? (profit / productCost) * 100 : 0;
  const netProfit = profit + incomesTotal - expensesTotal - withdrawalsTotal;
  const receivedPayments = (state.customerPayments || [])
    .filter(p=>isTimestampInReportRange(p.createdAt,applied.startDate,applied.endDate,applied.startTime,applied.endTime))
    .reduce((sum,p)=>sum+Number(p.amount),0);
  const cashRegisterTotal = cashTotal + receivedPayments - expensesTotal - withdrawalsTotal;

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const otherMethodCards = groupOtherPaymentTotals(rows).map((method) => ({
    label: method.name,
    value: formatMoney(method.total),
    hint: `${method.count} satış`,
  }));

  const summaryCards = [
    { label: "Nakit", value: formatMoney(cashTotal) },
    { label: "Pos", value: formatMoney(cardTotal) },
    { label: "Hissəli Ödəmə", value: formatMoney(partialTotal) },
    { label: "Açık Hesap", value: formatMoney(openTotal) },
    ...otherMethodCards,
    { label: "Toplam", value: formatMoney(total) },
    { label: "Alınan Ödemeler", value: formatMoney(receivedPayments) },
    { label: "Firma Ödemeleri", value: formatMoney(firmPayments) },
    { label: "Gelirler", value: formatMoney(incomesTotal) },
    { label: "Giderler", value: formatMoney(expensesTotal) },
    { label: "Kassadan Xərc", value: formatMoney(withdrawalsTotal) },
    { label: "Nakit Kasa", value: formatMoney(cashRegisterTotal), hint: "Nakit + tahsilat − giderler − kassa xərci" },
    {
      label: "Kâr",
      value: formatMoney(profit),
      hint: productCost > 0 ? `(%${profitPct.toFixed(0)})` : "",
    },
    { label: "Net Kâr", value: formatMoney(netProfit) },
    { label: "İade", value: formatMoney(refundTotal) },
    { label: "Ciro", value: formatMoney(total-refundTotal) },
    { label: "Ürün Maliyeti", value: formatMoney(productCost) },
  ];

  const applyFilters = () => {
    const startRange = getInclusiveReportRangeForBusinessDate(startBusinessDate, branchOpen, branchClose);
    setCustom(true);
    setApplied({
      startDate: startRange.startDate,
      lastBusinessDate: endBusinessDate,
      endDate: endTime<=startTime ? shiftDateISO(endBusinessDate,1) : endBusinessDate,
      startTime,
      endTime,
      businessDate: startBusinessDate,
    });
    setPage(1);
    setSummarySheetOpen(false);
  };

  const openSummarySheet = () => setSummarySheetOpen(true);

  const openSaleEditor = (sale) => {
    if (!canManageSales) return;
    setSelectedSale(sale);
    setEditPayment(sale.paymentType);
    setActionMessage("");
  };

  const closeSaleEditor = () => {
    if (actionLoading) return;
    setSelectedSale(null);
    setActionMessage("");
  };

  const handleSavePayment = async () => {
    if (!selectedSale) return;
    setActionLoading(true);
    setActionMessage("");
    try {
      await updateSalePayment(selectedSale.id, editPayment);
      setSelectedSale(null);
    } catch (err) {
      setActionMessage(err.message || "Ödeme tipi güncellenemedi");
    } finally {
      setActionLoading(false);
    }
  };

  const handleDeleteSale = async () => {
    if (!selectedSale) return;
    if (!window.confirm("Bu satış kalıcı olarak silinecek. Emin misiniz?")) return;
    setActionLoading(true);
    setActionMessage("");
    try {
      await deleteSale(selectedSale.id);
      setSelectedSale(null);
    } catch (err) {
      setActionMessage(err.message || "Satış silinemedi");
    } finally {
      setActionLoading(false);
    }
  };

  const selectedCustomerName = selectedSale
    ? state.customers.find((c) => c.id === selectedSale.customerId)?.name || "—"
    : "—";

  const saleRowClass = canManageSales ? "report-sale-row report-sale-row--clickable" : "report-sale-row";

  return (
    <div className="report-page report-page--daily">
      <header className="report-hero">
        <div className="report-hero__top">
          <button type="button" className="report-back" onClick={() => navigate(-1)} aria-label="Geri">
            <i className="fa fa-arrow-left" aria-hidden="true" />
          </button>
          <h1>Günlük Rapor</h1>
          <div className="report-actions">
            <button type="button" aria-label="Özet kartları" onClick={openSummarySheet}>
              <i className="fa fa-eye" aria-hidden="true" />
            </button>
            <button type="button" aria-label="Kasa özeti" onClick={openSummarySheet}>
              <i className="fa fa-money" aria-hidden="true" />
            </button>
            <button type="button" aria-label="Yazdır" onClick={() => window.print()}>
              <i className="fa fa-print" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="report-filters">
          <p className="report-business-hint">
            Şube iş saatları: {branchOpen} – {branchClose} (Bakı vaxtı)
            {applied && (
              <>
                {" "}
                · Seçilmiş aralıq: {formatReportRangeLabel(applied)}
              </>
            )}
          </p>
          <div className="report-filter-grid report-filter-grid--range">
            <label className="report-pill">
              <span>İş günü (başlanğıc)</span>
              <input
                type="date"
                value={startBusinessDate}
                onChange={(e) => handleStartBusinessDateChange(e.target.value)}
              />
            </label>
            <label className="report-pill">
              <span>Başlanğıc saatı</span>
              <input type="time" value={startTime} onChange={(e) => {setCustom(true);setStartTime(e.target.value);}} />
            </label>
            <label className="report-pill">
              <span>İş günü (bitiş)</span>
              <input
                type="date"
                value={endBusinessDate}
                onChange={(e) => handleEndBusinessDateChange(e.target.value)}
              />
            </label>
            <label className="report-pill">
              <span>Bitiş saatı</span>
              <input type="time" value={endTime} onChange={(e) => {setCustom(true);setEndTime(e.target.value);}} />
            </label>
          </div>

          <button type="button" className="report-list-btn" onClick={applyFilters}>
            Listele
          </button>
        </div>
      </header>

      <div className="report-main">
        <div className="report-body">
          {rows.length === 0 ? (
            <p className="report-empty">Seçilen aralıkta satış yoxdur.</p>
          ) : (
            <>
              <div className="report-sale-list">
                {pageRows.map((sale) => (
                  <div
                    key={sale.id}
                    className={saleRowClass}
                    onClick={() => openSaleEditor(sale)}
                    role={canManageSales ? "button" : undefined}
                    tabIndex={canManageSales ? 0 : undefined}
                    onKeyDown={(e) => {
                      if (canManageSales && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        openSaleEditor(sale);
                      }
                    }}
                  >
                    <div className="report-sale-row__left">
                      <i className="fa fa-file-text-o" aria-hidden="true" />
                      <div>
                        <strong>{sale.code}</strong>
                        <span className="report-sale-row__status">Başarılı</span>
                        <small>{sale.staffName || "—"}</small>
                      </div>
                    </div>
                    <div className="report-sale-row__center">
                      <span>{formatDateTime(sale.createdAt)}</span>
                      <small>{paymentLabel(sale.paymentType, sale)}</small>
                    </div>
                    <div className="report-sale-row__right">
                      <span>
                        <em>Miktar</em>
                        {formatQty(sale.itemCount)}
                      </span>
                      <strong>
                        <em>Tutar</em>
                        {formatMoney(sale.total)}
                      </strong>
                    </div>
                  </div>
                ))}
              </div>

              <div className="report-desktop-table">
                <table>
                  <thead>
                    <tr>
                      <th>Satış kodu</th>
                      <th>Ürün adedi</th>
                      <th>Tutar</th>
                      <th>Ödeme</th>
                      <th>Personel</th>
                      <th>Saat</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((sale) => (
                      <tr
                        key={sale.id}
                        className={canManageSales ? "report-table-row--clickable" : undefined}
                        onClick={() => openSaleEditor(sale)}
                      >
                        <td>
                          <strong>{sale.code}</strong>
                        </td>
                        <td>{formatQty(sale.itemCount)}</td>
                        <td>{formatMoney(sale.total)}</td>
                        <td>{paymentLabel(sale.paymentType, sale)}</td>
                        <td>{sale.staffName || "—"}</td>
                        <td>{formatDateTime(sale.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {rows.length > 0 && (
          <div className="report-pagination">
            <span>Sayfa:</span>
            <select
              value={safePage}
              onChange={(e) => setPage(Number(e.target.value))}
              aria-label="Sayfa seç"
            >
              {Array.from({ length: totalPages }, (_, index) => (
                <option key={index + 1} value={index + 1}>
                  {index + 1}
                </option>
              ))}
            </select>
            <span>/ {totalPages}</span>
          </div>
        )}

        <footer className="report-summary report-summary--dock" aria-label="Günlük özet">
          <ReportSummaryGrid cards={summaryCards} />
        </footer>
      </div>

      {!summarySheetOpen && (
        <button
          type="button"
          className="report-summary-fab"
          onClick={openSummarySheet}
          aria-label="Özet kartlarını göster"
        >
          <i className="fa fa-chevron-up" aria-hidden="true" />
        </button>
      )}

      {summarySheetOpen && (
        <div className="report-summary-sheet" role="dialog" aria-modal="true" aria-label="Günlük özet">
          <button
            type="button"
            className="report-summary-sheet__backdrop"
            onClick={() => setSummarySheetOpen(false)}
            aria-label="Kapat"
          />
          <div className="report-summary-sheet__panel">
            <div className="report-summary-sheet__head">
              <strong>Günlük Özet</strong>
              <button type="button" onClick={() => setSummarySheetOpen(false)} aria-label="Kapat">
                <i className="fa fa-times" aria-hidden="true" />
              </button>
            </div>
            <div className="report-summary-sheet__body">
              <ReportSummaryGrid cards={summaryCards} />
            </div>
          </div>
        </div>
      )}

      <Modal
        open={!!selectedSale}
        title="Satış düzenle"
        onClose={closeSaleEditor}
        footer={
          <div className="report-sale-manage__actions">
            <button
              type="button"
              className="btn btn-danger"
              onClick={handleDeleteSale}
              disabled={actionLoading}
            >
              Satışı sil
            </button>
            <button type="button" className="btn btn-default" onClick={closeSaleEditor} disabled={actionLoading}>
              İptal
            </button>
            <button type="button" className="btn btn-success" onClick={handleSavePayment} disabled={actionLoading}>
              Kaydet
            </button>
          </div>
        }
      >
        {selectedSale && (
          <div className="report-sale-manage">
            {actionMessage && <div className="alert alert-info">{actionMessage}</div>}
            <p className="report-sale-manage__code">
              <strong>{selectedSale.code}</strong>
            </p>
            <dl className="report-sale-manage__meta">
              <div>
                <dt>Tarih</dt>
                <dd>{formatDateTime(selectedSale.createdAt)}</dd>
              </div>
              <div>
                <dt>Personel</dt>
                <dd>{selectedSale.staffName || "—"}</dd>
              </div>
              <div>
                <dt>Müşteri</dt>
                <dd>{selectedCustomerName}</dd>
              </div>
              <div>
                <dt>Tutar</dt>
                <dd>{formatMoney(selectedSale.total)}</dd>
              </div>
              <div>
                <dt>Ürün adedi</dt>
                <dd>{formatQty(selectedSale.itemCount)}</dd>
              </div>
            </dl>
            <label className="report-sale-manage__field">
              <span>Ödeme tipi</span>
              <select value={editPayment} onChange={(e) => setEditPayment(e.target.value)} disabled={actionLoading}>
                <option value="cash">Nakit</option>
                <option value="pos">Pos</option>
                <option value="open" disabled={!selectedSale.customerId}>
                  Açık Hesap {!selectedSale.customerId ? "(müşteri yok)" : ""}
                </option>
              </select>
            </label>
            <ul className="report-sale-manage__items">
              {selectedSale.items?.map((item) => (
                <li key={item.id || `${item.productId}-${item.name}`}>
                  {item.name} · {formatQty(item.qty)} × {formatMoney(item.price)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>
    </div>
  );
}
