/**
 * Respuestas sobre cursos armadas por código a partir de `public.courses`: sin
 * LLM ni vectores, así una fila nueva aparece en el chat de inmediato. Sin I/O:
 * quien llama trae los cursos activos.
 */

import type { Course } from '@shared/types/domain.js';
import { formatCourseDates } from '@shared/courses/course-dates.js';
import {
  COURSE_ENDED_MESSAGE,
  getCourseClosingTime,
  isCourseEnded,
} from '@shared/courses/course-schedule.js';

export type CourseAnswer =
  /** La respuesta sale de la tabla. */
  | { kind: 'answer'; answer: string }
  /** Tema sin curso publicado: `missAnswer` solo se usa si el RAG tampoco acierta. */
  | { kind: 'unmatched'; missAnswer: string };

// El historial del chat admite 1000 caracteres por mensaje (shared/validators/schemas.ts).
const MAX_LENGTH = 900;
const MAX_TITLE_LENGTH = 200;
const MAX_LOCATION_LENGTH = 150;

// La raíz: el sitio no salta a #eventos al cargar, así que se nombra la sección.
const HOW_TO_REGISTER =
  'Para inscribirte, entra a https://ibime-connect.vercel.app y ve a la sección «Próximos Eventos».';
const OTHER_QUESTIONS =
  'Para otras consultas, llama al 0274-2623898 o escribe a contactoibime@gmail.com.';
const OPEN_HEADER = 'Cursos con inscripción abierta:';
const NO_OPEN_COURSES =
  'No hay cursos con inscripción abierta por ahora. Mantente pendiente de nuestras próximas actualizaciones.';
const UNKNOWN_TOPIC = 'No tengo información publicada sobre ese tema en particular.';

// Los patrones se aplican sobre texto ya normalizado (minúsculas y sin acentos).
const COURSE_WORD = /\b(?:cursos?|talleres|taller|capacitacion(?:es)?|eventos?)\b/;
const ENROL_WISH =
  /\b(?:(?:quiero|quisiera|deseo|puedo|podria|gustaria|necesito)\s+(?:me\s+)?(?:inscribir|anotar|apuntar)|(?:como|donde)\s+(?:me\s+(?:inscribo|anoto|apunto)|(?:inscribir|anotar|apuntar))|para\s+(?:inscribir|anotar|apuntar)|inscripciones\b|me\s+(?:quiero|puedo|gustaria)\s+(?:inscribir|anotar|apuntar))/;
/** Quien propone dar una actividad no pregunta por los cursos («hacer un curso» sí es tomarlo). */
const PROPOSAL =
  /\b(?:(?:dar|dictar|impartir|ofrecer|organizar|realizar|proponer)\s+(?:un|una|unos|unas)\s+(?:curso|taller|capacitacion|evento)|hacer\s+(?:un|unos)\s+eventos?)/;
const LIBRARY_MEMBERSHIP = /\b(?:bibliotecas?|carnet|prestamos?|usuarios?)\b/;
const BOOK = /\blibros?\b/;
const LIBRARY_CATALOG = /\bcatalogo\b/;
const KOHA = /\bkoha\b/;

/** Palabras que no nombran un tema: ni en la pregunta ni en el título distinguen un curso. */
const GENERIC_WORDS = new Set(
  `a al con de del el en la las lo los o para por que se si sin sobre su un una unas uno unos y
  cual cuales como cuando donde quien me te le mi tu yo usted ustedes nos es son esta estan estara estaran
  hay habra tienen tiene tienes ofrecen ofrece dictan dicta dan realizan hacen imparten
  puedo puedes puede pueden podria das dar dame muestrame cuentame existe existen quiero quisiera deseo gustaria necesito busco saber conocer ver consultar
  dime diga digame indicar indicame informar informacion info lista listado catalogo oferta agenda
  disponible disponibles abierto abierta abiertos abiertas vigente vigentes activo activos
  dando momento hasta desde interesa interesan podrian
  proximo proxima proximos proximas nuevo nuevos actual actuales actualmente ahora hoy pronto ya
  este esta estos estas ese esos mes semana ano todo todos todas
  algun alguno alguna algunos algunas ningun otro otros mas tambien aun todavia
  inscribir inscribirme inscribirse inscribo inscripcion inscripciones anotar anotarme apuntar apuntarme
  enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre viene vienen
  participar asistir tomar hacer hago comenzar comienza comienzan empezar empieza empiezan iniciar inicia inician inicio
  terminar termina terminan fecha fechas horario horarios hora lugar sede ubicacion
  ibime biblioteca bibliotecas hola buenos buenas dia dias tardes noches saludos favor gracias porfa
  curso cursos taller talleres capacitacion capacitaciones evento eventos programa
  edicion nivel basico basica inicial intermedio avanzado metodo`.split(/\s+/)
);

