import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EventsSection } from './EventsSection';
import { COURSE_ENDED_MESSAGE } from '@shared/courses/course-schedule';
import type { Course } from '@shared/types/domain';

const course = (overrides: Partial<Course> = {}): Course => ({
  id: 'c1',
  title: 'Curso de Encuadernación',
  description: 'Aprende a encuadernar.',
  location: 'Biblioteca Central',
  imageUrl: null,
  startDate: '2027-01-08T13:00:00Z',
  endDate: '2027-01-08T16:00:00Z',
  ...overrides,
});

const BEFORE = new Date('2027-01-01T12:00:00Z');

const response = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  headers: { get: () => null },
  json: async () => body,
});

function stubCourses(...courses: Course[]) {
  const fetchMock = vi.fn().mockResolvedValue(response(200, { courses }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderSection(now: Date = BEFORE) {
  vi.useFakeTimers({ shouldAdvanceTime: true, now });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <EventsSection />
    </QueryClientProvider>,
  );
}

const enrollButton = () => screen.queryByRole('button', { name: 'Inscribirse' });

describe('EventsSection', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('muestra un curso abierto con su fecha, lugar y botón de inscripción', async () => {
    stubCourses(course());
    renderSection();

    await screen.findByRole('heading', { name: 'Curso de Encuadernación' });
    expect(screen.getByText(/8 de enero de 2027, de 9:00/)).toBeInTheDocument();
    expect(screen.getByText('Biblioteca Central')).toBeInTheDocument();
    expect(enrollButton()).toBeInTheDocument();
    expect(screen.queryByText(COURSE_ENDED_MESSAGE)).not.toBeInTheDocument();
  });

  it('en un curso terminado muestra el mensaje en lugar del botón', async () => {
    stubCourses(course());
    renderSection(new Date('2027-01-09T12:00:00Z'));

    expect(await screen.findByText(COURSE_ENDED_MESSAGE)).toBeInTheDocument();
    expect(enrollButton()).not.toBeInTheDocument();
  });

  it('cambia solo, sin recargar, cuando pasa la hora de cierre; también el modal abierto', async () => {
    stubCourses(course());
    renderSection(new Date('2027-01-08T15:59:00Z'));

    fireEvent.click(await screen.findByRole('button', { name: 'Inscribirse' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Nombre Completo/i), {
      target: { value: 'Maria Lopez' },
    });

    act(() => {
      vi.advanceTimersByTime(61_000);
    });

    expect(enrollButton()).not.toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(COURSE_ENDED_MESSAGE);
    expect(within(dialog).getByRole('button', { name: /Confirmar Inscripción/i })).toBeDisabled();
    expect(within(dialog).getByLabelText(/Nombre Completo/i)).toHaveValue('Maria Lopez');
  });

  it('con un solo curso no muestra flechas ni puntos', async () => {
    stubCourses(course());
    renderSection();

    await screen.findByRole('heading', { name: 'Curso de Encuadernación' });
    expect(screen.queryByRole('button', { name: 'Siguiente evento' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Evento anterior' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('con varios cursos el carrusel avanza solo y navega con las flechas', async () => {
    stubCourses(course(), course({ id: 'c2', title: 'Curso de Poesía' }));
    renderSection();

    await screen.findByRole('heading', { name: 'Curso de Poesía' });
    const [first, second] = screen.getAllByRole('tab');
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(second).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente evento' }));
    expect(first).toHaveAttribute('aria-selected', 'true');
  });

  it('oculta el lugar si no hay, y usa la imagen por defecto si falta o falla', async () => {
    stubCourses(
      course({ location: null, description: null }),
      course({ id: 'c2', title: 'Curso de Poesía', imageUrl: '/eventos/no-existe.webp' }),
    );
    renderSection();

    const fallback = await screen.findByAltText('Curso de Encuadernación');
    expect(fallback.getAttribute('src')).toContain('event-literary');
    const broken = screen.getByAltText('Curso de Poesía');
    expect(broken).toHaveAttribute('src', '/eventos/no-existe.webp');
    fireEvent.error(broken);
    expect(broken.getAttribute('src')).toContain('event-literary');
    expect(screen.getAllByText('Biblioteca Central')).toHaveLength(1);
  });

  it('muestra un esqueleto mientras carga', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})));
    renderSection();

    expect(screen.getByRole('status', { name: 'Cargando cursos' })).toBeInTheDocument();
  });

  it('sin cursos muestra el aviso de vacío', async () => {
    stubCourses();
    renderSection();

    expect(
      await screen.findByText(
        'No hay cursos programados por ahora. Mantente pendiente de nuestras próximas actualizaciones.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('ante un error ofrece reintentar y vuelve a pedir los cursos', async () => {
    const fetchMock = stubCourses(course());
    fetchMock.mockResolvedValueOnce(response(500, { text: 'Fallo del servidor' }));
    renderSection();

    expect(await screen.findByText('Fallo del servidor')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByRole('heading', { name: 'Curso de Encuadernación' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
