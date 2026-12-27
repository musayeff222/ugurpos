import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import DesktopWindowClose from "./components/DesktopWindowClose";
import MainLayout from "./layouts/MainLayout";
import Login from "./pages/Login";
import AdminLogin from "./pages/AdminLogin";
import Dashboard from "./pages/Dashboard";
const Sales = lazy(() => import("./pages/Sales"));
import Products from "./pages/Products";
import ProductForm from "./pages/ProductForm";
import CustomersList from "./pages/CustomersList";
import CustomerDetail from "./pages/CustomerDetail";
import ProductGroups from "./pages/ProductGroups";
import Staffs from "./pages/Staffs";
import Firms from "./pages/Firms";
import PaymentMethods from "./pages/PaymentMethods";
import { IncomePage, ExpensePage, IneTypesPage } from "./pages/Finance";
import Tasks from "./pages/Tasks";
import WebOrders from "./pages/WebOrders";
import Refund from "./pages/Refund";
import RefundRequests from "./pages/RefundRequests";
import StockCount from "./pages/StockCount";
import { PurchaseInvoices, CreateInvoice } from "./pages/PurchaseInvoices";
import Integration from "./pages/Integration";
import Notices from "./pages/Notices";
import Profile from "./pages/Profile";
import MobileMenuPage from "./pages/MobileMenuPage";
const DailyReport = lazy(() => import("./pages/reports/DailyReport"));
import CashExpense from "./pages/CashExpense";
const HistoricalReport = lazy(() => import("./pages/reports/HistoricalReport"));
const ProductReport = lazy(() => import("./pages/reports/ProductReport"));
const GroupReport = lazy(() => import("./pages/reports/GroupReport"));
const StaffMotionsReport = lazy(() => import("./pages/reports/StaffMotionsReport"));
const StockReport = lazy(() => import("./pages/reports/StockReport"));
import {
  EInvoicePage,
  LicensePage,
  ProductCorrelationReport,
  SubProductsPage,
  VariantsPage,
} from "./pages/MiscPages";
import LabelPrintPage from "./pages/LabelPrintPage";
import ScalePrintPage from "./pages/ScalePrintPage";
import AdminLayout from "./layouts/AdminLayout";
const AdminDashboard = lazy(() => import("./pages/admin/AdminDashboard"));
const AdminBranches = lazy(() => import("./pages/admin/AdminBranches"));
const AdminBranchCreate = lazy(() => import("./pages/admin/AdminBranchCreate"));
const AdminBranchDetail = lazy(() => import("./pages/admin/AdminBranchDetail"));
const AdminFranchisePick = lazy(() => import("./pages/admin/AdminFranchisePick"));
const AdminQrMenu = lazy(() => import("./pages/admin/AdminQrMenu"));
const AdminSettings = lazy(() => import("./pages/admin/AdminSettings"));
const AdminActivity = lazy(() => import("./pages/admin/AdminActivity"));
const AdminCashReports = lazy(() => import("./pages/admin/AdminCashReports"));
const AdminCatalog = lazy(() => import("./pages/admin/AdminCatalog"));
const AdminStaff = lazy(() => import("./pages/admin/AdminStaff"));
const AdminPaymentMethods = lazy(() => import("./pages/admin/AdminPaymentMethods"));
const AdminMuhasib = lazy(() => import("./pages/admin/AdminMuhasib"));
const AdminElemanAnbar = lazy(() => import("./pages/admin/AdminElemanAnbar"));
const AdminElemanList = lazy(() => import("./pages/admin/AdminElemanList"));
const AdminElemanDetail = lazy(() => import("./pages/admin/AdminElemanDetail"));
const AdminElemanStock = lazy(() => import("./pages/admin/AdminElemanStock"));
import ElemanLayout from "./layouts/ElemanLayout";
import ElemanLogin from "./pages/eleman/ElemanLogin";
import ElemanHome from "./pages/eleman/ElemanHome";
import ElemanAlis from "./pages/eleman/ElemanAlis";
import ElemanAlisTarixce from "./pages/eleman/ElemanAlisTarixce";
import ElemanVeris from "./pages/eleman/ElemanVeris";
import ElemanVerisTarixce from "./pages/eleman/ElemanVerisTarixce";
import ElemanAnaEkran from "./pages/eleman/ElemanAnaEkran";
import ElemanFranchise from "./pages/eleman/ElemanFranchise";
import ElemanFranchiseTarixce from "./pages/eleman/ElemanFranchiseTarixce";
import {
  ElemanAyarlar,
  ElemanAxtaris,
  ElemanEmeliyyatlar,
} from "./pages/eleman/ElemanMenuPages";
import ProductionLayout from "./layouts/ProductionLayout";
const ProductionRawMaterials = lazy(() => import("./pages/production/ProductionRawMaterials"));
const ProductionWarehouse = lazy(() => import("./pages/production/ProductionWarehouse"));
const ProductionUsage = lazy(() => import("./pages/production/ProductionUsage"));
const ProductionProducts = lazy(() => import("./pages/production/ProductionProducts"));
const ProductionReady = lazy(() => import("./pages/production/ProductionReady"));
const ProductionBranches = lazy(() => import("./pages/production/ProductionBranches"));
import PublicMenuLanding from "./pages/public/PublicMenuLanding";
const PublicFranchise = lazy(() => import("./pages/public/PublicFranchise"));
import PublicBranchMenu from "./pages/public/PublicBranchMenu";
import PublicBranchCart from "./pages/public/PublicBranchCart";
import PublicOrderStatus from "./pages/public/PublicOrderStatus";
import TawkChat from "./components/public/TawkChat";

