import { describe, it, expect } from 'vitest';
import type { Course } from '@shared/types/domain.js';
import { COURSE_ENDED_MESSAGE } from '@shared/courses/course-schedule.js';
import { answerCourseQuestion, isCourseQuestion } from '../../../modules/chat/course-answer.js';

const NOW = new Date('2026-12-23T12:00:00Z');
const NO_OPEN =
  'No hay cursos con inscripción abierta por ahora. Mantente pendiente de nuestras próximas actualizaciones.';
const SITE = 'https://ibime-connect.vercel.app';

const course = (title: string, extra: Partial<Course> = {}): Course => ({
  id: title,
  title,
  description: null,
  location: 'Biblioteca Central',
  imageUrl: null,
  startDate: '2027-01-08T13:00:00Z',
  endDate: '2027-02-05T16:00:00Z',
  ...extra,
});

const BRAILLE = 'Taller Método Braille: El Braille y la comunicación táctil';
const braille = course(BRAILLE);
const binding = course('Taller de Encuadernación (2027)');
const past = (title: string, endDate = '2026-11-06T16:00:00Z') =>
  course(title, { startDate: '2026-10-13T13:00:00Z', endDate });

/** Texto de la respuesta, sea el curso encontrado o el aviso para un tema sin curso. */
const ask = (message: string, courses: Course[]) => {
  const result = answerCourseQuestion(message, courses, NOW);
  return result.kind === 'answer' ? result.answer : result.missAnswer;
};
const kindOf = (message: string, courses: Course[]) => answerCourseQuestion(message, courses, NOW).kind;

describe('isCourseQuestion', () => {
  it.each([
    '¿Qué cursos tienen?',
    'QUE CURSOS TIENEN',
    '¿Hay algún taller?',
    'talleres disponibles',
    'capacitacion para docentes',
    '¿Qué capacitaciones ofrecen?',
    '¿Qué eventos hay?',
    '¿Cuándo empieza el taller de Braille?',
    'Quiero inscribirme en un curso',
    'Quiero inscribirme',
    '¿Cómo me inscribo?',
    'como puedo inscribirme',
    '¿Puedo inscribirme?',
    '¿Tienen un catálogo de cursos?',
    '¿Hay talleres de encuadernación de libros?',
    '¿Qué talleres hay en la biblioteca?',
  ])('reconoce: %s', (message) => {
    expect(isCourseQuestion(message)).toBe(true);
  });

  it.each([
    'Hola',
    'Buenos días',
    '¿Cuál es el horario de la biblioteca?',
    '¿Dónde consulto el catálogo?',
    '¿Me das información del catálogo de libros?',
    '¿Tienen libros sobre talleres?',
    'Busco un libro de Cervantes',
    '¿Cómo busco un curso en Koha?',
    '¿Cómo me inscribo en la biblioteca?',
    'Quiero inscribirme para sacar el carnet',
    '¿Puedo inscribirme como usuario?',
    '¿Cómo me inscribo para un préstamo?',
    '¿Qué publica el Fondo Editorial?',
    'El trámite si pierdo un libro',
    '¿Cuál es la oferta académica?',
    'El concurso de poesía',
  ])('no reconoce: %s', (message) => {
    expect(isCourseQuestion(message)).toBe(false);
  });
});

