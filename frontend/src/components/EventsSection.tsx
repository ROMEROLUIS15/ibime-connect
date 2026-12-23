/**
 * frontend/src/components/EventsSection.tsx
 *
 * Carrusel de los cursos publicados. Cada tarjeta deja de admitir inscripciones
 * sola cuando pasa la hora de cierre del curso.
 */

import { useState, useEffect, type JSX } from 'react';
import { ChevronLeft, ChevronRight, Calendar, MapPin } from 'lucide-react';
import { COURSE_ENDED_MESSAGE, isCourseEnded } from '@shared/courses/course-schedule';
import { useCourses } from '@/hooks/use-courses';
import { useNow } from '@/hooks/use-now';
import { formatCourseDates } from '@shared/courses/course-dates';
import { RegistrationModal } from './RegistrationModal';

import eventLiterary from '@/assets/eventos/event-literary.webp';

// ─── Constants ────────────────────────────────────────────────────────────────

const CAROUSEL_INTERVAL_MS = 5_000;

const EMPTY_MESSAGE =
  'No hay cursos programados por ahora. Mantente pendiente de nuestras próximas actualizaciones.';

// ─── Main Component ───────────────────────────────────────────────────────────

export function EventsSection(): JSX.Element {
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isAutoPlaying, setIsAutoPlaying] = useState<boolean>(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { data: courses = [], error, isPending, isFetching, refetch } = useCourses();
  const now = useNow();

  const count = courses.length;
  const activeIndex = Math.min(currentIndex, Math.max(count - 1, 0));
  const selectedCourse = courses.find((course) => course.id === selectedId);
  const hasNavigation = count > 1;

  useEffect(() => {
    if (!isAutoPlaying || selectedId !== null || count < 2) return;
    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % count);
    }, CAROUSEL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [isAutoPlaying, selectedId, count]);

  const prevSlide = (): void => {
    setIsAutoPlaying(false);
    setCurrentIndex((activeIndex - 1 + count) % count);
  };

  const nextSlide = (): void => {
    setIsAutoPlaying(false);
    setCurrentIndex((activeIndex + 1) % count);
  };

  const goToSlide = (index: number): void => {
    setIsAutoPlaying(false);
    setCurrentIndex(index);
  };

  const renderStatus = (): JSX.Element | null => {
    if (isPending) {
      return (
        <div
          role="status"
          aria-label="Cargando cursos"
          className="grid md:grid-cols-2 gap-0 rounded-2xl overflow-hidden bg-card shadow-institutional animate-pulse"
        >
          <div className="aspect-video md:aspect-auto md:min-h-80 bg-muted" />
          <div className="p-8 md:p-10 space-y-4">
            <div className="h-8 w-3/4 rounded bg-muted" />
            <div className="h-4 w-1/2 rounded bg-muted" />
            <div className="h-4 w-full rounded bg-muted" />
            <div className="h-12 w-36 rounded-lg bg-muted" />
          </div>
        </div>
      );
    }
    // Con datos previos, un fallo al refrescar no oculta las tarjetas.
    if (error && count === 0) {
      return (
        <div role="alert" className="rounded-2xl bg-card text-foreground p-8 text-center shadow-institutional">
          <p className="mb-4">{error.message}</p>
          <button
            type="button"
            className="inline-flex items-center px-6 py-3 rounded-lg bg-ibime-green text-white font-semibold shadow-md hover:bg-ibime-green/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ibime-green transition-colors disabled:opacity-60"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            Reintentar
          </button>
        </div>
      );
    }
    if (count === 0) {
      return (
        <p className="rounded-2xl bg-card text-foreground p-8 text-center shadow-institutional">
          {EMPTY_MESSAGE}
        </p>
      );
    }
    return null;
  };

  const status = renderStatus();

  return (
    <section id="eventos" className="py-20 bg-gradient-institutional text-primary-foreground">
      <div className="container mx-auto px-4">
        <div className="text-center mb-14 md:mb-16">
          <span className="inline-block px-6 py-2.5 mb-4 text-sm md:text-base font-semibold rounded-full bg-white text-ibime-green shadow-sm">
            Agenda Cultural
          </span>
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-display font-bold">
            Próximos Eventos
          </h2>
        </div>

        {/* Carousel */}
        <div className="relative max-w-5xl mx-auto">
          {status ?? (
            <div className="overflow-hidden rounded-2xl">
              <div
                className="flex transition-transform duration-500 ease-out"
                style={{ transform: `translateX(-${activeIndex * 100}%)` }}
                role="list"
                aria-label="Carrusel de eventos"
              >
                {courses.map((course, idx) => (
                  <div key={course.id} className="w-full flex-shrink-0" role="listitem">
                    <div className="h-full grid grid-rows-[auto_1fr] md:grid-rows-1 md:grid-cols-2 gap-0 bg-card text-foreground rounded-2xl overflow-hidden shadow-institutional">
                      <div className="aspect-video md:aspect-auto">
                        <img
                          src={course.imageUrl ?? eventLiterary}
                          alt={course.title}
                          className="w-full h-full object-cover"
                          aria-hidden={idx !== activeIndex}
                          onError={(e) => {
                            // Solo si no es ya la imagen por defecto, para no entrar en bucle.
                            if (e.currentTarget.getAttribute('src') !== eventLiterary) {
                              e.currentTarget.src = eventLiterary;
                            }
                          }}
                        />
                      </div>
                      <div className="p-8 md:p-10 flex flex-col justify-center">
                        <h3 className="text-2xl md:text-3xl lg:text-4xl font-sans font-extrabold mb-4">
                          {course.title}
                        </h3>
                        <div className="flex items-center gap-2 text-ibime-green mb-2">
                          <Calendar className="w-5 h-5 shrink-0" aria-hidden="true" />
                          <span className="font-medium">
                            {formatCourseDates(course.startDate, course.endDate)}
                          </span>
                        </div>
                        {course.location && (
                          <div className="flex items-center gap-2 text-muted-foreground mb-4">
                            <MapPin className="w-5 h-5 shrink-0" aria-hidden="true" />
                            <span>{course.location}</span>
                          </div>
                        )}
                        {course.description && (
                          <p className="text-foreground/80 leading-relaxed mb-6">{course.description}</p>
                        )}
                        {isCourseEnded(course, now) ? (
                          <p className="rounded-lg bg-muted px-4 py-3 font-medium text-foreground">
                            {COURSE_ENDED_MESSAGE}
                          </p>
                        ) : (
                          <button
                            type="button"
                            className="self-start inline-flex items-center px-6 py-3 rounded-lg bg-ibime-green text-white font-semibold shadow-md hover:bg-ibime-green/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ibime-green transition-colors"
                            onClick={() => setSelectedId(course.id)}
                          >
                            Inscribirse
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {hasNavigation && (
            <>
            {/* Navigation arrows */}
            <button
              onClick={prevSlide}
              aria-label="Evento anterior"
              className="hidden md:flex items-center justify-center absolute left-2 xl:left-0 top-1/2 -translate-y-1/2 xl:-translate-x-20 p-3 md:p-3.5 rounded-full bg-ibime-green text-white shadow-lg hover:bg-white hover:text-ibime-green transition-colors"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
            <button
              onClick={nextSlide}
              aria-label="Siguiente evento"
              className="hidden md:flex items-center justify-center absolute right-2 xl:right-0 top-1/2 -translate-y-1/2 xl:translate-x-20 p-3 md:p-3.5 rounded-full bg-ibime-green text-white shadow-lg hover:bg-white hover:text-ibime-green transition-colors"
            >
              <ChevronRight className="w-6 h-6" />
            </button>

            {/* Dots */}
            <div className="flex justify-center gap-2 mt-6" role="tablist" aria-label="Eventos">
              {courses.map((course, index) => (
                <button
                  key={course.id}
                  onClick={() => goToSlide(index)}
                  role="tab"
                  aria-selected={index === activeIndex}
                  aria-label={`Ir al evento: ${course.title}`}
                  className={`h-2.5 rounded-full transition-all ${
                    index === activeIndex
                      ? 'w-8 bg-white shadow-md'
                      : 'w-2.5 bg-primary-foreground/40 hover:bg-primary-foreground/70'
                  }`}
                />
              ))}
            </div>
            </>
          )}
        </div>
      </div>

      {selectedCourse && (
        <RegistrationModal course={selectedCourse} onClose={() => setSelectedId(null)} />
      )}
    </section>
  );
}

export default EventsSection;
