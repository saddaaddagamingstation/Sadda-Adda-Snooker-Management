import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Plus,
  Search,
  Users,
  X,
  ChevronRight,
  Wallet,
  IndianRupee,
  MessageCircle,
  CheckSquare,
  FileSpreadsheet,
} from "lucide-react";
import api, { inr } from "@/lib/api";
import { loadCreditCustomers, invalidateCreditData } from "./creditData";
import { useAuth } from "@/lib/auth";
import { toast } from "sonner";

const EMPTY_FORM = {
  name: "",
  mobile: "",
  initial_type: "advance",
  initial_amount: "",
  initial_method: "cash",
};

const isValidIndianMobile = (mobile) => /^[6-9]\d{9}$/.test(mobile);

export default function Customers() {
  const { can } = useAuth();
  const canCreateCustomer = can("credit_create_customer");
  const requestSequence = useRef(0);
  const [rows, setRows] = useState([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [mobileTouched, setMobileTouched] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [sendQueue, setSendQueue] = useState([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [preparedMessage, setPreparedMessage] = useState("");
  const [preparedCustomerId, setPreparedCustomerId] = useState(null);
  const [preparingStatement, setPreparingStatement] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [exporting, setExporting] = useState(false);
  const EXPORT_COLUMNS = [
    { key: "name", label: "Customer Name", type: "String" },
    { key: "mobile", label: "Mobile Number", type: "String" },
    { key: "customer_code", label: "Customer ID", type: "String" },
    { key: "created_at", label: "Date Joined", type: "String", format: (value) => value ? new Date(value).toLocaleDateString("en-IN") : "" },
    { key: "outstanding", label: "Outstanding Balance (INR)", type: "Number" },
    { key: "advance", label: "Available Advance (INR)", type: "Number" },
    { key: "lifetime_credit", label: "Lifetime Credit (INR)", type: "Number" },
    { key: "lifetime_payments", label: "Lifetime Payments (INR)", type: "Number" },
    { key: "status", label: "Account Status", type: "String" },
  ];
  const [exportColumns, setExportColumns] = useState(EXPORT_COLUMNS.map((column) => column.key));

  const mobileValid = isValidIndianMobile(form.mobile);
  const openingAmount = Number(form.initial_amount || 0);
  const amountValid =
    form.initial_amount === "" ||
    (Number.isFinite(openingAmount) && openingAmount >= 0);

  const load = async (query = search, force = false) => {
    const requestId = ++requestSequence.current;
    try {
      setLoading(true);
      setLoadError("");
      const data = await loadCreditCustomers(query, force);
      if (requestId !== requestSequence.current) return;
      setRows(data || []);
    } catch (error) {
      if (requestId !== requestSequence.current) return;
      const message =
        error.response?.data?.detail || "Unable to load customers";
      setLoadError(message);
      toast.error(message);
    } finally {
      if (requestId === requestSequence.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => load(search), 250);
    return () => {
      clearTimeout(timer);
      // Invalidate an in-flight request as soon as the search changes/unmounts.
      requestSequence.current += 1;
    };
  }, [search]);

  const toggleExportColumn = (key) => {
    setExportColumns((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  };

  const exportCustomers = async () => {
    if (!exportColumns.length || exporting) return;
    try {
      setExporting(true);
      const allCustomers = [];
      const pageSize = 250;
      let offset = 0;
      while (true) {
        const response = await api.get("/credit/customers", { params: { search, limit: pageSize, skip: offset } });
        const page = response.data || [];
        allCustomers.push(...page);
        if (page.length < pageSize) break;
        offset += page.length;
      }
      if (!allCustomers.length) {
        toast.warning("No customers available to export");
        return;
      }
      const columns = EXPORT_COLUMNS.filter((column) => exportColumns.includes(column.key));
      const xmlEscape = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\"/g, "&quot;").replace(/'/g, "&apos;");
      const columnName = (index) => {
        let name = "";
        for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
          name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
        }
        return name;
      };
      const makeCell = (value, reference, type) => {
        if (type === "Number" && Number.isFinite(Number(value))) {
          return `<c r="${reference}"><v>${Number(value)}</v></c>`;
        }
        return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
      };
      const headerCells = columns.map((column, index) => makeCell(column.label, `${columnName(index)}1`, "String")).join("");
      const dataRows = allCustomers.map((customer, rowIndex) => {
        const cells = columns.map((column, columnIndex) => {
          const raw = column.format ? column.format(customer[column.key]) : customer[column.key];
          const isNumber = column.type === "Number" && raw !== null && raw !== undefined && raw !== "" && Number.isFinite(Number(raw));
          return makeCell(isNumber ? Number(raw) : raw, `${columnName(columnIndex)}${rowIndex + 2}`, isNumber ? "Number" : "String");
        }).join("");
        return `<row r="${rowIndex + 2}">${cells}</row>`;
      }).join("");
      const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${headerCells}</row>${dataRows}</sheetData></worksheet>`;
      const zipEntries = [
        ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
        ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
        ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Customers" sheetId="1" r:id="rId1"/></sheets></workbook>`],
        ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
        ["xl/worksheets/sheet1.xml", sheetXml],
      ];
      const encoder = new TextEncoder();
      const crcTable = Array.from({ length: 256 }, (_, index) => {
        let value = index;
        for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        return value >>> 0;
      });
      const crc32 = (bytes) => {
        let crc = 0xffffffff;
        for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
        return (crc ^ 0xffffffff) >>> 0;
      };
      const write16 = (view, offset, value) => view.setUint16(offset, value, true);
      const write32 = (view, offset, value) => view.setUint32(offset, value, true);
      const localParts = [];
      const centralParts = [];
      let localOffset = 0;
      for (const [fileName, content] of zipEntries) {
        const nameBytes = encoder.encode(fileName);
        const dataBytes = encoder.encode(content);
        const checksum = crc32(dataBytes);
        const localHeader = new Uint8Array(30 + nameBytes.length);
        const localView = new DataView(localHeader.buffer);
        write32(localView, 0, 0x04034b50); write16(localView, 4, 20); write16(localView, 6, 0x0800);
        write16(localView, 8, 0); write32(localView, 14, checksum); write32(localView, 18, dataBytes.length); write32(localView, 22, dataBytes.length);
        write16(localView, 26, nameBytes.length); write16(localView, 28, 0); localHeader.set(nameBytes, 30);
        localParts.push(localHeader, dataBytes);
        const centralHeader = new Uint8Array(46 + nameBytes.length);
        const centralView = new DataView(centralHeader.buffer);
        write32(centralView, 0, 0x02014b50); write16(centralView, 4, 20); write16(centralView, 6, 20);
        write16(centralView, 8, 0x0800); write16(centralView, 10, 0); write32(centralView, 16, checksum);
        write32(centralView, 20, dataBytes.length); write32(centralView, 24, dataBytes.length);
        write16(centralView, 28, nameBytes.length); write16(centralView, 30, 0); write16(centralView, 32, 0);
        write16(centralView, 34, 0); write16(centralView, 36, 0); write32(centralView, 38, 0); write32(centralView, 42, localOffset);
        centralHeader.set(nameBytes, 46);
        centralParts.push(centralHeader);
        localOffset += localHeader.length + dataBytes.length;
      }
      const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
      const endRecord = new Uint8Array(22);
      const endView = new DataView(endRecord.buffer);
      write32(endView, 0, 0x06054b50); write16(endView, 8, zipEntries.length); write16(endView, 10, zipEntries.length);
      write32(endView, 12, centralSize); write32(endView, 16, localOffset); write16(endView, 20, 0);
      const blob = new Blob([...localParts, ...centralParts, endRecord], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Sadda-Adda-Customers-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${allCustomers.length} customer records`);
      setShowExport(false);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Could not export customer data");
    } finally {
      setExporting(false);
    }
  };

  const toggleCustomer = (customerId) => {
    setSelectedIds((current) => current.includes(customerId)
      ? current.filter((id) => id !== customerId)
      : [...current, customerId]);
  };

  const toggleVisibleCustomers = () => {
    const visibleIds = rows.map((customer) => customer.id);
    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
    setSelectedIds((current) => allVisibleSelected
      ? current.filter((id) => !visibleIds.includes(id))
      : [...new Set([...current, ...visibleIds])]);
  };

  const startWhatsAppQueue = () => {
    const selected = rows.filter((customer) => selectedIds.includes(customer.id));
    const valid = selected.filter((customer) => isValidIndianMobile(String(customer.mobile || "").replace(/\D/g, "")));
    const skipped = selected.length - valid.length;
    if (!selected.length) {
      toast.error("Select at least one customer first");
      return;
    }
    if (!valid.length) {
      toast.error("Selected customers do not have valid mobile numbers");
      return;
    }
    setSendQueue(valid);
    setQueueIndex(0);
    setPreparedMessage("");
    setPreparedCustomerId(null);
    if (skipped) toast.warning(`${skipped} customer(s) skipped due to missing or invalid mobile numbers`);
  };

  const prepareCurrentStatement = async () => {
    const customer = sendQueue[queueIndex];
    if (!customer || preparingStatement) return;
    try {
      setPreparingStatement(true);
      const response = await api.get(`/credit/customers/${customer.id}`);
      const detail = response.data || {};
      const account = detail.customer || customer;
      const ledger = [...(detail.ledger || [])]
        .filter((entry) => !(entry.type === "advance_created" && entry.payment_id))
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || Number(a.sequence || 0) - Number(b.sequence || 0));
      const history = ledger.map((entry) => {
        const amount = Number(entry.amount_paise || 0) / 100;
        const label = ({ credit_add: "Credit added", payment_received: "Payment received", advance_created: "Advance created", advance_applied: "Advance used", adjustment: "Adjustment", reversal: "Reversal" })[entry.type] || entry.type;
        const date = entry.created_at ? new Date(entry.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "Date unavailable";
        return `${date} | ${label} | ${inr(amount)}${entry.method ? ` | ${entry.method}` : ""}${entry.notes ? ` | ${entry.notes}` : ""}`;
      });
      const message = [
        `Hello ${account.name || ""},`,
        "Here is your account statement from Sadda Adda Snooker.",
        "",
        `Outstanding due: ${inr(account.outstanding)}`,
        `Available advance: ${inr(account.advance)}`,
        `Total credit added: ${inr(account.lifetime_credit)}`,
        `Total payments received: ${inr(account.lifetime_payments)}`,
        "",
        "Transaction history:",
        ...(history.length ? history : ["No transactions recorded."]),
        "",
        "Please contact us if you have any questions."
      ].join("\n");
      setPreparedMessage(message);
      setPreparedCustomerId(customer.id);
    } catch (error) {
      toast.error(error.response?.data?.detail || `Could not prepare ${customer.name}'s statement`);
    } finally {
      setPreparingStatement(false);
    }
  };

  const openCurrentWhatsApp = () => {
    const customer = sendQueue[queueIndex];
    if (!customer || !preparedMessage || preparedCustomerId !== customer.id) return;
    const mobile = String(customer.mobile || "").replace(/\D/g, "");
    window.open(`https://wa.me/91${mobile}?text=${encodeURIComponent(preparedMessage)}`, "_blank", "noopener,noreferrer");
    setQueueIndex((current) => current + 1);
    setPreparedMessage("");
    setPreparedCustomerId(null);
  };

  const updateForm = (field, value) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const closeCreate = () => {
    if (saving) return;
    setShowCreate(false);
    setForm(EMPTY_FORM);
    setMobileTouched(false);
  };

  const create = async (event) => {
    event.preventDefault();
    if (!canCreateCustomer) return;

    const name = form.name.trim();
    const mobile = form.mobile.trim();
    const amount = Number(form.initial_amount || 0);

    setMobileTouched(true);

    if (!name) {
      toast.error("Customer name is required");
      return;
    }

    if (!isValidIndianMobile(mobile)) {
      toast.error("Enter a valid 10-digit Indian mobile number");
      return;
    }

    if (!Number.isFinite(amount) || amount < 0) {
      toast.error("Enter a valid opening amount");
      return;
    }

    try {
      setSaving(true);

      await api.post("/credit/customers", {
        name,
        mobile,
        initial_type: form.initial_type,
        initial_amount: amount,
        initial_method: amount > 0 && form.initial_type === "advance" ? form.initial_method : "cash",
      });

      toast.success(
        amount > 0
          ? `Account created with ${inr(amount)} ${form.initial_type === "advance" ? "advance" : "outstanding"}`
          : "Customer account created"
      );

      setForm(EMPTY_FORM);
      setMobileTouched(false);
      setShowCreate(false);
      setSearch("");
      invalidateCreditData("customers", "overview", "transactions", "receipts");
      await load("", true);
    } catch (error) {
      toast.error(
        error.response?.data?.detail || "Could not create customer"
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="credit-customers">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">Customer Accounts</h2>
          <p className="mt-1 text-sm text-gray-500">
            Search and manage each customer's continuous account.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setShowExport(true)} className="inline-flex h-10 items-center gap-2 rounded-xl bg-green-700 px-4 text-sm font-semibold hover:bg-green-600">
            <FileSpreadsheet className="h-4 w-4" /> Export to Excel
          </button>
          {canCreateCustomer && <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-green-700 px-4 text-sm font-semibold hover:bg-green-600"
          >
            <Plus className="h-4 w-4" />
            Add Customer
          </button>}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#292929] bg-[#111] p-3">
        <div className="flex items-center gap-2 text-sm text-gray-400">
          <CheckSquare className="h-4 w-4" />
          <span>{selectedIds.length} selected</span>
          <button type="button" onClick={toggleVisibleCustomers} disabled={!rows.length || loading} className="ml-2 text-xs text-green-400 hover:text-green-300 disabled:opacity-40">
            {rows.length && rows.every((customer) => selectedIds.includes(customer.id)) ? "Deselect visible" : "Select visible"}
          </button>
        </div>
        <button type="button" onClick={startWhatsAppQueue} disabled={!selectedIds.length} className="inline-flex h-9 items-center gap-2 rounded-lg bg-green-700 px-3 text-sm font-semibold text-white hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-40">
          <MessageCircle className="h-4 w-4" /> WhatsApp selected
        </button>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
        <input
          value={search}
          onChange={(event) => { setSearch(event.target.value); setSelectedIds([]); }}
          placeholder="Search by customer name, mobile or customer ID..."
          className="h-12 w-full rounded-xl border border-[#292929] bg-[#141414] pl-10 pr-4 text-white outline-none focus:border-green-700"
        />
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#262626] bg-[#141414]">
        <div className="hidden grid-cols-[28px_1.5fr_1fr_1fr_1fr_40px] gap-3 border-b border-[#262626] px-5 py-3 text-[10px] font-bold uppercase tracking-wider text-gray-500 md:grid">
          <span />
          <span>Customer</span>
          <span>Mobile</span>
          <span>Outstanding</span>
          <span>Advance</span>
          <span />
        </div>

        {loading ? (
          <div className="divide-y divide-[#222] animate-pulse" role="status" aria-label="Loading customers">
            {[1, 2, 3, 4].map((item) => (
              <div key={item} className="grid grid-cols-2 items-center gap-3 px-4 py-4 sm:px-5 md:grid-cols-[1.5fr_1fr_1fr_1fr_40px]">
                <div className="col-span-2 flex items-center gap-3 md:col-span-1"><div className="h-9 w-9 rounded-full bg-[#252525]" /><div className="flex-1 space-y-2"><div className="h-3 w-32 rounded bg-[#252525]" /><div className="h-2 w-20 rounded bg-[#202020]" /></div></div>
                <div className="h-3 w-24 rounded bg-[#202020]" /><div className="h-3 w-20 rounded bg-[#202020]" /><div className="h-3 w-20 rounded bg-[#202020]" />
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div className="p-10 text-center" role="alert">
            <div className="font-semibold text-red-300">Unable to load customers</div>
            <p className="mt-2 text-sm text-gray-500">{loadError}</p>
            <button type="button" onClick={() => load(search)} className="mt-4 rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-600">Retry</button>
          </div>
        ) : rows.length ? (
          <div className="divide-y divide-[#222]">
            {rows.map((customer) => (
              <div key={customer.id} className="grid grid-cols-[28px_minmax(0,1fr)] items-center gap-3 px-4 py-4 sm:px-5 hover:bg-[#1a1a1a]">
                <input
                  type="checkbox"
                  aria-label={`Select ${customer.name}`}
                  checked={selectedIds.includes(customer.id)}
                  onChange={() => toggleCustomer(customer.id)}
                  className="h-4 w-4 accent-green-600"
                />
                <Link
                  to={`/credit/customers/${customer.id}`}
                  className="grid min-w-0 grid-cols-2 items-center gap-x-3 gap-y-2 md:grid-cols-[1.5fr_1fr_1fr_1fr_40px]"
                >
                <div className="col-span-2 flex min-w-0 items-center gap-3 md:col-span-1">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-green-500/10 text-green-400">
                    <Users className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-white">
                      {customer.name}
                    </div>
                    <div className="font-mono text-[10px] text-gray-600">
                      {customer.customer_code}
                    </div>
                  </div>
                </div>

                <div className="col-span-2 min-w-0 text-sm text-gray-400 md:col-span-1">
                  {customer.mobile || "—"}
                </div>

                <div>
                  <div className="text-[10px] uppercase text-gray-600 md:hidden">
                    Outstanding
                  </div>
                  <div
                    className={`font-mono text-sm font-semibold ${
                      customer.outstanding > 0
                        ? "text-amber-300"
                        : "text-gray-300"
                    }`}
                  >
                    {inr(customer.outstanding)}
                  </div>
                </div>

                <div>
                  <div className="text-[10px] uppercase text-gray-600 md:hidden">
                    Advance
                  </div>
                  <div className="font-mono text-sm text-blue-300">
                    {inr(customer.advance)}
                  </div>
                </div>

                <ChevronRight className="hidden h-4 w-4 text-gray-600 md:block" />
                </Link>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-10 text-center">
            <Users className="mx-auto h-8 w-8 text-gray-700" />
            <div className="mt-3 font-semibold">No customers found</div>
            <p className="mt-1 text-sm text-gray-500">
              Add a customer or change your search.
            </p>
          </div>
        )}
      </div>

      {showExport && (
        <div className="fixed inset-0 z-[86] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" onClick={() => !exporting && setShowExport(false)}>
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-[#303030] bg-[#151515] p-5" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div><h3 className="text-lg font-bold">Export customers to Excel</h3><p className="mt-1 text-xs text-gray-500">Choose the columns to include. Export includes all matching customer records, not just the visible page.</p></div>
              <button type="button" onClick={() => setShowExport(false)} disabled={exporting} aria-label="Close" className="rounded-lg p-2 text-gray-400 hover:bg-white/5"><X className="h-4 w-4" /></button>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-gray-500">{exportColumns.length} of {EXPORT_COLUMNS.length} columns selected</span>
              <div className="flex gap-3"><button type="button" onClick={() => setExportColumns(EXPORT_COLUMNS.map((column) => column.key))} className="text-green-400">Select all</button><button type="button" onClick={() => setExportColumns([])} className="text-gray-400">Clear</button></div>
            </div>
            <div className="max-h-72 space-y-2 overflow-y-auto rounded-xl border border-[#292929] bg-[#0d0d0d] p-3">
              {EXPORT_COLUMNS.map((column) => <label key={column.key} className="flex cursor-pointer items-center gap-3 py-1 text-sm text-gray-200"><input type="checkbox" checked={exportColumns.includes(column.key)} onChange={() => toggleExportColumn(column.key)} className="h-4 w-4 accent-green-600" />{column.label}</label>)}
            </div>
            <div className="flex gap-2"><button type="button" disabled={exporting} onClick={() => setShowExport(false)} className="h-11 flex-1 rounded-lg border border-[#333] text-gray-300">Cancel</button><button type="button" disabled={!exportColumns.length || exporting} onClick={exportCustomers} className="h-11 flex-1 rounded-lg bg-green-700 font-semibold text-white disabled:opacity-50"><FileSpreadsheet className="mr-2 inline h-4 w-4" />{exporting ? "Preparing export…" : "Download Excel"}</button></div>
          </div>
        </div>
      )}

      {sendQueue.length > 0 && (
        <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" onClick={() => setSendQueue([])}>
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-[#303030] bg-[#151515] p-5" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold">Send customer statements</h3>
                <p className="mt-1 text-xs text-gray-500">Open each WhatsApp chat, review the prefilled statement, and press Send in WhatsApp.</p>
              </div>
              <button type="button" onClick={() => setSendQueue([])} aria-label="Close" className="rounded-lg p-2 text-gray-400 hover:bg-white/5"><X className="h-4 w-4" /></button>
            </div>
            {queueIndex < sendQueue.length ? (
              <>
                <div className="rounded-xl border border-[#292929] bg-[#0d0d0d] p-4">
                  <div className="text-xs text-gray-500">Customer {queueIndex + 1} of {sendQueue.length}</div>
                  <div className="mt-1 font-semibold text-white">{sendQueue[queueIndex].name}</div>
                  <div className="mt-1 text-sm text-gray-400">+91 {sendQueue[queueIndex].mobile}</div>
                </div>
                {!preparedMessage || preparedCustomerId !== sendQueue[queueIndex].id ? (
                  <button type="button" onClick={prepareCurrentStatement} disabled={preparingStatement} className="h-11 w-full rounded-lg bg-green-700 font-semibold text-white hover:bg-green-600 disabled:opacity-50">
                    {preparingStatement ? "Preparing statement…" : "Prepare full statement"}
                  </button>
                ) : (
                  <button type="button" onClick={openCurrentWhatsApp} className="h-11 w-full rounded-lg bg-green-700 font-semibold text-white hover:bg-green-600">
                    <MessageCircle className="mr-2 inline h-4 w-4" /> Open WhatsApp chat
                  </button>
                )}
                <p className="text-xs text-gray-500">After sending (or skipping) this customer in WhatsApp, return here and continue to the next customer.</p>
                <button type="button" onClick={() => { setQueueIndex((current) => current + 1); setPreparedMessage(""); setPreparedCustomerId(null); }} className="w-full text-xs text-gray-500 hover:text-gray-300">Skip this customer</button>
              </>
            ) : (
              <div className="space-y-3 text-center">
                <div className="font-semibold text-green-300">Customer queue completed.</div>
                <p className="text-sm text-gray-400">WhatsApp does not report whether you actually pressed Send. Please verify the chats yourself.</p>
                <button type="button" onClick={() => { setSendQueue([]); setSelectedIds([]); }} className="h-11 w-full rounded-lg bg-green-700 font-semibold text-white">Done</button>
              </div>
            )}
          </div>
        </div>
      )}

      {showCreate && canCreateCustomer && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm"
          onClick={closeCreate}
        >
          <form
            onSubmit={create}
            onClick={(event) => event.stopPropagation()}
            className="my-auto w-full max-w-md space-y-4 rounded-2xl border border-[#303030] bg-[#151515] p-5"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-white">Add Customer</h3>
                <p className="mt-1 text-xs text-gray-500">
                  Create a customer account.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={closeCreate}
                className="rounded-lg p-2 text-gray-400 hover:bg-white/5 hover:text-white disabled:opacity-40"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <label className="block text-sm text-gray-300">
                Customer name <span className="text-red-400">*</span>
                <input
                  autoFocus
                  required
                  maxLength={120}
                  value={form.name}
                  onChange={(event) => updateForm("name", event.target.value)}
                  className="mt-1.5 h-11 w-full rounded-lg border border-[#303030] bg-[#0d0d0d] px-3 text-white outline-none focus:border-green-700"
                  placeholder="Full name"
                />
              </label>

              <div>
                <label className="block text-sm text-gray-300" htmlFor="customer-mobile">
                  Mobile number <span className="text-red-400">*</span>
                </label>
                <div
                  className={`mt-1.5 flex h-11 overflow-hidden rounded-lg border bg-[#0d0d0d] focus-within:border-green-700 ${
                    mobileTouched && !mobileValid
                      ? "border-red-500/70"
                      : "border-[#303030]"
                  }`}
                >
                  <span className="flex items-center border-r border-[#303030] px-3 text-sm text-gray-400">
                    +91
                  </span>
                  <input
                    id="customer-mobile"
                    required
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    maxLength={10}
                    minLength={10}
                    pattern="[6-9][0-9]{9}"
                    value={form.mobile}
                    onBlur={() => setMobileTouched(true)}
                    onChange={(event) =>
                      updateForm(
                        "mobile",
                        event.target.value.replace(/\D/g, "").slice(0, 10)
                      )
                    }
                    className="min-w-0 flex-1 bg-transparent px-3 text-white outline-none"
                    placeholder="10-digit mobile number"
                    aria-invalid={mobileTouched && !mobileValid}
                  />
                </div>
                {mobileTouched && !mobileValid && (
                  <p className="mt-1 text-xs text-red-400">
                    Enter a valid 10-digit mobile number.
                  </p>
                )}
              </div>
            </div>

            <div className="border-t border-[#292929] pt-3">
              <div className="mb-2">
                <div className="text-sm font-semibold text-white">
                  Add starting balance
                  <span className="ml-2 text-xs font-normal text-gray-500">
                    Optional
                  </span>
                </div>
              </div>

              <label className="block text-sm text-gray-300">
                Opening balance type
                <select
                  value={form.initial_type}
                  onChange={(event) => updateForm("initial_type", event.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-[#303030] bg-[#0d0d0d] px-3 text-white outline-none focus:border-green-700"
                >
                  <option value="advance">Advance (received)</option>
                  <option value="outstanding">Outstanding (due)</option>
                </select>
              </label>

              <div className="mt-1.5 text-xs text-gray-500">
                {form.initial_type === "advance"
                  ? "This amount will be recorded as money received and available for future bills."
                  : "This amount will be recorded as unpaid opening dues in the customer's account."}
              </div>

              <div className="mt-1 flex h-11 items-center rounded-lg border border-[#303030] bg-[#0d0d0d] focus-within:border-green-700">
                <IndianRupee className="ml-3 h-4 w-4 text-gray-500" />
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.initial_amount}
                  onChange={(event) =>
                    updateForm("initial_amount", event.target.value)
                  }
                  className="h-full min-w-0 flex-1 bg-transparent px-2 text-white outline-none"
                  placeholder="0.00"
                />
              </div>

              {openingAmount > 0 && amountValid && form.initial_type === "advance" && (
                <div className="mt-3">
                  <label className="block text-sm text-gray-300">
                    Payment method
                    <select
                      value={form.initial_method}
                      onChange={(event) =>
                        updateForm("initial_method", event.target.value)
                      }
                      className="mt-1.5 h-11 w-full rounded-lg border border-[#303030] bg-[#0d0d0d] px-3 text-white outline-none focus:border-green-700"
                    >
                      <option value="cash">Cash</option>
                      <option value="upi">UPI</option>
                      <option value="card">Card</option>
                      <option value="bank">Bank Transfer</option>
                    </select>
                  </label>
                </div>
              )}
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={closeCreate}
                className="h-11 flex-1 rounded-lg border border-[#333] text-gray-300 hover:bg-white/5 disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  saving ||
                  !form.name.trim() ||
                  !mobileValid ||
                  !amountValid
                }
                className="h-11 flex-1 rounded-lg bg-green-700 font-semibold text-white hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? "Creating…" : "Create Account"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
