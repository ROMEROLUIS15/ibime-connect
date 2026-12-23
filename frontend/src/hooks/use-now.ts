import { useEffect, useState } from 'react';

/**
 * Hora actual, refrescada en un intervalo corto. Se usa en vez de un único
 * setTimeout hasta el cierre, que se desborda a partir de 24,8 días.
 */
export function useNow(intervalMs = 1_000): Date {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);

  return now;
}
