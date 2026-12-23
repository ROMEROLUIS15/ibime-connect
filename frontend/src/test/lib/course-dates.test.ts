import { describe, it, expect, afterEach, vi } from 'vitest';
import { formatCourseDates } from '@shared/courses/course-dates';

const NB = String.fromCharCode(160);
const am = `${NB}a.${NB}m.`;
const pm = `${NB}p.${NB}m.`;

describe('formatCourseDates (hora de Caracas)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('rango dentro del mismo año', () => {
    expect(formatCourseDates('2026-10-13T13:00:00Z', '2026-11-06T16:00:00Z')).toBe(
      `13 de octubre al 6 de noviembre de 2026, de 9:00${am} a 12:00${pm}`,
    );
  });

  it('rango entre dos años lleva el año en ambas fechas', () => {
    expect(formatCourseDates('2026-12-14T13:00:00Z', '2027-01-08T21:30:00Z')).toBe(
      `14 de diciembre de 2026 al 8 de enero de 2027, de 9:00${am} a 5:30${pm}`,
    );
  });

  it('un solo día con hora de inicio y de fin', () => {
    expect(formatCourseDates('2027-01-08T13:00:00+00:00', '2027-01-08T16:00:00+00:00')).toBe(
      `8 de enero de 2027, de 9:00${am} a 12:00${pm}`,
    );
  });

  it('con una sola fecha, sea la de inicio o la de fin', () => {
    const expected = `8 de enero de 2027, 9:00${am}`;
    expect(formatCourseDates('2027-01-08T13:00:00Z', null)).toBe(expected);
    expect(formatCourseDates(null, '2027-01-08T13:00:00Z')).toBe(expected);
  });

  it('medianoche se muestra como 12:00 a. m.', () => {
    expect(formatCourseDates('2027-01-08T04:00:00Z', null)).toBe(`8 de enero de 2027, 12:00${am}`);
  });

  it('sin fechas', () => {
    expect(formatCourseDates(null, null)).toBe('Fecha por confirmar');
  });

  it.each(['Asia/Tokyo', 'Pacific/Honolulu'])('no depende de la zona del navegador (%s)', (zone) => {
    vi.stubEnv('TZ', zone);
    expect(formatCourseDates('2027-01-09T02:00:00Z', null)).toBe(`8 de enero de 2027, 10:00${pm}`);
  });
});