const normalize = (text: string): string =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function isCourseQuestion(message: string): boolean {
  const text = normalize(message);
  if (KOHA.test(text) || PROPOSAL.test(text)) return false;

  const courseWordAt = text.search(COURSE_WORD);
  if (courseWordAt >= 0) {
    // «libros sobre talleres» pregunta por libros; «talleres sobre libros», por talleres.
    const bookAt = text.search(BOOK);
    return bookAt < 0 || courseWordAt < bookAt;
  }

  return (
    ENROL_WISH.test(text) &&
    !LIBRARY_MEMBERSHIP.test(text) &&
    !BOOK.test(text) &&
    !LIBRARY_CATALOG.test(text)
  );
}

/** Palabras que distinguen un tema, sin plural para que «redes» coincida con «red». */
function topicWords(text: string): Set<string> {
  const words = normalize(text).match(/[a-zñ0-9]+/g) ?? [];
  return new Set(
    words
      .filter((word) => word.length > 1 && !/^\d+$/.test(word) && !GENERIC_WORDS.has(word))
      .map((word) => (word.length > 4 ? word.replace(/s$/, '').replace(/e$/, '') : word))
  );
}

/** Los cursos cuyo título comparte más palabras con la pregunta. */
function bestMatches(topic: Set<string>, courses: Course[]): Course[] {
  const scored = courses.map((course) => ({
    course,
    score: [...topicWords(course.title)].filter((word) => topic.has(word)).length,
  }));
  const best = Math.max(0, ...scored.map(({ score }) => score));
  return best === 0 ? [] : scored.filter(({ score }) => score === best).map(({ course }) => course);
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

function describeCourse(course: Course, separator = '\n'): string {
  const lines = [
    clip(course.title, MAX_TITLE_LENGTH),
    `Fechas: ${formatCourseDates(course.startDate, course.endDate)}`,
  ];
  if (course.location?.trim()) lines.push(`Lugar: ${clip(course.location, MAX_LOCATION_LENGTH)}`);
  return lines.join(separator);
}

/** Añade cursos enteros mientras quepan y cuenta el resto. */
function listOpenCourses(open: Course[], maxLength = MAX_LENGTH): string {
  if (open.length === 0) return NO_OPEN_COURSES;

  const render = (count: number): string => {
    const rest = open.length - count;
    return [
      OPEN_HEADER,
      ...open.slice(0, count).map((course) => `• ${describeCourse(course, '\n  ')}`),
      ...(rest > 0 ? [`y ${rest} más en la sección «Próximos Eventos» del sitio web.`] : []),
      HOW_TO_REGISTER,
    ].join('\n\n');
  };

  let count = 1;
  while (count < open.length && render(count + 1).length <= maxLength) count++;
  return render(count);
}

function describeEndedCourse(courses: Course[]): string {
  const closing = (course: Course): number => getCourseClosingTime(course)!.getTime();
  const latest = courses.reduce((a, b) => (closing(b) > closing(a) ? b : a));
  return [
    clip(latest.title, MAX_TITLE_LENGTH),
    `Fechas: ${formatCourseDates(latest.startDate, latest.endDate)}`,
    COURSE_ENDED_MESSAGE,
  ].join('\n');
}

export function answerCourseQuestion(message: string, courses: Course[], now: Date): CourseAnswer {
  const open = courses.filter((course) => !isCourseEnded(course, now));
  const topic = topicWords(message);
  // Sin tema (o solo el deseo de inscribirse) la pregunta es por todos los cursos.
  if (topic.size === 0) return { kind: 'answer', answer: listOpenCourses(open) };

  const matches = bestMatches(topic, courses);
  if (matches.length === 0) {
    const separator = open.length === 0 ? ' ' : '\n\n';
    const list = listOpenCourses(open, MAX_LENGTH - UNKNOWN_TOPIC.length - separator.length);
    return { kind: 'unmatched', missAnswer: `${UNKNOWN_TOPIC}${separator}${list}` };
  }

  const openMatches = matches.filter((course) => !isCourseEnded(course, now));
  if (openMatches.length === 0) return { kind: 'answer', answer: describeEndedCourse(matches) };
  if (openMatches.length > 1) return { kind: 'answer', answer: listOpenCourses(openMatches) };

  return { kind: 'answer', answer: `${describeCourse(openMatches[0])}\n\n${HOW_TO_REGISTER}\n${OTHER_QUESTIONS}` };
}
