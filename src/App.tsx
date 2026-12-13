import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { isStaleChunkError, reloadForNewVersion } from './lib/staleChunk';
import {
  ArrowDownToLine, ArrowLeft, Boxes, Check, CheckCircle2, ChevronDown,
  CircleHelp, Clock3, FileSpreadsheet, LayoutDashboard, LoaderCircle, LogOut,
  MapPin, Route, Search, ShieldCheck, Truck, Upload, X,
} from 'lucide-react';
import type { PalletLine, Product, WorkspaceData } from './types';
import { normalizeCode, productMap } from './lib/data';
import { collectProductFamilyPrefixes, lineMatchesExcludedProduct, parseExcludedProductPrefixes, productFamilyPrefix, retainAvailableProductPrefixes, selectWholePalletsForNonExcludedExport } from './lib/priorityExclusions.mjs';
import { getPrioritySales90, MAX_METERS_PER_CONTAINER, PALLETS_PER_CONTAINER, recommendPalletShipping, selectPriorityPallets } from './lib/prioritySelection.mjs';
import { parseInventoryFile } from './lib/inventoryImport';
import { mergeImportedInventory } from './lib/importMerge';
import { publishSharedInventory } from './lib/sharedInventory';
import { cleanPalletApprovals, filterPallets } from './lib/palletFilters.mjs';
import './logo-animation.css';
import './priority-selection.css';
import companyLogoStatic from './assets/stockflow-logo-static.jpg';
import companyLogoWingLeft from './assets/stockflow-logo-wing-left.png';
import companyLogoWingRight from './assets/stockflow-logo-wing-right.png';

const STORAGE_KEY = 'stockflow.workspace.v1';
const goToLogin = () => {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  window.location.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
};
const emptyData: WorkspaceData = { source: 'جار تحميل بيانات المصنف…', products: [], packingLines: [], pallets: [] };
type Page = 'dashboard' | 'planner';
const initialPage = (): Page => {
const requested = new URLSearchParams(window.location.search).get('page');
  return requested === 'planner' ? 'planner' : 'dashboard';
};
const fmt = (value: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value || 0);
function aggregatePalletLines(lines: PalletLine[], index: Map<string, Product>) {
  const grouped = new Map<string, PalletLine & { product?: Product }>();
  lines.forEach((line, position) => {
    const product = index.get(normalizeCode(line.productKey)) || index.get(normalizeCode(line.productCode));
    const key = product ? normalizeCode(product.key) : normalizeCode(line.productKey || line.productCode) || `unmatched-${position}`;
    const existing = grouped.get(key);
    if (existing) existing.quantity += line.quantity;
    else grouped.set(key, { ...line, product });
  });
  return [...grouped.values()];
}

function readLocalRecord<T extends string>(key: string): Record<string, T> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, T> : {};
  } catch { return {}; }
}

