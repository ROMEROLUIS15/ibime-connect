/**
 * shared/courses/course-schedule.ts
 *
 * Regla única de cierre de inscripciones, usada por el backend y el frontend.
 */

export const COURSE_ENDED_MESSAGE =
  'Este curso ya finalizó. Mantente pendiente de nuestras próximas actualizaciones.';

export interface CourseDates {
  readonly startDate: string | null;
  readonly endDate: string | null;
}

/** Fecha de fin; si no hay, la de inicio; si no hay ninguna, null. */
export function getCourseClosingTime({ startDate, endDate }: CourseDates): Date | null {
  const closing = endDate ?? startDate;
  return closing ? new Date(closing) : null;
}

/** Sin fecha de cierre, el curso sigue abierto. */
export function isCourseEnded(course: CourseDates, now: Date): boolean {
  const closing = getCourseClosingTime(course);
  return closing !== null && now.getTime() >= closing.getTime();
}
