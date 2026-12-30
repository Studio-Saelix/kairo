export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]
export type LogFields = Record<string, unknown>

export type Logger = {
  debug(msg: string, fields?: LogFields): void
  info(msg: string, fields?: LogFields): void
  warn(msg: string, fields?: LogFields): void
  error(msg: string, fields?: LogFields): void
}

// Only the class, message and code: driver errors can carry connection strings in other fields.
export function errorFields(error: unknown): LogFields {
  if (!(error instanceof Error)) {
    return { error: String(error) }
  }
  const code = (error as { code?: unknown }).code
  return {
    error: { name: error.name, message: error.message, ...(code === undefined ? {} : { code }) }
  }
}

// One JSON object per line, matching the other cloud services; no logging dependency needed.
export function createLogger(
  level: LogLevel,
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)
): Logger {
  const threshold = LOG_LEVELS.indexOf(level)
  const emit =
    (entryLevel: LogLevel) =>
    (msg: string, fields: LogFields = {}): void => {
      if (LOG_LEVELS.indexOf(entryLevel) < threshold) {
        return
      }
      write(
        JSON.stringify({
          level: entryLevel,
          time: new Date().toISOString(),
          service: 'kairo-cloud',
          msg,
          ...fields
        })
      )
    }
  return { debug: emit('debug'), info: emit('info'), warn: emit('warn'), error: emit('error') }
}