function App() {
  const isDesktopApp = Boolean((window as Window & { stockflowDesktop?: unknown }).stockflowDesktop);
  const [data, setData] = useState<WorkspaceData>(emptyData);
  const [inventoryReady, setInventoryReady] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [desktopAuthMode, setDesktopAuthMode] = useState<'checking' | 'setup' | 'login'>('checking');
  const [desktopPassword, setDesktopPassword] = useState('');
  const [desktopPasswordConfirm, setDesktopPasswordConfirm] = useState('');
  const [desktopAuthError, setDesktopAuthError] = useState('');
  const [page, setPage] = useState<Page>(initialPage);
  const [requestedContainers, setRequestedContainers] = useState(7);
  const [excludedProductInput, setExcludedProductInput] = useState(() => {
    try { return localStorage.getItem('stockflow.priority-excluded-products.v1') || ''; } catch { return ''; }
  });
  const [excludedPrefixSearch, setExcludedPrefixSearch] = useState('');
  const [showSelectedOnly, setShowSelectedOnly] = useState(false);
  const [shippingFilter, setShippingFilter] = useState<'all' | 'fast' | 'slow' | 'extended'>('all');
  const [palletDestinations, setPalletDestinations] = useState<Record<string, 'jeddah' | 'riyadh' | 'none'>>(() => readLocalRecord('stockflow.pallet-destinations.v1'));
  const [palletShippingTypes, setPalletShippingTypes] = useState<Record<string, 'fast' | 'slow' | 'extended' | 'none'>>(() => readLocalRecord('stockflow.pallet-shipping-types.v1'));
  const [palletApprovalFingerprints, setPalletApprovalFingerprints] = useState<Record<string, string>>(() => readLocalRecord('stockflow.pallet-approval-fingerprints.v1'));
  const [packingQuery, setPackingQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Product | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const fileInput = useRef<HTMLInputElement>(null);
  const planInput = useRef<HTMLInputElement>(null);
  const index = useMemo(() => productMap(data.products), [data.products]);

  useEffect(() => {
    let cancelled = false;
    if (window.stockflowDesktop) {
      const bridge = window.stockflowDesktop;
      Promise.all([bridge.getPasswordConfigured(), bridge.loadInventory()]).then(([configured, seed]) => {
        if (cancelled) return;
        setData(seed);
        setDesktopAuthMode(configured ? 'login' : 'setup');
      }).catch((error) => {
        if (cancelled) return;
        setDesktopAuthMode('setup');
        setNotice(error instanceof Error ? error.message : 'تعذّر تحميل البيانات المحلية.');
      });
      return () => { cancelled = true; };
    }
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage may be disabled */ }
    try { indexedDB.deleteDatabase('stockflow-local'); } catch { /* old client cache is optional */ }
    fetch('/stock.json', { cache: 'no-store', credentials: 'same-origin' }).then((response) => {
      if (response.status === 401) { goToLogin(); throw new Error('unauthorized'); }
      if (!response.ok) throw new Error('تعذّر جلب ملف المصنف');
      setAuthorized(true);
      return response.json() as Promise<WorkspaceData>;
    }).then((seed) => {
      if (cancelled) return;
      setData(seed);
      setInventoryReady(true);
    }).catch((error) => { if (!cancelled && error?.message !== 'unauthorized') setNotice('تعذّر تحميل ملف البيانات الأولي. أعد تحميل الصفحة للمحاولة مجددًا.'); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (window.stockflowDesktop) return;
    const check = () => {
      fetch('/auth/status', { cache: 'no-store', credentials: 'same-origin' })
        .then((r) => { if (r.status === 401) goToLogin(); })
        .catch(() => { /* offline: keep the current view */ });
    };
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    const timer = window.setInterval(check, 5 * 60 * 1000);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('pageshow', onPageShow); window.clearInterval(timer); };
  }, []);

  async function submitDesktopPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!window.stockflowDesktop) return;
    setBusy(true);
    setDesktopAuthError('');
    try {
      if (desktopAuthMode === 'setup') {
        if (desktopPassword !== desktopPasswordConfirm) throw new Error('كلمتا المرور غير متطابقتين.');
        await window.stockflowDesktop.setupPassword(desktopPassword);
      } else if (!await window.stockflowDesktop.verifyPassword(desktopPassword)) {
        throw new Error('كلمة المرور غير صحيحة.');
      }
      setDesktopPassword('');
      setDesktopPasswordConfirm('');
      setAuthorized(true);
    } catch (error) {
      setDesktopAuthError(error instanceof Error ? error.message : 'تعذّر التحقق من كلمة المرور.');
    } finally { setBusy(false); }
  }

  useEffect(() => {
    if (isDesktopApp) {
      try {
        localStorage.setItem('stockflow.pallet-destinations.v1', JSON.stringify(palletDestinations));
        localStorage.setItem('stockflow.pallet-shipping-types.v1', JSON.stringify(palletShippingTypes));
      } catch { /* browser storage may be unavailable */ }
      return;
    }
    if (!inventoryReady) return;
    const cleaned = cleanPalletApprovals(data.pallets || [], {
      destinations: palletDestinations,
      shippingTypes: palletShippingTypes,
      fingerprints: palletApprovalFingerprints,
    });
    if (JSON.stringify(cleaned.destinations) !== JSON.stringify(palletDestinations)) setPalletDestinations(cleaned.destinations);
    if (JSON.stringify(cleaned.shippingTypes) !== JSON.stringify(palletShippingTypes)) setPalletShippingTypes(cleaned.shippingTypes);
    if (JSON.stringify(cleaned.fingerprints) !== JSON.stringify(palletApprovalFingerprints)) setPalletApprovalFingerprints(cleaned.fingerprints);
    try {
      localStorage.setItem('stockflow.pallet-destinations.v1', JSON.stringify(cleaned.destinations));
      localStorage.setItem('stockflow.pallet-shipping-types.v1', JSON.stringify(cleaned.shippingTypes));
      localStorage.setItem('stockflow.pallet-approval-fingerprints.v1', JSON.stringify(cleaned.fingerprints));
    } catch { /* browser storage may be unavailable */ }
  }, [isDesktopApp, inventoryReady, data.pallets, palletDestinations, palletShippingTypes, palletApprovalFingerprints]);
  useEffect(() => { localStorage.setItem('stockflow.priority-excluded-products.v1', excludedProductInput); }, [excludedProductInput]);
  useEffect(() => { setPageNumber(1); }, [page, packingQuery, requestedContainers, showSelectedOnly, shippingFilter]);
  useEffect(() => { if (!notice) return; const id = window.setTimeout(() => setNotice(''), 4200); return () => window.clearTimeout(id); }, [notice]);

  const totals = useMemo(() => data.products.reduce((sum, p) => ({
    jeddah: sum.jeddah + p.jeddahStock, riyadh: sum.riyadh + p.riyadhStock,
    transit: sum.transit + p.jeddahTransit + p.riyadhTransit, sales: sum.sales + p.jeddahSales + p.riyadhSales,
    available: sum.available + (p.readyQty || 0),
  }), { jeddah: 0, riyadh: 0, transit: 0, sales: 0, available: 0 }), [data.products]);
  type City = 'jeddah' | 'riyadh';
  const palletPlan = useMemo(() => {
    // قاعدة المناصفة: إجمالي (مخزون + بالطريق + بالتات) لكل صنف يجب أن يكون 50/50 بين جدة والرياض.
    const pallets = data.pallets ?? [];
    const lookup = (line: { productKey: string; productCode: string }) => index.get(normalizeCode(line.productKey)) || index.get(normalizeCode(line.productCode));
    const balance = new Map<string, { jeddah: number; riyadh: number; target: number }>();
    for (const pallet of pallets) for (const line of pallet.lines) {
      const product = lookup(line); if (!product) continue;
      const key = normalizeCode(product.key);
      let b = balance.get(key);
      if (!b) { b = { jeddah: product.jeddahStock + product.jeddahTransit, riyadh: product.riyadhStock + product.riyadhTransit, target: product.jeddahStock + product.jeddahTransit + product.riyadhStock + product.riyadhTransit }; balance.set(key, b); }
      b.target += line.quantity;
    }
    for (const b of balance.values()) b.target /= 2;
    // البالتات المعتمدة يدويًا تُحتسب أولًا في رصيد مدينتها.
    for (const pallet of pallets) {
      const city = palletDestinations[pallet.id]; if (!city || city === 'none') continue;
      for (const line of pallet.lines) { const product = lookup(line); if (product) balance.get(normalizeCode(product.key))![city] += line.quantity; }
    }
    const results = new Map<string, { jeddahNeed: number; riyadhNeed: number; suggestion: City | null }>();
    const evaluate = (pallet: (typeof pallets)[number]) => {
      let jeddahNeed = 0; let riyadhNeed = 0; let jeddahScore = 0; let riyadhScore = 0;
      const own = palletDestinations[pallet.id];
      for (const line of pallet.lines) {
        const product = lookup(line); if (!product) continue;
        const b = balance.get(normalizeCode(product.key))!;
        const jd = b.jeddah - (own === 'jeddah' ? line.quantity : 0);
        const ru = b.riyadh - (own === 'riyadh' ? line.quantity : 0);
        jeddahNeed += Math.min(line.quantity, Math.max(0, b.target - jd));
        riyadhNeed += Math.min(line.quantity, Math.max(0, b.target - ru));
        // قارن أثر توجيه الباليت كاملة على انحراف المنتج عن هدف 50/50.
        // هذا يكسر التعادل عند صفر المخزون/الطريق بدل ترك التوصية فارغة.
        jeddahScore += Math.abs(jd + line.quantity - b.target) + Math.abs(ru - b.target);
        riyadhScore += Math.abs(jd - b.target) + Math.abs(ru + line.quantity - b.target);
      }
      const total = (city: City) => [...balance.values()].reduce((sum, b) => sum + b[city], 0);
      const suggestion: City | null = jeddahScore < riyadhScore ? 'jeddah' : riyadhScore < jeddahScore ? 'riyadh' : total('jeddah') <= total('riyadh') ? 'jeddah' : 'riyadh';
      return { jeddahNeed, riyadhNeed, suggestion };
    };
    for (const pallet of pallets.filter((p) => palletDestinations[p.id])) results.set(pallet.id, evaluate(pallet));
    // البالتات غير المعتمدة: الأكبر عجزًا أولًا، وكل توصية تُضاف لرصيد المدينة قبل الباليت التالية.
    const open = pallets.filter((p) => !palletDestinations[p.id])
      .map((p) => { const r = evaluate(p); return { p, gap: Math.abs(r.jeddahNeed - r.riyadhNeed) }; })
      .sort((x, y) => y.gap - x.gap).map((x) => x.p);
    for (const pallet of open) {
      const r = evaluate(pallet); results.set(pallet.id, r);
      if (r.suggestion) { const dest: City = r.suggestion; for (const line of pallet.lines) { const product = lookup(line); if (product) balance.get(normalizeCode(product.key))![dest] += line.quantity; } }
    }
    return pallets.map((pallet) => {
      let totalQty = 0; let fastQty = 0; let slowQty = 0; let extendedQty = 0; let fastNeedQty = 0; let slowNeedQty = 0; let extendedNeedQty = 0; let unclassifiedQty = 0;
      for (const line of pallet.lines) {
        totalQty += line.quantity;
        const product = lookup(line);
        const totalSales90 = getPrioritySales90(product);
        if (!product || totalSales90 <= 0) { unclassifiedQty += line.quantity; continue; }
        const totalAvailable = product.jeddahStock + product.riyadhStock + product.jeddahTransit + product.riyadhTransit;
        const coverageDays = totalAvailable / (totalSales90 / 90);
        if (coverageDays <= 60) {
          fastQty += line.quantity;
          fastNeedQty += Math.min(line.quantity, Math.max(0, totalSales90 - totalAvailable));
        } else if (coverageDays <= 90) {
          slowQty += line.quantity;
          slowNeedQty += Math.min(line.quantity, Math.max(0, totalSales90 * 1.25 - totalAvailable));
        } else {
          extendedQty += line.quantity;
          extendedNeedQty += Math.min(line.quantity, Math.max(0, totalSales90 * 2 - totalAvailable));
        }
      }
      const { jeddahNeed, riyadhNeed, suggestion } = results.get(pallet.id) ?? { jeddahNeed: 0, riyadhNeed: 0, suggestion: null };
      const typeSuggestion = recommendPalletShipping({ fastQty, slowQty, extendedQty, fastNeedQty, slowNeedQty, extendedNeedQty });
      return { ...pallet, totalQty, jeddahNeed, riyadhNeed, suggestion, approved: palletDestinations[pallet.id], fastQty, slowQty, extendedQty, unclassifiedQty, typeSuggestion, shippingType: palletShippingTypes[pallet.id] };
    });
  }, [data.pallets, index, palletDestinations, palletShippingTypes]);
  const palletProductTotals = useMemo(() => {
    const totals = new Map<string, number>();
    for (const pallet of palletPlan) {
      for (const line of pallet.lines) {
        const product = index.get(normalizeCode(line.productKey)) || index.get(normalizeCode(line.productCode));
        const key = product ? normalizeCode(product.key) : normalizeCode(line.productKey || line.productCode);
        if (key) totals.set(key, (totals.get(key) || 0) + line.quantity);
      }
    }
    return totals;
  }, [palletPlan, index]);
  const containerSummary = useMemo(() => {
    const byCityAndType = {
      jeddah: { fast: 0, slow: 0, extended: 0, unclassified: 0 },
      riyadh: { fast: 0, slow: 0, extended: 0, unclassified: 0 },
    };
    const assigned = palletPlan.reduce((counts, pallet) => {
      const destination = pallet.approved || pallet.suggestion;
      const shippingType = pallet.shippingType || pallet.typeSuggestion;
      if (destination === 'jeddah') {
        counts.jeddah += 1;
        counts.jeddahMeters += pallet.totalQty;
        byCityAndType.jeddah[shippingType === 'fast' || shippingType === 'slow' || shippingType === 'extended' ? shippingType : 'unclassified'] += 1;
      }
      else if (destination === 'riyadh') {
        counts.riyadh += 1;
        counts.riyadhMeters += pallet.totalQty;
        byCityAndType.riyadh[shippingType === 'fast' || shippingType === 'slow' || shippingType === 'extended' ? shippingType : 'unclassified'] += 1;
      }
      else if (destination === 'none') counts.skipped += 1;
      else counts.pending += 1;
      return counts;
    }, { jeddah: 0, riyadh: 0, jeddahMeters: 0, riyadhMeters: 0, pending: 0, skipped: 0 });
    const estimate = (pallets: number, meters: number) => {
      const containerEquivalent = Math.max(pallets / PALLETS_PER_CONTAINER, meters / MAX_METERS_PER_CONTAINER);
      const containers = Math.ceil(containerEquivalent);
      return { pallets, meters, containerEquivalent, containers, remaining: pallets ? containers * PALLETS_PER_CONTAINER - pallets : 0 };
    };
    const jeddah = { ...estimate(assigned.jeddah, assigned.jeddahMeters), fastPallets: byCityAndType.jeddah.fast, slowPallets: byCityAndType.jeddah.slow, extendedPallets: byCityAndType.jeddah.extended, fastContainers: byCityAndType.jeddah.fast / PALLETS_PER_CONTAINER, slowContainers: byCityAndType.jeddah.slow / PALLETS_PER_CONTAINER, extendedContainers: byCityAndType.jeddah.extended / PALLETS_PER_CONTAINER, unclassifiedContainers: byCityAndType.jeddah.unclassified / PALLETS_PER_CONTAINER };
    const riyadh = { ...estimate(assigned.riyadh, assigned.riyadhMeters), fastPallets: byCityAndType.riyadh.fast, slowPallets: byCityAndType.riyadh.slow, extendedPallets: byCityAndType.riyadh.extended, fastContainers: byCityAndType.riyadh.fast / PALLETS_PER_CONTAINER, slowContainers: byCityAndType.riyadh.slow / PALLETS_PER_CONTAINER, extendedContainers: byCityAndType.riyadh.extended / PALLETS_PER_CONTAINER, unclassifiedContainers: byCityAndType.riyadh.unclassified / PALLETS_PER_CONTAINER };
    return { jeddah, riyadh, pending: assigned.pending, skipped: assigned.skipped, fastPallets: jeddah.fastPallets + riyadh.fastPallets, slowPallets: jeddah.slowPallets + riyadh.slowPallets, extendedPallets: jeddah.extendedPallets + riyadh.extendedPallets, fastContainers: jeddah.fastContainers + riyadh.fastContainers, slowContainers: jeddah.slowContainers + riyadh.slowContainers, extendedContainers: jeddah.extendedContainers + riyadh.extendedContainers, unclassifiedContainers: jeddah.unclassifiedContainers + riyadh.unclassifiedContainers, containers: jeddah.containers + riyadh.containers, pallets: jeddah.pallets + riyadh.pallets, remaining: jeddah.remaining + riyadh.remaining };
  }, [palletPlan]);
  const availableProductPrefixes = useMemo(
    () => collectProductFamilyPrefixes(data.products, data.pallets, data.packingLines),
    [data.products, data.pallets, data.packingLines],
  );
  const excludedProductPrefixes = useMemo(() => {
    if (!inventoryReady) return parseExcludedProductPrefixes(excludedProductInput);
    return new Set(retainAvailableProductPrefixes(excludedProductInput, availableProductPrefixes));
  }, [excludedProductInput, inventoryReady, availableProductPrefixes]);
  const hadExcludedProductPrefixes = useRef(false);
  useEffect(() => {
    if (isDesktopApp) return;
    const hasExcludedProductPrefixes = excludedProductPrefixes.size > 0;
    if (hasExcludedProductPrefixes !== hadExcludedProductPrefixes.current) {
      setShowSelectedOnly(hasExcludedProductPrefixes);
      setPageNumber(1);
      hadExcludedProductPrefixes.current = hasExcludedProductPrefixes;
    }
  }, [isDesktopApp, excludedProductPrefixes]);
  const visibleProductPrefixes = useMemo(() => {
    const query = excludedPrefixSearch.trim().toUpperCase().replace(/[\s\u200B]+/g, '');
    return query ? availableProductPrefixes.filter((prefix) => prefix.includes(query)) : availableProductPrefixes;
  }, [availableProductPrefixes, excludedPrefixSearch]);
  useEffect(() => {
    if (!inventoryReady) return;
    const retained = retainAvailableProductPrefixes(excludedProductInput, availableProductPrefixes).join(', ');
    if (retained !== excludedProductInput) setExcludedProductInput(retained);
  }, [inventoryReady, excludedProductInput, availableProductPrefixes]);
  const excludedPalletIds = useMemo(() => {
    const ids = new Set<string>();
    if (!excludedProductPrefixes.size) return ids;
    for (const pallet of palletPlan) {
      if (pallet.lines.some((line) => {
        const product = index.get(normalizeCode(line.productKey)) || index.get(normalizeCode(line.productCode));
        return lineMatchesExcludedProduct(line, product, excludedProductPrefixes);
      })) ids.add(pallet.id);
    }
    return ids;
  }, [palletPlan, index, excludedProductPrefixes]);
  const prioritySelection = useMemo(() => selectPriorityPallets({
    palletPlan,
    index,
    requestedContainers,
    excludedProductPrefixes,
    excludedPalletIds,
    normalizeCode,
    lineMatchesExcludedProduct,
  }), [palletPlan, index, requestedContainers, excludedProductPrefixes, excludedPalletIds]);
  const selectedFastPalletCount = palletPlan.filter(p => prioritySelection.selectedIds.has(p.id) && (p.shippingType || p.typeSuggestion) === 'fast').length;
  const selectedSlowPalletCount = palletPlan.filter(p => prioritySelection.selectedIds.has(p.id) && (p.shippingType || p.typeSuggestion) === 'slow').length;
  const selectedExtendedPalletCount = palletPlan.filter(p => prioritySelection.selectedIds.has(p.id) && (p.shippingType || p.typeSuggestion) === 'extended').length;
  const fastShortageAlerts = useMemo(() => data.products.map((product) => {
    const sales90 = getPrioritySales90(product);
    const available = product.jeddahStock + product.riyadhStock + product.jeddahTransit + product.riyadhTransit;
    const coverageDays = sales90 > 0 ? available / (sales90 / 90) : Infinity;
    const deficit = Math.max(0, sales90 - available);
    return { product, sales90, available, coverageDays, deficit };
  }).filter(({ sales90, coverageDays, deficit }) => sales90 > 0 && coverageDays <= 60 && deficit >= sales90 * 0.25)
    .sort((a, b) => b.deficit - a.deficit), [data.products]);
  const visiblePallets = filterPallets(palletPlan, {
    shippingFilter,
    showSelectedOnly,
    selectedIds: prioritySelection.selectedIds,
    query: packingQuery,
  });

  const excludedProductMatchSummary = useMemo(() => {
    const matchedProducts = new Set<string>();
    const matchedPrefixes = new Set<string>();
    const recordCodes = (identity: string, codes: string[]) => {
      for (const code of codes) {
        const prefix = productFamilyPrefix(code);
        if (!excludedProductPrefixes.has(prefix)) continue;
        matchedPrefixes.add(prefix);
        matchedProducts.add(`${identity}:${prefix}`);
      }
    };
    for (const product of data.products) recordCodes(product.key, [product.code, product.key, ...product.codes]);
    for (const pallet of palletPlan) for (const line of pallet.lines) {
      const product = index.get(normalizeCode(line.productKey)) || index.get(normalizeCode(line.productCode));
      recordCodes(product?.key || line.productKey || line.productCode, [line.productCode, line.productKey, ...(product ? [product.code, product.key, ...product.codes] : [])]);
    }
    return {
      productCount: matchedProducts.size,
      unmatchedPrefixes: [...excludedProductPrefixes].filter((prefix) => !matchedPrefixes.has(prefix)),
    };
  }, [data.products, palletPlan, index, excludedProductPrefixes]);
  const selectedMixedPalletCount = prioritySelection.selected.filter(({ hasExcludedProduct }) => hasExcludedProduct).length;
  const priorityReasonById = useMemo(() => new Map(prioritySelection.selected.map((item) => [item.pallet.id, item])), [prioritySelection.selected]);
  const jeddahShare = totals.jeddah + totals.riyadh ? (totals.jeddah / (totals.jeddah + totals.riyadh)) * 100 : 0;
  const fmtContainerFraction = (value: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0);

  async function importInventory(file?: File) {
    if (!file) return;
    setBusy(true);
    const sizeMb = (file.size / 1048576).toFixed(2);
    let processedRows = 0;
    setNotice(`جارٍ تحليل ${file.name} (${sizeMb} م.ب) في الخلفية…`);
    try {
      const result = await parseInventoryFile(file, data, (rows) => {
        processedRows = rows;
        setNotice(`جارٍ تحليل ${file.name} (${sizeMb} م.ب)… تمت معالجة ${fmt(rows)} صف`);
      });
      const collapsed = result.pallets.length === 1 && processedRows > 10;
      // The user asked to accept every file even when it is partial; only flag it in the result.
      const partialImport = (data.products.length > 0 && result.products.length < data.products.length * 0.2)
        || ((data.pallets?.length ?? 0) > 0 && result.pallets.length < (data.pallets?.length ?? 0) * 0.5);
      const { workspace: next, stats } = mergeImportedInventory(data, { ...result, source: file.name });
      setNotice(window.stockflowDesktop ? 'اكتمل التحليل؛ جارٍ حفظ البيانات على هذا الجهاز…' : 'اكتمل التحليل؛ جارٍ رفع المصنف وحفظه مشتركًا على الخادم…');
      if (window.stockflowDesktop) await window.stockflowDesktop.saveInventory(next);
      else await publishSharedInventory(file, next);
      setData(next);
      setNotice(`تم حفظ ${file.name} ${window.stockflowDesktop ? 'على هذا الجهاز' : 'على الخادم المشترك'}: ${fmt(next.products.length)} صنفًا و${fmt(next.pallets.length)} باليت فريد، وحُذف ${fmt(stats.removedProducts)} صنفًا غير موجود في MAIN.${collapsed ? ' تحذير: كل الصفوف تحمل رقم الباليت نفسه (صيغة علمية مقطوعة مثل 9.92E+11)؛ صدّر عمود Pallet كنص أو استخدم الملف الكامل لتحصل على الأرقام الصحيحة.' : ''}${partialImport ? ' تنبيه: الملف أصغر من البيانات السابقة، وقد يكون تصديرًا جزئيًا.' : ''}`);
    } catch (error) { if (isStaleChunkError(error)) { setNotice(reloadForNewVersion() ? 'تم تحديث الموقع إلى نسخة أحدث؛ جارٍ إعادة تحميل الصفحة… أعد المحاولة بعدها.' : 'تم تحديث الموقع. أعد تحميل الصفحة ثم حاول مرة أخرى.'); return; } setNotice(error instanceof Error ? error.message : 'تعذّر قراءة الملف.'); }
    finally { setBusy(false); if (fileInput.current) fileInput.current.value = ''; }
  }

  async function exportPlanExcel() {
    setBusy(true);
    try {
      const { exportPalletPlanExcel } = await import('./lib/palletExcel');
      await exportPalletPlanExcel(palletPlan.map((p) => ({ ...p, lines: aggregatePalletLines(p.lines, index) })), data.source, 'StockFlow_Pallet_Plan', !isDesktopApp);
      setNotice(`تم تصدير ${fmt(palletPlan.length)} باليت مع ${fmt(Object.keys(palletDestinations).length)} اعتماد وجهة و${fmt(Object.keys(palletShippingTypes).length)} اعتماد شحن يدوي.`);
    } catch (error) { if (isStaleChunkError(error)) { setNotice(reloadForNewVersion() ? 'تم تحديث الموقع إلى نسخة أحدث؛ جارٍ إعادة تحميل الصفحة… أعد المحاولة بعدها.' : 'تم تحديث الموقع. أعد تحميل الصفحة ثم حاول مرة أخرى.'); return; } setNotice(error instanceof Error ? error.message : 'تعذّر إنشاء ملف Excel.'); }
    finally { setBusy(false); }
  }

  async function exportSelectedPalletsExcel() {
    if (!prioritySelection.selected.length) return;
    setBusy(true);
    try {
      const { exportPalletPlanExcel } = await import('./lib/palletExcel');
      const selectedPlan = prioritySelection.selected.map(({ pallet }) => ({
        ...pallet,
        lines: aggregatePalletLines(pallet.lines, index),
      }));
      await exportPalletPlanExcel(selectedPlan, data.source, 'StockFlow_Selected_Pallets', !isDesktopApp);
      setNotice(`تم تصدير ${fmt(selectedPlan.length)} باليت من قائمة الأولوية إلى Excel.`);
    } catch (error) {
      if (isStaleChunkError(error)) { setNotice(reloadForNewVersion() ? 'تم تحديث الموقع إلى نسخة أحدث؛ جارٍ إعادة تحميل الصفحة… أعد المحاولة بعدها.' : 'تم تحديث الموقع. أعد تحميل الصفحة ثم حاول مرة أخرى.'); return; }
      setNotice(error instanceof Error ? error.message : 'تعذّر تصدير البالتات المختارة.');
    } finally { setBusy(false); }
  }

  async function exportNonExcludedProductsForShipping() {
    if (!palletPlan.length) return;
    setBusy(true);
    try {
      const { exportPalletPlanExcel } = await import('./lib/palletExcel');
      const aggregatedPallets = palletPlan.map((pallet) => ({
        ...pallet,
        lines: aggregatePalletLines(pallet.lines, index),
      }));
      const exportPlan = selectWholePalletsForNonExcludedExport<
        PalletLine & { product?: Product },
        (typeof aggregatedPallets)[number]
      >(
        aggregatedPallets,
        (line) => lineMatchesExcludedProduct(line, line.product, excludedProductPrefixes),
      ).map((pallet) => {
        const nonExcludedLines = pallet.lines.filter((line) =>
          !lineMatchesExcludedProduct(line, line.product, excludedProductPrefixes));
        let fastQty = 0;
        let slowQty = 0;
        let extendedQty = 0;
        for (const line of nonExcludedLines) {
          const product = line.product;
          const sales90 = getPrioritySales90(product);
          if (!product || sales90 <= 0) continue;
          const available = product.jeddahStock + product.riyadhStock + product.jeddahTransit + product.riyadhTransit;
          const coverageDays = available / (sales90 / 90);
          if (coverageDays <= 60) fastQty += line.quantity;
          else if (coverageDays <= 90) slowQty += line.quantity;
          else extendedQty += line.quantity;
        }
        return {
          ...pallet,
          totalQty: pallet.lines.reduce((sum, line) => sum + line.quantity, 0),
          fastQty,
          slowQty,
          extendedQty,
        };
      });
      if (!exportPlan.length) {
        setNotice('لا توجد باليتات تحتوي أصنافًا غير مستثناة ضمن البيانات للتصدير.');
        return;
      }
      const rowCount = exportPlan.reduce((sum, pallet) => sum + pallet.lines.length, 0);
      await exportPalletPlanExcel(
        exportPlan,
        `${data.source} · الباليتات المؤهلة حسب الأصناف غير المستثناة مع كامل تفاصيلها`,
        'StockFlow_NonExcluded_Shipping',
        !isDesktopApp,
      );
      setNotice(`تم تصدير ${fmt(rowCount)} سطرًا بكامل محتوى ${fmt(exportPlan.length)} باليت. تتضمن الباليتات المختلطة الأصناف المستثناة وغير المستثناة دون تجزئة.`);
    } catch (error) {
      if (isStaleChunkError(error)) { setNotice(reloadForNewVersion() ? 'تم تحديث الموقع إلى نسخة أحدث؛ جارٍ إعادة تحميل الصفحة… أعد المحاولة بعدها.' : 'تم تحديث الموقع. أعد تحميل الصفحة ثم حاول مرة أخرى.'); return; }
      setNotice(error instanceof Error ? error.message : 'تعذّر تصدير المنتجات غير المستثناة.');
    } finally { setBusy(false); }
  }

  async function importPlanExcel(file?: File) {
    if (!file) return;
    setBusy(true);
    try {
      const { importPalletPlanExcel } = await import('./lib/palletExcel');
      const result = await importPalletPlanExcel(file, new Set(palletPlan.map((p) => p.id)));
      const byId = new Map(palletPlan.map((p) => [p.id, p]));
      let destChanges = 0; let shipChanges = 0;
      const nextDest = { ...palletDestinations };
      for (const [id, value] of Object.entries(result.destinations)) {
        const p = byId.get(id)!;
        if (!value) { if (nextDest[id]) { delete nextDest[id]; destChanges += 1; } continue; }
        if (value === nextDest[id]) continue;
        if (value !== p.suggestion || nextDest[id]) { nextDest[id] = value; destChanges += 1; }
      }
      const nextShip = { ...palletShippingTypes };
      for (const [id, value] of Object.entries(result.shipping)) {
        const p = byId.get(id)!;
        if (!value) { if (nextShip[id]) { delete nextShip[id]; shipChanges += 1; } continue; }
        if (value === nextShip[id]) continue;
        if (value !== p.typeSuggestion || nextShip[id]) { nextShip[id] = value; shipChanges += 1; }
      }
      setPalletDestinations(nextDest);
      setPalletShippingTypes(nextShip);
      setNotice(`تمت قراءة ${fmt(result.rows)} باليت من ${file.name}: ${fmt(destChanges)} تعديل وجهة و${fmt(shipChanges)} تعديل شحن${result.unknown ? ` · ${fmt(result.unknown)} رقم غير موجود تم تجاهله` : ''}.`);
    } catch (error) { if (isStaleChunkError(error)) { setNotice(reloadForNewVersion() ? 'تم تحديث الموقع إلى نسخة أحدث؛ جارٍ إعادة تحميل الصفحة… أعد المحاولة بعدها.' : 'تم تحديث الموقع. أعد تحميل الصفحة ثم حاول مرة أخرى.'); return; } setNotice(error instanceof Error ? error.message : 'تعذّر قراءة ملف الخطة.'); }
    finally { setBusy(false); if (planInput.current) planInput.current.value = ''; }
  }

  function toggleSelectedOnlyFilter() {
    const next = !showSelectedOnly;
    if (!isDesktopApp) void import('./lib/sentryClient').then(({ recordPalletFilterBreadcrumb }) => recordPalletFilterBreadcrumb(shippingFilter, next)).catch(() => {});
    setShowSelectedOnly(next);
    setPageNumber(1);
  }

  function toggleShippingFilter(filter: 'fast' | 'slow' | 'extended') {
    const next = shippingFilter === filter ? 'all' : filter;
    const nextSelectedOnly = next !== 'all';
    if (!isDesktopApp) void import('./lib/sentryClient').then(({ recordPalletFilterBreadcrumb }) => recordPalletFilterBreadcrumb(next, nextSelectedOnly)).catch(() => {});
    setShippingFilter(next);
    setShowSelectedOnly(nextSelectedOnly);
    setPageNumber(1);
  }

  if (window.stockflowDesktop && !authorized) {
    if (desktopAuthMode === 'checking') return <div className="auth-gate" dir="rtl"><LoaderCircle size={22} className="spin" /><span>جارٍ تحميل بيانات هذا الجهاز…</span></div>;
    return <div className="auth-gate" dir="rtl"><form className="desktop-auth-card" onSubmit={submitDesktopPassword}>
      <div className="brand-mark"><Boxes size={24} /></div><h1>StockFlow</h1>
      <p>{desktopAuthMode === 'setup' ? 'أنشئ كلمة مرور محلية لحماية بيانات هذا الجهاز.' : 'أدخل كلمة المرور المحلية للمتابعة.'}</p>
      <input autoFocus type="password" autoComplete={desktopAuthMode === 'setup' ? 'new-password' : 'current-password'} minLength={desktopAuthMode === 'setup' ? 8 : undefined} value={desktopPassword} onChange={(event) => setDesktopPassword(event.target.value)} placeholder="كلمة المرور" />
      {desktopAuthMode === 'setup' && <><input type="password" autoComplete="new-password" minLength={8} value={desktopPasswordConfirm} onChange={(event) => setDesktopPasswordConfirm(event.target.value)} placeholder="تأكيد كلمة المرور" /><small>8 أحرف على الأقل. تُخزّن محمية بخدمة الأمان في نظام التشغيل.</small></>}
      {desktopAuthError && <div className="desktop-auth-error">{desktopAuthError}</div>}
      <button type="submit" disabled={busy || !desktopPassword || (desktopAuthMode === 'setup' && !desktopPasswordConfirm)}>{busy ? 'جارٍ التحقق…' : desktopAuthMode === 'setup' ? 'حفظ كلمة المرور وبدء الاستخدام' : 'دخول'}</button>
    </form></div>;
  }
  if (!authorized) return <div className="auth-gate" dir="rtl"><LoaderCircle size={22} className="spin" /><span>جارٍ التحقق من الدخول…</span></div>;

  return <div className={window.stockflowDesktop ? 'app-shell desktop-app' : 'app-shell'} dir="rtl">
    <aside className="sidebar">
      <a className="brand" href="#" onClick={(e) => { e.preventDefault(); setPage('dashboard'); }}>
        <span className="brand-mark"><Boxes size={22} strokeWidth={2.2} /></span>
        <span><b>StockFlow</b><small>مركز المخزون</small></span>
      </a>
      <div className="workspace-switch"><span className="workspace-avatar">G</span><span><b>Global Stock</b><small>إدارة المستودعات</small></span><ChevronDown size={16} /></div>
      <div className="nav-label">مساحة العمل</div>
      <nav className="side-nav">
        <button className={page === 'dashboard' ? 'active' : ''} onClick={() => setPage('dashboard')}><LayoutDashboard size={18} /> لوحة التحكم</button>
        <button className={page === 'planner' ? 'active' : ''} onClick={() => setPage('planner')}><Route size={18} /> تخطيط البالتات <span className="nav-count">{fmt(palletPlan.length)}</span></button>
      </nav>
      <div className="sidebar-bottom">
        <div className="help-card"><div className="help-icon"><CircleHelp size={17} /></div><b>تحتاج مساعدة؟</b><p>المصنف الأصلي جاهز. لتحديثه لاحقًا ارفع Excel بصيغة XLSX أو CSV.</p><button onClick={() => fileInput.current?.click()}>استيراد البيانات <ArrowLeft size={14} /></button></div>
        <div className="local-note"><ShieldCheck size={15} /><span>{window.stockflowDesktop ? 'البيانات محفوظة محليًا على هذا الجهاز' : 'المصنف مشترك ومحفوظ على الخادم'}</span></div>
        <div className="profile"><span className="profile-avatar">ZA</span><span><b>مساحة العمل</b><small>{window.stockflowDesktop ? 'تطبيق محلي' : 'مشغل المخزون'}</small></span><a className="logout-link" href={window.stockflowDesktop ? '#' : '/logout'} title="تسجيل الخروج" onClick={(event) => { try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ } if (window.stockflowDesktop) { event.preventDefault(); setAuthorized(false); setDesktopAuthMode('login'); } }}><LogOut size={17} /></a></div>
      </div>
    </aside>

    <main className="main-area">
      <header className="topbar">
        <div className="breadcrumbs">
          <span className="company-logo-motion" role="img" aria-label="شعار النساجي">
            <img className="company-logo-layer" src={companyLogoStatic} alt="" aria-hidden="true" />
            <img className="company-logo-layer company-logo-wing-left" src={companyLogoWingLeft} alt="" aria-hidden="true" />
            <img className="company-logo-layer company-logo-wing-right" src={companyLogoWingRight} alt="" aria-hidden="true" />
          </span>
          <span className="crumb-slash">/</span><b>{page === 'dashboard' ? 'لوحة التحكم' : 'تخطيط البالتات'}</b>
        </div>
        <div className="top-actions">
          <label className="global-search"><Search size={17} /><input value={packingQuery} onChange={(e) => { setPackingQuery(e.target.value); if (e.target.value) setPage('planner'); }} placeholder="ابحث عن باليت أو رمز منتج..." /><kbd>⌘ K</kbd></label>
          <span className="today-chip"><span className="live-dot" /> بيانات المصنف جاهزة</span>
          <button className="icon-button" title="مساعدة"><CircleHelp size={18} /></button>
        </div>
      </header>

      <div className="content">
        {page === 'dashboard' && <>
          <section className="welcome-row">
            <div><div className="eyebrow"><span className="eyebrow-line" /> نظرة عامة على العمليات</div><h1>مساحة المخزون، <em>بلا تعقيد.</em></h1><p>كل ما تحتاجه لمتابعة المخزون وحركة المنتجات بين جدة والرياض.</p></div>
            <div className="welcome-actions"><button className="btn btn-primary" onClick={() => fileInput.current?.click()}><Upload size={16} /> تحديث المصنف</button></div>
          </section>
          <section className="stat-grid">
            <StatCard icon={<Boxes size={18} />} title="إجمالي مخزون جدة" value={fmt(totals.jeddah)} unit="وحدة" tone="mint" note="حسب مواقع جدة" />
            <StatCard icon={<MapPin size={18} />} title="إجمالي مخزون الرياض" value={fmt(totals.riyadh)} unit="وحدة" tone="blue" note="حسب مواقع الرياض" />
            <StatCard icon={<Clock3 size={18} />} title="الكميات بالطريق" value={fmt(totals.transit)} unit="وحدة" tone="amber" note="شحنات قيد الوصول" />
            <StatCard icon={<ArrowDownToLine size={18} />} title="مبيعات المصنف" value={fmt(totals.sales)} unit="وحدة" tone="rose" note="جدة + الرياض" />
          </section>
          <section className="dashboard-grid">
            <article className="panel distribution-panel">
              <div className="panel-heading"><div><span className="section-kicker">توزيع المواقع</span><h2>نظرة على المخزون</h2></div></div>
              <div className="distribution-total"><strong>{fmt(totals.jeddah + totals.riyadh)}</strong><span>إجمالي وحدات المخزون</span><span className="change-pill"><Check size={13} /> حيّ ومحدّث</span></div>
              <div className="stacked-bar"><span style={{ width: `${jeddahShare}%` }} /><span style={{ width: `${100 - jeddahShare}%` }} /></div>
              <div className="city-legend"><div><span className="legend-dot dot-jeddah" /><span>جدة</span><b>{fmt(totals.jeddah)}</b><small>{jeddahShare.toFixed(1)}%</small></div><div><span className="legend-dot dot-riyadh" /><span>الرياض</span><b>{fmt(totals.riyadh)}</b><small>{(100 - jeddahShare).toFixed(1)}%</small></div></div>
              <div className="city-mini"><div className="mini-label"><span>مؤشر المخزون الجاهز</span><b>{fmt(totals.available)} <small>وحدة</small></b></div><div className="mini-track"><span style={{ width: `${Math.min(100, totals.available / Math.max(1, totals.jeddah + totals.riyadh) * 100)}%` }} /></div><p>استنادًا إلى قيمة «كمية الجاهز» في المصنف الأصلي.</p></div>
            </article>
            <article className="panel quick-panel">
              <div className="panel-heading"><div><span className="section-kicker">اختصارات</span><h2>أنجزها بخطوة</h2></div><span className="sparkle-mark">✳</span></div>
              <button className="quick-action" onClick={() => setPage('planner')}><span className="quick-icon qi-blue"><Route size={18} /></span><span><b>تخطيط البالتات</b><small>راجع التوصيات واعتمادات الشحن</small></span><ArrowLeft size={16} /></button>
              <button className="quick-action" onClick={() => fileInput.current?.click()}><span className="quick-icon qi-amber"><FileSpreadsheet size={18} /></span><span><b>تحديث بيانات المصنف</b><small>Excel أو CSV مع حفظ مشترك على الخادم</small></span><ArrowLeft size={16} /></button>
              <div className="quick-foot"><ShieldCheck size={14} /> تحديث المصنف يحفظ النسخة المشتركة لجميع المستخدمين</div>
            </article>
          </section>
          <section className="panel recent-panel">
            <div className="panel-heading"><div><span className="section-kicker">مؤشرات سريعة</span><h2>منتجات تحتاج انتباهك</h2></div></div>
            <div className="table-wrap"><table><thead><tr><th>رمز المطابقة</th><th>رمز المنتج</th><th>مخزون جدة (م)</th><th>مخزون الرياض (م)</th><th>مبيعات جدة (م)</th><th>مبيعات الرياض (م)</th><th>طريق جدة (م)</th><th>طريق الرياض (م)</th><th>الحالة</th></tr></thead><tbody>
              {[...data.products].sort((a, b) => (b.jeddahTransit + b.riyadhTransit) - (a.jeddahTransit + a.riyadhTransit)).slice(0, 5).map((p) => <ProductRow key={p.key} product={p} onSelect={setSelected} />)}
            </tbody></table></div>
          </section>
        </>}

        {page === 'planner' && <>
          <section className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> قرارات الشحن حسب الطلب</div><h1>تخطيط البالتات <em>بوضوح.</em></h1><p>كل باليت تُسند كاملةً لمدينة واحدة، مع اقتراح نوع الشحن حسب تغطية المخزون.</p></div><div className="welcome-actions"><button className="btn btn-outline" onClick={() => { if (window.confirm('مسح كل الاعتمادات اليدوية والعودة إلى التوصيات التلقائية؟')) { setPalletDestinations({}); setPalletShippingTypes({}); } }}><X size={16} /> مسح الاعتمادات</button><button className="btn btn-outline" disabled={busy || !palletPlan.length} onClick={() => planInput.current?.click()}><Upload size={16} /> استيراد Excel</button><button className="btn btn-primary" disabled={busy || !palletPlan.length} onClick={exportPlanExcel}>{busy ? <LoaderCircle size={16} className="spin" /> : <ArrowDownToLine size={16} />} تصدير Excel</button></div></section>
          <section className="inventory-summary"><div><span className="summary-icon blue"><Truck size={17} /></span><span><small>إجمالي البالتات</small><b>{fmt(palletPlan.length)}</b></span></div><div><span className="summary-icon mint"><CheckCircle2 size={17} /></span><span><small>اعتماد الوجهة</small><b>{fmt(Object.keys(palletDestinations).length)}</b></span></div><div><span className="summary-icon orange"><Route size={17} /></span><span><small>اعتماد نوع الشحن</small><b>{fmt(Object.keys(palletShippingTypes).length)}</b></span></div></section>
          {!isDesktopApp && fastShortageAlerts.length > 0 && <section className="panel" role="alert" aria-live="assertive" style={{ borderColor: '#e9a36a', background: '#fff9f2' }}><div className="panel-heading"><div><span className="section-kicker">تنبيه عجز سريع</span><h2>{fmt(fastShortageAlerts.length)} صنفًا سريعًا تجاوز حد العجز 25%</h2><p>العجز محسوب مقابل المبيعات المرجعية لـ90 يومًا (الأعلى بين مبيعات المستودع والمصنف)، بعد خصم مخزون جدة والرياض والكميات بالطريق.</p></div></div><div className="table-wrap"><table><thead><tr><th>المنتج</th><th>التغطية الحالية (يوم)</th><th>المتاح + بالطريق (م)</th><th>المبيعات المرجعية · 90 يومًا (م)</th><th>العجز (م)</th><th>نسبة العجز</th></tr></thead><tbody>{fastShortageAlerts.slice(0, 10).map(({ product, sales90, available, coverageDays, deficit }) => <tr key={product.key}><td>{product.code || product.key}</td><td className="number-cell">{fmt(coverageDays)}</td><td className="number-cell">{fmt(available)}</td><td className="number-cell">{fmt(sales90)}</td><td className="number-cell">{fmt(deficit)}</td><td className="number-cell">{fmt(deficit / sales90 * 100)}%</td></tr>)}</tbody></table></div>{fastShortageAlerts.length > 10 && <p>تُعرض أعلى 10 أصناف حسب مقدار العجز؛ إجمالي الأصناف المتأثرة: {fmt(fastShortageAlerts.length)}.</p>}</section>}
          <section className="panel container-estimate">
            <div className="panel-heading"><div><span className="section-kicker">تقدير تحميل الشحنات</span><h2>الحاويات حسب الوجهة</h2></div><span className="container-capacity">سعة تقديرية 35,000–40,000 م · سقف {fmt(MAX_METERS_PER_CONTAINER)} م و{fmt(PALLETS_PER_CONTAINER)} باليتًا/حاوية</span></div>
            <div className="priority-planner" dir="rtl">
              <label className="priority-input">عدد الحاويات المطلوبة<input aria-label="عدد الحاويات المطلوبة" type="number" min="0" step="1" value={requestedContainers} onChange={(event) => setRequestedContainers(Math.max(0, Math.floor(Number(event.target.value) || 0)))} /></label>
              {isDesktopApp ? (
                <label className="priority-exclusions">منتجات لا أرغب بشحنها<input aria-label="بادئات المنتجات المستثناة من اختيار الأولوية" type="text" value={excludedProductInput} onChange={(event) => setExcludedProductInput(event.target.value)} placeholder="مثل: E12018, A12018" /><small>اكتب الجزء قبل الشرطة (-)؛ يمكنك الفصل بفاصلة أو مسافة.</small></label>
              ) : (
                <section className="priority-prefix-picker" role="group" aria-labelledby="priority-prefix-heading">
                  <div className="priority-prefix-header">
                    <div><h3 id="priority-prefix-heading">منتجات لا أرغب بشحنها</h3><small>اختر الفهرس قبل الشرطة (-) لاستبعاده من أولوية اختيار البالتات.</small></div>
                    <div className="priority-prefix-actions">
                      <button type="button" disabled={!visibleProductPrefixes.length} onClick={() => setExcludedProductInput((current) => {
                        const next = parseExcludedProductPrefixes(current);
                        visibleProductPrefixes.forEach((prefix) => next.add(prefix));
                        return [...next].sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })).join(', ');
                      })}>تحديد الظاهر ({fmt(visibleProductPrefixes.length)})</button>
                      <button type="button" disabled={!excludedProductPrefixes.size} onClick={() => setExcludedProductInput('')}>إلغاء التحديد ({fmt(excludedProductPrefixes.size)})</button>
                      <button type="button" className="priority-export-button" disabled={busy || !palletPlan.length} title="يصدّر البالتات التي تحتوي أصنافًا غير مستثناة، مع كل أصناف وكميات كل باليت مختلطة" onClick={exportNonExcludedProductsForShipping}><FileSpreadsheet size={14} /> تصدير غير المستثنى للشحن Excel</button>
                    </div>
                  </div>
                  <label className="priority-prefix-search"><Search size={15} aria-hidden="true" /><span>بحث</span><input type="search" value={excludedPrefixSearch} onChange={(event) => setExcludedPrefixSearch(event.target.value)} placeholder="ابحث عن فهرس..." aria-label="البحث في فهارس المنتجات" /></label>
                  <div className="priority-prefix-count" aria-live="polite">{fmt(availableProductPrefixes.length)} فهرس متاح · {fmt(excludedProductPrefixes.size)} محدد · تُحفظ الاختيارات في هذا المتصفح</div>
                  {!availableProductPrefixes.length ? <div className="priority-prefix-empty">لم تُعثر على فهارس بصيغة أحرف أو أرقام قبل شرطة (-) في بيانات المصنف.</div> : !visibleProductPrefixes.length ? <div className="priority-prefix-empty">لا توجد فهارس تطابق البحث الحالي.</div> : (
                    <div className="priority-prefix-options" role="list" aria-label="فهارس المنتجات المتاحة">
                      {visibleProductPrefixes.map((prefix) => <label className="priority-prefix-option" key={prefix} role="listitem"><input type="checkbox" checked={excludedProductPrefixes.has(prefix)} onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setExcludedProductInput((current) => {
                          const next = parseExcludedProductPrefixes(current);
                          if (checked) next.add(prefix); else next.delete(prefix);
                          return [...next].sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })).join(', ');
                        });
                      }} /><code dir="ltr">{prefix}</code></label>)}
                    </div>
                  )}
                </section>
              )}
              <div className="priority-exclusion-feedback" aria-live="polite">
                {!excludedProductPrefixes.size ? (isDesktopApp ? 'أدخل بادئة منتج لمعرفة عدد الأصناف والباليتات المطابقة.' : 'اختر فهرسًا أو أكثر لمعرفة عدد الأصناف والباليتات المطابقة.') : excludedPalletIds.size ? <><b>مطابقة مؤكدة:</b> {fmt(excludedProductMatchSummary.productCount)} صنفًا في {fmt(excludedPalletIds.size)} باليت. {selectedMixedPalletCount ? <><b>{fmt(selectedMixedPalletCount)} باليت</b> بقيت ضمن المختار لاحتوائها على صنف آخر ذي أولوية؛ الباليت لا تتجزأ.</> : 'لا توجد باليتات تحتوي المنتجات المستثناة ضمن المختار الحالي.'}</> : <>لم نعثر على بادئات مطابقة في بيانات المخزون. تحقق من الرمز أو حدّث بيانات المصنف.</>}
                {excludedProductMatchSummary.unmatchedPrefixes.length > 0 && <span className="unmatched-prefixes"> البادئات التي لم تُطابق: {excludedProductMatchSummary.unmatchedPrefixes.join('، ')}.</span>}
              </div>
              <div className="priority-result"><b>{fmt(prioritySelection.selected.length)}</b><span>باليت مختارة من أصل {fmt(prioritySelection.available)} متاحة · {fmt(prioritySelection.selectedMeters)} م إجماليًا</span><small>{fmt(prioritySelection.fastPallets)} سريعة ({fmtContainerFraction(prioritySelection.fastPallets / PALLETS_PER_CONTAINER)} حاوية) · {fmt(prioritySelection.slowPallets)} بطيئة ({fmtContainerFraction(prioritySelection.slowPallets / PALLETS_PER_CONTAINER)} حاوية) · {fmt(prioritySelection.extendedPallets)} ممتدة ({fmtContainerFraction(prioritySelection.extendedPallets / PALLETS_PER_CONTAINER)} حاوية) · {fmt(prioritySelection.unclassifiedPallets)} غير مصنفة ({fmtContainerFraction(prioritySelection.unclassifiedPallets / PALLETS_PER_CONTAINER)} حاوية)</small></div>
              <div className="priority-capacity">الحد لـ{fmt(requestedContainers)} حاويات: {fmt(prioritySelection.capacity)} باليت و{fmt(prioritySelection.meterCapacity)} م · المختار: {fmt(prioritySelection.selected.length)} باليت / {fmt(prioritySelection.selectedMeters)} م في {fmt(prioritySelection.containersUsed)} حاوية{prioritySelection.oversizedPalletCount ? ` · ${fmt(prioritySelection.oversizedPalletCount)} باليت تتجاوز حد ${fmt(MAX_METERS_PER_CONTAINER)} م` : ''}</div>
              <div className="priority-stop-summary"><b>{prioritySelection.stopReason === 'need-covered' ? 'توقف الاختيار: لا توجد باليتات مؤهلة غير مختارة تساهم في الاحتياج المتبقي.' : prioritySelection.stopReason === 'container-capacity' ? 'توقف الاختيار عند بلوغ حدود الحاويات أو الأمتار.' : 'بلغ الاختيار السعة المطلوبة.'}</b> السريع حتى 100%، والبطيء حتى 125%، والممتد حتى 200% من المبيعات المرجعية لـ90 يومًا (تغطية حتى 180 يومًا)، بعد خصم المخزون والطريق والباليتات المختارة تراكميًا. المتبقي من السعة الاسمية: {fmt(prioritySelection.remainingCapacityPallets)} خانة باليت و{fmt(prioritySelection.remainingCapacityMeters)} م؛ لا يعني ذلك وجود احتياج لشحنها. الاحتياج الذي يمكن تغطيته من البالتات غير المختارة المؤهلة: {fmt(prioritySelection.remainingNeedMeters)} م.</div>
              <p>المنتجات المستثناة لا تمنح أولوية ولا تُحذف من جدول التخطيط؛ وتبقى الباليت المختلطة كاملة إذا احتوت صنفًا مطلوبًا. لا توجد مرحلة لملء السعة ببالتات بلا احتياج. الاختيار لا يقسم الباليت، ويحترم حدّي 68 باليتًا و{fmt(MAX_METERS_PER_CONTAINER)} م لكل حاوية وفصل الحمولات حسب الوجهة.</p>
            </div>
            <div className="table-wrap">{isDesktopApp ? (
              <table className="container-table"><thead><tr><th>الوجهة</th><th>إجمالي الباليتات</th><th>حاويات سريعة (تقديري)</th><th>حاويات بطيئة (تقديري)</th><th>حاويات غير مصنفة (تقديري)</th><th>إجمالي كسري</th><th>الحاويات المطلوبة (تقريب للأعلى)</th><th>أماكن متبقية</th></tr></thead><tbody>
                <tr><td>جدة</td><td className="number-cell">{fmt(containerSummary.jeddah.pallets)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.jeddah.fastContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.jeddah.slowContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.jeddah.unclassifiedContainers)}</td><td className="number-cell">{fmtContainerFraction(containerSummary.jeddah.containerEquivalent)}</td><td className="number-cell container-count">{fmt(containerSummary.jeddah.containers)}</td><td className="number-cell">{fmt(containerSummary.jeddah.remaining)}</td></tr>
                <tr><td>الرياض</td><td className="number-cell">{fmt(containerSummary.riyadh.pallets)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.riyadh.fastContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.riyadh.slowContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.riyadh.unclassifiedContainers)}</td><td className="number-cell">{fmtContainerFraction(containerSummary.riyadh.containerEquivalent)}</td><td className="number-cell container-count">{fmt(containerSummary.riyadh.containers)}</td><td className="number-cell">{fmt(containerSummary.riyadh.remaining)}</td></tr>
                <tr className="container-total"><td>الإجمالي المعتمد</td><td className="number-cell">{fmt(containerSummary.pallets)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.fastContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.slowContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.unclassifiedContainers)}</td><td className="number-cell">{fmtContainerFraction(containerSummary.jeddah.containerEquivalent + containerSummary.riyadh.containerEquivalent)}</td><td className="number-cell container-count">{fmt(containerSummary.containers)}</td><td className="number-cell">{fmt(containerSummary.remaining)}</td></tr>
                <tr className="container-pending"><td>لا أحتاج (مستبعدة من الشحن)</td><td className="number-cell">{fmt(containerSummary.skipped)}</td><td colSpan={6}>لا تدخل في تقدير الحاويات ولا في رصيد المدن</td></tr>
                <tr className="container-pending"><td>بانتظار اعتماد الوجهة</td><td className="number-cell">{fmt(containerSummary.pending)}</td><td colSpan={6}>لا تدخل في التقدير حتى اعتماد جدة أو الرياض</td></tr>
              </tbody></table>
            ) : (
              <table className="container-table"><thead><tr><th>الوجهة</th><th>إجمالي البالتات</th><th>بالتات سريعة</th><th>بالتات بطيئة</th><th>بالتات ممتدة</th><th>حاويات سريعة (تقديري)</th><th>حاويات بطيئة (تقديري)</th><th>حاويات ممتدة (تقديري)</th><th>حاويات غير مصنفة (تقديري)</th><th>إجمالي كسري</th><th>الحاويات المطلوبة (تقريب للأعلى)</th><th>أماكن متبقية</th></tr></thead><tbody>
                <tr><td>جدة</td><td className="number-cell">{fmt(containerSummary.jeddah.pallets)}</td><td className="number-cell container-count">{fmt(containerSummary.jeddah.fastPallets)}</td><td className="number-cell container-count">{fmt(containerSummary.jeddah.slowPallets)}</td><td className="number-cell container-count">{fmt(containerSummary.jeddah.extendedPallets)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.jeddah.fastContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.jeddah.slowContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.jeddah.extendedContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.jeddah.unclassifiedContainers)}</td><td className="number-cell">{fmtContainerFraction(containerSummary.jeddah.containerEquivalent)}</td><td className="number-cell container-count">{fmt(containerSummary.jeddah.containers)}</td><td className="number-cell">{fmt(containerSummary.jeddah.remaining)}</td></tr>
                <tr><td>الرياض</td><td className="number-cell">{fmt(containerSummary.riyadh.pallets)}</td><td className="number-cell container-count">{fmt(containerSummary.riyadh.fastPallets)}</td><td className="number-cell container-count">{fmt(containerSummary.riyadh.slowPallets)}</td><td className="number-cell container-count">{fmt(containerSummary.riyadh.extendedPallets)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.riyadh.fastContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.riyadh.slowContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.riyadh.extendedContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.riyadh.unclassifiedContainers)}</td><td className="number-cell">{fmtContainerFraction(containerSummary.riyadh.containerEquivalent)}</td><td className="number-cell container-count">{fmt(containerSummary.riyadh.containers)}</td><td className="number-cell">{fmt(containerSummary.riyadh.remaining)}</td></tr>
                <tr className="container-total"><td>الإجمالي المعتمد</td><td className="number-cell">{fmt(containerSummary.pallets)}</td><td className="number-cell container-count">{fmt(containerSummary.fastPallets)}</td><td className="number-cell container-count">{fmt(containerSummary.slowPallets)}</td><td className="number-cell container-count">{fmt(containerSummary.extendedPallets)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.fastContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.slowContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.extendedContainers)}</td><td className="number-cell container-count">{fmtContainerFraction(containerSummary.unclassifiedContainers)}</td><td className="number-cell">{fmtContainerFraction(containerSummary.jeddah.containerEquivalent + containerSummary.riyadh.containerEquivalent)}</td><td className="number-cell container-count">{fmt(containerSummary.containers)}</td><td className="number-cell">{fmt(containerSummary.remaining)}</td></tr>
                <tr className="container-pending"><td>لا أحتاج (مستبعدة من الشحن)</td><td className="number-cell">{fmt(containerSummary.skipped)}</td><td colSpan={10}>لا تدخل في تقدير الحاويات ولا في رصيد المدن</td></tr>
                <tr className="container-pending"><td>بانتظار اعتماد الوجهة</td><td className="number-cell">{fmt(containerSummary.pending)}</td><td colSpan={10}>لا تدخل في التقدير حتى اعتماد جدة أو الرياض</td></tr>
              </tbody></table>
            )}</div>
            <p className="container-footnote"><CircleHelp size={14} /> {isDesktopApp ? 'تقدير كل نوع شحن = عدد باليتاته ÷ 68 بمنزلتين عشريتين. تقدير سعة المدينة يراعي الأكبر بين عدد البالتات ÷ 68 وإجمالي الأمتار ÷ 40,000، مع فصل الحمولات حسب الوجهة؛ والعدد المطلوب يقرب للأعلى لكل مدينة، والخانات المتبقية هي أماكن البالتات غير المستخدمة.' : 'أعداد السريع والبطيء والتغطية الممتدة تعرض البالتات حسب الوجهة ونوع الشحن المعتمد أو المقترح؛ ولا تشمل غير المصنف أو «لا أحتاج». تقدير الحاويات لكل نوع = عدد باليتاته ÷ 68 بمنزلتين عشريتين. تقدير سعة المدينة يراعي الأكبر بين عدد البالتات ÷ 68 وإجمالي الأمتار ÷ 40,000، مع فصل الحمولات حسب الوجهة؛ والعدد المطلوب يقرب للأعلى لكل مدينة، والخانات المتبقية هي أماكن البالتات غير المستخدمة.'}</p>
          </section>
          <section className="panel table-panel">
            <div className="table-toolbar"><div className="search-field"><Search size={16} /><input value={packingQuery} onChange={e => setPackingQuery(e.target.value)} placeholder="ابحث برقم الباليت أو رمز المنتج..." /><span>{fmt(visiblePallets.length)} باليت</span></div><div className="toolbar-controls"><button className={`filter-toggle ${showSelectedOnly ? 'selected' : ''}`} onClick={toggleSelectedOnlyFilter}>عرض البالتات المختارة فقط ({fmt(prioritySelection.selected.length)})</button><button className="filter-toggle priority-export-button" disabled={busy || !prioritySelection.selected.length} onClick={exportSelectedPalletsExcel}><ArrowDownToLine size={14} /> تصدير المختار إلى Excel</button><button type="button" aria-pressed={shippingFilter === 'fast'} className={`shipping-filter fast ${shippingFilter === 'fast' ? 'active' : ''}`} onClick={() => toggleShippingFilter('fast')}>سريع · 30–40 يومًا ({fmt(selectedFastPalletCount)})</button><button type="button" aria-pressed={shippingFilter === 'slow'} className={`shipping-filter slow ${shippingFilter === 'slow' ? 'active' : ''}`} onClick={() => toggleShippingFilter('slow')}>بطيء · 61–90 يوم تغطية ({fmt(selectedSlowPalletCount)})</button><button type="button" aria-pressed={shippingFilter === 'extended'} className={`shipping-filter slow ${shippingFilter === 'extended' ? 'active' : ''}`} onClick={() => toggleShippingFilter('extended')}>ممتد · 91–180 يومًا ({fmt(selectedExtendedPalletCount)})</button></div></div>
            <div className="pallet-list">{visiblePallets.slice((pageNumber - 1) * 12, pageNumber * 12).map(p => {
              const palletLines = aggregatePalletLines(p.lines, index);
              const priorityReason = priorityReasonById.get(p.id);
              return <article className="pallet-card" key={p.id}>
              <div className="pallet-card-head"><span className="pallet-icon"><Boxes size={18} /></span><div><b>باليت #{p.id}</b><small>{fmt(palletLines.length)} أصناف فريدة · {fmt(p.totalQty)} وحدة</small></div>{prioritySelection.selectedIds.has(p.id) && <span className="priority-badge">ضمن الأولوية</span>}{excludedPalletIds.has(p.id) && <span className={`priority-exclusion-badge ${prioritySelection.selectedIds.has(p.id) ? 'retained' : ''}`}>{prioritySelection.selectedIds.has(p.id) ? 'ضمن الأولوية لصنف آخر' : 'يحتوي صنفًا مستثنى · غير مختار'}</span>}<span className={`small-status ${p.approved === 'none' ? 'skipped' : p.approved ? 'in-stock' : 'in-transit'}`}><i />{p.approved === 'none' ? 'لا أحتاج' : p.approved ? 'معتمد' : p.suggestion ? 'توصية جاهزة' : 'بانتظار الاختيار'}</span></div>
              {priorityReason && <div className="priority-reason"><span className="priority-reason-title">سبب اختيار هذه الباليت · مساهمة احتياج {fmt(priorityReason.uncoveredMeters)} م</span><ul>{priorityReason.reasonItems.map((reason, reasonIndex) => <li key={`${reason.productKey}-${reasonIndex}`}><code>{reason.productKey}</code> — {reason.shippingClass === 'fast' ? 'سريع' : reason.shippingClass === 'slow' ? 'بطيء' : 'ممتد'}؛ التغطية الحالية {fmt(reason.coverageDays)} يومًا، والحد المستهدف {fmt(reason.targetQty)} م ({reason.shippingClass === 'fast' ? '100%' : reason.shippingClass === 'slow' ? '125%' : '200%'} من مبيعات 90 يومًا). قبلها احتياج {fmt(reason.remainingBeforeQty)} م؛ تغطي الباليت {fmt(reason.neededQty)} م{reason.excessQty > 0 ? `، والزيادة لهذا الصنف ${fmt(reason.excessQty)} م بسبب عدم قابلية الباليت للتقسيم` : ''}.</li>)}</ul><small>اختيرت الباليت كاملة ({fmt(p.totalQty)} م)؛ منها {fmt(Math.max(0, p.totalQty - priorityReason.uncoveredMeters))} م لا تسد احتياجًا إضافيًا حاليًا بسبب أصناف مرافقة أو كمية غير مطلوبة.</small></div>}
              <div className="pallet-needs"><div><small>عجز جدة عن نصف الإجمالي</small><b>{fmt(p.jeddahNeed)}</b></div><div><small>عجز الرياض عن نصف الإجمالي</small><b>{fmt(p.riyadhNeed)}</b></div></div>
              <div className="pallet-recommendation">{p.suggestion ? <>وجهة الباليت كاملة: <b>{p.suggestion === 'jeddah' ? 'جدة' : 'الرياض'}</b> — {p.jeddahNeed !== p.riyadhNeed ? <>أقرب لتحقيق المناصفة بفارق {fmt(Math.abs(p.jeddahNeed - p.riyadhNeed))} متر</> : <>المدينة الأقل رصيدًا لتقليل الفرق بين المدينتين</>}</> : 'المدينتان متساويتان؛ اختر مدينة واحدة للباليت.'}</div>
              <section className="pallet-lines"><h3 className="pallet-lines-heading">تفاصيل الأصناف والمخزون والمبيعات والطريق ({fmt(palletLines.length)}) — الكميات بالمتر</h3><div className="pallet-lines-table-wrap"><table className="pallet-lines-table"><thead><tr><th>المنتج</th><th>كمية الباليت (م)</th>{!(window as Window & { stockflowDesktop?: unknown }).stockflowDesktop && <th>إجمالي كمية الصنف في جميع البالتات (م)</th>}<th>إجمالي المخزون + الطريق (م)</th><th>إجمالي مبيعات المستودع · 90 يومًا (م)</th><th>مبيعات المصنف · 3 أشهر (م)</th><th>مخزون جدة (م)</th><th>مخزون الرياض (م)</th><th>مبيعات جدة · 90 يومًا (م)</th><th>مبيعات الرياض · 90 يومًا (م)</th><th>بالطريق إلى جدة (م)</th><th>بالطريق إلى الرياض (م)</th></tr></thead><tbody>{palletLines.map((line,i) => {
                const product = line.product;
                return <tr key={`${line.productKey}-${i}`}><td><span>{line.productCode || line.productKey}</span>{!product && <small className="pallet-product-unmatched">غير مطابق</small>}</td><td className="number-cell">{fmt(line.quantity)}</td>{!(window as Window & { stockflowDesktop?: unknown }).stockflowDesktop && <td className="number-cell pallet-all-pallets-total">{fmt(palletProductTotals.get(normalizeCode(product?.key || line.productKey || line.productCode)) || 0)}</td>}<td className="number-cell pallet-total-cell">{product ? fmt(product.jeddahStock + product.riyadhStock + product.jeddahTransit + product.riyadhTransit) : '—'}</td><td className="number-cell pallet-sales-total">{product ? fmt(product.jeddahSales + product.riyadhSales) : '—'}</td><td className="number-cell">{product && product.factorySales != null ? fmt(product.factorySales) : '—'}</td><td className="number-cell">{product ? fmt(product.jeddahStock) : '—'}</td><td className="number-cell">{product ? fmt(product.riyadhStock) : '—'}</td><td className="number-cell">{product ? fmt(product.jeddahSales) : '—'}</td><td className="number-cell">{product ? fmt(product.riyadhSales) : '—'}</td><td className="number-cell">{product ? fmt(product.jeddahTransit) : '—'}</td><td className="number-cell">{product ? fmt(product.riyadhTransit) : '—'}</td></tr>;
              })}</tbody></table></div></section>
              <label className="pallet-approval">الوجهة المقترحة / المعتمدة<select value={p.approved || p.suggestion || ''} onChange={e => { const value = e.target.value as 'jeddah' | 'riyadh' | 'none'; if (value) { setPalletDestinations(curr => ({...curr,[p.id]:value})); if (value === 'none') setPalletShippingTypes(curr => ({...curr,[p.id]:'none'})); } }}><option value="" disabled>اختر الوجهة يدويًا</option><option value="jeddah">جدة</option><option value="riyadh">الرياض</option><option value="none">لا أحتاج</option></select></label>
              <div className="pallet-shipping-summary"><span>تغطية ≤60 يومًا · سريع</span><b>{fmt(p.fastQty)} وحدة</b><span>تغطية 61–90 يومًا · بطيء</span><b>{fmt(p.slowQty)} وحدة</b><span>تغطية 91–180 يومًا · ممتد</span><b>{fmt(p.extendedQty)} وحدة</b></div>
              <div className="pallet-shipping-hint">{p.typeSuggestion ? <>أساس التصنيف: إجمالي المخزون والمبيعات في جدة والرياض، مع اعتماد الأعلى بين مبيع المستودع لآخر 90 يومًا ومبيع المصنف لثلاثة أشهر. تُصنّف الباليت كاملةً حسب أصنافها ذات الاحتياج الأعلى أولوية. التوصية: <b>{p.typeSuggestion === 'fast' ? 'شحن سريع · تغطية حتى 60 يومًا' : p.typeSuggestion === 'slow' ? 'شحن بطيء · تغطية 61–90 يومًا' : 'تغطية ممتدة · 91–180 يومًا'}</b>{p.unclassifiedQty ? ` · غير مصنف (لا مبيعات أو لا مطابقة): ${fmt(p.unclassifiedQty)} وحدة` : ''}</> : 'التغطية متعادلة أو لا توجد مبيعات قابلة للتصنيف؛ حدّد نوع الشحن يدويًا.'}</div>
              <label className="pallet-approval">نوع الشحن المقترح / المعتمد<select value={p.shippingType || p.typeSuggestion || ''} onChange={e => { const value = e.target.value as 'fast' | 'slow' | 'extended' | 'none'; if (value) setPalletShippingTypes(curr => ({...curr,[p.id]:value})); }}><option value="" disabled>اختر النوع يدويًا</option><option value="fast">سريع · 30–40 يومًا</option><option value="slow">بطيء · تغطية 61–90 يومًا</option><option value="extended">تغطية ممتدة · 91–180 يومًا</option><option value="none">لا أحتاج</option></select></label>
            </article>;
            })}</div>
            <Pagination page={pageNumber} count={Math.max(1, Math.ceil(visiblePallets.length / 12))} total={visiblePallets.length} onChange={setPageNumber} />
          </section>
          <p className="match-note"><CircleHelp size={14} /> تصنيف سريع/بطيء وأولوية التغطية يعتمدان على المبيعات في جدة والرياض، مع استخدام الأعلى بين إجمالي مبيعات المستودع خلال 90 يومًا ومبيع المصنف لثلاثة أشهر. التغطية = (مخزون المدينتين + بالطريق) ÷ متوسط المبيعات اليومية المرجعية. إذا وُجد صنف سريع بعجز غير مغطى داخل الباليت، تُصنّف الباليت كاملةً سريعة. قاعدة المناصفة: لكل صنف، هدف كل مدينة = (مخزون جدة + مخزون الرياض + بالطريق للمدينتين + كميات البالتات) ÷ 2، وتُوجّه الباليت للمدينة الأبعد عن نصيبها، مع احتساب البالتات المعتمدة والموصى بها سابقًا ضمن رصيد كل مدينة. لا تُجزّأ الباليت، وتبقى وجهتها ونوع شحنها قابلين للاعتماد اليدوي.</p>
        </>}
        <footer className="page-footer"><span>StockFlow <i>·</i> تبسيط إدارة المخزون</span><span>آخر ملف: {data.source}</span></footer>
      </div>
    </main>

    <input ref={fileInput} type="file" accept=".xlsx,.xls,.xlsb,.csv" hidden onChange={(e) => importInventory(e.target.files?.[0])} />
    <input ref={planInput} type="file" accept=".xlsx" hidden onChange={(e) => importPlanExcel(e.target.files?.[0])} />
    {busy && <div className="busy-pill"><LoaderCircle size={16} className="spin" /> جارٍ تحليل المصنف في الخلفية…</div>}
    {notice && <div className="toast"><CheckCircle2 size={18} /><span>{notice}</span><button onClick={() => setNotice('')}><X size={16} /></button></div>}
    {selected && <div className="modal-backdrop" onClick={() => setSelected(null)}><section className="product-modal" onClick={(e) => e.stopPropagation()}><button className="modal-close" onClick={() => setSelected(null)}><X size={18} /></button><span className="section-kicker">تفاصيل المنتج</span><h2>{selected.code}</h2><p className="modal-key">رمز المطابقة · {selected.key}</p><div className="modal-stats"><div><small>مخزون جدة</small><b>{fmt(selected.jeddahStock)}</b></div><div><small>مخزون الرياض</small><b>{fmt(selected.riyadhStock)}</b></div><div><small>مبيعات جدة</small><b>{fmt(selected.jeddahSales)}</b></div><div><small>مبيعات الرياض</small><b>{fmt(selected.riyadhSales)}</b></div><div><small>بالطريق جدة</small><b>{fmt(selected.jeddahTransit)}</b></div><div><small>بالطريق الرياض</small><b>{fmt(selected.riyadhTransit)}</b></div></div><div className="modal-total"><span>الكمية الجاهزة</span><b>{fmt(selected.readyQty)} <small>وحدة</small></b></div></section></div>}
  </div>;
}

