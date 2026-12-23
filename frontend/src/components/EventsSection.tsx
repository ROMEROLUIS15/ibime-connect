/**
 * frontend/src/components/features/EventsSection.tsx
 *
 * REFACTORED — UI only.
 * Supabase call moved to events.service.ts
 * Modal form extracted to RegistrationModal sub-component
 * Typed with strict TS throughout
 */

import { useState, useEffect, useMemo, type JSX } from 'react';
import { ChevronLeft, ChevronRight, Calendar, MapPin } from 'lucide-react';
import type { Event } from '@shared/types/domain';
import { RegistrationModal } from './RegistrationModal';

import eventLiterary from '@/assets/eventos/event-literary.webp';
import eventChildren from '@/assets/eventos/event-children.webp';
import eventDigital from '@/assets/eventos/event-digital.webp';
import cursoBraille from '@/assets/eventos/Curso Braille.webp';

// ─── Constants ────────────────────────────────────────────────────────────────

// La lista de eventos (EVENTS) ahora se genera dinámicamente dentro del componente.

const CAROUSEL_INTERVAL_MS = 5_000;

// Espacio no separable: evita que «a. m.» y «p. m.» se partan entre líneas.
const NBSP = String.fromCharCode(160);

/** `date` es solo texto para mostrar; `lastDay` decide si aún se admite la inscripción. */
interface ScheduledEvent extends Event {
  readonly lastDay: Date;
}

/** Un evento termina al acabar su último día, en la hora local del visitante. */
function hasEnded({ lastDay }: ScheduledEvent, now: Date): boolean {
  return now >= new Date(lastDay.getFullYear(), lastDay.getMonth(), lastDay.getDate() + 1);
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function EventsSection(): JSX.Element {
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isAutoPlaying, setIsAutoPlaying] = useState<boolean>(true);
  const [selectedEvent, setSelectedEvent] = useState<Event | null>(null);

  const EVENTS = useMemo<ScheduledEvent[]>(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const monthName = now.toLocaleString('es-ES', { month: 'long' });
    const capitalizedMonth = monthName.charAt(0).toUpperCase() + monthName.slice(1);

    return [
      {
        id: 1,
        image: eventLiterary,
        title: `Festival del Libro ${year}`,
        date: `5-10 ${capitalizedMonth} ${year}`,
        lastDay: new Date(year, month, 10),
        location: 'Biblioteca Central',
        description:
          'Una semana dedicada a la literatura con autores invitados, talleres de escritura y presentaciones de libros.',
      },
      {
        id: 2,
        image: eventChildren,
        title: 'Cuentacuentos Infantil',
        date: `2 ${capitalizedMonth} ${year}`,
        lastDay: new Date(year, month, 2),
        location: 'Todas las bibliotecas',
        description:
          'Sesiones de narración oral para niños de 3 a 10 años con actividades interactivas y manualidades.',
      },
      {
        id: 3,
        image: eventDigital,
        title: 'Taller de Alfabetización Digital',
        date: `8 ${capitalizedMonth} ${year}`,
        lastDay: new Date(year, month, 8),
        location: 'Biblioteca Norte',
        description: 'Aprende a usar computadoras, internet y herramientas digitales básicas. Cupos limitados.',
      },
      {
        id: 4,
        image: cursoBraille,
        title: 'Taller Método Braille: El Braille y la comunicación táctil',
        date: `13 de octubre al 6 de noviembre de 2026, de 9:00${NBSP}a.${NBSP}m. a 12:00${NBSP}p.${NBSP}m.`,
        lastDay: new Date(2026, 10, 6),
        location: 'Biblioteca Pública Central Estadal Simón Bolívar',
        description: '12 clases. Aprende el sistema de lectura y escritura táctil para personas con discapacidad visual. Un espacio de inclusión y aprendizaje para todos.',
      },
    ];
  }, []);

  useEffect(() => {
    if (!isAutoPlaying || selectedEvent !== null) return;
    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % EVENTS.length);
    }, CAROUSEL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [isAutoPlaying, selectedEvent, EVENTS.length]);

  const prevSlide = (): void => {
    setIsAutoPlaying(false);
    setCurrentIndex((prev) => (prev - 1 + EVENTS.length) % EVENTS.length);
  };

  const nextSlide = (): void => {
    setIsAutoPlaying(false);
    setCurrentIndex((prev) => (prev + 1) % EVENTS.length);
  };

  const goToSlide = (index: number): void => {
    setIsAutoPlaying(false);
    setCurrentIndex(index);
  };

  const now = new Date();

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
          <div className="overflow-hidden rounded-2xl">
            <div
              className="flex transition-transform duration-500 ease-out"
              style={{ transform: `translateX(-${currentIndex * 100}%)` }}
              role="list"
              aria-label="Carrusel de eventos"
            >
              {EVENTS.map((event, idx) => {
                const ended = hasEnded(event, now);
                return (
                <div key={event.id} className="w-full flex-shrink-0" role="listitem">
                  <div className="h-full grid grid-rows-[auto_1fr] md:grid-rows-1 md:grid-cols-2 gap-0 bg-card text-foreground rounded-2xl overflow-hidden shadow-institutional">
                    <div className="aspect-video md:aspect-auto">
                      <img
                        src={event.image}
                        alt={event.title}
                        className="w-full h-full object-cover"
                        aria-hidden={idx !== currentIndex}
                      />
                    </div>
                    <div className="p-8 md:p-10 flex flex-col justify-center">
                      <h3 className="text-2xl md:text-3xl lg:text-4xl font-sans font-extrabold mb-4">
                        {event.title}
                      </h3>
                      <div className="flex items-center gap-2 text-ibime-green mb-2">
                        <Calendar className="w-5 h-5 shrink-0" aria-hidden="true" />
                        <span className="font-medium">{event.date}</span>
                      </div>
                      <div className="flex items-center gap-2 text-muted-foreground mb-4">
                        <MapPin className="w-5 h-5 shrink-0" aria-hidden="true" />
                        <span>{event.location}</span>
                      </div>
                      <p className="text-foreground/80 leading-relaxed mb-6">{event.description}</p>
                      <button
                        className="self-start inline-flex items-center px-6 py-3 rounded-lg bg-ibime-green text-white font-semibold shadow-md hover:bg-ibime-green/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ibime-green transition-colors disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none disabled:cursor-not-allowed"
                        disabled={ended}
                        onClick={() => setSelectedEvent(event)}
                      >
                        {ended ? 'Evento finalizado' : 'Inscribirse'}
                      </button>
                    </div>
                  </div>
                </div>
                );
              })}
            </div>
          </div>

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
            {EVENTS.map((event, index) => (
              <button
                key={index}
                onClick={() => goToSlide(index)}
                role="tab"
                aria-selected={index === currentIndex}
                aria-label={`Ir al evento: ${event.title}`}
                className={`h-2.5 rounded-full transition-all ${
                  index === currentIndex
                    ? 'w-8 bg-white shadow-md'
                    : 'w-2.5 bg-primary-foreground/40 hover:bg-primary-foreground/70'
                }`}
              />
            ))}
          </div>
        </div>
      </div>

      {selectedEvent !== null && (
        <RegistrationModal event={selectedEvent} onClose={() => setSelectedEvent(null)} />
      )}
    </section>
  );
}

export default EventsSection;
