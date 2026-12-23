import { describe, it, expect } from 'vitest';
import {
  chatRequestSchema,
  createContactMessageSchema,
} from '../../../../shared/validators/schemas.js';

/**
 * Fija el contrato de los schemas compartidos que un cambio de versión de Zod
 * puede alterar sin que falle la compilación.
 */
describe('shared/validators/schemas', () => {
  describe('chatRequestSchema.sessionId', () => {
    it.each([
      ['a v4 UUID', '3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['a UUID-shaped id without RFC version or variant bits', '3f2504e0-4f89-01d3-1a0c-0305e82c3301'],
    ])('should accept %s', (_label, sessionId) => {
      const result = chatRequestSchema.safeParse({ userMessage: 'hola', sessionId });

      expect(result.success).toBe(true);
    });

    it('should reject an id without UUID shape with the Spanish message', () => {
      const result = chatRequestSchema.safeParse({ userMessage: 'hola', sessionId: 'nope' });

      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe('sessionId debe ser un UUID válido');
    });
  });

  it('should keep the error shape the controllers return in `details`', () => {
    const result = createContactMessageSchema.safeParse({
      name: 'Ana',
      email: 'no-es-un-correo',
      message: 'mensaje de prueba',
    });

    expect(result.error?.format()).toEqual({
      _errors: [],
      email: { _errors: ['Correo electrónico inválido'] },
    });
  });
});