describe('answerCourseQuestion — pregunta genérica', () => {
  it.each([
    '¿Qué cursos tienen?',
    'QUÉ TALLERES ESTÁN DISPONIBLES',
    'Quiero inscribirme en un curso',
    '¿Cuándo empiezan los próximos cursos?',
    '¿Qué cursos están dando en este momento?',
    '¿Hasta cuándo puedo inscribirme?',
    'Me interesan los talleres',
    'Hola, ¿me das información de los cursos abiertos?',
    '¿Dónde está el catálogo de cursos?',
    '¿Qué talleres hay en la biblioteca?',
  ])('lista los cursos abiertos con fechas, lugar y cómo inscribirse: %s', (message) => {
    const answer = ask(message, [braille, past('Taller viejo')]);

    expect(kindOf(message, [braille])).toBe('answer');
    expect(answer).toContain(BRAILLE);
    expect(answer).toContain('8 de enero al 5 de febrero de 2027');
    expect(answer).toContain('Biblioteca Central');
    expect(answer).toContain('«Próximos Eventos»');
    expect(answer).toContain(SITE);
    expect(answer).not.toContain('Taller viejo');
  });

  it('usa el texto exacto cuando no hay cursos abiertos', () => {
    expect(ask('¿Qué cursos tienen?', [past('Taller viejo')])).toBe(NO_OPEN);
    expect(ask('¿Qué cursos tienen?', [])).toBe(NO_OPEN);
  });

  it('un curso que termina justo ahora ya está cerrado', () => {
    const now = course('Taller de hoy', { endDate: NOW.toISOString() });
    expect(ask('¿Qué cursos tienen?', [now])).toBe(NO_OPEN);
  });

  it('un curso sin fechas sigue abierto y dice "Fecha por confirmar"', () => {
    const answer = ask('¿Qué cursos tienen?', [
      course('Taller sin fecha', { startDate: null, endDate: null, location: null }),
    ]);
    expect(answer).toContain('Taller sin fecha');
    expect(answer).toContain('Fecha por confirmar');
    expect(answer).not.toContain('Lugar');
  });

  it('con más cursos de los que caben, no corta ninguno y cuenta el resto', () => {
    const many = Array.from({ length: 20 }, (_, i) => course(`Taller número ${i + 1} de prueba`));
    const answer = ask('¿Qué cursos tienen?', many);
    const shown = many.filter((c) => answer.includes(`${c.title}\n`)).length;

    expect(answer.length).toBeLessThanOrEqual(900);
    expect(shown).toBeGreaterThan(1);
    expect(answer).toContain(`y ${20 - shown} más`);
    expect(answer.match(/Lugar: Biblioteca Central/g)).toHaveLength(shown);
  });

  it('un título y un lugar desmesurados no pasan de 900 caracteres', () => {
    const huge = course('A'.repeat(2000), { location: 'B'.repeat(2000) });
    const answer = ask('¿Qué cursos tienen?', [huge, braille]);

    expect(answer.length).toBeLessThanOrEqual(900);
    expect(answer).toContain('AAAA');
    expect(answer).toContain('…');
  });
});

describe('answerCourseQuestion — curso nombrado', () => {
  it.each([
    '¿Cuándo empieza el taller de Braille?',
    'CUANDO EMPIEZA EL TALLER DE BRAILLE',
    'talleres de comunicacion tactil',
  ])('responde solo con ese curso: %s', (message) => {
    const answer = ask(message, [braille, binding]);

    expect(kindOf(message, [braille, binding])).toBe('answer');
    expect(answer).toContain(BRAILLE);
    expect(answer).toContain('8 de enero');
    expect(answer).toContain('Biblioteca Central');
    expect(answer).toContain(SITE);
    expect(answer).not.toContain('Encuadernación');
  });

  it('un curso terminado muestra título, fechas y el aviso de cierre', () => {
    const answer = ask('¿Cuándo empieza el taller de Braille?', [past(BRAILLE), binding]);

    expect(answer).toContain(BRAILLE);
    expect(answer).toContain('13 de octubre al 6 de noviembre de 2026');
    expect(answer).toContain(COURSE_ENDED_MESSAGE);
    expect(answer).not.toContain('Para inscribirte');
  });

  it('entre una edición terminada y una abierta gana la abierta', () => {
    const answer = ask('taller de braille', [past('Taller de Braille (2026)'), course('Taller de Braille (2027)')]);
    expect(answer).toContain('(2027)');
    expect(answer).not.toContain('(2026)');
    expect(answer).not.toContain(COURSE_ENDED_MESSAGE);
  });

  it('muestra las dos ediciones abiertas', () => {
    const answer = ask('taller de braille', [course('Taller de Braille (A)'), course('Taller de Braille (B)')]);
    expect(answer).toContain('(A)');
    expect(answer).toContain('(B)');
  });

  it('sin ediciones abiertas elige la terminada más reciente', () => {
    const answer = ask('taller de braille', [
      past('Taller de Braille (vieja)', '2025-05-01T12:00:00Z'),
      past('Taller de Braille (reciente)', '2026-11-01T12:00:00Z'),
    ]);
    expect(answer).toContain('(reciente)');
    expect(answer).not.toContain('(vieja)');
  });

  it('gana el título con más palabras coincidentes', () => {
    const answer = ask('curso de restauración de documentos', [
      course('Curso de restauración de documentos'),
      course('Curso de archivo de documentos'),
    ]);
    expect(answer).toContain('restauración');
    expect(answer).not.toContain('archivo');
  });
});