function LegacyMenuRedirect() {
  return <Navigate to="/m" replace />;
}

function LegacyBranchRedirect() {
  const { branchId } = useParams();
  return <Navigate to={`/m/branch/${branchId}`} replace />;
}

function HomeRedirect() {
  const isMobile = typeof window !== "undefined" && window.matchMedia("(max-width: 991px)").matches;
  return <Navigate to={isMobile ? "/menu" : "/dashboard"} replace />;
}

export default function App() {
  return (
    <>
    <DesktopWindowClose />
    <TawkChat />
    <Suspense fallback={<div role="status" style={{ padding: 20 }}>Yüklənir…</div>}>
    <Routes>
      <Route path="/login" element={<Navigate to="/m" replace />} />
      <Route path="/login/admin" element={<AdminLogin />} />
      <Route path="/login/kasiyer" element={<Login mode="kasiyer" />} />
      <Route path="/login/istesalat" element={<Login mode="istesalat" />} />
      <Route path="/login/sube" element={<Login mode="sube" />} />
      <Route path="/login/persenol" element={<Login mode="persenol" />} />
      <Route path="/eleman-login" element={<ElemanLogin />} />
      <Route path="/eleman" element={<ElemanLayout />}>
        <Route index element={<ElemanHome />} />
        <Route path="ana-ekran" element={<ElemanAnaEkran />} />
        <Route path="alis" element={<ElemanAlis />} />
        <Route path="alis-tarixce" element={<ElemanAlisTarixce />} />
        <Route path="veris" element={<ElemanVeris />} />
        <Route path="veris-tarixce" element={<ElemanVerisTarixce />} />
        <Route path="franchise" element={<ElemanFranchise />} />
        <Route path="franchise-tarixce" element={<ElemanFranchiseTarixce />} />
        <Route path="firancays" element={<Navigate to="/eleman/franchise" replace />} />
        <Route path="emeliyyatlar" element={<ElemanEmeliyyatlar />} />
        <Route path="axtaris" element={<ElemanAxtaris />} />
        <Route path="ayarlar" element={<ElemanAyarlar />} />
        <Route path="logolar" element={<Navigate to="/eleman" replace />} />
      </Route>
      <Route path="/m/order/:orderId" element={<PublicOrderStatus />} />
      <Route path="/m/orders" element={<Navigate to="/m" replace />} />
      <Route path="/m/branch/:branchId/cart" element={<PublicBranchCart />} />
      <Route path="/m/branch/:branchId" element={<PublicBranchMenu />} />
      <Route path="/m/franchise" element={<PublicFranchise />} />
      <Route path="/m" element={<PublicMenuLanding />} />
      <Route path="/m/:slug/:branchId" element={<LegacyBranchRedirect />} />
      <Route path="/m/:slug" element={<LegacyMenuRedirect />} />
      <Route path="/admin" element={<AdminLayout />}>
        <Route index element={<AdminDashboard />} />
        <Route path="branches" element={<AdminBranches kind="sales" />} />
        <Route path="branches/new" element={<AdminBranchCreate />} />
        <Route path="branches/:id" element={<AdminBranchDetail />} />
        <Route path="istehsalat" element={<AdminBranches kind="production" />} />
        <Route path="istehsalat/new" element={<AdminBranchCreate />} />
        <Route path="istehsalat/:id" element={<AdminBranchDetail />} />
        <Route path="franchise" element={<AdminBranches kind="franchise" />} />
        <Route path="franchise/ekle" element={<AdminFranchisePick />} />
        <Route path="franchise/:id" element={<AdminBranchDetail />} />
        <Route path="qr-menu" element={<AdminQrMenu mode="orders" />} />
        <Route path="web" element={<AdminQrMenu mode="web" />} />
        <Route path="activity" element={<AdminActivity />} />
        <Route path="cash-reports" element={<AdminCashReports />} />
        <Route path="products" element={<AdminCatalog />} />
        <Route path="staff" element={<AdminStaff />} />
        <Route path="payment-methods" element={<AdminPaymentMethods />} />
        <Route path="muhasib/:bolum?" element={<AdminMuhasib />} />
        <Route path="eleman" element={<Navigate to="/admin/eleman/anbar" replace />} />
        <Route path="eleman/anbar" element={<AdminElemanAnbar />} />
        <Route path="eleman/list" element={<AdminElemanList />} />
        <Route path="eleman/:id/stok" element={<AdminElemanStock />} />
        <Route path="eleman/:id" element={<AdminElemanDetail />} />
        <Route path="settings" element={<AdminSettings />} />
      </Route>
      <Route path="/branchs" element={<Navigate to="/admin/branches" replace />} />
      <Route path="/kasiyer" element={<Navigate to="/sales" replace />} />
      <Route path="/istehsalat" element={<ProductionLayout />}>
        <Route index element={<Navigate to="anbar" replace />} />
        <Route path="anbar" element={<ProductionWarehouse />} />
        <Route path="xammaddeler" element={<ProductionRawMaterials />} />
        <Route path="xam-maddeler" element={<Navigate to="/istehsalat/xammaddeler" replace />} />
        <Route path="istifade" element={<ProductionUsage />} />
        <Route path="istehsalat" element={<Navigate to="/istehsalat/istifade" replace />} />
        <Route path="mehsullar" element={<ProductionProducts />} />
        <Route path="hazir" element={<ProductionReady />} />
        <Route path="subeler" element={<ProductionBranches />} />
      </Route>
      <Route path="/" element={<MainLayout />}>
        <Route index element={<HomeRedirect />} />
        <Route path="menu" element={<MobileMenuPage />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="sales" element={<Sales />} />
        <Route path="cash-expense" element={<CashExpense />} />
        <Route path="web-orders" element={<WebOrders />} />
        <Route path="qorders" element={<Navigate to="/web-orders" replace />} />
        <Route path="dreport" element={<DailyReport />} />
        <Route path="breport" element={<HistoricalReport />} />
        <Route path="preport" element={<ProductReport />} />
        <Route path="pgreport" element={<GroupReport />} />
        <Route path="pcreport" element={<ProductCorrelationReport />} />
        <Route path="sreport" element={<StockReport />} />
        <Route path="staffmotions" element={<StaffMotionsReport />} />
        <Route path="customersList" element={<CustomersList />} />
        <Route path="customers" element={<CustomerDetail />} />
        <Route path="products" element={<Products />} />
        <Route path="update" element={<ProductForm />} />
        <Route path="updatevariants" element={<ProductForm />} />
        <Route path="pgroups" element={<ProductGroups />} />
        <Route path="ptree" element={<SubProductsPage />} />
        <Route path="variants" element={<VariantsPage />} />
        <Route path="refund" element={<Refund />} />
        <Route path="refundreq" element={<RefundRequests />} />
        <Route path="ptag" element={<LabelPrintPage />} />
        <Route path="ptags" element={<LabelPrintPage designer />} />
        <Route path="pweightxt" element={<ScalePrintPage />} />
        <Route path="pinvoice" element={<PurchaseInvoices />} />
        <Route path="createinvoice" element={<CreateInvoice />} />
        <Route path="firms" element={<Firms />} />
        <Route path="einvoicecreate" element={<EInvoicePage mode="create" />} />
        <Route path="einvoiceg" element={<EInvoicePage mode="outgoing" />} />
        <Route path="einvoicec" element={<EInvoicePage mode="incoming" />} />
        <Route path="stockl" element={<StockCount />} />
        <Route path="income" element={<IncomePage />} />
        <Route path="expense" element={<ExpensePage />} />
        <Route path="inextypes" element={<IneTypesPage />} />
        <Route path="staffs" element={<Staffs />} />
        <Route path="tasks" element={<Tasks />} />
        <Route path="paymentMethods" element={<PaymentMethods />} />
        <Route path="integration" element={<Integration />} />
        <Route path="buyingInformation" element={<LicensePage />} />
        <Route path="notices" element={<Notices />} />
        <Route path="profile" element={<Profile />} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Route>
    </Routes>
    </Suspense>
    </>
  );
}
