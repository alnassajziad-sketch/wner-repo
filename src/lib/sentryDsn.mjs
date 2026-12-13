export function normalizeSentryDsn(value) {
  if (typeof value !== 'string') return '';
  const candidate = value.trim();
  if (!candidate || /\s/.test(candidate)) return '';

  try {
    const url = new URL(candidate);
    const segments = url.pathname.split('/').filter(Boolean);
    const projectId = segments.at(-1) || '';
    if (
      url.protocol !== 'https:' ||
      !url.hostname ||
      !url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\d+$/.test(projectId)
    ) return '';
    return candidate;
  } catch {
    return '';
  }
}
