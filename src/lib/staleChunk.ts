// بعد كل نشر تتغيّر أسماء ملفات JS؛ الصفحة المفتوحة قبل النشر تطلب ملفات قديمة محذوفة.
const KEY = 'stockflow.stale-reload-at';
export function isStaleChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|Unable to preload|Failed to fetch dynamically/i.test(message);
}
/** يعيد تحميل الصفحة مرة واحدة لجلب أحدث نسخة؛ يرجع false إذا أُعيد التحميل للتو (لتجنّب الحلقة). */
export function reloadForNewVersion(): boolean {
  const last = Number(sessionStorage.getItem(KEY) || 0);
  if (Date.now() - last < 30_000) return false;
  sessionStorage.setItem(KEY, String(Date.now()));
  window.location.reload();
  return true;
}
