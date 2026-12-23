import type { Course } from '@shared/types/domain.js';
import {
  COURSE_ENDED_MESSAGE,
  getCourseClosingTime,
  isCourseEnded,
} from '@shared/courses/course-schedule.js';
import { supabaseClient } from '../config/supabase.config.js';
import { logger } from '../infrastructure/logger/index.js';
import { GoneError, NotFoundError, handleSupabaseError } from '../domain/errors/app-error.js';

interface CourseRow {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  image_url: string | null;
  start_date: string | null;
  end_date: string | null;
}

/** Solo los campos públicos: capacidad y estado no salen del backend. */
const toCourse = (row: CourseRow): Course => ({
  id: row.id,
  title: row.title.trim(),
  description: row.description,
  location: row.location,
  imageUrl: row.image_url,
  startDate: row.start_date,
  endDate: row.end_date,
});

/** Vigentes por inicio más próximo (sin fecha al final); luego terminados, el más reciente primero. */
function byRelevance(now: Date) {
  const startTime = (course: Course): number =>
    course.startDate ? Date.parse(course.startDate) : Number.MAX_SAFE_INTEGER;

  return (a: Course, b: Course): number => {
    const aEnded = isCourseEnded(a, now);
    const bEnded = isCourseEnded(b, now);
    if (aEnded !== bEnded) return aEnded ? 1 : -1;
    if (aEnded) {
      return getCourseClosingTime(b)!.getTime() - getCourseClosingTime(a)!.getTime();
    }
    return startTime(a) - startTime(b);
  };
}

export class CourseService {
  private static async fetchActive(requestId?: string): Promise<Course[]> {
    const log = requestId ? logger.child({ requestId }) : logger;

    const { data, error } = await supabaseClient
      .from('courses')
      .select('id, title, description, location, image_url, start_date, end_date')
      .eq('status', 'active');

    if (error) {
      handleSupabaseError(log, error, {}, 'listing courses');
    }

    return ((data ?? []) as CourseRow[]).map(toCourse);
  }

  static async listActive(requestId?: string): Promise<Course[]> {
    const courses = await CourseService.fetchActive(requestId);
    return courses.sort(byRelevance(new Date()));
  }

  /** El título se compara exacto tras recortar espacios (el panel puede dejarlos). */
  static async assertOpenForRegistration(title: string, requestId?: string): Promise<void> {
    const courses = await CourseService.fetchActive(requestId);
    const course = courses.find((candidate) => candidate.title === title.trim());

    if (!course) {
      throw new NotFoundError('Curso');
    }
    if (isCourseEnded(course, new Date())) {
      throw new GoneError(COURSE_ENDED_MESSAGE);
    }
  }
}
