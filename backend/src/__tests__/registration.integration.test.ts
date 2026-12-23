import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const mocks = vi.hoisted(() => ({ mockInsert: vi.fn(), mockCourses: vi.fn() }));

vi.mock('../config/supabase.config.js', () => ({
  supabaseClient: {
    // `courses` se consulta antes de insertar en `course_registrations`.
    from: vi.fn((table: string) =>
      table === 'courses'
        ? { select: () => ({ eq: mocks.mockCourses }) }
        : { insert: mocks.mockInsert }
    ),
  },
}));

import app from '../app.js';
import { COURSE_ENDED_MESSAGE } from '@shared/courses/course-schedule.js';

// --- Fixtures -----------------------------------------------------------------

const REGISTRATION = {
  name: 'Maria Lopez',
  email: 'maria@test.com',
  phone: '0412-1234567',
  courseName: 'Taller Método Braille: El Braille y la comunicación táctil',
};

const ALREADY_REGISTERED =
  'Ya estás inscrito en este curso. Si necesitas actualizar tus datos, llámanos al 0274-2623898.';

/** Error de Postgres por la restricción UNIQUE (email, course_name). */
const UNIQUE_VIOLATION = {
  code: '23505',
  message: 'duplicate key value violates unique constraint "uq_course_registrations_email_course"',
  details: `Key (email, course_name)=(${REGISTRATION.email}, ${REGISTRATION.courseName}) already exists.`,
};

/** Filas que devuelve `courses` (la consulta ya filtra por status 'active'). */
const activeCourses = (endDate: string | null) => ({
  data: [{ id: 'c1', title: REGISTRATION.courseName, start_date: null, end_date: endDate }],
  error: null,
});

// --- Suite --------------------------------------------------------------------

// Las dos rutas montadas (versionada y heredada) deben comportarse igual.
describe.each(['/api/v1/registrations', '/api/registrations'])('POST %s', (path) => {
  beforeEach(() => {
    mocks.mockInsert.mockReset();
    mocks.mockCourses.mockReset();
    mocks.mockCourses.mockResolvedValue(activeCourses(null));
  });

  it('inscribe a la persona y responde 201', async () => {
    mocks.mockInsert.mockResolvedValueOnce({ error: null });

    const response = await request(app).post(path).send(REGISTRATION);

    expect(response.status).toBe(201);
    expect(response.body).toEqual({ message: 'Inscripción completada exitosamente' });
    expect(mocks.mockInsert).toHaveBeenCalledWith({
      name: REGISTRATION.name,
      email: REGISTRATION.email,
      phone: REGISTRATION.phone,
      course_name: REGISTRATION.courseName,
    });
  });

  it('responde 409 "Ya estás inscrito" si el correo ya está inscrito en ese curso, sin crear otra fila', async () => {
    // Caso real (29/10/2026): la segunda inscripción con el mismo correo en el
    // taller de Braille no se guardaba, pero se respondía "Inscripción completada".
    mocks.mockInsert.mockResolvedValueOnce({ error: UNIQUE_VIOLATION });

    const response = await request(app).post(path).send(REGISTRATION);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ text: ALREADY_REGISTERED });
    expect(mocks.mockInsert).toHaveBeenCalledTimes(1);
  });

  it('trata el mismo correo con mayúsculas como el mismo inscrito', async () => {
    mocks.mockInsert.mockResolvedValueOnce({ error: UNIQUE_VIOLATION });

    const response = await request(app)
      .post(path)
      .send({ ...REGISTRATION, email: 'Maria@Test.com' });

    expect(response.status).toBe(409);
    expect(mocks.mockInsert).toHaveBeenCalledWith(expect.objectContaining({ email: 'maria@test.com' }));
  });

  it('sigue respondiendo 500 genérico ante otros errores de la base', async () => {
    mocks.mockInsert.mockResolvedValueOnce({ error: { code: '08006', message: 'connection failure' } });

    const response = await request(app).post(path).send(REGISTRATION);

    expect(response.status).toBe(500);
    expect(response.body.text).not.toBe(ALREADY_REGISTERED);
  });

  it('responde 410 y no inscribe si el curso ya finalizó', async () => {
    mocks.mockCourses.mockResolvedValueOnce(activeCourses('2020-01-01T12:00:00Z'));

    const response = await request(app).post(path).send(REGISTRATION);

    expect(response.status).toBe(410);
    expect(response.body.text).toBe(COURSE_ENDED_MESSAGE);
    expect(COURSE_ENDED_MESSAGE).toBe(
      'Este curso ya finalizó. Mantente pendiente de nuestras próximas actualizaciones.'
    );
    expect(mocks.mockInsert).not.toHaveBeenCalled();
  });

  // Un curso en pausa no sale en la consulta de activos: igual que uno inexistente.
  it.each([
    ['desconocido', 'Curso inventado'],
    ['en pausa', REGISTRATION.courseName],
  ])('responde 404 y no inscribe en un curso %s', async (_caso, courseName) => {
    mocks.mockCourses.mockResolvedValueOnce({ data: [], error: null });

    const response = await request(app).post(path).send({ ...REGISTRATION, courseName });

    expect(response.status).toBe(404);
    expect(response.body.text).toBe('Curso no encontrado');
    expect(mocks.mockInsert).not.toHaveBeenCalled();
  });

  it('responde 500 y no inscribe si no se puede consultar el curso', async () => {
    mocks.mockCourses.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });

    const response = await request(app).post(path).send(REGISTRATION);

    expect(response.status).toBe(500);
    expect(mocks.mockInsert).not.toHaveBeenCalled();
  });
});
