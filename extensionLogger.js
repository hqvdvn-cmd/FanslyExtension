export const EXTENSION_LOG_STORAGE_KEY = 'scriptShelfLogs';

const MAX_LOG_ENTRIES = 700;

export async function logExtensionEvent(source, event, details = {}) {
  const entry = {
    ts: new Date().toISOString(),
    source: String(source || 'extension'),
    event: String(event || 'unknown'),
    details: sanitizeDetails(details),
  };

  console.info('[Script Shelf]', entry.source, entry.event, entry.details);

  if (!globalThis.chrome?.storage?.local) {
    return entry;
  }

  try {
    const result = await chrome.storage.local.get(EXTENSION_LOG_STORAGE_KEY);
    const logs = Array.isArray(result[EXTENSION_LOG_STORAGE_KEY])
      ? result[EXTENSION_LOG_STORAGE_KEY]
      : [];
    logs.push(entry);

    await chrome.storage.local.set({
      [EXTENSION_LOG_STORAGE_KEY]: logs.slice(-MAX_LOG_ENTRIES),
    });
  } catch (error) {
    console.warn('[Script Shelf] log write failed', describeError(error));
  }

  return entry;
}

export function describeError(error) {
  if (!error) {
    return null;
  }

  return {
    name: String(error.name || 'Error'),
    message: String(error.message || error),
    stack: String(error.stack || '').slice(0, 1200),
  };
}

function sanitizeDetails(details) {
  try {
    return JSON.parse(JSON.stringify(details, replacer));
  } catch (error) {
    return {
      unserializable: true,
      value: String(details),
      error: describeError(error),
    };
  }
}

function replacer(_key, value) {
  if (value instanceof Error) {
    return describeError(value);
  }
  if (typeof value === 'string') {
    return value.length > 600 ? `${value.slice(0, 600)}...` : value;
  }
  if (typeof value === 'function') {
    return `[function ${value.name || 'anonymous'}]`;
  }
  return value;
}
