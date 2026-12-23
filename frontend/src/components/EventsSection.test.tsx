import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { EventsSection } from './EventsSection';

const BRAILLE = 'Taller Método Braille: El Braille y la comunicación táctil';

function renderAt(date: Date): void {
  vi.setSystemTime(date);
  render(<EventsSection />);
}

function buttonOf(title: string | RegExp): HTMLElement {
  const card = screen.getAllByRole('listitem').find((item) => within(item).queryByRole('heading', { name: title }));
  if (!card) throw new Error(`No se encontró el evento ${String(title)}`);
  return within(card).getByRole('button');
}

describe('EventsSection — inscripción según la fecha', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('no permite inscribirse en eventos que ya terminaron', () => {
    renderAt(new Date(2026, 11, 23, 12));

    expect(screen.queryByRole('button', { name: 'Inscribirse' })).not.toBeInTheDocument();
    const closed = screen.getAllByRole('button', { name: 'Evento finalizado' });
    expect(closed).toHaveLength(4);
    closed.forEach((button) => expect(button).toBeDisabled());

    fireEvent.click(closed[0]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirmar Inscripción/i })).not.toBeInTheDocument();
  });

  it('cierra cada evento por separado', () => {
    renderAt(new Date(2026, 9, 6, 12));

    expect(buttonOf('Cuentacuentos Infantil')).toHaveTextContent('Evento finalizado');
    expect(buttonOf(/Festival del Libro/)).toHaveTextContent('Inscribirse');
    expect(buttonOf(BRAILLE)).toHaveTextContent('Inscribirse');
  });

  it('mantiene la inscripción hasta el final del último día', () => {
    renderAt(new Date(2026, 10, 6, 23, 59));

    expect(buttonOf(BRAILLE)).toHaveTextContent('Inscribirse');
    fireEvent.click(buttonOf(BRAILLE));
    expect(screen.getByRole('button', { name: /Confirmar Inscripción/i })).toBeInTheDocument();
  });

  it('cierra la inscripción al día siguiente del último día', () => {
    renderAt(new Date(2026, 10, 7, 0, 0));

    expect(buttonOf(BRAILLE)).toBeDisabled();
  });
});
