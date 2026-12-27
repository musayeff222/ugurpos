import { cashTendered, resolvePaymentAmounts } from "../../shared/payments.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useLocale } from "../context/LocaleContext";
import { useStore } from "../store/StoreContext";
import { api } from "../api/client";
import { isNetworkError } from "../offline/network";
import { enqueueShiftClose } from "../offline/staffRoster";
import Modal from "../components/ui/Modal";
import DesignSwitch from "../components/DesignSwitch";
import CashExpenseModal from "../components/CashExpenseModal";
import StaffLoginForm from "../components/StaffLoginForm";
import { navigation } from "../data/navigation";
import { calcCartTotal, formatMoney, getDisplayCurrency, uid } from "../utils/format";
import { getPostLoginPath, loginPathForAccount } from "../utils/authRedirect";
import { getProductImageSrc } from "../utils/productImage";
import { printSaleReceipt, sendReceiptWhatsApp } from "../utils/printReceipt";
import { playPosItemAddedSound, playPosPaymentSound } from "../utils/posSounds";
import { getSalePaymentParts, groupOtherPaymentTotals, paymentLabel } from "../utils/salePayments";
import {
  cartLineLabel,
  formatGrams,
  formatStockLabel,
  isGramUnit,
  shiftGramBalances,
  unitPriceForCart,
} from "../utils/grams";
import "../styles/sales.css";

const TAB_COUNT = 5;
const SHIFT_LOCK_KEY = "ugurpos_shift_locked";
const LAST_SALE_EDIT_MS = 2 * 60 * 1000;

function saleTime(value) {
  const time = new Date(String(value || "").replace(" ", "T")).getTime();
  return Number.isFinite(time) ? time : 0;
}

function emptyCarts() {
  return Array.from({ length: TAB_COUNT }, () => []);
}

function readShiftLocked() {
  try {
    return sessionStorage.getItem(SHIFT_LOCK_KEY) === "1";
  } catch {
    return false;
  }
}

