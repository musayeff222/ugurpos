import { useBusinessDay } from "../../hooks/useBusinessDay";
import { useMemo, useState } from "react";
import { useStore } from "../../store/StoreContext";
import DataTable from "../../components/ui/DataTable";
import PageHeader from "../../components/ui/PageHeader";
import { downloadCsv, formatMoney } from "../../utils/format";
import { branchDate } from "../../utils/businessHours";

export default function HistoricalReport() {
  const { state } = useStore();
  const day=useBusinessDay(state.branchSettings);
  const [first,setFrom]=useState("");
  const [last,setTo]=useState("");
  const from=first || day.businessDate.slice(0,8)+"01";
  const to=last || day.businessDate;

  const rows = useMemo(() => {
    const map = {};
    state.sales
      .forEach((s) => {
        const day = branchDate(state.branchSettings,s.createdAt);
        if (!day || day < from || day > to) return;
        if (!map[day]) map[day] = { id: day, date: day, count: 0, total: 0 };
        if(s.paymentType!=="refund") map[day].count += 1;
        map[day].total += s.total;
      });
    return Object.values(map).sort((a, b) => b.date.localeCompare(a.date));
  }, [state.sales, from, to,day]);

  const exportCsv = () => {
    downloadCsv("tarihsel-rapor.csv", [
      ["Tarih", "Satış adedi", "Toplam"],
      ...rows.map((r) => [r.date, r.count, r.total.toFixed(2)]),
    ]);
  };

  return (
    <div>
      <PageHeader
        title="Tarihsel Rapor"
        actions={
          <button type="button" className="btn btn-secondary" onClick={exportCsv}>
            Dışa Aktar
          </button>
        }
      />
      <div className="card filter-bar">
        <label>
          Başlangıç <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          Bitiş <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <div className="card">
        <div className="card-body">
          <DataTable
            columns={[
              { key: "date", label: "Tarih" },
              { key: "count", label: "Satış adedi" },
              { key: "total", label: "Toplam", render: (r) => formatMoney(r.total) },
            ]}
            rows={rows}
          />
        </div>
      </div>
    </div>
  );
}
