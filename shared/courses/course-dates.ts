/**
 * shared/courses/course-dates.ts
 *
 * Texto de las fechas de un curso, siempre en hora de Venezuela (sea cual sea la
 * zona del navegador). La usan la tarjeta de eventos y el chat. Se arma a mano a partir de las partes numéricas porque el
 * formato en español de ICU varía entre motores.
 */

// Espacio no separable: evita que «a. m.» y «p. m.» se partan entre líneas.
const NBSP = String.fromCharCode(160);

const MONTHS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

const CARACAS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Caracas',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
});

function toParts(iso: string) {
  const parts = CARACAS.formatToParts(new Date(iso));
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const year = get('year');
  const hour = get('hour');

  return {
    year,
    dayMonth: `${get('day')} de ${MONTHS[get('month') - 1]}`,
    time: `${hour % 12 || 12}:${String(get('minute')).padStart(2, '0')}${NBSP}${
      hour < 12 ? 'a.' : 'p.'
    }${NBSP}m.`,
  };
}

export function formatCourseDates(startDate: string | null, endDate: string | null): string {
  const first = startDate ?? endDate;
  if (!first) return 'Fecha por confirmar';

  const start = toParts(first);
  const startDay = `${start.dayMonth} de ${start.year}`;
  if (!startDate || !endDate || Date.parse(startDate) === Date.parse(endDate)) {
    return `${startDay}, ${start.time}`;
  }

  const end = toParts(endDate);
  const endDay = `${end.dayMonth} de ${end.year}`;
  const hours = `de ${start.time} a ${end.time}`;
  if (startDay === endDay) return `${startDay}, ${hours}`;

  const from = start.year === end.year ? start.dayMonth : startDay;
  return `${from} al ${endDay}, ${hours}`;
}
