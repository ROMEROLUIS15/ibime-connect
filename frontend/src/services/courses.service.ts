/**
 * frontend/src/services/courses.service.ts
 *
 * Lectura de los cursos publicados.
 */

import type { Course } from '@shared/types/domain';
import { apiFetch } from '@/lib/api-url';

export async function listCourses() {
  return apiFetch<{ courses: Course[] }>(
    'courses',
    {},
    'No se pudieron cargar los cursos. Intenta de nuevo.',
  );
}