describe('answerCourseQuestion — tema sin curso publicado', () => {
  it.each(['cursos de computación', '¿Tienen talleres para niños?', '¿Los cursos son gratis?'])(
    'devuelve el aviso neutral y la lista: %s',
    (message) => {
      expect(kindOf(message, [braille])).toBe('unmatched');
      const answer = ask(message, [braille]);
      expect(answer.startsWith('No tengo información publicada sobre ese tema en particular.')).toBe(true);
      expect(answer).toContain(BRAILLE);
      expect(answer.length).toBeLessThanOrEqual(900);
    }
  );

  it('sin cursos abiertos añade el texto exacto', () => {
    expect(ask('cursos de computación', [])).toBe(
      `No tengo información publicada sobre ese tema en particular. ${NO_OPEN}`
    );
  });
});

describe('course-answer — frases detectadas en la revisión', () => {
  const now = new Date('2026-12-23T16:00:00Z');
  const course = (title: string, startDate: string, endDate: string): Course => ({
    id: title, title, description: null, location: 'Biblioteca Central', imageUrl: null, startDate, endDate,
  });
  const open = course('Taller de Encuadernación (2027)', '2027-01-08T13:00:00Z', '2027-02-05T16:00:00Z');

  it.each([
    '¿Puedo hacer un evento en la biblioteca?',
    '¿Puedo dar un taller en la biblioteca?',
    'Quiero dictar un curso',
    'Quiero ofrecer un taller de pintura',
  ])('«%s» propone una actividad: no es una pregunta por los cursos', (message) => {
    expect(isCourseQuestion(message)).toBe(false);
  });

  it.each([
    'quiero hacer un curso',
    '¿Me puedes dar información de los cursos?',
    '¿Cómo hago para inscribirme?',
    '¿Dónde me inscribo?',
    '¿Están abiertas las inscripciones?',
    '¿Qué cursos hay en enero?',
    '¿Qué eventos vienen?',
  ])('«%s» responde con los cursos vigentes', (message) => {
    expect(isCourseQuestion(message)).toBe(true);
    const result = answerCourseQuestion(message, [open], now);
    expect(result).toMatchObject({ kind: 'answer', answer: expect.stringContaining(open.title) });
  });

  it('«inscripciones de la biblioteca» no es una pregunta por los cursos', () => {
    expect(isCourseQuestion('¿Cómo son las inscripciones de la biblioteca?')).toBe(false);
  });

  it('un curso puntual incluye el contacto para lo que la tabla no dice (p. ej. el costo)', () => {
    const result = answerCourseQuestion('¿Cuánto cuesta el curso de encuadernación?', [open], now);
    expect(result).toMatchObject({ kind: 'answer', answer: expect.stringContaining('0274-2623898') });
    expect(result).toMatchObject({ answer: expect.stringContaining('contactoibime@gmail.com') });
  });
});