export default function Sales() {
  const { user, logout, endStaffShift, loginStaff, loading: authLoading, isStaffUser, activeStaffRole, activeStaffName, canCashExpense } = useAuth();
  const { t } = useLocale();
  const navigate = useNavigate();
  const { state, completeSale, addCashWithdrawal, updateSalePayment } = useStore();
  const [activeTab, setActiveTab] = useState(0);
  const [carts, setCarts] = useState(emptyCarts);
  const [barcode, setBarcode] = useState("");
  const [priceType, setPriceType] = useState("price1");
  const [paid, setPaid] = useState("0");
  const [discount, setDiscount] = useState("");
  const [discountType, setDiscountType] = useState("AZN");
  const [miscAmount, setMiscAmount] = useState("");
  const [customerIds, setCustomerIds] = useState(Array(TAB_COUNT).fill(""));
  const [note, setNote] = useState("");
  const [phone, setPhone] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [customerModal, setCustomerModal] = useState(false);
  const [priceModal, setPriceModal] = useState(false);
  const [priceLookup, setPriceLookup] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [autoPrint, setAutoPrint] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("posAutoPrintEnabled") === "1";
  });
  const [otherOpen, setOtherOpen] = useState(false);
  const [otherPayOpen, setOtherPayOpen] = useState(false);
  const [fastListTab, setFastListTab] = useState(0);
  const [mobileView, setMobileView] = useState("products");
  const [terminalMenuOpen, setTerminalMenuOpen] = useState(false);
  const [staffLoginOpen, setStaffLoginOpen] = useState(false);
  const [shiftEndStep, setShiftEndStep] = useState(() => (readShiftLocked() ? "summary" : null));
  const [shiftLocked, setShiftLocked] = useState(() => readShiftLocked());
  const [gramProduct, setGramProduct] = useState(null);
  const [gramQty, setGramQty] = useState("");
  const [notifications, setNotifications] = useState([]);
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseLoading, setExpenseLoading] = useState(false);
  const [cashRegisterBalance, setCashRegisterBalance] = useState(null);
  const [splitModalOpen, setSplitModalOpen] = useState(false);
  const [splitCash, setSplitCash] = useState("");
  const [splitPos, setSplitPos] = useState("");
  const [splitError, setSplitError] = useState("");
  const [message, setMessage] = useState("");
  const [lastSale, setLastSale] = useState(null);
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [now, setNow] = useState(new Date());
  const [elemanDeliveries, setElemanDeliveries] = useState([]);
  const [acceptingDelivery, setAcceptingDelivery] = useState("");
  const barcodeRef = useRef(null);
  const printWrapRef = useRef(null);

  const cart = carts[activeTab];
  const customerId = customerIds[activeTab];
  const selectedCustomer = state.customers.find((c) => c.id === customerId);

  const total = useMemo(
    () => calcCartTotal(cart, Number(discount) || 0, discountType),
    [cart, discount, discountType]
  );
  const gross = useMemo(() => cart.reduce((sum, item) => sum + item.qty * item.price, 0), [cart]);
  const discountAmount = useMemo(() => {
    const value = Number(discount) || 0;
    if (discountType === "Yüzde") return (gross * value) / 100;
    return value;
  }, [discount, discountType, gross]);
  const isCashier = isStaffUser && String(activeStaffRole || "").toLocaleLowerCase("tr").includes("kasiyer");
  const isBranchSession = user?.loginType === "branch";
  const staffRecord = useMemo(
    () => state.staff.find((s) => s.id === user?.staffId),
    [state.staff, user?.staffId]
  );
  const showCashExpense =
    !isStaffUser || isCashier || !!(staffRecord?.canCashExpense ?? canCashExpense);
  const cashierName = activeStaffName || user?.staffName || "Kasiyer";
  const shiftStartedAt = user?.shiftStartedAt || new Date().toISOString().slice(0, 10);
  const shiftSales = useMemo(
    () =>
      state.sales.filter(
        (sale) =>
          sale.staffName === cashierName &&
          (!shiftStartedAt || sale.createdAt >= shiftStartedAt)
      ),
    [cashierName, shiftStartedAt, state.sales]
  );
  const paidShiftSales = useMemo(
    () => shiftSales.filter((sale) => sale.paymentType !== "refund"),
    [shiftSales]
  );
  const shiftWindowSales = useMemo(
    () =>
      state.sales.filter((sale) => !shiftStartedAt || sale.createdAt >= shiftStartedAt),
    [shiftStartedAt, state.sales]
  );
  const shiftGrams = useMemo(
    () => shiftGramBalances(state.products, shiftWindowSales),
    [shiftWindowSales, state.products]
  );
  const shiftSummary = useMemo(() => {
    const shiftWithdrawals = (state.cashWithdrawals || []).filter(
      (row) =>
        row.staffName === cashierName && (!shiftStartedAt || row.createdAt >= shiftStartedAt)
    );
    const withdrawalsTotal = shiftWithdrawals.reduce((sum, row) => sum + Number(row.amount || 0), 0);
    let cash = 0;
    let pos = 0;
    paidShiftSales.forEach((sale) => {
      const parts = getSalePaymentParts(sale);
      cash += parts.cash;
      pos += parts.pos;
    });
    const partialSales = paidShiftSales.filter((sale) => sale.paymentType === "partial");
    const otherMethods = groupOtherPaymentTotals(paidShiftSales);
    return {
      count: paidShiftSales.length,
      total: paidShiftSales.reduce((sum, sale) => sum + (sale.total || 0), 0),
      cash,
      pos,
      gramsSold: shiftGrams.soldGrams,
      gramsLeft: shiftGrams.remainingGrams,
      gramLines: shiftGrams.lines,
      partialTotal: partialSales.reduce((sum, sale) => sum + (sale.total || 0), 0),
      partialCount: partialSales.length,
      otherMethods,
      withdrawalsTotal,
      cashRegister: cash - withdrawalsTotal,
      withdrawals: shiftWithdrawals,
    };
  }, [paidShiftSales, shiftGrams, state.cashWithdrawals, cashierName, shiftStartedAt]);
  const recentSales = useMemo(() => {
    const pool = [...paidShiftSales];
    if (lastSale && lastSale.paymentType !== "refund" && !pool.some((sale) => sale.id === lastSale.id)) {
      pool.push(lastSale);
    }
    return pool
      .map((sale) => ({ sale, left: LAST_SALE_EDIT_MS - (now.getTime() - saleTime(sale.createdAt)) }))
      .filter((row) => row.left > 0)
      .sort((a, b) => saleTime(b.sale.createdAt) - saleTime(a.sale.createdAt));
  }, [paidShiftSales, lastSale, now]);
  const change = Math.max(0, (Number(paid) || 0) - total);
  const itemCount = cart.reduce((s, i) => s + i.qty, 0);
  const money = (value) => formatMoney(value, "az");

  const loadCashRegisterBalance = useCallback(async () => {
    if (!showCashExpense) return;
    try {
      const data = await api.getCashRegisterBalance();
      setCashRegisterBalance(data);
    } catch {
      setCashRegisterBalance(null);
    }
  }, [showCashExpense]);

  useEffect(() => {
    loadCashRegisterBalance();
  }, [loadCashRegisterBalance, state.sales, state.cashWithdrawals, state.expense]);

  useEffect(() => {
    if (!terminalMenuOpen) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [terminalMenuOpen]);

  const productCategories = useMemo(
    () => [{ id: "__all__", name: "Hamısı" }, ...state.groups.map((g) => ({ id: g.id, name: g.name }))],
    [state.groups]
  );
  const otherPayMethods = useMemo(
    () => (state.paymentMethods || []).filter((method) => method.active),
    [state.paymentMethods]
  );

  useEffect(() => {
    if (fastListTab >= productCategories.length) setFastListTab(0);
  }, [fastListTab, productCategories.length]);

  const buildReceiptData = useCallback(
    (saleOverride = null) => {
      const source = saleOverride || (cart.length ? { items: cart } : lastSale);
      if (!source?.items?.length) return null;

      const items = source.items;
      const disc = saleOverride?.discount ?? (cart.length ? Number(discount) || 0 : lastSale?.discount ?? 0);
      const discType = saleOverride?.discountType ?? (cart.length ? discountType : lastSale?.discountType ?? "AZN");
      const tot = saleOverride?.total ?? (cart.length ? total : lastSale?.total ?? 0);
      const paidAmt =
        saleOverride?.paidAmount ?? (cart.length ? Number(paid) || 0 : lastSale?.paidAmount ?? 0);
      const payment = saleOverride?.paymentType ?? lastSale?.paymentType ?? "cash";
      const customer =
        saleOverride?.customerName ??
        (cart.length ? selectedCustomer?.name : state.customers.find((c) => c.id === lastSale?.customerId)?.name) ??
        "";

      return {
        storeName: user?.firmName || "Mağaza",
        code: saleOverride?.code ?? lastSale?.code ?? (cart.length ? "ÖNİZLEME" : ""),
        createdAt: saleOverride?.createdAt ?? lastSale?.createdAt ?? new Date().toISOString(),
        items,
        discount: disc,
        discountType: discType,
        total: tot,
        paidAmount: paidAmt,
        change: Math.max(0, paidAmt - tot),
        paymentType: payment,
        paymentMethodName: saleOverride?.paymentMethodName ?? lastSale?.paymentMethodName ?? "",
        customerName: customer,
        staffName: saleOverride?.staffName ?? lastSale?.staffName ?? "Admin",
        note: saleOverride?.note ?? (cart.length ? note : lastSale?.note ?? ""),
      };
    },
    [cart, discount, discountType, lastSale, note, paid, selectedCustomer, state.customers, total, user?.firmName]
  );

  const handlePrint = (paper, copyLabel = "") => {
    const data = buildReceiptData();
    if (!data) {
      setMessage("Yazdırmak için sepete ürün ekleyin veya satış tamamlayın.");
      return;
    }
    const result = printSaleReceipt(data, { paper, copyLabel });
    if (!result.ok) setMessage(result.message);
    else setPrintOpen(false);
  };

  const handleWhatsApp = () => {
    const data = buildReceiptData();
    if (!data) {
      setMessage("Göndermek için sepete ürün ekleyin veya satış tamamlayın.");
      return;
    }
    const result = sendReceiptWhatsApp(data, phone || selectedCustomer?.phone || "");
    if (!result.ok) setMessage(result.message);
    else setPrintOpen(false);
  };

  useEffect(() => {
    if (!printOpen) return undefined;
    const onDocClick = (e) => {
      if (printWrapRef.current && !printWrapRef.current.contains(e.target)) {
        setPrintOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [printOpen]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = window.setTimeout(() => setMessage(""), 3500);
    return () => window.clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    setPaid(cart.length ? String(total) : "0");
  }, [total, activeTab, cart.length]);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem("posAutoPrintEnabled", autoPrint ? "1" : "0");
  }, [autoPrint]);

  useEffect(() => {
    if (shiftLocked) setShiftEndStep("summary");
  }, [shiftLocked]);

  useEffect(() => {
    let cancelled = false;
    const loadNotifications = async () => {
      try {
        const rows = await api.getBranchNotifications({ unread: "1" });
        if (!cancelled) setNotifications(Array.isArray(rows) ? rows : []);
      } catch {
        if (!cancelled) setNotifications([]);
      }
    };
    loadNotifications();
    const timer = setInterval(loadNotifications, 20000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [user?.branchId]);

  useEffect(() => {
    if (!isStaffUser) return undefined;
    let cancelled = false;
    const loadDeliveries = async () => {
      try {
        const rows = await api.getElemanPendingDeliveries();
        if (!cancelled) setElemanDeliveries(Array.isArray(rows) ? rows : []);
      } catch {
        if (!cancelled) setElemanDeliveries([]);
      }
    };
    loadDeliveries();
    const timer = setInterval(loadDeliveries, 12000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isStaffUser, user?.staffId]);

  const dismissNotifications = async () => {
    const ids = notifications.map((n) => n.id);
    setNotifications([]);
    try {
      await api.markBranchNotificationsRead(ids.length ? { ids } : {});
    } catch {
      /* ignore */
    }
  };

  const setCartForTab = (updater) => {
    setCarts((prev) => {
      const next = [...prev];
      next[activeTab] = typeof updater === "function" ? updater(next[activeTab]) : updater;
      return next;
    });
  };

  const setCustomerForTab = (id) => {
    setCustomerIds((prev) => {
      const next = [...prev];
      next[activeTab] = id;
      return next;
    });
  };

  const addProductToCart = (product, qty = 1) => {
    if (shiftLocked) {
      setMessage("Növbə bitib. Yenidən satış etmək olmaz — çıxış edin.");
      return;
    }
    const price = unitPriceForCart(product, priceType);
    const gramLine = isGramUnit(product.unit);
    setCartForTab((prev) => {
      const existing = prev.find((i) => i.productId === product.id && (!gramLine || i.unit === "qram"));
      if (existing && !gramLine) {
        return prev.map((i) => (i.productId === product.id ? { ...i, qty: i.qty + qty } : i));
      }
      if (existing && gramLine) {
        return prev.map((i) => (i.id === existing.id ? { ...i, qty: Number(i.qty) + Number(qty) } : i));
      }
      return [
        ...prev,
        {
          id: uid("line"),
          productId: product.id,
          name: product.name,
          qty,
          price,
          unit: gramLine ? "qram" : product.unit || "",
          discount: 0,
          note: "",
        },
      ];
    });
    setBarcode("");
    setSearchResults([]);
    setMobileView("cart");
    barcodeRef.current?.focus();
    playPosItemAddedSound();
  };

  const requestAddProduct = (product) => {
    if (shiftLocked) {
      setMessage("Növbə bitib. Yenidən satış etmək olmaz — çıxış edin.");
      return;
    }
    if (isGramUnit(product.unit)) {
      setGramProduct(product);
      setGramQty("");
      return;
    }
    addProductToCart(product);
  };

  const confirmGramAdd = (e) => {
    e.preventDefault();
    if (!gramProduct) return;
    const qty = Number(gramQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setMessage("Qram miqdarı düzgün deyil.");
      return;
    }
    if (Number(gramProduct.stock || 0) > 0 && qty > Number(gramProduct.stock)) {
      setMessage(`Stokda yalnız ${formatGrams(gramProduct.stock)} var.`);
      return;
    }
    addProductToCart(gramProduct, qty);
    setGramProduct(null);
    setGramQty("");
  };

  const handleBarcodeInput = (value) => {
    setBarcode(value);
    const q = value.trim().toLocaleLowerCase("tr");
    if (q.length >= 2) {
      setSearchResults(
        state.products
          .filter(
            (p) =>
              p.active &&
              (p.barcode.includes(q) ||
                p.name.toLocaleLowerCase("tr").includes(q) ||
                p.stockCode.toLocaleLowerCase("tr").includes(q))
          )
          .slice(0, 8)
      );
    } else {
      setSearchResults([]);
    }
  };

  const submitBarcode = () => {
    const product =
      state.products.find((p) => p.barcode === barcode.trim()) ||
      state.products.find((p) => p.stockCode === barcode.trim());
    if (product) requestAddProduct(product);
    else setMessage("Ürün bulunamadı.");
  };

  const addMisc = () => {
    const amount = Number(String(miscAmount).replace(",", "."));
    if (!amount) return;
    setCartForTab((prev) => [
      ...prev,
      {
        id: uid("line"),
        productId: null,
        name: "Muhtelif Tutar",
        qty: 1,
        price: amount,
        discount: 0,
        note: "",
      },
    ]);
    setMiscAmount("");
    playPosItemAddedSound();
  };

  const updateQty = (lineId, qty) => {
    setCartForTab((prev) =>
      prev
        .map((i) => {
          if (i.id !== lineId) return i;
          const next = Number(qty);
          if (!Number.isFinite(next) || next <= 0) return { ...i, qty: 0 };
          if (i.unit === "qram" || isGramUnit(i.unit)) return { ...i, qty: next };
          return { ...i, qty: Math.max(1, next) };
        })
        .filter((i) => i.qty > 0)
    );
  };

  const removeLine = (lineId) => setCartForTab((prev) => prev.filter((i) => i.id !== lineId));
  const clearCart = () => {
    setCartForTab([]);
    setPaid("0");
    setDiscount("");
  };

  const clearAllLines = () => setCartForTab([]);

  const adjustPaid = (value) => {
    setPaid(String(value));
  };

  const finalize = useCallback(async (paymentType, options = {}) => {
    if (shiftLocked) {
      setMessage("Növbə bitib. Yenidən satış etmək olmaz — çıxış edin.");
      return;
    }
    if (!cart.length) {
      setMessage("Sepet boş.");
      return;
    }

    let paidAmount = Number(paid) || 0;
    if (paymentType === "cash") {
      try { paidAmount = cashTendered(paid, total); } catch (error) { setMessage(error.message); return; }
    } else if (paymentType === "pos" || paymentType === "partial" || paymentType === "other") {
      paidAmount = total;
    }

    const payload = {
      items: cart,
      paymentType,
      customerId: customerId || null,
      staffName: user?.staffName || "Admin",
      note,
      discount: Number(discount) || 0,
      discountType,
      paidAmount,
    };

    if (paymentType === "partial") {
      payload.cashAmount = options.cashAmount;
      payload.posAmount = options.posAmount;
    }

    if (paymentType === "other") {
      payload.paymentMethodId = options.paymentMethodId;
      payload.paymentMethodName = options.paymentMethodName;
    }

    try {
      const sale = await completeSale(payload);

      setLastSale(sale);
      setMessage("Satış tamamlandı.");
      playPosPaymentSound();
      setCartForTab([]);
      setPaid("0");
      setDiscount("");
      setCustomerForTab("");
      setSplitModalOpen(false);
      setSplitCash("");
      setSplitPos("");
      setSplitError("");
      setOtherPayOpen(false);

      if (autoPrint) {
        printSaleReceipt(
          {
            storeName: user?.firmName || "Mağaza",
            code: sale.code,
            createdAt: sale.createdAt,
            items: sale.items,
            discount: sale.discount,
            discountType: sale.discountType,
            total: sale.total,
            paidAmount: sale.paidAmount,
            cashAmount: sale.cashAmount,
            posAmount: sale.posAmount,
            change: Math.max(0, sale.paidAmount - sale.total),
            paymentType: sale.paymentType,
            paymentMethodName: sale.paymentMethodName,
            customerName: selectedCustomer?.name || "",
            staffName: sale.staffName,
            note: sale.note,
          },
          { paper: "thermal", copyLabel: "SATIŞ FİŞİ" }
        );
      }
    } catch (err) {
      setMessage(err.message || "Satış kaydedilemedi.");
      if (paymentType === "partial") {
        setSplitError(err.message || "Satış kaydedilemedi.");
      }
    }
  }, [autoPrint, cart, completeSale, customerId, discount, discountType, note, paid, total, selectedCustomer, shiftLocked, user?.firmName, user?.staffName]);

  const openSplitModal = useCallback(() => {
    if (!cart.length) {
      setMessage("Sepet boş.");
      return;
    }
    setSplitCash("");
    setSplitPos("");
    setSplitError("");
    setSplitModalOpen(true);
  }, [cart.length]);

  const handleSplitCashChange = (value) => {
    const raw = value.replace(",", ".");
    setSplitCash(raw);
    setSplitError("");
    const cash = Number(raw);
    if (!Number.isNaN(cash) && raw !== "") {
      setSplitPos(String(Math.max(0, Number((total - cash).toFixed(2)))));
    }
  };

  const handleSplitPosChange = (value) => {
    const raw = value.replace(",", ".");
    setSplitPos(raw);
    setSplitError("");
    const pos = Number(raw);
    if (!Number.isNaN(pos) && raw !== "") {
      setSplitCash(String(Math.max(0, Number((total - pos).toFixed(2)))));
    }
  };

  const submitSplitPayment = async (e) => {
    e?.preventDefault();
    let cash, pos;
    try {
      ({cash, pos} = resolvePaymentAmounts("partial", total, splitCash, splitPos));
    } catch (error) {
      setSplitError(error.message);
      return;
    }
    await finalize("partial", { cashAmount: cash, posAmount: pos });
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "F8") {
        e.preventDefault();
        finalize("cash");
      }
      if (e.key === "F9") {
        e.preventDefault();
        finalize("pos");
      }
      if (e.key === "F10") {
        e.preventDefault();
        openSplitModal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finalize, openSplitModal]);

  const filteredCustomers = state.customers.filter((c) =>
    c.name.toLocaleLowerCase("tr").includes(customerSearch.toLocaleLowerCase("tr"))
  );

  const fastProducts = state.products.filter((p) => p.active && p.onSalePage);

  const tabTotals = carts.map((c) => calcCartTotal(c, 0, "AZN"));

  const priceProduct = state.products.find(
    (p) => p.barcode === priceLookup.trim() || p.stockCode === priceLookup.trim()
  );

  const visibleProducts = useMemo(() => {
    const saleProducts = state.products.filter((p) => p.active && p.onSalePage);
    const pool = saleProducts.length ? saleProducts : state.products.filter((p) => p.active);
    const category = productCategories[fastListTab] || productCategories[0];
    if (!category || category.id === "__all__") return pool;
    return pool.filter((p) => p.groupId === category.id);
  }, [state.products, productCategories, fastListTab]);

  const handleCashExpenseSubmit = async ({ amount, reason, note }) => {
    setExpenseLoading(true);
    setMessage("");
    try {
      await addCashWithdrawal({ amount, reason, note });
      setMessage("Kassadan xərc qeyd edildi.");
      await loadCashRegisterBalance();
      setExpenseModalOpen(false);
    } catch (err) {
      throw err;
    } finally {
      setExpenseLoading(false);
    }
  };

  const terminalNavigation = isCashier ? navigation.filter((item) => item.path === "/sales") : navigation;

  const handleStaffLogin = async (staffLogin, staffPassword) => {
    const account = await loginStaff(staffLogin, staffPassword, { fromBranch: isBranchSession });
    setStaffLoginOpen(false);
    setTerminalMenuOpen(false);
    navigate(getPostLoginPath(account), { replace: true });
  };

  const handleEndShift = async () => {
    const lastBranch = sessionStorage.getItem("ugurpos_admin_last_branch");
    const result = await endStaffShift();
    setShiftLocked(false);
    setShiftEndStep(null);
    if (result === "branch") {
      navigate("/sales", { replace: true });
      return;
    }
    if (result === "admin") {
      navigate(lastBranch ? `/admin/branches/${lastBranch}` : "/admin/branches", { replace: true });
      return;
    }
    const next = loginPathForAccount(user);
    logout();
    navigate(next, { replace: true });
  };

  const changeLastPayment = async (sale, paymentType) => {
    if (!sale || paymentSaving || sale.paymentType === paymentType) return;
    setPaymentSaving(sale.id);
    setMessage("");
    try {
      const updated = await updateSalePayment(sale.id, paymentType);
      setLastSale(updated);
      setMessage(paymentType === "cash" ? "Ödəniş nəğdə keçdi." : "Ödəniş karta keçdi.");
    } catch (err) {
      setMessage(err.message || "Ödəniş dəyişmədi.");
    } finally {
      setPaymentSaving(false);
    }
  };

  const handleShiftEndRequest = () => {
    setTerminalMenuOpen(false);
    setShiftEndStep("confirm");
  };

  const handleShiftEndConfirm = async () => {
    try {
      sessionStorage.setItem(SHIFT_LOCK_KEY, "1");
    } catch {
      /* ignore */
    }
    setShiftLocked(true);
    setShiftEndStep("summary");
    if (isStaffUser && !user?.impersonating) {
      const endedAt = new Date().toISOString();
      try {
        if (user?.offlineSession) await api.closeStaffShift({ staffId: user.staffId, endedAt });
        else await api.endStaffShift();
      } catch (err) {
        if (isNetworkError(err) || user?.offlineSession) enqueueShiftClose(user.staffId, endedAt);
      }
    }
  };

  return (
    <div className={`sales-page bp-sales sales-terminal dzy-sales dzy-sales--${mobileView}`}>
      {notifications.length > 0 && (
        <div className="alert alert-info sales-alert sales-stock-alert">
          <div>
            {notifications.slice(0, 3).map((n) => (
              <p key={n.id}>
                <strong>{n.title}</strong>
                {n.detail ? ` — ${n.detail}` : ""}
              </p>
            ))}
            {notifications.length > 3 && <small>+{notifications.length - 3} digər bildiriş</small>}
          </div>
          <button type="button" onClick={dismissNotifications}>
            Oxundu
          </button>
        </div>
      )}
      {message && (
        <div className="alert alert-info sales-alert">
          {message}
          <button type="button" onClick={() => setMessage("")}>
            ×
          </button>
        </div>
      )}
      {shiftLocked && (
        <div className="alert alert-danger sales-alert">
          Növbə bağlanıb. Səhifəni yeniləsəniz belə satış davam etməz — çıxış edin.
        </div>
      )}

      <header className="dzy-sales__top">
        <div className="dzy-sales__terminal">
          <button
            type="button"
            className="dzy-sales__menu-btn"
            onClick={() => setTerminalMenuOpen((open) => !open)}
            aria-label="Menünü aç"
            aria-expanded={terminalMenuOpen}
          >
            <i className="fa fa-bars" />
          </button>
          <strong>Terminal 01</strong>
        </div>
        <div className="dzy-sales__search">
          <i className="fa fa-barcode" />
          <select className="sales-price-select" value={priceType} onChange={(e) => setPriceType(e.target.value)}>
            <option value="price1">Fiyat 1</option>
            <option value="price2">Fiyat 2</option>
          </select>
          <input
            ref={barcodeRef}
            className="sales-barcode-input"
            placeholder="Barkod okutun veya ürün arayın..."
            value={barcode}
            onChange={(e) => handleBarcodeInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submitBarcode()}
            autoFocus
          />
          <button type="button" className="dzy-sales__icon-btn dzy-sales__icon-btn--primary" onClick={submitBarcode}>
            <i className="fa fa-search" />
          </button>
          <button type="button" className="dzy-sales__icon-btn dzy-sales__icon-btn--soft" onClick={() => setPriceModal(true)}>
            <i className="fa fa-line-chart" />
          </button>
          <div className="sales-dropdown-wrap" ref={printWrapRef}>
            <button type="button" className="dzy-sales__icon-btn dzy-sales__icon-btn--soft" onClick={() => setPrintOpen(!printOpen)}>
              <i className="fa fa-print" />
            </button>
            {printOpen && (
              <div className="sales-dropdown-menu">
                <button type="button" onClick={() => handlePrint("thermal", "SATIŞ FİŞİ")}>
                  Termal Yazıcı İle Yazdır
                </button>
                <button type="button" onClick={() => handlePrint("a4", "MÜŞTERİ NÜSHASI")}>
                  A4 Yazıcı İle Yazdır
                </button>
                <button type="button" onClick={handleWhatsApp}>
                  WhatsApp İle Gönder
                </button>
                <button type="button" onClick={() => setAutoPrint((prev) => !prev)}>
                  Auto Print: {autoPrint ? "ON" : "OFF"}
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="dzy-sales__grand-total">
          <span>CƏMİ MƏBLƏĞ</span>
          <strong>{money(total)}</strong>
        </div>
      </header>

      <section className="dzy-payment-panel" aria-label="Ödəniş məlumatı">
        <label>
          <span>Ödənilən</span>
          <input
            value={paid}
            onChange={(e) => setPaid(e.target.value.replace(",", "."))}
            inputMode="decimal"
            placeholder="0.00"
          />
        </label>
        <div className="dzy-payment-panel__quick">
          {[10, 20, 50, 100].map((n) => (
            <button key={n} type="button" onClick={() => adjustPaid(n)}>
              {n}
            </button>
          ))}
        </div>
        <strong className="dzy-payment-panel__change">Para üstü: {money(change)}</strong>
      </section>

      {terminalMenuOpen && (
        <div className="dzy-terminal-menu">
          <div className="dzy-terminal-menu__backdrop" onClick={() => setTerminalMenuOpen(false)} />
          <nav className="dzy-terminal-menu__panel" aria-label="POS menü">
            <div className="dzy-terminal-menu__head">
              <strong>BenimPOS</strong>
              <button type="button" onClick={() => setTerminalMenuOpen(false)} aria-label="Menünü bağla">
                ×
              </button>
            </div>
            <div className="dzy-terminal-menu__body">
            <div className="ugur-terminal-design"><DesignSwitch /></div>
            {isBranchSession && (
              <div className="dzy-terminal-menu__staff-login">
                <span>{t("login.staffFromBranch")}</span>
                <button type="button" onClick={() => setStaffLoginOpen(true)}>
                  {t("login.staffSubmit")}
                </button>
              </div>
            )}
            {terminalNavigation.map((item) =>
              item.children?.length ? (
                <div className="dzy-terminal-menu__group" key={item.labelKey || item.label}>
                  <span>
                    <i className={`fa ${item.icon}`} />
                    {item.labelKey ? t(item.labelKey) : item.label}
                  </span>
                  {item.children.map((child) => (
                    <Link key={child.path} to={child.path} onClick={() => setTerminalMenuOpen(false)}>
                      {child.labelKey ? t(child.labelKey) : child.label}
                    </Link>
                  ))}
                </div>
              ) : (
                <Link
                  key={item.path}
                  className="dzy-terminal-menu__link"
                  to={item.path}
                  onClick={() => setTerminalMenuOpen(false)}
                >
                  <i className={`fa ${item.icon}`} />
                  {item.labelKey ? t(item.labelKey) : item.label}
                </Link>
              )
            )}
            {showCashExpense && (
              <button
                type="button"
                className="dzy-terminal-menu__expense-btn"
                onClick={() => {
                  setExpenseModalOpen(true);
                  setTerminalMenuOpen(false);
                }}
              >
                <i className="fa fa-minus-circle" />
                Kassadan xərc
              </button>
            )}
            {isCashier && recentSales.length > 0 && (
              <div className="dzy-last-sales">
                {recentSales.map(({ sale, left }) => {
                  const seconds = Math.ceil(left / 1000);
                  return (
                    <div className="dzy-last-sale" key={sale.id}>
                      <div className="dzy-last-sale__meta">
                        <strong>
                          {money(sale.total)} · {paymentLabel(sale.paymentType, sale)}
                        </strong>
                        <small>
                          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
                        </small>
                      </div>
                      <ul className="dzy-last-sale__items">
                        {(sale.items || []).map((item, index) => (
                          <li key={item.id || `${sale.id}-${index}`}>
                            <span>{item.name}</span>
                            <b>{item.qty}</b>
                          </li>
                        ))}
                      </ul>
                      <div className="dzy-last-sale__pay">
                        <button
                          type="button"
                          className={sale.paymentType === "cash" ? "is-on" : ""}
                          disabled={Boolean(paymentSaving)}
                          onClick={() => changeLastPayment(sale, "cash")}
                        >
                          Nakit
                        </button>
                        <button
                          type="button"
                          className={sale.paymentType === "pos" ? "is-on" : ""}
                          disabled={Boolean(paymentSaving)}
                          onClick={() => changeLastPayment(sale, "pos")}
                        >
                          Kart
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {isCashier && (
              <button type="button" className="dzy-terminal-menu__shift" onClick={handleShiftEndRequest}>
                <i className="fa fa-sign-out" />
                Nöbeti Bitir
              </button>
            )}
            </div>
          </nav>
        </div>
      )}

      {searchResults.length > 0 && (
        <div className="dzy-sales__search-results">
          {searchResults.map((p) => (
            <button key={p.id} type="button" onClick={() => requestAddProduct(p)}>
              <span>{p.name}</span>
              <strong>{money(p[priceType] ?? p.price1)}</strong>
            </button>
          ))}
        </div>
      )}

      <main className="dzy-sales__workspace">
        <aside className="dzy-cart">
          <div className="dzy-cart__head">
            <h5>SƏBƏT ({itemCount} ELEMENT)</h5>
            <button type="button" onClick={clearAllLines}>
              <i className="fa fa-trash" /> Təmizlə
            </button>
          </div>
          <ul className="dzy-cart__tabs">
            {tabTotals.map((tabTotal, idx) => (
              <li key={idx}>
                <button type="button" className={activeTab === idx ? "active" : ""} onClick={() => setActiveTab(idx)}>
                  Müşteri {idx + 1} ({tabTotal.toFixed(2)})
                </button>
              </li>
            ))}
          </ul>
          <div className="dzy-cart__table">
            <table>
              <thead>
                <tr>
                  <th>Məhsul</th>
                  <th>Miqdar</th>
                  <th>Qiymət</th>
                  <th>Məbləğ</th>
                </tr>
              </thead>
              <tbody>
                {cart.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="sales-empty">
                      Sepet boş.
                    </td>
                  </tr>
                ) : (
                  cart.map((line) => (
                    <tr key={line.id}>
                      <td>
                        <strong>{cartLineLabel(line)}</strong>
                        <button type="button" className="dzy-cart__remove" onClick={() => removeLine(line.id)} disabled={shiftLocked}>
                          <i className="fa fa-trash" />
                        </button>
                      </td>
                      <td>
                        <div className="dzy-cart__qty">
                          <button type="button" onClick={() => updateQty(line.id, line.qty - (line.unit === "qram" ? 10 : 1))} disabled={shiftLocked}>
                            -
                          </button>
                          <input
                            type="number"
                            min={line.unit === "qram" ? "1" : "1"}
                            step={line.unit === "qram" ? "1" : "1"}
                            value={line.qty}
                            onChange={(e) => updateQty(line.id, Number(e.target.value))}
                            disabled={shiftLocked}
                          />
                          <button type="button" onClick={() => updateQty(line.id, line.qty + (line.unit === "qram" ? 10 : 1))} disabled={shiftLocked}>
                            +
                          </button>
                        </div>
                        {(line.unit === "qram" || isGramUnit(line.unit)) && <small>qram</small>}
                      </td>
                      <td>{line.price.toFixed(4)}</td>
                      <td>{(line.qty * line.price).toFixed(2)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="dzy-cart__footer">
            <div>
              <span>Ara cəmi:</span>
              <strong>{money(gross)}</strong>
            </div>
            <div>
              <span>ƏDV (18%):</span>
              <strong>{money(gross * 0.18)}</strong>
            </div>
            <div className="dzy-cart__footer-actions">
              <button type="button" onClick={() => handlePrint("thermal", "SATIŞ FİŞİ")}>
                Qəbz Çap Et
              </button>
              <button type="button" onClick={() => setShowDetails(!showDetails)}>
                Endirim Et
              </button>
            </div>
          </div>
        </aside>

        <section className="dzy-products">
          <ul className="dzy-products__categories">
            {productCategories.map((category, idx) => (
              <li key={category.id}>
                <button type="button" className={fastListTab === idx ? "active" : ""} onClick={() => setFastListTab(idx)}>
                  {category.name}
                </button>
              </li>
            ))}
          </ul>
          <div className="dzy-products__grid">
            {visibleProducts.length === 0 ? (
              <p className="dzy-products__empty">Bu qrupda məhsul yoxdur.</p>
            ) : (
              visibleProducts.map((p) => (
              <button key={p.id} type="button" className="dzy-product-card" onClick={() => requestAddProduct(p)} disabled={shiftLocked}>
                {p.hasImage ? (
                  <img src={getProductImageSrc(p)} alt="" loading="lazy" />
                ) : (
                  <span className="dzy-product-card__placeholder">
                    <i className="fa fa-shopping-bag" />
                  </span>
                )}
                <span>
                  {isGramUnit(p.unit) ? (
                    <>
                      <em>{formatStockLabel(p.stock, p.unit)} </em>
                      {p.name}
                    </>
                  ) : (
                    p.name
                  )}
                </span>
                <strong>{money(p.price1)}</strong>
                {isGramUnit(p.unit) && <small className="dzy-product-card__unit">{getDisplayCurrency()}/kq</small>}
              </button>
              ))
            )}
          </div>
        </section>
      </main>

      {showDetails && (
        <div className="dzy-sales__drawer">
          <div className="sales-toolbar-misc">
            <input placeholder="Muhtelif Tutar" value={miscAmount} onChange={(e) => setMiscAmount(e.target.value)} />
            <button type="button" className="btn btn-primary-rgba" onClick={addMisc}>
              Ekle
            </button>
          </div>
          <div className="sales-toolbar-discount">
            <input
              placeholder="İsk. Değeri"
              value={discount}
              onChange={(e) => setDiscount(e.target.value.replace(",", "."))}
            />
            <select value={discountType} onChange={(e) => setDiscountType(e.target.value)}>
              <option value="AZN">{getDisplayCurrency()}</option>
              <option value="Yüzde">Yüzde</option>
            </select>
          </div>
          <input placeholder="Satışa dair notlar" value={note} onChange={(e) => setNote(e.target.value)} />
          <input placeholder="Telefon (5xxxxxxxxxx)" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <button type="button" className="btn btn-info" onClick={() => setCustomerModal(true)}>
            Müşteri Seç
          </button>
        </div>
      )}

      <footer className="dzy-paybar">
        <button type="button" className="dzy-paybar__btn dzy-paybar__btn--cash" onClick={() => finalize("cash")}>
          <i className="fa fa-money" />
          <span>NAKİT</span>
        </button>
        <button type="button" className="dzy-paybar__btn dzy-paybar__btn--pos" onClick={() => finalize("pos")}>
          <i className="fa fa-credit-card" />
          <span>POS</span>
        </button>
        <button type="button" className="dzy-paybar__btn dzy-paybar__btn--partial" onClick={openSplitModal}>
          <i className="fa fa-columns" />
          <span>HİSSƏLİ</span>
        </button>
        <button type="button" className="dzy-paybar__btn dzy-paybar__btn--other" onClick={() => setOtherPayOpen(true)}>
          <i className="fa fa-ellipsis-h" />
          <span>Diğer</span>
        </button>
        <button type="button" className="dzy-paybar__print" onClick={() => handlePrint("thermal", "SATIŞ FİŞİ")}>
          <i className="fa fa-print" />
        </button>
      </footer>

      <nav className="dzy-mobile-nav" aria-label="Mobil satış bölmələri">
        <button
          type="button"
          className={mobileView === "products" ? "active" : ""}
          onClick={() => setMobileView("products")}
        >
          <i className="fa fa-th-large" />
          <span>Məhsullar</span>
        </button>
        <button
          type="button"
          className={mobileView === "cart" ? "active" : ""}
          onClick={() => setMobileView("cart")}
        >
          <i className="fa fa-shopping-cart" />
          <span>Səbət ({itemCount})</span>
        </button>
      </nav>

      <div className="dzy-sales__hidden-tools">
        <input
          value={paid}
          onChange={(e) => setPaid(e.target.value.replace(",", "."))}
          placeholder="Ödənilən"
          aria-label="Ödənilən"
        />
        <button type="button" onClick={() => adjustPaid(Number(paid || 0) + 20)}>
          +20
        </button>
        <button type="button" onClick={() => adjustPaid(Math.max(0, Number(paid || 0) - 20))}>
          -20
        </button>
        <button type="button" onClick={() => setOtherOpen(!otherOpen)}>
          Diğer
        </button>
        {otherOpen && (
          <div className="sales-dropdown-menu">
            <label>
              <input type="checkbox" /> Terazi Modu
            </label>
            <label>
              <input type="checkbox" /> İade Modu
            </label>
          </div>
        )}
        <div>
          <span>{now.toLocaleString("tr-TR")}</span>
          <span>Para Üstü: {change.toFixed(2)}</span>
          <span>
            Limit: {(selectedCustomer?.creditLimit || 0).toFixed(2)} Kalan:{" "}
            {((selectedCustomer?.creditLimit || 0) - (selectedCustomer?.debt || 0)).toFixed(2)}
          </span>
          {customerId && (
            <button type="button" onClick={() => setCustomerForTab("")}>
              Müşteri kaldır
            </button>
          )}
        </div>
      </div>

      <CashExpenseModal
        open={expenseModalOpen}
        onClose={() => setExpenseModalOpen(false)}
        onSubmit={handleCashExpenseSubmit}
        balance={cashRegisterBalance}
        loading={expenseLoading}
      />

      <Modal
        open={shiftEndStep === "confirm"}
        title="Nöbeti bitir"
        onClose={() => setShiftEndStep(null)}
      >
        <p className="cashier-shift-confirm__text">Növbəni bitirmək istəyirsiniz?</p>
        <p className="cashier-shift-confirm__hint">Təsdiq etdikdən sonra növbə xülasəsi göstəriləcək və hesabdan çıxış ediləcək.</p>
        <div className="cashier-shift-summary__actions">
          <button type="button" className="btn btn-default" onClick={() => setShiftEndStep(null)}>
            Xeyr
          </button>
          <button type="button" className="btn btn-danger" onClick={handleShiftEndConfirm}>
            Bəli, bitir
          </button>
        </div>
      </Modal>

      <Modal
        open={shiftEndStep === "summary"}
        title="Nöbet Çıkış Özeti"
        onClose={() => {}}
        closable={false}
        size="lg"
      >
        <div className="cashier-shift-summary">
          <div className="cashier-shift-summary__hero">
            <span>Kasiyer</span>
            <strong>{cashierName}</strong>
            <small>Giriş: {shiftStartedAt ? new Date(shiftStartedAt).toLocaleString("tr-TR") : "—"}</small>
          </div>
          <div className="cashier-shift-summary__grid">
            <div>
              <span>Satış adedi</span>
              <strong>{shiftSummary.count}</strong>
            </div>
            <div>
              <span>Toplam satış</span>
              <strong>{money(shiftSummary.total)}</strong>
            </div>
            <div>
              <span>Satılan çəki</span>
              <strong>{formatGrams(shiftSummary.gramsSold || 0)}</strong>
            </div>
            <div>
              <span>Qalan çəki</span>
              <strong>{formatGrams(shiftSummary.gramsLeft || 0)}</strong>
            </div>
            <div>
              <span>Nakit</span>
              <strong>{money(shiftSummary.cash)}</strong>
            </div>
            <div>
              <span>POS</span>
              <strong>{money(shiftSummary.pos)}</strong>
            </div>
            <div>
              <span>Hissəli ödəmə</span>
              <strong>{money(shiftSummary.partialTotal)}</strong>
              {shiftSummary.partialCount > 0 && <small>{shiftSummary.partialCount} satış</small>}
            </div>
            {shiftSummary.otherMethods.map((method) => (
              <div key={method.name}>
                <span>{method.name}</span>
                <strong>{money(method.total)}</strong>
                {method.count > 0 && <small>{method.count} satış</small>}
              </div>
            ))}
            <div>
              <span>Kassadan xərc</span>
              <strong>{money(shiftSummary.withdrawalsTotal)}</strong>
            </div>
            <div>
              <span>Nakit kasa</span>
              <strong className={Number(cashRegisterBalance?.balance ?? shiftSummary.cashRegister) < 0 ? "cash-negative" : ""}>
                {money(cashRegisterBalance?.balance ?? shiftSummary.cashRegister)}
              </strong>
            </div>
          </div>
          {shiftSummary.gramLines.length > 0 && (
            <div className="cashier-shift-summary__grams">
              <span>Çəki</span>
              <ul>
                {shiftSummary.gramLines.map((line) => (
                  <li key={line.name}>
                    <strong>{line.name}</strong>
                    <span>Satılan {formatGrams(line.soldGrams)}</span>
                    <span>Qalan {formatGrams(line.remainingGrams)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {shiftSummary.withdrawals.length > 0 && (
            <div className="cashier-shift-summary__expenses">
              <span>Kassadan çıxarılanlar</span>
              <ul>
                {shiftSummary.withdrawals.map((row) => (
                  <li key={row.id}>
                    <strong>{money(row.amount)}</strong>
                    <span>{row.reason}</span>
                    <time>{new Date(row.createdAt).toLocaleString("tr-TR")}</time>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="cashier-shift-summary__notice">
            Növbə bitdi. Məlumatı yoxlayın və çıxış edin.
          </p>
          <div className="cashier-shift-summary__actions cashier-shift-summary__actions--final">
            <button type="button" className="btn btn-danger" onClick={handleEndShift}>
              Çıxış et
            </button>
          </div>
        </div>
      </Modal>

      <Modal open={otherPayOpen} title="Diğer ödeme yöntemleri" onClose={() => setOtherPayOpen(false)}>
        {otherPayMethods.length === 0 ? (
          <p className="other-pay-empty">Admin panelden ödeme yöntemi ekleyin</p>
        ) : (
          <div className="other-pay-list">
            {otherPayMethods.map((method) => (
              <button
                key={method.id}
                type="button"
                className="other-pay-list__btn"
                onClick={() => finalize("other", { paymentMethodId: method.id, paymentMethodName: method.name })}
              >
                <strong>{method.name}</strong>
                <span>{money(total)}</span>
              </button>
            ))}
          </div>
        )}
      </Modal>

      <Modal open={splitModalOpen} title="Hissəli ödəmə" onClose={() => setSplitModalOpen(false)}>
        <form className="split-payment-form" onSubmit={submitSplitPayment}>
          <p className="split-payment-form__total">
            Toplam: <strong>{money(total)}</strong>
          </p>
          <label>Nakit ({getDisplayCurrency()})</label>
          <input
            type="number"
            step="0.01"
            min="0"
            placeholder="0.00"
            value={splitCash}
            onChange={(e) => handleSplitCashChange(e.target.value)}
            autoFocus
          />
          <label>Kart / POS ({getDisplayCurrency()})</label>
          <input
            type="number"
            step="0.01"
            min="0"
            placeholder="0.00"
            value={splitPos}
            onChange={(e) => handleSplitPosChange(e.target.value)}
          />
          {splitError && <p className="login-error">{splitError}</p>}
          <div className="form-actions">
            <button type="button" className="btn btn-default" onClick={() => setSplitModalOpen(false)}>
              Ləğv et
            </button>
            <button type="submit" className="btn btn-success">
              Satışı tamamla
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={!!gramProduct}
        title={gramProduct ? `${gramProduct.name} — qram` : "Qram"}
        onClose={() => setGramProduct(null)}
      >
        {gramProduct ? (
          <form className="erp-form" onSubmit={confirmGramAdd}>
            <p className="hint-text">
              Stok: {formatStockLabel(gramProduct.stock, gramProduct.unit)}. Qiymət: {money(gramProduct.price1)} / kq.
            </p>
            <label className="erp-field">
              <span>Satılacaq qram *</span>
              <input
                type="number"
                min="1"
                step="1"
                value={gramQty}
                onChange={(e) => setGramQty(e.target.value)}
                autoFocus
                required
              />
            </label>
            {Number(gramQty) > 0 && (
              <p className="hint-text">
                Məbləğ: {money((Number(gramQty) * unitPriceForCart(gramProduct, priceType)) || 0)}
              </p>
            )}
            <div className="form-actions">
              <button type="button" className="btn btn-default" onClick={() => setGramProduct(null)}>
                Ləğv
              </button>
              <button type="submit" className="btn btn-primary">
                Səbətə əlavə et
              </button>
            </div>
          </form>
        ) : null}
      </Modal>

      <Modal open={staffLoginOpen} title={t("login.staffTitle")} onClose={() => setStaffLoginOpen(false)}>
        <StaffLoginForm onSubmit={handleStaffLogin} loading={authLoading} compact />
      </Modal>

      <Modal open={customerModal} title="Müşteri Seç" onClose={() => setCustomerModal(false)}>
        <input
          className="form-control"
          placeholder="Müşteri ara..."
          value={customerSearch}
          onChange={(e) => setCustomerSearch(e.target.value)}
        />
        <div className="customer-list-modal">
          {filteredCustomers.map((c) => (
            <button
              key={c.id}
              type="button"
              className="customer-option"
              onClick={() => {
                setCustomerForTab(c.id);
                setCustomerModal(false);
              }}
            >
              <strong>{c.name}</strong>
              <span>Borç: {money(c.debt)}</span>
            </button>
          ))}
        </div>
      </Modal>

      <Modal
        open={elemanDeliveries.length > 0}
        title="Əlman təhvili"
        onClose={() => {}}
        closable={false}
      >
        {elemanDeliveries[0] && (
          <div>
            <p>
              <strong>{elemanDeliveries[0].elemanName}</strong> bu məhsulları təhvil almısınız?
            </p>
            <ul>
              {(elemanDeliveries[0].lines || []).map((line, index) => (
                <li key={`${line.productId}-${index}`}>
                  {line.qty} {line.unit} {line.name}
                </li>
              ))}
            </ul>
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(acceptingDelivery)}
                onClick={async () => {
                  setAcceptingDelivery(elemanDeliveries[0].id);
                  try {
                    await api.acceptElemanDelivery(elemanDeliveries[0].id);
                    setElemanDeliveries((prev) => prev.filter((row) => row.id !== elemanDeliveries[0].id));
                    setMessage("Təhvil qəbul edildi.");
                  } catch (err) {
                    setMessage(err.message);
                  } finally {
                    setAcceptingDelivery("");
                  }
                }}
              >
                Qəbul et
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={priceModal} title="Fiyat Gör" onClose={() => setPriceModal(false)}>
        <input
          className="form-control"
          placeholder="Barkod okutun..."
          value={priceLookup}
          onChange={(e) => setPriceLookup(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
        />
        {priceProduct ? (
          <div className="sales-price-result">
            <p>
              <strong>{priceProduct.name}</strong>
            </p>
            <p>Fiyat 1: {money(priceProduct.price1)}</p>
            <p>Fiyat 2: {money(priceProduct.price2)}</p>
            <p>Stok: {priceProduct.stock}</p>
          </div>
        ) : (
          priceLookup && <p>Ürün bulunamadı.</p>
        )}
      </Modal>
    </div>
  );
}
