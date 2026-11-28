/**
 * Small leveled logger. Never logs the bot secret; message content is only
 * emitted at debug level by callers that opt in.
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(base, level = 'info') {
  let threshold = LEVELS[level] ?? LEVELS.info;
  const emit = (name, args) => {
    if (LEVELS[name] < threshold) return;
    const sink = base && typeof base[name] === 'function' ? base : console;
    try {
      sink[name]?.call(sink, '[wecom]', ...args);
    } catch {
      // Logging must never break the bridge.
    }
  };
  return {
    debug: (...args) => emit('debug', args),
    info: (...args) => emit('info', args),
    warn: (...args) => emit('warn', args),
    error: (...args) => emit('error', args),
    setLevel(next) {
      if (LEVELS[next]) threshold = LEVELS[next];
    },
  };
}

export function errorMessage(error) {
  if (error === undefined || error === null) return 'unknown error';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message || error.name;
  try {
    return String(error);
  } catch {
    return 'unknown error';
  }
}
