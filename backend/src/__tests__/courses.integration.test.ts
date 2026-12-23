import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const mocks = vi.hoisted(() => ({ mockEq: vi.fn() }));

vi.mock('../config/supabase.config.js', () => ({
  supabaseClient: {
    from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: mocks.mockEq }) }),
  },
}));

import app from '../app.js';

// Las dos rutas montadas (versionada y heredada) deben comportarse igual.
describe.each(['/api/v1/courses', '/api/courses'])('GET %s', (path) => {
  beforeEach(() => {
    mocks.mockEq.mockReset();
  });

  it('responde los cursos activos sin caché ni datos internos', async () => {
    mocks.mockEq.mockResolvedValueOnce({
      data: [{
        id: 'a1',
        title: 'Curso A',
        description: null,
        location: null,
        image_url: null,
        start_date: null,
        end_date: null,
        capacity: 20,
        status: 'active',
      }],
      error: null,
    });

    const response = await request(app).get(path);

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({
      courses: [{
        id: 'a1',
        title: 'Curso A',
        description: null,
        location: null,
        imageUrl: null,
        startDate: null,
        endDate: null,
      }],
    });
  });

  it('responde 500 si la base falla', async () => {
    mocks.mockEq.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });

    const response = await request(app).get(path);

    expect(response.status).toBe(500);
  });
});
