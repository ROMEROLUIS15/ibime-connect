import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockLogError: vi.fn(),
}));

vi.mock('../../config/supabase.config.js', () => ({
  supabaseClient: { from: mocks.mockFrom },
}));

vi.mock('../../infrastructure/logger/index.js', () => ({
  logger: { error: mocks.mockLogError, child: () => ({ error: mocks.mockLogError }) },
  contextLogger: () => ({ error: mocks.mockLogError }),
}));

import { CourseService } from '../../services/course.service.js';
import { COURSE_ENDED_MESSAGE } from '@shared/courses/course-schedule.js';

const row = (title: string, start: string | null = null, end: string | null = null) => ({
  id: title,
  title,
  description: null,
  location: null,
  image_url: null,
  start_date: start,
  end_date: end,
});

const rows = (...data: ReturnType<typeof row>[]) =>
  mocks.mockEq.mockResolvedValue({ data, error: null });

describe('CourseService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T12:00:00Z') });
    mocks.mockFrom.mockReturnValue({ select: mocks.mockSelect });
    mocks.mockSelect.mockReturnValue({ eq: mocks.mockEq });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('listActive', () => {
    it('pide solo los activos y devuelve únicamente los campos públicos', async () => {
      mocks.mockEq.mockResolvedValue({
        data: [{
          ...row('Curso A', '2027-02-01T13:00:00+00:00'),
          description: 'Desc',
          location: 'Sala 1',
          image_url: '/a.webp',
          capacity: 20,
          status: 'active',
        }],
        error: null,
      });

      const courses = await CourseService.listActive();

      expect(mocks.mockFrom).toHaveBeenCalledWith('courses');
      expect(mocks.mockEq).toHaveBeenCalledWith('status', 'active');
      expect(courses).toStrictEqual([{
        id: 'Curso A',
        title: 'Curso A',
        description: 'Desc',
        location: 'Sala 1',
        imageUrl: '/a.webp',
        startDate: '2027-02-01T13:00:00+00:00',
        endDate: null,
      }]);
    });

    it('ordena: vigentes por inicio más próximo (sin fecha al final) y luego terminados por cierre más reciente', async () => {
      rows(
        row('terminado antiguo', '2026-01-01T12:00:00Z', '2026-02-01T12:00:00Z'),
        row('sin fecha'),
        row('lejano', '2027-03-01T12:00:00Z'),
        row('terminado reciente', '2026-12-01T12:00:00Z', '2026-12-20T12:00:00Z'),
        row('próximo', '2027-01-10T12:00:00Z'),
      );

      const courses = await CourseService.listActive();

      expect(courses.map((c) => c.title)).toEqual([
        'próximo', 'lejano', 'sin fecha', 'terminado reciente', 'terminado antiguo',
      ]);
    });

    it('lanza 500 si la base falla', async () => {
      mocks.mockEq.mockResolvedValue({ data: null, error: { message: 'boom' } });

      await expect(CourseService.listActive()).rejects.toMatchObject({ statusCode: 500 });
      expect(mocks.mockLogError).toHaveBeenCalled();
    });
  });

  describe('assertOpenForRegistration', () => {
    it('acepta un curso abierto, ignorando espacios sobrantes', async () => {
      rows(row('Curso A ', '2027-02-01T13:00:00Z'));

      await expect(CourseService.assertOpenForRegistration('  Curso A')).resolves.toBeUndefined();
    });

    it('rechaza con 404 un título desconocido o que no coincide exactamente', async () => {
      rows(row('Curso A'));

      await expect(CourseService.assertOpenForRegistration('curso a'))
        .rejects.toMatchObject({ statusCode: 404, message: 'Curso no encontrado' });
    });

    it('rechaza con 410 un curso terminado', async () => {
      rows(row('Curso A', '2026-01-01T12:00:00Z', '2027-01-01T12:00:00Z'));

      await expect(CourseService.assertOpenForRegistration('Curso A'))
        .rejects.toMatchObject({ statusCode: 410, message: COURSE_ENDED_MESSAGE });
    });

    it('lanza 500 si la base falla', async () => {
      mocks.mockEq.mockResolvedValue({ data: null, error: { message: 'boom' } });

      await expect(CourseService.assertOpenForRegistration('Curso A'))
        .rejects.toMatchObject({ statusCode: 500 });
    });
  });
});