function StatCard({ icon, title, value, unit, tone, note }: { icon: React.ReactNode; title: string; value: string; unit: string; tone: string; note: string }) {
  return <article className="stat-card"><div className={`stat-icon ${tone}`}>{icon}</div><div className="stat-title">{title}</div><div className="stat-value"><b>{value}</b><span>{unit}</span></div><div className="stat-note"><i />{note}</div></article>;
}
function ProductRow({ product: p, onSelect }: { product: Product; onSelect: (p: Product) => void }) {
  const transit = p.jeddahTransit + p.riyadhTransit;
  return <tr><td><span className="key-chip">{p.key}</span></td><td><button className="product-link" onClick={() => onSelect(p)}>{p.code}</button></td><td className="number-cell">{fmt(p.jeddahStock)}</td><td className="number-cell">{fmt(p.riyadhStock)}</td><td className="number-cell muted-number">{fmt(p.jeddahSales)}</td><td className="number-cell muted-number">{fmt(p.riyadhSales)}</td><td className="number-cell">{fmt(p.jeddahTransit)}</td><td className="number-cell">{fmt(p.riyadhTransit)}</td><td><span className={`small-status ${transit > 0 ? 'in-transit' : 'in-stock'}`}><i />{transit > 0 ? 'بالطريق' : 'مستقر'}</span></td></tr>;
}
function Pagination({ page, count, total, onChange }: { page: number; count: number; total: number; onChange: (page: number) => void }) {
  return <div className="pagination"><span>عرض <b>{total ? (page - 1) * 14 + 1 : 0}–{Math.min(page * 14, total)}</b> من <b>{fmt(total)}</b> سجل</span><div><button disabled={page <= 1} onClick={() => onChange(page - 1)}>السابق</button><span className="page-number">{page} / {count}</span><button disabled={page >= count} onClick={() => onChange(page + 1)}>التالي</button></div></div>;
}


export default App;
