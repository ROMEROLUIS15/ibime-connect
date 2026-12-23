import { describe, it, expect } from 'vitest';
import { getCourseClosingTime, isCourseEnded } from '@shared/courses/course-schedule.js';

const START = '2027-01-08T13:00:00.000Z';
const END = '2027-02-05T16:00:00.000Z';
const course = (startDate: string | null, endDate: string | null) => ({ startDate, endDate });
const at = (iso: string, offsetMs = 0) => new Date(Date.parse(iso) + offsetMs);

describe('getCourseClosingTime', () => {
  it('es la fecha de fin; sin fin, la de inicio; sin ninguna, null', () => {
    expect(getCourseClosingTime(course(START, END))).toEqual(new Date(END));
    expect(getCourseClosingTime(course(START, null))).toEqual(new Date(START));
    expect(getCourseClosingTime(course(null, null))).toBeNull();
  });
});

describe('isCourseEnded', () => {
  it('sigue abierto un milisegundo antes del cierre', () => {
    expect(isCourseEnded(course(START, END), at(END, -1))).toBe(false);
  });

  it('termina en el instante exacto del cierre', () => {
    expect(isCourseEnded(course(START, END), at(END))).toBe(true);
  });

  it('sin fecha de fin cierra al comenzar', () => {
    expect(isCourseEnded(course(START, null), at(START, -1))).toBe(false);
    expect(isCourseEnded(course(START, null), at(START))).toBe(true);
  });

  it('sin ninguna fecha sigue abierto', () => {
    expect(isCourseEnded(course(null, null), at(END))).toBe(false);
  });
});
